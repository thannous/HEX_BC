import { expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { unzipSync, zipSync } from "fflate";
import { acquireWorkbookParseSlot } from "@/lib/spreadsheet-workbook-parse-pool";
import { sampleWorkbook, type SampleSheet, WorkbookBusy, WORKBOOK_INPUT_LIMIT } from "./dce-workbook";
import { studyWorkbook, workbookSnippet } from "./workbook-analysis";
import { buildTriage, identify, propose } from "./dce-triage";

function sample(bytes: Uint8Array) {
  return sampleWorkbook(async () => bytes, new AbortController().signal);
}

function fixture() {
  const book = XLSX.utils.book_new();
  for (let i = 1; i < 73; i++)
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([[i === 1 ? "Valeur confidentielle" : "Fiche ".repeat(120)]]),
      "Onglet " + i,
    );
  XLSX.utils.book_set_sheet_visibility(book, 0, 2);
  const sheet = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(
    sheet,
    [
      ["Désignation", "Qte", "Unité"],
      ["Tube cuivre", 80, "ml"],
      ["Total", 80, "ml"],
    ],
    { origin: "B42" },
  );
  XLSX.utils.sheet_add_aoa(sheet, [["Hors extrait"]], { origin: "D800" });
  XLSX.utils.book_append_sheet(book, sheet, "Liste");
  return book;
}

it.each([false, true])("never lets a mixed register redirect another trade, reverse order %s", reverse => {
  const study = studyWorkbook([{ name: "Lots", state: "read", truncated: false, uncached: false,
    rows: [{ number: 2, cells: { A: "Lot 21 Plomberie et Lot 22 Ventilation" } }] }]);
  const paths = ["Registre.xlsx", "Lot 21 Plomberie/CCTP.txt", "Ventilation/Plan.pdf"];
  if (reverse) paths.reverse();
  const files = paths.map((path, i) => ({ path, size: 12, parts: [String(i)] }));
  const signals = paths.map(path => ({ ...identify(path), ...(path === "Registre.xlsx" && { study }) }));
  const { rows } = buildTriage(files, signals);
  expect(rows[paths.indexOf("Ventilation/Plan.pdf")].lots).toEqual(["Ventilation"]);
  expect(rows[paths.indexOf("Lot 21 Plomberie/CCTP.txt")].lots).toEqual(["Lot 21 · Plomberie"]);
});

it("reaches the 73rd tab past a long cover, excludes hidden sheets and bounds rows, characters and cells", async () => {
  const sheets = await sample(XLSX.write(fixture(), { type: "buffer", bookType: "xlsm" }));
  const study = studyWorkbook(sheets!);
  expect(study).toMatchObject({
    read: 72,
    total: 73,
    hidden: 1,
    limited: 1,
    tables: [
      { sheet: 72, name: "Liste", header: 42, first: 43, last: 43, label: "B", quantity: "C", unit: "D" },
    ],
  });
  const snippet = workbookSnippet("Test.xlsm", sheets!, study);
  expect(snippet).toContain("[73!43] Tube cuivre | 80 | ml");
  expect(snippet).not.toMatch(/confidentielle|Hors extrait/);
  expect(snippet.length).toBeLessThanOrEqual(12000);
  expect(JSON.stringify(study)).not.toContain("Tube cuivre");
});

it("uses the preview budget for large binary workbooks and skips packaged media and macros", async () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([
      ["Ref", "Matériel"],
      ["V1", "Vanne"],
    ]),
    "Liste",
  );
  const xls = XLSX.write(book, { type: "buffer", bookType: "xls" });
  const heavy = Buffer.concat([xls, Buffer.alloc(11 * 1024 ** 2)]);
  const cells = unzipSync(XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
  const compressed = zipSync({
    ...cells,
    "xl/media/test.png": new Uint8Array(19 * 1024 ** 2),
    "xl/vbaProject.bin": new Uint8Array(500000),
  });
  for (const data of [heavy, compressed]) {
    const sheets = await sample(data);
    expect(studyWorkbook(sheets!).tables).toMatchObject([
      { code: "A", label: "B", material: true, first: 2 },
    ]);
  }
  expect(await sample(new Uint8Array(WORKBOOK_INPUT_LIMIT + 1))).toBeNull();
  expect(await sample(zipSync({ ...cells, "xl/worksheets/sheet1.xml": new Uint8Array(500000) }))).toBeNull();
}, 20000);

it("does not claim an empty template, add totals or choose between two quantity columns", () => {
  const s: SampleSheet = {
    name: "Ordre",
    state: "read",
    truncated: false,
    uncached: false,
    rows: [
      { number: 2, cells: { B: "Description", D: "Qty", H: "Quantité entreprise" } },
      { number: 3, cells: { B: "Sous-total", D: "88" } },
    ],
  };
  expect(studyWorkbook([s]).tables).toEqual([]);
  s.rows[1].cells.B = "Pompe";
  const evidence = studyWorkbook(Array.from({ length: 30 }, () => s));
  expect(evidence.tables[0]).toMatchObject({ ambiguous: true, quantity: undefined });
  expect(evidence.tables[0].candidates).toEqual(["D", "H"]);
  expect(evidence.tables).toHaveLength(24);
  expect(evidence.omitted).toBe(6);
});

