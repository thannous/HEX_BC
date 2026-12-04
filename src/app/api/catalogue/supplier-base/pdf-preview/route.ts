import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { SUPPLIER_BASE_MAX_PREVIEW_BYTES } from "@/lib/catalogue/supplier-base-limits";
import { supplierPdfPreviewRequestSchema } from "@/lib/catalogue/supplier-pdf-contract";
import { buildSupplierPdfPreview } from "@/lib/catalogue/supplier-pdf-preview";
import { forbidden, payloadTooLarge, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";
import { MAX_PDF_ZONE_REVIEW_BYTES } from "@/lib/imports/pdf-zone-contract";

export async function POST(request: Request) {
  try {
    const context = await getAuthenticatedTenantContext();
    if (!canAddToCatalogue(context.tenantRole)) throw forbidden("Seuls les administrateurs et les ingénieurs peuvent préparer cet import.");
    const input = supplierPdfPreviewRequestSchema.parse(await readJsonBody(request, { maxBytes: MAX_PDF_ZONE_REVIEW_BYTES }));
    const data = await buildSupplierPdfPreview(context, input);
    const json = JSON.stringify({ ok: true, data });
    if (Buffer.byteLength(json) > SUPPLIER_BASE_MAX_PREVIEW_BYTES) {
      throw payloadTooLarge("Répartissez les zones du PDF entre plusieurs aperçus.", undefined, "SUPPLIER_BASE_PREVIEW_SIZE_LIMIT");
    }
    return new Response(json, {
      headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
