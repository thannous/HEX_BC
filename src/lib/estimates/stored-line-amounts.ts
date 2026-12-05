import type { EstimateLineBreakdown } from "@/lib/estimate-calculations";

/** The four amounts a historical (engine 1) line stores for its sale. */
export type StoredLineAmounts = {
  pu_ht_cents: number | null;
  line_total_ht_cents: number | null;
  line_tax_cents: number | null;
  line_total_ttc_cents: number | null;
};

/** Projection of an engine 1 line: gross sale amounts, the footer keeps discounts and rounding. */
export function legacyLineProjection(id: string, line: EstimateLineBreakdown) {
  return { id, pu_ht_cents: line.puNetHtCents, line_total_ht_cents: line.saleGrossCents,
    line_tax_cents: line.taxCents, line_total_ttc_cents: line.saleGrossCents + line.taxCents };
}

export function sameLineAmounts(stored: StoredLineAmounts, projection: StoredLineAmounts) {
  return stored.pu_ht_cents === projection.pu_ht_cents && stored.line_total_ht_cents === projection.line_total_ht_cents &&
    stored.line_tax_cents === projection.line_tax_cents && stored.line_total_ttc_cents === projection.line_total_ttc_cents;
}

/**
 * A tiered margin takes its multiplier from the cost of the whole draft, so writing one line can move every other
 * line to another tier. The untouched lines whose amounts change are projected with the written ones, as the
 * settings save, the assembly calculation and the takeoff recalculation of an engine 1 version already do.
 */
export function legacyLineProjections<T extends StoredLineAmounts & { id: string }>(input: {
  lines: readonly T[];
  written: (id: string) => boolean;
  marginMode: string | null | undefined;
  breakdown: (id: string) => EstimateLineBreakdown | undefined;
  missing: () => Error;
}) {
  const tiered = input.marginMode === "tiered";
  return input.lines.flatMap((stored) => {
    const written = input.written(stored.id);
    if (!written && !tiered) return [];
    const line = input.breakdown(stored.id);
    if (!line) throw input.missing();
    const projection = legacyLineProjection(stored.id, line);
    return written || !sameLineAmounts(stored, projection) ? [projection] : [];
  });
}
