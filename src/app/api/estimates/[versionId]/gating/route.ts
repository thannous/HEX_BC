import { ok, toErrorResponse } from "@/lib/http/api-response";
import { getEstimateSendBlockers, getEstimateSendGating } from "@/lib/estimates/version-lifecycle-server";
import { uuidRouteParam } from "@/lib/http/request";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const data = new URL(request.url).searchParams.get("view") === "blockers"
      ? await getEstimateSendBlockers(versionId)
      : await getEstimateSendGating(versionId, { rereadRevision: true });
    return ok(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}
