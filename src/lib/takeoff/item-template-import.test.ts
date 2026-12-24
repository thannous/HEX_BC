import { describe, expect, it } from "vitest";

import {
  diffItemTemplateDefinitions, itemTemplateDefinitionFromTemplate, itemTemplateDefinitionSchema,
  type ItemTemplateDefinition,
} from "./item-template";
import { freshItemTemplateId } from "./item-template-ids";
import { guessItemTemplateColumns, itemTemplateColumnRole, itemTemplateHeaderRowIndex, assignItemTemplateColumn } from "./item-template-columns";
import { ITEM_TEMPLATE_SKELETON_HEADERS } from "./item-template-example";
import { ITEM_TEMPLATE_EXPORT_HEADERS, itemTemplateExportRows, itemTemplateSheetRows, itemTemplateWorkbook } from "./item-template-file";
import { readItemTemplateFile } from "./item-template-file-read";
import { readItemTemplateDefinition, readItemTemplateRows, splitItemTemplateSynonyms } from "./item-template-import";
import { mergeItemTemplateImport, type ItemTemplateMergeOptions } from "./item-template-merge";
import { COUNT_BASIS, PIPE_BASIS, SURFACE_BASIS } from "./measurement-basis";
import { PLUMBING_TEMPLATE } from "./plumbing-template";
import { rowsPastHeadings } from "@/lib/text/delimited";

// Fictional lines only: no client, project or price.
const sample: ItemTemplateDefinition = { contract: 1, title: "Réseaux d’essai", families: [
  { id: "evacuations", title: "Évacuations", lines: [
    { id: "tube-pvc-100", label: "Tube PVC Ø 100", expectedUnit: "ml", measurementBasis: "Longueur suivant l’axe",
      qualifiers: { network: "EU", material: "PVC", diameter: "100" }, synonyms: ["Descente EU", "PVC 100"], reference: "K_TuyPVCDi_100" },
    { id: "regard-40", label: "Regard 40 × 40", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] },
  ] },
  { id: "appareils", title: "Appareils", lines: [
    { id: "lavabo", label: "Lavabo céramique", expectedUnit: "u", measurementBasis: null, qualifiers: { scope: "Logements" },
      synonyms: [], reference: "Car.bri.250" },
  ] },
] };

const company: ItemTemplateMergeOptions = {
  mode: "replace",
  newLineId: (label, taken) => freshItemTemplateId(label, taken),
  newFamilyId: (title, taken) => freshItemTemplateId(title, taken),
};

function read(matrix: string[][]) {
  const header = itemTemplateHeaderRowIndex(matrix);
  return readItemTemplateRows(matrix, guessItemTemplateColumns(matrix[header]!), header);
}

describe("item template columns", () => {
  it("recognises the French headings, the export's among them, and ignores quantities and prices", () => {
    expect(guessItemTemplateColumns([...ITEM_TEMPLATE_EXPORT_HEADERS]).map(({ role }) => role)).toEqual([
      "family", "familyId", "lineId", "reference", "label", "unit", "basis", "network", "material", "diameter",
      "convention", "scope", "synonyms",
    ]);
    expect(["ID bible", "ID kit", "Code", "Référence"].map((heading) => itemTemplateColumnRole(heading).role)).toEqual(
      ["reference", "reference", "reference", "reference"]);
    expect(["Diamètre", "Dimension", "Ø", "Matière"].map((heading) => itemTemplateColumnRole(heading).role)).toEqual(
      ["diameter", "diameter", "diameter", "material"]);
    expect(itemTemplateColumnRole("Qté")).toEqual({ role: null, priced: true });
    expect(itemTemplateColumnRole("P.U. HT")).toEqual({ role: null, priced: true });
    expect(itemTemplateColumnRole("Montant HT")).toEqual({ role: null, priced: true });
  });

  it("gives a role to one column only, the member's choice moving it", () => {
    const columns = guessItemTemplateColumns(["Désignation", "Libellé", "Unité"]);
    expect(columns.map(({ role }) => role)).toEqual(["label", null, "unit"]);
    expect(assignItemTemplateColumn(columns, 1, "label").map(({ role }) => role)).toEqual([null, "label", "unit"]);
  });

  it("finds the heading row under a title block", () => {
    const matrix = [["Bordereau fictif"], [], ["Code", "Désignation", "U", "Qté", "PU"], ["", "Réseaux", "", "", ""]];
    expect(itemTemplateHeaderRowIndex(matrix)).toBe(2);
    expect(itemTemplateHeaderRowIndex(matrix, 1)).toBe(0);
  });
});

