import { ITEM_LIST_LIMITS } from "@/lib/takeoff/item-list-limits";
import { fetchItemTable, fetchRetainedItemPage } from "@/lib/takeoff/item-table-client";
import type { RetainedItemPage } from "@/lib/takeoff/item-table-contracts";

import type { RetainedQuantity } from "./model-comparison";
import { quantitiesOf, retainedItemsOf } from "./retained-quantities";

export { retainedQuantitiesOf, takeoffLocationOf } from "./retained-quantities";

/** `unretained`: postes a reading measured that retain nothing yet (to accept): not compared. */
export type RetainedRead = { quantities: RetainedQuantity[]; postes: number; unretained: number; listed: boolean };

const stale = () => new Error("La liste des postes a changé pendant sa lecture. Relancez la comparaison.");

/** Restart at zero on an older server. Its response to the probe lacks the vertical parts needed for the split. */
async function legacyPage(projectId: string, offset: number, signal?: AbortSignal): Promise<RetainedItemPage> {
  const table = await fetchItemTable(projectId, { scope: { kind: "affaire" }, filter: {}, offset, limit: 100, focusItemId: null },
    false, { signal });
  if (table.scope.kind !== "affaire" || table.page.total !== (table.list?.itemCount ?? 0)) throw stale();
  return { projectId: table.projectId, list: table.list, offset: table.page.offset, limit: table.page.limit,
    rows: retainedItemsOf(table.page.lines, table.facets.locations) };
}

/** The order puts pending decisions first. Never return a partial list if a decision moves a poste between pages. */
export async function loadRetainedQuantities(projectId: string, signal?: AbortSignal): Promise<RetainedRead> {
  const first = await fetchRetainedItemPage(projectId, 0, signal);
  const total = first.list?.itemCount ?? 0;
  if (first.projectId.toLowerCase() !== projectId.toLowerCase() || total > ITEM_LIST_LIMITS.items) throw stale();
  const ids = new Set<string>();
  const quantities: RetainedQuantity[] = [];
  let unretained = 0;
  do {
    const page = "page" in first ? await legacyPage(projectId, ids.size, signal)
      : ids.size === 0 ? first : await fetchRetainedItemPage(projectId, ids.size, signal);
    if ("page" in page || page.projectId !== first.projectId || page.list?.revisionId !== first.list?.revisionId ||
      (page.list?.itemCount ?? 0) !== total || page.limit < 1 || page.offset !== ids.size ||
      page.rows.length !== Math.min(page.limit, total - ids.size)) throw stale();
    for (const row of page.rows) {
      if (ids.has(row.itemId)) throw stale();
      ids.add(row.itemId);
      if ("observed" in row && row.observed) unretained++;
      for (const quantity of quantitiesOf(row)) quantities.push(quantity);
    }
  } while (ids.size < total);
  return { quantities, postes: ids.size, unretained, listed: first.list !== null };
}
