import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { countMarksLocateRequestSchema } from "@/lib/takeoff/count-mark-locate-contracts";
import { locateAnswerCountMarks } from "@/lib/takeoff/count-mark-locate-server";

export const maxDuration = 60;

/** « Situer sur le plan »: an operator asks the free label proposals of an answer read before they were recorded, once. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = countMarksLocateRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Réponse de poste invalide.", undefined, "TAKEOFF_MARKS_INVALID");
    return ok(await locateAnswerCountMarks(projectId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
