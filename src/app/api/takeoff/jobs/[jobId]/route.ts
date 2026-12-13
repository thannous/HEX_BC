import { JOB_REVIEW_MEDIA_TYPE, parseTakeoffJobDetailResponse, parseTakeoffJobReviewPage } from "@/lib/takeoff/job-response-contracts";

import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { getTakeoffJobDetails, getTakeoffJobReviewPage } from "@/lib/takeoff/job-read-server";
import { parseGetTakeoffJobDetailsQuery } from "@/lib/takeoff/query-parsers";
import { searchParamsObject } from "@/lib/http/request";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  try {
    const jobId = (await params).jobId;
    const query = parseGetTakeoffJobDetailsQuery(searchParamsObject(request));
    const review = request.headers.get("Accept")?.toLowerCase() === JOB_REVIEW_MEDIA_TYPE;
    const identity = { jobId, itemsLimit: query.items_limit ?? 50, itemsOffset: query.items_offset ?? 0 };
    const response = review
      ? ok(parseTakeoffJobReviewPage(await getTakeoffJobReviewPage(jobId, query), identity))
      : ok(parseTakeoffJobDetailResponse(await getTakeoffJobDetails(jobId, query), identity));
    if (review) response.headers.set("Content-Type", JOB_REVIEW_MEDIA_TYPE);
    response.headers.set("Vary", "Accept");
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
