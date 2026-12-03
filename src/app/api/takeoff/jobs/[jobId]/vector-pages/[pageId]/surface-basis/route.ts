import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { saveTakeoffPageSurfaceBasis } from "@/lib/takeoff/page-surface-basis-server";

export async function POST(request: Request, { params }: { params: Promise<{ jobId: string; pageId: string }> }) {
  try {
    const { jobId, pageId } = await params;
    return ok(await saveTakeoffPageSurfaceBasis(jobId, pageId, await request.json()));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
