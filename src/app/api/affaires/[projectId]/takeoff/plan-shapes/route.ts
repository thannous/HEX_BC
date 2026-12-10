import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { planShapesQuerySchema } from "@/lib/takeoff/plan-shapes/contracts";
import { editPlanShapes, readPlanShapes } from "@/lib/takeoff/plan-shapes/server";

/**
 * The shapes posed on one copy of a plan, for any reader of the affaire: every page that has some, each live shape with
 * its poste and label, and what the member may do.
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = planShapesQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Plan de formes invalide.", undefined, "VALIDATION_ERROR");
    return ok(await readPlanShapes(projectId, { planLogicalId: query.data.plan, planContentSha256: query.data.empreinte,
      itemId: query.data.poste ?? null }));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** An operator's command on one page: up to 50 gestures under the revision seen and an intention key. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await editPlanShapes(projectId, await parseJsonBody(request, badRequest)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
