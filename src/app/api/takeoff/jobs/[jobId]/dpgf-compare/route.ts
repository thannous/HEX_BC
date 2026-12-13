import { ok } from "@/lib/http/api-response";
import { TakeoffError, TakeoffErrorCode, toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import {
  DPGF_QUANTITIES_MEDIA_TYPE, parseTakeoffDpgfQuantitiesResponse, projectDpgfQuantities,
  DPGF_REVIEW_MEDIA_TYPE, validateDpgfReview, type TakeoffDpgfComparisonResponse,
  DPGF_SUMMARY_MEDIA_TYPE, parseTakeoffDpgfComparisonResponse, projectDpgfSummary,
} from "@/lib/takeoff/dpgf-comparison-contracts";
import { buildTakeoffRowRiskMap } from "@/lib/takeoff/risk-radar";
import { fetchTakeoffActiveRiskAlerts } from "@/lib/takeoff/risk-radar-server";
import { fetchDpgfTakeoffComparison, fetchDpgfQuantityBatch, fetchDpgfReviewPages } from "@/lib/takeoff/dpgf-comparison-server";
import { TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE, TAKEOFF_DPGF_REVIEW_BYTES } from "@/lib/takeoff/limits";
import { parseTakeoffDpgfComparisonQuery } from "@/lib/takeoff/query-parsers";
import { searchParamsObject } from "@/lib/http/request";

// Cap the extra pages, preserving the existing single-page size and cursor.
function reviewResponse(pages: TakeoffDpgfComparisonResponse[], identity: Parameters<typeof validateDpgfReview>[1]) {
  const { job_id, version_id, view, threshold, manual_link_candidates, unused_takeoff_items } = pages[0];
  // The matcher prepares a single source snapshot for every page. Never drop
  // a different candidate set or mix identities when compacting that snapshot.
  if (pages.some(page => page.job_id !== job_id || page.version_id !== version_id || page.view !== view ||
    page.threshold !== threshold || page.manual_link_candidates !== manual_link_candidates ||
    page.unused_takeoff_items !== unused_takeoff_items)) {
    throw new Error("Sources DPGF incohérentes.");
  }
  const { pages: sections, ...shared } = validateDpgfReview({
    projection: "review", job_id, version_id, view, threshold, manual_link_candidates, unused_takeoff_items,
    pages: pages.map(({ rows, summary, pagination }) => ({ rows, summary, pagination })),
  }, identity);
  const data = { ...shared, pages: [] as typeof sections };
  let size = Buffer.byteLength(JSON.stringify({ ok: true, data }));
  for (const section of sections) {
    size += Buffer.byteLength(JSON.stringify(section)) + (data.pages.length ? 1 : 0);
    if (data.pages.length && size > TAKEOFF_DPGF_REVIEW_BYTES) break;
    data.pages.push(section);
  }
  return ok(data);
}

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
    const review = accept === DPGF_REVIEW_MEDIA_TYPE && query.mode === undefined &&
      query.page_size === TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE;
    const batch = accept === DPGF_QUANTITIES_MEDIA_TYPE && query.page_size === undefined;
    // Wait for the comparison's proof synchronization even on an alert error.
    const [comparison, risks] = await Promise.allSettled([
      review ? fetchDpgfReviewPages(jobId, query) :
        batch ? fetchDpgfQuantityBatch(jobId, query) : fetchDpgfTakeoffComparison(jobId, query),
      fetchTakeoffActiveRiskAlerts(jobId, {
        version_id: query.version_id,
      }),
    ]);
    if (comparison.status === "rejected") throw comparison.reason;
    if (risks.status === "rejected") throw risks.reason;
    const data = comparison.value;
    const alerts = risks.value;
    const lineRiskByLineId = buildTakeoffRowRiskMap(
      alerts.filter((item) => item.scope_type === "line")
    );

    const identity = { jobId, versionId: query.version_id, view: query.view, cursor: query.cursor };
    // Validate the full source including all proofs before projecting any rows.
    function withRisks(page: TakeoffDpgfComparisonResponse) {
      return {
        ...page,
        rows: page.rows.map(row => ({ ...row, risk: lineRiskByLineId.get(row.line_id) ?? row.risk })),
      };
    }
    function singlePage(source: TakeoffDpgfComparisonResponse) {
      const page = parseTakeoffDpgfComparisonResponse(withRisks(source), identity, batch ? "quantity_batch" : "page");
      if (accept === DPGF_QUANTITIES_MEDIA_TYPE) {
        return ok(parseTakeoffDpgfQuantitiesResponse(projectDpgfQuantities(page), identity));
      }
      return accept === DPGF_SUMMARY_MEDIA_TYPE ? ok(projectDpgfSummary(page)) : ok(page);
    }
    const result = Array.isArray(data) ? reviewResponse(data.map(withRisks), identity) : singlePage(data);
    if (accept && (review || accept === DPGF_QUANTITIES_MEDIA_TYPE || accept === DPGF_SUMMARY_MEDIA_TYPE)) {
      result.headers.set("Content-Type", accept);
    }
    result.headers.set("Vary", "Accept");
    result.headers.set("Cache-Control", "private, no-store");
    return result;
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
