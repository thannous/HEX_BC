import { z } from "zod";

import { PENDING_REFERENCE_PAGE_SIZES } from "@/lib/catalogue/import-review-constants";

export { PENDING_REFERENCE_PAGE_SIZES, REFERENCE_QUEUE_CHANGED } from "@/lib/catalogue/import-review-constants";

/**
 * What the office does after an import of the costing workbook (TI-711), shared by the screens and the routes:
 * it remembers the supplier a workbook name stands for, checks the imported supplier references together
 * instead of article by article, validates the complete drafts of an import together, gives a supply type to
 * several articles, and undoes an import that nobody touched yet.
 */

const id = z.uuid("Identifiant invalide.");

/** POST /api/catalogue/supplier-aliases: the workbook's name for a supplier of the catalogue. */
export const createSupplierAliasSchema = z.object({
  supplier_id: id,
  alias: z.string().trim().min(1, "Le nom à associer est requis.").max(255, "Le nom à associer ne peut pas dépasser 255 caractères."),
}).strict();
export type CreateSupplierAliasInput = z.infer<typeof createSupplierAliasSchema>;

export type SupplierAlias = { id: string; supplier_id: string; supplier_name: string; alias: string; created_at: string };

const referenceFilterShape = {
  supplier_id: id.optional(),
  import_batch_id: id.optional(),
  /** Part of a supplier code. */
  q: z.string().trim().max(100).optional(),
};

/** GET /api/catalogue/supplier-references: the references imported and not yet checked. */
export const pendingReferencesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().refine((size) => (PENDING_REFERENCE_PAGE_SIZES as readonly number[]).includes(size)).default(50),
  ...referenceFilterShape,
});
export type PendingReferencesQuery = z.infer<typeof pendingReferencesQuerySchema>;

const pendingSupplierReferenceSchema = z.object({
  id,
  product_id: id,
  product_reference: z.string().nullable(),
  product_designation: z.string(),
  supplier_id: id,
  supplier_name: z.string(),
  supplier_sku: z.string().nullable(),
  product_url: z.string().nullable(),
  created_at: z.iso.datetime({ offset: true }),
  import_batch_id: id.nullable(),
  can_review: z.boolean().describe("L’appelant peut vérifier cette référence."),
});
export type PendingSupplierReference = z.infer<typeof pendingSupplierReferenceSchema>;

const referenceSelectionSignatureSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const pendingSupplierReferencePageSchema = z.object({
  items: z.array(pendingSupplierReferenceSchema),
  pagination: z.object({
    page: z.number().int().positive(),
    size: z.number().int().positive(),
    totalItems: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  }),
  selection_signature: referenceSelectionSignatureSchema.nullable().describe(
    "Empreinte des références de toutes les pages du filtre. Si elle est absente (null), actualisez la liste avant de valider l’ensemble.",
  ),
});
export type PendingSupplierReferencePage = z.infer<typeof pendingSupplierReferencePageSchema>;

/** References one request reviews: the database function's own limit. */
export const REVIEW_REFERENCES_MAX = 5000;

/**
 * POST /api/catalogue/supplier-references: checks references together. `validate` makes them usable for
 * purchasing as they are; `withdraw` discards them. Either the references named, or every pending reference the
 * filter matches (the whole queue with an empty filter).
 */
const referenceReviewAction = z.enum(["validate", "withdraw"]);
export const reviewReferencesSchema = z.union([
  z.object({ action: referenceReviewAction, ids: z.array(id).min(1).max(REVIEW_REFERENCES_MAX) }).strict(),
  z.object({
    action: referenceReviewAction,
    filter: z.object(referenceFilterShape).strict(),
    expected_count: z.number().int().nonnegative(),
    // A previously opened page may still send only the count. The server refuses that request with 409.
    expected_selection: referenceSelectionSignatureSchema.optional().describe("Empreinte renvoyée par la liste. Obligatoire pour valider ; son absence entraîne un conflit (409)."),
  }).strict(),
]);
export type ReviewReferencesInput = z.infer<typeof reviewReferencesSchema>;
export type ReviewReferencesResult = { reviewed: number; skipped: number };

export const BULK_PRODUCTS_MAX = 5000;

/**
 * POST /api/products/bulk. `validate`: the complete drafts among the articles named, or among those of an
 * import; an incomplete draft stays a draft and is counted. `assign-supply-type`: one supply type for the
 * articles named that the member may edit.
 */
const bulkProductIds = z.array(id).min(1).max(BULK_PRODUCTS_MAX);
export const bulkProductsSchema = z.union([
  z.object({ action: z.literal("validate"), ids: bulkProductIds }).strict(),
  z.object({ action: z.literal("validate"), import_batch_id: id }).strict(),
  z.object({ action: z.literal("assign-supply-type"), ids: bulkProductIds, supply_type_id: id }).strict(),
]);
export type BulkProductsInput = z.infer<typeof bulkProductsSchema>;
export type BulkValidateResult = { action: "validate"; validated: number; incomplete: number; skipped: number };
export type BulkAssignResult = { action: "assign-supply-type"; updated: number };
export type BulkProductsResult = BulkValidateResult | BulkAssignResult;

