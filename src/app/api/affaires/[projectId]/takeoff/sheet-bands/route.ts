import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { sheetBandsQuerySchema } from "@/lib/takeoff/sheet-band-contracts";
import { decideSheetBand, readSheetBands } from "@/lib/takeoff/sheet-band-server";

/**
 * The common band of two sheets of one level for a poste, in the analysis of the reading shown: each level's band as the
 * registration of its sheets finds it now, the member's decision on it, and the poste's marks drawn on both sheets.
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = sheetBandsQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Poste ou lecture invalide.", undefined, "VALIDATION_ERROR");
    return ok(await readSheetBands(projectId, { itemId: query.data.poste, jobId: query.data.lecture }));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** An operator's word: a band confirmed, refused or cleared; two marks kept apart or joined again. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await decideSheetBand(projectId, await parseJsonBody(request, badRequest)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
