import { computeTsOutcome, DEFAULT_PARITY_SEED, generateParityCases, type ParityCase, type ParityOutcome } from "./parity-cases";
import { sha256Hex } from "./document-fingerprints-format";

/**
 * Reference of the engine 3 amounts on the 300 seeded estimates of parity-cases.ts (10 000 lines and more).
 *
 * The footer of each estimate is stored in clear. Its lines are stored as two rows of short digests, one per amount
 * and one per line: together they name the amount and the line that moved, in a tenth of the size of the values.
 * `engine:v3:parity` compares the same estimates with the SQL twin; this reference needs no database.
 */

export const CALCULATION_REFERENCE_PATH = "src/test/fixtures/engine-v3-calculation.json";

const LINE_DIGEST = 4;
const AMOUNT_DIGEST = 8;
export const ENGINE_BROKEN = "engine exception";
/** A change of rule moves most estimates; the first ones say which rule. */
const SHOWN_ESTIMATES = 12;

type CanonicalOutcome = {
  lines: Array<Record<string, string | number | null>>;
  totals: Record<string, string | number | null> & { tax_breakdown: Array<{ rate_bp: number; base_cents: number; tax_cents: number }> };
};
type EstimateReference =
  | { totals: Record<string, string | number | null>; taxes: Record<string, [base: number, tax: number]>; amounts: Record<string, string>; lines: string }
  | { refused: string };
export type CalculationReference = { seed: number; casesSha256: string; estimates: Record<string, EstimateReference> };

export function calculationCases(): ParityCase[] {
  return generateParityCases(DEFAULT_PARITY_SEED).filter((entry) => entry.family === "estimate");
}

const lineAmounts = (line: CanonicalOutcome["lines"][number]) => Object.keys(line).filter((key) => key !== "id");

export function referenceOf(outcome: ParityOutcome): EstimateReference {
  if ("error" in outcome) return { refused: outcome.error.code };
  const { lines, totals: { tax_breakdown: taxBreakdown, ...totals } } = outcome.ok as CanonicalOutcome;
  return {
    totals,
    taxes: Object.fromEntries(taxBreakdown.map((row) => [`${row.rate_bp} bp`, [row.base_cents, row.tax_cents]])),
    amounts: Object.fromEntries((lines[0] ? lineAmounts(lines[0]) : []).map((key) =>
      [key, sha256Hex(JSON.stringify(lines.map((line) => line[key]))).slice(0, AMOUNT_DIGEST)])),
    lines: lines.map((line) => sha256Hex(JSON.stringify(line)).slice(0, LINE_DIGEST)).join(""),
  };
}

export function buildCalculationReference(cases = calculationCases()): CalculationReference {
  return {
    seed: DEFAULT_PARITY_SEED,
    casesSha256: sha256Hex(JSON.stringify(cases.map((entry) => entry.text))),
    estimates: Object.fromEntries(cases.map((entry) => [entry.label, outcomeOf(entry)])),
  };
}

/** An engine that breaks on an estimate is a move of that estimate, not the end of the comparison. */
function outcomeOf(entry: ParityCase): EstimateReference {
  try {
    return referenceOf(computeTsOutcome(entry));
  } catch (error) {
    return { refused: `${ENGINE_BROKEN}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const list = (values: string[]) => `${values.slice(0, 8).join(", ")}${values.length > 8 ? ` and ${values.length - 8} more` : ""}`;

/** What moved in one estimate, amount by amount; null when nothing did. */
function describeMove(before: EstimateReference | undefined, after: EstimateReference): string | null {
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  if (!before) return "missing from the reference";
  if ("refused" in before || "refused" in after) {
    const outcome = (value: EstimateReference) => ("refused" in value ? `refused (${value.refused})` : "computed");
    return `${outcome(before)} -> ${outcome(after)}`;
  }
  const moves: string[] = [];
  for (const [part, prefix] of [["totals", ""], ["taxes", "VAT base and amount at "]] as const) {
    for (const key of new Set([...Object.keys(before[part]), ...Object.keys(after[part])])) {
      const [left, right] = [before[part][key], after[part][key]].map((value) => JSON.stringify(value) ?? "none");
      if (left !== right) moves.push(`${prefix}${key} ${left} -> ${right}`);
    }
  }
  const digests = (value: string) => value.match(new RegExp(`.{${LINE_DIGEST}}`, "g")) ?? [];
  const [left, right] = [digests(before.lines), digests(after.lines)];
  const lines = Array.from({ length: Math.max(left.length, right.length) }, (_, index) => index).filter((index) => left[index] !== right[index]);
  const amounts = Object.keys({ ...before.amounts, ...after.amounts }).filter((key) => before.amounts[key] !== after.amounts[key]);
  // The digest of a line includes its id: with every amount in place, the id or the order moved.
  if (amounts.length > 0 || lines.length > 0) {
    moves.push(`${amounts.join(", ") || "id or order"} on line ${list(lines.map((index) => String(index + 1)))}`);
  }
  return moves.join("; ");
}

/** One readable sentence per estimate that moved; empty when the engine gives the recorded amounts. */
export function compareCalculationReference(before: CalculationReference, after: CalculationReference): string[] {
  if (before.seed !== after.seed || before.casesSha256 !== after.casesSha256) {
    return ["The seeded estimates of parity-cases.ts changed, not necessarily the engine: record the reference again on an unchanged engine."];
  }
  const moves = Object.entries(after.estimates).flatMap(([label, estimate]) => {
    const move = describeMove(before.estimates[label], estimate);
    return move === null ? [] : [`${label}: ${move}`];
  });
  return moves.length > SHOWN_ESTIMATES
    ? [...moves.slice(0, SHOWN_ESTIMATES), `${moves.length} estimates moved in all`]
    : moves;
}
