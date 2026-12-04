import { degrees, PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { readDpgfZoneTable, type ZoneToken } from "./pdf-zone-reader-layout";
import { readDpgfZone } from "./pdf-zone-reader";

const headings = ["N°", "Désignation", "Unité", "Quantité", "Prix unitaire HT", "Total HT"];
const measuredRows = [["1", "Évacuation", "m²", "12,50", "98,76", "1 234,56"],
  ["2", "Ventilation", "ml", "", "321,09", "654,32"]];
const centers = [35, 155, 275, 355, 458, 565];

async function nativeTable() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([800, 640]);
  page.setRotation(degrees(90));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  function draw(string: string, visualX: number, visualY: number) {
    if (!string) return;
    const size = 14;
    const left = visualX - font.widthOfTextAtSize(string, size) / 2;
    page.drawText(string, { x: visualY, y: left, size, font, rotate: degrees(90) });
  }
  draw("hors zone", 100, 65);
  [headings, ...measuredRows].forEach((row, i) => row.forEach((value, j) => draw(value, centers[j], 145 + 38 * i)));
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const file = getDocument({ data: await pdf.save(), useSystemFonts: true });
  return { file, page: await (await file.promise).getPage(1) };
}

function positionedRows(rows: string[][]) {
  return rows.flatMap((row, i) => row.flatMap((str, j): ZoneToken[] => {
    if (!str) return [];
    const w = str.length * 6;
    return [{ str, x: centers[j] - w / 2, y: 120 + 32 * i, h: 12, w }];
  }));
}

describe("PDF DPGF selection", () => {
  it("reads the native rotated viewport and preserves a missing quantity before the prices", async () => {
    const { file, page } = await nativeTable();
    try {
      expect(await readDpgfZone(page, { x: 0.02, y: 0.14, width: 0.96, height: 0.19 })).toEqual({
        method: "text", headers: headings, rows: measuredRows,
      });
    } finally {
      await file.destroy();
    }
  });

  it("leaves a boundary-crossing amount out of quantity and retains the next physical column", () => {
    const tokens = positionedRows([headings, measuredRows[1]]);
    tokens.push({ str: "1 234,56", x: 373, y: 152, h: 12, w: 42 });
    const read = readDpgfZoneTable(tokens, { left: 0, right: 620 });
    expect(read).toEqual({ headers: headings, rows: [measuredRows[1]],
      uncertainCells: [{ row: 0, column: 3, reason: "boundary", text: "1 234,56" }] });
  });

  it("quarantines a currency in a quantity cell and identifies a low-confidence price", () => {
    const body = ["2", "Ventilation", "ml", "120 €", "321,09", "654,32"];
    const tokens = positionedRows([headings, body]).map((token) => ({ ...token, confidence: token.str === "321,09" ? 0.81 : 1 }));
    expect(readDpgfZoneTable(tokens, { left: 0, right: 620 })).toEqual({
      headers: headings, rows: [measuredRows[1]], uncertainCells: [
        { row: 0, column: 3, reason: "invalid-value", text: "120 €" },
        { row: 0, column: 4, reason: "low-confidence", text: "321,09" },
      ],
    });
  });

  it("honors cancellation and rejects a region outside the page before reading content", async () => {
    const { file, page } = await nativeTable();
    try {
      const stop = new AbortController();
      stop.abort();
      await expect(readDpgfZone(page, { x: 0, y: 0, width: 1, height: 1 }, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
      await expect(readDpgfZone(page, { x: 0.8, y: 0, width: 0.6, height: 1 })).rejects.toMatchObject({ code: "INVALID_REGION" });
    } finally {
      await file.destroy();
    }
  });
});


describe("PDF supplier tariff selection", () => {
  it("reads a punctuated price heading and preserves the description and the right-aligned amount without a unit column", () => {
    const tokens = [
      { str: "Désignation", x: 40, w: 64, y: 120, h: 12 },
      { str: "P.U. H.T.", x: 250, w: 40, y: 120, h: 12 },
      { str: "Vanne d’isolement complète", x: 40, w: 158, y: 152, h: 12 },
      { str: "1 234,50", x: 219, w: 55, y: 152, h: 12 },
    ];
    expect(readDpgfZoneTable(tokens, { left: 0, right: 320 }, "supplier-prices")).toEqual({
      headers: ["Désignation", "P.U. H.T."], rows: [["Vanne d’isolement complète", "1 234,50"]],
    });
  });

  it("keeps a left-aligned designation extending into the space before the unit", () => {
    const tokens = [
      { str: "Désignation", x: 40, w: 64, y: 120, h: 12 },
      { str: "Unité", x: 225, w: 25, y: 120, h: 12 },
      { str: "Prix HT", x: 305, w: 42, y: 120, h: 12 },
      { str: "Pose de vanne fictive", x: 40, w: 132, y: 152, h: 12 },
      { str: "u", x: 225, w: 6, y: 152, h: 12 },
      { str: "95,00", x: 305, w: 31, y: 152, h: 12 },
    ];
    expect(readDpgfZoneTable(tokens, { left: 0, right: 400 }, "supplier-prices")).toEqual({
      headers: ["Désignation", "Unité", "Prix HT"], rows: [["Pose de vanne fictive", "u", "95,00"]],
    });
  });
});
