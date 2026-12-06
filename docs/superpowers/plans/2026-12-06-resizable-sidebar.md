# Resizable Sidebar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user drag the sidebar's right edge to any width (≥200px, page keeps ≥640px), remembered across reloads, double-click resets to 288px.

**Architecture:** Pure width math lives in `lib/sidebar-width.ts` (renderer) and a mirrored `electron/sidebar-width.cjs` (main process). `SidebarProvider` owns `width` + `dragging` state, persists width in localStorage, and exposes them via `useSidebar()`. A new exported `SidebarResizeHandle` (pointer + keyboard) sits on the `<aside>`'s right border; the `<aside>` and its inner column use the width as an inline style instead of `w-72`.

**Tech Stack:** Next.js (React client components), Tailwind, Electron (CJS main/preload), `node:test` via `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-06-resizable-sidebar-design.md`

## Global Constraints

- Default width: `288` px. Minimum: `226` px (raised from `200` with the owner after the Task 4 fit check). Page minimum: `640` px. Keyboard step: `16` px.
- localStorage key: `"lh:sidebar-width"` (sibling of existing `"lh:sidebar-open"`).
- Drag max = `window.innerWidth − 640`; if that is below 200, the width is 200.
- A stored width is NOT clamped against the window on load (owner: "the width you set stays").
- Electron auto-close threshold = `640 + width` (replaces the fixed `928`); `expandWindow` widens to that.
- Titles stay single-line `truncate`; no other column becomes resizable.
- No new dependencies. No commits unless the owner asks (harness rule) — the per-task "Commit" steps are replaced by "stage nothing; report".

## Review Focus

1. Corrupt / out-of-range stored width (`"abc"`, `"50"`, `"-1"`, `"Infinity"`) → default 288 or clamp to 200, never a broken layout. (Task 1 tests.)
2. Window narrower than 840px while dragging → width pinned to 200, never negative/NaN. (Task 1 tests.)
3. Pointer released outside the window or capture lost mid-drag → drag ends, transitions restored, text selection re-enabled. (Task 2: `onLostPointerCapture` ends the drag; render test asserts the handler-bearing element exists; manual check in Task 4.)
4. Renderer sends a bogus width over IPC (`NaN`, `-5`, `1e9`, a string) → main process clamps to a sane target, falls back to 928. (Task 3 tests.)
5. Close then reopen the sidebar after resizing → reopens at the chosen width, closed state is still width 0. (Task 2 render test.)

---

### Task 1: Width math (renderer)

**Files:**
- Create: `lib/sidebar-width.ts`
- Test: `tests/sidebar-width.test.ts`

**Interfaces:**
- Produces:
  - `export const SIDEBAR_DEFAULT_WIDTH = 288`, `SIDEBAR_MIN_WIDTH = 200`, `PAGE_MIN_WIDTH = 640`, `SIDEBAR_KEY_STEP = 16`, `SIDEBAR_WIDTH_KEY = "lh:sidebar-width"`
  - `clampSidebarWidth(width: number, windowWidth: number): number` — rounds, clamps to `[200, max(200, windowWidth − 640)]`; non-finite `width` → 288 then clamped.
  - `parseStoredSidebarWidth(raw: string | null): number` — `null`/non-numeric/non-finite → 288; finite → `Math.max(200, Math.round(n))`.
  - `sidebarAutoCloseWidth(width: number): number` — `640 + width`.

- [ ] **Step 1: Write the failing tests** (`tests/sidebar-width.test.ts`, `describe("sidebar width")`):
  - `clampSidebarWidth(350, 1600) === 350`; `clampSidebarWidth(1200, 1600) === 960`; `clampSidebarWidth(120, 1600) === 200`; `clampSidebarWidth(300.6, 1600) === 301`
  - narrow window: `clampSidebarWidth(400, 800) === 200`; `clampSidebarWidth(400, 0) === 200`
  - `clampSidebarWidth(NaN, 1600) === 288`
  - `parseStoredSidebarWidth(null) === 288`; `("abc") === 288`; `("Infinity") === 288`; `("50") === 200`; `("-1") === 200`; `("412") === 412`; `("1500") === 1500` (no window clamp on load)
  - `sidebarAutoCloseWidth(288) === 928`; `sidebarAutoCloseWidth(400) === 1040`
- [ ] **Step 2: Run, expect FAIL** — `NODE_ENV=test npx tsx --test tests/sidebar-width.test.ts` → module not found.
- [ ] **Step 3: Implement `lib/sidebar-width.ts`** with the signatures above.
- [ ] **Step 4: Run, expect PASS** — same command.

### Task 2: Provider state, resize handle, sized aside

**Files:**
- Modify: `components/sidebar.tsx` — remove local `SIDEBAR_AUTOCLOSE = 928` (line ~65); `SidebarContext`/`useSidebar` (~107-114); `SidebarProvider` (~116-210); `<aside>` (~827-831); `window.lh.expandWindow` type (~87).
- Test: `tests/render-sidebar-resize.test.tsx`

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces:
  - Context value becomes `{ open: boolean; toggle: () => void; width: number; setWidth: (w: number) => void; setDragging: (d: boolean) => void }`. `setWidth` stores the given value in state and writes `String(w)` to `SIDEBAR_WIDTH_KEY` (callers clamp).
  - `export function SidebarResizeHandle(props: { width: number; onWidthChange: (w: number) => void; onDragChange: (dragging: boolean) => void }): JSX.Element`
  - `window.lh.expandWindow: (width?: number) => void` (type only here; Task 3 wires preload/main).

