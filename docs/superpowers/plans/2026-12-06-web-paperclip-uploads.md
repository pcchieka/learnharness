# Web Paperclip Uploads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the browser build, the paperclip (Files, Folder) and drag-and-drop upload files to the server and insert the saved copies' server paths into the draft, exactly like desktop path chips.

**Architecture:** A new Proxy-exempt streamed route `PUT /api/attachments` writes one file per request into `PATHS.data/uploads/<YYYY-MM-DD>/…` and returns its path. A client helper uploads a batch file-by-file, tracks a global "uploading" state that disables Send/Start, and turns results into paths for the existing `INSERT_FILE_PATHS_EVENT` / primary-input insertion. Desktop (`window.lh` present) keeps today's path-only behaviour untouched.

**Tech Stack:** Next.js (app router route handler, `proxy.ts`), React 19 client components, Node `fs` streams, `node:test` + `tsx` + `linkedom` tests.

**Spec:** `docs/superpowers/specs/2026-12-06-web-paperclip-uploads-design.md`

## Global Constraints

- Desktop behaviour unchanged whenever `window.lh?.getPathForFile` exists (paperclip, folder chooser, drop zone).
- Cap: 500 MB per batch = `500 * 1024 * 1024` bytes, enforced in the browser before sending and on the server (per request and cumulative per batch).
- Storage: `path.join(PATHS.data, "uploads", <server-local YYYY-MM-DD>)`; never deleted automatically; never overwrite an existing file or folder.
- The new route must run `apiRequestRefusal(request)` first and return the same `403 { error }` JSON as `proxy.ts`. The Proxy exemption is exact (`/api/attachments` with optional trailing slash only).
- No upload write may escape the uploads folder.
- Send (chat composer) and Start (home box) are disabled while any upload runs.
- Folder: insert one directory reference (`directoryReferencePath(root)`) if at least one item under it was saved; notice names the failures.
- Copy (exact): progress `Uploading 3 of 12…`; partial `2 of 12 files couldn't be uploaded: a.pdf, b.png`; all failed `The upload failed. Try again.`; empty picked folder `That folder is empty.`; gone target `Upload finished, but the draft it was for is closed.`; over cap `That's more than the 500 MB upload limit. Nothing was uploaded.`; restricted file access ` File access is limited — add <uploads folder> in Settings so the agent can read uploads.` (appended); browser paperclip tooltip `Upload files or a folder`; browser drop indicator `Drop to upload files`.
- Run tests with `NODE_ENV=test npx tsx --test <file>`; whole suite `npm test`; also `npm run typecheck` and `npm run lint` must pass.
- Commit messages: conventional style (`feat(attachments): …`), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **DataTransfer read after an `await`.** Real browsers empty `dataTransfer.items` once the drop handler returns; entries must be captured synchronously (`entriesFromDataTransfer`) before any await. Test in Task 5.
2. **Awkward filenames** (`week 3 #1 ?&%.pdf`, `日本語.pdf`, names with `+`) must survive URL encoding and land with the exact name. Test in Task 1/2.
3. **Same name twice** (same day, same batch or concurrent batches) must suffix (`notes (2).pdf`, `Lecture (2)/`), never overwrite. Test in Task 1.
4. **Aborted / failing request body mid-stream** must leave no temp or partial file. Test in Task 1.
5. **Large folders via drag**: `readEntries()` returns at most ~100 entries per call; the walker must loop until an empty batch. Test in Task 3.

---

### Task 1: Server storage module

**Files:**
- Create: `lib/attachment-upload-limits.ts`
- Create: `src/server/attachment-uploads.ts`
- Test: `tests/attachment-uploads.test.ts`

