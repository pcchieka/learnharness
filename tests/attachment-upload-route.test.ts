import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
// Installed Next retains this name for its Proxy matcher test helper.
import { unstable_doesMiddlewareMatch as unstable_doesProxyMatch } from "next/experimental/testing/server";
import { config } from "../proxy.ts";
import { MAX_ATTACHMENT_BATCH_BYTES } from "../lib/attachment-upload-limits.ts";
import { createAttachmentUploadRoute, resetAttachmentBatches } from "../src/server/attachment-uploads.ts";

const origin = "http://localhost";

/** Next's router tests the raw AND decoded pathname with OR semantics. */
function proxyMatches(requestPath: string): boolean {
	const url = new URL(requestPath, origin);
	const matches = (value: URL) => unstable_doesProxyMatch({ config, nextConfig: {}, url: value.href });
	if (matches(url)) return true;
	try { url.pathname = decodeURIComponent(url.pathname); } catch { /* Next ignores decode errors. */ }
	return matches(url);
}

it("Proxy skips only /api/attachments", () => {
	for (const p of ["/api/attachments", "/api/attachments/", "/api/attachments?batch=x"]) assert.equal(proxyMatches(p), false, p);
	for (const p of ["/api/attachments/x", "/api/attachmentsx", "/api/attachments.json", "/api/plugins/x/attachments"]) {
		assert.equal(proxyMatches(p), true, p);
	}
});

describe("PUT /api/attachments", () => {
	let tmp: string;
	let uploads: string;
	beforeEach(() => {
		resetAttachmentBatches();
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-attach-route-"));
		uploads = path.join(tmp, "uploads");
	});
	afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

	const open = { restricted: false, folders: [] as string[] };
	const route = (policy: () => { restricted: boolean; folders: readonly string[] } = () => open) =>
		createAttachmentUploadRoute({ uploadsRoot: () => uploads, policy, env: {} });
	const put = (query: string, body: string | null = "hello", headers: Record<string, string> = {}) =>
		new Request(`${origin}/api/attachments?${query}`, {
			method: "PUT", headers, ...(body === null ? {} : { body, duplex: "half" }),
		} as RequestInit);

	it("refuses cross-site writes before touching disk", async () => {
		const response = await route().PUT(put("batch=batch-0001&name=a.txt", "x", {
			origin: "http://evil.example", "sec-fetch-site": "cross-site",
		}));
		assert.equal(response.status, 403);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		assert.equal(typeof (await response.json() as { error: string }).error, "string");
		assert.equal(fs.existsSync(uploads), false);
	});

	it("round-trips an awkward name through the query string", async () => {
		const name = "week 3 #1 ?&%+.pdf";
		const response = await route().PUT(put(`batch=batch-0001&name=${encodeURIComponent(name)}`, "bytes"));
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const body = await response.json() as { path: string; root: string; readable: boolean; uploads: string };
		assert.equal(path.basename(body.path), name);
		assert.equal(fs.readFileSync(body.path, "utf8"), "bytes");
		assert.equal(body.uploads, uploads);
	});

	it("reports readable per the file-access policy", async () => {
		const other = fs.mkdtempSync(path.join(os.tmpdir(), "lh-attach-other-"));
		try {
			const read = async (policy: () => { restricted: boolean; folders: readonly string[] }) =>
				(await (await route(policy).PUT(put("batch=batch-0001&name=a.txt"))).json() as { readable: boolean }).readable;
			assert.equal(await read(() => ({ restricted: true, folders: [other] })), false);
			assert.equal(await read(() => ({ restricted: true, folders: [tmp] })), true);
			assert.equal(await read(() => open), true);
			assert.equal(await read(() => ({ restricted: true, folders: [], error: "broken" })), false);
		} finally {
			fs.rmSync(other, { recursive: true, force: true });
		}
	});

	it("maps errors to status codes", async () => {
		const status = async (query: string, body: string | null = "x", headers: Record<string, string> = {}) =>
			(await route().PUT(put(query, body, headers))).status;
		assert.equal(await status("batch=bad&name=a.txt"), 400);
		assert.equal(await status("name=a.txt"), 400);
		assert.equal(await status("batch=batch-0001"), 400);
		assert.equal(await status(`batch=batch-0001&name=${encodeURIComponent("../x")}`), 400);
		assert.equal(await status("batch=batch-0001&name=a.txt", "x", { "content-length": String(MAX_ATTACHMENT_BATCH_BYTES + 1) }), 413);
		const long = await route().PUT(put(`batch=batch-0002&name=${"a".repeat(300)}`));
		assert.equal(long.status, 400);
	});

	it("does not leak details for unexpected failures, but logs them server-side", async (t) => {
		const logged = t.mock.method(console, "error", () => {});
		fs.writeFileSync(uploads, "a file where the folder should be");
		const response = await route().PUT(put("batch=batch-0001&name=a.txt"));
		assert.equal(response.status, 500);
		assert.deepEqual(await response.json(), { error: "Could not save the upload." });
		assert.equal(logged.mock.callCount(), 1);
		const cause = logged.mock.calls[0]!.arguments.at(-1) as NodeJS.ErrnoException;
		assert.ok(cause instanceof Error && typeof cause.code === "string", "the underlying error is logged");
	});

	it("refuses a truncated body (content-length 10, 3 bytes sent) and saves nothing", async () => {
		const response = await route().PUT(put("batch=batch-0001&name=a.txt", "abc", { "content-length": "10" }));
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { error: "The upload was incomplete. Try again." });
		const files = fs.existsSync(uploads)
			? fs.readdirSync(uploads, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
			: [];
		assert.deepEqual(files, []);
	});
});
