import { ok, toErrorResponse } from "@/lib/http/api-response";
import { getEstimateSendGating } from "@/lib/estimates/version-lifecycle-server";
import { uuidRouteParam } from "@/lib/http/request";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const data = await getEstimateSendGating(versionId, { rereadRevision: true });
    return ok(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}
