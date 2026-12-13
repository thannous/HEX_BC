import { parseUpdateTakeoffRiskAlertStatusResponse } from "@/lib/takeoff/risk-response-contracts";

import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { updateTakeoffRiskAlertStatus } from "@/lib/takeoff/risk-radar-server";

async function getParams(
  paramsPromise: Promise<{ jobId: string; alertId: string }>
) {
  return await paramsPromise;
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ jobId: string; alertId: string }> }
) {
  try {
    const { jobId, alertId } = await getParams(params);
    const body = await request.json();
    const data = await updateTakeoffRiskAlertStatus(jobId, alertId, body);

    return ok(parseUpdateTakeoffRiskAlertStatusResponse(data, { jobId, alertId, status: body.status, reviewNote: body.review_note }));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
