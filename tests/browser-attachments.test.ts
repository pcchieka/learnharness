import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAttachmentUploadRoute, resetAttachmentBatches } from "../src/server/attachment-uploads.ts";
import {
	UPLOAD_TOO_LARGE_NOTICE,
	UploadTooLargeError,
	attachmentUploadInProgress,
	beginAttachmentUpload,
	itemsFromEntries,
	itemsFromFileList,
	uploadAttachments,
	uploadNotice,
	uploadProgressNotice,
	type UploadItem,
} from "../components/browser-attachments.ts";

const UPLOADS = "/srv/uploads/2026-12-06";

function file(name: string, size = 3): File {
	return new File([new Uint8Array(size)], name.split("/").at(-1) ?? name);
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Fake server: saves under UPLOADS, rejects names listed in `fail`. */
function fakeFetch(opts: { fail?: string[]; readable?: boolean; onCall?: (url: URL) => void } = {}) {
	const urls: URL[] = [];
	const fetchImpl = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input), "http://localhost");
		urls.push(url);
		opts.onCall?.(url);
		const name = url.searchParams.get("name") ?? "";
		if (opts.fail?.includes(name)) return json({ error: "nope" }, 500);
		const top = name.split("/")[0];
		return json({
			path: `${UPLOADS}/${name}`,
			root: `${UPLOADS}/${top}`,
			readable: opts.readable ?? true,
			uploads: UPLOADS,
		});
	}) as typeof fetch;
	return { fetchImpl, urls };
}

test("uploads loose files sequentially and returns their paths", async () => {
	const { fetchImpl, urls } = fakeFetch();
	const progress: [number, number][] = [];
	const items: UploadItem[] = [
		{ kind: "file", file: file("a b.pdf"), relativePath: "a b.pdf" },
		{ kind: "file", file: file("c.png"), relativePath: "c.png" },
	];
	const outcome = await uploadAttachments(items, { fetchImpl, onProgress: (c, t) => progress.push([c, t]) });
	assert.deepEqual(outcome.paths, [`${UPLOADS}/a b.pdf`, `${UPLOADS}/c.png`]);
	assert.deepEqual(outcome.failed, []);
	assert.equal(outcome.attempted, 2);
	assert.deepEqual(progress, [[1, 2], [2, 2]]);
	assert.equal(urls[0]!.pathname, "/api/attachments");
	assert.equal(urls[0]!.searchParams.get("name"), "a b.pdf");
	assert.match(urls[0]!.searchParams.get("batch") ?? "", /^[A-Za-z0-9-]{8,64}$/);
	assert.equal(urls[0]!.searchParams.get("batch"), urls[1]!.searchParams.get("batch"));
	assert.equal(uploadNotice(outcome), "");
});

test("uploads work when crypto.randomUUID is unavailable", async () => {
	const original = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID") ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(globalThis.crypto), "randomUUID");
	Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true });
	try {
		const { fetchImpl, urls } = fakeFetch();
		const outcome = await uploadAttachments([{ kind: "file", file: file("a.pdf"), relativePath: "a.pdf" }], { fetchImpl });
		assert.deepEqual(outcome.failed, []);
		assert.match(urls[0]!.searchParams.get("batch") ?? "", /^[A-Za-z0-9-]{8,64}$/);
	} finally {
		delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID;
		if (original) Object.defineProperty(Object.getPrototypeOf(globalThis.crypto), "randomUUID", original);
	}
});

test("a folder becomes one directory reference even when one file fails", async () => {
	const { fetchImpl, urls } = fakeFetch({ fail: ["Lecture/b.png"] });
	const items: UploadItem[] = [
		{ kind: "file", file: file("a.pdf"), relativePath: "Lecture/a.pdf" },
		{ kind: "file", file: file("b.png"), relativePath: "Lecture/b.png" },
		{ kind: "directory", relativePath: "Lecture/empty" },
	];
	const outcome = await uploadAttachments(items, { fetchImpl });
	assert.deepEqual(outcome.paths, [`${UPLOADS}/Lecture/`]);
	assert.deepEqual(outcome.failed, ["Lecture/b.png"]);
	assert.equal(uploadNotice(outcome), "1 of 3 files couldn't be uploaded: b.png");
	assert.equal(urls[2]!.searchParams.get("directory"), "1");
	assert.equal(urls[0]!.searchParams.get("directory"), null);
});

test("nothing saved gives no paths and the failure notice", async () => {
	const { fetchImpl } = fakeFetch({ fail: ["a.pdf", "Dir/x"] });
	const outcome = await uploadAttachments(
		[
			{ kind: "file", file: file("a.pdf"), relativePath: "a.pdf" },
			{ kind: "file", file: file("x"), relativePath: "Dir/x" },
		],
		{ fetchImpl },
	);
	assert.deepEqual(outcome.paths, []);
	assert.equal(uploadNotice(outcome), "The upload failed. Try again.");
});

