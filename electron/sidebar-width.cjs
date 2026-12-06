"use strict";

/*
 * Resizable sidebar, desktop shell (owner, 2026-12-06): the renderer asks
 * the window to widen to 640 (page floor) + the user's sidebar width when
 * the sidebar is reopened in a narrow window. The number crosses IPC, so it
 * is clamped here: non-numbers fall back to the default 928 (640 + 288);
 * numbers are kept within 866 (640 + 226px minimum sidebar) .. 4000.
 * Mirrors PAGE_MIN_WIDTH / SIDEBAR_MIN_WIDTH / SIDEBAR_DEFAULT_WIDTH in
 * lib/sidebar-width.ts — keep in sync.
 */
const DEFAULT_TARGET = 928;
const MIN_TARGET = 866;
const MAX_TARGET = 4000;

// workAreaWidth: the display's usable width — never widen past the screen
// (a window pushed off-screen, or ignored in full-screen, would leave the
// sidebar unopenable). Ignored when missing or bogus.
function expandWindowTarget(requested, workAreaWidth) {
	const wanted = typeof requested === "number" && Number.isFinite(requested)
		? Math.round(Math.min(Math.max(requested, MIN_TARGET), MAX_TARGET))
		: DEFAULT_TARGET;
	return typeof workAreaWidth === "number" && Number.isFinite(workAreaWidth) && workAreaWidth > 0
		? Math.min(wanted, Math.floor(workAreaWidth))
		: wanted;
}

module.exports = { expandWindowTarget };
