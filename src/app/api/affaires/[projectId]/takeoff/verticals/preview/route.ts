import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { verticalPreviewRequest } from "@/lib/takeoff/vertical-send-contracts";
import { previewVerticalSend } from "@/lib/takeoff/vertical-send-server";

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = verticalPreviewRequest.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Sélection de liaisons verticales invalide.");
    return ok(await previewVerticalSend(projectId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
