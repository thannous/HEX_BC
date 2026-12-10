import { latestTemplateImport } from "@/lib/catalogue/import-review-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";

/** The member's latest products and prices template import still in place: the banner of the products page. */
export async function GET() {
  try {
    return ok(await latestTemplateImport());
  } catch (error) {
    return toErrorResponse(error);
  }
}
