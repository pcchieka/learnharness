import { createAttachmentUploadRoute } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// This route skips Proxy body cloning, NOT the API request policy (checked in the handler).
export const PUT = createAttachmentUploadRoute().PUT;
