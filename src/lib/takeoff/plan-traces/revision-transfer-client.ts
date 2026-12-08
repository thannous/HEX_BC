import {
  callTakeoffApi,
  TAKEOFF_READ_REQUEST_TIMEOUT_MS,
  TAKEOFF_WRITE_REQUEST_TIMEOUT_MS,
} from "@/lib/takeoff/client-http";
import {
  planTraceRevisionTransferApplyResultSchema,
  planTraceRevisionTransferPreviewSchema,
  type PlanTraceRevisionTransferApplyInput,
  type PlanTraceRevisionTransferQuery,
} from "@/lib/takeoff/plan-traces/revision-transfer-contracts";

const READ_FAILURE = "Impossible de lire les tracés à la main à reporter.";
const WRITE_FAILURE = "Impossible de reporter les tracés à la main sur le nouvel indice.";

export function createPlanTracesRevisionTransferClient(projectId: string) {
  const base = `/api/affaires/${encodeURIComponent(projectId)}/takeoff/plan-traces/revision-transfer`;
  return {
    preview(query: PlanTraceRevisionTransferQuery, signal?: AbortSignal) {
      const search = new URLSearchParams({
        sourceSha256: query.sourceSha256,
        sourcePage: String(query.sourcePage),
        targetSha256: query.targetSha256,
        targetPage: String(query.targetPage),
      });
      if (query.sourceDocumentId) {
        search.set("sourceDocumentId", query.sourceDocumentId);
      }
      if (query.targetDocumentId) {
        search.set("targetDocumentId", query.targetDocumentId);
      }
      return callTakeoffApi(
        `${base}?${search}`,
        { method: "GET", cache: "no-store", signal },
        planTraceRevisionTransferPreviewSchema,
        READ_FAILURE,
        TAKEOFF_READ_REQUEST_TIMEOUT_MS,
      );
    },
    apply(payload: PlanTraceRevisionTransferApplyInput) {
      return callTakeoffApi(
        base,
        { method: "POST", cache: "no-store", body: JSON.stringify(payload) },
        planTraceRevisionTransferApplyResultSchema,
        WRITE_FAILURE,
        TAKEOFF_WRITE_REQUEST_TIMEOUT_MS,
      );
    },
  };
}
