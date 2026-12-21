import { describe, expect, it } from "vitest";

import { takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { sheetScaleOrigins, withConfirmedSheetScale } from "@/lib/takeoff/sheet-scale-retained";

const SHA = "a".repeat(64);
const OTHER_SHA = "b".repeat(64);

describe("sheet scale origins in the launch review", () => {
  const plan = takeoffPreparationSourceSchema.parse({
    document_id: "plan-a", document_name: "Plan fictif.pdf", kind: "plan", active: true, confirmed: false,
    pages: [], page_count: 4, revision: null, source_version: "v1", content_hash: SHA,
    sheet_scales: { sha256: SHA, pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" },
      { page: 2, denominator: 50, basis: "confirmed" },
      { page: 3, denominator: 50, basis: "confirmed" },
    ] },
  });

  it("distingue le repérage de la vérification d’échelle même avant de connaître le nombre de pages", () => {
    const sheet = { page: 4, width: 100, height: 100, reading: "combined" as const, zones: [
      { bounds: { x0: 0, y0: 0, x1: 100, y1: 100 }, ratio: 25, include: false },
    ] };
    const reviewed = { ...plan, view_scales: { sha256: SHA, sheets: [sheet] } };
    const line = "p. 4 · Repérage validé · Vues complémentaires";
    expect(sheetScaleOrigins({ ...reviewed, pages: [4] })).toEqual({ pending: false, lines: [line] });
    expect(sheetScaleOrigins({ ...reviewed, page_count: null }).lines.slice(-2)).toEqual([line, "Autres pages · À confirmer"]);
  });

  it("distinguishes evidence for equal ratios, groups consecutive sheets and marks unknowns", () => {
    expect(sheetScaleOrigins(plan)).toEqual({ pending: true, lines: [
      "p. 1 · 1/50 · Cartouche et format", "p. 2-3 · 1/50 · Confirmation manuelle", "p. 4 · À confirmer",
    ] });
    expect(sheetScaleOrigins({ ...plan, pages: [2] })).toEqual({
      pending: false, lines: ["p. 2 · 1/50 · Confirmation manuelle"],
    });
  });

  it("never reports a previous file's ratio or one the worker ignores on a supporting view", () => {
    expect(sheetScaleOrigins({ ...plan, content_hash: OTHER_SHA }).lines).toEqual(["p. 1-4 · À confirmer"]);
    expect(sheetScaleOrigins({ ...plan, drawing_view: { kind: "coupe" } }).lines).toEqual(["p. 1-4 · Recoupement sans mesure"]);
    expect(sheetScaleOrigins({ ...plan, plan_scope: "reference" })).toEqual({
      pending: false, lines: ["p. 1-4 · Recoupement sans mesure"],
    });
  });

  it("prefers the calibration of the measured page and leaves other pages independent", () => {
    expect(sheetScaleOrigins({ ...plan, pages: [1, 2] }, {
      document_id: plan.document_id, page: 1, reference_length: 2, reference_unit: "m",
      measured_span: 50, measured_span_unit: "paper_mm",
    })).toEqual({ pending: false, lines: ["p. 1 · Cote saisie", "p. 2 · 1/50 · Confirmation manuelle"] });
  });

  it("requires a complete calibration on a measurable view even when a prior ratio exists", () => {
    const source = { ...plan, pages: [1] };
    const calibration = {
      document_id: plan.document_id, page: 1, reference_length: 2, reference_unit: "m" as const,
      measured_span: 50, measured_span_unit: "pdf_points" as const,
      reference_line: { source_sha256: SHA, points: [{ x: 0, y: 0 }, { x: 50, y: 0 }] as [{ x: number; y: number }, { x: number; y: number }] },
    };
    expect(sheetScaleOrigins(source, calibration).lines).toEqual(["p. 1 · Cote pointée"]);
    expect(sheetScaleOrigins({ ...source, drawing_view: { kind: "coupe" } }, calibration)).toEqual({
      pending: false, lines: ["p. 1 · Recoupement sans mesure"],
    });
    expect(sheetScaleOrigins({ ...source, content_hash: OTHER_SHA }, calibration).pending).toBe(true);
    for (const patch of [{ measured_span: null }, { reference_unit: null }, { measured_span_unit: null }, { reference_length: null }]) {
      expect(sheetScaleOrigins(source, { ...calibration, ...patch }).lines).toEqual(["p. 1 · À confirmer"]);
    }
  });

  it("keeps an unknown page count bounded", () => {
    for (const page_count of [null, 100_000_000]) {
      const review = sheetScaleOrigins({ ...plan, page_count });
      expect(review.pending).toBe(true);
      expect(review.lines.at(-1)).toBe("Autres pages · À confirmer");
    }
  });
});

describe("withConfirmedSheetScale", () => {
  it("starts a file's retained ratios with the sheet the cote confirms", () => {
    expect(withConfirmedSheetScale(undefined, { sha256: SHA, page: 2, denominator: 100 })).toEqual({
      sha256: SHA,
      pages: [{ page: 2, denominator: 100, basis: "confirmed" }],
    });
  });

  it("keeps the ratios the other sheets of the same file already have, in page order", () => {
    const current = { sha256: SHA, pages: [
      { page: 1, denominator: 50, basis: "cartouche_format" as const },
      { page: 3, denominator: 200, basis: "confirmed" as const },
    ] };

    expect(withConfirmedSheetScale(current, { sha256: SHA, page: 2, denominator: 100 })).toEqual({
      sha256: SHA,
      pages: [
        { page: 1, denominator: 50, basis: "cartouche_format" },
        { page: 2, denominator: 100, basis: "confirmed" },
        { page: 3, denominator: 200, basis: "confirmed" },
      ],
    });
    // The retained ratios are replaced, never changed in place.
    expect(current.pages).toHaveLength(2);
  });

  it("replaces the ratio the sheet had, read or confirmed", () => {
    const current = { sha256: SHA, pages: [{ page: 2, denominator: 50, basis: "cartouche_format" as const }] };

    expect(withConfirmedSheetScale(current, { sha256: SHA, page: 2, denominator: 100 }).pages).toEqual([
      { page: 2, denominator: 100, basis: "confirmed" },
    ]);
  });

  it("drops the ratios retained on another revision of the file: they do not hold for this one", () => {
    const current = { sha256: OTHER_SHA, pages: [{ page: 1, denominator: 50, basis: "confirmed" as const }] };

    expect(withConfirmedSheetScale(current, { sha256: SHA, page: 2, denominator: 100 })).toEqual({
      sha256: SHA,
      pages: [{ page: 2, denominator: 100, basis: "confirmed" }],
    });
  });
});
