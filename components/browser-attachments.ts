"use client";

import { useSyncExternalStore } from "react";
import { directoryReferencePath } from "@/src/core";
import { MAX_ATTACHMENT_BATCH_BYTES, MAX_ATTACHMENT_BATCH_LABEL } from "@/lib/attachment-upload-limits";

export type UploadItem =
	| { kind: "file"; file: File; relativePath: string }
	| { kind: "directory"; relativePath: string };

export type UploadOutcome = {
	paths: string[];
	/** Relative paths of items that were not saved. */
	failed: string[];
	attempted: number;
	readable: boolean;
	uploadsFolder: string | null;
};

export const UPLOAD_TOO_LARGE_NOTICE = `That's more than the ${MAX_ATTACHMENT_BATCH_LABEL} upload limit. Nothing was uploaded.`;

export class UploadTooLargeError extends Error {
	constructor() {
		super(UPLOAD_TOO_LARGE_NOTICE);
		this.name = "UploadTooLargeError";
	}
}

// The composer locks Send while a batch is in flight; the keyboard path needs
// a synchronous answer, the button subscribes.
let inFlight = 0;
const listeners = new Set<() => void>();

function changeInFlight(delta: number): void {
	inFlight += delta;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

export function attachmentUploadInProgress(): boolean { return inFlight > 0; }

/** Hold the upload lock (e.g. while a dropped folder is still being read).
 * Returns the release; calling it more than once releases only once. Holds
 * nest: the lock stays on until every hold is released. */
export function beginAttachmentUpload(): () => void {
	changeInFlight(1);
	let held = true;
	return () => {
		if (!held) return;
		held = false;
		changeInFlight(-1);
	};
}

export function useAttachmentUploading(): boolean {
	return useSyncExternalStore(subscribe, attachmentUploadInProgress, () => false);
}

type SavedResponse = { path: string; root: string; readable: boolean; uploads: string };

async function uploadOne(item: UploadItem, batch: string, fetchImpl: typeof fetch): Promise<SavedResponse | null> {
	try {
		const query = new URLSearchParams({ batch, name: item.relativePath });
		if (item.kind === "directory") query.set("directory", "1");
		const response = await fetchImpl(`/api/attachments?${query}`, {
			method: "PUT",
			body: item.kind === "file" ? item.file : undefined,
		});
		if (!response.ok) return null;
		const body = (await response.json()) as Partial<SavedResponse>;
		if (typeof body.path !== "string" || typeof body.root !== "string") return null;
		return {
			path: body.path,
			root: body.root,
			readable: body.readable !== false,
			uploads: typeof body.uploads === "string" ? body.uploads : "",
		};
	} catch {
		return null;
	}
}

// crypto.randomUUID is secure-context only; the app is often served over plain HTTP.
function newBatchId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function uploadAttachments(
	items: UploadItem[],
	options: { onProgress?: (current: number, total: number) => void; fetchImpl?: typeof fetch } = {},
): Promise<UploadOutcome> {
	let bytes = 0;
	for (const item of items) if (item.kind === "file") bytes += item.file.size;
	if (bytes > MAX_ATTACHMENT_BATCH_BYTES) throw new UploadTooLargeError();

	const fetchImpl = options.fetchImpl ?? fetch;
	const batch = newBatchId();
	const failed: string[] = [];
	// One entry per loose file (each is saved under its own name, even when
	// names repeat) and one per folder top segment, in order of first appearance.
	const tops = new Map<string, { loose: string | null; root: string | null; nested: boolean }>();
	let readable = true;
	let uploadsFolder: string | null = null;

	const release = beginAttachmentUpload();
	try {
		for (const [index, item] of items.entries()) {
			options.onProgress?.(index + 1, items.length);
			const segments = item.relativePath.split("/");
			const top = segments[0] ?? item.relativePath;
			const nested = item.kind === "directory" || segments.length > 1;
			const key = nested ? `folder:${top}` : `file:${index}`;
			let entry = tops.get(key);
			if (!entry) {
				entry = { loose: null, root: null, nested };
				tops.set(key, entry);
			}
			const saved = await uploadOne(item, batch, fetchImpl);
			if (!saved) {
				failed.push(item.relativePath);
				continue;
			}
			if (!saved.readable) readable = false;
			if (saved.uploads) uploadsFolder = saved.uploads;
			entry.root = saved.root;
			if (!nested) entry.loose = saved.path;
		}
	} finally {
		release();
	}

	const paths: string[] = [];
	for (const entry of tops.values()) {
		if (entry.nested) {
			if (entry.root) paths.push(directoryReferencePath(entry.root));
		} else if (entry.loose) paths.push(entry.loose);
	}
	return { paths, failed, attempted: items.length, readable, uploadsFolder };
}

export function entriesFromDataTransfer(items: ArrayLike<DataTransferItem>): (FileSystemEntry | File)[] {
	const entries: (FileSystemEntry | File)[] = [];
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (!item || item.kind !== "file") continue;
		const entry = item.webkitGetAsEntry?.() ?? null;
		if (entry) entries.push(entry);
		else {
			const file = item.getAsFile();
			if (file) entries.push(file);
		}
	}
	return entries;
}

function readFile(entry: FileSystemFileEntry): Promise<File> {
	return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
	return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

async function walk(entry: FileSystemEntry, out: UploadItem[]): Promise<void> {
	const relativePath = entry.fullPath.replace(/^\/+/, "");
	if (entry.isFile) {
		out.push({ kind: "file", file: await readFile(entry as FileSystemFileEntry), relativePath });
		return;
	}
	const reader = (entry as FileSystemDirectoryEntry).createReader();
	const children: FileSystemEntry[] = [];
	// readEntries returns at most one batch at a time; an empty batch ends it.
	for (let batch = await readBatch(reader); batch.length > 0; batch = await readBatch(reader)) children.push(...batch);
	if (children.length === 0) out.push({ kind: "directory", relativePath });
	for (const child of children) await walk(child, out);
}

export async function itemsFromEntries(entries: (FileSystemEntry | File)[]): Promise<UploadItem[]> {
	const out: UploadItem[] = [];
	for (const entry of entries) {
		if (entry instanceof File) out.push({ kind: "file", file: entry, relativePath: entry.name });
		else await walk(entry, out);
	}
	return out;
}

export function itemsFromFileList(files: Iterable<File>, folder: boolean): UploadItem[] {
	return Array.from(files, (file) => ({
		kind: "file" as const,
		file,
		relativePath: folder ? file.webkitRelativePath || file.name : file.name,
	}));
}

export function uploadProgressNotice(current: number, total: number): string {
	return `Uploading ${current} of ${total}…`;
}

export function uploadNotice(outcome: UploadOutcome): string {
	const parts: string[] = [];
	if (outcome.paths.length === 0) parts.push("The upload failed. Try again.");
	else if (outcome.failed.length > 0) {
		const names = outcome.failed.map((path) => path.split("/").at(-1) ?? path);
		const listed = names.slice(0, 5).join(", ");
		const more = names.length > 5 ? ` and ${names.length - 5} more` : "";
		parts.push(`${outcome.failed.length} of ${outcome.attempted} files couldn't be uploaded: ${listed}${more}`);
	}
	if (outcome.paths.length > 0 && !outcome.readable && outcome.uploadsFolder) {
		parts.push(`File access is limited — add ${outcome.uploadsFolder} in Settings so the agent can read uploads.`);
	}
	return parts.join(" ");
}
