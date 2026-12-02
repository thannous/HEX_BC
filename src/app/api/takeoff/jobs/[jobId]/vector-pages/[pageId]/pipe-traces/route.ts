import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { readPipeTraces, savePipeTrace } from "@/lib/takeoff/pipe-trace-server";

type Params = { params: Promise<{ jobId: string; pageId: string }> };
export async function GET(request: Request, { params }: Params) {
  try {
    const { jobId, pageId } = await params;
    return ok(await readPipeTraces(jobId, pageId, new URL(request.url).searchParams.get("after")));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
export async function POST(request: Request, { params }: Params) {
  try {
    const { jobId, pageId } = await params;
    return ok(await savePipeTrace(jobId, pageId, await request.json().catch(() => null)));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
