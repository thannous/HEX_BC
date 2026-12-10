import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { PDFDocument, PDFName, PDFNumber, PageSizes, degrees } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it, vi } from "vitest";
import { editableRegister, registerQuantities, type StoredVerticalRegister } from "../vertical-register";
import { pointsToMetres } from "../vectors/geometry";
import { buildVerticalExport, VerticalExportError } from "./export-model";
import { makePlanPdf } from "./export-plan-pdf";
import { columnStrokes, makeSectionPdf, sectionLevels, sectionRun } from "./export-section-pdf";
import { makeVerticalWorkbook } from "./export-workbook";
import type { Calage, Mark, Plan, Reperage } from "./model";

const title = { project: "École fictive", building: "Atelier", date: "10/12/2026" };
async function fixture() {
  const doc = await PDFDocument.create();
  const original = doc.addPage([300, 450]);
  original.setCropBox(25, 40, 200, 360);
  original.setRotation(degrees(90));
  original.node.set(PDFName.of("UserUnit"), PDFNumber.of(2));
  // Original ink at the same physical point as the first mark, very close to the visible upper right corner.
  original.drawText("X", { x: 35, y: 396.4, size: 6 });
  const bytes = new Uint8Array(await doc.save()).buffer;
  const plan: Plan = {
    source_kind: "plan_file",
    source_id: "pdf",
    content_hash: createHash("sha256").update(new Uint8Array(bytes)).digest("hex"),
    page: 1,
    file_id: "f",
    zone: "Est",
    document_name: "Atelier.pdf",
  };
  const levels = ["RDC", "Mezzanine", "Étage"].map((level, rank) => ({
    id: String(rank),
    level,
    rank,
    building: title.building,
    altitude_m: [0, 1, 3.005][rank],
    altitude_nature: "fini" as const,
    altitude_datum: "NGF",
  }));
  const stored: StoredVerticalRegister = {
    revision: 1,
    stack_revision: 1,
    levels,
    shafts: [{ id: "s", label: null, number: 2 }],
    verticals: [
      {
        id: "v",
        nature: "EU",
        number: "1",
        rank: 0,
        note: "Essai",
        set_at: "",
        set_by: "",
        shaft_id: "s",
        runs: [
          {
            id: "r",
            position: 0,
            bottom_level_id: "0",
            bottom_level_label: "RDC",
            top_level_id: "2",
            top_level_label: "Étage",
            crosses_top_slab: false,
            extra_length_m: 0.1,
            typed_height_m: null,
            extra_note: "Raccord",
            material: "Fonte",
            diameter: "DN 100",
          },
        ],
      },
    ],
  };
  const frame: Calage = {
    ...plan,
    id: "ref",
    revision: 1,
    building: title.building,
    role: "reference",
    method: "reference",
    status: "validated",
    linked: false,
    review: false,
    source_id: "historique",
    a: 1,
    b: 0,
    tx: 0,
    ty: 0,
    page_width_pt: 720,
    page_height_pt: 400,
    frame_denominator: 72,
    evidence: {},
  };
  const calage: Calage = {
    ...frame,
    ...plan,
    id: "calage",
    role: "aligned",
    method: "two_marks",
    linked: true,
    a: 0,
    b: 1,
    tx: 30,
    ty: 12,
    frame_denominator: null,
  };
  // F rotates the visible page by 90 degrees into the historical reference frame.
  const mark: Mark = {
    id: "m",
    revision: 1,
    vertical_id: "v",
    level_id: "0",
    frame_id: "ref",
    replace: false,
    review: false,
    placed_on: { ...plan, point: { x: 0.99, y: 0.05 } },
    x: 10,
    y: 724.8,
  };
  const data: Reperage = {
    stack_revision: 1,
    register_revision: 1,
    can_write: false,
    resets: {},
    levels: levels.map((l) => ({ ...l, plans: l.rank === 1 ? [] : [plan] })).reverse(),
    verticals: [{ id: "v", name: "EU.1", shaft: 2, buildings: [title.building], intervals: [[0, 2]] }],
    calages: [frame, calage],
    marks: [mark, { ...mark, id: "haut", level_id: "2", x: 32 }],
  };
  return { data, stored, bytes, plan };
}

