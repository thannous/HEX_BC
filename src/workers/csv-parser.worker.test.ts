import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { validatePriceBookRows, type CsvImportRow, type PriceBookColumnMapping } from "@/lib/catalogue/csv-import";
import { priceCorrectionsCsv } from "@/lib/catalogue/price-corrections-csv";
import { parseImportFile } from "@/lib/imports/parser";

const COLUMNS = [
  "line_number", "error_code", "error_message", "raw_supplier", "raw_reference", "raw_designation",
  "raw_price", "raw_unit", "raw_currency", "suggested_fix",
];
const MAPPING: PriceBookColumnMapping = {
  fournisseur: "supplier_name", reference: "product_reference", prix: "unit_price", unite: "unit",
};
const LOOKUPS = {
  suppliers: [{ id: "11111111-1111-4111-8111-111111111111", name: "Négoce Fictif" }],
  products: [
    { id: "22222222-2222-4222-8222-222222222222", reference: "TUBE-28", designation: "Tube inox 28" },
    { id: "33333333-3333-4333-8333-333333333333", reference: "DOUBLE", designation: "Coude 28" },
    { id: "44444444-4444-4444-8444-444444444444", reference: "DOUBLE", designation: "Coude 35" },
  ],
};
const OFFER = { fournisseur: "Négoce Fictif", reference: "TUBE-28", prix: "10,00" };

const worker = {
  onmessage: null as ((event: { data: unknown }) => void) | null,
  postMessage: vi.fn<(response: { rows: Record<string, string>[]; rowLineNumbers: number[] }) => void>(),
};

beforeAll(async () => {
  vi.stubGlobal("self", worker);
  await import("@/workers/csv-parser.worker");
});
afterAll(() => {
  vi.unstubAllGlobals();
});

function readInBrowser(file: string | Uint8Array) {
  const bytes = typeof file === "string" ? new TextEncoder().encode(file) : file;
  worker.onmessage!({ data: { requestId: "prix", buffer: new Uint8Array(bytes).buffer } });
  return worker.postMessage.mock.lastCall![0];
}

/** The corrections file of these source rows, and its cells; none of these texts holds a semicolon. */
async function correctionsOf(source: CsvImportRow[]): Promise<{ text: string; cells: string[][] }> {
  const { rejectedRows } = await validatePriceBookRows(source, MAPPING, { lookups: LOOKUPS });
  const text = priceCorrectionsCsv(rejectedRows);
  const [header, ...cells] = text.replace(/^\uFEFF/, "").trimEnd().split("\n")
    .map((line) => line.split(";").map((cell) => cell.replace(/^"|"$/g, "").replace(/""/g, '"')));
  expect(header).toEqual(COLUMNS);
  return { text, cells };
}

/** Both readers of an import, the browser's and the server's, find these corrections under their own header. */
async function expectCorrectionsRead(text: string, corrections: string[][]) {
  const { rows, rowLineNumbers } = readInBrowser(text);
  expect(rows.map((row) => COLUMNS.map((column) => row[column]))).toEqual(corrections);
  expect(rowLineNumbers).toEqual(corrections.map((_, index) => index + 2));

  const stored = await parseImportFile(new File([text], "prix_import_corrections.csv", { type: "text/csv" }));
  expect(stored.headers.slice(0, COLUMNS.length)).toEqual(COLUMNS);
  expect(stored.rows.map((row) => row.raw_price ?? "")).toEqual(corrections.map((cells) => cells[6]));
}

describe("the price corrections file, loaded again", () => {
  it.each<[string, CsvImportRow[]]>([
    ["PRODUCT_UNKNOWN", [{ ...OFFER, reference: "TUBE-99" }]],
    ["PRODUCT_REQUIRED and PRICE_REQUIRED", [{ ...OFFER, reference: "", prix: "" }]],
    ["PRODUCT_AMBIGUOUS and PRICE_INVALID", [{ ...OFFER, reference: "DOUBLE", prix: "à voir" }]],
    ["UNIT_CONFLICT", [{ ...OFFER, unite: "m" }, { ...OFFER, unite: "kg" }]],
  ])("keeps its header when the messages hold header words (%s)", async (_codes, rows) => {
    const { text, cells } = await correctionsOf(rows);
    expect(cells).toHaveLength(rows.length);
    await expectCorrectionsRead(text, cells);
  });

  it.each([";", ",", "\t"])("keeps its header once a spreadsheet saved it again with « %s »", async (delimiter) => {
    const { cells: corrections } = await correctionsOf([{ ...OFFER, reference: "TUBE-99" }, { ...OFFER, reference: "", prix: "" }]);
    const saved = [COLUMNS, ...corrections].map((cells) =>
      [...cells, "", ""].map((cell) => `"${cell.replace(/"/g, '""')}"`).join(delimiter));
    await expectCorrectionsRead(`\uFEFF${saved.join("\r\n")}\r\n`, corrections);
  });

  it("keeps the accents of every row once a French Excel saved it with an accent typed", async () => {
    const accented = { ...OFFER, fournisseur: "Société Métaux", unite: "pièce" };
    const { text } = await correctionsOf([{ ...accented, reference: "TÉ-28" }, { ...accented, reference: "TÉ-35", unite: "" }]);
    // Excel reads a file without the UTF-8 mark as Windows-1252, and saves a CSV in Windows-1252.
    const opened = new TextDecoder(text.startsWith("\uFEFF") ? "utf-8" : "windows-1252").decode(new TextEncoder().encode(text));
    const typed = opened.trimEnd().split("\n");
    typed[2] = typed[2]!.split(";").with(COLUMNS.indexOf("raw_unit"), "m²").join(";");
    const { rows } = readInBrowser(Buffer.from(typed.join("\r\n"), "latin1"));
    expect(rows.map((row) => [row.raw_supplier, row.raw_reference, row.raw_unit])).toEqual([
      ["Société Métaux", "TÉ-28", "pièce"], ["Société Métaux", "TÉ-35", "m²"],
    ]);
  });

  it("keeps its header under a title, beside an added column, with only what an import needs", async () => {
    const { cells } = await correctionsOf([{ ...OFFER, reference: "TUBE-99" }]);
    const needed = ["raw_supplier", "raw_reference", "raw_price"].map((column) => COLUMNS.indexOf(column));
    const edited = [COLUMNS, ...cells].map((row, line) => [...needed.map((index) => row[index]), line ? "prix à revoir" : "note"]);
    const { rows, rowLineNumbers } = readInBrowser(["Corrections;;;", ...edited.map((row) => row.join(";"))].join("\n"));
    expect(rows).toEqual([{ raw_supplier: "Négoce Fictif", raw_reference: "TUBE-99", raw_price: "10,00", note: "prix à revoir" }]);
    expect(rowLineNumbers).toEqual([3]);
  });
});
