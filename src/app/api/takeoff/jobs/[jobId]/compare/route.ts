import { parseTakeoffJobCompareResponse } from "@/lib/takeoff/compare-response-contracts";

import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { compareTakeoffJobs } from "@/lib/takeoff/job-compare-server";
import { parseCompareTakeoffJobsQuery } from "@/lib/takeoff/query-parsers";
import { searchParamsObject } from "@/lib/http/request";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  try {
    const jobId = (await params).jobId;
    const query = parseCompareTakeoffJobsQuery(searchParamsObject(request));
    const data = await compareTakeoffJobs(jobId, query);

    return ok(parseTakeoffJobCompareResponse(data, { jobId, withJobId: query.with, threshold: query.threshold }));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