**Interfaces:**
- Produces:
  - `lib/attachment-upload-limits.ts`: `export const MAX_ATTACHMENT_BATCH_BYTES = 500 * 1024 * 1024;` and `export const MAX_ATTACHMENT_BATCH_LABEL = "500 MB";`
  - `export class AttachmentUploadError extends Error { constructor(message: string, readonly status: 400 | 409 | 413) }`
  - `export function uploadSegments(name: string): string[]` — splits on `/`, throws `AttachmentUploadError(…, 400)` for: empty name, any segment that is empty, `.`, `..`, contains `\`, `:`, NUL or control chars (`/[\u0000-\u001f\u007f]/`), or exceeds 255 UTF-8 bytes.
  - `export function isUploadBatchId(batch: string): boolean` — `/^[A-Za-z0-9-]{8,64}$/`.
  - `export async function saveAttachmentUpload(input: { batch: string; name: string; directory: boolean; body: ReadableStream<Uint8Array> | null; declaredBytes?: number }, options: { uploadsRoot: string; now?: () => Date; maxBatchBytes?: number }): Promise<{ path: string; root: string }>` (`maxBatchBytes` defaults to `MAX_ATTACHMENT_BATCH_BYTES`; tests lower it)
  - `export function resetAttachmentBatches(): void` (tests only).

Behaviour of `saveAttachmentUpload`:
- Date folder = `<uploadsRoot>/<YYYY-MM-DD local of now() at the batch's first request>`, created recursively. The batch keeps its date for later requests.
- Module-level `Map<batch, { date; bytes; roots: Map<topSegment, reservedName>; expires }>`, entries expire 1 hour after last use (prune on each call).
- Top-level name reservation: single segment file → link a temp file to `<name>`, then `<stem> (2)<ext>`, `(3)`…, on `EEXIST` (`path.extname` for ext). Multi-segment (folder) or `directory` → `fs.mkdir` non-recursive of `<name>`, `<name> (2)`, … on `EEXIST`; remembered in the batch map so every later item with that top segment reuses it.
- File bodies stream to `<dateDir>/.lh-upload-<randomUUID>.part` (create with `wx`), counting bytes. If `declaredBytes` or the running count would make the batch exceed `MAX_ATTACHMENT_BATCH_BYTES` → stop, delete temp, throw 413. Any stream error → delete temp, rethrow. Success → `fs.link(temp, final)` (never overwrites) then unlink temp; nested parents `mkdir -p` inside the reserved root; `EEXIST` inside a folder → 409 `A file with that name was already uploaded in this folder.`
- `directory: true` → body must be empty (non-empty → 400); creates the directory (reserving the top segment as above, nested via `mkdir -p`); `path` = that directory.
- After resolving, assert the final path `isWithin` the uploads root (from `src/agent/tools/file-access.ts`) or throw 400.
- Returns `{ path: absolute saved path, root: reserved top-level file or folder path }`.