describe("reading item template rows", () => {
  it("reads the export back into the same lines, identifiers and references included", () => {
    const reading = read([[...ITEM_TEMPLATE_EXPORT_HEADERS], ...itemTemplateExportRows(sample)]);
    expect(reading.shape).toBe("families");
    expect(reading.errors).toEqual([]);
    // An exported line states its base whole: an empty one stays empty, whatever its unit.
    expect(reading.deducedBases).toBe(0);
    const merged = mergeItemTemplateImport(sample, reading.families, company);
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition).toEqual(sample);
    expect({ added: merged.added, updated: merged.updated, removed: merged.removed }).toEqual({ added: 0, updated: 3, removed: 0 });
  });

  it("round-trips the shipped template through an Excel file, cell for cell", async () => {
    const shipped = itemTemplateDefinitionFromTemplate(PLUMBING_TEMPLATE);
    const blob = await itemTemplateWorkbook(shipped);
    const file = await readItemTemplateFile({ name: "gabarit.xlsx", size: blob.size, arrayBuffer: () => blob.arrayBuffer() });
    if (!("kind" in file) || file.kind !== "sheets") throw new Error("Expected sheets");
    const merged = mergeItemTemplateImport({ ...shipped, families: [{ id: "postes", title: "Postes", lines: [] }] },
      read(file.sheet.matrix).families, company);
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families).toEqual(shipped.families);
    expect(diffItemTemplateDefinitions(shipped, merged.definition)).toEqual({ added: [], removed: [], changed: [] });
  });

  it("opens a family at each designation without a unit in a quote-like list, quantities and prices ignored", () => {
    const reading = read([
      ["Code", "Désignation", "U", "Qté", "PU HT"],
      ["", "Évacuations", "", "", ""],
      ["K_TuyPVCDi_100", "Tube PVC Ø 100", "ml", "12", "8,50"],
      ["K_TuyPVCDi_100", "Tube  PVC Ø 100", "ML", "3", "8,50"],
      ["", "Regard 40 × 40", "u", "2", "40"],
      ["", "", "", "", "1 234,00"],
      ["K_Siphon", "Siphon de sol", "", "", ""],
      ["", "Appareils", "", "", ""],
      ["Car.bri.250", "Lavabo céramique", "u", "6", "90"],
      ["", "lavabo  CÉRAMIQUE", "U", "1", "90"],
    ]);
    expect(reading.shape).toBe("headings");
    expect(reading.errors).toEqual([]);
    // A designation with a reference and no unit is a line, not a family.
    expect(reading.families.map(({ title, lines }) => [title, lines.map(({ label, expectedUnit, reference }) =>
      [label, expectedUnit, reference ?? null])])).toEqual([
      ["Évacuations", [["Tube PVC Ø 100", "ml", "K_TuyPVCDi_100"], ["Regard 40 × 40", "u", null], ["Siphon de sol", null, "K_Siphon"]]],
      ["Appareils", [["Lavabo céramique", "u", "Car.bri.250"], ["lavabo  CÉRAMIQUE", "U", null]]],
    ]);
    expect(reading.collapsed).toEqual([{ row: 4, message: "Même poste que la ligne 3 : regroupé." }]);
  });

  it("keeps two lines of one family that share a reference, and two rows naming different identifiers", () => {
    const shared: ItemTemplateDefinition = { contract: 1, title: "Cuivre", families: [{ id: "sanitaires", title: "Sanitaires", lines: [
      { id: "tube-ef", label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null, qualifiers: { network: "EF" }, synonyms: [], reference: "CU1416" },
      { id: "tube-ecs", label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null, qualifiers: { network: "ECS" }, synonyms: [], reference: "CU1416" },
      { id: "tube-bis", label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null, qualifiers: { network: "ECS" }, synonyms: [], reference: "CU1416" },
    ] }] };
    const reading = read([[...ITEM_TEMPLATE_EXPORT_HEADERS], ...itemTemplateExportRows(shared)]);
    expect(reading.collapsed).toEqual([]);
    const merged = mergeItemTemplateImport(shared, reading.families, { ...company, reservedLineIds: new Set(["tube-ef", "tube-ecs", "tube-bis"]) });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition).toEqual(shared);
    expect(merged.removed).toBe(0);
  });

  it("keeps a synonym holding « ; » or a backslash whole through an export and an import, and splits a cell typed by hand", () => {
    const tricky: ItemTemplateDefinition = { contract: 1, title: "Synonymes", families: [{ id: "reseaux", title: "Réseaux", lines: [
      { id: "tube", label: "Tube cuivre", expectedUnit: "m", measurementBasis: null, qualifiers: {}, synonyms: ["Tube; cuivre", "a\\b", "Cu"] }] }] };
    const reading = read([[...ITEM_TEMPLATE_EXPORT_HEADERS], ...itemTemplateExportRows(tricky)]);
    expect(reading.families[0]!.lines[0]!.synonyms).toEqual(["Tube; cuivre", "a\\b", "Cu"]);
    const merged = mergeItemTemplateImport(tricky, reading.families, company);
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition).toEqual(tricky);
    expect(splitItemTemplateSynonyms("Vasque ; Lave-mains")).toEqual(["Vasque", "Lave-mains"]);
    expect(splitItemTemplateSynonyms("Raccord 1\\2 ; PER")).toEqual(["Raccord 1\\2", "PER"]);
  });

  it("collapses a repeated designation, unit and DN without a reference", () => {
    const reading = read([
      ["Famille", "Désignation", "Unité", "DN"],
      ["Réseaux", "Tube cuivre", "m", "22"],
      ["Réseaux", "Tube  cuivre", "M", "22"],
      ["Réseaux", "Tube cuivre", "m", "28"],
    ]);
    expect(reading.families[0]!.lines.map(({ qualifiers }) => qualifiers.diameter)).toEqual(["22", "28"]);
    expect(reading.collapsed.map(({ row }) => row)).toEqual([3]);
  });

  it("puts the lines before any family in « Postes », counted, and keeps collapsing and refusing as before", () => {
    const matrix = [
      ["Famille", "ID poste", "Désignation", "Unité"],
      ["", "", "Tube PER Ø16", "ml"],
      ["", "", "tube per Ø16", "ML"],
      ["", "per", "Tube PER Ø20", "ml"],
      ["", "per", "Tube PER Ø20", "u"],
      ["", "", "", "ml"],
      ["Chauffage", "", "Radiateur acier", "u"],
      ["", "", "Robinet thermostatique", "u"],
    ];
    const reading = readItemTemplateRows(matrix, guessItemTemplateColumns(matrix[0]!), 0);
    expect(reading.families.map(({ title, lines }) => [title, lines.map(({ label }) => label)])).toEqual([
      ["Postes", ["Tube PER Ø16", "Tube PER Ø20"]],
      ["Chauffage", ["Radiateur acier", "Robinet thermostatique"]],
    ]);
    expect(reading.unfiled).toBe(2);
    expect(reading.collapsed).toEqual([{ row: 3, message: "Même poste que la ligne 2 : regroupé." }]);
    expect(reading.errors).toEqual([
      { row: 5, conflictingIdRow: 4, message: "Même ID poste que la ligne 4 avec une autre définition." },
      { row: 6, message: "Désignation manquante." },
    ]);
  });

  it("deduces a missing base of measurement from the unit, a written base winning", () => {
    const reading = read([
      ["Famille", "Désignation", "Unité", "Base de mesure"],
      ["Réseaux", "Tube PER Ø16", "ml", ""],
      ["", "Tube cuivre 14/16", "mètre linéaire", ""],
      ["", "Nourrice 4 départs", "U", ""],
      ["", "Kit de chasse", "ens", ""],
      ["", "Faïence murale", "m²", ""],
      ["", "Gaine technique", "ml", "Hauteur d’étage"],
      ["", "Mise en service", "forfait", ""],
      ["", "Raccord", "", ""],
    ]);
    expect(reading.errors).toEqual([]);
    expect(reading.families[0]!.lines.map(({ label, measurementBasis }) => [label, measurementBasis])).toEqual([
      ["Tube PER Ø16", PIPE_BASIS], ["Tube cuivre 14/16", PIPE_BASIS], ["Nourrice 4 départs", COUNT_BASIS],
      ["Kit de chasse", COUNT_BASIS], ["Faïence murale", SURFACE_BASIS], ["Gaine technique", "Hauteur d’étage"],
      ["Mise en service", null], ["Raccord", null],
    ]);
    expect(reading.deducedBases).toBe(5);
  });

  it("compares rows on their effective base: a written base matches an empty one its unit implies, and is kept", () => {
    const reading = read([
      ["Famille", "ID poste", "Désignation", "Unité", "Base de mesure"],
      ["Réseaux", "", "Tube PER Ø16", "ml", ""],
      ["Réseaux", "", "Tube PER Ø16", "ml", PIPE_BASIS],
      ["Réseaux", "vanne", "Vanne", "u", ""],
      ["Réseaux", "", "Coude", "u", ""],
    ]);
    expect(reading.errors).toEqual([]);
    expect(reading.collapsed).toEqual([{ row: 3, message: "Même poste que la ligne 2 : regroupé." }]);
    // A row naming its « ID poste » under a « Base de mesure » column is an exported line: its empty base stays empty.
    expect(reading.families[0]!.lines.map(({ label, measurementBasis }) => [label, measurementBasis])).toEqual([
      ["Tube PER Ø16", PIPE_BASIS], ["Vanne", null], ["Coude", COUNT_BASIS]]);
    // Only the base no row wrote is deduced.
    expect(reading.deducedBases).toBe(1);
  });

  it("collapses a row without an ID into a later identical one naming its ID, whatever the base column", () => {
    const withBasis = read([
      ["Famille", "ID poste", "Désignation", "Unité", "Base de mesure"],
      ["Réseaux", "", "Tube cuivre", "ml", ""],
      ["Réseaux", "tube-cu", "Tube cuivre", "ml", ""],
    ]);
    expect(withBasis.errors).toEqual([]);
    expect(withBasis.collapsed).toEqual([{ row: 3, message: "Même poste que la ligne 2 : regroupé." }]);
    // The line names its « ID poste » under a « Base de mesure » column: an exported line, its empty base kept.
    expect(withBasis.families[0]!.lines.map(({ id, measurementBasis }) => [id, measurementBasis])).toEqual([["tube-cu", null]]);
    expect(withBasis.deducedBases).toBe(0);

    const withoutBasis = read([
      ["Famille", "ID poste", "Désignation", "Unité"],
      ["Réseaux", "", "Tube cuivre", "ml"],
      ["Réseaux", "tube-cu", "Tube cuivre", "ml"],
    ]);
    expect(withoutBasis.errors).toEqual([]);
    expect(withoutBasis.collapsed).toEqual([{ row: 3, message: "Même poste que la ligne 2 : regroupé." }]);
    expect(withoutBasis.families[0]!.lines.map(({ id, measurementBasis }) => [id, measurementBasis])).toEqual([["tube-cu", PIPE_BASIS]]);
    expect(withoutBasis.deducedBases).toBe(1);
  });

  it("keeps a written base over an empty one under one ID, and refuses two different written bases", () => {
    const written = read([
      ["Famille", "ID poste", "Désignation", "Unité", "Base de mesure"],
      ["Réseaux", "tube-cu", "Tube cuivre", "ml", ""],
      ["Réseaux", "tube-cu", "Tube cuivre", "ml", PIPE_BASIS],
    ]);
    expect(written.errors).toEqual([]);
    expect(written.collapsed).toEqual([{ row: 3, message: "Même poste que la ligne 2 : regroupé." }]);
    expect(written.families[0]!.lines.map(({ id, measurementBasis }) => [id, measurementBasis])).toEqual([["tube-cu", PIPE_BASIS]]);

    const conflicting = read([
      ["Famille", "ID poste", "Désignation", "Unité", "Base de mesure"],
      ["Réseaux", "tube-cu", "Tube cuivre", "ml", PIPE_BASIS],
      ["Réseaux", "tube-cu", "Tube cuivre", "ml", "Longueur hors raccords"],
    ]);
    expect(conflicting.errors).toEqual([{ row: 3, conflictingIdRow: 2, message: "Même ID poste que la ligne 2 avec une autre définition." }]);
    expect(conflicting.families[0]!.lines.map(({ measurementBasis }) => measurementBasis)).toEqual([PIPE_BASIS]);
  });

  it("lists each row in error with its spreadsheet row number, the others still read", () => {
    const reading = readItemTemplateRows([
      ["Famille", "ID poste", "Désignation", "Unité", "Référence"],
      ["Réseaux", "", "Tube cuivre", "m", ""],
      ["Réseaux", "", "", "m", ""],
      ["Réseaux", "Tube_Cuivre", "Tube inox", "m", ""],
      ["Réseaux", "", "Tube acier", "m", "K".repeat(65)],
      ["Réseaux", "", "Tube PER", "mètre linéaire posé", ""],
      ["", "", "Tube PEHD", "m", ""],
    ], guessItemTemplateColumns(["Famille", "ID poste", "Désignation", "Unité", "Référence"]), 0, (index) => index + 4);
    expect(reading.errors).toEqual([
      { row: 6, message: "Désignation manquante." },
      { row: 7, message: "ID poste « Tube_Cuivre » invalide : lettres minuscules, chiffres et tirets, 64 caractères au plus" },
      { row: 8, message: "Référence : 64 caractères au plus" },
      { row: 9, message: "Unité : 16 caractères au plus" },
    ]);
    // A row without a family takes the family of the row above it (merged cells).
    expect(reading.families[0]!.lines.map(({ label }) => label)).toEqual(["Tube cuivre", "Tube PEHD"]);
  });

  it.each([
    ["names its family on the first row", [["Famille", "Désignation", "Unité"],
      ["A", "Tube", "u"], ["B", "Vanne", "u", "EXTRA"], ["", "Coude", "u"], ["C", "Té", "u"]], 3],
    ["repeats the family above", [["Famille", "Désignation", "Unité"],
      ["A", "Tube", "u"], ["A", "Vanne", "u", "EXTRA"], ["", "Coude", "u"], ["C", "Té", "u"]], null],
    ["is a heading row", [["Désignation", "Unité"],
      ["A", ""], ["Tube", "u"], ["B", "", "EXTRA"], ["Coude", "u"], ["C", ""], ["Té", "u"]], 4],
    ["is a line under a heading row", [["Désignation", "Unité"],
      ["A", ""], ["Tube", "u"], ["Vanne", "u", "EXTRA"], ["Coude", "u"], ["C", ""], ["Té", "u"]], null],
  ])("files the rows under a refused one in the right family when it %s", (_name, matrix, opens) => {
    const reading = readItemTemplateRows(matrix, guessItemTemplateColumns(matrix[0]!), 0, undefined, undefined, rowsPastHeadings(matrix, 0));
    expect(reading.families.map(({ title, lines }) => [title, lines.map(({ label }) => label)]))
      .toEqual([["A", opens ? ["Tube"] : ["Tube", "Coude"]], ["C", ["Té"]]]);
    expect(reading.errors.slice(1)).toEqual(opens
      ? [{ row: opens + 1, message: `Non repris : famille de la ligne ${opens} en erreur.` }] : []);
  });

  it("keeps the ID poste of a later row collapsed into an earlier identical one", () => {
    const reading = read([
      ["Famille", "ID poste", "Désignation", "Unité"],
      ["Réseaux", "", "Tube cuivre", "m"],
      ["Réseaux", "tube-cu", "Tube cuivre", "m"],
    ]);
    expect(reading.collapsed).toEqual([{ row: 3, message: "Même poste que la ligne 2 : regroupé." }]);
    expect(reading.families[0]!.lines.map(({ id }) => id)).toEqual(["tube-cu"]);
  });

  it("collapses a repeated ID poste into that line and keeps two identifiers apart", () => {
    const reading = read([
      ["Famille", "ID poste", "Désignation", "Unité"],
      ["Réseaux", "a", "Tube cuivre", "m"],
      ["Réseaux", "b", "Tube cuivre", "m"],
      ["Réseaux", "b", "Tube cuivre", "m"],
    ]);
    expect(reading.families[0]!.lines.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(reading.collapsed).toEqual([{ row: 4, message: "Même poste que la ligne 3 : regroupé." }]);
    const merged = mergeItemTemplateImport(sample, reading.families, company);
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families.flatMap(({ lines }) => lines.map(({ id }) => id))).toEqual(["a", "b"]);
  });

  it("collapses a repeated ID poste only when the rows define the same line whole, and lists the other as an error", () => {
    const headers = ["Famille", "ID poste", "Désignation", "Unité", "Base de mesure", "Synonymes"];
    const same = read([headers,
      ["Réseaux", "tube", "Tube cuivre", "m", "Longueur suivant axe", "Cuivre; Cu"],
      ["Réseaux", "tube", "Tube  cuivre", "M", "longueur suivant axe", "cu;Cuivre"],
    ]);
    expect(same.errors).toEqual([]);
    expect(same.collapsed).toEqual([{ row: 3, message: "Même poste que la ligne 2 : regroupé." }]);
    expect(same.families[0]!.lines).toHaveLength(1);
    for (const changed of [
      ["Réseaux", "tube", "Tube cuivre", "m", "Longueur hors raccords", "Cuivre; Cu"],
      ["Réseaux", "tube", "Tube cuivre", "m", "Longueur suivant axe", "Cuivre"],
    ]) {
      const reading = read([headers, ["Réseaux", "tube", "Tube cuivre", "m", "Longueur suivant axe", "Cuivre; Cu"], changed]);
      expect(reading.errors).toEqual([{ row: 3, conflictingIdRow: 2, message: "Même ID poste que la ligne 2 avec une autre définition." }]);
      expect(reading.families[0]!.lines.map(({ measurementBasis }) => measurementBasis)).toEqual(["Longueur suivant axe"]);
    }
  });

  it("lets a row without an ID collapse into a later row's ID only when both define the same line whole", () => {
    const headers = ["Famille", "ID poste", "Désignation", "Unité", "Base de mesure"];
    const same = read([headers, ["Réseaux", "", "Tube", "m", "Longueur suivant axe"], ["Réseaux", "tube", "Tube", "m", "Longueur suivant axe"]]);
    expect(same.errors).toEqual([]);
    expect(same.families[0]!.lines.map(({ id, measurementBasis }) => [id, measurementBasis])).toEqual([["tube", "Longueur suivant axe"]]);
    const different = read([headers, ["Réseaux", "", "Tube", "m", "Longueur suivant axe"], ["Réseaux", "tube", "Tube", "m", "Longueur hors raccords"]]);
    expect(different.errors).toEqual([{ row: 3, conflictingIdRow: 2, message: "Même poste que la ligne 2 avec une autre définition." }]);
    expect(different.collapsed).toEqual([]);
    expect(different.families[0]!.lines.map(({ id, measurementBasis }) => [id ?? null, measurementBasis])).toEqual([[null, "Longueur suivant axe"]]);
  });

  it("refuses a second row of the same ID poste with other content", () => {
    const reading = read([
      ["Famille", "ID poste", "Désignation", "Unité"],
      ["Réseaux", "tube-cu", "Tube cuivre", "m"],
      ["Appareils", "tube-cu", "Lavabo", "u"],
    ]);
    expect(reading.errors).toEqual([{ row: 3, message: "ID poste « tube-cu » déjà employé ligne 2." }]);
  });

  it("names a JSON definition's errors in French", () => {
    const unknown = structuredClone(sample) as unknown as { families: Array<{ lines: Array<Record<string, unknown>> }> };
    unknown.families[0]!.lines[0]!.couleur = "rouge";
    unknown.families[0]!.lines[1]!.synonyms = [12];
    expect(readItemTemplateDefinition(unknown).errors).toEqual([
      { row: null, where: "Famille 1, poste 1", message: "Clé inconnue : couleur" },
      { row: null, where: "Famille 1, poste 2", message: "Synonyme : un texte est attendu." },
    ]);
    expect(readItemTemplateDefinition({ ...sample, contract: 2 }).errors).toEqual([
      { row: null, where: "Définition", message: "Version du contrat non prise en charge : exportez de nouveau le gabarit." }]);
  });

  it("reads a JSON definition, or names where it is invalid", () => {
    expect(readItemTemplateDefinition(JSON.parse(JSON.stringify(sample))).families.flatMap(({ lines }) => lines.map(({ id }) => id)))
      .toEqual(["tube-pvc-100", "regard-40", "lavabo"]);
    const invalid = structuredClone(sample);
    invalid.families[1]!.lines[0]!.label = "";
    expect(readItemTemplateDefinition(invalid).errors).toEqual([
      { row: null, where: "Famille 2, poste 1", message: "Désignation : champ obligatoire." }]);
  });
});

