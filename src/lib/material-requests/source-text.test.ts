import { describe, expect, it } from "vitest";

import { materialRequestLineInputSchema, type MaterialRequestLineInput } from "./contracts";
import { splitSourceText } from "./source-text";
import corpus from "./source-text.corpus.json";
import { cpuNow } from "@/test/cpu-time.test-utils";

/**
 * Failure modes, written before the code (TI-690). The messages are fictional, in the shapes technicians
 * really write them:
 *  1. an article of the message is lost: a line is dropped, or two articles written on one line with
 *     " - " between them come out as one;
 *  2. the technician's words are rewritten: `original_text` is not the chunk as it was pasted;
 *  3. a size is read as a quantity ("15/21", "DN 20", "110 x 60") or a quantity as a size, so the office
 *     orders 15 valves instead of 80;
 *  4. a quantity written after the article ("x 200", "- 40 pièces", "36 ml") is missed, or its dash is taken
 *     for a second article;
 *  5. the pre-reading decides: it sets a material ("Tous les raccords en inox"), validates, or invents a
 *     type for a greeting or an instruction;
 *  6. a draft it returns is refused by the API contract (quantity out of bounds, over-long text);
 *  7. a pasted message freezes the screen: a pattern that backtracks on a long run of spaces, digits or
 *     dashes takes seconds on the 20,000 characters a message may hold (measured: 27 s on "ref" followed
 *     by 5,000 spaces, before the rewrite);
 *  8. "1.000 colliers" or "1 000 vis" is read as one piece, or as a thousand without anyone being told
 *     the figure needs a look;
 *  9. a tube, a hose, a duct or a cable asked without a unit is proposed in pieces, so the missing-unit
 *     alert never shows and 12 lengths are ordered where 12 metres were meant;
 * 10. articles written on one line with a comma or a semicolon between them ("50 coudes DN50, 10 manchons
 *     DN15", as SMS are written) come out as one wrong line, or a comma inside an article ("2,5 ml", "robinet,
 *     laiton") cuts it in two (TI-691, the owner's walk of 2026-11-14);
 * 11. two articles the splitter does not cut ("10 coudes et 5 manchons", "DN50,10 manchons") come out as one
 *     line that looks right: its quantity must be flagged for a look at the original.
 *
 * The proposal keeps uncertain quantities and wording for review. A missing unit for a product
 * ordered by length, a localized instruction or an unclear designation is left to the operator.
 */

type Draft = MaterialRequestLineInput;

