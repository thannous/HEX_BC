import { forbidden, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";
import { searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { annotationCommandSchema, annotationQuerySchema } from "@/lib/takeoff/plan-annotations/contracts";
import { personalAnnotations } from "@/lib/takeoff/plan-annotations/server";

type Context = { params: Promise<{ projectId: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const sheet = annotationQuerySchema.safeParse(searchParamsObject(request));
    if (!sheet.success) throw unprocessableEntity("Page d’annotations invalide.");
    const response = ok(await runInRouteRequestScope(() => personalAnnotations(projectId, sheet.data)));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    if (!isSameOriginRequest(request)) throw forbidden("Origine de la requête refusée.");
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const command = annotationCommandSchema.safeParse(await readJsonBody(request, { maxBytes: 1_600_000 }));
    if (!command.success) throw unprocessableEntity("Annotations invalides ou trop volumineuses.");
    return ok(await runInRouteRequestScope(() => personalAnnotations(projectId, command.data.sheet, command.data)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
