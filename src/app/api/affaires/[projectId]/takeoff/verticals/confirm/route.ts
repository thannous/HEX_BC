import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { verticalConfirmRequest } from "@/lib/takeoff/vertical-send-contracts";
import { confirmVerticalSend } from "@/lib/takeoff/vertical-send-server";

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = verticalConfirmRequest.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Sélection de liaisons verticales invalide.");
    return ok(await confirmVerticalSend(projectId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