- [ ] **Step 1: Write failing tests** in `tests/attachment-uploads.test.ts` using a `fs.mkdtempSync` uploads root and a fixed `now`:
  - `saves a loose file under uploads/<date>/ and returns path === root` (bytes equal input; date dir `2026-12-06`).
  - `suffixes a second same-name file instead of overwriting` → second path ends `notes (2).pdf`, first file contents unchanged; `.bashrc`-style name → `.bashrc (2)`.
  - `keeps awkward names exactly` for `week 3 #1 ?&%+.pdf` and `日本語.pdf`.
  - `places all items of one folder batch under one reserved folder` → `Lecture/a.pdf`, `Lecture/sub/b.pdf` share root `…/Lecture`; a second batch with `Lecture/a.pdf` gets root `…/Lecture (2)`.
  - `rejects unsafe names with 400` for `""`, `../x`, `a/../b`, `/abs`, `a\\b`, `C:x`, `a\u0001b`, `a//b`, and a 256-byte segment; nothing written.
  - `refuses a batch over the cap with 413 and leaves no temp file` (use `declaredBytes` over cap, and a second case with a small cap injected by streaming two files whose sum exceeds it — make the cap overridable via `options.maxBatchBytes?: number` defaulting to `MAX_ATTACHMENT_BATCH_BYTES`).
  - `removes the temp file when the body stream errors` (ReadableStream that enqueues a chunk then errors) → no `.part` files, no final file.
  - `creates an empty directory item` (`directory: true`, null body) → directory exists, `path` is it; non-empty body with `directory: true` → 400.
  - `409 for a duplicate file inside the same folder batch`.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/attachment-uploads.test.ts` — expect FAIL (module not found).
- [ ] **Step 3: Implement** the two files per the Interfaces above (import `PATHS` is NOT needed here; the root is injected).
- [ ] **Step 4: Run** the same command — expect all PASS. Run `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(attachments): store browser uploads under data/uploads`.

### Task 2: Route, Proxy exemption, readability check

**Files:**
- Create: `app/api/attachments/route.ts`
- Modify: `src/server/attachment-uploads.ts` (add route factory), `src/server/index.ts` (export), `proxy.ts:21-23` (matcher)
- Test: `tests/attachment-upload-route.test.ts`

**Interfaces:**
- Consumes: Task 1 exports; `apiRequestRefusal` (`src/server/desktop-access.ts`); `fileAccessPolicy` (`src/server/file-access.ts`); `resolvePolicy`, `isWithin`, `realSourcePath` (`src/agent/tools/file-access.ts`); `PATHS` (`config.ts`).
- Produces:
  - `export function uploadsReadable(uploadsRoot: string, policy: () => FileAccessPolicy): boolean` — `true` when not restricted or when `realSourcePath(uploadsRoot)` is within a resolved allowed folder; `false` on any policy error.
  - `export function createAttachmentUploadRoute(options?: { uploadsRoot?: () => string; policy?: () => FileAccessPolicy; env?: Record<string, string | undefined>; now?: () => Date }): { PUT(request: Request): Promise<Response> }` — defaults: `path.join(PATHS.data, "uploads")`, server `fileAccessPolicy`, `process.env`.
  - HTTP contract: `PUT /api/attachments?batch=<id>&name=<encodeURIComponent(relative/path)>[&directory=1]`, raw body. `200 { path, root, readable, uploads }` (`uploads` = uploads root). Errors: `403 { error }` (refusal, checked first, before reading the body), `400`/`409`/`413 { error }` from `AttachmentUploadError`, `400` for missing/invalid `batch` or `name`, `500 { error: "Could not save the upload." }` otherwise. All responses `Cache-Control: no-store`. Pass `Number(content-length)` as `declaredBytes` when present.
  - `app/api/attachments/route.ts`: `runtime = "nodejs"`, `dynamic = "force-dynamic"`, `export const PUT = createAttachmentUploadRoute().PUT`, with a one-line comment that the route skips Proxy body cloning, not the API policy.
  - `proxy.ts` matcher becomes `"/api/((?!plugins/[^/]+/documents/markdown/?$|attachments/?$).*)"`; update the comment above it.

- [ ] **Step 1: Write failing tests** (copy the `proxyMatches` helper from `tests/plugin-document-proxy.test.ts`):
  - `Proxy skips only /api/attachments` → not matched: `/api/attachments`, `/api/attachments/`, `/api/attachments?batch=x`; matched: `/api/attachments/x`, `/api/attachmentsx`, `/api/attachments.json`, `/api/plugins/x/attachments`, and the existing document-route expectations still hold (run that file too).
  - `refuses cross-site writes before touching disk` → request with `origin: http://evil.example` and `sec-fetch-site: cross-site` → 403 and the uploads root stays empty.
  - `round-trips an awkward name through the query string` → `name=encodeURIComponent("week 3 #1 ?&%+.pdf")` → 200, `path` basename equals it, file bytes match.
  - `reports readable=false when file access is restricted elsewhere` (policy `{ restricted: true, folders: [otherTmpDir] }`) and `readable=true` when the uploads root is inside an allowed folder or unrestricted; `uploads` equals the root.
  - `maps errors to status codes` → bad batch 400, `../x` 400, `content-length` over cap 413.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/attachment-upload-route.test.ts tests/plugin-document-proxy.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the factory, route file, export, and matcher change.
- [ ] **Step 4: Run** the same command — expect PASS; then `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(attachments): add the streamed PUT /api/attachments route`.

### Task 3: Client upload helper and uploading state

**Files:**
- Create: `components/browser-attachments.ts`
- Test: `tests/browser-attachments.test.ts`

**Interfaces:**
- Consumes: HTTP contract from Task 2; `MAX_ATTACHMENT_BATCH_BYTES`, `MAX_ATTACHMENT_BATCH_LABEL` (Task 1); `directoryReferencePath` (`src/core`).
- Produces:
  - `export type UploadItem = { kind: "file"; file: File; relativePath: string } | { kind: "directory"; relativePath: string };`
  - `export type UploadOutcome = { paths: string[]; failed: string[]; attempted: number; readable: boolean; uploadsFolder: string | null };` (`failed` holds relative paths; `attempted` = item count)
  - `export class UploadTooLargeError extends Error {}`
  - `export async function uploadAttachments(items: UploadItem[], options?: { onProgress?: (current: number, total: number) => void; fetchImpl?: typeof fetch }): Promise<UploadOutcome>` — sums file sizes first; over cap → throw `UploadTooLargeError` with no request. One `crypto.randomUUID()` batch; requests strictly sequential, `onProgress(i + 1, total)` before each. Paths in order of first appearance of each top segment: a single-segment file → its `path`; any top segment with nested items or a directory item → one `directoryReferencePath(root)` if any of its items succeeded. A non-2xx or network error marks that item failed and continues. `readable` = every successful response's `readable`; `uploadsFolder` from responses.
  - `export function entriesFromDataTransfer(items: ArrayLike<DataTransferItem>): (FileSystemEntry | File)[]` — synchronous; `webkitGetAsEntry()` per `kind === "file"` item, falling back to `getAsFile()`.
  - `export async function itemsFromEntries(entries: (FileSystemEntry | File)[]): Promise<UploadItem[]>` — walks directories (loop `readEntries` until an empty batch), relative paths from `fullPath` without the leading `/`; empty directories → `directory` items.
  - `export function itemsFromFileList(files: Iterable<File>, folder: boolean): UploadItem[]` — folder uses `webkitRelativePath || name`.
  - `export function uploadProgressNotice(current: number, total: number): string` → `Uploading 3 of 12…`
  - `export function uploadNotice(outcome: UploadOutcome): string` — `""` when all saved and readable; `The upload failed. Try again.` when nothing saved; partial `2 of 12 files couldn't be uploaded: a.pdf, b.png` (basenames, first 5 then `and N more`); restricted suffix as in Global Constraints. Parts joined with one space.
  - `export const UPLOAD_TOO_LARGE_NOTICE` (exact copy above, built from the label).
  - `export function useAttachmentUploading(): boolean` (`useSyncExternalStore`, server snapshot `false`) and `export function attachmentUploadInProgress(): boolean` — backed by a module counter that `uploadAttachments` increments at start and decrements in `finally`.

