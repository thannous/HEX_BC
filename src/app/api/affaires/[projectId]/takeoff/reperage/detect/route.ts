import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { detectionRequest } from "@/lib/takeoff/reperage/detection-model";
import { detectOnSheet } from "@/lib/takeoff/reperage/server";
export const maxDuration = 65;
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = detectionRequest.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("La feuille et son bâtiment sont requis.");
    return ok(await detectOnSheet(projectId, body.data, request.signal));
  } catch (error) {
    return toErrorResponse(error);
  }
}