test("a network error marks the item failed and continues", async () => {
	let n = 0;
	const inner = fakeFetch().fetchImpl;
	const fetchImpl = (async (...args: Parameters<typeof fetch>) => {
		if (n++ === 0) throw new TypeError("offline");
		return inner(...args);
	}) as typeof fetch;
	const outcome = await uploadAttachments(
		[
			{ kind: "file", file: file("a.pdf"), relativePath: "a.pdf" },
			{ kind: "file", file: file("b.pdf"), relativePath: "b.pdf" },
		],
		{ fetchImpl },
	);
	assert.deepEqual(outcome.failed, ["a.pdf"]);
	assert.deepEqual(outcome.paths, [`${UPLOADS}/b.pdf`]);
});

test("over the cap throws UploadTooLargeError before any request", async () => {
	const { fetchImpl, urls } = fakeFetch();
	const big = file("big.bin");
	Object.defineProperty(big, "size", { value: 400 * 1024 * 1024 });
	const big2 = file("big2.bin");
	Object.defineProperty(big2, "size", { value: 200 * 1024 * 1024 });
	await assert.rejects(
		uploadAttachments(
			[
				{ kind: "file", file: big, relativePath: "big.bin" },
				{ kind: "file", file: big2, relativePath: "big2.bin" },
			],
			{ fetchImpl },
		),
		UploadTooLargeError,
	);
	assert.equal(urls.length, 0);
	assert.equal(attachmentUploadInProgress(), false);
	assert.equal(UPLOAD_TOO_LARGE_NOTICE, "That's more than the 500 MB upload limit. Nothing was uploaded.");
});

test("restricted file access appends the Settings hint with the uploads folder", async () => {
	const { fetchImpl } = fakeFetch({ readable: false });
	const outcome = await uploadAttachments([{ kind: "file", file: file("a.pdf"), relativePath: "a.pdf" }], { fetchImpl });
	assert.equal(outcome.readable, false);
	assert.equal(outcome.uploadsFolder, UPLOADS);
	assert.equal(uploadNotice(outcome), `File access is limited — add ${UPLOADS} in Settings so the agent can read uploads.`);
	assert.equal(
		uploadNotice({ ...outcome, failed: ["a.pdf"], attempted: 2 }),
		`1 of 2 files couldn't be uploaded: a.pdf File access is limited — add ${UPLOADS} in Settings so the agent can read uploads.`,
	);
});

test("notice lists the first five failures then counts the rest", () => {
	const failed = ["d/a.pdf", "b", "c", "d", "e", "f", "g"];
	assert.equal(
		uploadNotice({ paths: ["/x"], failed, attempted: 9, readable: true, uploadsFolder: null }),
		"7 of 9 files couldn't be uploaded: a.pdf, b, c, d, e and 2 more",
	);
	assert.equal(uploadProgressNotice(3, 12), "Uploading 3 of 12…");
});

test("attachmentUploadInProgress is true only while uploading", async () => {
	assert.equal(attachmentUploadInProgress(), false);
	const seen: boolean[] = [];
	const { fetchImpl } = fakeFetch({ onCall: () => seen.push(attachmentUploadInProgress()) });
	await uploadAttachments([{ kind: "file", file: file("a"), relativePath: "a" }], { fetchImpl });
	assert.deepEqual(seen, [true]);
	assert.equal(attachmentUploadInProgress(), false);
	const rejecting = (async () => {
		throw new Error("boom");
	}) as typeof fetch;
	await uploadAttachments([{ kind: "file", file: file("a"), relativePath: "a" }], { fetchImpl: rejecting });
	assert.equal(attachmentUploadInProgress(), false);
});

function fileEntry(path: string): FileSystemFileEntry {
	const name = path.split("/").at(-1) ?? path;
	return {
		isFile: true,
		isDirectory: false,
		name,
		fullPath: path,
		file: (cb: (f: File) => void) => cb(new File(["x"], name)),
	} as unknown as FileSystemFileEntry;
}

function dirEntry(path: string, batches: FileSystemEntry[][]): FileSystemDirectoryEntry {
	return {
		isFile: false,
		isDirectory: true,
		name: path.split("/").at(-1),
		fullPath: path,
		createReader: () => {
			let i = 0;
			return { readEntries: (cb: (e: FileSystemEntry[]) => void) => cb(batches[i++] ?? []) };
		},
	} as unknown as FileSystemDirectoryEntry;
}

test("itemsFromEntries loops readEntries across batches and keeps empty folders", async () => {
	const root = dirEntry("/Lecture", [
		[fileEntry("/Lecture/a.pdf"), fileEntry("/Lecture/b.pdf")],
		[dirEntry("/Lecture/empty", []), fileEntry("/Lecture/c.pdf")],
	]);
	const loose = new File(["x"], "loose.txt");
	const items = await itemsFromEntries([root, loose]);
	assert.deepEqual(
		items.map((i) => `${i.kind}:${i.relativePath}`),
		["file:Lecture/a.pdf", "file:Lecture/b.pdf", "directory:Lecture/empty", "file:Lecture/c.pdf", "file:loose.txt"],
	);
});