- [ ] **Step 1: Write the failing render tests** (SSR via `renderToStaticMarkup`, same React-global shim as `tests/render-sidebar.test.tsx`):
  - `"handle is an accessible vertical separator"`: render `<SidebarResizeHandle width={312} onWidthChange={() => {}} onDragChange={() => {}} />`; assert html matches `role="separator"`, `aria-orientation="vertical"`, `aria-valuenow="312"`, `aria-valuemin="200"`, `tabindex="0"`, `cursor-col-resize`, and `aria-label="Resize sidebar"`.
  - `"provider exposes the default width before mount"`: render `<SidebarProvider><Probe/></SidebarProvider>` where `Probe` prints `useSidebar().width`; assert output contains `288`. (Mount effects don't run in SSR, so this pins the hydration-safe default.)
- [ ] **Step 2: Run, expect FAIL** — `NODE_ENV=test npx tsx --test tests/render-sidebar-resize.test.tsx` → `SidebarResizeHandle` not exported.
- [ ] **Step 3: Provider changes.**
  - State `width` initialised to `SIDEBAR_DEFAULT_WIDTH`; in the existing mount effect, `setWidth(parseStoredSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY)))`.
  - `dragging` state; the wrapper's transition class becomes conditional on `mounted && !dragging`; while dragging also add `select-none cursor-col-resize` to the wrapper.
  - Narrow check uses `window.innerWidth < sidebarAutoCloseWidth(width)`; the resize effect depends on `[width]`.
  - `toggle` calls `window.lh?.expandWindow(sidebarAutoCloseWidth(width))`.
- [ ] **Step 4: `SidebarResizeHandle`.** An absolutely positioned strip `absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize` with an inner 1px line that turns `bg-ring` on hover/focus-visible/drag. Behavior:
  - `onPointerDown` (primary button only): `setPointerCapture`, remember start X and start width, `onDragChange(true)`.
  - `onPointerMove` while captured: `onWidthChange(clampSidebarWidth(startWidth + (e.clientX − startX), window.innerWidth))`.
  - `onPointerUp` and `onLostPointerCapture`: end drag, `onDragChange(false)`.
  - `onDoubleClick`: `onWidthChange(SIDEBAR_DEFAULT_WIDTH)`.
  - `onKeyDown` ArrowLeft/ArrowRight: `onWidthChange(clampSidebarWidth(width ∓/± SIDEBAR_KEY_STEP, window.innerWidth))`, `preventDefault`.
  - Attributes from Step 1's assertions; `aria-valuemax` = `Math.max(200, innerWidth − 640)` computed client-side only (omit in SSR to avoid hydration mismatch).
- [ ] **Step 5: Aside.** `<aside>` gets `relative` and `style={{ width: open ? width : 0 }}` (drop `w-72`/`w-0`); inner column drops `w-72` for `style={{ width }}`. Render `<SidebarResizeHandle>` inside the aside only when `open`, wired to `setWidth`/`setDragging` from context. The aside keeps `overflow-hidden`, so the handle sits inside the inner column (made `relative`) at its right edge.
- [ ] **Step 6: Run, expect PASS** — the new test plus `tests/render-sidebar.test.tsx`, `tests/render-sidebar-folders.test.tsx`, `tests/keyboard-toggle-sidebar.test.ts`.

### Task 3: Electron expand-window follows the width

**Files:**
- Create: `electron/sidebar-width.cjs`
- Modify: `electron/main.cjs:43-45` (drop the constant, require the helper), `electron/main.cjs:~833-839` (`lh:expand-window` handler), `electron/main.cjs:~366-369` (comment: 928 → "640 + sidebar width"), `electron/preload.cjs:10-12, 87`
- Test: `tests/sidebar-width-electron.test.ts`

**Interfaces:**
- Produces: `module.exports = { expandWindowTarget }` where `expandWindowTarget(requested: unknown): number` returns `928` unless `requested` is a finite number, in which case `Math.round(Math.min(Math.max(requested, 840), 4000))`. (840 = 640 + 200 min; 4000 caps a hostile value.)
- Preload: `expandWindow: (width) => ipcRenderer.send("lh:expand-window", width)`.
- Main: `ipcMain.on("lh:expand-window", (event, requested) => { … const target = expandWindowTarget(requested); … })`.

- [ ] **Step 1: Write the failing tests:**
  - `expandWindowTarget(928) === 928`; `(1040) === 1040`; `(undefined) === 928`; `("1200") === 928`; `(NaN) === 928`; `(-5) === 840`; `(1e9) === 4000`.
  - Preload: following `tests/desktop-platform.test.ts:204-206`'s `runInNewContext` pattern with an `ipcRenderer.send` spy, `bridge.expandWindow(1040)` sends `["lh:expand-window", 1040]`.
- [ ] **Step 2: Run, expect FAIL** — `NODE_ENV=test npx tsx --test tests/sidebar-width-electron.test.ts`.
- [ ] **Step 3: Implement** the helper, preload change, main handler change, and comment updates (both the renderer-side `SIDEBAR_AUTOCLOSE` mirror notes).
- [ ] **Step 4: Run, expect PASS** — the new test plus `tests/desktop-platform.test.ts`.

### Task 4: Whole-app verification

- [ ] **Step 1:** `npm run typecheck` → no errors. `npm run lint` → no new errors. `npm test` → all pass.
- [ ] **Step 2: Fit check at 200px** in the running browser app (owner's dev server): drag to the minimum; the "Sessions / search / folder" row and the three Teaching/Practice/All tabs must not overflow or overlap. If they do, STOP and ask the owner (spec: do not change the minimum unilaterally).
- [ ] **Step 3: Manual behavior check:** drag wider → titles show more text; reload → width kept; double-click → 288; release the mouse outside the window → drag ends; close/reopen → same width; ←/→ on the focused handle → 16px steps.
- [ ] **Step 4:** Report results to the owner; stage nothing, commit nothing unless asked.