describe("splitSourceText", () => {
  it.each<[string, string, Draft[]]>([
    [
      "leading quantity and a fraction size, m/f left in the type",
      "60 robinet d'arrêt m/f chromé 20/27",
      [{ original_text: "60 robinet d'arrêt m/f chromé 20/27", quantity: 60, unit: "u", dimension: "20/27", product_type: "robinet d'arrêt m/f chromé" }],
    ],
    [
      "quantity after a dash is not a second article; a bare number is not a size",
      "té 32 90° - 25 pièces",
      [{ original_text: "té 32 90° - 25 pièces", quantity: 25, unit: "u", product_type: "té 32 90°" }],
    ],
    [
      "metres written after a dash",
      "Tuyau DN 32 - 48 ml",
      [{ original_text: "Tuyau DN 32 - 48 ml", quantity: 48, unit: "ml", dimension: "DN 32", product_type: "Tuyau" }],
    ],
    [
      "a reference and a quantity note after spaced dashes stay with the articles",
      "6 ml tube cuivre Ø22 – réf. DEMO-CU22-ML\nCoudes cuivre Ø22 – quantité à confirmer",
      [
        { original_text: "6 ml tube cuivre Ø22 – réf. DEMO-CU22-ML", quantity: 6, unit: "ml", dimension: "Ø 22", reference: "DEMO-CU22-ML", product_type: "tube", material: "Cuivre" },
        { original_text: "Coudes cuivre Ø22 – quantité à confirmer", dimension: "Ø 22", product_type: "Coudes", material: "Cuivre", quantity_doubtful: true },
      ],
    ],
    [
      "a dashed segment with a reference and its own quantity keeps that quantity",
      "6 coudes DN 32 - réf. ABC12 x 25",
      [
        { original_text: "6 coudes DN 32", quantity: 6, unit: "u", dimension: "DN 32", product_type: "coudes" },
        { original_text: "réf. ABC12 x 25", quantity: 25, unit: "u", reference: "ABC12" },
      ],
    ],
    [
      "a quantity flagged by the technician remains doubtful between real articles",
      "4 coudes DN 32 - quantité à vérifier - 2 vannes DN 20",
      [
        { original_text: "4 coudes DN 32 - quantité à vérifier", quantity: 4, quantity_doubtful: true, unit: "u", dimension: "DN 32", product_type: "coudes" },
        { original_text: "2 vannes DN 20", quantity: 2, unit: "u", dimension: "DN 20", product_type: "vannes" },
      ],
    ],
    [
      "reference and trailing multiplier",
      "tige filetée M8 ref = 700123 x 150",
      [{ original_text: "tige filetée M8 ref = 700123 x 150", quantity: 150, unit: "u", dimension: "M8", reference: "700123", product_type: "tige filetée" }],
    ],
    [
      "several articles on one line, after an instruction that is kept unread",
      "À prendre au comptoir Y - 12 manchons Dn 80 - 6 réductions Dn 40",
      [
        { original_text: "À prendre au comptoir Y" },
        { original_text: "12 manchons Dn 80", quantity: 12, unit: "u", dimension: "DN 80", product_type: "manchons" },
        { original_text: "6 réductions Dn 40", quantity: 6, unit: "u", dimension: "DN 40", product_type: "réductions" },
      ],
    ],
    [
      "a sentence about the whole sheet sets no material and no type",
      "Toute la visserie en laiton",
      [{ original_text: "Toute la visserie en laiton" }],
    ],
    [
      "a greeting is kept as it is",
      "Bonjour, voici ce qu'il me faut pour jeudi :",
      [{ original_text: "Bonjour, voici ce qu'il me faut pour jeudi :" }],
    ],
    [
      "a diameter in words becomes Ø",
      "12 colliers diamètre 35",
      [{ original_text: "12 colliers diamètre 35", quantity: 12, unit: "u", dimension: "Ø 35", product_type: "colliers" }],
    ],
    [
      "Ø sign, compact DN and a decimal length without a dash",
      "gaine Ø125 2,5 ml",
      [{ original_text: "gaine Ø125 2,5 ml", quantity: 2.5, unit: "ml", dimension: "Ø 125", product_type: "gaine" }],
    ],
    [
      "a size without quantity still proposes the size and the type",
      "manchon DN32",
      [{ original_text: "manchon DN32", dimension: "DN 32", product_type: "manchon" }],
    ],
    [
      "a size in two figures is neither a quantity nor a size",
      "goulotte 110 x 60",
      [{ original_text: "goulotte 110 x 60" }],
    ],
    [
      "a fraction at the start is a size, never the quantity",
      "15/21 mamelon laiton x 6",
      [{ original_text: "15/21 mamelon laiton x 6", quantity: 6, unit: "u", dimension: "15/21", product_type: "mamelon", material: "Laiton" }],
    ],
    [
      "a leading multiplier",
      "3 x té égal DN 40",
      [{ original_text: "3 x té égal DN 40", quantity: 3, unit: "u", dimension: "DN 40", product_type: "té égal" }],
    ],
    [
      "a bullet is not a separator",
      "- 6 purgeurs 15/21",
      [{ original_text: "- 6 purgeurs 15/21", quantity: 6, unit: "u", dimension: "15/21", product_type: "purgeurs" }],
    ],
    [
      "a dot as thousands separator is a thousand, to be checked",
      "1.000 colliers",
      [{ original_text: "1.000 colliers", quantity: 1000, quantity_doubtful: true, unit: "u", product_type: "colliers" }],
    ],
    [
      "a space as thousands separator is a thousand, to be checked",
      "1 000 vis",
      [{ original_text: "1 000 vis", quantity: 1000, quantity_doubtful: true, unit: "u", product_type: "vis" }],
    ],
    [
      "thousands after a multiplier and after a dash",
      "rondelles M8 x 2 000",
      [{ original_text: "rondelles M8 x 2 000", quantity: 2000, quantity_doubtful: true, unit: "u", dimension: "M8", product_type: "rondelles" }],
    ],
    [
      "a decimal comma stays a decimal",
      "1,5 ml gaine Ø 20",
      [{ original_text: "1,5 ml gaine Ø 20", quantity: 1.5, unit: "ml", dimension: "Ø 20", product_type: "gaine" }],
    ],
    [
      "tubes asked without a unit get none: pieces or metres is for the operator to say",
      "12 tubes cuivre 14/16",
      [{ original_text: "12 tubes cuivre 14/16", quantity: 12, dimension: "14/16", product_type: "tubes", material: "Cuivre" }],
    ],
    [
      "a duct without a unit gets none, whatever the form of the quantity",
      "gaine annelée Ø 20 x 50",
      [{ original_text: "gaine annelée Ø 20 x 50", quantity: 50, dimension: "Ø 20", product_type: "gaine annelée" }],
    ],
    [
      "a cable without a unit gets none",
      "100 câble souple",
      [{ original_text: "100 câble souple", quantity: 100, product_type: "câble souple" }],
    ],
    [
      "a hose counted in pieces keeps its pieces",
      "tuyau flexible DN 16 - 25 pièces",
      [{ original_text: "tuyau flexible DN 16 - 25 pièces", quantity: 25, unit: "u", dimension: "DN 16", product_type: "tuyau flexible" }],
    ],
    [
      "a word that only starts like tube is counted in pieces",
      "8 tubulures DN 50",
      [{ original_text: "8 tubulures DN 50", quantity: 8, unit: "u", dimension: "DN 50", product_type: "tubulures" }],
    ],
    [
      "an unusable quantity is left to the operator",
      "0 bouchon DN 15",
      [{ original_text: "0 bouchon DN 15", dimension: "DN 15", product_type: "0 bouchon" }],
    ],
    [
      "articles separated by commas, as an SMS writes them, a trailing comma kept in the words",
      "50 coudes DN50, 10 manchons DN15,",
      [
        { original_text: "50 coudes DN50", quantity: 50, unit: "u", dimension: "DN 50", product_type: "coudes" },
        { original_text: "10 manchons DN15,", quantity: 10, unit: "u", dimension: "DN 15", product_type: "manchons" },
      ],
    ],
    [
      "articles separated by semicolons, with or without a space",
      "12 manchons Dn 80; 6 réductions Dn 40;4 bouchons Dn 40",
      [
        { original_text: "12 manchons Dn 80", quantity: 12, unit: "u", dimension: "DN 80", product_type: "manchons" },
        { original_text: "6 réductions Dn 40", quantity: 6, unit: "u", dimension: "DN 40", product_type: "réductions" },
        { original_text: "4 bouchons Dn 40", quantity: 4, unit: "u", dimension: "DN 40", product_type: "bouchons" },
      ],
    ],
    [
      "dashes and commas on the same line",
      "À prendre au comptoir Y - 12 manchons Dn 80, 6 réductions Dn 40",
      [
        { original_text: "À prendre au comptoir Y" },
        { original_text: "12 manchons Dn 80", quantity: 12, unit: "u", dimension: "DN 80", product_type: "manchons" },
        { original_text: "6 réductions Dn 40", quantity: 6, unit: "u", dimension: "DN 40", product_type: "réductions" },
      ],
    ],
    [
      "a quantity alone after a comma belongs to the article before it",
      "coude 90° DN 32, 25 pièces",
      [{ original_text: "coude 90° DN 32, 25 pièces", quantity: 25, unit: "u", dimension: "DN 32", product_type: "coude 90°" }],
    ],
    [
      "a decimal comma is not a separator, before or after a cut",
      "2,5 ml gaine Ø 20, 4 colliers Ø 20",
      [
        { original_text: "2,5 ml gaine Ø 20", quantity: 2.5, unit: "ml", dimension: "Ø 20", product_type: "gaine" },
        { original_text: "4 colliers Ø 20", quantity: 4, unit: "u", dimension: "Ø 20", product_type: "colliers" },
      ],
    ],
    [
      "a comma that is not followed by a quantity stays inside the article",
      "robinet d'arrêt, laiton, 20/27",
      [{ original_text: "robinet d'arrêt, laiton, 20/27", dimension: "20/27", product_type: "robinet d'arrêt", material: "Laiton" }],
    ],
    [
      "a size after a comma is not a quantity, and no space is left before the comma",
      "té égal DN 32, 15/21 mamelon",
      [{ original_text: "té égal DN 32, 15/21 mamelon", dimension: "DN 32", product_type: "té égal, 15/21 mamelon" }],
    ],
    [
      "a thousand before a comma, and a size in millimetres after one",
      "1 000 vis, 200 rondelles M8, 6 mm",
      [
        { original_text: "1 000 vis", quantity: 1000, quantity_doubtful: true, unit: "u", product_type: "vis" },
        { original_text: "200 rondelles M8, 6 mm", quantity: 200, unit: "u", dimension: "M8", product_type: "rondelles, 6 mm" },
      ],
    ],
    [
      "a comma between two figures is not cut, and the second article flags the quantity",
      "50 coudes DN50,10 manchons DN15",
      [{
        original_text: "50 coudes DN50,10 manchons DN15", quantity: 50, quantity_doubtful: true, unit: "u", dimension: "DN 50",
        product_type: "coudes,10 manchons DN15",
      }],
    ],
    [
      "two articles joined by « et » are not cut: the quantity is flagged",
      "10 coudes DN 50 et 5 manchons",
      [{ original_text: "10 coudes DN 50 et 5 manchons", quantity: 10, quantity_doubtful: true, unit: "u", dimension: "DN 50", product_type: "coudes et 5 manchons" }],
    ],
    [
      "two articles joined by « + » retain their own quantities",
      "4 brides DN 80 + 8 joints",
      [
        { original_text: "4 brides DN 80", quantity: 4, unit: "u", dimension: "DN 80", product_type: "brides" },
        { original_text: "8 joints", quantity: 8, unit: "u", product_type: "joints" },
      ],
    ],
    [
      "a quantity before a dotted reference stays the quantity, never a size (the owner's walk of 2026-11-14)",
      "50 coudes réf. C45.FPH.50",
      [{ original_text: "50 coudes réf. C45.FPH.50", quantity: 50, unit: "u", reference: "C45.FPH.50", product_type: "coudes" }],
    ],
    [
      "a size in two figures after a comma is not an article (review of the first comma cut)",
      "vis agglo, 6 x 40, 200 pièces",
      [{ original_text: "vis agglo, 6 x 40, 200 pièces", quantity: 200, unit: "u", product_type: "vis agglo, 6 x 40" }],
    ],
    [
      "a size in two figures after a comma, with no quantity, stays one article",
      "cheville, 8 x 50",
      [{ original_text: "cheville, 8 x 50" }],
    ],
    [
      "a trailing comma after a quantity alone keeps it with its article",
      "coude 90° DN 32, 25 pièces,",
      [{ original_text: "coude 90° DN 32, 25 pièces,", quantity: 25, unit: "u", dimension: "DN 32", product_type: "coude 90°" }],
    ],
    [
      "two angles joined by « et » are not a second article",
      "6 coudes cuivre 90 et 45",
      [{ original_text: "6 coudes cuivre 90 et 45", quantity: 6, unit: "u", product_type: "coudes 90 et 45", material: "Cuivre" }],
    ],
  ])("%s", (_label, text, expected) => {
    expect(splitSourceText(text)).toStrictEqual(expected);
  });

  it("returns one draft per non-empty line, in order, across blank lines and Windows line ends", () => {
    const drafts = splitSourceText("Bonjour\r\n\r\n   \n60 robinet 20/27\n\n  Tuyau DN 32 - 48 ml  \n");
    expect(drafts.map((draft) => draft.original_text)).toStrictEqual(["Bonjour", "60 robinet 20/27", "Tuyau DN 32 - 48 ml"]);
  });

  it("returns nothing for an empty or blank message", () => {
    expect(splitSourceText("")).toStrictEqual([]);
    expect(splitSourceText(" \n\t\n")).toStrictEqual([]);
  });

  it("keeps a vague common instruction separate and never validates a proposed line", () => {
    const drafts = splitSourceText("Tout en inox 316L\n10 coudes inox DN 20\n4 brides acier galva Dn 50 - validé");
    expect(drafts).toStrictEqual([
      { original_text: "Tout en inox 316L" },
      { original_text: "10 coudes inox DN 20", quantity: 10, unit: "u", dimension: "DN 20", product_type: "coudes", material: "Inox" },
      { original_text: "4 brides acier galva Dn 50", quantity: 4, unit: "u", dimension: "DN 50", product_type: "brides", material: "Acier", material_precision: "galva" },
      { original_text: "validé" },
    ]);
  });

  it("only returns drafts the API accepts", () => {
    const long = `25 ${"raccord ".repeat(90)}DN 20`;
    const drafts = splitSourceText(["60 robinet 20/27", "2000000 rondelles M8", "1,23456 ml tube DN 20", long, "9 999 999 vis"].join("\n"));
    for (const draft of drafts) {
      expect(materialRequestLineInputSchema.safeParse(draft).success).toBe(true);
    }
    expect(drafts[1].quantity).toBeUndefined();
    expect(drafts[2].quantity).toBeUndefined();
    expect(drafts[3].original_text).toHaveLength(500);
    expect(drafts[3].quantity).toBe(25);
    expect(drafts[4]).toStrictEqual({ original_text: "9 999 999 vis" });
  });

  // A linear pass over 20,000 characters takes a few milliseconds. The bound is one second: far above
  // that even on a loaded runner, and far below the 27 s a backtracking pattern took on a quarter of it.
  it.each<[string, string]>([
    ["ref and a run of spaces", `ref${" ".repeat(19_990)}!`],
    ["many refs, each before a run of spaces", `ref${" ".repeat(196)}!`.repeat(100)],
    ["a run of spaces between two words", `vanne${" ".repeat(19_980)}laiton`],
    ["spaces before a dash that separates nothing", `${" ".repeat(9_990)}x-${" ".repeat(9_990)}y`],
    ["repeated dash separators", " - ".repeat(6_666)],
    ["a run of dashes", `coude ${"-".repeat(19_980)} 4`],
    ["a run of digits", "9".repeat(20_000)],
    ["a run of digits after a multiplier", `vis x ${"9".repeat(19_990)}!`],
    ["groups of three digits", `${"123 ".repeat(4_999)}vis`],
    ["dotted groups of three digits", `${"123.".repeat(4_999)}vis`],
    ["DN and a run of spaces", `DN${" ".repeat(19_990)}x`],
    ["a diameter and a run of spaces", `diamètre${" ".repeat(19_980)}x`],
    ["commas and colons", `${",;:=".repeat(4_990)} coude DN 20`],
    ["twenty thousand one-character lines", "1\n".repeat(10_000)],
    ["a run of commas", ",".repeat(20_000)],
    ["commas each before a quantity", ", 1 x".repeat(4_000)],
    ["commas between figures", "9,".repeat(10_000)],
    ["semicolons before groups of three digits", "; 123 123".repeat(2_222)],
    ["commas before a long run of digits", `vis, ${"9".repeat(9_990)}, ${"9".repeat(9_990)} x`],
    ["« et » before figures", " et 1".repeat(4_000)],
  ])("stays fast on %s", (_label, text) => {
    expect(text.length).toBeLessThanOrEqual(20_000);
    const started = cpuNow();
    const drafts = splitSourceText(text);
    expect(cpuNow() - started).toBeLessThan(1_000);
    expect(Array.isArray(drafts)).toBe(true);
  });
});

