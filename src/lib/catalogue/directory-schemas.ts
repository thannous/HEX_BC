import { z } from "zod";

import { PRODUCT_CATALOGUE_STATUSES } from "./product-validation";
import { rejectEmptyUpdatePayload } from "@/lib/http/request";

export const UUID_ERROR_MESSAGE = "Identifiant invalide.";

export const requiredTextSchema = z
  .string()
  .trim()
  .min(1, "Ce champ est requis.");

export const optionalTextSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((value) => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  });

export const optionalTextUpdateSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => {
    if (value === undefined) return undefined;
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  });

export const nonNegativeIntegerSchema = z
  .number()
  .int()
  .min(0, "Valeur numerique invalide.");

const supplyTypeIdSchema = z.union([z.string().uuid(UUID_ERROR_MESSAGE), z.null()]).optional();

/**
 * The article's laying values (kits, lot 0): null clears one (« not filled in »), absent leaves it. Bounded by the
 * columns' precision (products: numeric(12,4), (15,6), (12,3)); the database keeps their decimals.
 */
const layingNumberSchema = (below: number) =>
  z.union([z.number().min(0, "Valeur numerique invalide.").lt(below, "Valeur numerique invalide."), z.null()]).optional();
const productLayingFieldsSchema = {
  labor_hours_per_unit: layingNumberSchema(1e8),
  labor_role_id: z.union([z.string().uuid(UUID_ERROR_MESSAGE), z.null()]).optional(),
  default_k_fo: layingNumberSchema(1e9),
  default_k_mo: layingNumberSchema(1e9),
};
const catalogueStatusSchema = z.enum(PRODUCT_CATALOGUE_STATUSES).optional();

const productWriteFieldsSchema = z.object({
  reference: optionalTextSchema,
  designation: requiredTextSchema.max(500),
  product_type: optionalTextSchema,
  material: optionalTextSchema,
  grade: optionalTextSchema,
  dimensions: optionalTextSchema,
  standard: optionalTextSchema,
  unit: z.string().trim().min(1).max(50).optional().default("u"),
  unit_price_cents: nonNegativeIntegerSchema.optional().default(0),
  is_active: z.boolean().optional().default(true),
  supply_type_id: supplyTypeIdSchema,
  ...productLayingFieldsSchema,
  // Omitted: the database default applies (validated), as for every writer that predates the status.
  catalogue_status: catalogueStatusSchema,
});

const productUpdateFieldsSchema = z
  .object({
    reference: optionalTextUpdateSchema,
    designation: requiredTextSchema.max(500).optional(),
    product_type: optionalTextUpdateSchema,
    material: optionalTextUpdateSchema,
    grade: optionalTextUpdateSchema,
    dimensions: optionalTextUpdateSchema,
    standard: optionalTextUpdateSchema,
    unit: z.string().trim().min(1).max(50).optional(),
    unit_price_cents: nonNegativeIntegerSchema.optional(),
    is_active: z.boolean().optional(),
    supply_type_id: supplyTypeIdSchema,
    ...productLayingFieldsSchema,
    catalogue_status: catalogueStatusSchema,
    // Only cleared, by an administrator (updateProduct): the next import of that workbook code proposes a new article.
    workbook_source_reference: z.null().optional(),
  })
  .partial()
  .superRefine(rejectEmptyUpdatePayload);

export const createProductSchema = z.object({
  action: z.literal("create"),
  item: productWriteFieldsSchema,
});

export const updateProductSchema = z.object({
  action: z.literal("update"),
  id: z.string().uuid(UUID_ERROR_MESSAGE),
  item: productUpdateFieldsSchema,
});

export const productActionSchema = z.discriminatedUnion("action", [
  createProductSchema,
  updateProductSchema,
]);

const supplierWriteFieldsSchema = z.object({
  name: requiredTextSchema.max(255),
  address: optionalTextSchema,
  city: optionalTextSchema,
  postal_code: optionalTextSchema,
  country: optionalTextSchema,
  email: optionalTextSchema,
  phone: optionalTextSchema,
  contact_name: optionalTextSchema,
  siret: optionalTextSchema,
  vat_number: optionalTextSchema,
  payment_terms: optionalTextSchema,
  is_active: z.boolean().optional().default(true),
});

const supplierUpdateFieldsSchema = z
  .object({
    name: requiredTextSchema.max(255).optional(),
    address: optionalTextUpdateSchema,
    city: optionalTextUpdateSchema,
    postal_code: optionalTextUpdateSchema,
    country: optionalTextUpdateSchema,
    email: optionalTextUpdateSchema,
    phone: optionalTextUpdateSchema,
    contact_name: optionalTextUpdateSchema,
    siret: optionalTextUpdateSchema,
    vat_number: optionalTextUpdateSchema,
    payment_terms: optionalTextUpdateSchema,
    is_active: z.boolean().optional(),
  })
  .partial()
  .superRefine(rejectEmptyUpdatePayload);

export const createSupplierSchema = z.object({
  action: z.literal("create"),
  item: supplierWriteFieldsSchema,
});

export const updateSupplierSchema = z.object({
  action: z.literal("update"),
  id: z.string().uuid(UUID_ERROR_MESSAGE),
  item: supplierUpdateFieldsSchema,
});

export const deleteSupplierSchema = z.object({
  action: z.literal("delete"),
  id: z.string().uuid(UUID_ERROR_MESSAGE),
});

export const supplierActionSchema = z.discriminatedUnion("action", [
  createSupplierSchema,
  updateSupplierSchema,
  deleteSupplierSchema,
]);

export const deliverySiteActionSchema = z.object({
  action: z.enum(["delete", "archive", "restore"]),
  id: z.string().uuid(UUID_ERROR_MESSAGE),
});

export const supplierListQuerySchema = z.object({
  view: z.enum(["list", "usage"]).optional().default("list"),
  scope: z.literal("active").optional(),
  id: z.string().uuid(UUID_ERROR_MESSAGE).optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>["item"];
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>["item"];
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
