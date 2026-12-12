import { PDFDocument } from "pdf-lib";
import { matchesZoneSheet } from "../affaires/plan-zone-page-server";
import { describe, expect, it } from "vitest";
import { detectDrawingKind, drawingPageKind, isSupportingView } from "./drawing-view";
import { proposeSheetZones } from "./propose-sheet-zones";
import { scaleSummary, zoneBookSchema, zoneCheck, zoneSheetSchema } from "./sheet-zones";
import { createEmptyAffaireIntakeExtractedMetadata } from "../affaires/intake";
import { buildAffaireIntakeReanalysisUpdate } from "../affaires/intake-reanalysis";

const size = { width: 900, height: 500 };
const raster = { ...size, data: new Uint8ClampedArray(size.width * size.height * 4).fill(255) };
const caption = (x: number, y: number, str: string) => ({ x, y, str, width: 80, height: 14, angle: 0 });
const page = { page: 1, ...size };
const checked = { ratio: 50, include: true, bounds: { x0: 20, x1: 440, y0: 20, y1: 220 },
  reference: { from: { x: 25, y: 120 }, to: { x: 205, y: 120 }, metres: 3.175 } };
const book = { sha256: "a".repeat(64), sheets: [{ ...page, zones: [checked] }] };

describe("cadres de feuille", () => {
  it("relit le format réel de la page demandée avec le lecteur borné du serveur", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]);
    pdf.addPage([900, 750]).drawText("Échelle 1:50");
    const bytes = await pdf.save();
    const sheet = { page: 2, width: 900, height: 750 };
    expect(await matchesZoneSheet(bytes, sheet)).toBe(true);
    expect(await matchesZoneSheet(bytes, { ...sheet, page: 1 })).toBe(false);
    expect(await matchesZoneSheet(bytes, { ...sheet, page: 3 })).toBe(false);
  });
  it("distingue les vues même au même rapport, sans compter les folios", () => {
    const zones = proposeSheetZones(raster, size, [caption(50, 200, "1 : 20"), caption(50, 470, "1 : 20"),
      caption(480, 470, "1 : 20"), caption(760, 495, "Page 1/100")]);
    expect(zones).toHaveLength(3);
    expect(scaleSummary(zones)).toBe("1:20");
    expect(zones.every(z => !z.include && !z.reference)).toBe(true);
    expect(zoneSheetSchema.safeParse({ ...page, zones }).success).toBe(true);
    expect(scaleSummary([...zones, checked])).toBe("2 échelles");
  });

  it("suit le cadre imprimé et garde les deux échelles indépendantes", () => {
    const image = { ...raster, data: raster.data.slice() };
    for (const x of [20, 470]) {
      for (let i = x; i <= x + 410; i++) for (const y of [15, 215]) image.data.fill(0, 4*(y*900+i), 4*(y*900+i)+3);
      for (let j = 15; j <= 215; j++) for (const i of [x, x+410]) image.data.fill(0, 4*(j*900+i), 4*(j*900+i)+3);
    }
    const zones = proposeSheetZones(image, size, [caption(40, 90, "Échelle 1/100"), caption(490, 90, "Ech. 1/50")]);
    expect(zones.map(z => z.ratio)).toEqual([100, 50]);
    expect(zones[1].bounds).toEqual({ x0: 470, y0: 15, x1: 880, y1: 215 });
  });

  it("refuse les chevauchements, les mauvaises cotes, les contrôles hors cadre et les doublons de page", () => {
    expect(zoneBookSchema.safeParse(book).success).toBe(true);
    expect(zoneCheck(checked)?.consistent).toBe(true);
    expect(zoneCheck(checked)?.measured).toBeCloseTo(3.175, 8);
    expect(zoneCheck({ ...checked, ratio: 100 })?.consistent).toBe(false);
    for (const zones of [[checked, checked], [{ ...checked, ratio: 100 }], [{ ...checked, reference: undefined }],
      [{ ...checked, bounds: { ...checked.bounds, x0: 30 } }], [{ ...checked, bounds: { ...checked.bounds, x1: 901 } }]])
      expect(zoneSheetSchema.safeParse({ ...page, zones }).success).toBe(false);
    expect(zoneBookSchema.safeParse({ ...book, sheets: [...book.sheets, ...book.sheets] }).success).toBe(false);
  });

  it("garde les cadres après réanalyse et protège les reprises automatiques du détail", () => {
    const drawingView = { kind: "implantation" as const, scaleSheets: book };
    expect(detectDrawingKind("Plan de détail.pdf")).toBe("detail");
    expect(detectDrawingKind("Détail B.pdf")).toBeUndefined();
    expect(detectDrawingKind("Détail B")).toBe("detail");
    expect(isSupportingView("detail")).toBe(true);
    expect(detectDrawingKind("Détail quantitatif estimatif")).toBeUndefined();
    expect(detectDrawingKind("Détail des prix")).toBeUndefined();
    expect(drawingPageKind({ document_name: "Synoptique.pdf", drawing_view: { kind: "autre", manual: true } }, 1)).toBe("synoptique");
    const plan = { document_name: "plan.pdf", drawing_view: drawingView };
    expect(drawingPageKind(plan, 1)).toBe("mixte");
    expect(drawingPageKind(plan, 2)).toBe("implantation");
    const result = buildAffaireIntakeReanalysisUpdate({ document: { document_kind: "plans", extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(), drawingView } },
      preserveManualClassification: true, now: new Date().toISOString(),
      classification: { source: "ai", result: { documentKind: "plans", confidence: .9, issues: [],
        extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), drawingView: { kind: "mixte" } } } } });
    expect(result.values.extracted_metadata.drawingView?.scaleSheets).toEqual(book);
  });
});
