import type { ItemTableLine } from "./item-table";
import { formatItemQuantity } from "./item-table-labels";
import { toUnitToken } from "./units";

/**
 * What one sheet of a poste holds, set apart from what the affaire observes (TI-854): the proofs counted on the page,
 * the other readings of objects already counted (shown, never added) and the decision of the plan's reading. The
 * affaire's observed total adds each plan's measured answer once: a sheet shows its part of it, never a second amount.
 */

export type ItemSheetQuantity = { quantity: number; unit: string };

export type ItemSheetSummary = {
  /** The contributions of the page whose row is not excluded, as reviewed, added by unit (two units are never added). */
  counted: ItemSheetQuantity[];
  /** Other readings of objects already counted on the page: each one shown, none added. */
  alternatives: ItemSheetQuantity[];
  /** The candidate value of an uncertain answer: a proposal for its plan, never a measure. */
  proposed: ItemSheetQuantity | null;
  /** The decision of the plan's reading. */
  decision: "pending" | "accepted" | "set_aside" | "entered";
};

function addByUnit(parts: readonly ItemSheetQuantity[]): ItemSheetQuantity[] {
  const totals = new Map<string, ItemSheetQuantity>();
  for (const part of parts) {
    const token = toUnitToken(part.unit);
    const total = totals.get(token);
    // Sums of decimals read from a plan: kept at the precision quantities are shown.
    totals.set(token, { unit: total?.unit ?? part.unit, quantity: Math.round(((total?.quantity ?? 0) + part.quantity) * 1e3) / 1e3 });
  }
  return [...totals.values()];
}

/** The sheet of a poste: the page of the plan one of its answers read. Null when no answer of the line is `answerId`. */
export function itemSheetSummary(line: Pick<ItemTableLine, "readings">, answerId: string, page: number): ItemSheetSummary | null {
  const reading = line.readings.find(({ answer }) => answer?.answerId === answerId);
  const answer = reading?.answer;
  if (!reading || !answer) return null;
  const onPage = answer.observations.filter((observation) => observation.page === page);
  return {
    // A contribution counts as its row now is, once reviewed (the table's own rule, `reviewedParts`): a length a member
    // corrected is said corrected, never as first read.
    counted: addByUnit(onPage.flatMap(({ role, row, quantity, unit }) => role !== "contribution" || row?.isExcluded ? []
      : [row ? { quantity: row.quantity, unit: row.unit } : { quantity, unit }])),
    alternatives: onPage.filter(({ role }) => role === "alternative").map(({ quantity, unit }) => ({ quantity, unit })),
    proposed: answer.outcome === "uncertain" ? answer.candidate : null,
    decision: reading.entry ? "entered" : reading.decision?.kind ?? "pending",
  };
}

const DECISIONS: Record<ItemSheetSummary["decision"], string> = {
  pending: "à décider", accepted: "acceptée", set_aside: "écartée", entered: "saisie",
};

const said = (parts: readonly ItemSheetQuantity[], between: string) =>
  parts.map(({ quantity, unit }) => formatItemQuantity(quantity, unit)).join(between);

/**
 * « 9 m · à décider »: what counts on the sheet, then the decision of its plan's reading. Two units stay two amounts;
 * a proposal is said as one; a sheet that holds neither says only its decision.
 */
export function describeSheetCounted(summary: ItemSheetSummary) {
  const amount = summary.counted.length > 0 ? said(summary.counted, " et ")
    : summary.proposed ? `${formatItemQuantity(summary.proposed.quantity, summary.proposed.unit)} en proposition` : null;
  const decision = DECISIONS[summary.decision];
  return amount ? `${amount} · ${decision}` : decision.charAt(0).toLocaleUpperCase("fr") + decision.slice(1);
}

/** « 9 m »: each other reading of objects already counted, never added to the proof counted; null without one. */
export function describeSheetAlternatives(summary: ItemSheetSummary) {
  return summary.alternatives.length > 0 ? said(summary.alternatives, ", ") : null;
}
