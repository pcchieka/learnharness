import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MAX_ATTACHMENT_BATCH_BYTES } from "../lib/attachment-upload-limits.ts";
import { AttachmentUploadError, resetAttachmentBatches, saveAttachmentUpload, uploadSegments } from "../src/server/attachment-uploads.ts";

const now = () => new Date(2026, 11, 6, 10, 0, 0);
let root: string;

beforeEach(() => {
	resetAttachmentBatches();
	root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-uploads-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function stream(...chunks: string[]): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
			controller.close();
		},
	});
}

function save(batch: string, name: string, content = "x", extra: { directory?: boolean; declaredBytes?: number; maxBatchBytes?: number } = {}) {
	return saveAttachmentUpload(
		{ batch, name, directory: extra.directory ?? false, body: extra.directory ? null : stream(content), declaredBytes: extra.declaredBytes },
		{ uploadsRoot: root, now, maxBatchBytes: extra.maxBatchBytes },
	);
}

function allFiles(dir: string): string[] {
	return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => path.join(e.parentPath, e.name));
}

describe("saveAttachmentUpload", () => {
	it("saves a loose file under uploads/<date>/ and returns path === root", async () => {
		const result = await save("batch-0001", "notes.pdf", "hello");
		assert.equal(result.path, path.join(root, "2026-12-06", "notes.pdf"));
		assert.equal(result.root, result.path);
		assert.equal(fs.readFileSync(result.path, "utf8"), "hello");
	});

	it("suffixes a second same-name file instead of overwriting", async () => {
		const first = await save("batch-0001", "notes.pdf", "one");
		const second = await save("batch-0002", "notes.pdf", "two");
		assert.ok(second.path.endsWith("notes (2).pdf"));
		assert.equal(fs.readFileSync(first.path, "utf8"), "one");
		assert.equal(fs.readFileSync(second.path, "utf8"), "two");
		await save("batch-0003", ".bashrc");
		const dotted = await save("batch-0004", ".bashrc");
		assert.ok(dotted.path.endsWith(".bashrc (2)"));
	});

	it("keeps awkward names exactly", async () => {
		for (const name of ["week 3 #1 ?&%+.pdf", "日本語.pdf"]) {
			const result = await save("batch-0001", name);
			assert.equal(path.basename(result.path), name);
		}
	});

	it("places all items of one folder batch under one reserved folder", async () => {
		const a = await save("batch-0001", "Lecture/a.pdf");
		const b = await save("batch-0001", "Lecture/sub/b.pdf");
		const dir = path.join(root, "2026-12-06", "Lecture");
		assert.equal(a.root, dir);
		assert.equal(b.root, dir);
		assert.equal(a.path, path.join(dir, "a.pdf"));
		assert.equal(b.path, path.join(dir, "sub", "b.pdf"));
		const other = await save("batch-0002", "Lecture/a.pdf");
		assert.equal(other.root, path.join(root, "2026-12-06", "Lecture (2)"));
	});

	it("rejects unsafe names with 400", async () => {
		for (const name of ["", "../x", "a/../b", "/abs", "a\\b", "C:x", "a\u0001b", "a//b", "a".repeat(256)]) {
			await assert.rejects(save("batch-0001", name), (error) => error instanceof AttachmentUploadError && error.status === 400, JSON.stringify(name));
		}
		assert.deepEqual(fs.readdirSync(root), []);
		assert.throws(() => uploadSegments("é".repeat(128)), AttachmentUploadError);
		assert.deepEqual(uploadSegments("a/b"), ["a", "b"]);
	});

	it("refuses a batch over the cap with 413 and leaves no temp file", async () => {
		await assert.rejects(
			save("batch-0001", "big.bin", "x", { declaredBytes: MAX_ATTACHMENT_BATCH_BYTES + 1 }),
			(error) => error instanceof AttachmentUploadError && error.status === 413,
		);
		await save("batch-0002", "one.bin", "123456", { maxBatchBytes: 10 });
		await assert.rejects(
			save("batch-0002", "two.bin", "123456", { maxBatchBytes: 10 }),
			(error) => error instanceof AttachmentUploadError && error.status === 413,
		);
		assert.deepEqual(allFiles(root).filter((f) => f.endsWith(".part")), []);
		assert.ok(!fs.existsSync(path.join(root, "2026-12-06", "two.bin")));
	});

	it("removes the temp file when the body stream errors", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("partial"));
				controller.error(new Error("boom"));
			},
		});
		await assert.rejects(saveAttachmentUpload({ batch: "batch-0001", name: "x.bin", directory: false, body }, { uploadsRoot: root, now }));
		const files = allFiles(root).filter((f) => fs.statSync(f).isFile());
		assert.deepEqual(files, []);
	});

	it("creates an empty directory item", async () => {
		const result = await save("batch-0001", "Empty/inner", "", { directory: true });
		assert.ok(fs.statSync(result.path).isDirectory());
		assert.equal(result.path, path.join(root, "2026-12-06", "Empty", "inner"));
		await assert.rejects(
			saveAttachmentUpload({ batch: "batch-0001", name: "Dir", directory: true, body: stream("data") }, { uploadsRoot: root, now }),
			(error) => error instanceof AttachmentUploadError && error.status === 400,
		);
	});

	it("refuses a body shorter or longer than its declared size with 400 and saves nothing", async () => {
		for (const [name, content, declared] of [["short.bin", "abc", 10], ["long.bin", "abcdef", 2], ["Dir/short.bin", "abc", 10]] as const) {
			await assert.rejects(
				save("batch-0001", name, content, { declaredBytes: declared }),
				(error) => error instanceof AttachmentUploadError && error.status === 400 && error.message === "The upload was incomplete. Try again.",
				name,
			);
		}
		assert.deepEqual(allFiles(root).filter((f) => fs.statSync(f).isFile()), []);
		const ok = await save("batch-0001", "exact.bin", "abc", { declaredBytes: 3, maxBatchBytes: 3 });
		assert.equal(fs.readFileSync(ok.path, "utf8"), "abc", "refused bytes no longer count toward the batch cap");
	});

	it("409 for a duplicate file inside the same folder batch", async () => {
		await save("batch-0001", "Lecture/a.pdf");
		await assert.rejects(save("batch-0001", "Lecture/a.pdf"), (error) => error instanceof AttachmentUploadError && error.status === 409);
	});
});