- [ ] **Step 1: Write failing tests** with a fake `fetchImpl` recording URLs:
  - `uploads loose files sequentially and returns their paths` (URL has `batch`, encoded `name`; progress calls `[1,2],[2,2]`).
  - `a folder becomes one directory reference even when one file fails` → paths `["/srv/uploads/2026-12-06/Lecture/"]`, `failed: ["Lecture/b.png"]`; notice `1 of 3 files couldn't be uploaded: b.png`.
  - `nothing saved → no paths and "The upload failed. Try again."`
  - `over the cap throws UploadTooLargeError before any request` (fake File sizes via `Object.defineProperty(file, "size", …)`).
  - `restricted file access appends the Settings hint with the uploads folder`.
  - `attachmentUploadInProgress is true only while uploading` (check inside the fake fetch, and after a rejected request).
  - `itemsFromEntries loops readEntries across batches and keeps empty folders` (fake directory entry whose reader returns 2 non-empty batches then `[]`, plus an empty subfolder).
  - `itemsFromFileList uses webkitRelativePath for folders`.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/browser-attachments.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** `components/browser-attachments.ts` (no `"use client"` needed unless the hook requires it — follow neighbouring modules).
- [ ] **Step 4: Run** — expect PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(attachments): browser upload helper with progress and send lock`.

### Task 4: Browser paperclip and Send/Start lock

**Files:**
- Modify: `components/attach-files-button.tsx`, `components/composer.tsx` (`enterAction`, `Composer`), `components/home.tsx:115-122,286-292`
- Test: `tests/composer-attach.test.tsx`, `tests/render-minimal-home.test.tsx` if it asserts the disabled paperclip

**Interfaces:**
- Consumes: Task 3 exports.
- Produces: `enterAction(state: { busy: boolean; canSend: boolean; nextProblem?: boolean; uploading?: boolean })` — same as today, except a `"send"` result becomes `"none"` when `uploading` is true.

Changes:
- Paperclip: never `aria-disabled` in the browser; `Hint` label `Upload files or a folder` (browser) / unchanged on desktop; menu Files/Folder in both. Browser Files → existing picker; browser Folder → a new hidden `<input type="file" multiple webkitdirectory data-testid="attach-folder-input">`; empty result → `That folder is empty.`. Browser picks call `uploadAttachments`, show `uploadProgressNotice` in the existing notice popup, capture `editorRef.current` before uploading, and on finish dispatch `INSERT_FILE_PATHS_EVENT` only if that editor is still connected and still `editorRef.current`, else notice `Upload finished, but the draft it was for is closed.`; final notice = `uploadNotice(outcome)` (popup closes when empty); `UploadTooLargeError` → `UPLOAD_TOO_LARGE_NOTICE`. Clicks are ignored while `useAttachmentUploading()` is true. Desktop code paths unchanged. Remove the `BROWSER_NOTICE` import.
- Composer: `const uploading = useAttachmentUploading()`; pass to `enterAction`; Send button `disabled={(!busy && !canSend) || (canSend && uploading)}`.
- Home: `const uploading = useAttachmentUploading()`; Start `disabled={… || busy || uploading}`; `start()` returns early when `attachmentUploadInProgress()`.

- [ ] **Step 1: Update/write failing tests** in `tests/composer-attach.test.tsx` (extend the fixture with `fetch` stub support for `desktop: false`):
  - Replace `server render is the browser case…disabled-looking paperclip` with `server render: an enabled paperclip between the input and Send` (no `aria-disabled="true"`; order and any-file-type assertions kept).
  - Replace `browser: the button stays inert…` with `browser: Files uploads and inserts the server paths at the caret` (stub fetch returns `{ path: "/srv/uploads/2026-12-06/a.pdf", root: same, readable: true, uploads: "/srv/uploads" }`; value becomes `read \`/srv/uploads/2026-12-06/a.pdf\` this` style via `quoteFilePath`).
  - `browser: Folder uploads via the directory picker and inserts one folder reference` (files with `webkitRelativePath` `Lecture/a.pdf`, `Lecture/sub/b.pdf` → one `…/Lecture/` chip).
  - `browser: an empty folder pick shows "That folder is empty."`
  - `browser: Send is disabled and Enter does not send while uploading` (fetch held on a deferred promise; assert button `disabled`, a `keydown` Enter leaves `sends === 0`; resolve, then Send works).
  - `enterAction blocks send but not stop while uploading` (pure: `{busy:false,canSend:true,uploading:true}` → `"none"`; `{busy:true,canSend:false,uploading:true}` → `"stop"`).
  - Existing desktop tests stay green unchanged.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/composer-attach.test.tsx tests/render-minimal-home.test.tsx` — expect the new tests to FAIL.
- [ ] **Step 3: Implement** the changes above.
- [ ] **Step 4: Run** — expect PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(attachments): enable the browser paperclip with uploads`.

