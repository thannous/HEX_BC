import { describe, expect, it } from "vitest";

import type { PdfTextItem } from "@/lib/pdf/page-render-server";
import { readLabelledTitleBlock } from "./intake-title-block";

// TI-783: the labelled title block of an A3 or larger sheet, read from the items of the larger lower-right region.
// Items are placed on the displayed page in points (1 mm ≈ 2.83 pt); each line is one item unless split by hand. Every
// layout that reads nothing here read a number and an index of two different blocks in review (a false notice).
const MM = 72 / 25.4;
const A3 = { pageWidth: 1190.55, pageHeight: 841.89 };
const item = (str: string, x: number, y: number, { size = 10, leftToRight = true } = {}): PdfTextItem =>
  ({ str, eol: false, x, y, width: leftToRight ? 0.5 * size * str.length : 0, height: leftToRight ? size : 0, leftToRight });
const stacked = (x: number, y: number, ...lines: string[]) => lines.map((line, row) => item(line, x, y + 20 * row));
const read = (items: PdfTextItem[], { truncated = false, page = A3 } = {}) => {
  const identity = readLabelledTitleBlock({ items, truncated, ...page });
  return identity && `${identity.number}/${identity.revision}/${identity.level ?? "-"}`;
};

describe("labelled title block beyond the corner", () => {
  it("reads a block whose index follows its number in one column, or later on its line", () => {
    expect(read(stacked(810, 600, "Résidence fictive « Les Tilleuls »", "N° plan : PLB-101", "Niveau : RDC", "Indice : B"))).toBe("plb-101/B/rdc");
    // « N° plan : PLB-302   Indice : B » cut in two items by the PDF; three fields cut in three.
    expect(read([item("N° plan : PLB-302", 810, 620), item("Indice : B", 810 + 85 + 8, 620)])).toBe("plb-302/B/-");
    expect(read([item("N° plan : PLB-303", 810, 620), item("Niveau : R+2", 903, 620), item("Indice : C", 975, 620)])).toBe("plb-303/C/r+2");
    expect(read([item("N° plan :", 810, 620), item("PLB-305", 860, 620), item("Indice : B", 900, 620)])).toBe("plb-305/B/-");
    // Labels and values in separate items, written labels first (a CAD export).
    expect(read([item("N° plan :", 810, 600), item("Indice :", 810, 616), item("PLB-304", 870, 600), item("B", 870, 616)])).toBe("plb-304/B/-");
  });

  it("reads nothing when the index label lies outside the number's block", () => {
    // 60 mm to the left, at the same height; 15 mm to the right on the next line; 35 mm lower in the same column.
    expect(read([item("N° plan : PLB-200", 810 - 60 * MM, 620), item("Indice : B", 810, 640)])).toBeNull();
    expect(read([item("N° plan : PLB-101", 810, 620), item("Indice : B", 810 + 16 * MM, 640)])).toBeNull();
    expect(read([item("N° plan : PLB-101", 810, 620), item("Indice : B", 810, 620 + 35 * MM)])).toBeNull();
    // On the number's line, an index 20 mm past its end belongs to another column.
    expect(read([item("N° plan : PLB-101", 810, 620), item("Indice : B", 810 + 85 + 20 * MM, 620)])).toBeNull();
  });

  it("reads nothing when the index sits above the number (the number of a box under the block)", () => {
    expect(read(stacked(810, 600, "Indice : D", "Niveau : R+1", "N° plan : PLB-100"))).toBeNull();
  });

  it("reads nothing when a line that is no « label : value » field separates the number from the index", () => {
    expect(read(stacked(810, 600, "N° plan : ARC-EXE-201", "BET fictif", "Indice : B"))).toBeNull();
    expect(read([item("N° plan : PLB-514", 810, 620), item("BET fictif", 903, 620), item("Indice : C", 960, 620)])).toBeNull();
  });

  it("reads nothing when another index label, or the index label's own line, does not read that index", () => {
    // « Ind. D » of the architect's block under the BET's index.
    expect(read(stacked(810, 600, "N° plan : PLB-000", "Indice : A", "Ind. D"))).toBeNull();
    // An empty « Indice : » cell over a format cell « A3 ».
    expect(read(stacked(810, 600, "N° plan : PLB-523", "Indice :", "A3"))).toBeNull();
    // A number label whose value is on the next line.
    expect(read(stacked(810, 600, "N° plan :", "PLB-200", "Indice : B"))).toBeNull();
  });

  it("reads nothing from a value that lies in another column of the label's line (TI-787)", () => {
    // An empty « Indice : » cell and, 95 mm to its right, a format cell « A3 ».
    expect(read([item("N° plan : PLB-101", 810, 620), item("Indice :", 810, 640), item("A3", 1120, 640)])).toBeNull();
    // An empty « N° plan : » cell and, past 15 mm, another column's code.
    expect(read([item("N° plan :", 810, 620), item("PLB-101", 810 + 45 + 16 * MM, 620), item("Indice : B", 810, 640)])).toBeNull();
    // A second « N° plan : » whose value lies in another column: two numbers, in doubt.
    expect(read([item("N° plan : 101", 810, 600), item("N° plan :", 810, 620), item("102", 1000, 620), item("Indice : B", 810, 640)]))
      .toBeNull();
    // PDF.js fills the gap between two texts of a line with a blank item: the « A3 » cell stays another column's.
    expect(read([item("N° plan : PLB-101", 810, 620), item("Indice :", 810, 640), { ...item(" ", 850, 640), width: 270, height: 0 },
      item("A3", 1120, 640)])).toBeNull();
    // A second number label cut in two items, its value far away; a literal « | » item before a second index.
    expect(read([item("N° plan : 101", 810, 600), item("N°", 640, 640), item("plan :", 653, 640), item("102", 740, 640),
      item("Indice : B", 810, 640)])).toBeNull();
    expect(read([item("N° plan : PLB-101", 810, 620), item("Indice : 2", 810, 640), item("|", 956, 640), item("3", 970, 640)])).toBeNull();
  });

  it("leaves out a level whose labels do not all read it on their line (TI-787)", () => {
    expect(read([item("N° plan : PLB-101", 810, 600), item("Niveau : R+1", 810, 620), item("Niveau :", 810, 640), item("R+2", 1000, 640),
      item("Indice : B", 810, 660)])).toBe("plb-101/B/-");
  });

  it("reads a value set apart from its label by a few millimetres (TI-787)", () => {
    expect(read([item("N° plan : PLB-101", 810, 620), item("Indice :", 810, 640), item("B", 810 + 40 + 5 * MM, 640)])).toBe("plb-101/B/-");
    expect(read([item("N° plan :", 810, 620), item("PLB-302", 810 + 45 + 5 * MM, 620), item("Indice : B", 810, 640)])).toBe("plb-302/B/-");
  });

  it("reads nothing when the region holds another drawing code (the sheet's own number under another label)", () => {
    expect(read(stacked(810, 600, "Plan : P11-R1-02", "N° plan : PLB-100", "Indice : D"))).toBeNull();
  });

  it("reads nothing when the line above the number introduces another drawing", () => {
    expect(read(stacked(810, 600, "Nota : voir également", "N° plan : PLB-200", "Indice : B"))).toBeNull();
    expect(read(stacked(810, 600, "Pour les colonnes montantes :", "N° plan : PLB-200", "Indice : B"))).toBeNull();
    expect(read(stacked(810, 600, "Plan du R+1", "N° plan : PLB-200", "Indice : B"))).toBeNull();
    // Nor a heading above the fields that precede the number (an inset whose scale sits between them, third review).
    expect(read(stacked(810, 600, "Plan de repérage", "Échelle : 1/200", "N° plan : PLB-000", "Indice : B"))).toBeNull();
    expect(read(stacked(810, 600, "Résidence « Les Tilleuls »", "Échelle : 1/100", "N° plan : PLB-101", "Indice : B")))
      .toBe("plb-101/B/-");
    // Nor the index's own line, before its label.
    expect(read(stacked(810, 600, "N° plan : PLB-101", "Niveau : R+1", "Plan support architecte – Indice : D"))).toBeNull();
  });

  it("reads nothing when text beside the number and index labels introduces another drawing (TI-787)", () => {
    const beside = (heading: string, y: number, { size = 10 } = {}) =>
      [item(heading, 650, y, { size }), item("N° plan : PLB-200", 810, 620), item("Indice : B", 810, 640)];
    for (const heading of ["Plan de repérage", "Plan de situation", "Extrait"]) expect(read(beside(heading, 620))).toBeNull();
    // Off the number's baseline, beside the block; a larger heading.
    for (const y of [612, 615, 617, 623, 625, 628, 630]) expect(read(beside("Plan de repérage", y))).toBeNull();
    for (const y of [616, 624]) expect(read(beside("PLAN DE REPÉRAGE", y, { size: 12 }))).toBeNull();
    // A merged cell beside the rows, on the level's line between number and index.
    expect(read([item("Plan de repérage", 650, 640), ...stacked(810, 620, "N° plan : PLB-200", "Niveau : R+1", "Indice : B")])).toBeNull();
    // A heading followed by a value, or a note, is still a heading, beside the number or beside the index.
    expect(read(beside("Plan de repérage : niveau R+1", 620))).toBeNull();
    expect(read(beside("Note : voir plan architecte", 620))).toBeNull();
    expect(read([item("N° plan : PLB-200", 810, 620), item("Note : voir plan architecte", 630, 640), item("Indice : B", 810, 640)])).toBeNull();
    // A heading ending with a colon, or not, just left of the label.
    for (const heading of ["Plan de repérage :", "Plan de repérage"]) {
      expect(read([item(heading, 700, 620), item("N° plan : PLB-200", 810, 620), item("Indice : B", 810, 640)])).toBeNull();
    }
    for (const heading of ["Plan support architecte :", "Plan support architecte"]) {
      expect(read([...stacked(810, 600, "N° plan : PLB-101", "Niveau : R+1"), item(heading, 680, 640), item("Indice : D", 810, 640)]))
        .toBeNull();
    }
    // Free text without a heading word beside the number stays read.
    expect(read([item("Lot 11 – Plomberie", 650, 620), item("N° plan : PLB-200", 810, 620), item("Indice : B", 810, 640)]))
      .toBe("plb-200/B/-");
  });

  it("reads a grid title block whose other column holds neutral fields beside the number, and nothing past a heading word (TI-787)", () => {
    const grid = (field: string) => read([item(field, 630, 620), item("N° plan : PLB-101", 810, 620), item("BET : Fluides fictifs", 630, 640),
      item("Indice : B", 810, 640)]);
    for (const field of ["Phase : EXE", "Échelle : 1/50", "BET : Fluides fictifs", "Maître d'ouvrage : SCI fictive", "Réf. affaire : 2026-015",
      "Date : 12/09/26"]) expect(grid(field)).toBe("plb-101/B/-");
    // The accepted price: a field that names a heading word reads nothing, as free text does.
    for (const field of ["Architecte : Atelier fictif", "Projet : Ensemble immobilier fictif", "Situation : 12 rue fictive",
      "Référence affaire : 2026-015", "Titre : Schéma de principe plomberie", "Atelier d'architecture fictif"]) expect(grid(field)).toBeNull();
  });

  it("reads a basement level as the block's level, not as another drawing's code", () => {
    expect(read(stacked(810, 620, "N° plan : PLB-101", "Niveau : R-1", "Indice : B"))).toBe("plb-101/B/r-1");
    expect(read(stacked(810, 620, "N° plan : PLB-102", "Niveau : SS-1", "Indice : C"))).toBe("plb-102/C/ss-1");
  });

  it("reads nothing from a number cited in a sentence or an index without a colon", () => {
    expect(read(stacked(810, 600, "Lot 11 : colonnes détaillées au", "plan n° PLB-200", "Indice : B"))).toBeNull();
    expect(read(stacked(810, 600, "N° plan : PLB-101", "Indice B"))).toBeNull();
  });

  it("reads nothing from a list or a box of other drawings", () => {
    expect(read(stacked(810, 600, "Fond de plan architecte", "N° plan : ARC-EXE-R1-001", "Indice : D"))).toBeNull();
    expect(read(stacked(810, 600, "LISTE DES PLANS", "Lot 11 : plomberie", "N° plan : PLB-200", "Indice : C"))).toBeNull();
  });

  it("reads nothing on an A4, from a region past its bound or from labels that do not run left to right", () => {
    const block = stacked(500, 400, "N° plan : PLB-101", "Indice : B");
    expect(read(block)).toBe("plb-101/B/-");
    expect(read(block, { page: { pageWidth: 841.89, pageHeight: 595.28 } })).toBeNull();
    expect(read(block, { truncated: true })).toBeNull();
    expect(read([item("N° plan : PLB-101", 810, 600, { leftToRight: false }), item("Indice : B", 810, 620)])).toBeNull();
    expect(read([item("N° plan : PLB-101", 810, 600), item("Indice : B", 810, 620, { leftToRight: false })])).toBeNull();
  });

  it("leaves out a level whose label lies outside the block", () => {
    expect(read([...stacked(810, 600, "N° plan : PLB-101", "Indice : B"), item("Niveau : R+1", 810 - 60 * MM, 600)])).toBe("plb-101/B/-");
  });
});
