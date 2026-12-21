import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { uuidRouteParamsOr404 } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { auditInput } from "@/lib/takeoff/item-audit";
import { readAffaireItemAudit, readAffaireItemTable, readRetainedItemPage } from "@/lib/takeoff/item-table-server";

/**
 * A page of the affaire's table of items, for any of its readers: scope, filters, page and focus from the address. One
 * call is one request scope: the member and the affaire's check are read once.
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = new URL(request.url).searchParams;
    if (query.has("auditMetre")) {
      const parsed = auditInput.safeParse({ section: query.get("section") ?? undefined });
      const detail = query.get("detailEcart");
      if (!parsed.success || (detail !== null && detail !== "1") || query.getAll("detailEcart").length > 1 ||
        query.get("auditMetre") !== "1" || query.getAll("auditMetre").length !== 1 ||
        query.getAll("section").length > 1 || [...query.keys()].some(key => key !== "auditMetre" && key !== "section" && key !== "detailEcart")) {
        throw badRequest("L’audit porte sur toute l’affaire ou sur un seul lot.");
      }
      const section = parsed.data.section ?? null;
      return ok(await runInRouteRequestScope(() => readAffaireItemAudit(projectId, section, detail === "1")));
    }
    if (query.has("detailEcart")) throw badRequest("Le détail de l’écart nécessite un audit du métré.");
    if (query.has("retainedByLevel")) {
      const offset = query.get("offset") ?? "0";
      if (query.get("retainedByLevel") !== "1" || query.getAll("retainedByLevel").length !== 1 ||
        query.getAll("offset").length > 1 || !/^(?:0|[1-9]\d{0,4})$/.test(offset) ||
        [...query.keys()].some((key) => key !== "retainedByLevel" && key !== "offset")) {
        throw badRequest("Les quantités par niveau portent sur toute l’affaire. Seul le décalage est accepté.");
      }
      return ok(await runInRouteRequestScope(() => readRetainedItemPage(projectId, Number(offset))));
    }
    // Whether the list holds a DPGF quantity anywhere: the table's DPGF columns follow it, and the page's tools read it.
    const includeDpgfReference = query.get("includeDpgfReference") === "1";
    const includeProofPlanNames = query.get("proofPlanNames") === "1";
    const includeListOrigin = query.get("listOrigin") === "1";
    const includeGapUnit = query.get("gapUnit") === "1";
    const includeDrawingPages = query.get("quantityCheck") === "1" ? "quantities" : query.get("drawingPages") === "1";
    const includeVerticalPart = query.get("verticalPart") === "1";
    return ok(await runInRouteRequestScope(() => readAffaireItemTable(projectId, readItemTableAddress(query),
      query.get("detail") === "1", query.get("sectionFacet") === "1", { includeDpgfReference,
        ...(query.get("proofPlanRevisions") === "1" && { includeProofPlanRevisions: true }),
        ...(query.get("gapVersion") === "1" && { includeGapVersion: true }),
        ...(includeProofPlanNames && { includeProofPlanNames }), ...(includeListOrigin && { includeListOrigin }),
        ...(includeDrawingPages && { includeDrawingPages }), ...(includeGapUnit && { includeGapUnit }), ...(includeVerticalPart && { includeVerticalPart }) })));
  } catch (error) {
    return toErrorResponse(error);
  }
}
