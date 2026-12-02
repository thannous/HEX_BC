import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { changeSurfaceDeductions } from "@/lib/takeoff/surface-deduction-server";

export async function POST(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const { jobId } = await params;
    const body = await request.json().catch(() => null);
    return ok(await changeSurfaceDeductions(jobId, body));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
