import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import {
  ITEM_TEMPLATE_FILE_MAX_BYTES, ITEM_TEMPLATE_SHEET_COLUMNS, ITEM_TEMPLATE_SHEET_ROWS, itemTemplateCsvSeparator,
  itemTemplateSheetIncomplete, readItemTemplateFile,
} from "./item-template-file-read";

// A file the member picks (fictional content only). Ways it could mislead or harm: accents read wrong, a separator
// guessed from a title line, a crafted range that freezes the tablet, a sheet of notes chosen over the list.
function picked(name: string, bytes: Uint8Array | ArrayBuffer, size?: number) {
  const buffer = bytes instanceof Uint8Array ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
  return { name, size: size ?? buffer.byteLength, arrayBuffer: async () => buffer as ArrayBuffer };
}

const text = (value: string) => new TextEncoder().encode(value);

function workbook(sheets: Array<[string, unknown[][]]>) {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of sheets) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

/** A tiny workbook whose first sheet declares the largest range Excel allows, as a crafted file would. */
function declaringHugeRange(bytes: Uint8Array) {
  const files = unzipSync(bytes);
  const xml = strFromU8(files["xl/worksheets/sheet1.xml"]!);
  files["xl/worksheets/sheet1.xml"] = strToU8(xml.replace(/<dimension ref="[^"]*"/, "<dimension ref=\"A1:XFD1048576\""));
  return zipSync(files);
}

async function sheetOf(file: ReturnType<typeof picked>) {
  const content = await readItemTemplateFile(file);
  if ("refusal" in content || content.kind !== "sheets") throw new Error(JSON.stringify(content));
  return content;
}

