import { ok } from "@/lib/http/api-response";
import { TakeoffError, TakeoffErrorCode, toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import {
  DPGF_QUANTITIES_MEDIA_TYPE, parseTakeoffDpgfQuantitiesResponse, projectDpgfQuantities,
  DPGF_SUMMARY_MEDIA_TYPE, parseTakeoffDpgfComparisonResponse, projectDpgfSummary,
} from "@/lib/takeoff/dpgf-comparison-contracts";
import { buildTakeoffRowRiskMap } from "@/lib/takeoff/risk-radar";
import { fetchTakeoffActiveRiskAlerts } from "@/lib/takeoff/risk-radar-server";
import { fetchDpgfTakeoffComparison, fetchDpgfQuantityBatch } from "@/lib/takeoff/dpgf-comparison-server";
import { parseTakeoffDpgfComparisonQuery } from "@/lib/takeoff/query-parsers";
import { searchParamsObject } from "@/lib/http/request";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  try {
    const jobId = (await params).jobId;
    const query = parseTakeoffDpgfComparisonQuery(searchParamsObject(request));
    const accept = request.headers.get("Accept")?.toLowerCase();
    if (accept === DPGF_QUANTITIES_MEDIA_TYPE && (query.mode !== "lecture" || query.view !== "all")) {
      throw new TakeoffError({
        status: 400, code: TakeoffErrorCode.BAD_REQUEST,
        message: "Les quantités nécessitent le mode lecture et la vue complète.",
      });
    }
    const batch = accept === DPGF_QUANTITIES_MEDIA_TYPE && query.page_size === undefined;
    const [data, alerts] = await Promise.all([
      batch ? fetchDpgfQuantityBatch(jobId, query) : fetchDpgfTakeoffComparison(jobId, query),
      fetchTakeoffActiveRiskAlerts(jobId, {
        version_id: query.version_id,
      }),
    ]);
    const lineRiskByLineId = buildTakeoffRowRiskMap(
      alerts.filter((item) => item.scope_type === "line")
    );

    const identity = { jobId, versionId: query.version_id, view: query.view, cursor: query.cursor };
    // Validate the full source including all proofs before projecting any rows.
    const page = parseTakeoffDpgfComparisonResponse({
      ...data,
      rows: data.rows.map(row => ({ ...row, risk: lineRiskByLineId.get(row.line_id) ?? row.risk })),
    }, identity, batch ? "quantity_batch" : "page");
    const result = accept === DPGF_QUANTITIES_MEDIA_TYPE
      ? ok(parseTakeoffDpgfQuantitiesResponse(projectDpgfQuantities(page), identity))
      : accept === DPGF_SUMMARY_MEDIA_TYPE ? ok(projectDpgfSummary(page)) : ok(page);
    if (accept === DPGF_QUANTITIES_MEDIA_TYPE || accept === DPGF_SUMMARY_MEDIA_TYPE) {
      result.headers.set("Content-Type", accept);
    }
    result.headers.set("Vary", "Accept");
    result.headers.set("Cache-Control", "private, no-store");
    return result;
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
