import { ok, toErrorResponse } from "@/lib/http/api-response";
import { uuidRouteParams } from "@/lib/http/request";
import { getEstimateLinePriceSources } from "@/lib/estimates/kit-price-sources-server";

/** Kits lot C: where the price of a kit's article line may come from (reference price, tariffs valid today). */
export async function GET(_request: Request, { params }: { params: Promise<{ versionId: string; itemId: string }> }) {
  try {
    const { versionId, itemId } = await uuidRouteParams(params, "versionId", "itemId");
    return ok(await getEstimateLinePriceSources({ versionId, itemId }));
  } catch (error) {
    return toErrorResponse(error);
  }
}
