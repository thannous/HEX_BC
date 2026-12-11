import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { proposalRequest } from "@/lib/takeoff/reperage/model";
import { proposeCalage } from "@/lib/takeoff/reperage/server";
export const maxDuration = 65;
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = proposalRequest.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Les deux feuilles et leurs révisions sont requises.");
    return ok(await proposeCalage(projectId, body.data, request.signal));
  } catch (error) {
    return toErrorResponse(error);
  }
}
