import { ok, toErrorResponse } from "@/lib/http/api-response";
import { uuidRouteParamsOr404 } from "@/lib/http/request";
import { atelierPilotMode } from "@/lib/takeoff/atelier-sdk-pilot";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { readAffaireItemTable } from "@/lib/takeoff/item-table-server";

/** A page of the affaire's table of items, for any of its readers: scope, filters, page and focus from the address. */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = new URL(request.url).searchParams;
    const includeDpgfReference = query.get("includeDpgfReference") === "1"
      && (process.env.MERGEONE_WEBMCP === "1" || atelierPilotMode() === "sdk");
    const includeProofPlanNames = query.get("proofPlanNames") === "1";
    const includeListOrigin = query.get("listOrigin") === "1";
    const includeGapUnit = query.get("gapUnit") === "1";
    return ok(await readAffaireItemTable(projectId, readItemTableAddress(query), query.get("detail") === "1",
      query.get("sectionFacet") === "1", { includeDpgfReference, ...(includeProofPlanNames && { includeProofPlanNames }),
        ...(includeListOrigin && { includeListOrigin }), ...(includeGapUnit && { includeGapUnit }) }));
  } catch (error) {
    return toErrorResponse(error);
  }
}
