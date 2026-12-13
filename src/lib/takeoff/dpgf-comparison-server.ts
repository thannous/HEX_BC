import "server-only";

import { TAKEOFF_DPGF_REVIEW_BYTES, TAKEOFF_DPGF_REVIEW_PAGES } from "@/lib/takeoff/limits";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { TakeoffDpgfComparisonQuery } from "@/lib/takeoff/schemas";
import type { TakeoffDpgfComparisonResponse, TakeoffDpgfComparisonSummary } from "@/lib/takeoff/types";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import {
  loadTakeoffDpgfComparisonContext,
  type TakeoffDpgfComparisonContext,
} from "@/lib/takeoff/dpgf-comparison-context-server";
import {
  buildDpgfQuantityBatch,
  buildTakeoffDpgfComparison,
  prepareTakeoffDpgfComparison,
  TAKEOFF_DPGF_COMPARE_DEFAULT_PAGE_SIZE,
  TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE,
} from "@/lib/takeoff/dpgf-compare";
import { hydrateTakeoffDpgfComparisonSummary } from "@/lib/takeoff/dpgf-comparison-preparation";
import { buildSupplierPriceEvidenceByEstimateItemId, hydrateLineProofPage, rowsWithDecisionNotes, syncAndHydrateTakeoffLineProofs } from "@/lib/takeoff/line-evidence-server";

type HydrationContext = TakeoffDpgfComparisonContext & {
  supplierPriceByEstimateItemId: Awaited<ReturnType<typeof buildSupplierPriceEvidenceByEstimateItemId>>;
};

async function addSupplierPriceEvidence(context: TakeoffDpgfComparisonContext): Promise<HydrationContext> {
  return {
    ...context,
    supplierPriceByEstimateItemId: await buildSupplierPriceEvidenceByEstimateItemId({
      supabase: context.supabase,
      tenantId: context.tenantId,
      estimateItems: context.estimateItems,
    }),
  };
}

function proofInput(context: HydrationContext, comparison: TakeoffDpgfComparisonResponse) {
  return {
    supabase: context.supabase,
    tenantId: context.tenantId,
    userId: context.userId,
    projectId: context.projectId,
    versionId: context.comparisonInput.versionId,
    jobId: context.comparisonInput.jobId,
    rows: comparison.rows,
    evidenceRows: rowsWithDecisionNotes(context, comparison.rows),
    supplierPriceByEstimateItemId: context.supplierPriceByEstimateItemId,
  };
}

async function hydrateComparisonPage(context: HydrationContext, comparison: TakeoffDpgfComparisonResponse) {
  const rows = await syncAndHydrateTakeoffLineProofs(proofInput(context, comparison));
  return hydrateTakeoffDpgfComparisonSummary(comparison, rows);
}

/** Only the first page was explicitly requested. Never write another page's
 * proofs from a potentially outdated decision, even if its data fits. */
async function hydrateReview(context: HydrationContext, pages: TakeoffDpgfComparisonResponse[]) {
  const first = await hydrateLineProofPage(proofInput(context, pages[0]), "synchronize");
  const ready = [hydrateTakeoffDpgfComparisonSummary(pages[0], first.rows)];
  // A first visit usually needs new proofs on every page. Do not speculatively
  // reread those pages when the next request must synchronize them anyway.
  if (first.synchronized || pages.length === 1) return ready;
  const rest = await Promise.allSettled(pages.slice(1).map(page => hydrateLineProofPage(proofInput(context, page), "existing")));
  for (const [index, result] of rest.entries()) {
    if (result.status === "rejected") throw result.reason;
    if (!result.value) break;
    ready.push(hydrateTakeoffDpgfComparisonSummary(pages[index + 1], result.value.rows));
  }
  return ready;
}

export async function fetchDpgfTakeoffComparisonForContext(
  context: TakeoffDpgfComparisonContext,
  input: TakeoffDpgfComparisonQuery
): Promise<TakeoffDpgfComparisonResponse> {
  const comparison = buildTakeoffDpgfComparison({
    ...context.comparisonInput,
    threshold: input.threshold,
    cursor: input.cursor ?? null,
    pageSize: input.page_size ?? TAKEOFF_DPGF_COMPARE_DEFAULT_PAGE_SIZE,
    view: input.view,
  });
  if (input.mode === "lecture") return comparison;
  return hydrateComparisonPage(await addSupplierPriceEvidence(context), comparison);
}

export async function fetchDpgfTakeoffComparison(
  jobId: string,
  input: TakeoffDpgfComparisonQuery
): Promise<TakeoffDpgfComparisonResponse> {
  const context = await loadTakeoffDpgfComparisonContext({ jobId, versionId: input.version_id });
  return fetchDpgfTakeoffComparisonForContext(context, input);
}

