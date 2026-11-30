import { confirmSessionWithAuth } from "@/lib/auth/tenant-context";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { getEstimateApprovalSummary } from "@/lib/estimates/approval-summary-server";
import { uuidRouteParam } from "@/lib/http/request";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    // This read stores the evaluated approval summary: ask Auth, even for a GET.
    await confirmSessionWithAuth();
    const versionId = await uuidRouteParam(params, "versionId");
    const summary = await getEstimateApprovalSummary(versionId);
    return ok(summary);
  } catch (error) {
    return toErrorResponse(error);
  }
}