const importBatchKinds = z.enum(["workbook_articles", "workbook_supplier_references", "product_price_template", "mergeone_workbook"]);
export type CatalogueImportBatchKind = z.infer<typeof importBatchKinds>;

/** What an import of the « modèle produits et tarifs » did, as its batch recorded it. */
export const templateImportCountsSchema = z.object({
  created_products: z.number().int().nonnegative(),
  updated_products: z.number().int().nonnegative(),
  created_prices: z.number().int().nonnegative(),
  skipped_prices: z.number().int().nonnegative(),
});
export type TemplateImportCounts = z.infer<typeof templateImportCountsSchema>;

/** What an import of the MergeOne workbook did, as its batch recorded it. */
export const mergeOneImportCountsSchema = z.object({
  created_products: z.number().int().nonnegative(),
  updated_products: z.number().int().nonnegative(),
  created_prices: z.number().int().nonnegative(),
  updated_prices: z.number().int().nonnegative(),
  created_kits: z.number().int().nonnegative(),
  updated_kits: z.number().int().nonnegative(),
});
export type MergeOneImportCounts = z.infer<typeof mergeOneImportCountsSchema>;

/** An import of the costing workbook or of the products and prices template, with what is left to do on it. */
const importBatchTimestamp = z.iso.datetime({ offset: true });
const catalogueImportBatchSchema = z.object({
  id,
  kind: importBatchKinds,
  source_name: z.string().nullable(),
  created_at: importBatchTimestamp,
  undo_started_at: importBatchTimestamp.nullable(),
  undone_at: importBatchTimestamp.nullable(),
  total: z.number().int().nonnegative().describe("Articles ou références de cet import qui existent encore."),
  open: z.number().int().nonnegative().describe("Brouillons à valider ou références à vérifier."),
  can_undo: z.boolean().describe("L’appelant peut annuler l’import."),
  template: templateImportCountsSchema.nullable().describe("Import du modèle produits et tarifs : ce qu’il a créé et mis à jour."),
  mergeone: mergeOneImportCountsSchema.nullable().optional()
    .describe("Import du classeur MergeOne : articles, tarifs et ouvrages créés et modifiés."),
});
export type CatalogueImportBatch = z.infer<typeof catalogueImportBatchSchema>;

const importBatchPositionSchema = z.tuple([importBatchTimestamp, id]);
export type CatalogueImportBatchPosition = z.infer<typeof importBatchPositionSchema>;

/** « <date ISO avec décalage>,<UUID> » : published as a pattern so that a generated client checks the same syntax. */
const IMPORT_BATCH_CURSOR_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}),[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export const catalogueImportBatchCursorSchema = z.string().max(80)
  .regex(IMPORT_BATCH_CURSOR_PATTERN, "Curseur d’import invalide.")
  .refine((value) => importBatchPositionSchema.safeParse(value.split(",")).success, "Curseur d’import invalide.");

export const catalogueImportBatchCursorParameterSchema = catalogueImportBatchCursorSchema.transform(
  (value) => importBatchPositionSchema.parse(value.split(",")),
);

export const CATALOGUE_IMPORT_BATCH_PAGE_SIZE = 10;

export const catalogueImportBatchPageSchema = z.object({
  items: z.array(catalogueImportBatchSchema).max(CATALOGUE_IMPORT_BATCH_PAGE_SIZE),
  next_cursor: catalogueImportBatchCursorSchema.nullable(),
});
export type CatalogueImportBatchPage = z.infer<typeof catalogueImportBatchPageSchema>;

export type UndoImportResult = {
  deleted: number;
  kept: number;
  /** A template import: the articles it updated, given back their previous values, and the tariffs it removed. */
  restored?: number;
  deleted_prices?: number;
  /** A MergeOne workbook import: tariffs given back their previous values, ouvrages removed and given back. */
  restored_prices?: number;
  deleted_kits?: number;
  restored_kits?: number;
};

/** GET /api/catalogue/import-batches/latest-template: the banner of the products page after an import. */
export const latestTemplateImportSchema = z.object({
  item: z.object({
    id,
    source_name: z.string().nullable(),
    created_at: importBatchTimestamp,
    imported: z.number().int().nonnegative().describe("Articles que l’import a créés ou mis à jour."),
    without_price: z.number().int().nonnegative().describe("Parmi eux, ceux sans prix de référence."),
    can_undo: z.boolean(),
    template: templateImportCountsSchema,
  }).nullable(),
});
export type LatestTemplateImport = z.infer<typeof latestTemplateImportSchema>;

/** A template import is undone as a whole or not at all: the articles changed since, with the reasons. */
export const TEMPLATE_IMPORT_UNDO_BLOCKED = "TEMPLATE_IMPORT_UNDO_BLOCKED";
