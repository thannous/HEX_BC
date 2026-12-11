import { describe, expect, it } from "vitest";

import {
  CostingWorkbookFormatError,
  inspectCostingWorkbookColumns,
  readCostingWorkbookRows,
  workbookReferenceKey,
} from "./costing-workbook";

/**
 * Failure modes, written before the code (TI-690, lot 1: the office's costing workbook becomes catalogue
 * drafts). Every row is invented, in the shape of the workbook's « All_data » sheet.
 *  1. A section row (« Rub ») or a row without reference or wording becomes an article.
 *  2. A sheet of another shape is read anyway (wrong columns become wrong fields) instead of refused in
 *     words; moved columns or an extra title row break the reading.
 *  3. The type of article keeps the details written after a dash (« Bouchon mâle – fonte malléable »), or a
 *     short wording loses its type.
 *  4. The designation, which becomes the text of a request line once linked, drops the material or the
 *     size, or repeats one already in the wording, or says « Divers ».
 *  5. The supply type, which sets the FO provision of an estimate line (1,03 for tubes and insulation), is
 *     guessed wrongly: a stainless tube read as a fitting, a valve as a fitting, a pipe collar as a fitting,
 *     insulation as anything but insulation; or an article the workbook does not classify gets a guess other
 *     than « divers ».
 *  6. A price in euros is read wrongly (5,44 € must be 544 cents), an empty price stops the row, or a
 *     negative or unreadable price is imported instead of reported.
 *  7. The reliability mark (0 to 10) is lost, invented when empty, or kept out of range.
 *  8. A unit written « U », « pc » or « pcs » is not the catalogue's « u »; an empty unit is not reported.
 *  9. Supplier references: a placeholder supplier (« 1 », « 2 ») or a reference without supplier is kept, a
 *     non-web address is kept as a link, the same reference is listed twice.
 * 10. The grade of a stainless material (« Inox 316L serti ») is not kept as the article's grade.
 * 11. The same reference twice in the workbook gives two articles.
 * 12. An article already in the catalogue under a prefixed reference (« DB_<sheet>__ID », from an earlier
 *     import) is not recognised as the same article.
 * 13. (measured on the real workbook) a placeholder « - » or « / » in the size columns is written into the
 *     article's dimensions.
 * 14. (review) A price cell holding a number with more than two decimals, as a formula leaves it (12.345,
 *     3491.8000000000002), is reported unreadable and imported at 0 € instead of rounded to the cent as the
 *     application's other spreadsheet imports read a native number.
 * 15. (review) A price beyond what the catalogue's integer cents hold (2 147 483 647) is imported: the database
 *     refuses it, and with it the whole chunk of drafts at every run.
 * 16. (review) A reference longer than 255 characters is cut: two such references sharing their first 255
 *     characters then collide in the catalogue at every run.
 * 17. (review) The supply type, which sets the estimate's FO provision once the draft is validated (1,03 for
 *     tubes and insulation, 1,01 otherwise), is « divers » for a tube outside the material families or for an
 *     unclassified article whose material says insulation, support or valves; a tube of the insulation,
 *     support or valve families leaves its family; a fitting of a material family, or a consumable (a tube
 *     of sealant), is taken for a tube.
 * 18. (review) Two articles that differ only by their precision (two reduced tees 28x22x28 and 28x18x28)
 *     read the same designation, so the office cannot tell them apart in a request.
 * 19. (review) The type of article keeps the details written after a spaced hyphen (« Mise en place -
 *     élément »), or a hyphen inside a word (« T-Rex ») cuts it.
 * 20. (the browser sends an error cell as its displayed text) A spreadsheet error value (« #N/A », « #REF! »,
 *     « #VALEUR! »…) becomes a reference, a designation, a material, a size, a unit or a family; an error in a
 *     secondary column is dropped without a word; a reference or a precision that merely starts with « # » is
 *     taken for an error.
 * 21. (TI-711, measured on the reader) A renamed optional header (« PR FO » for « PR. FO ») imports every article
 *     at 0 € without a word: the screen has nothing to show the office which column is missing, which header of
 *     the sheet is not read, nor where the header row is.
 * 22. (TI-711) Free text in a supplier reference column is proposed as a product code: a price source written
 *     without « n° » (« Devis 70102 », « voir devis », « Tarif 2025 »), a word that says there is no code
 *     (« idem », « N/C ») or a mark (« ? », « - »). A real code that starts like one (« DEVIS-DN40 »,
 *     « DOC 42 », « BL 20x30 ») must stay a code.
 * 23. (TI-711) A draft takes a default (« u » without unit, « divers » without classification) that the screen
 *     cannot tell from a value the workbook gives.
 * 24. (audit) A short size or precision is taken for « already said » because its characters appear inside another
 *     word of the designation (« 90 » in « 90° », « 4 » in « 304L », « M » in « Mamelon »): the size is lost, and
 *     two articles that differ by their precision read the same designation. A size written with other spaces
 *     (« DN 50 » for « DN50 ») is still said once.
 * 25. (review) A size the wording already gives is said twice because it is glued to its neighbour there: between
 *     quotes (« «DN25» »), joined to another part (« DN50/PN16 », « PVC-U », « L=6m ») or to its prefix or unit
 *     (« Ø16 », « DN50 », « ép.30 », « 2,5mm » for a bare « 16 », « 50 », « 30 », « 2,5 »). A bare number next to
 *     anything else (« PN16 », « L=6m », « 28x22x28 », « 1/2" ») is repeated rather than lost: it may be another size.
 * 26. (review) A different size counts as already said because a decimal or a fraction of the part or of the wording
 *     is cut at its dot or its bar (« 2.0 mm » read « 2 », « 0 mm » after « 20 mm »; « 3/4 pouce » saying « 4 pouce »):
 *     the thickness is lost. An inch mark typed after a space (« 2 " ») is thrown away with its size. In doubt a part
 *     is repeated, never lost.
 * 27. (review) A signed size counts as said by the same number without its sign, or the reverse (« -0.5 mm » after
 *     « 0.5 mm », « 20°C » after « -20°C »): the minus that opens a number is taken for a joint between two words.
 * 28. (review) The same family once more, a decimal written without its zero (« .5 mm » after « 5 mm »): whatever
 *     the words and their joints do, a part must never count as said when one of its numbers is not in the text
 *     as it is written, sign, decimal mark and fraction bar included. Proved on generated wordings, not case by case.
 * 29. (kits, lot 0) The article's laying values are lost (« h MO », « Type MO », « K FO », « K MO »), an empty one is
 *     invented (0 hours, a K of 1), the hours per unit are rounded to an ouvrage line's three decimals, or an
 *     unreadable one is imported without a word.
 */