it("keeps all sheet lots without replacing the checked lot label and requires a decision for an ambiguous book", () => {
  const sheets: SampleSheet[] = ["Lot 21 Plomberie", "Lot 22 Ventilation"].map((name) => ({
    name,
    state: "read",
    truncated: false,
    uncached: false,
    rows: [],
  }));
  const study = studyWorkbook(sheets);
  const file = { path: "Decomposition.xlsx", size: 12, parts: ["A"] };
  const { rows, lots } = buildTriage([file], [{ ...identify(file.path), study }], ["Lot 21"]);
  expect(lots.map((l) => l.name)).toEqual(["Lot 21", "Lot 22 · Ventilation"]);
  expect(lots.every((l) => !l.suggested)).toBe(true);
  expect(lots[1].source).toContain("Lot 22 Ventilation");
  expect(propose(rows[0], ["Lot 21"])).toEqual([
    "review",
    "Plusieurs lots possibles",
    "Plusieurs lots possibles",
  ]);
});

it("refines a lot number from a later explicit cell and links the plan without changing its saved scope", () => {
  const study = studyWorkbook(["Lot 21", "Synthèse"].map((name, i) => ({
    name, state: "read", truncated: false, uncached: false,
    rows: i === 0 ? [] : [{ number: 32, cells: { C: "Lot 21 Plomberie" } }, { number: 33, cells: { C: "Lot 21" } }],
  })));
  expect(study.lots).toEqual([{ number: "21", sheet: 1, source: "Synthèse · C32", found: ["Plomberie"] }]);
  const files = ["Liste.xlsx", "Plomberie/Plan.pdf"].map((path, i) => ({ path, size: 12, parts: [String(i)] }));
  const signals = [{ ...identify(files[0].path), study }, identify(files[1].path)];
  const { rows, lots } = buildTriage(files, signals, ["Lot 21"]);
  expect(lots).toMatchObject([{ name: "Lot 21", count: 2, source: "Liste.xlsx · Synthèse · C32" }]);
  expect(propose(rows[1], ["Lot 21"])[0]).toBe("keep");
  expect(buildTriage(files, signals).lots.map(l => l.name)).toEqual(["Lot 21 · Plomberie"]);
});

it("keeps the first 20 lots in order, even when their evidence is completed after the cap", () => {
  const entries = Array.from({ length: 21 }, (_, i) => "Lot " + (i + 1));
  entries.push("Lot 1 et Lot 2 Ventilation", "Lot 1 Plomberie", "Lot 1 Ventilation");
  const study = studyWorkbook([{
    name: "Registre", state: "read", truncated: false, uncached: false,
    rows: entries.map((A, i) => ({ number: i + 1, cells: { A } })),
  }]);
  expect(study.excessLots).toBe(true);
  expect(study.lots.map(lot => lot.number)).toEqual(Array.from({ length: 20 }, (_, i) => String(i + 1)));
  expect(study.lots[0]).toMatchObject({ found: ["Plomberie"], source: "Registre · A23" });
  expect(study.lots[1]).toMatchObject({ found: [], source: "Registre · A2" });
});

it("rejects artificial zero from an uncached formula and retains a saved literal zero", async () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["Description", "Quantité"],
    ["Purgeur", 0],
    ["Pompe", 0],
  ]);
  sheet.B2 = { t: "n", f: "1+1" };
  XLSX.utils.book_append_sheet(book, sheet, "Liste");
  const sheets = await sample(XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
  expect(sheets![0].uncached).toBe(true);
  expect(studyWorkbook(sheets!).tables).toMatchObject([{ first: 3, last: 3 }]);
});

it("respects shared occupancy, propagates storage failures and releases on cancellation", async () => {
  const first = acquireWorkbookParseSlot()!,
    second = acquireWorkbookParseSlot()!;
  const load = vi.fn(async () => new Uint8Array());
  try {
    await expect(sampleWorkbook(load, new AbortController().signal)).rejects.toBeInstanceOf(WorkbookBusy);
    expect(load).not.toHaveBeenCalled();
  } finally {
    first();
    second();
  }
  const control = new AbortController();
  await expect(
    sampleWorkbook(async () => {
      throw Error("Stockage");
    }, control.signal),
  ).rejects.toThrow("Stockage");
  await expect(
    sampleWorkbook(async () => {
      control.abort();
      return new Uint8Array();
    }, control.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  const a = acquireWorkbookParseSlot(),
    b = acquireWorkbookParseSlot();
  try {
    expect(a && b).toBeTypeOf("function");
  } finally {
    a?.();
    b?.();
  }
});
