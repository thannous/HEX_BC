/**
 * URLs of GET /api/catalogue/mergeone-workbook, without zod: the list pages import them, and their bundles must not
 * carry the contract's schemas (mergeone-workbook-contract.ts re-exports them). An export takes the page's own list
 * parameters (those of GET /api/catalogue?view=page, GET /api/prices?view=page, or the ouvrage search), without its
 * page and size: the whole filtered list is exported.
 */

export const MERGEONE_WORKBOOK_URL = "/api/catalogue/mergeone-workbook";
export const MERGEONE_TEMPLATE_URL = `${MERGEONE_WORKBOOK_URL}?scope=template`;

export const MERGEONE_EXPORT_SCOPES = ["articles", "tariffs", "kits", "template"] as const;
export type MergeOneExportScope = (typeof MERGEONE_EXPORT_SCOPES)[number];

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
