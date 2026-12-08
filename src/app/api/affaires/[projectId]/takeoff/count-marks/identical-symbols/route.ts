import { badRequest, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { identicalSymbolsRequestSchema } from "@/lib/takeoff/identical-symbols-contracts";
import { findIdenticalSymbols } from "@/lib/takeoff/identical-symbols-server";

export const maxDuration = 30;

/** « Symboles identiques »: the symbol under a tap (or in a box) and its copies on the page shown. Writes nothing. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const command = identicalSymbolsRequestSchema.safeParse(await parseJsonBody(request, badRequest));
    if (!command.success) throw unprocessableEntity("Point ou rectangle invalide sur la page affichée.");
    // A tap the member replaced (or a page left) aborts the request: its match stops between two slices.
    return ok(await findIdenticalSymbols(projectId, command.data, request.signal));
  } catch (error) {
    return toErrorResponse(error);
  }
}
