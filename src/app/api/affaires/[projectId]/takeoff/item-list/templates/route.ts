import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { confirmItemListTemplate, previewItemListTemplate } from "@/lib/takeoff/item-list-template-application-server";
import { itemListTemplateRequestSchema } from "@/lib/takeoff/item-list-template-contracts";
import { wakeTakeoffLaunchConsumer } from "@/lib/takeoff/launch-request-server";

/** Preview or confirm an additive application of a published or personal template. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = itemListTemplateRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Choix de gabarit invalide. Rechargez la liste des postes.", undefined, "VALIDATION_ERROR");
    if (body.data.kind === "preview") return ok(await previewItemListTemplate(projectId, body.data.source));
    const receipt = await confirmItemListTemplate(projectId, {
      reviewToken: body.data.review_token,
      intentKey: body.data.intent_key,
    });
    wakeTakeoffLaunchConsumer();
    return ok({ kind: "recorded" as const, ...receipt });
  } catch (error) {
    return toErrorResponse(error);
  }
}
