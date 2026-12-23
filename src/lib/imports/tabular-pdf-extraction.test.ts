import { readFile } from "node:fs/promises";
import { runInThisContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import type { Worker as NodeWorker } from "node:worker_threads";

import {
  __testing__,
  detectTabularPdfTablesFromLayout,
} from "@/lib/imports/tabular-pdf-extraction";

import { buildApprovedTabularPdfRows, buildTabularPdfImportReview } from "@/lib/imports/tabular-pdf";

const headings = ["N", "Désignation", "Unité", "Qté", "PU HT", "Total HT"];
const article = ["B01", "Lavabo en céramique", "u", "3", "11,15", "33,45"];

/** Runs the worker script's own layout code, up to the part that reads the PDF. */
function buildPageLayoutText(content: { items: unknown[] }): string {
  const [layoutCode] = __testing__.PDF_JS_WORKER_SCRIPT.split("async function extractLayoutText()");
  const load = runInThisContext(`(require, content) => { ${layoutCode}
    return buildPageLayoutText(content, new PdfExtractionOutputBudget(limits.maxLayoutBytes), []); }`);
  return load(() => ({ workerData: { limits: __testing__.PDF_EXTRACTION_LIMITS } }), content);
}

async function extractPositionedTables(rows: string[][]) {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const positions = [35, 95, 305, 355, 410, 496, 540];
  rows.forEach((cells, row) => cells.forEach((value, i) => {
    if (value) page.drawText(value, { x: positions[i], y: 740 - row * 22, font, size: 9 });
  }));
  const layout = await __testing__.runPdfJsWorkerWithDeadline(Uint8Array.from(await pdf.save()).buffer);
  return detectTabularPdfTablesFromLayout(layout);
}

describe("detectTabularPdfTablesFromLayout", () => {
  it("splits tables per page when layout output contains form feeds", () => {
    const result = detectTabularPdfTablesFromLayout(
      [
        "Code     Description",
        "A-001    Cable",
        "\f\f", // The scanned middle page contains no native text.
        "Code     Description",
        "A-002    Gaine",
      ].join("\n")
    );

    expect(result).toHaveLength(2);
    expect(result[0]?.source_page).toBe(1);
    expect(result[1]?.source_page).toBe(3);
  });

  it("keeps a sparse subtotal in the two columns at its printed coordinates", async () => {
    const [table] = await extractPositionedTables([
      headings, article, ["", "Sous-total", "", "", "", "55,75"],
      ["", "Sous-total", "", "", "44,60", ""],
    ]);
    expect(table.rows[1]).toEqual({ row_index: 1, cells: ["", "Sous-total", "", "", "", "55,75"] });
    expect(table.rows[2]).toEqual({ row_index: 2, cells: ["", "Sous-total", "", "", "44,60", ""] });
  });

  // A DPGF sent out to be priced: no price is printed, so no line is as long as the heading. Every line went to
  // manual review, and a heading followed by a blank line gave no table at all.
  it("reads a DPGF without prices, each cell under the heading it is printed below", async () => {
    const tables = await extractPositionedTables([
      headings, [], ["B01", "Lavabo en céramique", "u", "3"], ["", "Mitigeur", "u"], ["B03", "Évier", "", "1"],
    ]);
    expect(tables).toEqual([{
      source_page: 1, table_index: 0, title: null, headers: headings,
      rows: [
        { row_index: 0, cells: ["B01", "Lavabo en céramique", "u", "3", "", ""] },
        { row_index: 1, cells: ["", "Mitigeur", "u", "", "", ""] },
        { row_index: 2, cells: ["B03", "Évier", "", "1", "", ""] },
      ],
    }]);
    expect(buildTabularPdfImportReview({ tables }).suggested_approved_tables).toEqual([{ sourcePage: 1, tableIndex: 0 }]);
  });

  it("joins the lines of a designation whose number is printed mid-height and whose quantity closes it", async () => {
    const [table] = await extractPositionedTables([
      headings, [],
      ["", "Lavabo-plan 60 x 52 comprenant :"], ["B01"], ["", "- un siphon chromé", "ens", "1"], [],
      ["", "Corbeille murale en inox"], ["B02", "poli brillant"], ["", "à fixation renforcée", "u", "2"], [],
      ["", "Tube PVC D.32", "ml"], ["", "Tube PVC D.40", "ml", "5"],
    ]);
    expect(table.rows.map(({ cells }) => cells)).toEqual([
      ["B01", "Lavabo-plan 60 x 52 comprenant : - un siphon chromé", "ens", "1", "", ""],
      ["B02", "Corbeille murale en inox poli brillant à fixation renforcée", "u", "2", "", ""],
      ["", "Tube PVC D.32", "ml", "", "", ""],
      ["", "Tube PVC D.40", "ml", "5", "", ""],
    ]);
    expect(buildTabularPdfImportReview({ tables: [table] }).suggested_approved_tables).toHaveLength(1);
  });

  it("joins the lines that continue a designation whose quantity is printed on its first line", async () => {
    const [table] = await extractPositionedTables([
      headings, ["B01", "Lavabo en céramique", "u", "3"], ["", "y compris siphon"], ["", "et bonde"], [],
      ["B02", "Évier inox", "u", "1"], ["", "à poser"], ["", "sur meuble"],
    ]);
    expect(table.rows.map(({ cells }) => cells)).toEqual([
      ["B01", "Lavabo en céramique y compris siphon et bonde", "u", "3", "", ""],
      ["B02", "Évier inox à poser sur meuble", "u", "1", "", ""],
    ]);
  });

  // What the line-by-line reading already reads in full is never read again: a footer under its columns stays out.
  it.each([
    ["under a complete table", [article, ["B02", "Évier", "u", "1", "20,00", "20,00"]]],
    ["under a table without prices", [["B01", "Lavabo en céramique", "u", "3", "", ""], ["B02", "Évier", "u", "1", "", ""]]],
  ])("leaves out a page footer printed %s", async (_, rows) => {
    const [table, ...others] = await extractPositionedTables([
      headings, ...rows, [], [], [], [], ["", "DPGF lot 05 - indice B", "", "", "", "Page 1/2"],
    ]);
    expect(table.rows.map(({ cells }) => cells)).toEqual(rows);
    expect(others.every(({ headers }) => headers[0] !== "N")).toBe(true);
  });

  it("leaves a table without prices to manual review when a footer prints a number under its columns", async () => {
    const tables = await extractPositionedTables([
      headings, ["B01", "Lavabo en céramique", "u", "3"], ["B02", "Évier", "u", "1"], [], [], [], [],
      ["", "DPGF lot 05 - indice B", "", "3"],
    ]);
    expect(() => buildApprovedTabularPdfRows({ body: { tables }, approvedTables: new Set(["1:0"]) })).toThrow(/trop degrade/i);
  });

  // The runs of lines decide where a table starts, as before: the reading by position starts no table of its own.
  it("keeps the heading of a complete table whose first row reads as a heading too", async () => {
    const first = ["A01", "Prestations de plomberie", "PT", "2", "11,15", "22,30"];
    const tables = await extractPositionedTables([headings, first, article, article]);
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({ headers: headings, rows: [{ cells: first }, { cells: article }, { cells: article }] });
  });

  it("starts no table at a heading the runs of lines read as a row", async () => {
    const tables = await extractPositionedTables([["Lot 05", "Plomberie"], headings, ["B01", "Lavabo en céramique", "u", "3"]]);
    expect(tables).toHaveLength(1);
    expect(tables[0].headers).toEqual(["Lot 05", "Plomberie"]);
    expect(tables[0].rows[0]).toMatchObject({ cells: headings });
  });

  it("leaves a table to manual review when one designation is printed over the next columns", async () => {
    const tables = await extractPositionedTables([
      headings, ["B01", "Lavabo en céramique", "u", "3"],
      ["B02", "Fourniture et pose d'un ensemble de robinetterie thermostatique complet avec tous ses accessoires", "", "2"],
    ]);
    expect(() => buildApprovedTabularPdfRows({ body: { tables }, approvedTables: new Set(["1:0"]) })).toThrow(/trop degrade/i);
  });

  // The quantity is missing on the page: the row is read as printed, and no price moves under « Qté ».
  it("reads a missing quantity as empty, a currency sign printed apart being no value", async () => {
    const tables = await extractPositionedTables([
      headings, article, ["A02", "Réserve", "ml", "", "7,25", "120,00", "€"],
      ["", "Sous-total", "", "", "", "55,75"],
    ]);
    expect(tables[0].rows[1]).toEqual({ row_index: 1, cells: ["A02", "Réserve", "ml", "", "7,25", "120,00"] });
  });

  it("refuses a missing quantity when a second amount is printed past the last column", async () => {
    const tables = await extractPositionedTables([
      headings, article, ["A02", "Réserve", "ml", "", "7,25", "120,00", "234,56"],
      ["", "Sous-total", "", "", "", "55,75"],
    ]);
    expect(tables[0].rows[1].cells).toHaveLength(6);
    expect(() => buildApprovedTabularPdfRows({ body: { tables }, approvedTables: new Set(["1:0"]) })).toThrow(/trop degrade/i);
  });

  it("keeps an amount under the total it is printed below when the price heading is free-form", async () => {
    const tables = await extractPositionedTables([
      ["N", "Désignation", "Unité", "Qté", "Prix fourniture", "Total HT"],
      article, ["A02", "Réserve", "ml", "3", "", "120,00", "€"],
      ["", "Sous-total", "", "", "", "55,75"],
    ]);
    expect(tables[0].rows[1]).toEqual({ row_index: 1, cells: ["A02", "Réserve", "ml", "3", "", "120,00"] });
    const rows = buildApprovedTabularPdfRows({ body: { tables }, approvedTables: new Set(["1:0"]) });
    expect(rows[1]).toMatchObject({ "Qté": "3", "Prix fourniture": null, "Total HT": "120,00" });
  });

  it("binds a printed subtotal to its own table when two headings touch", async () => {
    const tables = await extractPositionedTables([
      ["N", "Désignation", "Unité", "Qté", "Remise", "PU HT"], article,
      headings, article, ["", "Sous-total", "", "", "", "16,00"],
    ]);
    expect(tables).toHaveLength(2);
    const rows = buildApprovedTabularPdfRows({ body: { tables }, approvedTables: new Set(["1:1"]) });
    expect(rows.at(-1)).toMatchObject({ "Désignation": "Sous-total", "PU HT": null, "Total HT": "16,00" });
  });

  it("treats a tabbed Poppler footer as unlocated when the last column is a unit price", async () => {
    const layout = await __testing__.extractLayoutTextFromPdfWithPdftotext(
      new File(["%PDF-1.7"], "source.pdf"),
      async () => ({ stdout: "N  Désignation  Quantité  Prix unitaire\nA  Tube         3         11,15\nSous-total\t\t\t55,75\f" })
    );
    const tables = detectTabularPdfTablesFromLayout(layout);
    expect(() => buildApprovedTabularPdfRows({ body: { tables }, approvedTables: new Set(["1:0"]) })).toThrow(/trop degrade/i);
  });

  it("reads designations printed on several lines from the Poppler fallback too", async () => {
    const stdout = [
      "N    Désignation                 Unité   Qté   PU HT   Total HT",
      "",
      "1    Fourniture et pose d'un",
      "     lavabo en céramique",
      "     avec sa robinetterie        u       2",
      "",
      "2    Fourniture et pose d'un",
      "     évier en inox",
      "     avec son siphon             u       1",
      "",
      "3    Dépose des appareils",
      "     existants, évacuation",
      "     comprise                    ens     1",
    ].join("\n");
    const layout = await __testing__.extractLayoutTextFromPdfWithPdftotext(new File(["%PDF-1.7"], "source.pdf"), async () => ({ stdout: `${stdout}\f` }));
    const [table, ...others] = detectTabularPdfTablesFromLayout(layout);
    expect(others).toEqual([]);
    expect(table.rows.map((row) => row.cells)).toEqual([
      ["1", "Fourniture et pose d'un lavabo en céramique avec sa robinetterie", "u", "2", "", ""],
      ["2", "Fourniture et pose d'un évier en inox avec son siphon", "u", "1", "", ""],
      ["3", "Dépose des appareils existants, évacuation comprise", "ens", "1", "", ""],
    ]);
  });

  it("keeps the fixed-width Code article heading and the four actual PDF columns", async () => {
    const source = await readFile(new URL("../../../e2e/fixtures/us22_live_tabular.pdf", import.meta.url));
    const layout = await __testing__.runPdfJsWorkerWithDeadline(Uint8Array.from(source).buffer);

    expect(detectTabularPdfTablesFromLayout(layout)).toEqual([{
      source_page: 1,
      table_index: 0,
      title: "DPGF Lot CVC",
      headers: ["Code article", "Description", "Qt", "PU HT"],
      rows: [
        { row_index: 0, cells: ["A-001", "Cable cuivre", "12", "450.00"] },
        { row_index: 1, cells: ["A-002", "Disjoncteur", "4", "90.00"] },
        { row_index: 2, cells: ["A-003", "Gaine technique", "18", "120.50"] },
      ],
    }]);
  });

  it("keeps narrow rendered cells separated when rebuilding layout text", () => {
    const layoutText = buildPageLayoutText({
      items: [
        {
          str: "Code",
          transform: [1, 0, 0, 1, 40, 120],
          width: 24,
          height: 12,
          hasEOL: false,
        },
        {
          str: "Description",
          transform: [1, 0, 0, 1, 92, 120],
          width: 66,
          height: 12,
          hasEOL: false,
        },
        {
          str: "IIIIIIII",
          transform: [1, 0, 0, 1, 40, 100],
          width: 16,
          height: 12,
          hasEOL: false,
        },
        {
          str: "Cable cuivre",
          transform: [1, 0, 0, 1, 66, 100],
          width: 66,
          height: 12,
          hasEOL: false,
        },
      ],
    });

    const rowLine = layoutText.split("\n")[1];
    expect(rowLine).toMatch(/^IIIIIIII\s{2,}Cable cuivre$/);
  });

  it("rejects a page before layout grouping when its text-item budget is exceeded", () => {
    const item = {
      str: "A",
      transform: [1, 0, 0, 1, 40, 120],
      width: 8,
      height: 12,
      hasEOL: false,
    };

    expect(() =>
      buildPageLayoutText({
        items: Array.from(
          { length: __testing__.PDF_EXTRACTION_MAX_ITEMS_PER_PAGE + 1 },
          () => item
        ),
      })
    ).toThrow(/depasse 20000 éléments texte sur une page/);
  });

  it("rejects parser work that exceeds the extraction deadline", async () => {
    await expect(
      __testing__.waitWithinDeadline(
        new Promise<never>(() => undefined),
        Date.now() + 5
      )
    ).rejects.toThrow(/délai maximal d'analyse PDF/);
  });

  it("terminates a stuck PDF.js worker without invoking pdftotext on timeout", async () => {
    const { Worker } = await import("node:worker_threads");
    let worker: NodeWorker | null = null;
    let workerExit: Promise<number> | null = null;
    const fallback = vi.fn(async () => "fallback output");

    const extraction = __testing__.extractLayoutTextFromPdf(
      new File(["%PDF-1.7"], "stuck.pdf", { type: "application/pdf" }),
      async (file) =>
        __testing__.runPdfJsWorkerWithDeadline(
          await file.arrayBuffer(),
          25,
          async () => {
            const hangingWorker = new Worker("while (true) {}", { eval: true });
            worker = hangingWorker;
            workerExit = new Promise((resolve) => {
              hangingWorker.once("exit", resolve);
            });
            await new Promise<void>((resolve) => {
              hangingWorker.once("online", resolve);
            });
            return hangingWorker;
          }
        ),
      fallback
    );

    await expect(extraction).rejects.toThrow(/délai maximal d'analyse PDF/);
    await expect(workerExit).resolves.toEqual(expect.any(Number));
    expect((worker as NodeWorker | null)?.threadId).toBe(-1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("rejects pathological layout coordinates before allocating a huge line", () => {
    expect(() =>
      buildPageLayoutText({
        items: [
          {
            str: "Code",
            transform: [1, 0, 0, 1, 40, 120],
            width: 24,
            height: 12,
            hasEOL: false,
          },
          {
            str: "A-001",
            transform: [1, 0, 0, 1, 1_000_000_000, 120],
            width: 30,
            height: 12,
            hasEOL: false,
          },
        ],
      })
    ).toThrow(/depasse la largeur maximale autorisee/);
  });

  it("rejects one oversized raw PDF.js text item before concatenation", () => {
    expect(() =>
      buildPageLayoutText({
        items: [
          {
            str: "A".repeat(__testing__.PDF_EXTRACTION_MAX_RAW_ITEM_CHARS + 1),
            transform: [1, 0, 0, 1, 40, 120],
            width: 1,
            height: 12,
            hasEOL: false,
          },
        ],
      })
    ).toThrow(/élément texte du PDF depasse la taille maximale autorisee/);
  });

  it("rejects cumulative multi-line expansion before retaining unbounded output", () => {
    const whitespace = " ".repeat(
      __testing__.PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS
    );

    expect(() =>
      buildPageLayoutText({
        items: Array.from(
          { length: __testing__.PDF_EXTRACTION_MAX_ITEMS_PER_PAGE },
          (_value, index) => ({
            str: whitespace,
            transform: [1, 0, 0, 1, 40, 120 - index * 4],
            width: __testing__.PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS,
            height: 1,
            hasEOL: true,
          })
        ),
      })
    ).toThrow(/texte extrait du PDF depasse la limite autorisee/);
  });

  it("bounds pdftotext stdout during execution and rejects overflow", async () => {
    const overflow = Object.assign(
      new RangeError("stdout maxBuffer length exceeded"),
      { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }
    );
    const runner = async (
      _executable: string,
      args: string[],
      options: { maxBuffer: number; timeout: number }
    ) => {
      expect(args.at(-1)).toBe("-");
      expect(options).toMatchObject({
        maxBuffer: __testing__.PDF_EXTRACTION_MAX_LAYOUT_BYTES,
        timeout: __testing__.PDF_EXTRACTION_TIMEOUT_MS,
      });
      throw overflow;
    };

    await expect(
      __testing__.extractLayoutTextFromPdfWithPdftotext(
        new File(["%PDF-1.7"], "overflow.pdf", { type: "application/pdf" }),
        runner
      )
    ).rejects.toThrow(/texte extrait du PDF depasse la limite autorisee/);
  });

  it("keeps up to three blank lines for a wide vertical gap, so a page footer can be told from the table", () => {
    const item = (str: string, y: number) => ({ str, transform: [1, 0, 0, 1, 40, y], width: 24, height: 12, hasEOL: false });
    const layoutText = buildPageLayoutText({ items: [item("A", 220), item("B", 200), item("C", 180), item("Page 1", 40)] });
    expect(layoutText).toBe("A\nB\nC\n\n\n\nPage 1");
  });

  it("preserves blank lines between same-page tables in rebuilt layout text", () => {
    const layoutText = buildPageLayoutText({
      items: [
        {
          str: "Code",
          transform: [1, 0, 0, 1, 40, 220],
          width: 24,
          height: 12,
          hasEOL: false,
        },
        {
          str: "Description",
          transform: [1, 0, 0, 1, 120, 220],
          width: 66,
          height: 12,
          hasEOL: false,
        },
        {
          str: "A-001",
          transform: [1, 0, 0, 1, 40, 200],
          width: 28,
          height: 12,
          hasEOL: false,
        },
        {
          str: "Cable",
          transform: [1, 0, 0, 1, 120, 200],
          width: 30,
          height: 12,
          hasEOL: false,
        },
        {
          str: "Code",
          transform: [1, 0, 0, 1, 40, 140],
          width: 24,
          height: 12,
          hasEOL: false,
        },
        {
          str: "Description",
          transform: [1, 0, 0, 1, 120, 140],
          width: 66,
          height: 12,
          hasEOL: false,
        },
        {
          str: "B-002",
          transform: [1, 0, 0, 1, 40, 120],
          width: 28,
          height: 12,
          hasEOL: false,
        },
        {
          str: "Gaine",
          transform: [1, 0, 0, 1, 120, 120],
          width: 32,
          height: 12,
          hasEOL: false,
        },
      ],
    });

    expect(layoutText).toContain("\n\n");
    expect(detectTabularPdfTablesFromLayout(layoutText)).toEqual([
      {
        source_page: 1,
        table_index: 0,
        title: null,
        headers: ["Code", "Description"],
        rows: [
          {
            row_index: 0,
            cells: ["A-001", "Cable"],
          },
        ],
      },
      {
        source_page: 1,
        table_index: 1,
        title: null,
        headers: ["Code", "Description"],
        rows: [
          {
            row_index: 0,
            cells: ["B-002", "Gaine"],
          },
        ],
      },
    ]);
  });
});
