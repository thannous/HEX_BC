import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { DPGF_SUMMARY_MEDIA_TYPE, parseTakeoffDpgfComparisonResponse, projectDpgfSummary } from "@/lib/takeoff/dpgf-comparison-contracts";
import { buildTakeoffRowRiskMap } from "@/lib/takeoff/risk-radar";
import {
  fetchTakeoffActiveRiskAlerts,
  fetchDpgfTakeoffComparison,
  parseTakeoffDpgfComparisonQuery,
} from "@/lib/takeoff/server";
import { searchParamsObject } from "@/lib/http/request";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  try {
    const jobId = (await params).jobId;
    const query = parseTakeoffDpgfComparisonQuery(searchParamsObject(request));
    const [data, alerts] = await Promise.all([
      fetchDpgfTakeoffComparison(jobId, query),
      fetchTakeoffActiveRiskAlerts(jobId, {
        version_id: query.version_id,
      }),
    ]);
    const lineRiskByLineId = buildTakeoffRowRiskMap(
      alerts.filter((item) => item.scope_type === "line")
    );

    const response = {
      ...data,
      rows: data.rows.map((row) => ({
        ...row,
        risk: lineRiskByLineId.get(row.line_id) ?? row.risk,
      })),
    };
    // Validate the same page, including its proofs, for both representations.
    const page = parseTakeoffDpgfComparisonResponse(response, {
      jobId, versionId: query.version_id, view: query.view, cursor: query.cursor,
    });
    const compact = request.headers.get("Accept")?.toLowerCase() === DPGF_SUMMARY_MEDIA_TYPE;
    const result = compact ? ok(projectDpgfSummary(page)) : ok(page);
    if (compact) result.headers.set("Content-Type", DPGF_SUMMARY_MEDIA_TYPE);
    result.headers.set("Vary", "Accept");
    result.headers.set("Cache-Control", "private, no-store");
    return result;
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
