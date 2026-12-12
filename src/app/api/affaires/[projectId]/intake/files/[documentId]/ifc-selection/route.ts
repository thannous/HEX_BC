import { z } from "zod";

import { documentIfcChoice } from "@/lib/affaires/ifc-selection-server";
import { saveIfcChoiceSchema } from "@/lib/cad/ifc-selection";
import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";
import { withPrivateNoStore } from "@/lib/http/response";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const ids = z.object({ projectId: z.string().uuid(), documentId: z.string().uuid() });
type Context = { params: Promise<z.infer<typeof ids>> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { projectId, documentId } = ids.parse(await params);
    return withPrivateNoStore(ok(await documentIfcChoice(projectId, documentId)));
  } catch (error) {
    return withPrivateNoStore(toErrorResponse(error));
  }
}

export async function PATCH(request: Request, { params }: Context) {
  try {
    const { projectId, documentId } = ids.parse(await params);
    if (!isSameOriginRequest(request)) throw badRequest("Origine de requête refusée.");
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      throw badRequest("Un choix au format JSON est requis.");
    const change = saveIfcChoiceSchema.parse(await readJsonBody(request, { maxBytes: 12 * 1024 }));
    return withPrivateNoStore(ok(await documentIfcChoice(projectId, documentId, change, request.signal)));
  } catch (error) {
    return withPrivateNoStore(toErrorResponse(error));
  }
}
