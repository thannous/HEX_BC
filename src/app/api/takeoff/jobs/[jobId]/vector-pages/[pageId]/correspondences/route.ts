import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { readUserCorrespondences, runUserCorrespondenceCommand } from "@/lib/takeoff/vectors/user-correspondence-server";

type Params = { params: Promise<{ jobId: string; pageId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { jobId, pageId } = await params;
    return ok(await readUserCorrespondences(jobId, pageId));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { jobId, pageId } = await params;
    return ok(await runUserCorrespondenceCommand(jobId, pageId, await request.json().catch(() => null)));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
