import { normalizeTakeoffDpgfUnit, sameTakeoffDpgfUnit } from "./dpgf-unit";
import type { ItemTableLine } from "./item-table";

export const dimensionUnits = ["m", "cm", "mm", "km", "ml"] as const;
export type DimensionUnit = typeof dimensionUnits[number];
const millimetres: Record<DimensionUnit, number> = { m: 1000, ml: 1000, cm: 10, mm: 1, km: 1_000_000 };

export type SheetDimension = {
  answerId: string; revision: string; page: number; quantity: number; unit: DimensionUnit;
};

type Line = Pick<ItemTableLine, "decision" | "gap" | "expectedUnit" | "observed" | "readings" | "reasons" | "verticalPart">;

function metricUnit(unit: string | null): DimensionUnit | undefined {
  const code = normalizeTakeoffDpgfUnit(unit);
  return dimensionUnits.find(value => value === unit?.trim().toLowerCase()) ?? dimensionUnits.find(value => value === code);
}

// One comparable raw contribution per sheet. Never split the total for the poste, include a vertical
// allowance or put a candidate in place of a measurement. Repeated pages on different plans are distinct.
export function sheetDimensions(line: Line): SheetDimension[] {
  const unit = metricUnit(line.expectedUnit);
  if (!unit || line.decision !== "pending" || !line.gap?.requiresReview || !line.observed || line.observed.partial ||
    !sameTakeoffDpgfUnit(unit, line.observed.unit) || (line.gap.unit != null && !sameTakeoffDpgfUnit(unit, line.gap.unit)) ||
    line.reasons.includes("unit_conflict") || line.reasons.includes("anomaly:unit_mismatch") ||
    line.verticalPart?.status === "unit_conflict" || line.verticalPart?.status === "unit_changed") return [];
  return line.readings.flatMap(({ answer, decision }) => {
    if (answer?.outcome !== "measured" || decision?.kind === "set_aside" || answer.uncertainty?.planUnavailable ||
      answer.uncertainty?.partial || answer.anomalies.includes("unit_mismatch")) return [];
    const pages = new Map<number, SheetDimension | null>();
    for (const obs of answer.observations) {
      const { page, quantity } = obs;
      if (page === null) continue;
      // The viewer targets a whole page, including excluded rows and alternatives.
      const usable = !pages.has(page) && obs.role === "contribution" && !obs.row?.isExcluded &&
        !answer.unreadablePages.includes(page) && quantity > 0 && quantity <= 999_999_999 && Math.round(quantity * 1000) / 1000 === quantity &&
        sameTakeoffDpgfUnit(unit, obs.unit) && (!obs.row || sameTakeoffDpgfUnit(unit, obs.row.unit));
      pages.set(page, usable ? { answerId: answer.answerId, revision: answer.revision, page, quantity, unit } : null);
    }
    return [...pages.values()].filter((value): value is SheetDimension => value !== null);
  });
}

// Measured quantities have three decimal places. Preserve smaller differences after a unit conversion.
export function compareDimension(sheet: SheetDimension, value: number, unit: DimensionUnit) {
  const microns = (n: number, u: DimensionUnit) => BigInt(Math.round(n * 1000)) * BigInt(millimetres[u]);
  const difference = microns(value, unit) - microns(sheet.quantity, sheet.unit);
  const ecartCote = Number(difference) / (1000 * millimetres[sheet.unit]);
  return { mesureFeuille: sheet.quantity, unite: sheet.unit, coteLue: value, uniteLue: unit, ecartCote,
    constat: ecartCote === 0 ? "concordance" as const : "ecart" as const };
}
