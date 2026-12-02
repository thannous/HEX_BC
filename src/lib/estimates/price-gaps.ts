import { computeEstimateQualityFlagsForItem } from "@/lib/estimate-quality";
import { exactDnArticleKey } from "@/lib/estimates/price-reuse-matching";
import { resolveEstimateLineNature, type EstimateLineNature } from "@/lib/estimates/line-nature";
import { sectionPaths } from "@/lib/estimates/section-paths";
import type { SupportedEstimateCurrency } from "@/lib/money";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import type { Database } from "@/types/database";

export type PriceGapItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type Occurrence = { id: string; parentId: string | null; title: string; path: string[]; cents: number };
export type PriceGap = {
  identity: string;
  title: string;
  nature: EstimateLineNature;
  unit: string;
  occurrences: Occurrence[];
};

/** Uses the sale PU projected by the grid, before multiplying by quantity. */
export function findPriceGaps(items: readonly PriceGapItem[], versionId: string, v3: boolean): PriceGap[] {
  const scoped = items.filter((item) => item.version_id === versionId);
  const path = sectionPaths(scoped);
  const groups = new Map<string, PriceGap>();
  for (const item of scoped) {
    const cents = item.pu_ht_cents;
    if (item.item_type !== "line" || (item.pricing_status ?? "priced") !== "priced" ||
        cents == null || !Number.isSafeInteger(cents) || cents <= 0) continue;
    const rawUnit = (v3 ? item.unit_code : item.description)?.trim();
    const unit = normalizeMeasurementUnit(rawUnit).unitCode ?? rawUnit?.toLowerCase();
    if (!unit || computeEstimateQualityFlagsForItem(item).includes("missing_price")) continue;
    const article = exactDnArticleKey(item.title);
    if (!article) continue;
    const nature = resolveEstimateLineNature(item);
    const detail = v3 ? (item.description ?? "").trim().replace(/\s+/gu, " ").toLowerCase() : "";
    const identity = JSON.stringify([article, unit, nature, item.product_id, detail]);
    let group = groups.get(identity);
    if (!group) {
      group = { identity, title: item.title, nature, unit, occurrences: [] };
      groups.set(identity, group);
    }
    group.occurrences.push({ id: item.id, parentId: item.parent_id, title: item.title, path: path(item), cents });
  }
  return [...groups.values()].filter(({ occurrences }) => occurrences.some(({ cents }) => cents !== occurrences[0].cents));
}

/** A reason survives reorder and quantity edits. A move, a new price or a different set of lines needs a fresh review. */
export function priceGapSnapshot(group: PriceGap, currency: SupportedEstimateCurrency): string {
  const lines = [...group.occurrences].sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, cents, parentId, path }) => [id, cents, parentId, path]);
  return JSON.stringify([currency, group.identity, lines]);
}

export async function priceGapFingerprint(snapshot: string): Promise<string> {
  const bytes = new TextEncoder().encode(snapshot);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