describe("merging an import into the editor", () => {
  // A line the 8-column file to fill cannot say whole: its convention, scope and base have no column there.
  const chute: ItemTemplateDefinition = { contract: 1, title: "Gabarit", families: [
    { id: "evacuations", title: "Évacuations", lines: [
      { id: "chute-pvc-100", label: "Chute PVC Ø100", expectedUnit: "ml", measurementBasis: "Longueur hors raccords",
        qualifiers: { network: "EV", material: "PVC", diameter: "Ø100", convention: "Chute verticale", scope: "Logements" },
        synonyms: ["Descente EV"], reference: "K_PVC_100" },
      { id: "regard", label: "Regard 40 × 40", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] },
    ] },
  ] };
  const fromFile = (matrix: string[][], mode: "add" | "replace") => {
    const reading = read(matrix);
    expect(reading.errors).toEqual([]);
    const merged = mergeItemTemplateImport(chute, reading.families, { ...company, mode, fields: reading.fields });
    if ("refusal" in merged) throw new Error(merged.refusal);
    return merged;
  };

  it.each(["add", "replace"] as const)("keeps what a file without the column does not say, and takes what it says (%s)", (mode) => {
    const matrix = itemTemplateSheetRows(chute, ITEM_TEMPLATE_SKELETON_HEADERS);
    const synonyms = matrix[0]!.indexOf("Synonymes");
    matrix[1]![synonyms] = "Descente EV; Chute EV";
    const merged = fromFile(matrix, mode);
    expect({ added: merged.added, removed: merged.removed }).toEqual({ added: 0, removed: 0 });
    expect(merged.definition.families[0]!.lines).toEqual([
      { ...chute.families[0]!.lines[0]!, synonyms: ["Descente EV", "Chute EV"] },
      // A line without a base takes the one its unit implies.
      { ...chute.families[0]!.lines[1]!, measurementBasis: COUNT_BASIS },
    ]);
    expect(merged.deducedBases).toBe(1);
  });

  it("clears a field whose column the file has with an empty cell", () => {
    const matrix = itemTemplateSheetRows(chute);
    matrix[1]![matrix[0]!.indexOf("Convention")] = "";
    const merged = fromFile(matrix, "replace");
    const qualifiers = { ...chute.families[0]!.lines[0]!.qualifiers };
    delete qualifiers.convention;
    expect(merged.definition.families[0]!.lines[0]).toEqual({ ...chute.families[0]!.lines[0]!, qualifiers });
    // The export says every field: the regard keeps its empty base.
    expect(merged.definition.families[0]!.lines[1]).toEqual(chute.families[0]!.lines[1]);
    expect(merged.deducedBases).toBe(0);
  });

  const rows = [
    ["Famille", "Référence", "Désignation", "Unité"],
    ["Évacuations", "K_TuyPVCDi_100", "Tube PVC Ø 100 renforcé", "ml"],
    ["Évacuations", "", "Siphon de sol", "u"],
    ["Chauffage", "", "Radiateur acier", "u"],
  ];

  it("adds to the editor's lines, the same reference in the same family keeping its line", () => {
    const merged = mergeItemTemplateImport(sample, read(rows).families, { ...company, mode: "add", reservedLineIds: new Set(["siphon-de-sol"]) });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families.map(({ id, lines }) => [id, lines.map((line) => line.id)])).toEqual([
      ["evacuations", ["tube-pvc-100", "regard-40", "siphon-de-sol-2"]],
      ["appareils", ["lavabo"]],
      ["chauffage", ["radiateur-acier"]],
    ]);
    expect(merged.definition.families[0]!.lines[0]!.label).toBe("Tube PVC Ø 100 renforcé");
    expect({ added: merged.added, updated: merged.updated, removed: merged.removed }).toEqual({ added: 2, updated: 1, removed: 0 });
    expect(itemTemplateDefinitionSchema.safeParse(merged.definition).success).toBe(true);
  });

  it("replaces the editor's lines, a re-imported line keeping its identity", () => {
    const merged = mergeItemTemplateImport(sample, read(rows).families, company);
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families.map(({ id, lines }) => [id, lines.map((line) => line.id)])).toEqual([
      ["evacuations", ["tube-pvc-100", "siphon-de-sol"]],
      ["chauffage", ["radiateur-acier"]],
    ]);
    expect({ added: merged.added, updated: merged.updated, removed: merged.removed }).toEqual({ added: 2, updated: 1, removed: 2 });
  });

  it("fills a new template without keeping its empty first family", () => {
    const empty: ItemTemplateDefinition = { contract: 1, title: "", families: [{ id: "postes", title: "Postes", lines: [] }] };
    const merged = mergeItemTemplateImport(empty, read(rows).families, { ...company, mode: "add" });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families.map(({ title }) => title)).toEqual(["Évacuations", "Chauffage"]);
  });

  it("never swaps two lines that differ only by a discriminant, whatever their order in the file", () => {
    const tubes: ItemTemplateDefinition = { contract: 1, title: "Cuivre", families: [{ id: "sanitaires", title: "Sanitaires", lines: [
      { id: "tube-ef", label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null, qualifiers: { network: "EF" }, synonyms: [], reference: "CU1416" },
      { id: "tube-ecs", label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null, qualifiers: { network: "ECS" }, synonyms: [], reference: "CU1416" },
    ] }] };
    for (const reference of ["CU1416", ""]) {
      const merged = mergeItemTemplateImport(reference ? tubes : { ...tubes, families: [{ ...tubes.families[0]!,
        lines: tubes.families[0]!.lines.map((line) => ({ ...line, reference: undefined })) }] }, read([
        ["Famille", "Référence", "Désignation", "Unité", "Réseau"],
        ["Sanitaires", reference, "Tube cuivre 14/16", "ml", "ECS"],
        ["Sanitaires", reference, "Tube cuivre 14/16", "ml", "EF"],
      ]).families, company);
      if ("refusal" in merged) throw new Error(merged.refusal);
      expect(merged.definition.families[0]!.lines.map(({ id, qualifiers }) => [id, qualifiers.network])).toEqual([
        ["tube-ecs", "ECS"], ["tube-ef", "EF"]]);
      expect(merged.removed).toBe(0);
    }
  });

  it("refuses « Remplacer » itself while rows of the file are in error or the file may not be read whole, and still adds", () => {
    const families = read([["Famille", "Désignation", "Unité"], ["Évacuations", "Regard 40 × 40", "u"]]).families;
    expect(mergeItemTemplateImport(sample, families, { ...company, rowErrors: 1 })).toEqual({
      refusal: "« Remplacer » est indisponible tant que des lignes du fichier sont en erreur : leurs postes seraient retirés. Rien n’a été repris." });
    expect(mergeItemTemplateImport(sample, families, { ...company, incompleteRead: true })).toEqual({
      refusal: "« Remplacer » est indisponible : le fichier n’a peut-être pas été lu en entier, et les postes des lignes non lues seraient retirés. Rien n’a été repris." });
    expect("definition" in mergeItemTemplateImport(sample, families, { ...company, mode: "add", incompleteRead: true })).toBe(true);
    const added = mergeItemTemplateImport(sample, families, { ...company, mode: "add", rowErrors: 1 });
    if ("refusal" in added) throw new Error(added.refusal);
    expect(added.definition.families.flatMap(({ lines }) => lines.map(({ id }) => id))).toEqual(["tube-pvc-100", "regard-40", "lavabo"]);
  });

  it("never gives an unchanged line's identity to a new line listed before it", () => {
    const tube = (network: string) => ({ label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { network, diameter: "DN14" }, synonyms: [], reference: "CU1416" });
    const editor: ItemTemplateDefinition = { contract: 1, title: "Cuivre", families: [{ id: "sanitaires", title: "Sanitaires", lines: [
      { id: "tube-ef", ...tube("EF") }] }] };
    const file = [{ title: "Sanitaires", lines: [{ row: 2, ...tube("ECS") }, { row: 3, ...tube("EF") }] }];
    for (const mode of ["add", "replace"] as const) {
      const merged = mergeItemTemplateImport(editor, file, { ...company, mode, reservedLineIds: new Set(["tube-ef"]) });
      if ("refusal" in merged) throw new Error(merged.refusal);
      expect(merged.definition.families[0]!.lines.map(({ id, qualifiers }) => [id, qualifiers.network])).toEqual(
        mode === "add" ? [["tube-ef", "EF"], ["tube-cuivre-14-16", "ECS"]] : [["tube-cuivre-14-16", "ECS"], ["tube-ef", "EF"]]);
      expect({ added: merged.added, updated: merged.updated, removed: merged.removed }).toEqual({ added: 1, updated: 1, removed: 0 });
    }
  });

  it("matches DN14 ECS listed before DN14 EF, both known, by their full key", () => {
    const tube = (id: string, network: string) => ({ id, label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { network, diameter: "DN14" }, synonyms: [], reference: "CU1416" });
    const editor: ItemTemplateDefinition = { contract: 1, title: "Cuivre", families: [{ id: "sanitaires", title: "Sanitaires",
      lines: [tube("tube-ef", "EF"), tube("tube-ecs", "ECS")] }] };
    const file = [{ title: "Sanitaires", lines: [tube("", "ECS"), tube("", "EF")].map((line, index) => ({ ...line, id: undefined, row: index + 2 })) }];
    const merged = mergeItemTemplateImport(editor, file, company);
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families[0]!.lines.map(({ id, qualifiers }) => [id, qualifiers.network])).toEqual([["tube-ecs", "ECS"], ["tube-ef", "EF"]]);
  });

  it("keeps each line's identity when a file corrects the references of two lines that differ by their network", () => {
    const tube = (network: string, reference: string) => ({ label: "Tube cuivre 14/16", expectedUnit: "ml", measurementBasis: null,
      qualifiers: { network, diameter: "DN14" }, synonyms: [], reference });
    const editor: ItemTemplateDefinition = { contract: 1, title: "Cuivre", families: [{ id: "sanitaires", title: "Sanitaires",
      lines: [{ id: "tube-ef", ...tube("EF", "R1") }, { id: "tube-ecs", ...tube("ECS", "R2") }] }] };
    const file = [{ title: "Sanitaires", lines: [{ row: 2, ...tube("EF", "R2") }, { row: 3, ...tube("ECS", "R1") }] }];
    for (const mode of ["add", "replace"] as const) {
      const merged = mergeItemTemplateImport(editor, file, { ...company, mode });
      if ("refusal" in merged) throw new Error(merged.refusal);
      expect(merged.definition.families[0]!.lines.map(({ id, qualifiers, reference }) => [id, qualifiers.network, reference]))
        .toEqual([["tube-ef", "EF", "R2"], ["tube-ecs", "ECS", "R1"]]);
      expect({ added: merged.added, updated: merged.updated, removed: merged.removed }).toEqual({ added: 0, updated: 2, removed: 0 });
    }
  });

  it("reserves every identifier the file names before matching a line by its reference", () => {
    const lavabo: ItemTemplateDefinition = { contract: 1, title: "T", families: [{ id: "sanitaires", title: "Sanitaires", lines: [
      { id: "a", label: "Lavabo", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [], reference: "K1" }] }] };
    const merged = mergeItemTemplateImport(lavabo, read([
      ["Famille", "ID poste", "Référence", "Désignation", "Unité"],
      ["Sanitaires", "", "K1", "Vasque", "u"],
      ["Sanitaires", "a", "K2", "Lavabo", "u"],
    ]).families, { ...company, reservedLineIds: new Set(["a"]) });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families[0]!.lines.map(({ id, label, reference }) => [id, label, reference])).toEqual([
      ["vasque", "Vasque", "K1"], ["a", "Lavabo", "K2"]]);
  });

  it("finds a quote-like list's lines again by family, designation, unit and DN, without retiring or repeating them", () => {
    const quote = [["Désignation", "U", "DN"], ["Évacuations", "", ""], ["Tube PVC", "ml", "100"], ["Regard 40 × 40", "u", ""],
      ["Appareils", "", ""], ["Lavabo céramique", "u", ""]];
    const first = mergeItemTemplateImport(sample, read(quote).families, company);
    if ("refusal" in first) throw new Error(first.refusal);
    const published = first.definition;
    const again = mergeItemTemplateImport(published, read(quote).families, company);
    if ("refusal" in again) throw new Error(again.refusal);
    expect(again.definition).toEqual(published);
    expect({ added: again.added, updated: again.updated, removed: again.removed }).toEqual({ added: 0, updated: 3, removed: 0 });
    const added = mergeItemTemplateImport(published, read(quote).families, { ...company, mode: "add" });
    if ("refusal" in added) throw new Error(added.refusal);
    expect(added.definition).toEqual(published);
  });

  it("keeps two families of one title apart by their identifiers through an export and an import", () => {
    const twins: ItemTemplateDefinition = { contract: 1, title: "Réseaux d’essai", families: [
      { id: "a", title: "Réseaux", lines: [{ id: "tube-ef", label: "Tube EF", expectedUnit: "m", measurementBasis: null, qualifiers: {}, synonyms: [] }] },
      { id: "b", title: "Réseaux", lines: [{ id: "tube-ecs", label: "Tube ECS", expectedUnit: "m", measurementBasis: null, qualifiers: {}, synonyms: [] }] },
    ] };
    for (const mode of ["replace", "add"] as const) {
      const merged = mergeItemTemplateImport(twins, read([[...ITEM_TEMPLATE_EXPORT_HEADERS], ...itemTemplateExportRows(twins)]).families,
        { ...company, mode });
      if ("refusal" in merged) throw new Error(merged.refusal);
      expect(merged.definition).toEqual(twins);
    }
  });

  it("matches a family by its identifier, else its title, and gives it the file's title in both modes", () => {
    for (const mode of ["add", "replace"] as const) {
      const merged = mergeItemTemplateImport(sample, read([
        ["Famille", "ID famille", "Désignation", "Unité"],
        ["Évacuations EU/EV", "evacuations", "Regard 40 × 40", "u"],
        ["APPAREILS", "", "Lavabo céramique", "u"],
      ]).families, { ...company, mode });
      if ("refusal" in merged) throw new Error(merged.refusal);
      expect(merged.definition.families.map(({ id, title }) => [id, title])).toEqual([
        ["evacuations", "Évacuations EU/EV"], ["appareils", "APPAREILS"]]);
      expect(merged.definition.families[1]!.lines.map(({ id }) => id)).toEqual(["lavabo"]);
    }
  });

  it("gives a retired company line a new identifier", () => {
    const merged = mergeItemTemplateImport(sample, [{ title: "Appareils", lines: [{ row: 2, id: "baignoire", label: "Baignoire",
      expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] }] }],
    { ...company, mode: "add", retiredLineIds: new Set(["baignoire"]) });
    if ("refusal" in merged) throw new Error(merged.refusal);
    expect(merged.definition.families[1]!.lines.map(({ id }) => id)).toEqual(["lavabo", "baignoire-2"]);
    expect(merged.notes).toEqual([{ row: 2, message: "ID poste « baignoire » retiré du gabarit : un nouvel identifiant est attribué." }]);
  });

  it("refuses, all or none, an import beyond the template's limits", () => {
    const many = Array.from({ length: 1_001 }, (_, index) => ["Réseaux", `Tube ${index}`, "m"]);
    expect(mergeItemTemplateImport(sample, read([["Famille", "Désignation", "Unité"], ...many]).families, company))
      .toEqual({ refusal: "Le gabarit compterait 1001 postes : 1 000 au plus. Rien n’a été repris." });
    const families = Array.from({ length: 51 }, (_, index) => [`Famille ${index}`, "Tube", "m"]);
    expect(mergeItemTemplateImport(sample, read([["Famille", "Désignation", "Unité"], ...families]).families, company))
      .toEqual({ refusal: "Le gabarit compterait 51 familles : 50 au plus. Rien n’a été repris." });
    expect(mergeItemTemplateImport(sample, [], company)).toEqual({ refusal: "Aucun poste à reprendre dans ce fichier." });
  });
});
