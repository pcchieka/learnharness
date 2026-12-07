import React, { act } from "react";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { FilePathDropZone } from "../components/file-path-drop-zone.tsx";
import { useDictationTarget } from "../components/dictation.tsx";
import { PathInput } from "../components/path-input.tsx";
import { readPathInput, restorePathSelection } from "../components/path-input-dom.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";
import { attachmentUploadInProgress } from "../components/browser-attachments.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/** No native DataTransfer/Selection in linkedom. These shims exercise React's
 * real bubbling handlers and the editor's logical caret contract, not OS drag. */
async function fixture({ desktop = true, claimed = true, onContentRoot, fetchStub }: {
	desktop?: boolean;
	fetchStub?: (url: string) => Promise<Response>;
	claimed?: boolean;
	onContentRoot?: (element: HTMLElement | null) => void;
} = {}) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	const selection = {
		anchorNode: null as Node | null, anchorOffset: 0, focusNode: null as Node | null, focusOffset: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	const resolved: File[] = [];
	const backingPaths = new Map<File, string | Error>();
	const appends: string[] = [];
	const append = (text: string) => { appends.push(text); };
	const rebound: string[] = [];
	let currentAppend = append;
	let byteReads = 0;
	let uploads = 0;
	let submits = 0;
	let keys = 0;
	let value = "readthis";
	let claim = claimed;
	const bridge = desktop ? { getPathForFile(file: File) {
		resolved.push(file);
		const result = backingPaths.get(file);
		if (result instanceof Error) throw result;
		return result ?? "";
	} } : undefined;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		React, window: win, document: doc, Node: win.Node, HTMLElement: win.HTMLElement, Element: win.Element,
		Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: fetchStub ?? (() => { uploads++; throw new Error("No network expected for file drops"); }),
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: next });
	}
	const oldBridge = Object.getOwnPropertyDescriptor(win, "lh");
	Object.defineProperty(win, "lh", { configurable: true, value: bridge });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	let claimantMounted = true;
	function Claimant() {
		useDictationTarget(currentAppend, claim);
		return null;
	}
	function Harness() {
		return <>
			{claimantMounted && <Claimant />}
			<aside data-testid="sidebar">Sidebar</aside>
			<FilePathDropZone onContentRoot={onContentRoot}>
				<form onSubmit={(event) => { event.preventDefault(); submits++; }}>
					<PathInput data-testid="editor" value={value} onValueChange={(next) => { value = next; draw(); }} onKeyDown={() => { keys++; }} />
					<button type="button" data-testid="elsewhere">Elsewhere</button>
					<div data-testid="content">Content away from the input</div>
				</form>
			</FilePathDropZone>
		</>;
	}
	function draw() { root.render(<Harness />); }
	await act(async () => { draw(); });
	cleanup = async () => {
		await act(async () => { root.unmount(); });
		if (oldBridge) Object.defineProperty(win, "lh", oldBridge);
		else delete (win as unknown as Record<string, unknown>).lh;
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	const editor = doc.querySelector<HTMLElement>('[data-testid="editor"]')!;
	function file(name: string, path?: string | Error) {
		const result = new File(["synthetic bytes must never be read"], name, { type: "application/pdf" });
		for (const method of ["text", "arrayBuffer", "stream"] as const) {
			Object.defineProperty(result, method, { value: () => { byteReads++; throw new Error("No file content reads"); } });
		}
		if (path !== undefined) backingPaths.set(result, path);
		return result;
	}
	function entryFile(name: string, source: File, parent = "") {
		return { isFile: true, isDirectory: false, name, fullPath: `${parent}/${name}`, file: (ok: (f: File) => void) => ok(source) };
	}
	function entryDir(name: string, children: unknown[], parent = "") {
		return { isFile: false, isDirectory: true, name, fullPath: `${parent}/${name}`, createReader() {
			let done = false;
			return { readEntries(ok: (e: unknown[]) => void) { const batch = done ? [] : children; done = true; ok(batch); } };
		} };
	}
	function entryTransfer(entries: unknown[]) {
		const items = entries.map((entry) => ({ kind: "file", getAsFile: () => null, webkitGetAsEntry: () => entry }));
		return { types: ["Files"], files: Object.assign([] as File[], { item: (_index: number): File | null => null }), items: items as unknown as ReturnType<typeof transfer>["items"], dropEffect: "none" };
	}
	function transfer(files: File[], directories: number[] = [], types = ["Files"]) {
		return {
			types,
			files: Object.assign([...files], { item: (index: number) => files[index] ?? null }),
			items: files.map((file, index) => ({ kind: "file", type: file.type, getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: directories.includes(index), isFile: !directories.includes(index) }) })),
			dropEffect: "none",
		};
	}
	async function event(type: string, dataTransfer = transfer([]), target: Element = doc.querySelector('[data-testid="content"]')!) {
		const event = Object.assign(new win.Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
		await act(async () => { target.dispatchEvent(event); });
		return event;
	}
	return {
		doc, editor, appends, resolved, file, transfer, event, entryFile, entryDir, entryTransfer,
		get value() { return value; },
		async settle() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); },
		async unclaim() { claim = false; await act(async () => { draw(); }); },
		async unmountClaimant() { claimantMounted = false; await act(async () => { draw(); }); },
		/** Same claim, new callback identity (an inline arrow re-registering on render). */
		async rebind() { currentAppend = (text: string) => { rebound.push(text); }; await act(async () => { draw(); }); },
		rebound,
		get status() { return doc.querySelector('[role="status"]')?.textContent ?? ""; },
		focusEditor(offset: number) {
			editor.focus();
			restorePathSelection(editor, { anchor: offset, focus: offset });
			doc.dispatchEvent(new win.Event("selectionchange"));
		},
		assertPathOnly() { assert.equal(byteReads, 0); assert.equal(uploads, 0); assert.equal(submits, 0); assert.equal(keys, 0); },
	};
}

