import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import * as XLSX from "xlsx";

import { parseProductCsv } from "@/components/products/product-csv";
import { readItemTemplateFile } from "@/lib/takeoff/item-template-file-read";
import { readModelCsv } from "@/lib/takeoff/model-check/model-csv";
import { PlanReadingReference } from "@/lib/takeoff/plan-reading-inputs";
import {
  createPreparationReferenceBudget, PreparationReferenceRefusal, readPreparationReference,
} from "@/lib/takeoff/preparation-reference-loader";

import { countSeparators, decodeTextFile, type PastHeadings, rowsPastHeadings, shiftedRows, splitDelimited } from "./delimited";

type Bytes = Uint8Array<ArrayBuffer>;
/** A line as every reader gives it: its designation, its price. */
type Line = [string, string];

const utf8 = (text: string): Bytes => new TextEncoder().encode(text);
const windows1252 = (text: string): Bytes => Uint8Array.from(text, (character) =>
  ({ "€": 0x80, "’": 0x92 })[character] ?? character.charCodeAt(0));

/** The same table for every reader, its first column under the heading that reader gives a designation. */
const headings = (text: string) => `${text};Niveau;Diamètre;Nombre;Prix HT`;
const HEADINGS = headings("Désignation");
const table = (rows: Array<[written: string, price: string]>, lineEnd = "\n", blanks = "") => (heading: string) =>
  [headings(heading), ...rows.map(([written, price]) => `${blanks}${written};RDC;;${price};${price}`)].join(lineEnd) + lineEnd;

const workerResponses: Array<{ rows?: Record<string, string>[]; rowLineNumbers?: number[]; pastHeadings?: PastHeadings; detectedEncoding?: string; error?: string; openQuoteRow?: number }> = [];
beforeAll(async () => {
  vi.stubGlobal("self", { postMessage: (response: never) => workerResponses.push(response) });
  await import("@/workers/csv-parser.worker");
});
afterEach(() => vi.restoreAllMocks());

function readWithWorker(bytes: Bytes) {
  self.onmessage!({ data: { requestId: "1", buffer: bytes.buffer } } as MessageEvent);
  return workerResponses.pop()!;
}