describe("reading an imported template file", () => {
  it("reads a UTF-8 CSV with its BOM and a Windows-1252 CSV from a French Excel alike", async () => {
    const utf8 = await sheetOf(picked("liste.csv", text("﻿Désignation;Unité\nTé égal;u\n")));
    const ansi = Uint8Array.from([..."Désignation;Unité\nTé égal;u\n"].map((character) => character.charCodeAt(0)));
    const windows = await sheetOf(picked("liste.csv", ansi));
    expect(utf8.sheet.matrix).toEqual([["Désignation", "Unité"], ["Té égal", "u"]]);
    expect(windows.sheet.matrix).toEqual(utf8.sheet.matrix);
  });

  it("guesses the separator from the first lines, not from a title, and keeps every cell as written", async () => {
    expect(itemTemplateCsvSeparator("Bordereau, lot plomberie, indice B\nDésignation;Unité;DN\nTube;ml;1/2\nVanne;u;0012\n")).toBe(";");
    expect(itemTemplateCsvSeparator("Désignation\tUnité\nTube\tml\n")).toBe("\t");
    expect(itemTemplateCsvSeparator("\"Tube; cuivre\",ml\n\"Vanne; laiton\",u\n")).toBe(",");
    const content = await sheetOf(picked("liste.csv", text("Bordereau, lot plomberie\nDésignation;Unité;DN\n\"Tube ; PVC\";ml;1/2\nVanne;u;0012\n")));
    expect(content.sheet.matrix).toEqual([["Bordereau, lot plomberie"], ["Désignation", "Unité", "DN"], ["Tube ; PVC", "ml", "1/2"], ["Vanne", "u", "0012"]]);
  });

  it("guesses the separator from whole records: commas in a quoted designation on several lines never count", async () => {
    const quoted = "Famille;Désignation;Unité\nRéseaux;\"Tube cuivre, écroui,\nposé en apparent, en gaine,\ncompris colliers, fixations,\nraccords, coudes, tés,\nmanchons, réductions,\nessais, rinçage,\net désinfection\";m\nRéseaux;Vanne;u\n";
    expect(itemTemplateCsvSeparator(quoted)).toBe(";");
    const content = await sheetOf(picked("multiligne.csv", text(quoted)));
    expect(content.sheet.matrix[1]).toEqual(["Réseaux", "Tube cuivre, écroui,\nposé en apparent, en gaine,\ncompris colliers, fixations,\nraccords, coudes, tés,\nmanchons, réductions,\nessais, rinçage,\net désinfection", "m"]);
  });

  it("reads the text cells of an exported file as they were before the export, from a CSV or a workbook", async () => {
    const rows = [["Désignation", "Repère"], ["'- Vanne", "'apostrophe gardée"]];
    const files = [picked("releve.csv", text(rows.map((row) => row.join(";")).join("\n"))), picked("releve.xlsx", workbook([["Relevé", rows]]))];
    for (const file of files) expect((await sheetOf(file)).sheet.matrix[1]).toEqual(["- Vanne", "'apostrophe gardée"]);
  });

  it("refuses a CSV whose quote is never closed, and reads none of it", async () => {
    expect(await readItemTemplateFile(picked("ouvert.csv", text("Famille;Désignation;Unité\nRéseaux;Tube;m\nRéseaux;\"Vanne;u\nRéseaux;Coude;u\n"))))
      .toEqual({ unclosedQuoteRow: 3,
        refusal: "Le fichier CSV contient un guillemet non refermé (à partir de la ligne 3) : corrigez-le puis réessayez." });
  });

  it("reads a CSV that starts with « < » as text, never as a web page", async () => {
    const content = await sheetOf(picked("liste.csv", text("<table>;Unité\n<tr>Tube</tr>;ml\n")));
    expect(content.sheet.matrix).toEqual([["<table>", "Unité"], ["<tr>Tube</tr>", "ml"]]);
  });

  it("refuses a file too heavy or of another kind before reading it", async () => {
    expect(await readItemTemplateFile(picked("liste.csv", text("a"), ITEM_TEMPLATE_FILE_MAX_BYTES + 1)))
      .toEqual({ refusal: "Fichier trop lourd : 5 Mo au plus." });
    expect(await readItemTemplateFile(picked("plan.pdf", text("%PDF")))).toEqual({ refusal: "Choisissez un fichier .xlsx, .csv ou .json." });
    expect(await readItemTemplateFile(picked("gabarit.json", text("{ pas du json")))).toEqual({
      refusal: "Ce fichier JSON est illisible : exportez-le depuis un gabarit MergeOne." });
  });

  it("chooses the sheet that holds the list, and reads another only when asked", async () => {
    const content = await sheetOf(picked("bible.xlsx", workbook([
      ["Notes", [["Lire avant de chiffrer"], ["Version fictive"]]],
      ["Bordereau", [["Désignation", "U", "Qté", "PU HT"], ["Tube PVC", "ml", "12", "8,50"]]],
    ])));
    expect(content.names).toEqual(["Notes", "Bordereau"]);
    expect(content.selected).toBe(1);
    expect(content.sheet.matrix[1]).toEqual(["Tube PVC", "ml", "12", "8,50"]);
    expect(content.read(0).matrix).toEqual([["Lire avant de chiffrer"], ["Version fictive"]]);
  });

  it("reads the export's « Gabarit » sheet first, whatever another sheet's headings, unless it is empty", async () => {
    const priced: [string, unknown[][]] = ["Bordereau", [["Désignation", "U", "Qté", "PU HT"], ["Tube PVC", "ml", "12", "8,50"]]];
    const exported = await sheetOf(picked("gabarit.xlsx", workbook([["Gabarit", [["Famille", "Désignation"], ["Évacuations", "Tube PVC"]]], priced])));
    expect(exported.names[exported.selected]).toBe("Gabarit");
    const empty = await sheetOf(picked("gabarit.xlsx", workbook([["Gabarit", [[]]], priced])));
    expect(empty.names[empty.selected]).toBe("Bordereau");
  });

  it("never reads « Exemple » or « Mode d’emploi » by default, even when « Gabarit » is empty", async () => {
    const example: [string, unknown[][]] = ["Exemple", [["Famille", "Désignation"], ["Évacuations", "Tube PVC"]]];
    const guide: [string, unknown[][]] = ["Mode d'emploi", [["Colonne", "Obligatoire ?", "Rôle"], ["Désignation", "Oui", "Le libellé"]]];
    const unfilled = await sheetOf(picked("a-remplir.xlsx", workbook([["Gabarit", [["Famille", "Désignation"]]], example, guide])));
    expect(unfilled.names[unfilled.selected]).toBe("Gabarit");
    const blank = await sheetOf(picked("a-remplir.xlsx", workbook([["Gabarit", [[]]], example, guide])));
    expect(blank.names[blank.selected]).toBe("Gabarit");
    const own = await sheetOf(picked("a-remplir.xlsx", workbook([example, guide, ["Ma liste", [["Désignation"], ["Tube PER"]]]])));
    expect(own.names[own.selected]).toBe("Ma liste");
    expect(await readItemTemplateFile(picked("a-remplir.xlsx", workbook([example, guide])))).toEqual({ refusal:
      "Ce classeur ne contient que les onglets « Exemple » et « Mode d’emploi », qui ne sont jamais importés : collez votre liste dans un onglet « Gabarit », puis importez de nouveau." });
  });

  it("bounds the rows and columns of a sheet that declares a huge range, and says the read may be cut", async () => {
    const bytes = declaringHugeRange(workbook([["Bordereau", [["Désignation", "Unité"], ["Tube", "ml"]]]]));
    expect(XLSX.read(bytes, { type: "array" }).Sheets.Bordereau!["!ref"]).toBe("A1:XFD1048576");
    const started = Date.now();
    const content = await sheetOf(picked("piege.xlsx", bytes));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(content.sheet.matrix.length).toBeLessThanOrEqual(ITEM_TEMPLATE_SHEET_ROWS);
    expect(Math.max(...content.sheet.matrix.map((row) => row.length))).toBeLessThanOrEqual(ITEM_TEMPLATE_SHEET_COLUMNS);
    // A dimension past the bound may be stale or not: the rows past it cannot be proved empty, so the read is said
    // possibly incomplete (the dialog then says so and refuses « Remplacer »).
    expect(content.sheet.truncatedRows).toBe(true);
    expect(itemTemplateSheetIncomplete(content.sheet)).toBe(true);
    expect(content.sheet.matrix).toEqual([["Désignation", "Unité"], ["Tube", "ml"]]);
  });

  it("says when cells beyond the rows or columns read were left out", async () => {
    const wide = await sheetOf(picked("large.xlsx", workbook([["Bordereau", [Array.from({ length: 65 }, (_, index) => `C${index + 1}`)]]])));
    expect(wide.sheet).toMatchObject({ truncatedColumns: true, truncatedRows: false });
    expect(wide.sheet.matrix[0]).toHaveLength(ITEM_TEMPLATE_SHEET_COLUMNS);
    const long = await sheetOf(picked("long.xlsx", workbook([["Bordereau", [["Désignation", "Unité"],
      ...Array.from({ length: ITEM_TEMPLATE_SHEET_ROWS }, (_, index) => [`Tube ${index}`, "m"])]]])));
    expect(long.sheet.truncatedRows).toBe(true);
    expect(long.sheet.matrix).toHaveLength(ITEM_TEMPLATE_SHEET_ROWS);
    const exact = await sheetOf(picked("juste.xlsx", workbook([["Bordereau",
      Array.from({ length: ITEM_TEMPLATE_SHEET_ROWS }, (_, index) => [`Tube ${index}`, "m"])]])));
    expect(itemTemplateSheetIncomplete(exact.sheet)).toBe(false);
  });

  it("says a table starting lower in its sheet is cut at the parsing row, though it holds fewer lines than the bound", async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([]);
    XLSX.utils.sheet_add_aoa(sheet, [["Famille", "Désignation", "Unité"], ["Réseaux", "Tube cuivre", "m"]], { origin: "A10" });
    XLSX.utils.sheet_add_aoa(sheet, [["Réseaux", "Tube caché", "m"]], { origin: `A${ITEM_TEMPLATE_SHEET_ROWS + 2}` });
    // The used range Excel writes for it: from the headings on row 10, under 1 200 rows long.
    sheet["!ref"] = `A10:C${ITEM_TEMPLATE_SHEET_ROWS + 2}`;
    XLSX.utils.book_append_sheet(book, sheet, "Bordereau");
    const content = await sheetOf(picked("decale.xlsx", new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer)));
    expect(content.sheet.firstRow).toBe(10);
    expect(content.sheet.matrix.slice(0, 2)).toEqual([["Famille", "Désignation", "Unité"], ["Réseaux", "Tube cuivre", "m"]]);
    expect(content.sheet.matrix.flat()).not.toContain("Tube caché");
    expect(content.sheet.truncatedRows).toBe(true);
  });

  it("says a sparse sheet with a line past the bound is cut, though the rows read end before it", async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([["Famille", "Désignation", "Unité"], ["Réseaux", "Tube cuivre", "m"]]);
    XLSX.utils.sheet_add_aoa(sheet, [["Réseaux", "Tube caché", "m"]], { origin: `A${ITEM_TEMPLATE_SHEET_ROWS + 2}` });
    XLSX.utils.book_append_sheet(book, sheet, "Bordereau");
    const content = await sheetOf(picked("clairseme.xlsx", new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer)));
    expect(content.sheet.matrix).toEqual([["Famille", "Désignation", "Unité"], ["Réseaux", "Tube cuivre", "m"]]);
    expect(content.sheet.truncatedRows).toBe(true);
  });

  it("says a CSV is cut only when something is written past the bound", async () => {
    const lines = ["Désignation;Unité", ...Array.from({ length: ITEM_TEMPLATE_SHEET_ROWS - 1 }, (_, index) => `Tube ${index};m`)];
    expect((await sheetOf(picked("juste.csv", text(`${lines.join("\n")}\n;;\n\n`)))).sheet.truncatedRows).toBe(false);
    expect((await sheetOf(picked("long.csv", text(`${lines.join("\n")}\n\nTube caché;m\n`)))).sheet.truncatedRows).toBe(true);
  });

  it("offers the first 20 sheets of a workbook and names the others as left out", async () => {
    const content = await sheetOf(picked("classeur.xlsx", workbook(Array.from({ length: 22 }, (_, index) =>
      [`F${index + 1}`, [["Désignation", "Unité"], [`Tube ${index}`, "m"]]] as [string, unknown[][]]))));
    expect(content.names).toHaveLength(20);
    expect(content.omitted).toBe(2);
  });

  it("gives a JSON file's value as it is, for the definition reading", async () => {
    const definition = { contract: 1, title: "Gabarit fictif", families: [] };
    expect(await readItemTemplateFile(picked("gabarit.json", text(JSON.stringify(definition))))).toEqual({ kind: "definition", value: definition });
  });
});
