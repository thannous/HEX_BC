import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { planTracesQuerySchema } from "@/lib/takeoff/plan-traces/api-contracts";
import { planTracePageSchema } from "@/lib/takeoff/plan-traces/contracts";
import { editPlanTraces, readPlanTraces } from "@/lib/takeoff/plan-traces/server";

function parseGeometry(text: string | undefined): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/**
 * The tracés laid by hand on one copy of a plan, for any reader of the affaire: every page that has some, each tracé
 * with the value the server derives, the totals by poste and what the member may do for the poste shown; with `page`,
 * `fichier` and `geometrie`, a page with no tracé yet as the screen shows it (its size and its own scale, nothing written).
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = planTracesQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Plan de tracés invalide.", undefined, "VALIDATION_ERROR");
    const { page, fichier, geometrie } = query.data;
    let probe = null;
    if (page !== undefined || fichier || geometrie) {
      const geometry = planTracePageSchema.shape.geometry.safeParse(parseGeometry(geometrie));
      if (page === undefined || !fichier || !geometry.success) throw unprocessableEntity("Page sondée invalide.", undefined, "VALIDATION_ERROR");
      probe = { page, planFileId: fichier, geometry: geometry.data };
    }
    return ok(await readPlanTraces(projectId, { planLogicalId: query.data.plan, planContentSha256: query.data.empreinte,
      itemId: query.data.poste ?? null, probe }));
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
