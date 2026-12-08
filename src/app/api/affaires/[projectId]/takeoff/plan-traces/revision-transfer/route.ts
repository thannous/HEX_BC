import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { planTraceRevisionTransferQuerySchema } from "@/lib/takeoff/plan-traces/revision-transfer-contracts";
import {
  applyPlanTracesRevisionTransfer,
  readPlanTracesRevisionTransfer,
} from "@/lib/takeoff/plan-traces/revision-transfer-server";

/**
 * Preview manual plan traces (`takeoff_plan_traces`) on an earlier plan revision page and inspect
 * whether the newer revision page is sealed and ready for carry-over.
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = planTraceRevisionTransferQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) {
      throw unprocessableEntity("Paramètres de report de tracés invalides.", undefined, "VALIDATION_ERROR");
    }
    return ok(await readPlanTracesRevisionTransfer(projectId, query.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * Apply confirmed intact manual plan traces onto a sealed newer plan revision copy via
 * `public.edit_takeoff_plan_traces`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await applyPlanTracesRevisionTransfer(projectId, await parseJsonBody(request, badRequest)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
