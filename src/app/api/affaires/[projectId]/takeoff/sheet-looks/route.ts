import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { openSheetLooks } from "@/lib/takeoff/sheet-look/access-server";
import { sheetLookRequestSchema } from "@/lib/takeoff/sheet-look/contracts";
import { launchSheetCard, previewSheetCards, readSheetLooks } from "@/lib/takeoff/sheet-look/look-server";

type Params = { params: Promise<{ projectId: string }> };

/** The last card asked of each sheet of the affaire. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    return ok(await readSheetLooks(await openSheetLooks(projectId, "read")));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** What the cards of some sheets would ask and cost (`preview`), or the request of one (`launch`), answered as soon as it is recorded. */
export async function POST(request: Request, { params }: Params) {
  try {
    const { projectId } = await uuidRouteParamsOr404(params, "Affaire introuvable.", "projectId");
    const access = await openSheetLooks(projectId, "write");
    const asked = sheetLookRequestSchema.parse(await parseJsonBody(request, badRequest));
    return asked.action === "launch" ? ok(await launchSheetCard(access, asked), 202) : ok(await previewSheetCards(access, asked.sheets));
  } catch (error) {
    return toErrorResponse(error);
  }
}