const HEADERS = [
  "Fiabilité (/10)", "ID", "Matériau", "Dimension", "Caractéristique", "Précision", "norme", "Qté", "Unité",
  "PR. FO", "Type FO", "K FO", "h MO", "Type MO", "K MO", "Commentaire", "h / \"", "soudure (\")",
  "F1_nom", "F1_prix", "F1_ref", "F1_URL", "F2_nom", "F2_prix", "F2_ref", "F2_URL",
  "F3_nom", "F3_prix", "F3_ref", "F3_URL", "Type_ligne",
];

type Cell = string | number | null;
function row(values: Record<string, Cell>): Cell[] {
  return HEADERS.map((header) => (header in values ? values[header] : null));
}
function article(values: Record<string, Cell>): Cell[] {
  return row({ "Type_ligne": "Art", "Unité": "U", "Fiabilité (/10)": 1, ...values });
}
function read(...rows: Cell[][]) {
  return readCostingWorkbookRows([HEADERS, ...rows]);
}

describe("readCostingWorkbookRows", () => {
  it("reads articles only, and reports a row that cannot be one (1)", () => {
    const result = read(
      row({ "Type_ligne": "Rub", "Caractéristique": "Tuyauterie inox" }),
      article({ "ID": "Tub.X4so.20", "Matériau": "Inox 304L soudé", "Dimension": "DN20", "Caractéristique": "Tube" }),
      article({ "ID": "", "Caractéristique": "Coude sans référence" }),
      article({ "ID": "Cou.X.20", "Caractéristique": "" }),
    );
    expect(result.articles.map((entry) => entry.reference)).toEqual(["Tub.X4so.20"]);
    expect(result.sections).toBe(1);
    expect(result.issues).toEqual([
      { row: 4, reference: null, message: "Ligne sans référence (colonne ID) : ignorée." },
      { row: 5, reference: "Cou.X.20", message: "Ligne sans caractéristique : ignorée." },
    ]);
  });

  it("refuses in words a sheet that is not the costing workbook's, and finds moved columns (2)", () => {
    expect(() => readCostingWorkbookRows([["Référence", "Désignation", "Prix"], ["A", "B", 1]])).toThrow(CostingWorkbookFormatError);
    expect(() => readCostingWorkbookRows([["Référence", "Désignation", "Prix"]])).toThrow(
      "Aucune colonne de référence (« ID ») ni de désignation (« Caractéristique ») n’a été reconnue dans les lignes envoyées.",
    );
    const moved = [...HEADERS].reverse();
    const values = article({ "ID": "Tub.X4so.20", "Matériau": "Inox 304L soudé", "Dimension": "DN20", "Caractéristique": "Tube" });
    const result = readCostingWorkbookRows([["Bible de chiffrage"], moved, [...values].reverse()]);
    expect(result.articles.map((entry) => [entry.reference, entry.product_type])).toEqual([["Tub.X4so.20", "Tube"]]);
  });

  it("keeps the type of article before the details, and composes the designation without repeating itself (3, 4)", () => {
    const result = read(
      article({ "ID": "Bou.T3.15", "Matériau": "Acier noir T3", "Dimension": "DN15", "Caractéristique": "Bouchon mâle – fonte malléable à visser", "Précision": "1/2\"", "norme": "EN 10242" }),
      article({ "ID": "TéR.X4se.25x20", "Matériau": "Inox 304L serti", "Dimension": "DN25", "Caractéristique": "Té réduit", "Précision": "28x22x28" }),
      article({ "ID": "Cir.D.1", "Matériau": "Divers", "Caractéristique": "Circulateur double — Débit : 25 m3/h" }),
      article({ "ID": "Fil.X.50", "Matériau": "Robinetterie", "Dimension": "DN50", "Caractéristique": "Filtre à tamis DN50 – laiton" }),
    );
    expect(result.articles.map((entry) => [entry.product_type, entry.designation, entry.dimensions, entry.standard])).toEqual([
      // The precision closes the designation (18).
      ["Bouchon mâle", "Bouchon mâle – fonte malléable à visser — Acier noir T3 DN15 (1/2\")", "DN15 — 1/2\"", "EN 10242"],
      ["Té réduit", "Té réduit — Inox 304L serti DN25 (28x22x28)", "DN25 — 28x22x28", null],
      ["Circulateur double", "Circulateur double — Débit : 25 m3/h", null, null],
      ["Filtre à tamis DN50", "Filtre à tamis DN50 – laiton", "DN50", null],
    ]);
    expect(result.articles.map((entry) => entry.material)).toEqual(["Acier noir T3", "Inox 304L serti", "Divers", "Robinetterie"]);
  });

  it.each([
    ["I4L", "Inox 304L soudé", "Tube", "tube"],
    ["I6L", "Inox 316L serti", "Coude 90°", "raccord"],
    ["T10", "Acier galvanisé T10", "Bride plate à souder", "raccord"],
    ["SMU", "Fonte SMU", "Collier de raccordement", "support"],
    ["ROB", "Robinetterie", "Vanne à boisseau sphérique", "vanne"],
    ["ROB", "Robinetterie", "Clapet anti-retour à brides", "robinetterie"],
    ["I4L", "Inox 304L soudé", "Vanne papillon", "vanne"],
    ["CAL", "Kooltherm", "Coquille porteuse", "calorifuge"],
    ["SUP", "Supportage", "Rail de montage", "support"],
    ["CONS", "Consommables", "Ruban téflon", "divers"],
    ["", "Divers", "Vase expansion à membrane", "divers"],
    ["XYZ", "Divers", "Article inconnu", "divers"],
  ])("reads the supply type of a %s « %s » article « %s » as %s (5)", (family, material, wording, kind) => {
    const [entry] = read(article({ "ID": "A.1", "Type FO": family, "Matériau": material, "Caractéristique": wording })).articles;
    expect([entry.supply_type_code, entry.family_code]).toEqual([kind, family || null]);
  });

  it("reads prices in euros into cents, and reports one it cannot read (6)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Tube", "PR. FO": 5.44 }),
      article({ "ID": "A.2", "Caractéristique": "Tube", "PR. FO": "12,59" }),
      article({ "ID": "A.3", "Caractéristique": "Tube", "PR. FO": "" }),
      article({ "ID": "A.4", "Caractéristique": "Tube", "PR. FO": -3 }),
      article({ "ID": "A.5", "Caractéristique": "Tube", "PR. FO": "sur devis" }),
    );
    expect(result.articles.map((entry) => entry.unit_price_cents)).toEqual([544, 1259, 0, 0, 0]);
    expect(result.issues).toEqual([
      { row: 5, reference: "A.4", message: "Prix « -3 » illisible : article importé sans prix." },
      { row: 6, reference: "A.5", message: "Prix « sur devis » illisible : article importé sans prix." },
    ]);
  });

  it("keeps the reliability mark, never invents one (7)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Tube", "Fiabilité (/10)": 9 }),
      article({ "ID": "A.2", "Caractéristique": "Tube", "Fiabilité (/10)": "10" }),
      article({ "ID": "A.3", "Caractéristique": "Tube", "Fiabilité (/10)": null }),
      article({ "ID": "A.4", "Caractéristique": "Tube", "Fiabilité (/10)": 12 }),
    );
    expect(result.articles.map((entry) => entry.reliability_score)).toEqual([9, 10, null, null]);
    expect(result.issues).toEqual([{ row: 5, reference: "A.4", message: "Fiabilité « 12 » hors de 0 à 10 : ignorée." }]);
  });

  it("writes the catalogue's units, and reports an empty one (8)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Tube", "Unité": "U" }),
      article({ "ID": "A.2", "Caractéristique": "Tube", "Unité": "pc" }),
      article({ "ID": "A.3", "Caractéristique": "Tube", "Unité": "ml" }),
      article({ "ID": "A.4", "Caractéristique": "Tube", "Unité": "Rl." }),
      article({ "ID": "A.5", "Caractéristique": "Tube", "Unité": "" }),
    );
    expect(result.articles.map((entry) => entry.unit)).toEqual(["u", "u", "ml", "Rl.", "u"]);
    expect(result.issues).toEqual([{ row: 6, reference: "A.5", message: "Unité absente : « u » retenue." }]);
  });

  it("keeps real supplier references once, with a web link only (9)", () => {
    const [entry] = read(article({
      "ID": "A.1", "Caractéristique": "Tube",
      "F1_nom": "Fournisseur Alpha", "F1_ref": "015053", "F1_URL": "https://fournisseur.example/015053",
      "F2_nom": "1", "F2_ref": "XX-1",
      "F3_nom": "Fournisseur Alpha", "F3_ref": " 015053 ", "F3_URL": "\\\\serveur\\devis.pdf",
    }), article({ "ID": "A.2", "Caractéristique": "Tube", "F1_nom": "", "F1_ref": "ORPHAN" })).articles;
    expect(entry.supplier_references).toEqual([
      { supplier_name: "Fournisseur Alpha", supplier_sku: "015053", product_url: "https://fournisseur.example/015053" },
    ]);
  });

  it("distinguishes price sources from product references without changing their original values", () => {
    const entries = [
      ["Devis n° 70102 (20×30)", "quote"],
      ["Document nº 50210", "document"],
      ["Commande n° 40610", "order"],
      ["Estimation par régression linéaire", "regression"],
      ["Régression Ø et épaisseur", "regression"],
      ["004205", null],
      ["DOC-0042", null],
      ["DEVIS-DN40", null],
      ["REGRESSION-01", null],
    ] as const;
    const { supplierReferenceOccurrences } = read(...entries.map(([value]) => article({
      "ID": "TEST.1", "Caractéristique": "Tube", "F1_nom": "Fournisseur fictif", "F1_ref": value,
    })));

    expect(supplierReferenceOccurrences.map((entry) => [entry.supplier_sku, entry.price_source_kind])).toEqual(entries);
  });

  it("reads free text that names a price source, and refuses words that say there is no code (22)", () => {
    const entries = [
      ["Devis 70102", "quote", true],
      ["Devis du 12/03/2025", "quote", true],
      ["voir devis", "quote", true],
      ["Offre 2025-11", "quote", true],
      ["Cde n° 4412", "order", true],
      ["bon de commande n° 12", "order", true],
      ["BL du 02/04/2025", "document", true],
      ["Facture n° 2291", "document", true],
      ["Tarif 2025", "document", true],
      ["Prix catalogue 2024", "document", true],
      // Codes that only start like a source.
      ["DOC 42", null, true],
      ["BL 20x30", null, true],
      ["BC 1234", null, true],
      ["TARIF-A12", null, true],
      // No code at all.
      ["idem", null, false],
      ["N/C", null, false],
      ["à définir", null, false],
    ] as const;
    const { supplierReferenceOccurrences } = read(...entries.map(([value]) => article({
      "ID": "TEST.1", "Caractéristique": "Tube", "F1_nom": "Fournisseur fictif", "F1_ref": value,
    })));
    expect(supplierReferenceOccurrences.map((entry) => [entry.supplier_sku, entry.price_source_kind, entry.supplier_sku_valid])).toEqual(entries);

    // A mark is an empty cell: no occurrence, and nothing counted for the draft.
    const marks = read(...["?", "-", " / ", "..."].map((value, index) => article({
      "ID": `MARK.${index}`, "Caractéristique": "Tube", "F1_nom": "Fournisseur fictif", "F1_ref": value,
    })));
    expect(marks.supplierReferenceOccurrences).toEqual([]);
    const [draft] = read(article({
      "ID": "A.1", "Caractéristique": "Tube", "F1_nom": "Fournisseur fictif", "F1_ref": "Devis 70102",
      "F2_nom": "Fournisseur fictif", "F2_ref": "idem", "F3_nom": "Fournisseur fictif", "F3_ref": "R-1",
    })).articles;
    expect(draft.supplier_references.map((reference) => reference.supplier_sku)).toEqual(["R-1"]);
  });

  it("says which columns it found, which it misses and which headers it does not read (21)", () => {
    const headers = ["Bible de chiffrage"];
    const renamed = HEADERS.map((header) => (header === "PR. FO" ? "PR FO" : header));
    const inspection = inspectCostingWorkbookColumns([headers, renamed, article({ "ID": "A.1", "Caractéristique": "Tube" })]);
    expect(inspection.headerRow).toBe(2);
    expect(inspection.missingRequired).toEqual([]);
    expect(inspection.missingOptional).toEqual(["PR. FO"]);
    expect(inspection.unrecognised).toContainEqual({ index: renamed.indexOf("PR FO"), text: "PR FO" });
    expect(inspection.unrecognised.map(({ text }) => text)).not.toContain("ID");
    expect(inspection.found.find(({ column }) => column === "ID")).toEqual({ column: "ID", index: 1 });

    // A sheet of another shape: nothing is refused here, the row with the most labels is the header row.
    const other = inspectCostingWorkbookColumns([["Tarif 2025"], ["Réf", "Désignation", "Matériau", "Prix"], ["A", "B", "C", 1]]);
    expect(other).toMatchObject({ headerRow: 2, missingRequired: ["ID", "Caractéristique"] });
    expect(other.unrecognised).toEqual([{ index: 0, text: "Réf" }, { index: 1, text: "Désignation" }, { index: 3, text: "Prix" }]);
    expect(inspectCostingWorkbookColumns([])).toMatchObject({ headerRow: null, found: [], unrecognised: [] });
  });

  it("marks a unit or a supply type the workbook does not give (23)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Tube", "Matériau": "Inox 304L soudé", "Type FO": "I4L", "Unité": "ml" }),
      article({ "ID": "A.2", "Caractéristique": "Vase expansion à membrane", "Matériau": "Divers", "Unité": "" }),
      // Consumables are « divers » by their family: a classification, not a default.
      article({ "ID": "A.3", "Caractéristique": "Ruban téflon", "Matériau": "Consommables", "Type FO": "CONS" }),
    );
    expect(result.articles.map((entry) => [entry.supply_type_code, entry.supply_type_defaulted, entry.unit_defaulted])).toEqual([
      ["tube", false, false], ["divers", true, true], ["divers", false, false],
    ]);
  });

  it("reads the unit a designation ends with when the row gives none, and keeps the designation as written", () => {
    const result = read(
      article({ "ID": "D.1", "Caractéristique": "Tube cuivre 14/16 (ml)", "Unité": "" }),
      article({ "ID": "D.2", "Caractéristique": "Coude PVC 100 /u", "Unité": "" }),
      article({ "ID": "D.3", "Caractéristique": "Carrelage grès (m²)", "Unité": "" }),
      // A size is never a unit: « u » stays a default to check.
      article({ "ID": "D.4", "Caractéristique": "Tube PVC DN 100", "Unité": "" }),
      article({ "ID": "D.5", "Caractéristique": "Câble souple (2,5 mm)", "Unité": "" }),
      // The row's own unit always wins over its designation.
      article({ "ID": "D.6", "Caractéristique": "Gaine (ml)", "Unité": "u" }),
      // A flow is a ratio, a lone capital a male thread; a slash after a word is a unit.
      article({ "ID": "D.7", "Caractéristique": "Circulateur 25 m³ / h", "Unité": "" }),
      article({ "ID": "D.8", "Caractéristique": "Coude fileté mâle (M)", "Unité": "" }),
      article({ "ID": "D.9", "Caractéristique": "Plinthe/ml", "Unité": "" }),
      article({ "ID": "D.10", "Caractéristique": "Tube PER 16 le ml", "Unité": "" }),
    );
    expect(result.articles.map(({ designation, unit, unit_defaulted, unit_from_designation }) =>
      [designation, unit, unit_defaulted, unit_from_designation])).toEqual([
      ["Tube cuivre 14/16 (ml)", "ml", false, true],
      ["Coude PVC 100 /u", "u", false, true],
      ["Carrelage grès (m²)", "m2", false, true],
      ["Tube PVC DN 100", "u", true, false],
      ["Câble souple (2,5 mm)", "u", true, false],
      ["Gaine (ml)", "u", false, false],
      ["Circulateur 25 m³ / h", "u", true, false],
      ["Coude fileté mâle (M)", "u", true, false],
      ["Plinthe/ml", "ml", false, true],
      ["Tube PER 16 le ml", "ml", false, true],
    ]);
    expect(result.issues.filter(({ message }) => message.startsWith("Unité absente")).map(({ reference, message }) => [reference, message]))
      .toEqual([
        ["D.1", "Unité absente : « ml » lue dans la désignation."],
        ["D.2", "Unité absente : « u » lue dans la désignation."],
        ["D.3", "Unité absente : « m2 » lue dans la désignation."],
        ["D.4", "Unité absente : « u » retenue."],
        ["D.5", "Unité absente : « u » retenue."],
        ["D.7", "Unité absente : « u » retenue."],
        ["D.8", "Unité absente : « u » retenue."],
        ["D.9", "Unité absente : « ml » lue dans la désignation."],
        ["D.10", "Unité absente : « ml » lue dans la désignation."],
      ]);
  });

  it("keeps the grade of a stainless material (10)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Té", "Matériau": "Inox 316L serti" }),
      article({ "ID": "A.2", "Caractéristique": "Té", "Matériau": "Acier noir T3" }),
    );
    expect(result.articles.map((entry) => entry.grade)).toEqual(["316L", null]);
  });

  it("imports a reference once, and reports the repeat (11)", () => {
    const result = read(
      article({ "ID": "Tub.X.20", "Caractéristique": "Tube" }),
      article({ "ID": "tub.x.20", "Caractéristique": "Tube bis" }),
    );
    expect(result.articles.map((entry) => entry.designation)).toEqual(["Tube"]);
    expect(result.issues).toEqual([{ row: 3, reference: "tub.x.20", message: "Référence déjà lue ligne 2 : ignorée." }]);
  });

  it("recognises an article already in the catalogue under a prefixed reference (12)", () => {
    expect(workbookReferenceKey("DB_I4Lsoude__Tub.I4S.50")).toBe(workbookReferenceKey("Tub.I4S.50"));
    expect(workbookReferenceKey(" tub.i4s.50 ")).toBe("tub.i4s.50");
    expect(workbookReferenceKey("Tub.I4S.50")).not.toBe(workbookReferenceKey("Tub.I4S.65"));
  });

  it("drops the placeholders of the size columns (13)", () => {
    const [entry] = read(article({ "ID": "A.1", "Caractéristique": "Mise en place", "Dimension": "-", "Précision": "/" })).articles;
    expect(entry.dimensions).toBeNull();
    expect(entry.designation).toBe("Mise en place");
  });

  it("rounds a native price to the cent as the other spreadsheet imports do, and still refuses text with three decimals (14)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Tube", "PR. FO": 12.345 }),
      article({ "ID": "A.2", "Caractéristique": "Tube", "PR. FO": 3491.8000000000002 }),
      article({ "ID": "A.3", "Caractéristique": "Tube", "PR. FO": 5.43984 }),
      article({ "ID": "A.4", "Caractéristique": "Tube", "PR. FO": 5.44 }),
      article({ "ID": "A.5", "Caractéristique": "Tube", "PR. FO": 12.344999 }),
      article({ "ID": "A.6", "Caractéristique": "Tube", "PR. FO": "12,345" }),
    );
    expect(result.articles.map((entry) => entry.unit_price_cents)).toEqual([1235, 349180, 544, 544, 1234, 0]);
    expect(result.issues).toEqual([{ row: 7, reference: "A.6", message: "Prix « 12,345 » illisible : article importé sans prix." }]);
  });

  it("reports a price beyond the catalogue's integer cents as unreadable (15)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Tube", "PR. FO": 21474836.47 }),
      article({ "ID": "A.2", "Caractéristique": "Tube", "PR. FO": 21474836.48 }),
      article({ "ID": "A.3", "Caractéristique": "Tube", "PR. FO": "30 000 000,00" }),
    );
    expect(result.articles.map((entry) => entry.unit_price_cents)).toEqual([2147483647, 0, 0]);
    expect(result.issues).toEqual([
      { row: 3, reference: "A.2", message: "Prix « 21474836.48 » illisible : article importé sans prix." },
      { row: 4, reference: "A.3", message: "Prix « 30 000 000,00 » illisible : article importé sans prix." },
    ]);
  });

  it("reads the article's laying values (h MO per unit, Type MO, K FO, K MO), never inventing an empty one (29)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Coude", "h MO": 0.25, "Type MO": " MON ", "K FO": 1.13, "K MO": "1,2" }),
      article({ "ID": "A.2", "Caractéristique": "Coude" }),
      // Per unit at engine 3 precision (4 decimals), coefficients at an ouvrage line's (6 and 3): never three decimals for h MO.
      article({ "ID": "A.3", "Caractéristique": "Coude", "h MO": 0.0125, "K FO": 1.1234567, "K MO": 1.2346 }),
      article({ "ID": "A.4", "Caractéristique": "Coude", "h MO": "vingt", "K FO": -1, "K MO": "#N/A" }),
    );
    expect(result.articles.map((entry) => [entry.labor_hours_per_unit, entry.labor_type, entry.k_fo, entry.k_mo])).toEqual([
      [0.25, "MON", 1.13, 1.2],
      [null, null, null, null],
      [0.0125, null, 1.123457, 1.235],
      [null, null, null, null],
    ]);
    expect(result.issues).toEqual([
      { row: 5, reference: "A.4", message: "h MO « vingt » illisible : article importé sans temps de pose." },
      { row: 5, reference: "A.4", message: "K FO « -1 » illisible : article importé sans K FO." },
      { row: 5, reference: "A.4", message: "K MO « #N/A » illisible : article importé sans K MO." },
    ]);
  });

  it("refuses a reference longer than 255 characters instead of cutting it (16)", () => {
    const longest = `R${"x".repeat(254)}`;
    const result = read(
      article({ "ID": longest, "Caractéristique": "Tube" }),
      article({ "ID": `${longest}1`, "Caractéristique": "Tube" }),
      article({ "ID": `${longest}2`, "Caractéristique": "Tube" }),
    );
    expect(result.articles.map((entry) => entry.reference)).toEqual([longest]);
    expect(result.issues).toEqual([
      { row: 3, reference: `${longest}1`, message: "Référence de plus de 255 caractères : ignorée." },
      { row: 4, reference: `${longest}2`, message: "Référence de plus de 255 caractères : ignorée." },
    ]);
  });

  it.each([
    // A tube is a tube whatever its family, but for the insulation, support and valve families.
    ["XYZ", "Inox 304L", "Tube", "tube"],
    ["", "PVC", "Tuyaux d'évacuation", "tube"],
    ["", "Acier noir", "Tubes", "tube"],
    ["XYZ", "Cuivre", "Tuyau recuit", "tube"],
    ["CAL", "Kooltherm", "Tube isolant", "calorifuge"],
    ["SUP", "Supportage", "Tube de suspension", "support"],
    ["ROB", "Robinetterie", "Tuyau flexible", "robinetterie"],
    // No family the reader knows: the material says it.
    ["", "Calorifuge", "Coquille", "calorifuge"],
    ["", "Isolant", "Plaque", "calorifuge"],
    ["XYZ", "Armaflex AF", "Manchon", "calorifuge"],
    ["", "Laine de roche Rockwool", "Matelas", "calorifuge"],
    ["", "Kooltherm", "Coquille porteuse", "calorifuge"],
    ["", "Supportage", "Rail de montage", "support"],
    ["XYZ", "Collier isophonique", "Collier", "support"],
    ["", "Robinetterie", "Vanne à boisseau sphérique", "vanne"],
    ["", "Robinetterie", "Clapet anti-retour", "robinetterie"],
    // Counterexamples: a fitting of a material family stays a fitting; an unclassified fitting stays « divers »;
    // a tube of sealant is a consumable, not piping.
    ["I4L", "Inox 304L soudé", "Coude 90°", "raccord"],
    ["", "Inox 304L soudé", "Coude 90°", "divers"],
    ["CONS", "Consommables", "Tube de silicone", "divers"],
  ])("reads the supply type of a %s « %s » article « %s » as %s (17)", (family, material, wording, kind) => {
    const [entry] = read(article({ "ID": "A.1", "Type FO": family, "Matériau": material, "Caractéristique": wording })).articles;
    expect(entry.supply_type_code).toBe(kind);
  });

  it("closes the designation with the precision when it does not already say it, within 500 characters (18)", () => {
    const result = read(
      article({ "ID": "TéR.1", "Matériau": "Inox 304L serti", "Dimension": "DN25", "Caractéristique": "Té réduit", "Précision": "28x22x28" }),
      article({ "ID": "TéR.2", "Matériau": "Inox 304L serti", "Dimension": "DN25", "Caractéristique": "Té réduit", "Précision": "28x18x28" }),
      article({ "ID": "Mam.1", "Matériau": "Laiton", "Caractéristique": "Mamelon 1/2\"", "Précision": "1/2\"" }),
      article({ "ID": "Long.1", "Matériau": "Divers", "Caractéristique": "L".repeat(495), "Précision": "28x22x28" }),
    );
    expect(result.articles.slice(0, 3).map((entry) => entry.designation)).toEqual([
      "Té réduit — Inox 304L serti DN25 (28x22x28)",
      "Té réduit — Inox 304L serti DN25 (28x18x28)",
      "Mamelon 1/2\" — Laiton",
    ]);
    expect(result.articles[3].designation).toHaveLength(500);
  });

  it("keeps a short size or precision that only appears inside another word of the designation (24)", () => {
    const result = read(
      article({ "ID": "C.1", "Matériau": "PVC pression", "Dimension": "90", "Caractéristique": "Coude 90°" }),
      article({ "ID": "C.2", "Matériau": "Inox 304L", "Dimension": "4", "Caractéristique": "Coude 90°" }),
      article({ "ID": "C.3", "Matériau": "Inox 316L", "Dimension": "16", "Caractéristique": "Coude 90°" }),
      article({ "ID": "C.4", "Matériau": "Acier T10", "Dimension": "10", "Caractéristique": "Coude 90°" }),
      article({ "ID": "M.1", "Matériau": "Fonte malléable", "Dimension": "1\"", "Caractéristique": "Mamelon", "Précision": "M" }),
      article({ "ID": "M.2", "Matériau": "Fonte malléable", "Dimension": "1\"", "Caractéristique": "Mamelon", "Précision": "F" }),
      // Counterexamples: said once when the wording already holds it as whole words, whatever the spaces or brackets.
      article({ "ID": "F.1", "Matériau": "Laiton", "Dimension": "DN50", "Caractéristique": "Filtre à tamis DN 50" }),
      article({ "ID": "F.2", "Matériau": "Laiton", "Dimension": "DN 50", "Caractéristique": "Filtre à tamis (DN50), à brides" }),
      article({ "ID": "T.1", "Matériau": "Inox 304L", "Dimension": "DN25", "Caractéristique": "Té réduit inox 304L", "Précision": "28 x 22 x 28" }),
      article({ "ID": "T.2", "Matériau": "Cuivre", "Dimension": "22", "Caractéristique": "Té 28x22x28" }),
      article({ "ID": "V.1", "Matériau": "Laiton", "Dimension": "7", "Caractéristique": "Vanne 33,7" }),
    );
    expect(result.articles.map((entry) => entry.designation)).toEqual([
      "Coude 90° — PVC pression 90",
      "Coude 90° — Inox 304L 4",
      "Coude 90° — Inox 316L 16",
      "Coude 90° — Acier T10 10",
      "Mamelon — Fonte malléable 1\" (M)",
      "Mamelon — Fonte malléable 1\" (F)",
      "Filtre à tamis DN 50 — Laiton",
      "Filtre à tamis (DN50), à brides — Laiton",
      "Té réduit inox 304L DN25 (28 x 22 x 28)",
      "Té 28x22x28 — Cuivre 22",
      "Vanne 33,7 — Laiton 7",
    ]);
  });

  it.each([
    // Said once: the part is in the wording, glued to its neighbour.
    ["Vanne à sphère DN50/PN16", "Laiton", "DN50", "PN16", "Vanne à sphère DN50/PN16 — Laiton"],
    ["Vanne à sphère DN50-PN16", "Laiton", "DN50", "PN16", "Vanne à sphère DN50-PN16 — Laiton"],
    ["Té égal «DN25»", "Inox", "DN25", "", "Té égal «DN25» — Inox"],
    ["Té égal « DN25 »", "Inox", "DN25", "", "Té égal « DN25 » — Inox"],
    ["Té égal 'DN25'", "Inox", "DN25", "", "Té égal 'DN25' — Inox"],
    ["Té égal \"DN25\"", "Inox", "DN25", "", "Té égal \"DN25\" — Inox"],
    ["Tube L=6m", "Cuivre", "6m", "", "Tube L=6m — Cuivre"],
    ["Isolant ép.30", "Laine de roche", "30", "", "Isolant ép.30 — Laine de roche"],
    ["Tôle 2,5mm", "Acier", "2,5", "", "Tôle 2,5mm — Acier"],
    ["Tôle 2.5 mm", "Acier", "2,5", "", "Tôle 2.5 mm — Acier"],
    ["Tube inox 304L Ø16", "Inox 304L", "16", "", "Tube inox 304L Ø16"],
    ["Vanne DN50", "Laiton", "50", "", "Vanne DN50 — Laiton"],
    ["Vanne DN50/PN16", "Laiton", "50", "", "Vanne DN50/PN16 — Laiton"],
    ["Mamelon 1\"", "Laiton", "1", "", "Mamelon 1\" — Laiton"],
    ["Tube PVC-U", "PVC", "32", "", "Tube PVC-U 32"],
    ["Tube 40mm", "Cuivre", "40 mm", "", "Tube 40mm — Cuivre"],
    // Kept: the characters are there, the part is not (24).
    ["Coude 90°", "PVC pression", "90", "", "Coude 90° — PVC pression 90"],
    ["Coude 90°", "Inox 304L", "4", "", "Coude 90° — Inox 304L 4"],
    ["Coude 90°", "Inox 316L", "16", "", "Coude 90° — Inox 316L 16"],
    ["Coude 90°", "Acier T10", "10", "", "Coude 90° — Acier T10 10"],
    ["Mamelon", "Fonte malléable", "1\"", "M", "Mamelon — Fonte malléable 1\" (M)"],
    ["Mamelon 1/2\"", "Laiton", "1", "", "Mamelon 1/2\" — Laiton 1"],
    ["Mamelon 1/2\"", "Laiton", "2", "", "Mamelon 1/2\" — Laiton 2"],
    ["Vanne DN150", "Laiton", "50", "", "Vanne DN150 — Laiton 50"],
    // Repeated rather than lost: a bare number next to something that is not a size prefix or unit may be another size.
    ["Vanne PN16", "Laiton", "16", "", "Vanne PN16 — Laiton 16"],
    ["Tube L=6m", "Cuivre", "6", "", "Tube L=6m — Cuivre 6"],
    ["Vanne DN50/65", "Laiton", "65", "", "Vanne DN50/65 — Laiton 65"],
    // Another size, never said by the digits of a decimal or of a fraction cut in two (26).
    ["Tube multicouche 20 mm", "PER", "20 mm", "2.0 mm", "Tube multicouche 20 mm — PER (2.0 mm)"],
    ["Tube inox 60.3 mm", "Inox 304L", "", "3 mm", "Tube inox 60.3 mm — Inox 304L (3 mm)"],
    ["Tôle 25 mm", "Acier", "2.5 mm", "", "Tôle 25 mm — Acier 2.5 mm"],
    ["Cornière 30x30", "Acier", "30x3.0", "", "Cornière 30x30 — Acier 30x3.0"],
    ["Vanne PN16", "Laiton", "", "PN1.6", "Vanne PN16 — Laiton (PN1.6)"],
    ["Panneau 1.2 m", "Acier", "2 m", "", "Panneau 1.2 m — Acier 2 m"],
    ["Raccord 3/4 pouce", "Laiton", "4 pouce", "", "Raccord 3/4 pouce — Laiton 4 pouce"],
    ["Tube 25mm", "Cuivre", "2.5 mm", "", "Tube 25mm — Cuivre 2.5 mm"],
    ["Tube 12 pouces", "Cuivre", "1/2 pouces", "", "Tube 12 pouces — Cuivre 1/2 pouces"],
    // Still said once with a decimal: the same size, whole.
    ["Tube 2.5 mm", "Cuivre", "2.5mm", "", "Tube 2.5 mm — Cuivre"],
    ["Raccord 3/4 pouce", "Laiton", "3/4 pouce", "", "Raccord 3/4 pouce — Laiton"],
    // An inch mark typed after a space stays with its size.
    ["Vanne 2 voies", "Laiton", "2 \"", "", "Vanne 2 voies — Laiton 2 \""],
    ["Mamelon 1/2", "Laiton", "1/2 \"", "", "Mamelon 1/2 — Laiton 1/2 \""],
    ["Mamelon", "Laiton", "25 mm", "1 \"", "Mamelon — Laiton 25 mm (1 \")"],
    ["Té égal \" DN25 \"", "Inox", "DN25", "", "Té égal \" DN25 \" — Inox"],
    // A minus that opens a number is its sign: a signed size is said only by the same signed size (27).
    ["Tube 0.5 mm", "PVC", "", "-0.5 mm", "Tube 0.5 mm — PVC (-0.5 mm)"],
    ["Tube 0,5 mm", "PVC", "", "-0,5 mm", "Tube 0,5 mm — PVC (-0,5 mm)"],
    ["Tube 20 mm", "PVC", "", "-20 mm", "Tube 20 mm — PVC (-20 mm)"],
    ["Isolant 10°C", "Laine", "", "-10°C", "Isolant 10°C — Laine (-10°C)"],
    ["Vanne -20°C", "Laiton", "", "20°C", "Vanne -20°C — Laiton (20°C)"],
    ["Vanne (-20°C)", "Laiton", "", "20°C", "Vanne (-20°C) — Laiton (20°C)"],
    ["Vanne -20mm", "Laiton", "20", "", "Vanne -20mm — Laiton 20"],
    ["Vanne -20°C", "Laiton", "", "-20°C", "Vanne -20°C — Laiton"],
    ["Tube 0.5 mm", "PVC", "", "+0.5 mm", "Tube 0.5 mm — PVC (+0.5 mm)"],
    ["Tube 0.5 mm", "PVC", "", "±0.5 mm", "Tube 0.5 mm — PVC (±0.5 mm)"],
    ["Tube 0.5 mm", "PVC", "", "+/-0.5 mm", "Tube 0.5 mm — PVC (+/-0.5 mm)"],
    ["Tube 5", "PVC", "-5", "", "Tube 5 — PVC -5"],
    ["Tube 20 mm", "PVC", "20 mm", "-0.5 mm", "Tube 20 mm — PVC (-0.5 mm)"],
    // A number is said only by the same number as written: a decimal without its zero is neither « 5 » nor « 0,5 » (28).
    ["Tube 5 mm", "PVC", ".5 mm", "", "Tube 5 mm — PVC .5 mm"],
    ["Tube 5 mm", "PVC", "", "-.5 mm", "Tube 5 mm — PVC (-.5 mm)"],
    ["Tube 0,5 mm", "PVC", ",5 mm", "", "Tube 0,5 mm — PVC ,5 mm"],
    ["Tube .5 mm", "PVC", ".5 mm", "", "Tube .5 mm — PVC"],
    ["Tube 1200", "PVC", "1 200", "", "Tube 1200 — PVC 1 200"],
    // A hyphen between two numbers is no sign: both ends of a range are plain numbers, and « PN16 » has none.
    ["Tube 21,3-26,9", "PVC", "26,9", "", "Tube 21,3-26,9 — PVC"],
    ["Tube 21,3-26,9", "PVC", "-26,9", "", "Tube 21,3-26,9 — PVC -26,9"],
    ["Vanne DN50-PN16", "Laiton", "", "PN16", "Vanne DN50-PN16 — Laiton"],
  ])("says a size once when « %s » (%s) already gives « %s » « %s » (25)", (wording, material, dimension, precision, designation) => {
    const [entry] = read(article({ "ID": "A.1", "Caractéristique": wording, "Matériau": material, "Dimension": dimension, "Précision": precision })).articles;
    expect(entry.designation).toBe(designation);
  });

  it("never counts a size as said when one of its numbers is not in the designation as written (28)", () => {
    // The numbers of a text, read here on their own (never with the reader's code): an optional sign that is not
    // glued to a letter or a digit, the digits with their decimal marks and fraction bars, a leading decimal mark.
    const digit = (character: string | undefined) => character !== undefined && character >= "0" && character <= "9";
    const glued = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}]/u.test(character);
    function numbersIn(value: string): string[] {
      const numbers: string[] = [];
      let at = 0;
      while (at < value.length) {
        const leading = (value[at] === "." || value[at] === ",") && digit(value[at + 1]) && !glued(value[at - 1]);
        if (!digit(value[at]) && !leading) { at += 1; continue; }
        const signAt = at - 1;
        let end = leading ? at + 1 : at;
        const start = end;
        while (digit(value[end])) end += 1;
        while ((value[end] === "." || value[end] === "," || value[end] === "/") && digit(value[end + 1])) {
          end += 1;
          while (digit(value[end])) end += 1;
        }
        const signed = "-+±−".includes(value[signAt] ?? "x") && !glued(value[signAt - 1]);
        numbers.push((signed ? value[signAt] : "") + (leading ? "." : "") + value.slice(start, end).replace(/,/g, "."));
        at = end;
      }
      return numbers;
    }
    expect(numbersIn("Tube -.5 ép.30 21,3-26,9 DN50-PN16 (±0,5) 1/2\" L=-5 x1,5 ,5")).toEqual([
      "-.5", "30", "21.3", "26.9", "50", "16", "±0.5", "1/2", "-5", "1.5", ".5",
    ]);

    // Generated articles, the same at every run.
    let seed = 20261128;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const pick = <Value,>(values: readonly Value[]): Value => values[Math.floor(random() * values.length)];
    const NUMBERS = [
      "5", "0.5", "0,5", ".5", ",5", "-.5", "-,5", "-0.5", "-0,5", "+0.5", "±0.5", "+.5", "-5", "2", "2.0", "2,0", "20", "2.5",
      "2,5", "25", "1/2", "3/4", "11/2", "-1/2", "21,3-26,9", "16", "-16", "10", "-10", "50", "60.3", "3", "1200", "1 200", "304",
    ];
    const PREFIXES = ["", "", "", "", "DN", "DN ", "Ø", "Ø ", "D", "ép.", "ép. ", "PN", "L=", "M", "T", "x", "(", "«", "\"", "'"];
    const SUFFIXES = ["", "", "", "", " mm", "mm", "\"", " \"", "°C", "°", " m", "L", "x1,5", "x.5", "/PN16", "-PN16", "-16", ")", "»", ".", ","];
    const WORDS = ["Tube", "Coude", "Vanne", "Té", "Mamelon", "Isolant", "PVC-U", "M-F", "inox", "304L", "PN16", "90°", "à", "lot de"];
    const UNITS = ["", "", " mm", "mm", "\"", " \"", "°C", " m"];
    // A number of the wording as a column would give it, or nearly: its sign, its zero or its decimal mark changed.
    const NEARLY: ReadonlyArray<(number: string) => string> = [
      (number) => number, (number) => number, (number) => number,
      (number) => (/^[-+±]/.test(number) ? number.slice(1) : `-${number}`),
      (number) => number.replace(/^(-?)0[.,]/, "$1."),
      (number) => number.replace(/[.,]/, ""),
      (number) => number.replace(/[.,]/, (mark) => (mark === "," ? "." : ",")),
      (number) => (/[.,/]/.test(number) ? number : `${number}.0`),
      (number) => number.replace(/^\d+[/-]/, ""),
    ];
    const cases = Array.from({ length: 6000 }, () => {
      const numbers: string[] = [];
      const unit = pick(UNITS);
      const size = () => {
        numbers.push(pick(NUMBERS));
        return pick(PREFIXES) + numbers[numbers.length - 1] + (random() < 0.5 ? unit : pick(SUFFIXES));
      };
      const words = [pick(WORDS), size()];
      for (let count = Math.floor(random() * 3); count > 0; count -= 1) words.push(random() < 0.6 ? size() : pick(WORDS));
      const part = () => (random() < 0.75
        ? pick(NEARLY)(pick(numbers)) + (random() < 0.7 ? unit : pick(UNITS))
        : pick(PREFIXES) + pick(NUMBERS) + pick(SUFFIXES));
      return {
        wording: words.join(random() < 0.85 ? " " : pick(["/", "-", " - ", ", ", "="])),
        material: pick(["Inox", "Laiton", "PVC", "Inox 304L", "Acier T10"]),
        dimension: random() < 0.85 ? part() : "", precision: random() < 0.6 ? part() : "",
      };
    });
    const result = read(...cases.map((entry, index) => article({
      "ID": `G.${index}`, "Caractéristique": entry.wording, "Matériau": entry.material, "Dimension": entry.dimension, "Précision": entry.precision,
    })));
    expect(result.articles).toHaveLength(cases.length);

    const lost: string[] = [];
    let dropped = 0;
    for (const [index, { designation }] of result.articles.entries()) {
      const { dimension, precision } = cases[index];
      // The reader appends « dimension » then « (precision) »: a part that does not close the designation was said.
      let rest = designation;
      const said: string[] = [];
      if (precision) {
        if (rest.endsWith(` (${precision})`)) rest = rest.slice(0, -(precision.length + 3));
        else said.push(precision);
      }
      if (dimension && !rest.endsWith(` ${dimension}`)) said.push(dimension);
      const held = numbersIn(designation);
      for (const text of said) {
        dropped += 1;
        const missing = numbersIn(text).filter((number) => !held.includes(number));
        if (missing.length > 0) lost.push(`${JSON.stringify(cases[index])} → ${designation} : ${missing.join(", ")}`);
      }
    }
    expect(lost).toEqual([]);
    // The run does exercise « already said »: hundreds of parts are not repeated.
    expect(dropped).toBeGreaterThan(1000);
  });

  it("cuts the type of article at a spaced hyphen, never inside a word (19)", () => {
    const result = read(
      article({ "ID": "A.1", "Caractéristique": "Mise en place - élément de support" }),
      article({ "ID": "A.2", "Caractéristique": "T-Rex fictif" }),
      article({ "ID": "A.3", "Caractéristique": "Coude 90° – fonte" }),
    );
    expect(result.articles.map((entry) => entry.product_type)).toEqual(["Mise en place", "T-Rex fictif", "Coude 90°"]);
  });

  it("refuses a row whose reference or wording is a spreadsheet error, and ignores an error in the other columns (20)", () => {
    const result = read(
      article({ "ID": "#N/A", "Caractéristique": "Tube" }),
      article({ "ID": "#REF!", "Caractéristique": "Tube" }),
      article({ "ID": "A.3", "Caractéristique": "#VALEUR!" }),
      article({
        "ID": "A.4", "Caractéristique": "Coude 90°", "Matériau": "#N/A", "Dimension": "#DIV/0!", "Précision": "#nom?",
        "norme": "#NUL!", "Unité": "#REF!", "Type FO": "#ERREUR",
      }),
      // Counterexamples: text that merely starts with « # » is no error.
      article({ "ID": "#12", "Caractéristique": "Té #3", "Matériau": "N/A", "Précision": "#3", "Unité": "ml" }),
    );
    expect(result.articles.map((entry) => entry.reference)).toEqual(["A.4", "#12"]);
    const [cleaned, kept] = result.articles;
    expect(cleaned).toMatchObject({
      designation: "Coude 90°", material: null, dimensions: null, standard: null, unit: "u", family_code: null,
      supply_type_code: "divers",
    });
    // « #3 » is already in the wording: the precision is not repeated (18).
    expect(kept).toMatchObject({ designation: "Té #3 — N/A", material: "N/A", dimensions: "#3", unit: "ml" });
    expect(result.issues).toEqual([
      { row: 2, reference: null, message: "Référence en erreur dans le classeur (#N/A) : ignorée." },
      { row: 3, reference: null, message: "Référence en erreur dans le classeur (#REF!) : ignorée." },
      { row: 4, reference: "A.3", message: "Caractéristique en erreur dans le classeur (#VALEUR!) : ignorée." },
      {
        row: 5, reference: "A.4",
        message: "Cellule en erreur dans le classeur (Matériau : #N/A, Dimension : #DIV/0!, Précision : #nom?, norme : #NUL!, Unité : #REF!, Type FO : #ERREUR) : ignorée.",
      },
      { row: 5, reference: "A.4", message: "Unité absente : « u » retenue." },
    ]);
  });
});