test("desktop drop inserts quoted paths at the focused editor caret instead of the dictation claimant", async () => {
	const f = await fixture();
	f.focusEditor(4);
	const paths = ["/actual/course notes.pdf", "C:\\course\\chapter`one.pdf", "\\\\host\\share\\図.png"];
	const files = paths.map((path, index) => f.file(`display-name-${index}.pdf`, path));
	const dropped = await f.event("drop", f.transfer(files));
	assert.equal(dropped.defaultPrevented, true);
	assert.equal(f.value, `read ${paths.map(quoteFilePath).join(" ")} this`);
	assert.equal(readPathInput(f.editor), f.value);
	assert.equal(f.doc.activeElement, f.editor);
	assert.deepEqual(f.appends, [], "focused editor wins over the registered question field");
	assert.deepEqual(f.resolved, files, "only Electron's full path, never File.name, enters the draft");
	assert.equal(f.status, "", "successful file attachment is silent");
	f.assertPathOnly();
});

test("a successful drop clears an earlier failure without replacing it with a confirmation bubble", async () => {
	const f = await fixture();
	await f.event("drop", f.transfer([f.file("virtual.pdf")]));
	assert.match(f.status, /No local file paths were available/);
	await f.event("drop", f.transfer([f.file("valid.pdf", "/existing/valid.pdf")]));
	assert.deepEqual(f.appends, ["`/existing/valid.pdf`"]);
	assert.equal(f.doc.querySelector('[role="status"]'), null);
	f.assertPathOnly();
});

test("unfocused drop uses the dictation target registry, not the last focused editor", async () => {
	const f = await fixture();
	f.focusEditor(4);
	f.doc.querySelector<HTMLElement>('[data-testid="elsewhere"]')!.focus();
	const paths = ["~/notes one.pdf", "/tmp/notes`final`"];
	await f.event("drop", f.transfer(paths.map((path) => f.file("not-a-physical-path.pdf", path))));
	assert.deepEqual(f.appends, [paths.map(quoteFilePath).join(" ")]);
	assert.equal(f.value, "readthis", "saved editor caret must not override current default target");
	f.assertPathOnly();
});

function saved(url: string) {
	const query = new URL(url, "http://x").searchParams;
	const name = query.get("name")!;
	const folder = name.includes("/") ? name.split("/")[0]! : null;
	return new Response(JSON.stringify({ path: `/data/uploads/d/${name}`, root: folder ? `/data/uploads/d/${folder}` : "/data/uploads/d", readable: true, uploads: "/data/uploads" }), { status: 200 });
}

