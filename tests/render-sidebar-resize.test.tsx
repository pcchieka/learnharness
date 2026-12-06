/**
 * Resizable sidebar (owner, 2026-12-06): the drag handle on the sidebar's
 * right edge, and the provider's hydration-safe default width. SSR via
 * renderToStaticMarkup (mount effects don't run), same classic-JSX shim as
 * render-sidebar.test.tsx.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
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

describe("SidebarResizeHandle drag lifecycle", () => {
	it("ends the drag when the handle unmounts mid-drag (⌘B / auto-close while holding the edge)", async () => {
		const dom = parseHTML("<!doctype html><html><body><main></main></body></html>");
		Object.assign(dom.window, { innerWidth: 1400 });
		const values = { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true };
		const saved = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, values);
		const root = createRoot(document.querySelector("main")!);
		const drags: boolean[] = [];
		const draw = (open: boolean) =>
			open ? <SidebarResizeHandle width={300} onWidthChange={() => {}} onDragChange={(d) => drags.push(d)} /> : null;
		try {
			await act(async () => root.render(draw(true)));
			const handle = document.querySelector('[data-testid="sidebar-resize-handle"]')!;
			Object.assign(handle, { setPointerCapture() {} });
			const down = new dom.window.Event("pointerdown", { bubbles: true, cancelable: true });
			Object.assign(down, { button: 0, clientX: 300, pointerId: 1 });
			await act(async () => handle.dispatchEvent(down));
			assert.deepEqual(drags, [true]);
			await act(async () => root.render(draw(false)));
			assert.deepEqual(drags, [true, false], "the unmount must release the app-wide drag state");
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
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