export async function fetchDpgfQuantityBatch(jobId: string, input: TakeoffDpgfComparisonQuery) {
  const context = await loadTakeoffDpgfComparisonContext({ jobId, versionId: input.version_id });
  return buildDpgfQuantityBatch({
    ...context.comparisonInput,
    threshold: input.threshold,
    cursor: input.cursor,
  });
}

async function hydratePages(input: {
  context: TakeoffDpgfComparisonContext;
  threshold?: number;
  review?: TakeoffDpgfComparisonQuery;
}) {
  // Keep the authorized source snapshot within this request. Reloading all sources
  // for every 200-line page makes the radar quadratic in database reads.
  const context = await addSupplierPriceEvidence(input.context);
  const { jobId, versionId } = context.comparisonInput;
  const pages: TakeoffDpgfComparisonResponse[] = [];
  let cursor = input.review?.cursor ?? undefined;
  let sourceBytes = 0;
  let response: TakeoffDpgfComparisonResponse | null = null;
  const seenCursors = new Set<string>(cursor ? [cursor] : []);

  const page = prepareTakeoffDpgfComparison({
    ...context.comparisonInput,
    pageSize: TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE,
    view: input.review?.view ?? "all",
    threshold: input.threshold,
  });
  while (true) {
    response = page(cursor);
    if (input.review) {
      // Stop before syncing any page already too large for this response.
      // The route checks again once persisted proofs and alerts are present.
      const { rows, summary, pagination, ...shared } = response;
      if (!pages.length) sourceBytes = Buffer.byteLength(JSON.stringify(shared));
      sourceBytes += Buffer.byteLength(JSON.stringify({ rows, summary, pagination }));
      if (pages.length && sourceBytes > TAKEOFF_DPGF_REVIEW_BYTES) break;
    }
    pages.push(response);

    const nextCursor = response.pagination.next_cursor;
    if (!nextCursor) {
      break;
    }

    if (seenCursors.has(nextCursor)) {
      throw new TakeoffError({
        status: 500,
        code: TakeoffErrorCode.INTERNAL_ERROR,
        message: "Pagination incoherente pendant le recalcul du radar de risque.",
        details: {
          job_id: jobId,
          version_id: versionId,
          cursor: nextCursor,
        },
        retryable: false,
        jobId: jobId,
      });
    }

    if (input.review && pages.length >= TAKEOFF_DPGF_REVIEW_PAGES) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  if (!response) {
    throw new TakeoffError({
      status: 500,
      code: TakeoffErrorCode.INTERNAL_ERROR,
      message: "Impossible de recalculer la comparaison DPGF complète.",
      details: {
        job_id: jobId,
        version_id: versionId,
      },
      retryable: false,
      jobId: jobId,
    });
  }

  if (input.review) return hydrateReview(context, pages);

  // Hydrate disjoint pages with a request-wide bound, keeping each page's SQL
  // batches unchanged. The chunked reader can split one page across queries.
  // Validate every cursor before starting effects, and drain a failed batch
  // before throwing so it cannot leave detached proof writes behind.
  const hydratedPages: TakeoffDpgfComparisonResponse[] = [];
  for (let start = 0; start < pages.length; start += 4) {
    const results = await Promise.allSettled(pages.slice(start, start + 4)
      .map(page => hydrateComparisonPage(context, page)));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      hydratedPages.push(result.value);
    }
  }
  return hydratedPages;
}

export async function fetchDpgfReviewPages(jobId: string, query: TakeoffDpgfComparisonQuery) {
  const context = await loadTakeoffDpgfComparisonContext({ jobId, versionId: query.version_id });
  return hydratePages({ context, threshold: query.threshold, review: query });
}

export async function fetchAllTakeoffDpgfComparisonRows(input: {
  context: TakeoffDpgfComparisonContext;
  threshold?: number;
}) {
  const hydratedPages = await hydratePages(input);
  const lastPage = hydratedPages[hydratedPages.length - 1];
  const rows = hydratedPages.flatMap(page => page.rows);

  return {
    ...lastPage,
    rows,
    pagination: {
      ...lastPage.pagination,
      next_cursor: null,
      total: rows.length,
    },
  };
}

export async function fetchTakeoffDpgfSummaryForHub(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
  versionId: string;
  projectId: string;
}): Promise<TakeoffDpgfComparisonSummary> {
  const context = await loadTakeoffDpgfComparisonContext({
    auth: input,
    jobId: input.jobId,
    versionId: input.versionId,
    projectId: input.projectId,
  });
  return buildTakeoffDpgfComparison({
    ...context.comparisonInput,
    pageSize: 1,
  }).summary;
}
