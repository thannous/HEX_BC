import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { itemSelectionRequestSchema } from "@/lib/takeoff/item-table-contracts";
import { freezeAffaireItemSelection } from "@/lib/takeoff/item-table-server";

/** The frozen selection of a filter (every result, beyond the page shown) or of ticked items, with the revisions to name. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = itemSelectionRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Sélection invalide.", undefined, "VALIDATION_ERROR");
    const { scope, selection } = body.data;
    return ok(await freezeAffaireItemSelection(projectId, {
      scope, ...(body.data.entry_plans && { entryPlans: true }), ...(body.data.vertical_part && { verticalPart: true }),
      selection: selection.kind === "filter" ? selection : { kind: "items", itemIds: selection.item_ids.map((id) => id.toLowerCase()) },
    }));
  } catch (error) {
    return toErrorResponse(error);
  }
}
