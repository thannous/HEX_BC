import { ok, toErrorResponse } from "@/lib/http/api-response";
import { GATING_LINES_HEADER } from "@/lib/estimates/send-gating-lines";
import { withPrivateNoStore } from "@/lib/http/response";
import { getEditorSendGating, getEstimateSendBlockers, getEstimateSendGating } from "@/lib/estimates/version-lifecycle-server";
import { uuidRouteParam } from "@/lib/http/request";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const view = new URL(request.url).searchParams.get("view");
    if (view === "blockers") return withPrivateNoStore(ok(await getEstimateSendBlockers(versionId)));
    const lineSet = request.headers.get(GATING_LINES_HEADER);
    const data = lineSet && /^[a-f0-9]{64}$/.test(lineSet)
      ? await getEditorSendGating(versionId, lineSet)
      : await getEstimateSendGating(versionId, { rereadRevision: true });
    const response = withPrivateNoStore(ok(data));
    response.headers.append("Vary", GATING_LINES_HEADER);
    return response;
  } catch (error) {
    return withPrivateNoStore(toErrorResponse(error));
  }
}
