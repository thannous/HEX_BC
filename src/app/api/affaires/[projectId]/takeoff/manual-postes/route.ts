import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { manualPosteAllowedQuerySchema, manualPosteRequestSchema } from "@/lib/takeoff/manual-poste-contracts";
import { createManualPosteOnPlan, readManualPosteAllowed } from "@/lib/takeoff/manual-poste-server";

/** Whether « Créer et pointer » is offered on the analysis named (`analyse`): the command's own rule, for the member. */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = manualPosteAllowedQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Analyse invalide.", undefined, "VALIDATION_ERROR");
    return ok({ allowed: await readManualPosteAllowed(projectId, query.data.analyse) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * « Nouveau poste » from the plan: the poste added to the affaire's list and its manual answer in the analysis named, on
 * its plan, in one command. The member is the session's; the same intention key replays the same poste.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = manualPosteRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) {
      throw unprocessableEntity(body.error.issues[0]?.message ?? "Poste invalide.", undefined, "VALIDATION_ERROR");
    }
    return ok(await createManualPosteOnPlan(projectId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
