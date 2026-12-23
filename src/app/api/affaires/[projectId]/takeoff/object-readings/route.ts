import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { parseJsonBody, searchParamsObject, uuidRouteParamsOr404 } from "@/lib/http/request";
import { openObjectReading } from "@/lib/takeoff/object-reading/access-server";
import { objectReadingRequestSchema, objectReadingSheetSchema } from "@/lib/takeoff/object-reading/contracts";
import { launchObjectReading, previewObjectReading, readLatestObjectReading } from "@/lib/takeoff/object-reading/reading-server";

type Params = { params: Promise<{ projectId: string }> };

/** The reading of a sheet, or null when it was never read. */
export async function GET(request: Request, { params }: Params) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const access = await openObjectReading(projectId, "read");
    return ok(await readLatestObjectReading(access, objectReadingSheetSchema.parse(searchParamsObject(request))));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** What reading a sheet would send and cost (`preview`), or its launch, answered as soon as the reading has started. */
export async function POST(request: Request, { params }: Params) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const access = await openObjectReading(projectId, "write");
    const asked = objectReadingRequestSchema.parse(await parseJsonBody(request, badRequest));
    return asked.action === "launch" ? ok(await launchObjectReading(access, asked), 202) : ok(await previewObjectReading(access, asked));
  } catch (error) {
    return toErrorResponse(error);
  }
}