describe("Livrables des verticales", () => {
  it("ouvre les pages dans l’ordre et superpose l’ovale à l’encre sur un CropBox tourné, UserUnit 2", async () => {
    const { data, stored, bytes } = await fixture();
    const model = buildVerticalExport(data, stored, title.building);
    expect(model.sheets.map((s) => s.level.level)).toEqual(["RDC", "Mezzanine", "Étage"]);
    expect(model.sheets[0].plans[0].marks[0]).toMatchObject({ name: "EU.1", shaft: 2, x: 0.99, y: 0.05 });
    const load = vi.fn(async () => bytes);
    const task = getDocument({ data: new Uint8Array(await makePlanPdf(model, title, load)), useSystemFonts: true });
    try {
      const pdf = await task.promise;
      expect(pdf.numPages).toBe(6);
      expect(load).toHaveBeenCalledTimes(1);
      const page = await pdf.getPage(1),
        content = await page.getTextContent();
      const items = content.items.flatMap((item) => ("str" in item ? [item] : []));
      const anchor = items.find((item) => item.str === "X")!,
        label = items.find((item) => item.str === "EU.1")!;
      // Helvetica kerning applied by PDF.js changes the extracted advance by a fraction of a point.
      expect(Math.abs(label.transform[4] + label.width / 2 - anchor.transform[4])).toBeLessThan(0.5);
      expect(label.transform[5] + 3.5).toBeCloseTo(anchor.transform[5], 3);
      expect(label.transform[4] + label.width).toBeLessThan(page.view[2]);
      expect(items.some((item) => item.str === "GT 2")).toBe(true);
      for (const [pageNumber, state] of [
        [2, "Repérée"],
        [4, "Non repérée"],
      ] as const) {
        const table = await (await pdf.getPage(pageNumber)).getTextContent();
        expect(table.items.flatMap((i) => ("str" in i ? [i.str] : []))).toContain(state);
      }
    } finally {
      await task.destroy();
    }
  });

  it("sans calage validé utilise exclusivement le témoin de la même feuille, jamais un repère à replacer", async () => {
    const { data, stored, plan, bytes } = await fixture();
    data.calages[1].status = "presumed";
    data.marks[0].placed_on!.point = { x: 0.1, y: 0.2 };
    data.marks[1].replace = true;
    data.levels[2].plans.push({ ...plan, source_id: "autre" });
    const model = buildVerticalExport(data, stored, title.building);
    expect(model.sheets[0].plans[0].marks[0]).toMatchObject({ x: 0.1, y: 0.2 });
    expect(model.sheets[0].plans[1].marks).toEqual([]);
    expect(model.sheets[2].plans[0].marks).toEqual([]);
    expect(model.sheets[2].rows[0].state).toBe("À replacer");
    const task = getDocument({
      data: new Uint8Array(await makePlanPdf(model, title, async () => bytes)),
      useSystemFonts: true,
    });
    try {
      const page = await (await task.promise).getPage(1);
      expect((await page.getTextContent()).items.some((i) => "str" in i && i.str.includes("calage non validé"))).toBe(
        true,
      );
    } finally {
      await task.destroy();
    }
    await expect(makePlanPdf(model, title, async () => new ArrayBuffer(4))).rejects.toThrow(VerticalExportError);
    expect(() => buildVerticalExport(data, { ...stored, revision: 2 }, title.building)).toThrow(VerticalExportError);
  });

  it("coupe à l’altitude ou au rang, compte seulement au-delà de 50 cm et arrête le tronçon sous la dalle", async () => {
    const { data, stored } = await fixture();
    const model = () => buildVerticalExport(data, stored, title.building);
    const layout = sectionLevels(stored.levels);
    expect(layout.altitudes).toBe(true);
    const [l, m, h] = layout.levels;
    expect((m.y - l.y) / (h.y - l.y)).toBeCloseTo(1 / 3.005);
    const path = () => sectionRun(model().verticals[0].runs[0], layout.levels)!;
    expect(path().top).toBeLessThan(h.y);
    expect(path().ticks).toEqual([m.y]);
    expect(path().offsets).toEqual([(m.y + h.y) / 2]);
    const pdf = await PDFDocument.load(await makeSectionPdf(model(), title));
    expect(pdf.getPage(0).getSize()).toEqual({ width: PageSizes.A3[1], height: PageSizes.A3[0] });
    data.marks[0].x = 0;
    data.calages[0].frame_denominator = 127;
    data.marks[1].x = 500 / ((25.4 / 72) * 127);
    expect(pointsToMetres(data.marks[1].x, 127)).toBe(0.5);
    expect(path().offsets).toEqual([]);
    data.marks[1].x += 0.00001;
    expect(path().offsets).toHaveLength(1);
    data.marks[1].review = true;
    expect(path().offsets).toEqual([]);
    data.marks[1].review = false;
    data.calages[0].frame_denominator = null;
    expect(path().offsets).toEqual([]);
    stored.levels[1].altitude_m = null;
    const ranks = sectionLevels(stored.levels);
    expect(ranks.altitudes).toBe(false);
    expect(ranks.levels[1].y).toBe((l.y + h.y) / 2);
  });

  it("garde une seule ligne par niveau à la jonction de deux tronçons et imprime un repère de toute origine", async () => {
    const { data, stored } = await fixture();
    const [first] = stored.verticals[0].runs;
    stored.verticals[0].runs.push({
      ...first,
      id: "suivant",
      position: 1,
      bottom_level_id: "1",
      material: "PVC",
      diameter: "DN 80",
    });
    first.top_level_id = "1";
    const detected = { ...data.marks[0], id: "milieu", level_id: "1", origin: "detected" };
    data.marks.push(detected);
    data.levels[1].plans = data.levels[2].plans;
    const model = buildVerticalExport(data, stored, title.building);
    expect(model.sheets[1].plans[0].marks.map((m) => m.name)).toEqual(["EU.1"]);
    expect(model.sheets[1].rows).toHaveLength(1);
    expect(model.sheets[1].rows[0]).toMatchObject({
      name: "EU.1",
      material: "Fonte / PVC",
      diameter: "DN 100 / DN 80",
      state: "Repérée",
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(new Uint8Array(await makeVerticalWorkbook(model, title)).buffer);
    expect(book.worksheets[0].rowCount).toBe(3);
    expect(book.worksheets[2].rowCount).toBe(4);
    expect(book.worksheets[2].getCell("E3").value).toBe(model.sheets[1].rows[0].material);
  });

  it("garde le décalage d’un dévoiement d’un tronçon au suivant", async () => {
    const { data, stored } = await fixture();
    const [first] = stored.verticals[0].runs;
    stored.verticals[0].runs.push({ ...first, id: "suivant", position: 1, bottom_level_id: "1", diameter: "DN 80" });
    Object.assign(first, { top_level_id: "1", crosses_top_slab: true });
    data.marks.push({ ...data.marks[1], id: "milieu", level_id: "1" });
    const model = buildVerticalExport(data, stored, title.building);
    expect(model.verticals[0].runs.map((r) => r.offsets.length)).toEqual([1, 0]);
    const layout = sectionLevels(model.levels).levels;
    const [low, mid] = layout;
    const { strokes } = columnStrokes(model.verticals[0], layout);
    const risers = strokes.filter((s) => s.x1 === s.x2 && s.y1 !== s.y2);
    expect(risers.map((s) => [s.x1, s.y1])).toEqual([
      [0, low.y],
      [13, (low.y + mid.y) / 2],
      [13, mid.y],
    ]);
    expect(strokes).toContainEqual({ x1: 8, y1: mid.y, x2: 18, y2: mid.y });
  });

  it("laisse au bâtiment d’arrivée les quantités d’une verticale déplacée, l’ancien repère restant à replacer", async () => {
    const { data, stored } = await fixture();
    const annexe = (id: string, level: string, rank: number) => ({
      ...stored.levels[0],
      id,
      level,
      rank,
      building: "Annexe",
      altitude_m: rank * 3,
    });
    stored.levels.push(annexe("a0", "RDC", 0), annexe("a1", "R+1", 1));
    Object.assign(stored.verticals[0].runs[0], { bottom_level_id: "a0", top_level_id: "a1" });
    data.verticals[0].buildings = ["Annexe"];
    for (const mark of data.marks) mark.replace = true;
    const q = registerQuantities(editableRegister(stored), stored.levels).verticals.get("v")!.runs[0];
    expect(q.length).toBeGreaterThan(0);
    const old = buildVerticalExport(data, stored, title.building);
    expect(old.verticals[0].runs).toEqual([]);
    expect(old.verticals[0].marked.map((l) => l.level)).toEqual(["RDC", "Étage"]);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(new Uint8Array(await makeVerticalWorkbook(old, title)).buffer);
    expect(book.worksheets[0].getCell("J2").value).toBeNull();
    expect(book.worksheets[0].getCell("N2").value).toBe("RDC (à replacer), Étage (à replacer)");
    expect(book.worksheets[0].getCell("P2").value).toBe("Sans tronçon");
    expect(buildVerticalExport(data, stored, "Annexe").verticals[0].runs[0].length).toBe(q.length);
  });

  it("relit dans Excel les mesures de la rubrique, les trois vues, les états au niveau et les formats français", async () => {
    const { data, stored } = await fixture();
    const q = registerQuantities(editableRegister(stored), stored.levels).verticals.get("v")!.runs[0];
    const model = buildVerticalExport(data, stored, title.building);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(new Uint8Array(await makeVerticalWorkbook(model, title)).buffer);
    expect(book.worksheets.map((s) => s.name)).toEqual(["Par verticale", "Par gaine", "Par niveau"]);
    for (const sheet of book.worksheets) {
      expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
      expect(sheet.autoFilter).toBeTruthy();
    }
    for (const sheet of book.worksheets.slice(0, 2)) {
      expect(sheet.getCell("H2").value).toBe(q.slabs);
      expect(sheet.getCell("I2").value).toBe(q.height!.value);
      expect(sheet.getCell("J2").value).toBe(q.length);
      expect(sheet.getCell("J2").numFmt).toBe("[$-040C]0.00");
      expect(sheet.getCell("N2").value).toBe("RDC, Étage");
      expect(sheet.getCell("O2").value).toBe(1);
    }
    const levels = book.worksheets[2];
    expect(levels.rowCount).toBe(4);
    expect(levels.getCell("A3").value).toBe("Mezzanine");
    expect(levels.getCell("G3").value).toBe(model.sheets[1].rows[0].state);
  });
});
