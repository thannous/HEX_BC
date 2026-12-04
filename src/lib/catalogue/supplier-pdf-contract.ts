import { z } from "zod";

import { reviewedDpgfZoneSchema } from "@/lib/imports/pdf-zone-contract";

export const supplierPdfPreviewRequestSchema = z.strictObject({
  file_name: z.string().trim().min(5).max(255).regex(/\.pdf$/iu),
  supplier_name: z.string().trim().min(1).max(200),
  effective_date: z.iso.date().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/u).optional(),
  zones: z.array(reviewedDpgfZoneSchema).min(1).max(12),
});

export type SupplierPdfPreviewRequest = z.infer<typeof supplierPdfPreviewRequestSchema>;
