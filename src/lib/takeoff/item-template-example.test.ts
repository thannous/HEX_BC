import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { itemTemplateDefinitionSchema, type ItemTemplateDefinition } from "./item-template";
import { guessItemTemplateColumns, itemTemplateHeaderRowIndex } from "./item-template-columns";
import {
  ITEM_TEMPLATE_EXAMPLE, ITEM_TEMPLATE_SKELETON_FILE_NAME, ITEM_TEMPLATE_SKELETON_HEADERS, itemTemplateExampleGuideRows,
  itemTemplateSkeletonWorkbook,
} from "./item-template-example";
import { ITEM_TEMPLATE_EXPORT_HEADERS } from "./item-template-file";
import { ITEM_TEMPLATE_GUIDE_SHEET_NAME, readItemTemplateFile, type ItemTemplateFileContent } from "./item-template-file-read";
import { freshItemTemplateId } from "./item-template-ids";
import { itemTemplateNothingToTake, readItemTemplateRows } from "./item-template-import";
import { mergeItemTemplateImport, type ItemTemplateImportMode } from "./item-template-merge";
import { COUNT_BASIS, PIPE_BASIS } from "./measurement-basis";

// The file to fill a member downloads, read back as the dialog reads a picked file. Ways it could mislead: a column the
// import no longer recognises, the example or the guide read in place of an unfilled « Gabarit », a pasted list refused
// for want of a family, a base of measurement left empty without a word, a list read twice that duplicates its lines.
async function skeletonBytes() {
  return new Uint8Array(await (await itemTemplateSkeletonWorkbook()).arrayBuffer());
}

/** The file to fill with `rows` written under the « Gabarit » headings, as a member pastes them. */
async function filledSkeleton(rows: string[][]) {
  const book = XLSX.read(await skeletonBytes(), { type: "array" });
  XLSX.utils.sheet_add_aoa(book.Sheets.Gabarit!, rows, { origin: "A2" });
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

function picked(bytes: Uint8Array) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return { name: ITEM_TEMPLATE_SKELETON_FILE_NAME, size: buffer.byteLength, arrayBuffer: async () => buffer };
}

async function sheetsOf(bytes: Uint8Array) {
  const content = await readItemTemplateFile(picked(bytes));
  if ("refusal" in content || content.kind !== "sheets") throw new Error(JSON.stringify(content));
  return content;
}

/** The selected sheet read as the dialog reads it: its heading row, the columns recognised, its rows. */
function readSelected(content: Extract<ItemTemplateFileContent, { kind: "sheets" }>) {
  const { matrix } = content.sheet;
  const header = itemTemplateHeaderRowIndex(matrix);
  const columns = guessItemTemplateColumns(matrix[header] ?? []);
  return { header, columns, reading: readItemTemplateRows(matrix, columns, header) };
}

/** The rows of a sheet of the file to fill, as written. */
async function sheetRows(name: string) {
  const book = XLSX.read(await skeletonBytes(), { type: "array" });
  return XLSX.utils.sheet_to_json<string[]>(book.Sheets[name]!, { header: 1, defval: "", blankrows: true });
}

/** The file to fill with its « Exemple » rows copied into « Gabarit ». */
async function exampleCopied() {
  return sheetsOf(await filledSkeleton((await sheetRows("Exemple")).slice(1)));
}

const EMPTY = "L’onglet « Gabarit » est vide : collez-y votre liste, puis importez de nouveau.";
const ids = { newLineId: freshItemTemplateId, newFamilyId: freshItemTemplateId };

