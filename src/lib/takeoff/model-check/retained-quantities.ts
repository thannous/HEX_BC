import { itemRetainedByPlan, type ItemTableLine } from "@/lib/takeoff/item-table";
import type { RetainedItemPage } from "@/lib/takeoff/item-table-contracts";

import type { RetainedQuantity, TakeoffLocation } from "./model-comparison";

/**
 * What the estimator retained in MergeOne, poste by poste and location by location, for the comparison with a BIM model:
 * read from the table of postes of the affaire (GET /api/affaires/{projectId}/takeoff/items), the read its screen makes.
 * Its retained quantities are its own rule's (item-table.ts: accepted measured rows, traced or counted, verified counts,
 * entries), split per plan by itemRetainedByPlan and per plan location. Nothing about the model is sent with it.
 */

type LocationFacet = { value: string; label: string };

/** A location of the table from its label (« A · SS4 »), by the key its facet gives (« A|SS4 »), else by the label. */
export function takeoffLocationOf(label: string, facets: readonly LocationFacet[]): TakeoffLocation {
  const facet = facets.find((entry) => entry.label === label);
  if (facet) {
    const [building = "", level = ""] = facet.value.split("|");
    return { key: facet.value, building: building || null, level: level || null, label };
  }
  const parts = label.split(" · ");
  return parts.length === 2 ? { key: `${parts[0]}|${parts[1]}`, building: parts[0], level: parts[1], label }
    : { key: `|${label}`, building: null, level: label, label };
}

/**
 * Each line's retained quantity by location: per plan when its plans hold it, else whole and « not located » (a quantity
 * entered for the whole affaire). A vertical part counted is « not located » beside its plans' locations: it belongs to
 * no plan. A line that retains nothing gives nothing.
 */
type Item = RetainedItemPage["rows"][number];

export function retainedItemsOf(lines: readonly ItemTableLine[], facets: readonly LocationFacet[]): Item[] {
  return lines.map((line): Item => {
    const { retained } = line;
    if (!retained) return { itemId: line.itemId, observed: Boolean(line.observed) };
    const base = { itemId: line.itemId, label: line.label, unit: retained.unit, partial: retained.partial, sections: line.sectionPath };
    const plans = itemRetainedByPlan(line);
    if (plans === null) return { ...base, quantities: [{ quantity: retained.quantity, location: null }] };
    const byLocation = new Map<string, { location: TakeoffLocation | null; quantity: number }>();
    const vertical = line.verticalPart?.status === "counted"
      ? [{ location: null, quantity: line.verticalPart.quantity }] : [];
    for (const plan of [...plans, ...vertical]) {
      const location = plan.location ? takeoffLocationOf(plan.location, facets) : null;
      const key = location?.key ?? "";
      const known = byLocation.get(key);
      byLocation.set(key, { location, quantity: known
        ? Math.round((known.quantity + plan.quantity) * 1_000_000) / 1_000_000 : plan.quantity });
    }
    return { ...base, quantities: [...byLocation.values()] };
  });
}

export function quantitiesOf(item: Item): RetainedQuantity[] {
  if ("observed" in item) return [];
  const { quantities, ...base } = item;
  return quantities.map((value) => ({ ...base, ...value }));
}

export function retainedQuantitiesOf(lines: readonly ItemTableLine[], facets: readonly LocationFacet[]) {
  return retainedItemsOf(lines, facets).flatMap(quantitiesOf);
}
