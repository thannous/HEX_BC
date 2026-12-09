import { ok, toErrorResponse } from "@/lib/http/api-response";
import { previewPriceProposals } from "@/lib/estimates/price-proposal-server";
import { uuidRouteParam } from "@/lib/http/request";

/** « Proposer les prix » : recherche en lecture seule des prix des lignes sans prix d'un brouillon (TI-808). */
export async function POST(_request: Request, { params }: { params: Promise<{ versionId: string }> }) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    return ok(await previewPriceProposals(versionId));
  } catch (error) {
    return toErrorResponse(error);
  }
}
