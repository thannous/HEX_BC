import { itemRetainedByPlan, type ItemTableLine } from "@/lib/takeoff/item-table";
import { fetchItemTable } from "@/lib/takeoff/item-table-client";

import type { RetainedQuantity, TakeoffLocation } from "./model-comparison";

/**
 * What the estimator retained in MergeOne, poste by poste and location by location, for the comparison with a BIM model:
 * read from the table of postes of the affaire (GET /api/affaires/{projectId}/takeoff/items), the read its screen makes.
 * Its retained quantities are its own rule's (item-table.ts: accepted measured rows, traced or counted, verified counts,
 * entries), split per plan by itemRetainedByPlan and per plan location. Nothing about the model is sent with it.
 */

const PAGE = 100;
const MAX_PAGES = 200;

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
export function retainedQuantitiesOf(lines: readonly ItemTableLine[], facets: readonly LocationFacet[]): RetainedQuantity[] {
  return lines.flatMap((line): RetainedQuantity[] => {
    const { retained } = line;
    if (!retained) return [];
    const base = { itemId: line.itemId, label: line.label, unit: retained.unit, partial: retained.partial, sections: line.sectionPath };
    const plans = itemRetainedByPlan(line);
    if (plans === null) return [{ ...base, quantity: retained.quantity, location: null }];
    const byLocation = new Map<string, RetainedQuantity>();
    const vertical = line.verticalPart?.status === "counted"
      ? [{ location: null, quantity: line.verticalPart.quantity }] : [];
    for (const plan of [...plans, ...vertical]) {
      const location = plan.location ? takeoffLocationOf(plan.location, facets) : null;
      const key = location?.key ?? "";
      const known = byLocation.get(key);
      byLocation.set(key, { ...base, location, quantity: known
        ? Math.round((known.quantity + plan.quantity) * 1_000_000) / 1_000_000 : plan.quantity });
    }
    return [...byLocation.values()];
  });
}

/** `unretained`: postes a reading measured that retain nothing yet (to accept): not compared. */
export type RetainedRead = { quantities: RetainedQuantity[]; postes: number; unretained: number; listed: boolean };

/** Every page of the table of postes of the affaire, then its retained quantities by location. */
export async function loadRetainedQuantities(projectId: string, signal?: AbortSignal): Promise<RetainedRead> {
  const lines = new Map<string, ItemTableLine>();
  const facets: LocationFacet[] = [];
  let listed = false;
  for (let page = 0, offset = 0; page < MAX_PAGES; page += 1) {
    const table = await fetchItemTable(projectId, { scope: { kind: "affaire" }, filter: {}, offset, limit: PAGE, focusItemId: null },
      false, { signal });
    listed = table.list !== null;
    if (page === 0) facets.push(...table.facets.locations);
    for (const line of table.page.lines) lines.set(line.itemId, line);
    offset = table.page.offset + table.page.lines.length;
    if (!table.page.lines.length || offset >= table.page.total) break;
  }
  const all = [...lines.values()];
  return { quantities: retainedQuantitiesOf(all, facets), postes: all.length, listed,
    unretained: all.filter((line) => !line.retained && line.observed).length };
}
