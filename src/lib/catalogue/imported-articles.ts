/** The products page filtered on the articles an import created or, for a products and prices template, updated. */
export function importedArticlesHref(batchId: string, extra: Record<string, string> = {}) {
  return `/dashboard/products?${new URLSearchParams({ import_batch: batchId, ...extra })}`;
}
