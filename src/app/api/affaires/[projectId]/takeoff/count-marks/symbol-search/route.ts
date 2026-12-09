import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { symbolSearchQuerySchema, symbolSearchRequestSchema } from "@/lib/takeoff/count-marks-symbol-contracts";
import { readSymbolSearch, searchCountSymbols } from "@/lib/takeoff/count-marks-symbol-server";

export const maxDuration = 60;

export async function GET(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const query = symbolSearchQuerySchema.safeParse(searchParamsObject(request));
    if (!query.success) throw unprocessableEntity("Poste de métré invalide.");
    return ok(await readSymbolSearch(projectId, query.data.poste));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const command = symbolSearchRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!command.success) throw unprocessableEntity("Rectangle de recherche invalide. Encadrez un seul symbole dans la légende.");
    // A member who leaves stops the search: the page under way stops, nothing is saved.
    return ok(await searchCountSymbols(projectId, command.data, request.signal));
  } catch (error) {
    return toErrorResponse(error);
  }
}
