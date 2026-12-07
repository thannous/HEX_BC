import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { planTracesQuerySchema } from "@/lib/takeoff/plan-traces/api-contracts";
import { editPlanTraces, readPlanTraces } from "@/lib/takeoff/plan-traces/server";

/**
 * The tracés laid by hand on one copy of a plan, for any reader of the affaire: every page that has some, each tracé
 * with the value the server derives, the totals by poste and what the member may do for the poste shown.
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = planTracesQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Plan de tracés invalide.", undefined, "VALIDATION_ERROR");
    return ok(await readPlanTraces(projectId, { planLogicalId: query.data.plan, planContentSha256: query.data.empreinte,
      itemId: query.data.poste ?? null }));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** An operator's command on one page: up to 50 gestures under the revision seen and an intention key. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await editPlanTraces(projectId, await parseJsonBody(request, badRequest)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
