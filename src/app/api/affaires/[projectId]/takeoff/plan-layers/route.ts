import { ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { planLayersQuerySchema } from "@/lib/takeoff/plan-layers/contracts";
import { readPlanLayers } from "@/lib/takeoff/plan-layers/server";

/**
 * Multi-poste read-only layers on one displayed plan sheet page: hand-drawn lengths/surfaces,
 * active count marks across all postes of the sheet, and saved room outlines (proposal:piece).
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = planLayersQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Paramètres de calques du plan invalides.", undefined, "VALIDATION_ERROR");
    // One call is one request scope: the member and the affaire's check are read once.
    return ok(
      await runInRouteRequestScope(() => readPlanLayers(projectId, {
        planLogicalId: query.data.plan,
        planContentSha256: query.data.empreinte,
        page: query.data.page,
        planFileId: query.data.planFileId ?? null,
      })),
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
