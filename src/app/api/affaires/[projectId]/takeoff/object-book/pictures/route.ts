import { ok, toErrorResponse } from "@/lib/http/api-response";
import { uuidRouteParamsOr404 } from "@/lib/http/request";
import { openObjectReading } from "@/lib/takeoff/object-reading/access-server";
import { drawBookPictures } from "@/lib/takeoff/object-reading/sheet-server";

/** The framed examples of the book, cut from their plans. Apart from the book: drawing takes seconds. */
export async function GET(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await drawBookPictures(await openObjectReading(projectId, "read")));
  } catch (error) {
    return toErrorResponse(error);
  }
}