async function referencePassages(bytes: Bytes, mime = "text/csv") {
  const admit = vi.spyOn(PlanReadingReference, "admit");
  await readPreparationReference({ piece: { kind: "cctp", documentId: "piece-fictive", name: "CCTP.csv", revision: null },
    bytes: Buffer.from(bytes), format: "csv", document: { file_name: "CCTP.csv", mime_type: mime }, pages: [] },
  createPreparationReferenceBudget());
  return admit.mock.lastCall![1].passages as string[];
}
const passageCells = (passage: string) => [...passage.matchAll(/(?:"((?:[^"]|"")*)"|([^;]*))(?:;|$)/g)]
  .map(([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain!.trim());

const READERS: Record<string, (bytes: Bytes) => Promise<Line[]>> = {
  "products import": async (bytes) => {
    const { acceptedRows, rejectedRows } = parseProductCsv(decodeTextFile(bytes).text);
    expect(rejectedRows).toEqual([]);
    return acceptedRows.map((row) => [row.designation, String(row.unit_price_cents / 100)]);
  },
  "DPGF and supplier prices worker": async (bytes) => {
    const { rows, error } = readWithWorker(bytes);
    if (!rows) throw new Error(error);
    return rows.map((row) => [row["Désignation"]!, row["Prix HT"]!]);
  },
  "reading references": async (bytes) => (await referencePassages(bytes)).slice(1).map(passageCells)
    .map((cells): Line => [cells[0]!, cells[4]!]),
  "model comparison": async (bytes) => readModelCsv(decodeTextFile(bytes).text).rows.map((row) => [row.label, String(row.count)]),
  "item templates": async (bytes) => {
    const content = await readItemTemplateFile({ name: "liste.csv", size: bytes.length, arrayBuffer: async () => bytes.buffer });
    if ("refusal" in content) throw new Error(content.refusal);
    return content.kind === "sheets" ? content.sheet.matrix.slice(1).map((cells): Line => [cells[0]!.trim(), cells[4]!]) : [];
  },
};

const ACCENTS: Array<[string, string]> = [["Tube coudé", "2"], ["Robinet d’arrêt à visser", "3"]];
const FILES: Array<[name: string, encode: (text: string) => Bytes, file: (heading: string) => string, lines: Line[]]> = [
  ["UTF-8 without a mark", utf8, table(ACCENTS), ACCENTS],
  ["UTF-8 with its mark", (text) => utf8(`\uFEFF${text}`), table(ACCENTS), ACCENTS],
  ["Windows-1252, as a French Excel saves it", windows1252, table(ACCENTS, "\r\n"), ACCENTS],
  ["doubled quotes", windows1252, table([['"Coude 1/2"" laiton"', "2"], ['"Vanne 1/2"""', "3"]]),
    [['Coude 1/2" laiton', "2"], ['Vanne 1/2"', "3"]]],
  ["one raw inch mark", utf8, table([['Coude 1/2" laiton', "2"], ["Tube", "3"]]), [['Coude 1/2" laiton', "2"], ["Tube", "3"]]],
  ["raw inch marks on two rows", utf8, table([['Coude 1/2"', "2"], ['Vanne 3/4" à passage', "3"], ["Tube", "4"]]),
    [['Coude 1/2"', "2"], ['Vanne 3/4" à passage', "3"], ["Tube", "4"]]],
  ["raw inch marks in quoted cells", utf8,
    table([['"Coude 1/2" laiton"', '"2"'], ['"Vanne 1/2""', '"3"'], ['"Réduction 1/2" x 3/4""', '"4"']]),
    [['Coude 1/2" laiton', "2"], ['Vanne 1/2"', "3"], ['Réduction 1/2" x 3/4"', "4"]]],
  ["a quoted word that opens a cell", utf8, table([['"Press" coude', "2"], ["Tube", "3"]]), [['"Press" coude', "2"], ["Tube", "3"]]],
  ["a line break inside a quoted cell", utf8, table([['"Tube\ncuivre; écroui"', "2"], ["Coude", "3"]], "\r\n"),
    [["Tube\ncuivre; écroui", "2"], ["Coude", "3"]]],
  ["CRLF", utf8, table([["Tube", "2"], ["Coude", "3"]], "\r\n"), [["Tube", "2"], ["Coude", "3"]]],
  ["carriage returns alone", utf8, table([["Tube", "2"], ["Coude", "3"]], "\r"), [["Tube", "2"], ["Coude", "3"]]],
  ["a quoted cell after blanks", utf8, table([['"Tube; écroui" ', "2"], ["Coude", "3"]], "\n", " "), [["Tube; écroui", "2"], ["Coude", "3"]]],
];

describe.each(Object.entries(READERS))("%s", (reader, read) => {
  const heading = reader === "model comparison" ? "Catégorie ou réseau" : "Désignation";
  // A reference's row is one line of text: a line break inside a cell reads as a space there.
  const flat = (lines: Line[]) => lines.map(([text, price]) => [text.replaceAll("\n", " "), price]);

  it.each(FILES)("reads the rows of a file with %s", async (_name, encode, file, lines) => {
    expect(flat(await read(encode(file(heading))))).toEqual(flat(lines));
  });

  it.each([
    ["a quote never closed", table([["Tube", "2"], ['"Vanne', "3"], ["Coude", "4"]])],
    ["a quote closed on a later row", table([["Tube", "2"], ['"Vanne', "3"], ['"Coude"', "4"]])],
    ["a separator beside a raw inch mark in a quoted cell", table([["Tube", "2"], ['"Vanne 1/2" laiton; tournante"', "3"], ["Coude", "4"]])],
  ])("refuses %s, with its row, rather than merge rows or shift columns", async (_name, file) => {
    const refusal: unknown = await read(utf8(file(heading))).catch((error: unknown) => error);
    if (refusal instanceof PreparationReferenceRefusal) expect(refusal.openQuoteRow).toBe(3);
    else {
      expect((refusal as Error).message)
        .toBe("Le fichier CSV contient un guillemet non refermé (à partir de la ligne 3) : corrigez-le puis réessayez.");
    }
  });
});

describe("what each reader keeps of its own", () => {
  it("numbers the rows as the file has them, blank ones and quoted line breaks included", () => {
    const file = `${HEADINGS};Catégorie ou réseau\r\n\r\n"Tube\ncuivre";RDC;;2;2;Tube\r\n;RDC;;deux;1;Vanne 1/2"\r\n`;
    expect(parseProductCsv(file).rejectedRows).toEqual([{ line: 4, designation: "", reasons: ["Désignation obligatoire"] }]);
    expect(readWithWorker(utf8(file)).rowLineNumbers).toEqual([3, 4]);
    expect(readModelCsv(file)).toMatchObject({ rows: [{ line: 3 }], issues: [{ line: 4, message: "Valeur illisible : nombre." }] });
  });

  it("detects the separator each reader accepts, whatever stands between quotes", async () => {
    expect(parseProductCsv('designation,"prix; ht; net",unite\nTube,2,m').delimiter).toBe(",");
    for (const separator of [",", ";", "\t", "|"]) {
      expect(readWithWorker(utf8(`\r\n"Tube; a, b | c\t"${separator}Prix\nCoude${separator}2`)).rows)
        .toEqual([{ "Tube; a, b | c": "Coude", Prix: "2" }]);
      expect(await referencePassages(utf8(`Matériau${separator}Pose\nlaiton 1/2"${separator}vissé`)))
        .toEqual(["Matériau;Pose", '"laiton 1/2""";vissé']);
    }
    // More commas in its sentences than semicolons between its cells: the quotes tell which separates.
    expect(await referencePassages(utf8('Matériau;Pose\nCuivre écroui, recuit, gainé, collé, repéré;brasé\n"Laiton\nDZR";vissé')))
      .toEqual(["Matériau;Pose", "Cuivre écroui, recuit, gainé, collé, repéré;brasé", '"Laiton DZR";vissé']);
    // The separator a file states on its first line wins over what the text holds.
    expect(await referencePassages(utf8("sep=;\r\na, b, c;d"))).toEqual(["a, b, c;d"]);
  });

  // An inch mark before the separator closes its cell: the price would be read under another heading.
  it.each([
    ["an inch mark before the separator", '"Tube 1/2", cuivre",RDC,20,10,12.50'],
    ["two inch marks", '"Réduction 3/4" laiton, 1/2" mâle",RDC,20,10,12.50'],
    ["a last cell left empty", '"Tube 1/2", cuivre",RDC,20,12.50,'],
    ["a decimal comma between commas", "Tube,RDC,20,10,12,50"],
  ])("takes no value from a row shifted by %s", (_name, row) => {
    const file = `Désignation,Niveau,Diamètre,Nombre,Prix HT\nCoude,RDC,20,25,3.00\n${row}\n`;
    const { acceptedRows, rejectedRows } = parseProductCsv(file);
    expect(acceptedRows.map((product) => [product.designation, product.unit_price_cents])).toEqual([["Coude", 300]]);
    expect(rejectedRows).toMatchObject([{ line: 3, reasons: ["La ligne continue après la dernière colonne titrée : donnez un titre à la colonne en plus, ou vérifiez les guillemets et les séparateurs de la ligne"] }]);
    expect(readWithWorker(utf8(file)).pastHeadings).toEqual({ lines: [3], shiftedLines: [3], firstColumn: 6 });
    const model = readModelCsv(file.replace("Désignation", "Catégorie ou réseau"));
    expect(model.rows.map(({ line, count }) => [line, count])).toEqual([[2, 25]]);
    expect(model.issues).toEqual([{ line: 3, message: "La ligne continue après la dernière colonne titrée : donnez un titre à la colonne en plus, ou vérifiez les guillemets et les séparateurs de la ligne." }]);
  });

  it("tells the worker's screens which rows a total without a heading explains", () => {
    expect(readWithWorker(utf8("N°;Désignation;U;Qté;Prix;\n;;;;Unitaire;Total\n1;Tube;u;1;2;2\n2;Coude;u;1;3;3\n")).pastHeadings)
      .toEqual({ lines: [2, 3, 4], shiftedLines: [], firstColumn: 6 });
  });

  it("finds the separator after a line break between quotes in the first heading", () => {
    const file = '"N°\nprix";Désignation;Niveau;Catégorie ou réseau;Diamètre;Nombre;Prix unitaire HT\n1;Tube, coudé;RDC;Tube;20;2;12,50\n';
    expect(parseProductCsv(file)).toMatchObject({ delimiter: ";", rejectedRows: [], acceptedRows: [{ designation: "Tube, coudé", unit_price_cents: 1250 }] });
    expect(readWithWorker(utf8(file)).rows).toMatchObject([{ Désignation: "Tube, coudé", "Prix unitaire HT": "12,50" }]);
    expect(readModelCsv(file).rows).toMatchObject([{ line: 2, label: "Tube", count: 2 }]);
  });

  it("refuses a reference of too many cells before it builds its sheet", async () => {
    const built = vi.spyOn(XLSX.utils, "aoa_to_sheet");
    const wide = `Article;Pose${";".repeat(16_382)}\n`.repeat(100);
    for (const file of [wide, ";".repeat(1_000_001), "a\n".repeat(1_000_001)]) {
      await expect(referencePassages(utf8(file))).rejects.toThrow("invalid_content");
    }
    expect(built).not.toHaveBeenCalled();
  });

  it("says which encoding the worker read", () => {
    expect(readWithWorker(utf8(HEADINGS)).detectedEncoding).toBe("utf-8");
    expect(readWithWorker(windows1252(HEADINGS)).detectedEncoding).toBe("windows-1252");
  });

  it("holds a reference to its UTF-16 mark, then to the charset its type states", async () => {
    const text = "\uFEFFMatériau;Pose\ncuivre écroui;brasé";
    const utf16 = new Uint8Array(Buffer.from(text, "utf16le"));
    expect(await referencePassages(utf16, "text/csv; charset=utf-8")).toEqual(["Matériau;Pose", "cuivre écroui;brasé"]);
    expect(await referencePassages(windows1252("Matériau;Pose"), "text/csv; charset=windows-1252")).toEqual(["Matériau;Pose"]);
    await expect(referencePassages(windows1252("Matériau;Pose"), "text/csv; charset=utf-8")).rejects.toThrow("invalid_content");
  });
});

it.each([
  ["utf-8", utf8("\uFEFFÉté")], ["windows-1252", windows1252("Été")],
  ["utf-16le", new Uint8Array([0xff, 0xfe, 0xc9, 0, 0x74, 0, 0xe9, 0])], ["utf-16be", new Uint8Array([0xfe, 0xff, 0, 0xc9, 0, 0x74, 0, 0xe9])],
])("decodes %s without its mark", (encoding, bytes) => {
  expect(decodeTextFile(bytes)).toEqual({ text: "Été", encoding });
  expect(decodeTextFile(bytes.buffer)).toEqual({ text: "Été", encoding });
});

describe("splitDelimited", () => {
  it("keeps a plain cell as written, a last empty cell and blank rows, and says where a bound stopped it", () => {
    expect(splitDelimited(' a ;"" ;\r\n\n"b"', ";")).toEqual({ rows: [[" a ", "", ""], [""], ["b"]], end: 14 });
    expect(splitDelimited("", ";")).toEqual({ rows: [], end: 0 });
    expect(splitDelimited("a\r\nb\r\nc", ";", 2)).toEqual({ rows: [["a"], ["b"]], end: 6 });
    // A tab is a separator before it is a blank.
    expect(splitDelimited('\t"a"', "\t").rows).toEqual([["", "a"]]);
  });

  it("reads a long line of badly quoted cells in a time that grows with its length", () => {
    const cells = 200_000;
    const started = performance.now();
    expect(splitDelimited('"a"b;'.repeat(cells), ";").rows[0]).toHaveLength(cells + 1);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("rowsPastHeadings", () => {
  const past = (text: string, headingIndex = 0) => [...rowsPastHeadings(splitDelimited(text, ";").rows, headingIndex)];

  it("leaves separators past the table alone, inch marks included, and names the row of a stray note only", () => {
    expect(past('Désignation;Prix;;\nTube 1/2";2;;\nCoude;3;;\n;;;\n')).toEqual([]);
    expect(past('Désignation;Prix\nTube 1/2";2;;\nCoude;3;;\n')).toEqual([]);
    expect(past('Désignation;Prix\n"R1";"Tube 1/2""\n')).toEqual([]);
    expect(past("Désignation;Prix\nTube;2;;à revoir\nCoude;3\n")).toEqual([1]);
    expect(past("Désignation;Prix;\nTube;10;12,50\nCoude;3;\n")).toEqual([1]);
  });

  it("looks under the headings only", () => {
    expect(past("Devis;fictif;du;chantier\nDésignation;Prix\nTube;2\nCoude;3;4\n", 1)).toEqual([3]);
  });
});

describe("shiftedRows", () => {
  const shifted = (text: string, headingIndex = 0) => [...shiftedRows(splitDelimited(text, ";").rows, headingIndex)];

  it("leaves out a column without a heading, the titles and the rows not priced aside", () => {
    const lots = "Lot;;;\n".repeat(20);
    expect(shifted(`Désignation;U;Qté;Prix;\n;;;Unitaire;Total\n${lots}Tube 1/2";u;1;2;2\nCoude;u;3;1;3\nRobinet;u;1;;\n`)).toEqual([]);
    expect(shifted(`Désignation;Qté;Prix\n${lots}Tube;1;2;2\nCoude;3;1;3\nClapet;1;2\n`)).toEqual([]);
    // A shifted row of that table still has one cell more than the others.
    expect(shifted(`Désignation;Qté;Prix\nTube;1;2;2\n"Tube 1/2"; cuivre";1;2;2\nCoude;3;1;3\n`)).toEqual([2]);
  });

  it("names the shifted rows of a small file", () => {
    for (const others of ["", "Coude;3;1\n", "Coude;3;1\nClapet;1;2\n"]) expect(shifted(`Désignation;Qté;Prix\n"Tube 1/2"; cuivre";1;2\n${others}`)).toEqual([1]);
    expect(shifted("Désignation;Qté;Prix\nTube;1;12;50\nCoude;3;1\n")).toEqual([1]);
    expect(shifted("Désignation;Qté;Prix\nTube;1;12;50\nCoude;3;1;50\nClapet;1;2\n")).toEqual([]);
  });
});

it("counts separators in the first records with content, never between quotes", () => {
  expect(countSeparators('\n  \nVanne 1/2";a,b\n "x;y",;\n;', [";", ","])).toEqual([[1, 1], [1, 1], [1, 0]]);
  expect(countSeparators("a;b\nc;d", [";"], 1)).toEqual([[1]]);
});