test("browser drop uploads files and appends their server paths to the primary input", async () => {
	const urls: string[] = [];
	const f = await fixture({ desktop: false, fetchStub: async (url) => { urls.push(url); return saved(url); } });
	const source = f.file("notes.pdf");
	const transfer = f.entryTransfer([f.entryFile("notes.pdf", source)]);
	const enter = await f.event("dragenter", transfer);
	assert.equal(enter.defaultPrevented, true);
	assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]')!.textContent, "Drop to upload files");
	assert.equal((await f.event("dragover", transfer)).defaultPrevented, true);
	assert.equal(transfer.dropEffect, "copy");
	const drop = await f.event("drop", transfer);
	assert.equal(drop.defaultPrevented, true);
	assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
	await f.settle();
	assert.equal(urls.length, 1);
	assert.deepEqual(f.appends, [quoteFilePath("/data/uploads/d/notes.pdf")]);
	assert.equal(f.status, "");
	assert.deepEqual(f.resolved, []);
});

test("browser drop captures entries before awaiting", async () => {
	const urls: string[] = [];
	const f = await fixture({ desktop: false, fetchStub: async (url) => { urls.push(url); return saved(url); } });
	const transfer = f.entryTransfer([f.entryFile("a.pdf", f.file("a.pdf"))]);
	const original = transfer.items;
	// Real browsers empty dataTransfer.items once the handler returns.
	const handler = (event: Event) => { queueMicrotask(() => { transfer.items = []; }); void original; void event; };
	f.doc.querySelector("main")!.addEventListener("drop", handler);
	await f.event("drop", transfer);
	await f.settle();
	assert.equal(urls.length, 1);
	assert.deepEqual(f.appends, [quoteFilePath("/data/uploads/d/a.pdf")]);
});

test("browser drop of a folder inserts one folder reference, including an empty subfolder request", async () => {
	const urls: string[] = [];
	const f = await fixture({ desktop: false, fetchStub: async (url) => { urls.push(url); return saved(url); } });
	const folder = f.entryDir("course", [f.entryFile("a.pdf", f.file("a.pdf"), "/course"), f.entryDir("empty", [], "/course")]);
	await f.event("drop", f.entryTransfer([folder]));
	await f.settle();
	assert.ok(urls.some((url) => url.includes("directory=1")), "the empty subfolder is requested");
	assert.deepEqual(f.appends, ["`/data/uploads/d/course/`"]);
});

test("browser drop whose target chat closed before finishing shows the closed-draft notice", async () => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const f = await fixture({ desktop: false, fetchStub: async (url) => { await gate; return saved(url); } });
	await f.event("drop", f.entryTransfer([f.entryFile("a.pdf", f.file("a.pdf"))]));
	await f.settle();
	await f.unclaim();
	release();
	await f.settle();
	assert.deepEqual(f.appends, []);
	assert.match(f.status, /Upload finished, but the draft it was for is closed\./);
});

test("browser drop whose claim re-registers mid-upload inserts through the current callback", async () => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const f = await fixture({ desktop: false, fetchStub: async (url) => { await gate; return saved(url); } });
	await f.event("drop", f.entryTransfer([f.entryFile("a.pdf", f.file("a.pdf"))]));
	await f.settle();
	await f.rebind();
	release();
	await f.settle();
	assert.deepEqual(f.appends, []);
	assert.deepEqual(f.rebound, [quoteFilePath("/data/uploads/d/a.pdf")]);
	assert.equal(f.status, "");
});

test("browser drop whose claimant unmounted mid-upload reports the draft closed", async () => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const f = await fixture({ desktop: false, fetchStub: async (url) => { await gate; return saved(url); } });
	await f.event("drop", f.entryTransfer([f.entryFile("a.pdf", f.file("a.pdf"))]));
	await f.settle();
	await f.unmountClaimant();
	release();
	await f.settle();
	assert.deepEqual(f.appends, []);
	assert.match(f.status, /Upload finished, but the draft it was for is closed\./);
});

