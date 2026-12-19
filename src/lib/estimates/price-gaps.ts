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

/** Why a priced line was left out of the comparisons: what is missing before its sale PU can be compared. */
export type PriceComparisonGap = "supplyCost" | "salePrice" | "unit";

/**
 * What the control read, so that « no gap » never reads as « checked » when nothing could be compared (TI-855):
 * a comparison is a group of at least two lines sharing article, DN, unit and service.
 */
export type PriceComparison = {
  /** The comparisons whose prices differ. */
  gaps: PriceGap[];
  comparisons: number;
  /** The lines those comparisons read. */
  comparedLines: number;
  /** The priced lines of the version: the compared ones are among them. */
  pricedLines: number;
  /** Lines naming a DN left out for want of data, by what is missing. */
  insufficient: Record<PriceComparisonGap, number>;
};

/** Uses the sale PU projected by the grid, before multiplying by quantity. */
export function comparePrices(items: readonly PriceGapItem[], versionId: string, v3: boolean): PriceComparison {
  const scoped = items.filter((item) => item.version_id === versionId);
  const path = sectionPaths(scoped);
  const groups = new Map<string, PriceGap>();
  const insufficient: PriceComparison["insufficient"] = { supplyCost: 0, salePrice: 0, unit: 0 };
  let pricedLines = 0;
  for (const item of scoped) {
    if (item.item_type !== "line" || (item.pricing_status ?? "priced") !== "priced") continue;
    pricedLines++;
    // Only a title naming one DN is read: a line outside the control lacks nothing for it.
    const article = exactDnArticleKey(item.title);
    if (!article) continue;
    const cents = item.pu_ht_cents;
    const rawUnit = (v3 ? item.unit_code : item.description)?.trim();
    const unit = normalizeMeasurementUnit(rawUnit).unitCode ?? rawUnit?.toLowerCase();
    // A PU without its supply cost is half a price: the cost is the first thing to complete.
    const missing: PriceComparisonGap | null = computeEstimateQualityFlagsForItem(item).includes("missing_price") ? "supplyCost"
      : cents == null || !Number.isSafeInteger(cents) || cents <= 0 ? "salePrice" : !unit ? "unit" : null;
    if (missing || cents == null || !unit) {
      if (missing) insufficient[missing]++;
      continue;
    }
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
  const compared = [...groups.values()].filter(({ occurrences }) => occurrences.length > 1);
  const comparedLines = compared.reduce((count, { occurrences }) => count + occurrences.length, 0);
  return {
    gaps: compared.filter(({ occurrences }) => occurrences.some(({ cents }) => cents !== occurrences[0].cents)),
    comparisons: compared.length, comparedLines, pricedLines, insufficient,
  };
}

export function findPriceGaps(items: readonly PriceGapItem[], versionId: string, v3: boolean): PriceGap[] {
  return comparePrices(items, versionId, v3).gaps;
}

const SHORTFALL_LABELS: Record<PriceComparisonGap, string> = {
  supplyCost: "sans coût de fourniture", salePrice: "sans prix de vente", unit: "sans unité",
};

/** The data missing before more lines can be compared, each reason with its count of lines: « 1 sans coût de fourniture ». */
export function priceComparisonShortfalls(comparison: PriceComparison) {
  return (Object.keys(SHORTFALL_LABELS) as PriceComparisonGap[])
    .filter((key) => comparison.insufficient[key] > 0)
    .map((key) => ({ key, label: `${comparison.insufficient[key]} ${SHORTFALL_LABELS[key]}` }));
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
