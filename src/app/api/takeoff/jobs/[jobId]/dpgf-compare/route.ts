import { ok } from "@/lib/http/api-response";
import { TakeoffError, TakeoffErrorCode, toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import {
  DPGF_QUANTITIES_MEDIA_TYPE, parseTakeoffDpgfQuantitiesResponse, projectDpgfQuantities,
  DPGF_SUMMARY_MEDIA_TYPE, parseTakeoffDpgfComparisonResponse, projectDpgfSummary,
} from "@/lib/takeoff/dpgf-comparison-contracts";
import { buildTakeoffRowRiskMap } from "@/lib/takeoff/risk-radar";
import {
  fetchTakeoffActiveRiskAlerts,
  fetchDpgfTakeoffComparison,
  parseTakeoffDpgfComparisonQuery,
  prepareDpgfQuantityPages,
} from "@/lib/takeoff/server";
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
    const [source, alerts] = await Promise.all([
      accept === DPGF_QUANTITIES_MEDIA_TYPE && query.page_size === undefined
        ? prepareDpgfQuantityPages(jobId, query)
        : fetchDpgfTakeoffComparison(jobId, query),
      fetchTakeoffActiveRiskAlerts(jobId, {
        version_id: query.version_id,
      }),
    ]);
    const lineRiskByLineId = buildTakeoffRowRiskMap(
      alerts.filter((item) => item.scope_type === "line")
    );

    const identity = { jobId, versionId: query.version_id, view: query.view };
    // Validate every ordinary page and its proofs, including data omitted by the projection.
    const readPage = (cursor?: string) => {
      const data = typeof source === "function" ? source(cursor) : source;
      return parseTakeoffDpgfComparisonResponse({
        ...data,
        rows: data.rows.map(row => ({ ...row, risk: lineRiskByLineId.get(row.line_id) ?? row.risk })),
      }, { ...identity, cursor });
    };
    const page = readPage(query.cursor);
    const result = accept === DPGF_QUANTITIES_MEDIA_TYPE
      ? ok(parseTakeoffDpgfQuantitiesResponse(
        projectDpgfQuantities(page, typeof source === "function" ? readPage : undefined),
        { ...identity, cursor: query.cursor }
      ))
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
