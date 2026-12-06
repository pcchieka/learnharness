# Resizable sidebar — design (approved 2026-12-06)

## Intent
The sidebar is a fixed 288px column. The owner wants to drag its edge to any
width, with its contents following: session titles stay one line and simply
show more text as the column widens.

## Goals
- Drag the sidebar's right edge to resize it; the column follows the cursor live.
- Width is remembered across reloads (localStorage, like the open state).
- Default width 288px; double-click on the edge resets to 288px.

## Constraints (owner-decided)
- Minimum width: 226px (owner, after the fit check: at 200px the Teaching/Practice/All
  tabs clipped by 10px and the search box shrank to "Sear"; at 220px the selected ALL
  pill still overlapped the row border; 226px matches the 288px look).
- Maximum width while dragging: window width − 640px (the page keeps ≥ 640px).
- "Free drag, safety limits": the chosen width stays put; the sidebar does NOT
  rescale with the window.
- Desktop app, saved width wider than this screen can hold (640 + width > screen):
  "fit for now, keep the setting" (owner, after final review) — the sidebar opens at
  the widest width that fits, the saved width stays for a bigger screen, and the
  window is never widened past the display's usable width.

## Approaches
- **Custom handle in `components/sidebar.tsx`** (chosen): pointer-event drag strip
  on the right border; no new dependency.
- Resizable-panels library: rejected — new dependency, wants to own a panel group,
  but the sidebar is a sibling of every page via the root layout.
- CSS `resize: horizontal`: rejected — corner grip only, can't persist.

## Behavior (builder calls, shown to and not rejected by the owner)
- Handle: thin strip over the right border, `cursor: col-resize`, border highlight on
  hover/drag. Open/close width transition disabled during drag.
- Keyboard: handle is focusable (`role="separator"`), ←/→ change width by 16px.
- Window shrinks after a width is set: width persists. Browser: page squeezes as today.
  Electron: auto-close threshold becomes 640 + width (was fixed 928 = 640 + 288), and
  the expand-window IPC widens the window to 640 + width.
- Fit check done: minimum raised to 226px with the owner (see Constraints).

## Non-goals
- Wrapping titles onto multiple lines; resizing any other column.
