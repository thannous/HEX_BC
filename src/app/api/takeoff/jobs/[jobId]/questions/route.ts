import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { answerReviewQuestion, readReviewQuestions } from "@/lib/takeoff/vectors/review-questions-server";

type Params = { params: Promise<{ jobId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    return ok(await readReviewQuestions((await params).jobId));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    return ok(await answerReviewQuestion((await params).jobId, await request.json().catch(() => null)));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
