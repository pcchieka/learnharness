import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";

/**
 * Resizable sidebar, desktop shell (owner, 2026-12-06): reopening the sidebar
 * in a narrow window widens the window to 640 + the user's sidebar width
 * (was a fixed 928). The renderer's number crosses IPC, so the main process
 * clamps whatever arrives.
 */
const require = createRequire(import.meta.url);
const { expandWindowTarget } = require("../electron/sidebar-width.cjs") as {
	expandWindowTarget(requested: unknown, workAreaWidth?: unknown): number;
};

describe("expandWindowTarget", () => {
	it("widens to the requested page + sidebar width", () => {
		assert.equal(expandWindowTarget(928), 928);
		assert.equal(expandWindowTarget(1040), 1040);
	});

	it("falls back to the default 928 for anything that is not a finite number", () => {
		assert.equal(expandWindowTarget(undefined), 928);
		assert.equal(expandWindowTarget("1200"), 928);
		assert.equal(expandWindowTarget(Number.NaN), 928);
	});

	it("clamps hostile numbers to 866 (640 page + 226 minimum) .. 4000", () => {
		assert.equal(expandWindowTarget(-5), 866);
		assert.equal(expandWindowTarget(1e9), 4000);
	});
});

describe("expandWindowTarget on a small screen", () => {
	it("never widens past the display's usable width", () => {
		assert.equal(expandWindowTarget(1540, 1440), 1440);
		assert.equal(expandWindowTarget(928, 1440), 928);
		assert.equal(expandWindowTarget(928, 800), 800);
	});

	it("ignores a missing or bogus display width", () => {
		assert.equal(expandWindowTarget(1040, undefined), 1040);
		assert.equal(expandWindowTarget(1040, Number.NaN), 1040);
	});
});

describe("preload expandWindow", () => {
	it("sends the requested width over lh:expand-window", () => {
		let bridge: { expandWindow(width?: number): void } | undefined;
		const sent: unknown[][] = [];
		runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
			process: { platform: "darwin" },
			require: () => ({
				contextBridge: { exposeInMainWorld: (_: string, api: typeof bridge) => { bridge = api; } },
				ipcRenderer: { on() {}, send: (...args: unknown[]) => sent.push(args) },
			}),
		});
		bridge!.expandWindow(1040);
		assert.deepEqual(sent, [["lh:expand-window", 1040]]);
	});
});
