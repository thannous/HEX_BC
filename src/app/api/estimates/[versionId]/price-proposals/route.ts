import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { priceProposalApplyInputSchema } from "@/lib/estimates/price-proposal-contracts";
import { applyPriceProposals } from "@/lib/estimates/price-proposal-server";
import { parseJsonBody, uuidRouteParam } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";

/** Prix proposés confirmés : une écriture atomique du brouillon au jeton If-Match (TI-808). */
export async function POST(request: Request, { params }: { params: Promise<{ versionId: string }> }) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const body = priceProposalApplyInputSchema.parse(await parseJsonBody(request, badRequest));
    return ok(await runInRouteRequestScope(() => applyPriceProposals(versionId, body, request.headers.get("if-match")?.trim() || null)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
