import { ok } from "@/lib/http/api-response";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { saveTakeoffCalibrationCheck } from "@/lib/takeoff/vectors/calibration-check-server";

export async function POST(request: Request, { params }: { params: Promise<{ jobId: string; pageId: string }> }) {
  try {
    const { jobId, pageId } = await params;
    return ok(await saveTakeoffCalibrationCheck(jobId, pageId, await request.json()));
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
