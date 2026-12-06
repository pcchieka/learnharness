"use client";

import { useEffect, useRef, useState } from "react";
import { FileSymlinkIcon, XIcon } from "lucide-react";
import { directoryReferencePath, quoteFilePath } from "@/src/core";
import { appendToPrimaryInput, capturePrimaryInput } from "@/components/dictation";
import { INSERT_FILE_PATHS_EVENT } from "@/components/path-input";
import {
	UPLOAD_TOO_LARGE_NOTICE, UploadTooLargeError, attachmentUploadInProgress, beginAttachmentUpload, entriesFromDataTransfer,
	itemsFromEntries, uploadAttachments, uploadNotice, uploadProgressNotice,
} from "@/components/browser-attachments";

/** The content area only: the sidebar is deliberately outside this zone.
 * Existing files stay where they are; only quoted path strings enter drafts. */
export function FilePathDropZone({ children, className, onContentRoot }: {
	children: React.ReactNode;
	className?: string;
	onContentRoot?: (element: HTMLElement | null) => void;
}) {
	const root = useRef<HTMLElement>(null);
	useEffect(() => {
		onContentRoot?.(root.current);
		return () => { onContentRoot?.(null); };
	}, [onContentRoot]);
	const depth = useRef(0);
	const [dragging, setDragging] = useState(false);
	const [notice, setNotice] = useState("");
	const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
	const clearDrag = () => { depth.current = 0; setDragging(false); };
	useEffect(() => {
		// The sidebar remains a non-target, but dropping a file there must not
		// navigate the app away. No indicator or attachment is produced there.
		const preventOutsideNavigation = (event: DragEvent) => {
			if (Array.from(event.dataTransfer?.types ?? []).includes("Files")
				&& event.target instanceof Node && !root.current?.contains(event.target)) event.preventDefault();
		};
		window.addEventListener("dragover", preventOutsideNavigation);
		window.addEventListener("drop", preventOutsideNavigation);
		return () => {
			window.removeEventListener("dragover", preventOutsideNavigation);
			window.removeEventListener("drop", preventOutsideNavigation);
		};
	}, []);
	/** Browser drop: a File has no local path, so upload and insert the saved
	 * server paths. Entries are read synchronously (the browser empties
	 * `dataTransfer.items` once the handler returns); the target is captured
	 * now so the result lands where the drop did. */
	const uploadDrop = async (event: React.DragEvent<HTMLElement>) => {
		let entries: ReturnType<typeof entriesFromDataTransfer>;
		try { entries = entriesFromDataTransfer(event.dataTransfer.items); }
		catch { setNotice("The upload failed. Try again."); return; }
		const focused = document.activeElement?.closest<HTMLElement>("[data-file-path-input]");
		const editor = focused && event.currentTarget.contains(focused) ? focused : null;
		const captured = editor ? null : capturePrimaryInput();
		if (!editor && !captured) { setNotice("Open a chat to attach file paths."); return; }
		if (attachmentUploadInProgress()) { setNotice("Wait for the current upload to finish."); return; }
		// Send stays locked from the folder scan through the last upload.
		const release = beginAttachmentUpload();
		setNotice("Preparing upload…");
		try {
			const items = await itemsFromEntries(entries);
			if (items.length === 0) { setNotice("The upload failed. Try again."); return; }
			setNotice(uploadProgressNotice(1, items.length));
			const outcome = await uploadAttachments(items, { onProgress: (current, total) => setNotice(uploadProgressNotice(current, total)) });
			const notices: string[] = [];
			if (outcome.paths.length > 0) {
				let inserted: boolean;
				if (editor) {
					inserted = editor.isConnected;
					if (inserted) editor.dispatchEvent(new CustomEvent(INSERT_FILE_PATHS_EVENT, { detail: outcome.paths }));
				} else inserted = captured!.append(outcome.paths.map(quoteFilePath).join(" "));
				if (!inserted) notices.push("Upload finished, but the draft it was for is closed.");
			}
			const final = uploadNotice(outcome);
			if (final) notices.push(final);
			setNotice(notices.join(" "));
		} catch (error) {
			setNotice(error instanceof UploadTooLargeError ? UPLOAD_TOO_LARGE_NOTICE : "The upload failed. Try again.");
		} finally {
			release();
		}
	};
	return (
		<main
			ref={root}
			className={className}
			data-testid="file-path-drop-zone"
			onDragEnter={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				depth.current++;
				setDragging(true);
				// A running upload's progress notice must not vanish mid-upload.
				if (!attachmentUploadInProgress()) setNotice("");
			}}
			onDragOver={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = "copy";
			}}
			onDragLeave={(event) => {
				if (!hasFiles(event)) return;
				depth.current = Math.max(0, depth.current - 1);
				if (depth.current === 0) setDragging(false);
			}}
			onDragEnd={clearDrag}
			onDrop={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				event.stopPropagation();
				clearDrag();
				const resolve = window.lh?.getPathForFile;
				if (!resolve) { void uploadDrop(event); return; }
				// Inspect only the dropped item's type, never traverse its entries.
				// Positively known directories get a durable trailing separator.
				const entries = Array.from(event.dataTransfer.items).filter((item) => item.kind === "file");
				const paths: string[] = [];
				let skipped = 0;
				for (const [index, file] of Array.from(event.dataTransfer.files).entries()) {
					try {
						let directory = false;
						try { directory = entries[index]?.webkitGetAsEntry?.()?.isDirectory === true; }
						catch { /* Unknown type stays unmarked, not guessed. */ }
						const original = resolve(file);
						const path = directory ? directoryReferencePath(original) : original;
						quoteFilePath(path); // Same rooted-path validity rule as typed chips.
						paths.push(path);
					} catch { skipped++; }
				}
				if (paths.length === 0) {
					setNotice("No local file paths were available. Drop existing files or folders from your computer.");
					return;
				}
				const focused = document.activeElement?.closest<HTMLElement>("[data-file-path-input]");
				if (focused && event.currentTarget.contains(focused)) {
					focused.dispatchEvent(new CustomEvent(INSERT_FILE_PATHS_EVENT, { detail: paths }));
				} else if (!appendToPrimaryInput(paths.map(quoteFilePath).join(" "))) {
					setNotice("Open a chat to attach file paths.");
					return;
				}
				setNotice(skipped ? "Some dropped items had no available file path." : "");
			}}
		>
			{children}
			{dragging && (
				<div data-testid="file-path-drop-indicator" className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/85 p-6 text-center backdrop-blur-sm">
					<div className="flex max-w-md flex-col items-center gap-3">
						<FileSymlinkIcon className="size-8 text-primary" aria-hidden />
						<span className="font-ui text-sm">{window.lh?.getPathForFile ? "Drop to attach file paths" : "Drop to upload files"}</span>
					</div>
				</div>
			)}
			{notice && <div role="status" className="absolute bottom-2 left-1/2 z-50 flex max-w-[90%] -translate-x-1/2 items-center gap-2 rounded-md border bg-card px-3 py-2 font-ui text-xs shadow-sm">
				<span>{notice}</span>
				<button type="button" aria-label="Dismiss attachment notice" onClick={() => setNotice("")} className="shrink-0 rounded-sm p-1 hover:bg-accent"><XIcon className="size-3" aria-hidden /></button>
			</div>}
		</main>
	);
}