describe("the item template file to fill", () => {
  it("holds a valid fictional example with full lines next to minimal ones", () => {
    expect(itemTemplateDefinitionSchema.safeParse(ITEM_TEMPLATE_EXAMPLE).success).toBe(true);
    const lines = ITEM_TEMPLATE_EXAMPLE.families.flatMap((family) => family.lines);
    expect(lines.some((line) => line.reference && line.synonyms.length && Object.keys(line.qualifiers).length >= 3)).toBe(true);
    expect(lines.some((line) => !line.reference && !line.synonyms.length && !Object.keys(line.qualifiers).length)).toBe(true);
  });

  it("writes the 8 columns of a list to fill on « Gabarit » and « Exemple », the export keeping its 13", async () => {
    expect([...ITEM_TEMPLATE_SKELETON_HEADERS]).toEqual(
      ["Famille", "Désignation", "Unité", "Réseau", "Matériau", "DN", "Synonymes", "Référence"]);
    expect(await sheetRows("Gabarit")).toEqual([[...ITEM_TEMPLATE_SKELETON_HEADERS]]);
    const example = await sheetRows("Exemple");
    expect(example[0]).toEqual([...ITEM_TEMPLATE_SKELETON_HEADERS]);
    expect(example.slice(1).every((row) => row.length <= 8)).toBe(true);
    expect(ITEM_TEMPLATE_EXPORT_HEADERS).toHaveLength(13);
  });

  it("reads back unfilled: « Gabarit » selected, every column recognised, no line, and says the sheet is empty", async () => {
    const content = await sheetsOf(await skeletonBytes());
    expect(content.names).toEqual(["Gabarit", "Exemple", ITEM_TEMPLATE_GUIDE_SHEET_NAME]);
    expect(content.names[content.selected]).toBe("Gabarit");
    const { header, columns, reading } = readSelected(content);
    expect(columns.map((column) => column.role)).toEqual(
      ["family", "label", "unit", "network", "material", "diameter", "synonyms", "reference"]);
    expect(reading.families).toEqual([]);
    expect(reading.errors).toEqual([]);
    expect(itemTemplateNothingToTake(reading, content.sheet, header)).toBe(EMPTY);
  });

  it("says « Gabarit » is empty even with its headings deleted, never reading « Exemple » or « Mode d’emploi »", async () => {
    const book = XLSX.read(await skeletonBytes(), { type: "array" });
    book.Sheets.Gabarit = XLSX.utils.aoa_to_sheet([[]]);
    const content = await sheetsOf(new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
    expect(content.names[content.selected]).toBe("Gabarit");
    const { header, reading } = readSelected(content);
    expect(itemTemplateNothingToTake(reading, content.sheet, header)).toBe(EMPTY);
  });

  it("takes a pasted bare list into « Postes », each line with a known unit given its base, and counts both", async () => {
    const content = await sheetsOf(await filledSkeleton([
      ["", "Tube PER Ø16", "ml"], ["", "Nourrice 4 départs", "u"], ["", "Robinet de puisage"], ["", "Mise en service", "forfait"],
    ]));
    const { reading } = readSelected(content);
    expect(reading.errors).toEqual([]);
    expect(reading.families.map((family) => [family.title,
      family.lines.map((line) => [line.label, line.measurementBasis])])).toEqual([
      ["Postes", [["Tube PER Ø16", PIPE_BASIS], ["Nourrice 4 départs", COUNT_BASIS], ["Robinet de puisage", null],
        ["Mise en service", null]]],
    ]);
    expect(reading.unfiled).toBe(4);
    expect(reading.deducedBases).toBe(2);
  });

  it("gives the rows under a family written once per block that family", async () => {
    const content = await sheetsOf(await filledSkeleton([
      ["", "Compteur divisionnaire", "u"],
      ["Eau froide", "Tube PER Ø16", "ml"], ["", "Tube PER Ø20", "ml"],
      ["Évacuations", "Tube PVC Ø40", "ml"], ["", "Siphon de sol", "u"], ["", "", ""],
      ["", "", "ml"],
    ]));
    const { reading } = readSelected(content);
    expect(reading.families.map((family) => [family.title, family.lines.map((line) => line.label)])).toEqual([
      ["Postes", ["Compteur divisionnaire"]],
      ["Eau froide", ["Tube PER Ø16", "Tube PER Ø20"]],
      ["Évacuations", ["Tube PVC Ø40", "Siphon de sol"]],
    ]);
    expect(reading.unfiled).toBe(1);
    // An empty row is ignored; a row with content but no designation stays an error.
    expect(reading.errors).toEqual([{ row: 8, message: "Désignation manquante." }]);
  });

  it("gives back the 9 example lines in 3 families, each with its deduced base, once « Exemple » is copied into « Gabarit »", async () => {
    const { reading } = readSelected(await exampleCopied());
    expect(reading.shape).toBe("families");
    expect(reading.errors).toEqual([]);
    expect(reading.collapsed).toEqual([]);
    expect(reading.unfiled).toBe(0);
    expect(reading.deducedBases).toBe(9);
    expect(reading.families.map((family) => [family.title, family.lines.length])).toEqual([
      ["Eau froide (EF)", 4], ["Évacuations (EU/EV)", 3], ["Appareils sanitaires", 2],
    ]);
    const lines = reading.families.flatMap((family) => family.lines);
    expect(lines.map((line) => [line.expectedUnit, line.measurementBasis])).toEqual(lines.map((line) =>
      [line.expectedUnit, line.expectedUnit === "ml" ? PIPE_BASIS : COUNT_BASIS]));
    expect(lines[0]).toMatchObject({ label: "Tube cuivre écroui 14/16", reference: "K_ExTubCu_12", expectedUnit: "ml",
      qualifiers: { network: "EF", material: "Cuivre", diameter: "DN12" }, synonyms: ["Cuivre 14/16", "Tube Cu 14"] });
  });

  it.each<ItemTemplateImportMode>(["add", "replace"])(
    "re-imports the same filled file into the template it filled: no line added or removed, nothing changed (%s)", async (mode) => {
      const empty: ItemTemplateDefinition = { contract: 1, title: "", families: [{ id: "postes", title: "Postes", lines: [] }] };
      const { reading } = readSelected(await exampleCopied());
      const first = mergeItemTemplateImport(empty, reading.families, { ...ids, mode: "add", fields: reading.fields });
      if ("refusal" in first) throw new Error(first.refusal);
      expect(first.added).toBe(9);

      const { reading: again } = readSelected(await exampleCopied());
      const second = mergeItemTemplateImport(first.definition, again.families, { ...ids, mode, fields: again.fields });
      if ("refusal" in second) throw new Error(second.refusal);
      expect({ added: second.added, removed: second.removed }).toEqual({ added: 0, removed: 0 });
      // Every line said again keeps its identity and content: the deduced bases match those deduced the first time.
      expect(second.definition).toEqual(first.definition);
    });

  it("opens « Mode d’emploi » with how to fill it, then explains the 8 columns of the file", async () => {
    const guide = await sheetRows(ITEM_TEMPLATE_GUIDE_SHEET_NAME);
    const filled = (rows: readonly (readonly string[])[]) => rows.map((row) => row.filter(Boolean));
    expect(filled(guide)).toEqual(filled(itemTemplateExampleGuideRows()));
    expect(guide[0]!.filter(Boolean)).toEqual(["Comment faire"]);
    const text = guide.flat().join("\n");
    expect(text).toContain("1. Collez votre liste dans l’onglet « Gabarit » : la désignation suffit.");
    expect(text).toContain("les onglets « Exemple » et « Mode d’emploi » ne le sont jamais.");
    const table = guide.findIndex((row) => row[0] === "Colonne");
    expect(guide[table]).toEqual(["Colonne", "Obligatoire ?", "Rôle"]);
    const columns = guide.slice(table + 1, table + 9);
    expect(columns.map((row) => row[0])).toEqual([...ITEM_TEMPLATE_SKELETON_HEADERS]);
    expect(columns.filter((row) => row[1] === "Oui").map((row) => row[0])).toEqual(["Désignation"]);
    expect(text).toContain("Le métré ne la reçoit pas");
    expect(text).toContain(
      "Un gabarit exporté de MergeOne porte 5 autres colonnes : ID famille, ID poste, Base de mesure, Convention, Périmètre. L’import les accepte toujours.");
    expect(text).toContain("Les colonnes de quantité et de prix sont ignorées");
  });

  it("sizes the « Gabarit » columns for typing, as wide as the example's lines", async () => {
    const book = XLSX.read(await skeletonBytes(), { type: "array", cellStyles: true });
    const widths = (name: string) => (book.Sheets[name]!["!cols"] ?? []).map((column) => column.wch ?? column.width);
    expect(widths("Gabarit")).toHaveLength(ITEM_TEMPLATE_SKELETON_HEADERS.length);
    expect(widths("Gabarit")).toEqual(widths("Exemple"));
  });
});