test("browser drop holds the send lock and says so while a dropped folder is still being read", async () => {
	let open!: () => void;
	const scanned = new Promise<void>((resolve) => { open = resolve; });
	const f = await fixture({ desktop: false, fetchStub: async (url) => saved(url) });
	const child = f.entryFile("a.pdf", f.file("a.pdf"), "/course");
	let reads = 0;
	const slow = { isFile: false, isDirectory: true, name: "course", fullPath: "/course", createReader: () => ({
		readEntries(ok: (e: unknown[]) => void) { const batch = reads++ === 0 ? [child] : []; void scanned.then(() => ok(batch)); },
	}) };
	await f.event("drop", f.entryTransfer([slow]));
	await f.settle();
	assert.equal(attachmentUploadInProgress(), true, "Send stays locked during the folder scan");
	assert.equal(f.status, "Preparing upload…");
	await f.event("drop", f.entryTransfer([f.entryFile("b.pdf", f.file("b.pdf"))]));
	assert.equal(f.status, "Wait for the current upload to finish.");
	open();
	await f.settle();
	assert.equal(attachmentUploadInProgress(), false);
	assert.deepEqual(f.appends, ["`/data/uploads/d/course/`"]);
});

test("browser drop whose entries can't be read synchronously shows the failure notice, not an unhandled rejection", async () => {
	const rejections: unknown[] = [];
	const onRejection = (reason: unknown) => { rejections.push(reason); };
	process.on("unhandledRejection", onRejection);
	try {
		const f = await fixture({ desktop: false, fetchStub: async (url) => saved(url) });
		const transfer = f.entryTransfer([]);
		transfer.items = [{ kind: "file", getAsFile: () => null, webkitGetAsEntry: () => { throw new Error("entry gone"); } }] as unknown as typeof transfer.items;
		await f.event("drop", transfer);
		await f.settle();
		assert.equal(f.status, "The upload failed. Try again.");
		assert.equal(attachmentUploadInProgress(), false);
		assert.deepEqual(f.appends, []);
		assert.deepEqual(rejections, []);
	} finally {
		process.off("unhandledRejection", onRejection);
	}
});

test("browser drop with no chat open uploads nothing", async () => {
	let calls = 0;
	const f = await fixture({ desktop: false, claimed: false, fetchStub: async (url) => { calls++; return saved(url); } });
	await f.event("drop", f.entryTransfer([f.entryFile("a.pdf", f.file("a.pdf"))]));
	await f.settle();
	assert.equal(calls, 0);
	assert.match(f.status, /Open a chat to attach file paths\./);
});

test("browser drop shows a failure notice when walking the folder fails", async () => {
	const f = await fixture({ desktop: false, fetchStub: async (url) => saved(url) });
	const broken = { isFile: false, isDirectory: true, name: "x", fullPath: "/x", createReader: () => ({ readEntries: (_ok: unknown, err: (e: Error) => void) => err(new Error("denied")) }) };
	await f.event("drop", f.entryTransfer([broken]));
	await f.settle();
	assert.match(f.status, /The upload failed\. Try again\./);
	assert.deepEqual(f.appends, []);
});

test("mixed files and directories retain one original path each in drop order; invalid paths are skipped", async () => {
	const f = await fixture();
	const files = [
		f.file("virtual.pdf"), f.file("bad.pdf", "relative.pdf"), f.file("broken.pdf", new Error("not backed")),
		f.file("folder", "/directory"), f.file("valid.pdf", "/existing/valid.pdf"),
		f.file("multiline.pdf", "/a\nb.pdf"), f.file("NUL.pdf", "/a\0b.pdf"), f.file("url.pdf", "file:///a.pdf"),
	];
	await f.event("drop", f.transfer(files, [3]));
	assert.deepEqual(f.appends, ["`/directory/` `/existing/valid.pdf`"]);
	assert.equal(f.resolved.includes(files[3]!), true, "a directory resolves through the same OS backing-path bridge");
	assert.match(f.status, /Some dropped items had no available file path/);
	f.assertPathOnly();
});

