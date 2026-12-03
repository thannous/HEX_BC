import { fetchCatalogueSuggestions } from "./components/estimate-editor-row/shared";
import type { CataloguePriceSuggestion } from "@/lib/estimates/catalogue-suggestions";

export function searchArticleSheet(versionId: string, query: string, signal: AbortSignal) {
  const term = query.trim();
  return term.length < 2 ? Promise.resolve([]) : fetchCatalogueSuggestions(versionId, term, signal, { includeDrafts: true });
}

export function articleSheetCandidate(suggestion: CataloguePriceSuggestion) {
  return { article: suggestion.product_designation, reference: suggestion.product_reference,
    fournisseur: suggestion.supplier_name, offre: suggestion.supplier_price_id,
    brouillon: suggestion.product_catalogue_status === "draft" };
}
