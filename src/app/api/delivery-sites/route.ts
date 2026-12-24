import { archiveDeliverySite, deleteDeliverySite, restoreDeliverySite } from "@/lib/catalogue/delivery-sites";
import { deliverySiteActionSchema } from "@/lib/catalogue/directory-schemas";
import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { parseJsonBody } from "@/lib/http/request";

const ACTIONS = { delete: deleteDeliverySite, archive: archiveDeliverySite, restore: restoreDeliverySite };

export async function POST(request: Request) {
  try {
    const { action, id } = deliverySiteActionSchema.parse(await parseJsonBody(request, badRequest));
    return ok(await ACTIONS[action](id));
  } catch (error) {
    return toErrorResponse(error);
  }
}
