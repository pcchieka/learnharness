import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	clampSidebarWidth,
	PAGE_MIN_WIDTH,
	parseStoredSidebarWidth,
	SIDEBAR_DEFAULT_WIDTH,
	SIDEBAR_KEY_STEP,
	SIDEBAR_MIN_WIDTH,
	SIDEBAR_WIDTH_KEY,
	sidebarAutoCloseWidth,
	sidebarFitWidth,
	sidebarMaxWidth,
} from "../lib/sidebar-width.ts";

/**
 * Resizable sidebar (owner, 2026-12-06): drag to any width, at least 226px (raised from 200 after the 2026-12-06 fit check: below it the ALL tab overlaps the tab row's border),
 * the page keeps at least 640px, default/reset 288px, width remembered.
 */
describe("sidebar width", () => {
	it("pins the owner's numbers", () => {
		assert.equal(SIDEBAR_DEFAULT_WIDTH, 288);
		assert.equal(SIDEBAR_MIN_WIDTH, 226);
		assert.equal(PAGE_MIN_WIDTH, 640);
		assert.equal(SIDEBAR_KEY_STEP, 16);
		assert.equal(SIDEBAR_WIDTH_KEY, "lh:sidebar-width");
	});

	it("clamps a drag between 226px and the window minus the 640px page", () => {
		assert.equal(clampSidebarWidth(350, 1600), 350);
		assert.equal(clampSidebarWidth(1200, 1600), 960);
		assert.equal(clampSidebarWidth(120, 1600), 226);
		assert.equal(clampSidebarWidth(300.6, 1600), 301);
	});

	it("pins to the minimum when the window is too narrow for both", () => {
		assert.equal(clampSidebarWidth(400, 800), 226);
		assert.equal(clampSidebarWidth(400, 0), 226);
	});

	it("falls back to the default for a non-finite width", () => {
		assert.equal(clampSidebarWidth(Number.NaN, 1600), 288);
	});

	it("reads a stored width, defaulting junk and flooring at the minimum", () => {
		assert.equal(parseStoredSidebarWidth(null), 288);
		assert.equal(parseStoredSidebarWidth("abc"), 288);
		assert.equal(parseStoredSidebarWidth("Infinity"), 288);
		assert.equal(parseStoredSidebarWidth("50"), 226);
		assert.equal(parseStoredSidebarWidth("-1"), 226);
		assert.equal(parseStoredSidebarWidth("412"), 412);
		// No window clamp on load: the width you set stays.
		assert.equal(parseStoredSidebarWidth("1500"), 1500);
	});

	it("the drag maximum leaves the 640px page, never below the minimum", () => {
		assert.equal(sidebarMaxWidth(1600), 960);
		assert.equal(sidebarMaxWidth(800), 226);
	});

	it("desktop: a saved width the screen can't hold opens at the widest that fits (owner, 2026-12-06)", () => {
		// 900px saved on a big monitor, 1440px laptop screen: 1440 − 640 page.
		assert.equal(sidebarFitWidth(900, 1440), 800);
		// Fits already: unchanged.
		assert.equal(sidebarFitWidth(288, 1440), 288);
		assert.equal(sidebarFitWidth(800, 1440), 800);
		// A screen too small even for the minimum: the minimum.
		assert.equal(sidebarFitWidth(900, 800), 226);
	});

	it("auto-closes below the 640px page plus the sidebar", () => {
		assert.equal(sidebarAutoCloseWidth(288), 928);
		assert.equal(sidebarAutoCloseWidth(400), 1040);
	});
});
