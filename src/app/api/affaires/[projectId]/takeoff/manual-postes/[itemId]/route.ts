import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { reusePosteOnPlan } from "@/lib/takeoff/manual-poste-server";
import { manualPosteRemovalRequestSchema, usePosteOnPlanSchema } from "@/lib/takeoff/manual-poste-contracts";
import { readManualPosteRemoval, removeManualPoste } from "@/lib/takeoff/manual-poste-removal-server";

type Context = { params: Promise<{ projectId: string; itemId: string }> };

/** « Supprimer ce poste », before the confirmation: what goes with the poste, or why it stays. Writes nothing. */
export async function GET(_request: Request, { params }: Context) {
  try {
    const { projectId, itemId } = await uuidRouteParamsOr404(params, "Poste introuvable.", "projectId", "itemId");
    return ok(await readManualPosteRemoval(projectId, itemId));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** « Supprimer ce poste »: a poste added by hand leaves the list, with its tracés and its marks, in one command. */
export async function DELETE(request: Request, { params }: Context) {
  try {
    const { projectId, itemId } = await uuidRouteParamsOr404(params, "Poste introuvable.", "projectId", "itemId");
    const body = manualPosteRemovalRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Suppression invalide.", undefined, "VALIDATION_ERROR");
    return ok(await removeManualPoste(projectId, itemId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** « Utiliser » opens the existing poste on this plan, without creating a second poste. */
export async function POST(request: Request, { params }: Context) {
  try {
    const { projectId, itemId } = await uuidRouteParamsOr404(params, "Poste introuvable.", "projectId", "itemId");
    const body = usePosteOnPlanSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Rattachement invalide.", undefined, "VALIDATION_ERROR");
    return ok(await reusePosteOnPlan(projectId, itemId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
