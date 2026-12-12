import { z } from "zod";
import { readAffaireDocumentSource } from "@/lib/affaires/intake-document-preview";
import { toErrorResponse } from "@/lib/http/api-response";
import { ownedByteStream, withPrivateNoStore } from "@/lib/http/response";

export const runtime = "nodejs";
export const maxDuration = 300;
const paramsSchema = z.object({
  projectId: z.string().uuid(),
  documentId: z.string().uuid(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string; documentId: string }> },
) {
  try {
    const { projectId, documentId } = paramsSchema.parse(await params);
    const download = new URL(request.url).searchParams.get("download") === "1";
    const document = await readAffaireDocumentSource(
      projectId,
      documentId,
      download,
      request.signal,
    );
    const filename =
      document.fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180) ||
      "document";
    const encoded = encodeURIComponent(document.fileName).replace(
      /['()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const { content } = document;
    // Storage already returned a bounded, immutable Blob. Avoid keeping extra
    // document-sized copies while the browser is still reading the response.
    const body = content instanceof Blob ? content : ownedByteStream(content);
    return new Response(body, {
      headers: {
        "Content-Type": document.mimeType,
        "Content-Length": String(document.byteLength),
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"; filename*=UTF-8''${encoded}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  } catch (error) {
    const response = toErrorResponse(error);
    return withPrivateNoStore(response);
  }
}