describe("material request paste corpus (TI-740)", () => {
  it.each(corpus)("reads $input", ({ input, lines }) => {
    const proposed = splitSourceText(input);
    expect(proposed.map(({ original_text, ...fields }) => {
      expect(original_text).toBeTruthy();
      return fields;
    })).toStrictEqual(lines);
  });

  it("keeps the readings when the needs are reordered or separated by a line break", () => {
    const first = "6 tés inox 304L Ø22/18";
    const second = "2 tubes inox 304L Ø42 de 6 m";
    const expected = [
      { original_text: first, product_type: "tés", quantity: 6, unit: "u", material: "Inox 304L", dimension: "Ø 22/18" },
      { original_text: second, product_type: "tubes de 6 m", quantity: 2, unit: "u", material: "Inox 304L", dimension: "Ø 42" },
    ];
    expect(splitSourceText(first + " + " + second)).toEqual(expected);
    expect(splitSourceText(first + "\n" + second)).toEqual(expected);
    expect(splitSourceText(second + "\n" + first)).toEqual([...expected].reverse());
  });

  it("leaves alternate counts, sizes and materials open", () => {
    expect(splitSourceText("2 pcs ou 3 pcs coudes DN20 inox")).toEqual([{
      original_text: "2 pcs ou 3 pcs coudes DN20 inox", product_type: "coudes",
      material: "Inox", dimension: "DN 20", quantity_doubtful: true,
    }]);
    expect(splitSourceText("3 coudes DN20 ou 25 inox")).toEqual([{
      original_text: "3 coudes DN20 ou 25 inox", product_type: "coudes",
      material: "Inox", quantity: 3, unit: "u", quantity_doubtful: true,
    }]);
    const [option, shared] = splitSourceText("4 coudes cuivre ou PVC DN20\n5 tés DN10\nMatière pour toutes les lignes : inox");
    expect(option.material).toBeUndefined();
    expect(shared.material).toBe("Inox");
  });

  it("keeps complete alternatives undecided and preserves reduction sizes", () => {
    for (const separator of [" ou ", " / "]) {
      const original_text = "2 coudes DN20 inox" + separator + "3 coudes DN25 cuivre";
      expect(splitSourceText(original_text)).toEqual([{ original_text, quantity_doubtful: true }]);
    }
    for (const separator of [" ou ", "/"]) {
      const original_text = "3 coudes DN20 inox 304L" + separator + "316L";
      expect(splitSourceText(original_text)).toEqual([{ original_text, quantity_doubtful: true }]);
    }
    expect(splitSourceText("3 tés DN20/15 inox réf. R/123")).toMatchObject([{
      quantity: 3, product_type: "tés", dimension: "DN 20/15", material: "Inox", reference: "R/123",
    }]);
  });

  it.each([
    "3 coudes DN20 cuivre/PVC",
    "2 coudes DN20 inox/3 coudes DN25 cuivre",
  ])("leaves a compact slash-separated choice unresolved: %s", (original_text) => {
    expect(splitSourceText(original_text)).toEqual([{ original_text, quantity_doubtful: true }]);
  });

  it("reads a common precision only when the text applies it to every line", () => {
    const proposed = splitSourceText("5 coudes DN20\n3 raccords cuivre DN10\nMatière pour toutes les lignes : inox 316L, serti");
    expect(proposed).toEqual([
      { original_text: "5 coudes DN20", product_type: "coudes", quantity: 5, unit: "u", dimension: "DN 20", material: "Inox 316L", material_precision: "serti" },
      { original_text: "3 raccords cuivre DN10", product_type: "raccords", quantity: 3, unit: "u", dimension: "DN 10", material: "Cuivre" },
    ]);
    const unclear = splitSourceText("5 coudes DN20\n3 raccords DN10\nSerti si nécessaire");
    expect(unclear.map((line) => line.material_precision)).toEqual([undefined, undefined, undefined]);
  });
});
