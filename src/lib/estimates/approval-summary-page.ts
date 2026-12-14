import { redirect } from "next/navigation";

import { getEstimateApprovalSummary } from "@/lib/estimates/approval-summary-server";
import { ApiError } from "@/lib/http/api-response";

// Pages only: next/navigation does not load in plain Node under the react-server
// condition, where commands load approval-summary-server.ts.

/**
 * The approval summary for a page: null when it cannot be read, as before, but a
 * redirect to the login page when Auth refused the session at the projection.
 */
export async function readApprovalSummaryForPage(versionId: string) {
  try {
    const summary = await getEstimateApprovalSummary(versionId);
    if (summary.permissions.canDecide) return summary;
    // Only the decision composer reads these options. Keep the full summary
    // intact for other readers, without sending a second copy of every line.
    return {
      ...summary,
      commentTargets: { ...summary.commentTargets, lots: [], lines: [] },
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect("/login");
    return null;
  }
}
