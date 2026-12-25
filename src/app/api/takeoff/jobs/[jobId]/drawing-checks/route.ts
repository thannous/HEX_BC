import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { openDrawingChecks } from "@/lib/takeoff/sheet-look/access-server";
import { drawingCheckRequestSchema } from "@/lib/takeoff/sheet-look/check-contracts";
import { launchDrawingCheck, previewDrawingCheck, readDrawingChecks } from "@/lib/takeoff/sheet-look/check-server";

type Params = { params: Promise<{ jobId: string }> };

/** The last check asked of each sheet of a reading, and what still holds of it. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { jobId } = await uuidRouteParamsOr404(params, "Métré introuvable.", "jobId");
    return ok(await readDrawingChecks(await openDrawingChecks(jobId, "read")));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** What the check of a sheet would cost (`preview`), or its request (`launch`), answered as soon as it is recorded. */
export async function POST(request: Request, { params }: Params) {
  try {
    const { jobId } = await uuidRouteParamsOr404(params, "Métré introuvable.", "jobId");
    const access = await openDrawingChecks(jobId, "write");
    const asked = drawingCheckRequestSchema.parse(await parseJsonBody(request, badRequest));
    return asked.action === "launch" ? ok(await launchDrawingCheck(access, asked), 202) : ok(await previewDrawingCheck(access, asked.vectorPageId));
  } catch (error) {
    return toErrorResponse(error);
  }
}
