import { z } from "zod";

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
