import type { CataloguePriceSuggestion } from "@/lib/estimates/catalogue-suggestions";
import { referenceQuantityWarning } from "@/lib/estimates/reference-quantity";

export function ReferencePriceWarning({ suggestion, quantity, unit }: {
  suggestion: CataloguePriceSuggestion; quantity?: number | null; unit?: string | null;
}) {
  const warning = suggestion.price_source === "reference" && suggestion.product_catalogue_status !== "draft"
    ? referenceQuantityWarning(quantity, unit, suggestion) : null;
  return warning ? <span className="block text-xs font-medium text-warning">{warning}</span> : null;
}
