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

  it.each([[0.84, [{ row: 0, column: 1, reason: "low-confidence", text: "Évacuation" }]], [0.86, undefined]])(
    "asks to check a designation read at %d, below 0.85", (confidence, uncertainCells) => {
      const tokens = positionedRows([headings, measuredRows[0]]).map((token) => ({ ...token, confidence: token.str === "Évacuation" ? confidence : 1 }));
      expect(readDpgfZoneTable(tokens, { left: 0, right: 620 })).toEqual({ headers: headings, rows: [measuredRows[0]], ...(uncertainCells && { uncertainCells }) });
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

  // Headings on the left of their column, numbers on the right, as a spreadsheet sets them by default.
  const [no, designation, unit, quantity, price, total] = [20, 110, 570, 650, 830, 1060];
  const leftHeadings = ([["N°", no, 32], ["Désignation", designation, 140], ["U", unit, 18], ["Qté", quantity, 44], ["Prix unitaire HT", price, 190],
    ["Total HT", total, 104]] as const).map(([str, x, w]): ZoneToken => ({ str, x, w, y: 120, h: 28 }));
  const printed = (words: Array<[string, number, number]>) => readDpgfZoneTable([...leftHeadings, ...([["1.1", no, 36], ["Lavabo", designation, 90], ["u", unit, 14],
    ...words] as Array<[string, number, number]>).map(([str, x, w]): ZoneToken => ({ str, x, w, y: 170, h: 28 }))], { left: 0, right: 1290 });

  it("never reads a quantity printed past the middle of the two headings as the price, alone or joined to it", () => {
    expect(printed([["3", 808, 14], ["480,00", 940, 82], ["1 440,00", 1166, 108]])).toMatchObject({
      rows: [["1.1", "Lavabo", "u", "", "", "1 440,00"]], uncertainCells: [{ row: 0, column: 4, reason: "boundary", text: "3 480,00" }] });
    expect(printed([["3", 808, 14], ["1 440,00", 1166, 108]])).toMatchObject({
      rows: [["1.1", "Lavabo", "u", "", "", "1 440,00"]], uncertainCells: [{ row: 0, column: 4, reason: "boundary", text: "3" }] });
    // One number in two fragments, a thousands space apart.
    expect(printed([["1", 806, 14], ["480,00", 828, 82]])?.rows).toEqual([["1.1", "Lavabo", "u", "", "1 480,00", ""]]);
  });

  it("asks to check the amount after a dash that is its minus or the empty cell before it", () => {
    const toCheck = (text: string) => ({ row: 0, column: 4, reason: "boundary", text });
    // The minus at the left edge of its cell, past the middle of the two headings, or read with the quantity.
    expect(printed([["2", 680, 14], ["-", 706, 9], ["1 250,00", 925, 108]])).toMatchObject({
      rows: [["1.1", "Lavabo", "u", "2", "", ""]], uncertainCells: [toCheck("- 1 250,00")] });
    expect(printed([["1,00 -", 658, 74], ["1 250,00", 925, 108]])?.uncertainCells).toContainEqual(toCheck("- 1 250,00"));
    // A dash for no quantity, on the price's side of the middle: the price is not negative.
    expect(printed([["-", 808, 9], ["320,00", 940, 82]])).toMatchObject({
      rows: [["1.1", "Lavabo", "u", "", "", ""]], uncertainCells: [toCheck("- 320,00")] });
    // Under its own heading, the dash can only be the empty quantity. With a quantity, the dash can only be the price's.
    expect(printed([["-", 668, 9], ["1 250,00", 925, 108]])?.rows).toEqual([["1.1", "Lavabo", "u", "", "1 250,00", ""]]);
    expect(printed([["2", 680, 14], ["-", 808, 9], ["320,00", 940, 82]])).toMatchObject({ rows: [["1.1", "Lavabo", "u", "2", "- 320,00", ""]] });
  });

  it("keeps a price at the left of its cell when no number can come from the column before", () => {
    const tariff = ([["Désignation", 20, 140, 120], ["Prix unitaire HT", 400, 200, 120], ["Vanne", 20, 70, 170], ["5,20", 340, 50, 170]] as const)
      .map(([str, x, w, y]): ZoneToken => ({ str, x, w, y, h: 28 }));
    expect(readDpgfZoneTable(tariff, { left: 0, right: 800 }, "supplier-prices")?.rows).toEqual([["Vanne", "5,20"]]);
  });

  // A DPGF prints the designer's quantity beside an empty one for the bidder (« Q », « Q. Ent »), or a unit price per
  // nature (« PU fourniture », « PU pose »): a heading that repeated a role was no heading, and the table unreadable.
  it("reads a heading with the designer's quantity and the bidder's, each in its own column", () => {
    const repeated = ["N°", "Désignation", "U", "Q", "Q. Ent", "PU fourniture", "PU pose", "Total"];
    const at = [20, 110, 220, 270, 330, 420, 510, 590];
    const tokens = [repeated, ["1", "Évacuation", "ml", "12,50", "", "98,76", "10,00", "1 359,50"],
      ["2", "Ventilation", "u", "3", "4", "x", "", ""]].flatMap((row, i) => row.flatMap((str, j): ZoneToken[] => {
      const w = str.length * 6;
      return str ? [{ str, x: at[j] - w / 2, y: 120 + 32 * i, h: 12, w }] : [];
    }));
    expect(readDpgfZoneTable(tokens, { left: 0, right: 640 })).toEqual({
      headers: repeated,
      rows: [["1", "Évacuation", "ml", "12,50", "", "98,76", "10,00", "1 359,50"], ["2", "Ventilation", "u", "3", "4", "x", "", ""]],
      // Each repeated column is still read as the number its heading announces.
      uncertainCells: [{ row: 1, column: 5, reason: "invalid-value", text: "x" }],
    });
  });

  it("still refuses a heading that names the designation twice, or two columns alike", () => {
    const body = ["Évacuation", "Évacuation", "12,50", "3"];
    const at = [80, 250, 400, 520];
    for (const heading of [["Désignation", "Libellé", "Quantité", "Total"], ["Désignation", "Type", "Quantité", "Quantité"],
      ["Désignation", "Type", "QUANTITE", "Quantité"], ["Désignation", "Type", "Q", "Q."], ["Désignation", "U", "Unité", "Quantité"]]) {
      const tokens = [heading, body].flatMap((row, i) => row.map((str, j): ZoneToken => (
        { str, x: at[j] - str.length * 3, y: 120 + 32 * i, h: 12, w: str.length * 6 })));
      expect(readDpgfZoneTable(tokens, { left: 0, right: 620 }), heading.join(" | ")).toBeNull();
    }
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

describe("DPGF headings and values on opposite sides", () => {
  const cells = (row: [string, number, number][], y: number) => row.map(([str, x, w]) => ({ str, x, w, y, h: 10 }));
  it("does not take a price as the quantity when the unit already carries a number", () => {
    const read = readDpgfZoneTable([
      ...cells([["Désignation", 10, 60], ["U", 220, 6], ["Qté", 290, 16], ["PU", 370, 15], ["Total HT", 460, 38]], 10),
      ...cells([["Tube", 10, 30], ["ml", 201, 10], ["12", 232, 11], ["25", 313, 11]], 30),
    ], { left: 0, right: 510 });
    expect(read?.rows[0][2]).toBe("");
    expect(read?.uncertainCells).toContainEqual({ row: 0, column: 2, reason: "boundary", text: "25" });
  });

  it("keeps a lone price in its proven band even without a quantity", () => {
    const read = readDpgfZoneTable([
      ...cells([["Désignation", 10, 60], ["U", 220, 6], ["Qté", 290, 16], ["PU", 370, 15], ["Total HT", 460, 38]], 10),
      ...[30, 50].flatMap(y => cells([["Tube", 10, 30], ["ml", 201, 10], ["12", 232, 11], ["25", 313, 11], ["300", 405, 17]], y)),
      ...cells([["Coude", 10, 30], ["ml", 201, 10], ["25", 313, 11]], 70),
    ], { left: 0, right: 510 });
    expect(read?.rows[2]).toEqual(["Coude", "ml", "", "25", ""]);
  });

  it.each([
    [200, 235, 320, 407, 200, 303, 383, 474],
    [220, 290, 370, 460, 201, 232, 313, 405],
    [220, 232, 320, 407, 220, 302, 383, 474],
  ])("uses repeated complete numeric bands under U at %i and Qté at %i", (u, q, p, t, unitX, qtyX, priceX, totalX) => {
    const read = readDpgfZoneTable([
      ...cells([["Désignation", 10, 60], ["U", u, 6], ["Qté", q, 16], ["PU", p, 15], ["Total HT", t, 38]], 10),
      ...[30, 50].flatMap(y => cells([["Tube", 10, 30], ["ml", unitX, 10], ["12", qtyX, 11], ["25", priceX, 11], ["300", totalX, 17]], y)),
    ], { left: 0, right: 510 });
    expect(read?.rows).toEqual(Array(2).fill(["Tube", "ml", "12", "25", "300"]));
    expect(read?.uncertainCells ?? []).toEqual([]);
  });
});
