import { z } from "zod";

import { usesSaleCoefficients, type EstimateEngineVersion } from "./engine/capabilities";
import type { CataloguePriceSuggestion } from "./catalogue-suggestions";
import { readFoPriceOrigin, type FoPriceLine } from "./fo-price-origin";
import { areSupplierUnitsCompatible, estimateLineUnit } from "./supplier-offer-units";

// A catalogue observation, never a price floor or a field of an estimate write.
export const selectedReferencePriceSchema = z.object({
  product_id: z.string().uuid(),
  unit_price_cents: z.number().int().positive(),
  unit: z.string().trim().min(1),
  reference_quantity: z.number().positive(),
}).strict();
export type SelectedReferencePrice = z.infer<typeof selectedReferencePriceSchema>;
export type PriceSelectionOptions = { persist?: boolean; referencePrice?: SelectedReferencePrice };

/** Pass the observation next to the patch. Only the patch is used to calculate, save and track corrections. */
export function catalogueSelectionOptions(suggestion: CataloguePriceSuggestion): PriceSelectionOptions {
  const { price_source, product_id, unit, reference_quantity, unit_price_cents } = suggestion;
  return price_source === "reference" && reference_quantity && unit && suggestion.product_catalogue_status !== "draft"
    ? { persist: true, referencePrice: { product_id, unit, reference_quantity, unit_price_cents } }
    : { persist: true };
}

type Volume = { unit: string | null; reference_quantity?: number | null };
type Article = Volume & { catalogue_status?: string; reference_price_validation_id?: string | null; unit_price_cents: number };

export function validatedVolume(article: Article) {
  return article.catalogue_status === "validated" && article.reference_price_validation_id && article.unit_price_cents > 0 &&
    article.unit?.trim() && article.reference_quantity && article.reference_quantity > 0 && Number.isFinite(article.reference_quantity)
    ? { reference_quantity: article.reference_quantity } : {};
}

const format = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 10 });
export function referenceQuantityWarning(
  quantity: number | null | undefined, unit: string | null | undefined, reference: Volume,
) {
  const basis = reference.reference_quantity;
  if (!quantity || !Number.isFinite(quantity) || quantity <= 0 || !basis || !Number.isFinite(basis) || quantity >= basis ||
      !unit?.trim() || !reference.unit?.trim() || !areSupplierUnitsCompatible(unit, reference.unit)) return null;
  return `Prix à vérifier pour ${format.format(quantity)} ${unit.trim()}. Référence validée pour ${format.format(basis)} ${reference.unit.trim()}.`;
}

type ReferenceLine = FoPriceLine & {
  item_type: string; pricing_status?: string | null; line_nature?: string | null;
  quantity?: number | null; description?: string | null; unit_code?: string | null;
};

/** A product link alone is not a price selection in engine 3. Older lines have no origin token. */
export function referenceProductId(line: ReferenceLine, engine: EstimateEngineVersion) {
  if (line.item_type !== "line" || !line.product_id || line.selected_supplier_price_id || !(Number(line.unit_price_ht_cents) > 0) ||
      (line.pricing_status && line.pricing_status !== "priced")) return null;
  if (usesSaleCoefficients(engine) || line.fo_price_origin != null) {
    const origin = readFoPriceOrigin(line.fo_price_origin);
    if (origin?.kind !== "reference" || origin.source_id !== line.product_id) return null;
  }
  return line.product_id;
}

export function selectedReferenceWarning(line: ReferenceLine, engine: EstimateEngineVersion, reference?: SelectedReferencePrice | null) {
  if (!reference || reference.product_id !== referenceProductId(line, engine) ||
      reference.unit_price_cents !== line.unit_price_ht_cents) return null;
  return referenceQuantityWarning(line.quantity, estimateLineUnit(line, engine), reference);
}
