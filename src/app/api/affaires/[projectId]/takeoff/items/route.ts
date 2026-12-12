import { ok, toErrorResponse } from "@/lib/http/api-response";
import { uuidRouteParamsOr404 } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { readAffaireItemTable } from "@/lib/takeoff/item-table-server";

/**
 * A page of the affaire's table of items, for any of its readers: scope, filters, page and focus from the address. One
 * call is one request scope: the member and the affaire's check are read once.
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = new URL(request.url).searchParams;
    // Whether the list holds a DPGF quantity anywhere: the table's DPGF columns follow it, and the page's tools read it.
    const includeDpgfReference = query.get("includeDpgfReference") === "1";
    const includeProofPlanNames = query.get("proofPlanNames") === "1";
    const includeListOrigin = query.get("listOrigin") === "1";
    const includeGapUnit = query.get("gapUnit") === "1";
    const includeDrawingPages = query.get("drawingPages") === "1";
    const includeVerticalPart = query.get("verticalPart") === "1";
    return ok(await runInRouteRequestScope(() => readAffaireItemTable(projectId, readItemTableAddress(query),
      query.get("detail") === "1", query.get("sectionFacet") === "1", { includeDpgfReference,
        ...(includeProofPlanNames && { includeProofPlanNames }), ...(includeListOrigin && { includeListOrigin }),
        ...(includeDrawingPages && { includeDrawingPages }), ...(includeGapUnit && { includeGapUnit }), ...(includeVerticalPart && { includeVerticalPart }) })));
  } catch (error) {
    return toErrorResponse(error);
  }
}
