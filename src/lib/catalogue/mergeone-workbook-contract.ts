import { z } from "zod";

import { MERGEONE_WORKBOOK_MAX_ROWS } from "@/lib/catalogue/mergeone-workbook-format";
import {
  cataloguePageQuerySchema,
  pricesPageQuerySchema,
  type CataloguePageQueryInput,
  type PricesPageQueryInput,
} from "@/lib/catalogue/schemas";

/**
 * URLs and query parameters of GET /api/catalogue/mergeone-workbook. An export takes the page's own list
 * parameters (those of GET /api/catalogue?view=page, GET /api/prices?view=page, or the ouvrage search), without its
 * page and size: the whole filtered list is exported.
 */

export const MERGEONE_WORKBOOK_URL = "/api/catalogue/mergeone-workbook";
export const MERGEONE_TEMPLATE_URL = `${MERGEONE_WORKBOOK_URL}?scope=template`;

export const mergeOneExportScopeSchema = z.enum(["articles", "tariffs", "kits", "template"]);
export type MergeOneExportScope = z.infer<typeof mergeOneExportScopeSchema>;

const PAGE_ONLY_PARAMETERS = new Set(["view", "page", "size", "scope"]);

/** The export URL of a page's list: its list query without paging. */
export function mergeOneExportUrl(scope: Exclude<MergeOneExportScope, "template">, listQuery: string | URLSearchParams) {
  const source = typeof listQuery === "string" ? new URLSearchParams(listQuery) : listQuery;
  const query = new URLSearchParams({ scope });
  for (const [key, value] of source) {
    if (!PAGE_ONLY_PARAMETERS.has(key) && value !== "") query.append(key, value);
  }
  return `${MERGEONE_WORKBOOK_URL}?${query.toString()}`;
}

function flag(value: string | null): unknown {
  if (value === null || value === "" || value === "0" || value === "false") return false;
  if (value === "1" || value === "true") return true;
  return value;
}

export type MergeOneExportRequest =
  | { scope: "articles"; query: CataloguePageQueryInput }
  | { scope: "tariffs"; query: PricesPageQueryInput }
  | { scope: "kits"; search: string }
  | { scope: "template" };

export function mergeOneExportRequestFromSearchParams(params: URLSearchParams): MergeOneExportRequest {
  const scope = mergeOneExportScopeSchema.parse(params.get("scope"));
  if (scope === "template") return { scope };
  if (scope === "kits") {
    return { scope, search: z.string().trim().max(200).parse(params.get("search") ?? params.get("q") ?? "") };
  }
  if (scope === "articles") {
    return {
      scope,
      query: cataloguePageQuerySchema.parse({
        q: params.get("q") ?? "",
        material: params.getAll("material"),
        supply_type: params.getAll("supply_type"),
        unit: params.getAll("unit"),
        price_status: params.getAll("price_status"),
        reference_price: params.getAll("reference_price"),
        status: params.getAll("status"),
        catalogue_status: params.getAll("catalogue_status"),
        import_batch: params.get("import_batch") ?? undefined,
        sort: params.get("sort") ?? "designation",
        dir: params.get("dir") ?? "asc",
      }),
    };
  }
  return {
    scope,
    query: pricesPageQuerySchema.parse({
      q: params.get("q") ?? "",
      freshness: params.getAll("freshness"),
      state: params.getAll("state"),
      missing_supplier_reference: flag(params.get("missing_supplier_reference")),
      unit: params.getAll("unit"),
      supplier_id: params.get("supplier_id"),
      product_id: params.get("product_id") ?? params.get("catalogue_item_id"),
      sort: params.get("sort") ?? "updated_at",
      dir: params.get("dir") ?? "desc",
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Re-import: POST /api/catalogue/mergeone-workbook/preview and /api/catalogue/mergeone-workbook/import.
// ---------------------------------------------------------------------------------------------------------------

export const MERGEONE_IMPORT_PREVIEW_URL = `${MERGEONE_WORKBOOK_URL}/preview`;
export const MERGEONE_IMPORT_URL = `${MERGEONE_WORKBOOK_URL}/import`;

const rawCellSchema = z.union([z.string().max(5000), z.number().finite(), z.boolean(), z.null()]);
const importSheetSchema = z.object({
  headers: z.array(z.string().max(255)).max(40),
  rows: z.array(z.object({
    row: z.number().int().min(2).max(1_048_576),
    cells: z.array(rawCellSchema).max(40),
  })).max(MERGEONE_WORKBOOK_MAX_ROWS),
});

/** The data sheets of a file as the browser read them: headers and cells, dates as `YYYY-MM-DD`. */
export const mergeOneWorkbookImportSchema = z.object({
  /** The file's name, shown in the history of imports. */
  source_name: z.string().trim().max(255).nullish(),
  /** Cell B2 of « Lisez-moi ». */
  version: z.string().trim().max(20),
  sheets: z.object({
    articles: importSheetSchema.optional(),
    tariffs: importSheetSchema.optional(),
    kits: importSheetSchema.optional(),
    kitLines: importSheetSchema.optional(),
  }),
  /** The preview's fingerprint: the import is refused when the file or the catalogue changed since. */
  preview_fingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).refine((value) => Object.values(value.sheets).some((sheet) => (sheet?.rows.length ?? 0) > 0), {
  message: "Le fichier ne contient aucune ligne à importer.",
});

export type MergeOneWorkbookImportInput = z.infer<typeof mergeOneWorkbookImportSchema>;

const fieldChangeSchema = z.object({ field: z.string(), before: z.string(), after: z.string() });
export const mergeOneSheetPreviewSchema = z.object({
  sheet: z.enum(["articles", "tariffs", "kits", "kitLines"]),
  name: z.string(),
  counts: z.object({
    created: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
  }),
  rows: z.array(z.object({
    row: z.number().int(),
    label: z.string(),
    status: z.enum(["create", "update", "unchanged", "error"]),
    changes: z.array(fieldChangeSchema),
    errors: z.array(z.string()),
    notes: z.array(z.string()),
  })),
});

export const mergeOneImportPreviewSchema = z.object({
  fingerprint: z.string(),
  sheets: z.array(mergeOneSheetPreviewSchema),
  /** Lines in error: the import is refused while there is one. */
  error_count: z.number().int().nonnegative(),
  /** Lines created or changed. */
  change_count: z.number().int().nonnegative(),
});
export type MergeOneImportPreview = z.infer<typeof mergeOneImportPreviewSchema>;

export const mergeOneImportResultSchema = z.object({
  created_products: z.number().int().nonnegative(),
  updated_products: z.number().int().nonnegative(),
  created_prices: z.number().int().nonnegative(),
  updated_prices: z.number().int().nonnegative(),
  created_kits: z.number().int().nonnegative(),
  updated_kits: z.number().int().nonnegative(),
  batch_id: z.uuid(),
});
export type MergeOneImportResult = z.infer<typeof mergeOneImportResultSchema>;
