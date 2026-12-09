import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { handAnalysisRequestSchema } from "@/lib/takeoff/hand-analysis-contracts";
import { openHandAnalysis, readHandAnalysisPlans } from "@/lib/takeoff/hand-analysis-server";

/** The affaire's plans for « Mesurer ce plan à la main », with what the command would answer the member now. */
export async function GET(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await readHandAnalysisPlans(projectId));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * « Mesurer ce plan à la main »: the plan copy named opened for measuring without any automatic reading, in one command.
 * The member is the session's; the same intention key replays the same analysis.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = handAnalysisRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Plan ou pages invalides.", undefined, "VALIDATION_ERROR");
    return ok(await openHandAnalysis(projectId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
