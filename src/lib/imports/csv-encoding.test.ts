import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { extractQuote } from "@/lib/affaires/accepted-quote-extraction";
import { buildClassificationFilePayload } from "@/lib/affaires/intake-file-payload";
import { withReadableCsvEncoding } from "@/lib/imports/csv-encoding";
import { parseImportFile } from "@/lib/imports/parser";
import { parseTakeoffWorkbook } from "@/lib/takeoff/workbook-parsing";
import { decodeCsvBuffer } from "@/workers/csv-parser.worker";

const TABLE = [
  "Désignation;Unité;Quantité;Prix unitaire;Date",
  "Tube coudé – série 2;m;1 234,50;10,00 €;01/02/2026",
  "",
  '"Té; dit ""à visser""";u;003;1.5;2026-01-02',
  "Robinet d’arrêt;u;12%;1e3;TRUE",
].join("\r\n");
const ROWS = [
  { Designation: "Tube coudé – série 2", Unite: "m", Quantite: "1 234,50", Prix_unitaire: "10,00 €", Date: "01/02/2026" },
  { Designation: 'Té; dit "à visser"', Unite: "u", Quantite: "003", Prix_unitaire: "1.5", Date: "2026-01-02" },
  { Designation: "Robinet d’arrêt", Unite: "u", Quantite: "12%", Prix_unitaire: "1e3", Date: "TRUE" },
];

const utf8 = (text: string) => Buffer.from(text, "utf8");
const utf16le = (text: string) => Buffer.from(text, "utf16le");
/** The characters Windows-1252 writes where Latin-1 has control codes, as the texts above use them. */
const WINDOWS_1252_ONLY: Record<string, number> = { "€": 0x80, "’": 0x92, "–": 0x96 };
const windows1252 = (text: string) =>
  Buffer.from([...text].map((character) => WINDOWS_1252_ONLY[character] ?? character.charCodeAt(0)));

const arrayBuffer = (bytes: Buffer) => new Uint8Array(bytes).buffer;
const read = (bytes: Buffer, name = "bordereau.csv") => parseImportFile(new File([new Uint8Array(bytes)], name));

function workbook(bookType: XLSX.BookType) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["Désignation", "Unité", "Quantité"], ["Tube coudé", "m", 12.5], ["Té", "u", 2],
  ]), "DPGF");
  return Buffer.from(XLSX.write(book, { type: "buffer", bookType }));
}

describe("the encoding of an imported CSV", () => {
  it.each([
    ["UTF-8 without a byte order mark", utf8(TABLE)],
    ["UTF-8 with a byte order mark", utf8(`\ufeff${TABLE}`)],
    ["Windows-1252", windows1252(TABLE)],
  ])("gives the server the texts the browser reads in %s", async (_encoding, bytes) => {
    const parsed = await read(bytes);

    expect(parsed.rows).toEqual(ROWS);
    expect(parsed.headers).toEqual(Object.keys(ROWS[0]!));
    expect(decodeCsvBuffer(arrayBuffer(bytes)).text).toBe(TABLE);
  });

  it("reads a UTF-8 CSV whose first header is « ID », or named .xls, the same way", async () => {
    expect((await read(utf8("ID;Désignation\r\n1;Tube coudé"))).rows).toEqual([{ ID: "1", Designation: "Tube coudé" }]);
    expect((await read(utf8("ID;Poste;Désignation\r\nA;Tube;coudé\r\nC;Té;à visser"))).rows)
      .toEqual([{ ID: "A", Poste: "Tube", Designation: "coudé" }, { ID: "C", Poste: "Té", Designation: "à visser" }]);
    expect((await read(utf8(TABLE), "bordereau.xls")).rows.map((row) => row.Designation))
      .toEqual(ROWS.map((row) => row.Designation));
  });

  it("leaves a workbook, a web page or another text format named .csv to the spreadsheet reader", async () => {
    const rows = [{ Designation: "Tube coudé", Unite: "m", Quantite: 12.5 }, { Designation: "Té", Unite: "u", Quantite: 2 }];
    expect((await read(workbook("xlsx"))).rows).toEqual(rows);
    expect((await read(workbook("biff8"))).rows).toEqual(rows);

    const page = "\r\n<table><tr><td>Désignation</td><td>Unité</td></tr><tr><td>Tube coudé</td><td>m</td></tr></table>";
    expect((await read(utf8(page))).rows).toEqual([{ Designation: "Tube coudé", Unite: "m" }]);

    for (const [bookType, extra] of [["sylk", "Robinet d’arrêt"], ["dif", "Robinet d’arrêt"]] as const) {
      const text = XLSX.write(XLSX.read(`Designation;Quantite\n${extra};2`, { type: "string" }), { type: "string", bookType });
      expect(Object.values((await read(windows1252(text))).rows[0]!).at(-1), bookType).toBe(2);
    }
  });

  it("gives back untouched what the spreadsheet reader already reads right", () => {
    for (const bytes of [utf8("Designation;Unite"), utf8(`\ufeff${TABLE}`), utf16le(`\ufeff${TABLE}`), windows1252("Tube coudé;m"),
      utf8("{\\rtf1 \\trowd é\\cell\\row}"), utf8("socialcalc:version:1.5\ncell:A1:t:é")]) {
      const given = arrayBuffer(bytes);
      expect(withReadableCsvEncoding(given)).toBe(given);
    }
  });

  it("reads a UTF-16 CSV with its byte order mark as before", async () => {
    expect((await read(utf16le(`\ufeff${TABLE}`))).rows).toEqual(ROWS);
  });

  it.each([
    ["UTF-8", utf8(TABLE)],
    ["Windows-1252", windows1252(TABLE)],
  ])("keeps the texts of a %s table in an accepted quote, a takeoff source and a classified piece", async (_encoding, bytes) => {
    const quote = await extractQuote(new File([new Uint8Array(bytes)], "devis.xls"));
    expect(quote.rows.map((row) => row.title)).toEqual(ROWS.map((row) => row.Designation));

    const [sheet] = parseTakeoffWorkbook({ bytes: arrayBuffer(bytes), fileName: "metre.csv" }).sheets;
    expect(sheet!.headers).toEqual(Object.keys(ROWS[0]!));
    expect(sheet!.rows.flat()).toContain("Robinet d’arrêt");

    // Windows announces a .csv as an Excel file once Excel is installed.
    const piece = await buildClassificationFilePayload({
      fileName: "bordereau.csv", mimeType: "application/vnd.ms-excel", bytes: arrayBuffer(bytes),
    });
    expect(Buffer.from(piece!.data, "base64").toString("utf8")).toContain("Robinet d’arrêt");
  });
});