test("an empty folder attaches once with durable directory syntax, without enumerating descendants", async () => {
	const f = await fixture();
	f.focusEditor(4);
	const folder = f.file("empty folder", "/course/empty folder");
	const transfer = f.transfer([folder], [0]);
	transfer.items[0]!.webkitGetAsEntry = () => ({ isDirectory: true, isFile: false, createReader() { throw new Error("Must not traverse entries"); } });
	await f.event("drop", transfer);
	assert.equal(f.value, "read `/course/empty folder/` this");
	assert.deepEqual(f.resolved, [folder]);
	assert.equal(f.editor.querySelectorAll("[data-file-path-source]").length, 1);
	f.assertPathOnly();
});

test("only known directories gain markers: extensionless files and unavailable metadata are never guessed", async () => {
	const f = await fixture();
	const files = [f.file("README", "/course/README"), f.file("folder.pdf", "/course/folder.pdf"), f.file("unknown", "/course/unknown")];
	const transfer = f.transfer(files, [1]);
	transfer.items[2]!.webkitGetAsEntry = () => { throw new Error("No metadata"); };
	await f.event("drop", transfer);
	assert.deepEqual(f.appends, ["`/course/README` `/course/folder.pdf/` `/course/unknown`"]);
	f.assertPathOnly();
});

test("a drop with no backing paths or no destination has a truthful notice and stages nothing", async () => {
	const f = await fixture({ claimed: false });
	const missing = await f.event("drop", f.transfer([f.file("virtual.pdf")]));
	assert.equal(missing.defaultPrevented, true);
	assert.match(f.status, /No local file paths were available/);
	await f.event("drop", f.transfer([f.file("valid.pdf", "/existing/valid.pdf")]));
	assert.match(f.status, /Open a chat to attach file paths/);
	assert.deepEqual(f.appends, []);
	assert.equal(f.value, "readthis");
	f.assertPathOnly();
});

test("non-file drags stay native; sidebar file drops prevent navigation without attaching", async () => {
	const f = await fixture();
	const plain = f.transfer([], [], ["text/plain"]);
	for (const type of ["dragenter", "dragover", "drop"]) {
		assert.equal((await f.event(type, plain)).defaultPrevented, false);
	}
	const sidebar = f.doc.querySelector('[data-testid="sidebar"]')!;
	assert.equal((await f.event("drop", f.transfer([f.file("notes.pdf", "/existing/notes.pdf")]), sidebar)).defaultPrevented, true);
	assert.deepEqual(f.resolved, []);
	assert.deepEqual(f.appends, []);
	assert.equal(f.status, "");
	f.assertPathOnly();
});

test("nested enter/leave depth keeps the drop overlay until the zone is left; notice is dismissible", async () => {
	const f = await fixture({ desktop: false, fetchStub: async () => new Response("{}", { status: 500 }) });
	const transfer = f.entryTransfer([f.entryFile("notes.pdf", f.file("notes.pdf"))]);
	await f.event("dragenter", transfer);
	await f.event("dragenter", transfer);
	await f.event("dragleave", transfer);
	assert.ok(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'));
	await f.event("dragleave", transfer);
	assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
	await f.event("drop", transfer);
	await f.settle();
	assert.notEqual(f.status, "");
	await act(async () => { f.doc.querySelector<HTMLElement>('[aria-label="Dismiss attachment notice"]')!.click(); });
	assert.equal(f.status, "");
	f.assertPathOnly();
});

test("the host content root reports the real main column and clears on unmount", async () => {
	const seen: (HTMLElement | null)[] = [];
	const f = await fixture({ onContentRoot: (element) => { seen.push(element); } });
	const main = f.doc.querySelector<HTMLElement>("main")!;
	assert.equal(seen.length, 1);
	assert.equal(seen[0], main);
	assert.equal(main.contains(f.doc.querySelector('[data-testid="sidebar"]')), false);
	await cleanup!();
	cleanup = undefined;
	assert.deepEqual(seen, [main, null]);
});

test("production AppShell places the sidebar outside its content-only drop zone", () => {
	const source = readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8");
	const shell = source.slice(source.indexOf("export function AppShell("));
	assert.match(shell, /<SessionsSidebar\s*\/>\s*<FilePathDropZone\b[^>]*>\{children\}<\/FilePathDropZone>/);
	assert.doesNotMatch(shell, /<FilePathDropZone\b[^>]*>[\s\S]*<SessionsSidebar/);
});
