import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { itemProofLookupSchema } from "@/lib/takeoff/item-table-contracts";
import { readAffaireItemProofs } from "@/lib/takeoff/item-table-server";

/** Read one poste. Keep the member's search text out of the URL. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = itemProofLookupSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Indiquez un seul poste de métré.", undefined, "VALIDATION_ERROR");
    return ok(await runInRouteRequestScope(() => readAffaireItemProofs(projectId, body.data)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
