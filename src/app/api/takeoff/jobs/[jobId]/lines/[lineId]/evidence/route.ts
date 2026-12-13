import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { parseTakeoffLineEvidencePanelResponse } from "@/lib/takeoff/line-evidence-contracts";
import { fetchTakeoffLineEvidencePanel } from "@/lib/takeoff/line-evidence-server";
import { parseTakeoffLineEvidencePanelQuery } from "@/lib/takeoff/query-parsers";
import { searchParamsObject } from "@/lib/http/request";

async function getParams(
  paramsPromise: Promise<{ jobId: string; lineId: string }>
) {
  return await paramsPromise;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ jobId: string; lineId: string }> }
) {
  try {
    const { jobId, lineId } = await getParams(params);
    const query = parseTakeoffLineEvidencePanelQuery(searchParamsObject(request));
    const data = await fetchTakeoffLineEvidencePanel(jobId, {
      ...query,
      line_id: lineId,
    });

    return ok(parseTakeoffLineEvidencePanelResponse(data, {
      jobId, versionId: query.version_id, lineId,
    }));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
