import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MAX_ATTACHMENT_BATCH_BYTES, MAX_ATTACHMENT_BATCH_LABEL } from "../../lib/attachment-upload-limits.ts";
import { PATHS } from "../../config.ts";
import { isWithin, realSourcePath, resolvePolicy, type FileAccessPolicy } from "../agent/tools/file-access.ts";
import { apiRequestRefusal } from "./desktop-access.ts";
import { fileAccessPolicy } from "./file-access.ts";

export class AttachmentUploadError extends Error {
	constructor(message: string, readonly status: 400 | 409 | 413) {
		super(message);
		this.name = "AttachmentUploadError";
	}
}

const BATCH_TTL_MS = 60 * 60 * 1000;
const MAX_SEGMENT_BYTES = 255;

interface Batch {
	date: string;
	bytes: number;
	/** top-level segment -> reserved folder name (promise so parallel items share one reservation) */
	roots: Map<string, Promise<string>>;
	expires: number;
}

const batches = new Map<string, Batch>();

/** Tests only. */
export function resetAttachmentBatches(): void {
	batches.clear();
}

export function isUploadBatchId(batch: string): boolean {
	return /^[A-Za-z0-9-]{8,64}$/.test(batch);
}

/** Split a client-supplied relative name into safe path segments. */
export function uploadSegments(name: string): string[] {
	const invalid = () => new AttachmentUploadError("That file name can't be uploaded.", 400);
	if (!name) throw invalid();
	const segments = name.split("/");
	for (const segment of segments) {
		if (
			segment === "" || segment === "." || segment === ".." ||
			/[\\:\u0000-\u001f\u007f]/.test(segment) ||
			Buffer.byteLength(segment, "utf8") > MAX_SEGMENT_BYTES
		) throw invalid();
	}
	return segments;
}

