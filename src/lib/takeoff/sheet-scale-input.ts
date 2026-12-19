import { formatDecimalInput, parseDecimalInput } from "@/lib/numeric-input/parsers";

/** The largest denominator a sheet's scale takes (1/100 000). */
export const SHEET_SCALE_DENOMINATOR_MAX = 100000;

/** What to type, said with a refused ratio. */
export const SHEET_SCALE_INPUT_HINT = "saisissez le dénominateur seul, par exemple 100 pour 1/100 ou 2500 pour 1/2500.";

// « 2,500 » is 2,5 in French and 2 500 in English.
const AMBIGUOUS_THOUSANDS = /^\d{1,3},\d{3}$/;

/**
 * A retained denominator as the field shows it. Three decimals get a fourth (« 100,1250 »): « 100,125 » is refused
 * as typed, and a sheet shown that way would stop the whole batch from being retained again.
 */
export function formatSheetScaleDenominator(value: number | null | undefined): string {
  const text = formatDecimalInput(value);
  return AMBIGUOUS_THOUSANDS.test(text) ? `${text}0` : text;
}

/** A retained scale as a ratio: « 1/100 ». */
export function formatSheetScaleRatio(denominator: number): string {
  return "1/" + formatSheetScaleDenominator(denominator);
}

/**
 * The denominator of a sheet's scale as a member types it: the denominator alone (« 100 », « 100,7 ») or the ratio as
 * the title block prints it (« 1/100 », « 1:100 », « 1/100e », « 1/100ème »). Null for anything else, never a guess:
 * a native number input dropped the « / » as it was typed, and « 1/100 » was retained as 1/1100.
 */
export function sheetScaleDenominator(text: string): number | null {
  const trimmed = text.trim();
  // The ordinal of « 1/100e » belongs to a ratio: « 100e » alone is not one.
  const ratio = /^1\s*[/:]\s*(.+?)\s*(?:e|è|ème|eme)?$/i.exec(trimmed);
  const typed = ratio ? ratio[1] : trimmed;
  // Digits and their separators only: the grammar of parseDecimalInput also takes a sign.
  if (!/^\d/.test(typed)) return null;
  // Refused, as parseDecimalInput refuses « 2.500 » (D11).
  if (AMBIGUOUS_THOUSANDS.test(typed)) return null;
  const denominator = parseDecimalInput(typed);
  return denominator !== null && denominator > 0 && denominator <= SHEET_SCALE_DENOMINATOR_MAX ? denominator : null;
}
