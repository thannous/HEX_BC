import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { countMarksEditRequestSchema, countMarksQuerySchema } from "@/lib/takeoff/count-marks-contracts";
import { readSymbolSearch } from "@/lib/takeoff/count-marks-symbol-server";
import { editCountMarksAsMember, readCountMarksView } from "@/lib/takeoff/count-marks-server";

/**
 * The counted marks of one answer on one page of its plan, for any reader of the affaire: a page of marks (the server's
 * total apart from the number loaded), the answer's server-side count and what the member may do with them.
 */
export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = countMarksQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Page de repères invalide.", undefined, "VALIDATION_ERROR");
    // One call is one request scope: the member and the affaire's check, shared by the marks and the search, read once.
    return await runInRouteRequestScope(async () => {
      const view = await readCountMarksView(projectId, { answerId: query.data.reponse, page: query.data.page,
        states: query.data.etats, afterMarkId: query.data.apres ?? null, limit: query.data.limite });
      if (query.data.recherchePoste && !query.data.apres && view.summary.counted && view.edit.reason !== "replaced" && view.edit.reason !== "comparison") {
        try {
          const symbolSearch = await readSymbolSearch(projectId, query.data.recherchePoste);
          return ok({ ...view, symbolSearch });
        } catch (error) {
          const response = toErrorResponse(error);
          if (response.status === 401 || response.status === 403) return response;
        }
      }
      return ok(view);
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** An operator's correction of marks: N gestures in one command, under the expected revisions and an intention key. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const body = countMarksEditRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!body.success) throw unprocessableEntity("Modification de repères invalide.", undefined, "TAKEOFF_MARKS_INVALID");
    return ok(await editCountMarksAsMember(projectId, body.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
