# Web paperclip: attach files by uploading them (design)

Status: draft for owner approval · 2026-12-06

## Intent and why

The owner runs LearnHarness in a browser (often from a Windows PC over
Tailscale, so the browser and the server are different machines) rather than
as the desktop app. In the browser the composer's paperclip is greyed out and
dropping files is refused, because the attachment model is "insert the file's
local path; the agent reads it from disk", and a browser never exposes local
paths. The owner wants the paperclip (and the related ways of attaching) to
work in the browser now; a desktop build may come later.

Since the server can't see the browser's disk, browser attachments must be
**uploaded**: the server saves a copy and the draft gets that copy's
**server-side path**, after which everything downstream (path chips, saved
messages, the agent's `read`/`pdf`/image tools) works unchanged.

## Goals

- In the browser, these all upload and then insert server paths at the caret,
  exactly like desktop chips:
  - Paperclip → **Files** (multiple, any type).
  - Paperclip → **Folder** (whole folder with subfolders; inserts the folder's
    server path as a directory reference, trailing separator).
  - **Drag-and-drop** of files and folders onto the content area
    (`FilePathDropZone`).
- Works in both places the paperclip lives: chat composer
  (`components/composer.tsx`) and the home start box (`components/home.tsx`).
- 500 MB cap per batch (one pick, one folder, or one drop).

## Non-goals

- Desktop behaviour changes. When `window.lh` provides paths, everything stays
  exactly as today (no upload).
- Resumable / chunked uploads, cancel button, upload of pasted clipboard
  images.
- Automatic deletion, quotas, or an uploads-management UI.
- Changing the file-access policy or its protections.

## Anti-goals

- Weakening the API guard: the new route must enforce the same browser
  host/same-origin checks (and desktop secret check) as every other API route.
- Letting an upload write anywhere except inside the uploads folder (no `..`,
  absolute paths, or drive letters from client-supplied names).
- Silently overwriting an existing upload.
- Holding a whole batch in server memory.

## Decisions (made by the owner)

- **Storage:** app data folder, kept forever:
  `PATHS.data/uploads/<YYYY-MM-DD>/…` (i.e. `data/uploads/…` in the repo, or
  under `LH_DATA_DIR` when set). Never deleted automatically.
- **Scope:** Files, Folder, and drag-and-drop all work in the browser.
- **Cap:** 500 MB per batch.
- **Approach:** A — one streamed request per file (below).
- **Send while uploading:** blocked until the upload finishes.
- **Folder with some failed files:** folder path still inserted; notice
  names the failed files.

## Approaches considered

- **A. One streamed request per file (chosen).** Browser sends each file's
  raw bytes to `PUT /api/attachments`; the server streams them to disk and
  returns the saved path. Flat server memory, per-file progress, one failure
  doesn't lose the rest. Needs a route exempt from Proxy (which truncates
  bodies), enforcing the API policy itself — the same pattern as the existing
  `/api/plugins/[id]/documents/markdown` route.
- **B. One multipart request per batch.** Reuses `readBoundedFormData`, least
  code, but buffers up to 500 MB in RAM and only shows "uploading…". Still
  needs the Proxy exemption.
- **C. Resumable chunked uploads.** Robust to dropped connections but a small
  protocol plus cleanup of partial uploads; far more than study files need.

## Design

### Server: `PUT /api/attachments`

- New route `app/api/attachments/route.ts` (`runtime = "nodejs"`,
  `dynamic = "force-dynamic"`), logic in a `src/server/` module so it can be
  unit-tested.
- `proxy.ts` matcher gets an exact exemption for `/api/attachments` (same
  style as the documents route; static literal), and the handler calls
  `apiRequestRefusal(request)` first, returning the same 403 JSON on refusal.
  `tests/plugin-document-proxy.test.ts`-style tests cover that the exemption is
  exact (no `/api/attachments/x`, encoded variants, etc.).
- Request: raw file bytes as the body. Query/headers carry:
  - `batch` — a client-generated id grouping one pick/folder/drop.
  - `name` — the file's relative path within the batch: just the filename for
    Files and loose drops; `Folder/sub/file.ext` for folders.
