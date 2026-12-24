import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { readQuestionStrokes } from "@/lib/takeoff/vectors/review-questions-server";

type Params = { params: Promise<{ jobId: string; pageId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { jobId, pageId } = await params;
    return ok(await readQuestionStrokes(jobId, pageId));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