function localDate(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function suffixed(name: string, n: number): string {
	if (n === 1) return name;
	const ext = path.extname(name);
	return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

function suffixedFolder(name: string, n: number): string {
	return n === 1 ? name : `${name} (${n})`;
}

/** Create the first free `<name>`, `<name> (2)`, ... directory; returns its final name.
 * `contained` vets each candidate before anything is created. */
async function reserveFolder(dateDir: string, name: string, contained: (target: string) => string): Promise<string> {
	for (let n = 1; ; n++) {
		const candidate = suffixedFolder(name, n);
		try {
			await fsp.mkdir(contained(path.join(dateDir, candidate)));
			return candidate;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
}

/** Hard-link `temp` to the first free top-level name; never overwrites.
 * `contained` vets each candidate before anything is written. */
async function linkLoose(temp: string, dateDir: string, name: string, contained: (target: string) => string): Promise<string> {
	for (let n = 1; ; n++) {
		const candidate = contained(path.join(dateDir, suffixed(name, n)));
		try {
			await fsp.link(temp, candidate);
			return candidate;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
}

function overCap(): AttachmentUploadError {
	return new AttachmentUploadError(`Uploads are limited to ${MAX_ATTACHMENT_BATCH_LABEL} at a time.`, 413);
}

async function streamToTemp(
	body: ReadableStream<Uint8Array>,
	temp: string,
	onBytes: (n: number) => void,
): Promise<void> {
	const counter = new Transform({
		transform(chunk: Buffer, _enc, callback) {
			try {
				onBytes(chunk.length);
				callback(null, chunk);
			} catch (error) {
				callback(error as Error);
			}
		},
	});
	await pipeline(
		Readable.fromWeb(body as unknown as import("node:stream/web").ReadableStream),
		counter,
		fs.createWriteStream(temp, { flags: "wx" }),
	);
}

export async function saveAttachmentUpload(
	input: { batch: string; name: string; directory: boolean; body: ReadableStream<Uint8Array> | null; declaredBytes?: number },
	options: { uploadsRoot: string; now?: () => Date; maxBatchBytes?: number },
): Promise<{ path: string; root: string }> {
	const segments = uploadSegments(input.name);
	const max = options.maxBatchBytes ?? MAX_ATTACHMENT_BATCH_BYTES;
	const clock = options.now ?? (() => new Date());
	const stamp = clock();
	const time = stamp.getTime();

	for (const [id, entry] of batches) if (entry.expires <= time) batches.delete(id);
	let batch = batches.get(input.batch);
	if (!batch) {
		batch = { date: localDate(stamp), bytes: 0, roots: new Map(), expires: 0 };
		batches.set(input.batch, batch);
	}
	batch.expires = time + BATCH_TTL_MS;

	if (input.directory && input.body) {
		// A directory item carries no content; refuse any bytes.
		const reader = input.body.getReader();
		const first = await reader.read();
		await reader.cancel().catch(() => undefined);
		if (!first.done && first.value && first.value.length > 0) {
			throw new AttachmentUploadError("A folder entry can't contain data.", 400);
		}
	}
	if (!input.directory && input.declaredBytes !== undefined && batch.bytes + input.declaredBytes > max) throw overCap();

	const uploadsRoot = path.resolve(options.uploadsRoot);
	const dateDir = path.join(uploadsRoot, batch.date);
	await fsp.mkdir(dateDir, { recursive: true });

	const top = segments[0]!;
	const nested = segments.length > 1;
	const contained = (target: string): string => {
		if (!isWithin(target, uploadsRoot)) throw new AttachmentUploadError("That file name can't be uploaded.", 400);
		return target;
	};
	const reservedRoot = async (): Promise<string> => {
		let reserved = batch.roots.get(top);
		if (!reserved) {
			reserved = reserveFolder(dateDir, top, contained);
			batch.roots.set(top, reserved);
			reserved.catch(() => batch.roots.delete(top));
		}
		return path.join(dateDir, await reserved);
	};

	if (input.directory) {
		const rootDir = await reservedRoot();
		const dir = contained(path.join(rootDir, ...segments.slice(1)));
		await fsp.mkdir(dir, { recursive: true });
		return { path: dir, root: rootDir };
	}

	if (!input.body) throw new AttachmentUploadError("The upload had no content.", 400);

	const temp = path.join(dateDir, `.lh-upload-${randomUUID()}.part`);
	let counted = 0;
	try {
		await streamToTemp(input.body, temp, (n) => {
			counted += n;
			batch.bytes += n;
			if (batch.bytes > max) throw overCap();
		});
		// A dropped connection can end the body early; never keep a partial file.
		if (input.declaredBytes !== undefined && counted !== input.declaredBytes) {
			throw new AttachmentUploadError("The upload was incomplete. Try again.", 400);
		}
		let finalPath: string;
		let rootPath: string;
		if (!nested) {
			finalPath = await linkLoose(temp, dateDir, top, contained);
			rootPath = finalPath;
		} else {
			rootPath = await reservedRoot();
			finalPath = contained(path.join(rootPath, ...segments.slice(1)));
			await fsp.mkdir(path.dirname(finalPath), { recursive: true });
			try {
				await fsp.link(temp, finalPath);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") {
					throw new AttachmentUploadError("A file with that name was already uploaded in this folder.", 409);
				}
				throw error;
			}
		}
		return { path: finalPath, root: rootPath };
	} catch (error) {
		batch.bytes -= counted;
		throw error;
	} finally {
		await fsp.rm(temp, { force: true });
	}
}

/** Whether the agent may read the uploads folder under the current file-access policy. */
export function uploadsReadable(uploadsRoot: string, policy: () => FileAccessPolicy): boolean {
	try {
		const resolved = resolvePolicy(policy());
		if (!resolved.restricted) return true;
		const real = realSourcePath(uploadsRoot);
		return resolved.folders.some((folder) => isWithin(real, folder));
	} catch {
		return false;
	}
}

export function createAttachmentUploadRoute(options: {
	uploadsRoot?: () => string;
	policy?: () => FileAccessPolicy;
	env?: Record<string, string | undefined>;
	now?: () => Date;
} = {}) {
	const uploadsRoot = options.uploadsRoot ?? (() => path.join(PATHS.data, "uploads"));
	const policy = options.policy ?? fileAccessPolicy;
	const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
	return {
		async PUT(request: Request): Promise<Response> {
			// The API policy runs before the body is touched.
			const refusal = apiRequestRefusal(request, options.env);
			if (refusal) return json({ error: refusal }, 403);
			const params = new URL(request.url).searchParams;
			const batch = params.get("batch") ?? "";
			const name = params.get("name");
			if (!isUploadBatchId(batch)) return json({ error: "Missing or invalid upload batch." }, 400);
			if (!name) return json({ error: "Missing file name." }, 400);
			const length = request.headers.get("content-length");
			const declared = length === null ? Number.NaN : Number(length);
			try {
				const root = uploadsRoot();
				const saved = await saveAttachmentUpload(
					{
						batch, name, directory: params.get("directory") === "1", body: request.body,
						...(Number.isFinite(declared) ? { declaredBytes: declared } : {}),
					},
					{ uploadsRoot: root, ...(options.now ? { now: options.now } : {}) },
				);
				return json({ ...saved, readable: uploadsReadable(root, policy), uploads: root }, 200);
			} catch (error) {
				if (error instanceof AttachmentUploadError) return json({ error: error.message }, error.status);
				console.error("[attachments] Could not save the upload:", error);
				return json({ error: "Could not save the upload." }, 500);
			}
		},
	};
}