- Each path segment is validated: non-empty, not `.`/`..`, no `/`, `\`,
  `:`, NUL or control characters, and within OS filename length limits.
  Anything else → 400. The final resolved path must be inside the uploads
  folder (checked after `path.resolve`).
- Placement: `uploads/<YYYY-MM-DD>/<top-level name>`, where the top-level
  name is the file name (Files) or the folder name (Folder). If that top-level
  name already exists, it gets a suffix: `notes (2).pdf`, `Lecture (2)/`. All
  files of one batch that share a top-level folder land in the same
  (possibly suffixed) folder; the server remembers the batch→folder mapping
  in memory for a short time so later files of the same batch reuse it.
- Streaming: body is piped to a temp file in the target folder, counting
  bytes; over 500 MB → abort, delete the temp file, 413. On success, rename
  into place (`wx`-style, never overwriting).
- Response: `{ path: "<absolute server path of the saved file>",
  root: "<absolute server path of the batch's top-level file or folder>" }`.
- Empty folders (only possible via drag-and-drop): the client sends a request
  with an empty body and a `directory=1` flag; the server creates the folder.

### Client: one upload helper used by the paperclip and the drop zone

- A shared helper (e.g. `components/browser-attachments.ts`) takes a list of
  `{ file, relativePath }` (plus empty directories), checks the 500 MB total
  before sending anything (over → notice, nothing uploaded), then uploads
  files **one at a time** with `fetch(PUT)`, reporting progress.
- Result → paths to insert via the existing `INSERT_FILE_PATHS_EVENT`:
  - Files / loose dropped files: each saved file's path.
  - A folder (picked or dropped): one directory reference
    (`directoryReferencePath(root)`), not every file inside.
  - Partial failure (owner decision): insert what succeeded. For a folder,
    the folder path is still inserted if at least one file (or the empty
    directory itself) was saved. The notice names the failures, e.g.
    "2 of 12 files couldn't be uploaded: a.pdf, b.png". If nothing at all was
    saved, nothing is inserted and the notice says the upload failed.
- Insertion follows today's rule: only into the same editor that was active
  when the upload began, and only if it's still connected. (Builder's call,
  owner may correct: the drop zone captures its target editor at drop time
  rather than resolving `appendToPrimaryInput` at the end; if that editor is
  gone when the upload finishes, the notice says "Upload finished, but the
  draft it was for is closed." and nothing is inserted elsewhere.)
- **Send is blocked while uploading (owner decision).** While any upload for
  a composer is running, its Send button (chat composer) / Start button (home
  start box) is disabled and the progress notice is visible. The helper
  exposes an "uploading" state that the paperclip and the drop zone report to
  `composer.tsx` and `home.tsx` (e.g. a small shared store or context keyed by
  editor), combined with their existing busy/disabled logic.

### Paperclip (`components/attach-files-button.tsx`)

- Browser: the button is enabled (no longer `aria-disabled`); tooltip
  "Upload files or a folder"; same Files/Folder menu.
  - Files → the existing hidden `<input type="file" multiple>`.
  - Folder → a second hidden input with `webkitdirectory`; relative paths
    from `webkitRelativePath`. A picked folder with no files → notice
    "That folder is empty." (the browser picker can't report empty folders).
- While uploading, the existing notice popup shows progress
  ("Uploading 3 of 12…"), then closes on success or shows the error.
  The button ignores new clicks during an upload.
- Desktop: unchanged.

### Drop zone (`components/file-path-drop-zone.tsx`)

- Browser: instead of `BROWSER_NOTICE`, collect dropped items with
  `webkitGetAsEntry()`; files go up as loose files, directories are walked
  recursively (including empty subfolders) and go up as folders. Several
  dropped items = one batch. Progress/errors use the drop zone's existing
  notice. Insertion uses the existing primary-input path.
- Desktop: unchanged.

### File-access restriction

When Settings → file access is restricted and the uploads folder isn't in the
allowed list, the agent will refuse to read uploads. Proposal: uploading still
works, and after a successful upload the notice adds one line: "File access is
limited — add `<uploads folder>` in Settings so the agent can read uploads."
No automatic allow-listing.

### Docs

- `README.md` "Bring your files" and `docs/getting-started.md` attachment
  paragraph: say that the desktop app attaches by path (no copy), while the
  browser uploads a copy to `data/uploads/<date>/` on the server, kept until
  you delete it, max 500 MB per upload.
- `BROWSER_NOTICE` text removed or reduced to the paste-a-path hint where it's
  still used.

### Tests

- Server: segment validation, containment, collision suffixes, batch folder
  reuse, 413 over cap with temp file removed, empty-directory creation,
  refusal when `apiRequestRefusal` refuses, exact Proxy exemption.
- Client: batch cap check, folder → single directory reference, partial
  failure insertion + notice (files and folders), Send/Start disabled while
  uploading, browser paperclip enabled with Files/Folder,
  existing desktop tests unchanged (`tests/composer-attach.test.tsx`).

## Left to the builder

- Exact module/file names, query vs header for `batch`/`name`, how long the
  batch→folder mapping lives in memory.
- Date taken from the server's local time.
- Exact progress/error wording beyond what's given above.
