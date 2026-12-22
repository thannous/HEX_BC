import {
  MAX_CENTS,
  parseCurrencyToCents,
  roundHalfAwayFromZero,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import { parseQuantityInput } from "@/lib/estimates/editor-values";
import { normalizeDecimalInputText } from "@/lib/numeric-input/parsers";

export const formulaFields = [
  "quantity", "unit_price_ht_cents", "imposed_pu_ht_cents", "h_mo", "h_mo_atelier", "h_mo_chantier",
  "h_mo_per_unit", "h_mo_atelier_per_unit", "h_mo_chantier_per_unit",
] as const;
export type FormulaField = typeof formulaFields[number];

/** A cell entry the editor computes: it starts with « = ». */
export const isFormula = (text: string) => text.trimStart().startsWith("=");

type Fraction = { n: bigint; d: bigint };
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

function literal(token: string, currency: SupportedEstimateCurrency): Fraction | null {
  // Keep the editor's decimal and grouping conventions, including ambiguous dots.
  const normalized = currency === "EUR"
    ? normalizeDecimalInputText(token)
    : /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(token)
      ? token.replaceAll(",", "")
      : null;
  if (normalized === null) return null;
  const [whole, fraction = ""] = normalized.split(".");
  return { n: BigInt(whole + fraction), d: BigInt("1" + "0".repeat(fraction.length)) };
}

/** No code, functions, references or intermediate rounding. */
function formulaUnits(text: string, currency: SupportedEstimateCurrency, scale: number): number | null {
  // Bound the recursion and the size of exact operands, including on paste.
  if (!text.startsWith("=") || text.length > 256) return null;
  const tokens = text.slice(1).replaceAll("×", "*").replaceAll("÷", "/").replaceAll("−", "-")
    .match(/[\d.,'’ \u00a0\u202f]+|[\s\S]/gu)?.map((t) => t.trim()).filter(Boolean) ?? [];
  let index = 0;
  function take(symbol: string) {
    if (tokens[index] !== symbol) return false;
    index++;
    return true;
  }

  function factor(): Fraction | null {
    const negative = take("-");
    if (!negative) take("+");
    let value: Fraction | null;
    if (take("(")) {
      value = sum();
      if (!take(")")) return null;
    } else {
      const token = tokens[index++];
      if (!token || !/^[\d.,]/.test(token)) return null;
      value = literal(token, currency);
    }
    if (!value) return null;
    return { n: negative ? -value.n : value.n, d: take("%") ? value.d * HUNDRED : value.d };
  }

  function product(): Fraction | null {
    let left = factor();
    while (left && (tokens[index] === "*" || tokens[index] === "/")) {
      const op = tokens[index++];
      const right = factor();
      if (!right) return null;
      if (op === "*") {
        left = { n: left.n * right.n, d: left.d * right.d };
      } else {
        if (right.n === ZERO) return null;
        const n = left.n * right.d, d = left.d * right.n;
        left = d < ZERO ? { n: -n, d: -d } : { n, d };
      }
    }
    return left;
  }

  function sum(): Fraction | null {
    let left = product();
    while (left && (tokens[index] === "+" || tokens[index] === "-")) {
      const op = tokens[index++];
      const right = product();
      if (!right) return null;
      const a = left.n * right.d, b = right.n * left.d;
      left = { n: op === "+" ? a + b : a - b, d: left.d * right.d };
    }
    return left;
  }

  const result = sum();
  if (!result || index !== tokens.length || result.n < ZERO) return null;
  return Number(roundHalfAwayFromZero(result.n * BigInt(10 ** scale), result.d));
}

/** Same numeric(12,s) limits as the editor, including the rounded result. */
export function parseMeasureFormula(input: string, perUnit: boolean): number | null {
  const scale = perUnit ? 4 : 3;
  const units = formulaUnits(input.trim(), "EUR", scale);
  return units !== null && units < 1e12 ? units / 10 ** scale : null;
}

export const MEASURE_FORMULA_ERROR =
  "Calcul invalide. Utilisez des nombres et les opérateurs +, -, *, / ou %. Le résultat doit être positif ou nul.";

/** A quantity as typed or pasted in the grid: a plain number or a formula. */
export function parseQuantityEntry(text: string): number | null {
  return isFormula(text) ? parseMeasureFormula(text, false) : parseQuantityInput(text);
}

/** Only the calculated unit cost in cents enters the estimate's existing save/undo path. */
export function parsePurchasePriceCents(input: string, currency: SupportedEstimateCurrency): number | null {
  const text = input.trim();
  if (text === "") return 0;
  const cents = text.startsWith("=") ? formulaUnits(text, currency, 2) : parseCurrencyToCents(text, currency);
  return cents !== null && cents >= 0 && cents <= MAX_CENTS ? cents : null;
}

export const PURCHASE_PRICE_ERROR =
  "Prix invalide. Saisissez un montant positif ou nul, ou un calcul comme =48*2+15.";
