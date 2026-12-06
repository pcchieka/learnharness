/*
 * Resizable sidebar width (owner, 2026-12-06): the user drags the sidebar's
 * right edge to any width. Limits: at least SIDEBAR_MIN_WIDTH, and while
 * dragging the page beside it keeps at least PAGE_MIN_WIDTH (the Electron
 * window floor). Double-click resets to SIDEBAR_DEFAULT_WIDTH. The chosen
 * width persists; a stored width is NOT clamped to the window on load —
 * "the width you set stays" (a narrow browser tab squeezes the page; the
 * Electron shell auto-closes the sidebar below sidebarAutoCloseWidth).
 *
 * electron/sidebar-width.cjs mirrors PAGE_MIN_WIDTH + SIDEBAR_MIN_WIDTH and
 * the default threshold — keep in sync.
 */

export const SIDEBAR_DEFAULT_WIDTH = 288;
/** 226, not 200 (owner, 2026-12-06 fit check): narrower, the selected
 *  ALL tab overlaps the Teaching/Practice/All row's border (at 200 it
 *  clipped outright and the search box collapsed to "Sear"). */
export const SIDEBAR_MIN_WIDTH = 226;
export const PAGE_MIN_WIDTH = 640;
/** ←/→ on the focused resize handle. */
export const SIDEBAR_KEY_STEP = 16;
export const SIDEBAR_WIDTH_KEY = "lh:sidebar-width";

/** The widest a drag may go: the page keeps PAGE_MIN_WIDTH, never below the minimum. */
export function sidebarMaxWidth(windowWidth: number): number {
	return Math.max(SIDEBAR_MIN_WIDTH, windowWidth - PAGE_MIN_WIDTH);
}

/** A drag/keyboard width, kept within [min, sidebarMaxWidth(window)]. */
export function clampSidebarWidth(width: number, windowWidth: number): number {
	const w = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH;
	const max = sidebarMaxWidth(windowWidth);
	return Math.round(Math.min(Math.max(w, SIDEBAR_MIN_WIDTH), max));
}

/** The persisted width: junk falls back to the default, floored at the minimum. */
export function parseStoredSidebarWidth(raw: string | null): number {
	const n = raw === null ? Number.NaN : Number(raw);
	if (!Number.isFinite(n)) return SIDEBAR_DEFAULT_WIDTH;
	return Math.max(SIDEBAR_MIN_WIDTH, Math.round(n));
}

/**
 * Desktop: the width to show on a screen that can't hold page + saved width
 * (owner, 2026-12-06 — "fit for now, keep the setting"): the widest that
 * fits this screen, while the saved width stays stored for a bigger screen.
 * Without it a too-wide saved width could never open (the window can't
 * widen past the screen, and the edge only shows while open).
 */
export function sidebarFitWidth(width: number, screenWidth: number): number {
	return Math.min(width, sidebarMaxWidth(screenWidth));
}

/** Electron window width below which the sidebar auto-closes (page + sidebar). */
export function sidebarAutoCloseWidth(width: number): number {
	return PAGE_MIN_WIDTH + width;
}
