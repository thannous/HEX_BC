import { z } from "zod";
import { readAffaireDocumentSource } from "@/lib/affaires/intake-document-preview";
import { badRequest, conflict, ok, toErrorResponse } from "@/lib/http/api-response";
import { readDceWorkbook } from "@/lib/affaires/dce-workbook";
import { previewKind } from "@/lib/affaires/dce-preview";
import { acquireWorkbookParseSlot } from "@/lib/spreadsheet-workbook-parse-pool";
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
    const query = new URL(request.url).searchParams;
    const download = query.get("download") === "1";
    if (!download && query.get("preview") === "office") {
      if (request.headers.get("x-mergeone-dce") !== "1") throw badRequest("Requête de consultation invalide.");
      const sheet = z.coerce.number().int().min(0).max(255).parse(query.get("sheet") ?? 0);
      const release = acquireWorkbookParseSlot();
      if (!release) throw conflict("Le lecteur est occupé. Réessayez dans quelques instants.");
      try {
        // Same project/tenant and Drive checks as the original. Only inert cell text leaves the worker.
        const file = await readAffaireDocumentSource(projectId, documentId, true, request.signal);
        if (previewKind(file.fileName) !== "excel") throw badRequest("Ce fichier n’est pas un classeur.");
        if (file.byteLength > 16 * 1024 ** 2) throw badRequest("L’aperçu Excel est limité à 16 Mio.");
        if (request.signal.aborted) throw badRequest("Lecture du classeur interrompue.");
        const bytes = file.content instanceof Blob ? new Uint8Array(await file.content.arrayBuffer()) : file.content;
        const preview = await readDceWorkbook(bytes, sheet, request.signal).catch(() => {
          throw badRequest("Lecture du classeur impossible. Il peut être protégé, endommagé ou trop volumineux.");
        });
        return withPrivateNoStore(ok(preview));
      } finally {
        release();
      }
    }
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
        "Content-Disposition": `${download || document.mimeType === "message/rfc822" ? "attachment" : "inline"}; filename="${filename}"; filename*=UTF-8''${encoded}`,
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
