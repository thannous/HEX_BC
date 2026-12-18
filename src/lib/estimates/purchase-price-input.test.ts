import { describe, expect, it } from "vitest";
import { MAX_CENTS } from "@/lib/money";
import { parseMeasureFormula, parsePurchasePriceCents } from "./purchase-price-input";

describe("Quantité et main-d’œuvre", () => {
  it("arrondit uniquement le résultat à la précision de la colonne", () => {
    expect(parseMeasureFormula("=0,27+0,2", true)).toBe(0.47);
    expect(parseMeasureFormula("=2/3", true)).toBe(0.6667);
    expect(parseMeasureFormula("=2/3", false)).toBe(0.667);
    expect(parseMeasureFormula("=1/3*3", false)).toBe(1);
    expect(parseMeasureFormula("=1/20000", true)).toBe(0.0001);
    expect(parseMeasureFormula("=999999999,9995", false)).toBeNull();
    expect(parseMeasureFormula("=99999999,99995", true)).toBeNull();
  });

  it.each(["=10/0", "=0-0,00001", "=1+(", "=A1*3", "=2**3", "=1e8", "=" + "1".repeat(257)])(
    "refuse le calcul %s", (input) => {
      expect(parseMeasureFormula(input, false)).toBeNull();
      expect(parseMeasureFormula(input, true)).toBeNull();
    },
  );
});

describe("PR FO", () => {
  it.each([
    ["=48*20*3+165", 304500],
    ["= (48 + 2,50) × 3", 15150],
    ["=12.5+3*4", 2450],
    ["=1 200,99 - 100", 110099],
    ["=100*(1-7%)", 9300],
    ["=1/3*3", 100],
    ["=1,005", 101],
    ["=1/200", 1],
    ["=10 - 3 - 2", 500],
    ["=6 ÷ 2 / 3", 100],
    ["=-2 / (-4)", 50],
    ["=3-3", 0],
    ["=21474836,47", MAX_CENTS],
    ["12,50 €", 1250],
    ["", 0],
  ] as const)("calcule %s en centimes", (input, expected) => {
    expect(parsePurchasePriceCents(input, "EUR")).toBe(expected);
  });

  it.each([
    "=", "=()", "=15+", "=3/(2-2)", "=1/0", "=3*(2+1", "=2)3", "=2(4)", "=1 2",
    "=1,2,3", "=1.250", "=12,,", "=2%%", "=-0,001", "=21474836,475", "=A1*2",
    "=SUM(1,2)", "=alert(1)", "=1;2", "=3**2", "=1e4", "=1+1" + "+1".repeat(150),
    "1,005", "10+2", "-1", "21474836,48",
  ])("refuse %s sans retenir de résultat partiel", (input) => {
    expect(parsePurchasePriceCents(input, "EUR")).toBeNull();
  });

  it.each(["USD", "GBP"] as const)("respecte la devise %s", (currency) => {
    expect(parsePurchasePriceCents("=1,000.50/2", currency)).toBe(50025);
    expect(parsePurchasePriceCents("=12,50*2", currency)).toBeNull();
    expect(parsePurchasePriceCents("12.50", currency)).toBe(1250);
  });
});