### Task 5: Browser drag-and-drop, docs

**Files:**
- Modify: `components/file-path-drop-zone.tsx`, `components/dictation.tsx:241-246`, `README.md:34`, `docs/getting-started.md:40`
- Test: `tests/file-path-drop-zone.test.tsx`

**Interfaces:**
- Consumes: Task 3 exports.
- Produces: `export function capturePrimaryInput(): { append(text: string): boolean } | null` in `components/dictation.tsx` — captures `questionTarget ?? composerTarget` now; `append` returns `false` without calling when that target is no longer the registered `questionTarget` or `composerTarget`.

Changes:
- Drop zone browser branch (no `window.lh?.getPathForFile`): in `onDrop`, synchronously call `entriesFromDataTransfer(event.dataTransfer.items)` and capture the target (focused `[data-file-path-input]` inside the zone, else `capturePrimaryInput()`); no target → `Open a chat to attach file paths.` and no upload; an upload already running → `Wait for the current upload to finish.`. Then `itemsFromEntries` → `uploadAttachments` with progress notices; insert via `INSERT_FILE_PATHS_EVENT` on the captured editor (if still connected) or `captured.append(paths.map(quoteFilePath).join(" "))`; gone → `Upload finished, but the draft it was for is closed.`; final notice `uploadNotice(outcome)`; `UploadTooLargeError` → `UPLOAD_TOO_LARGE_NOTICE`.
- Indicator text in the browser: `Drop to upload files`. Desktop branch unchanged. Delete the now-unused `BROWSER_NOTICE` export.
- Docs: README "Bring your files" and getting-started attachment paragraph say the desktop app attaches by path (nothing copied) while the browser uploads a copy to `data/uploads/<date>/` on the server (under `LH_DATA_DIR` when set), kept until you delete it, at most 500 MB per upload; Files, Folder and drag-and-drop all work in the browser; if File access is restricted, add the uploads folder so the agent can read uploads.

- [ ] **Step 1: Update/write failing tests** in `tests/file-path-drop-zone.test.tsx` (fixture: browser case gets a stubbed `fetch` and `DataTransferItem`s with `webkitGetAsEntry`):
  - Replace `browser drop … explains desktop-only local paths…` with `browser drop uploads files and appends their server paths to the primary input` (navigation still prevented, indicator reads `Drop to upload files`, `appends` equals the quoted server path).
  - `browser drop captures entries before awaiting` — the fake DataTransfer's `items` become empty right after the drop handler returns synchronously; the upload still sends the file.
  - `browser drop of a folder inserts one folder reference, including an empty subfolder request` (`directory=1` seen in fetch URLs).
  - `browser drop whose target chat closed before finishing shows the closed-draft notice` (unregister the primary target while fetch is pending).
  - Adjust `nested enter/leave depth…` to stub fetch so its notice assertion holds.
  - Desktop drop tests unchanged and green.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/file-path-drop-zone.test.tsx` — expect FAIL.
- [ ] **Step 3: Implement** drop zone, `capturePrimaryInput`, docs.
- [ ] **Step 4: Run** the file, then the full gate: `npm test && npm run typecheck && npm run lint` — expect all PASS.
- [ ] **Step 5: Commit** `feat(attachments): upload dropped files in the browser and document it`.