test("itemsFromFileList uses webkitRelativePath for folders", () => {
	const f = new File(["x"], "a.pdf");
	Object.defineProperty(f, "webkitRelativePath", { value: "Lecture/a.pdf" });
	const g = new File(["x"], "b.pdf");
	assert.equal(itemsFromFileList([f, g], true)[0]!.relativePath, "Lecture/a.pdf");
	assert.equal(itemsFromFileList([f, g], true)[1]!.relativePath, "b.pdf");
	assert.equal(itemsFromFileList([f], false)[0]!.relativePath, "a.pdf");
});

/** Fake server that numbers same-name loose files the way the real one does. */
function numberingFetch() {
	const taken = new Set<string>();
	const fetchImpl = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input), "http://localhost");
		const name = url.searchParams.get("name") ?? "";
		const top = name.split("/")[0]!;
		if (name.includes("/") || url.searchParams.get("directory") === "1") {
			return json({ path: `${UPLOADS}/${name}`, root: `${UPLOADS}/${top}`, readable: true, uploads: UPLOADS });
		}
		let saved = name;
		for (let n = 2; taken.has(saved); n++) saved = name.replace(/(\.[^.]*)?$/, (ext) => ` (${n})${ext}`);
		taken.add(saved);
		return json({ path: `${UPLOADS}/${saved}`, root: `${UPLOADS}/${saved}`, readable: true, uploads: UPLOADS });
	}) as typeof fetch;
	return fetchImpl;
}

test("two same-name loose files each insert their own saved path", async () => {
	const outcome = await uploadAttachments(
		[
			{ kind: "file", file: file("lecture.pdf"), relativePath: "lecture.pdf" },
			{ kind: "file", file: file("lecture.pdf"), relativePath: "lecture.pdf" },
		],
		{ fetchImpl: numberingFetch() },
	);
	assert.deepEqual(outcome.paths, [`${UPLOADS}/lecture.pdf`, `${UPLOADS}/lecture (2).pdf`]);
	assert.deepEqual(outcome.failed, []);
});

test("a loose file and a same-named folder in one batch keep both references in order", async () => {
	const outcome = await uploadAttachments(
		[
			{ kind: "file", file: file("notes"), relativePath: "notes" },
			{ kind: "file", file: file("a.pdf"), relativePath: "notes/a.pdf" },
			{ kind: "file", file: file("c.pdf"), relativePath: "c.pdf" },
			{ kind: "directory", relativePath: "notes/empty" },
		],
		{ fetchImpl: numberingFetch() },
	);
	assert.deepEqual(outcome.paths, [`${UPLOADS}/notes`, `${UPLOADS}/notes/`, `${UPLOADS}/c.pdf`]);
});

test("end to end: same-name loose files and a same-named folder stay distinct on disk and in the draft", async () => {
	resetAttachmentBatches();
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-attach-e2e-"));
	try {
		const uploads = path.join(tmp, "uploads");
		const route = createAttachmentUploadRoute({ uploadsRoot: () => uploads, policy: () => ({ restricted: false, folders: [] }), env: {} });
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) =>
			route.PUT(new Request(new URL(String(input), "http://localhost"), init))) as typeof fetch;
		const named = (name: string, text: string) => new File([text], name);
		const outcome = await uploadAttachments(
			[
				{ kind: "file", file: named("lecture.pdf", "one"), relativePath: "lecture.pdf" },
				{ kind: "file", file: named("lecture.pdf", "two"), relativePath: "lecture.pdf" },
				{ kind: "file", file: named("a.pdf", "in folder"), relativePath: "lecture.pdf/a.pdf" },
			],
			{ fetchImpl },
		);
		assert.deepEqual(outcome.failed, []);
		assert.equal(outcome.paths.length, 3);
		const [first, second, folder] = outcome.paths as [string, string, string];
		assert.equal(fs.readFileSync(first, "utf8"), "one");
		assert.equal(fs.readFileSync(second, "utf8"), "two");
		assert.notEqual(first, second);
		assert.ok(folder.endsWith(path.sep), folder);
		assert.equal(fs.readFileSync(path.join(folder, "a.pdf"), "utf8"), "in folder");
		assert.ok(![first, second].includes(folder.slice(0, -1)), "the folder never merges with a loose file");
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("beginAttachmentUpload holds the lock until released, once, and nests with uploads", async () => {
	assert.equal(attachmentUploadInProgress(), false);
	const release = beginAttachmentUpload();
	assert.equal(attachmentUploadInProgress(), true);
	const { fetchImpl } = fakeFetch();
	await uploadAttachments([{ kind: "file", file: file("a"), relativePath: "a" }], { fetchImpl });
	assert.equal(attachmentUploadInProgress(), true, "a finished upload does not drop an outer hold");
	release();
	release();
	assert.equal(attachmentUploadInProgress(), false);
	const again = beginAttachmentUpload();
	assert.equal(attachmentUploadInProgress(), true, "a double release never under-counts");
	again();
	assert.equal(attachmentUploadInProgress(), false);
});
