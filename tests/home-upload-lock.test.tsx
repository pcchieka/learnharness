import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Home } from "../components/home.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { beginAttachmentUpload } from "../components/browser-attachments.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

/** The real Home on the in-memory chrome fixture; fetch only records. */
it("Home Start is disabled and start() does nothing while a browser upload is in flight", async () => {
	const requests: string[] = [];
	const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = `${init?.method ?? "GET"} ${String(input)}`;
		requests.push(request);
		// Reads fail like the fixture's default; session creation fails late.
		if (request !== "POST /api/chats") throw new Error("No real requests in chrome fixtures");
		return Response.json({ error: "fixture" }, { status: 503 });
	}) as typeof fetch;
	const observerDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: class {
		observe() {} unobserve() {} disconnect() {}
	} });
	let release: (() => void) | undefined;
	try {
		const f = await mountPluginChrome({ activate() {} }, <PathnameContext.Provider value="/"><SettingsDialogProvider>
			<main data-page-main="" className="relative isolate"><Home initialConfigured rendering={false} /></main>
		</SettingsDialogProvider></PathnameContext.Provider>, { pathname: "/", fetch: fetchStub });
		try {
			const doc = f.document;
			const editor = doc.querySelector<HTMLElement>("form [data-file-path-input]")!;
			await act(async () => {
				editor.textContent = "Fourier series";
				editor.dispatchEvent(new doc.defaultView!.Event("input", { bubbles: true }));
			});
			const startButton = () => doc.querySelector<HTMLButtonElement>('button[aria-label="Start session"]')!;
			assert.equal(startButton().disabled, false);
			await act(async () => { release = beginAttachmentUpload(); });
			assert.equal(startButton().disabled, true, "Start shows the upload lock");
			const submit = async () => {
				await act(async () => { editor.closest("form")!.dispatchEvent(new doc.defaultView!.Event("submit", { bubbles: true, cancelable: true })); });
				await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
			};
			await submit();
			assert.deepEqual(requests.filter((request) => request === "POST /api/chats"), [], "no session is created mid-upload");
			await act(async () => { release!(); release = undefined; });
			assert.equal(startButton().disabled, false);
			await submit();
			assert.ok(requests.includes("POST /api/chats"), "Start works again once the upload finishes");
		} finally { await f.close(); }
	} finally {
		release?.();
		if (observerDescriptor) Object.defineProperty(globalThis, "ResizeObserver", observerDescriptor);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});
