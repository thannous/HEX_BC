import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { itemListApplyPersonalTemplateRequestSchema } from "@/lib/takeoff/item-list-contracts";
import { applyPersonalTemplateToAffaire } from "@/lib/takeoff/item-list-server";
import { wakeTakeoffLaunchConsumer } from "@/lib/takeoff/launch-request-server";

/** Copy the member's selected personal template version into the affaire's item list. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = itemListApplyPersonalTemplateRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Choix de gabarit invalide. Rechargez la liste des postes.", undefined, "VALIDATION_ERROR");
    const receipt = await applyPersonalTemplateToAffaire(projectId, {
      expectedRevision: body.data.expected_revision, templateId: body.data.template_id,
      templateRevision: body.data.template_revision, intentKey: body.data.intent_key,
    });
    wakeTakeoffLaunchConsumer();
    return ok(receipt);
  } catch (error) {
    return toErrorResponse(error);
  }
}
