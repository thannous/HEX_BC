import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { openObjectReading } from "@/lib/takeoff/object-reading/access-server";
import { readObjectBook, saveObjectBook } from "@/lib/takeoff/object-reading/book-server";
import { objectBookSchema } from "@/lib/takeoff/object-reading/contracts";

type Params = { params: Promise<{ projectId: string }> };

/** What is counted in an affaire, how each kind is drawn, and what is never sent. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await readObjectBook(await openObjectReading(projectId, "read")));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** Saves the book over the revision seen. */
export async function PUT(request: Request, { params }: Params) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const access = await openObjectReading(projectId, "write");
    return ok(await saveObjectBook(access, objectBookSchema.parse(await parseJsonBody(request, badRequest))));
  } catch (error) {
    return toErrorResponse(error);
  }
}
