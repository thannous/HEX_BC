import { describe, expect, it } from "vitest";

import { readHeadedRows, type CellBounds, type HeadedLine } from "@/lib/imports/tabular-pdf-headed-table";

const headers = ["N°", "Désignation", "U", "Qté", "PU HT", "Total HT"];
const header: CellBounds[] = [[20, 30], [40, 100], [300, 306], [340, 356], [400, 424], [480, 516]];
/** A printed line: each text with the left edge it is printed at (5 points a character). */
const line = (...cells: [text: string, left: number][]): HeadedLine => ({
  cells: cells.map(([text]) => text),
  bounds: cells.map(([text, left]) => [left, left + text.length * 5]),
});
const read = (...lines: HeadedLine[]) => readHeadedRows(headers, header, lines);
const cells = (...lines: HeadedLine[]) => read(...lines)?.rows.map((row) => row.cells) ?? null;
/** A line the shared rule reads in full: as many cells as the heading, each between the midpoints of the headings. */
const full = (qty: [string, number], pu: [string, number], total: [string, number]) =>
  line(["1", 22], ["Lavabo", 40], ["u", 301], qty, pu, total);

describe("readHeadedRows", () => {
  it("puts each cell in the column it is printed in, whatever the number of cells on the line", () => {
    expect(read(line(["1", 22], ["Lavabo", 40], ["u", 301], ["3", 348]), line(["Total", 40], ["33,45", 488]))).toEqual({
      rows: [
        { row_index: 0, cells: ["1", "Lavabo", "u", "3", "", ""] },
        { row_index: 1, cells: ["", "Total", "", "", "", "33,45"] },
      ],
      consumed: 2,
    });
  });

  it("places a short number printed under the values of the complete lines, not under the heading itself", () => {
    // Headings centred, numbers right-aligned: « 3 » ends at 365, past the heading « Qté » (340-356).
    const short = line(["Évier", 40], ["u", 301], ["3", 360]);
    expect(cells(short)).toBeNull();
    expect(cells(full(["1 250", 340], ["11,15", 415], ["133,80", 500]), short)).toEqual([
      ["1", "Lavabo", "u", "1 250", "11,15", "133,80"],
      ["", "Évier", "u", "3", "", ""],
    ]);
  });

  it("gives up on two numbers printed close enough to read as one cell", () => {
    // « 2 125 000,00 » is a quantity and a unit price: it touches « PU HT » only, but lies over the quantities too.
    const complete = full(["1 250", 347], ["11,15", 415], ["133,80", 500]);
    expect(cells(complete, line(["Chaudière", 40], ["u", 301], ["2 125 000,00", 362]))).toBeNull();
    // With no quantity anywhere to show where they print, the price column alone is not read either.
    expect(cells(line(["Chaudière", 40], ["u", 301], ["2 125 000,00", 362], ["250 000,00", 480]))).toBeNull();
    expect(cells(complete, line(["Chaudière", 40], ["u", 301], ["125 000,00", 378]))?.[1]).toEqual(["", "Chaudière", "u", "", "125 000,00", ""]);
  });

  it("gives up on a number printed in groups when one group lies outside its column, beside an empty amount column", () => {
    // « 3 » under « Qté » (340-356) and « 125,00 » one space further read as the quantity « 3 125,00 ».
    expect(cells(line(["Lavabo", 40], ["u", 301], ["3 125,00", 348]))).toBeNull();
    expect(cells(line(["Lavabo", 40], ["u", 301], ["3", 348]), line(["Évier", 40], ["u", 301], ["3 125,00", 348]))).toBeNull();
    // The same number where the complete lines print their quantities, or beside a price of its own, is a quantity.
    const complete = full(["1 250", 347], ["11,15", 415], ["133,80", 500]);
    expect(cells(line(["Tube", 40], ["ml", 298], ["3 125", 347]))).toBeNull();
    expect(cells(complete, line(["Tube", 40], ["ml", 298], ["3 125", 347]))?.[1]).toEqual(["", "Tube", "ml", "3 125", "", ""]);
    expect(cells(line(["Tube", 40], ["ml", 298], ["3 125,00", 348], ["2,00", 402]))).toEqual([["", "Tube", "ml", "3 125,00", "2,00", ""]]);
    // A total wider than its heading is one amount.
    expect(cells(line(["Lavabo", 40], ["u", 301], ["3", 348]), line(["Total HT", 40], ["1 234 567,00", 456]))?.[1])
      .toEqual(["", "Total HT", "", "", "", "1 234 567,00"]);
  });

  it("never reads under the next heading a quantity printed against it", () => {
    // « Qté » is centred (330-345), « PU HT » starts at 362, the quantities are right-aligned and end at 360.
    const tight: CellBounds[] = [[20, 30], [40, 100], [300, 306], [330, 345], [362, 424], [480, 516]];
    expect(readHeadedRows(headers, tight, [line(["Lavabo", 40], ["u", 301], ["12", 350])])).toBeNull();
    // Printed under the first letters of « PU HT »: a price column filled with no quantity anywhere, whatever the
    // totals print.
    expect(readHeadedRows(headers, tight, [line(["Lavabo", 40], ["u", 301], ["2", 360]), line(["Évier", 40], ["u", 301], ["12", 357]),
      line(["Compte prorata", 40], ["ens", 298], ["PM", 490])])).toBeNull();
  });

  it("gives up when a designation runs past where a value of the next column starts", () => {
    // « ENSEMBLE » is wider than its heading « U » and starts at 283: a designation that ends at 290 may hold a unit.
    expect(cells(
      line(["Lavabo", 40], ["ENSEMBLE", 283], ["1", 348]),
      line(["Mitigeur thermostatique complet avec accessoires u", 40], ["2", 348]),
    )).toBeNull();
    expect(cells(
      line(["Lavabo", 40], ["ENSEMBLE", 283], ["1", 348]),
      line(["Mitigeur thermostatique", 40], ["u", 301], ["2", 348]),
    )).toEqual([["", "Lavabo", "ENSEMBLE", "1", "", ""], ["", "Mitigeur thermostatique", "u", "2", "", ""]]);
  });

  it("gives up when a cell is printed apart from every column, over two headings or twice in one column", () => {
    const priced = line(["Lavabo", 40], ["3", 348], ["11,15", 400], ["33,45", 488]);
    // 448: between « PU HT » and « Total HT », touching neither the headings nor their values.
    expect(cells(priced, line(["Évier", 40], ["20", 448]))).toBeNull();
    expect(cells(priced, line(["Évier inox", 40], ["12 345 678 901 234 567", 395]))).toBeNull();
    expect(cells(priced, line(["Évier", 40], ["11,15", 400], ["12,00", 430]))).toBeNull();
  });

  it("reads a dash alone as an empty cell, drops a currency sign alone and keeps a sign beside its amount", () => {
    expect(cells(
      line(["Lavabo", 40], ["3", 348], ["-", 500], ["€", 512]),
      line(["Remise", 40], ["-", 480], ["20,00", 490], ["€", 517]),
    )).toEqual([["", "Lavabo", "", "3", "", ""], ["", "Remise", "", "", "", "- 20,00"]]);
    // A line that prints nothing else is no row.
    expect(cells(line(["Lavabo", 40], ["3", 348]), line(["-", 500], ["€", 512]), line(["Évier", 40], ["1", 348]))).toHaveLength(2);
  });

  it("gives up when a dash printed under another column may be the sign of the amount beside it", () => {
    expect(cells(
      line(["Lavabo", 40], ["3", 348], ["10,00", 400], ["30,00", 488]),
      line(["Remise commerciale", 40], ["-", 420], ["5,00", 490]),
    )).toBeNull();
  });

  it("reads one number in a quantity or a price column, or a mark a DPGF prints in its place", () => {
    const priced = line(["1", 22], ["Lavabo", 40], ["3", 348], ["11,15", 400], ["33,45", 488]);
    const total = (text: string) => cells(priced, line(["2", 22], ["Essais", 40], [text, 485]))?.[1][5] ?? null;
    expect(["PM", "1 234,56 €", "-20", "1.234,5", "12 345 678"].map(total)).toEqual(["PM", "1 234,56 €", "-20", "1.234,5", "12 345 678"]);
    expect(["Montant", "12.03.2026", "3 10,00", "1.2.3", "5,5 %", "Page 1/2"].map(total)).toEqual(Array(6).fill(null));
    // And a number alone is no unit.
    expect(cells(priced, line(["2", 22], ["Robinet", 40], ["999,99", 296]))).toBeNull();
  });

  it("stops at the title of a summary printed under the table", () => {
    const item = line(["Lavabo", 40], ["u", 301], ["3", 348]);
    expect(read(item, null, line(["Récapitulatif général", 40]), line(["Lot 1", 40], ["33,45", 488]))).toEqual({
      rows: [{ row_index: 0, cells: ["", "Lavabo", "u", "3", "", ""] }],
      consumed: 2,
    });
    // An item that starts with the same word is an item.
    expect(cells(item, line(["Récapitulatif des essais à fournir", 40], ["u", 301], ["1", 348]))).toHaveLength(2);
    // Alone on its line, it may be the first line of a designation: an item number, a unit or a quantity under it
    // are no summary, and dropping them would drop an item.
    const title = line(["Récapitulatif des essais à fournir", 40]);
    expect(read(item, null, title, line(["par l'entreprise", 40], ["ens", 298], ["1", 348]))).toBeNull();
    expect(read(item, null, title, null, line(["2", 22], ["Évier", 40], ["u", 301], ["1", 348]))).toBeNull();
    expect(read(item, null, title, line(["08", 20], ["Plomberie", 40], ["33,45", 488]))).toBeNull();
  });

  it("leaves out a page footer: short lines without a number, printed far below the table and nothing else that far", () => {
    const item = line(["1", 22], ["Lavabo", 40], ["u", 301], ["3", 348]);
    const footer = line(["Fait à Lyon", 40], ["Page 1/2", 490]);
    expect(read(item, null, null, null, footer)).toMatchObject({ rows: [{ cells: ["1", "Lavabo", "u", "3", "", ""] }], consumed: 4 });
    // Printed with the table, it has no certain place: dropping it would drop a row as easily.
    expect(read(item, null, footer)).toBeNull();
    // When the whole page is printed that far apart, nothing is a footer.
    expect(cells(item, null, null, null, line(["VENTILATION", 40]), null, null, null, line(["Sans objet", 40]))).toHaveLength(3);
  });

  it("reads an item printed far below the table only when it reads in full, and never drops one", () => {
    const item = line(["1", 22], ["Lavabo", 40], ["u", 301], ["3", 348]);
    expect(cells(item, null, null, null, full(["1", 348], ["2 500,00", 400], ["2 500,00", 485]))).toHaveLength(2);
    // An item without prices, an item « pour mémoire », a footer with a page number: one cannot be told from another.
    expect(read(item, null, null, null, line(["2", 22], ["Option", 40], ["u", 301], ["1", 348]))).toBeNull();
    expect(read(item, null, null, null, line(["Z01", 18], ["Nettoyage de fin de chantier", 40], ["ens", 298], ["PM", 490]))).toBeNull();
    expect(read(item, null, null, null, line(["DPGF lot 05", 40], ["Ind. B", 296], ["3", 348]))).toBeNull();
    // An amount the way the estimate reads one, in brackets or with its currency, is an amount here too.
    for (const amount of ["(100,00)", "100,00 EUR", "-100,00 € HT", "1/2"]) {
      expect(read(item, null, null, null, line(["Remise commerciale", 40], [amount, 480]))).toBeNull();
    }
  });

  it("gives up when a number printed after the last item is named by no item number, unit or label of a total", () => {
    const item = line(["1", 22], ["Lavabo", 40], ["u", 301], ["3", 348]);
    const second = line(["2", 22], ["Évier", 40], ["u", 301], ["1", 348]);
    // A page number under « Qté », a year under « PU HT »: a footer as easily as a row, whatever follows it.
    expect(read(item, null, line(["DPGF lot 05 - indice B", 40], ["3", 348]))).toBeNull();
    expect(read(item, null, line(["Entreprise fictive", 40], ["2026", 402]), null, line(["Capital social", 40]))).toBeNull();
    // A unit names an item only when the table does not number its items.
    expect(read(item, second, null, line(["DPGF lot 05", 40], ["Ind. B", 296], ["3", 348]))).toBeNull();
    expect(cells(line(["Lavabo", 40], ["u", 301], ["3", 348]), null, line(["Fourreaux", 40], ["ml", 298], ["5", 348]))).toHaveLength(2);
    expect(cells(item, null, line(["Total HT", 40], ["33,45", 488]))).toHaveLength(2);
    expect(cells(item, null, line(["2", 22], ["Fourreaux", 40], ["5", 348]))).toHaveLength(2);
  });

  it("gives up when a line has no certain place, and reads no table without a number", () => {
    const item = line(["Lavabo", 40], ["u", 301], ["3", 348]);
    expect(read(item, line(["Mitigeur thermostatique complet avec tous ses accessoires de pose et de réglage2", 40]))).toBeNull();
    // A heading repeated over a summary, a list of titles.
    expect(read(line(["Lavabo", 40], ["u", 301]))).toBeNull();
  });

  it("gives up when quantities are printed left of the designation", () => {
    expect(readHeadedRows(["Qté", "Désignation", "U", "PU HT"], [[20, 36], [60, 120], [300, 306], [400, 424]],
      [line(["3", 22], ["Lavabo", 60], ["u", 301]), line(["12 Mitigeur", 22], ["u", 301])])).toBeNull();
  });

  const bottom = [
    line(["Lavabo-plan comprenant :", 40]), line(["12", 22]), line(["- un siphon", 40], ["ens", 298], ["1", 348]), null,
    line(["Corbeille murale", 40]), line(["en inox poli", 40]), line(["à fixation", 40], ["u", 301], ["2", 348]), null,
  ];

  it("joins the lines of a designation when two groups of the page close on their only line of values", () => {
    expect(cells(
      ...bottom,
      line(["Tube PVC D.32", 40], ["ml", 298]), line(["Tube PVC D.40", 40], ["ml", 298], ["5", 348]), null,
      line(["Essais (inclus)", 40]), line(["Sous-total", 40], ["160,00", 485]),
    )).toEqual([
      ["12", "Lavabo-plan comprenant : - un siphon", "ens", "1", "", ""],
      ["", "Corbeille murale en inox poli à fixation", "u", "2", "", ""],
      ["", "Tube PVC D.32", "ml", "", "", ""],
      ["", "Tube PVC D.40", "ml", "5", "", ""],
      // A line of totals is never the designation of the lines above it.
      ["", "Essais (inclus)", "", "", "", ""],
      ["", "Sous-total", "", "", "", "160,00"],
    ]);
  });

  it("joins the lines under a first line of values, and opens a row at each number", () => {
    expect(cells(
      line(["Lavabo", 40], ["u", 301], ["3", 348]), line(["sur colonne", 40]), line(["y compris fixations", 40]), null,
      line(["Mitigeur", 40], ["u", 301], ["2", 348]), line(["thermostatique", 40]), line(["chromé", 40]), null,
      line(["Vanne", 40], ["u", 301], ["6", 348]), line(["en laiton", 40]), line(["quart de tour", 40]), null,
      line(["Évier", 40], ["u", 301], ["1", 348]), line(["à poser", 40]), line(["sur meuble", 40]),
      line(["2", 22], ["VENTILATION", 40]), line(["Bouche", 40], ["u", 301], ["4", 348]), null,
      line(["Sous-total", 40], ["50,00", 488]),
    )).toEqual([
      ["", "Lavabo sur colonne y compris fixations", "u", "3", "", ""],
      ["", "Mitigeur thermostatique chromé", "u", "2", "", ""],
      ["", "Vanne en laiton quart de tour", "u", "6", "", ""],
      ["", "Évier à poser sur meuble", "u", "1", "", ""],
      ["2", "VENTILATION", "", "", "", ""],
      ["", "Bouche", "u", "4", "", ""],
      ["", "Sous-total", "", "", "", "50,00"],
    ]);
  });

  it("gives up when an item number is printed at mid-height under values that have none", () => {
    // Values on the first line, the number on the second: the number of this item as easily as the next one's.
    expect(cells(
      line(["Lavabo", 40], ["u", 301], ["3", 348]), line(["1", 22], ["sur colonne", 40]), line(["avec fixations", 40]), null,
      line(["Évier", 40], ["u", 301], ["1", 348]), line(["2", 22], ["à poser", 40]), line(["sur meuble", 40]),
    )).toBeNull();
  });

  it("keeps every printed line a row when the page does not show clearly where the values are printed", () => {
    // One group only.
    expect(cells(...bottom.slice(0, 4), line(["Évier", 40], ["u", 301], ["1", 348]))).toHaveLength(4);
    // Two groups close on their values, but they may be titles above a one-line item: text under the values of
    // another group says the values open a designation there.
    expect(cells(...bottom, line(["Lavabo", 40], ["u", 301], ["3", 348]), line(["sur colonne", 40]))).toHaveLength(8);
    // The same text printed between two lines of values, the first of its group: it may continue the item above.
    expect(cells(...bottom, line(["Lavabo", 40], ["u", 301], ["3", 348]), line(["sur colonne", 40]),
      line(["Évier", 40], ["u", 301], ["1", 348]))).toHaveLength(9);
  });

  it("closes a designation with values printed on a line of their own, and reads nothing when they close none", () => {
    expect(cells(...bottom, line(["Distributeur de savon", 40]), line(["u", 301], ["4", 348]))?.at(-1))
      .toEqual(["", "Distributeur de savon", "u", "4", "", ""]);
    // Under a row that has its values, an amount may be its total as well as an unlabelled subtotal.
    expect(cells(...bottom, line(["Robinet", 40], ["u", 301], ["2", 348], ["50,00", 400]), line(["260,00", 485]))).toBeNull();
    expect(cells(line(["Lavabo", 40], ["u", 301], ["3", 348]), null, line(["u", 301], ["4", 348]))).toBeNull();
    // Values printed mid-height of their designation, with the item number: three lines, and no way to join them.
    expect(cells(line(["Lavabo sur colonne", 40]), line(["12", 22], ["u", 301], ["3", 348]), line(["y compris fixations", 40]))).toBeNull();
  });

  it("reads twenty thousand lines without slowing down", () => {
    const lines = Array.from({ length: 20_000 }, (_, index) =>
      (index % 4 === 3 ? null : line([`Ouvrage ${index}`, 40], ["u", 301], [String(index), 340])));
    const start = performance.now();
    expect(read(...lines)?.rows).toHaveLength(15_000);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
