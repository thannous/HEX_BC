import { requestedEstimatePdfLayout } from "@/lib/estimates/pdf-layout";
import { readNativeEstimatePdf } from "@/lib/estimates/pdf-generator";
import { sourceReferencePdfDisposition } from "@/lib/estimates/source-reference-http";
import { ApiError, badRequest, toErrorResponse } from "@/lib/http/api-response";
import { searchParamsObject, uuidRouteParam } from "@/lib/http/request";

export const runtime = "nodejs";

/** Same authenticated document for the browser's PDF reader and for saving. */
export async function GET(request: Request, { params }: { params: Promise<{ versionId: string }> }) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const query = searchParamsObject(request);
    const revision = Number(query.revision);
    if (!/^\d+$/.test(query.revision ?? "") || !Number.isSafeInteger(revision)) {
      throw badRequest("Révision de devis invalide.");
    }
    const { buffer, filename } = await readNativeEstimatePdf(versionId, revision, requestedEstimatePdfLayout(query));
    const disposition = sourceReferencePdfDisposition(filename);
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": query.download === "1" ? disposition.replace(/^inline/, "attachment") : disposition,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch (error) {
    // A document navigation is opened directly by the browser. Never offer a
    // JSON error as a file, or expose internal exception details in the reader.
    const { status } = toErrorResponse(error);
    const message = status === 409 ? "La version a changé. Rechargez l'aperçu."
      : status === 401 ? "Reconnectez-vous pour accéder au PDF."
      : status === 403 || status === 404 ? "Ce document est inaccessible."
      : error instanceof ApiError && error.code === "ESTIMATE_PDF_PAGE_OVERFLOW" ? error.message
      : "Impossible de préparer ou de vérifier le PDF de cette version. Revenez au devis et réessayez.";
    return new Response(message, {
      status,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
}
