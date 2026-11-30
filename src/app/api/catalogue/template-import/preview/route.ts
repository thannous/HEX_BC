import {
  previewProductPriceTemplate,
  productPriceTemplateImportSchema,
} from "@/lib/catalogue/product-price-template-server";
import { ok, toErrorResponse } from "@/lib/catalogue/server";

export async function POST(request: Request) {
  try {
    const input = productPriceTemplateImportSchema.parse(await request.json());
    return ok(await previewProductPriceTemplate(input));
  } catch (error) {
    return toErrorResponse(error);
  }
}
