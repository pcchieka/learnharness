/**
 * Resizable sidebar (owner, 2026-12-06): the drag handle on the sidebar's
 * right edge, and the provider's hydration-safe default width. SSR via
 * renderToStaticMarkup (mount effects don't run), same classic-JSX shim as
 * render-sidebar.test.tsx.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarProvider, SidebarResizeHandle, useSidebar } from "../components/sidebar.tsx";

describe("SidebarResizeHandle", () => {
	it("is an accessible, focusable vertical separator", () => {
		const html = renderToStaticMarkup(
			<SidebarResizeHandle width={312} onWidthChange={() => {}} onDragChange={() => {}} />,
		);
		assert.match(html, /role="separator"/);
		assert.match(html, /aria-orientation="vertical"/);
		assert.match(html, /aria-valuenow="312"/);
		assert.match(html, /aria-valuemin="226"/);
		assert.match(html, /tabindex="0"/);
		assert.match(html, /cursor-col-resize/);
		assert.match(html, /aria-label="Resize sidebar"/);
	});
});

describe("SidebarProvider width", () => {
	it("exposes the 288px default before mount (no hydration mismatch)", () => {
		function Probe() {
			return <span data-probe="">{useSidebar().width}</span>;
		}
		const html = renderToStaticMarkup(
			<SidebarProvider>
				<Probe />
			</SidebarProvider>,
		);
		assert.match(html, /data-probe="">288</);
	});
});
