import type { ComparisonEstimateLine } from "@/lib/affaires/plan-set-comparison";
import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import { computeEstimateItemNumbering } from "@/lib/estimates/numbering";
import { ouvrageMetadata, ouvrageQuantity } from "@/lib/estimates/ouvrage-quantity";
import { MAX_CENTS } from "@/lib/money";
import { MEASUREMENT_UNITS } from "@/lib/units/normalize";
import type { Tables } from "@/types/database.generated";

type Item = Pick<Tables<"estimate_items">, "id" | "parent_id" | "position" | "item_type" | "title" | "description"
  | "unit_code" | "quantity" | "pricing_status" | "snapshot_pu_ht_cents" | "snapshot_gross_ht_cents" | "pu_ht_cents"
  | "line_total_ht_cents">
  & { source_metadata?: unknown };

const units = new Map<string, string>(MEASUREMENT_UNITS.map(unit => [unit.code, unit.symbol]));
const excludedStatuses = new Set(["out_of_scope", "not_applicable", "for_memory"]);

function acceptedPrice(item: Item, usesSnapshot: boolean) {
  const price = usesSnapshot ? item.snapshot_pu_ht_cents : item.pu_ht_cents;
  return item.pricing_status === "priced" && price != null && price >= 0 ? price : null;
}

function acceptedGross(item: Item, usesSnapshot: boolean) {
  if (item.pricing_status === "included") return 0;
  if (item.pricing_status !== "priced") return null;
  return usesSnapshot ? item.snapshot_gross_ht_cents : item.line_total_ht_cents;
}

export function comparisonEstimateLines(items: Item[], usesSnapshot: boolean): ComparisonEstimateLine[] {
  const hidden = kitComponentIds(items);
  const byId = new Map(items.map(item => [item.id, item]));
  const numbering = computeEstimateItemNumbering(items);
  const ouvrages = new Map(items.filter(item => item.item_type === "section" && isKitSection(item) && !hidden.has(item.id))
    .map(item => [item.id, { gross: 0, priced: true, count: 0 }]));

  for (const item of items) {
    if (item.item_type !== "line" || !hidden.has(item.id) || excludedStatuses.has(item.pricing_status)) continue;
    let parentId = item.parent_id;
    for (let depth = 0; parentId !== null && depth < items.length; depth++) {
      const ouvrage = ouvrages.get(parentId);
      if (ouvrage) {
        const gross = acceptedGross(item, usesSnapshot);
        if (gross == null || gross < 0) ouvrage.priced = false;
        else ouvrage.gross += gross;
        ouvrage.count++;
        break;
      }
      parentId = byId.get(parentId)?.parent_id ?? null;
    }
  }

  return items.flatMap(item => {
    if (hidden.has(item.id)) return [];
    const title = numbering[item.id] ? `${numbering[item.id]} · ${item.title}` : item.title;
    const ouvrage = ouvrages.get(item.id);
    if (ouvrage) {
      const quantity = ouvrageQuantity(item);
      const unit = ouvrageMetadata(item).ouvrage_unit;
      const gross = quantity > 0 && ouvrage.priced && ouvrage.count > 0 && ouvrage.gross <= MAX_CENTS
        ? ouvrage.gross : undefined;
      return [{ id: item.id, title, quantity, unit: typeof unit === "string" && unit.trim() ? unit.trim() : "u",
        priceCents: null, referenceGrossCents: gross }];
    }
    if (item.item_type !== "line" || excludedStatuses.has(item.pricing_status) || item.quantity == null || item.quantity < 0) return [];
    const unit = usesSnapshot ? item.unit_code && (units.get(item.unit_code) ?? item.unit_code) : item.description?.trim();
    return unit ? [{ id: item.id, title, unit, quantity: item.quantity, priceCents: acceptedPrice(item, usesSnapshot) }] : [];
  });
}
