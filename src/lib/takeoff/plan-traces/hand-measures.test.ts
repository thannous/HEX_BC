import { describe, expect, it } from "vitest";

import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import { planTraceCommandPageSchema } from "@/lib/takeoff/plan-traces/api-contracts";
import {
  entryAgrees,
  handMeasureCommandPage,
  handMeasureNote,
  handMeasureRetain,
  handScaleOffer,
  HAND_MEASURE_SENTENCES,
  isSecondTap,
  quantityInUnit,
  samePlanPath,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { PLAN_TRACE_SCALE_REFUSALS } from "@/lib/takeoff/plan-traces/scale";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading } from "@/lib/takeoff/item-table.test-fixtures";

// The hand measures' rules, on fictional pages and postes.

const plan = { logicalId: "a0000000-0000-4000-8000-000000000001", planFileId: "b0000000-0000-4000-8000-000000000001",
  generation: null, contentSha256: "c".repeat(64) };

describe("the page a command names", () => {
  // Page frames as pdf.js reads them: a landscape A3, a page turned a quarter, a sheet in a UserUnit of 2 with an offset box.
  const frames = [
    { viewBox: [0, 0, 1190.55, 841.89] as const, rotation: 0 as const, userUnit: 1 },
    { viewBox: [0, 0, 841.89, 1190.55] as const, rotation: 90 as const, userUnit: 1 },
    { viewBox: [12.5, 7.25, 607.1, 428.3] as const, rotation: 270 as const, userUnit: 2 },
    { viewBox: [3, 4, 600.333, 400.777] as const, rotation: 180 as const, userUnit: 1.5 },
  ];

  it("gives a new page exactly the counted marks' descriptor of the same page frame", () => {
    for (const frame of frames) {
      const page = handMeasureCommandPage({ plan, page: 3, registered: null, frameGeometry: frame });
      // What CountMarksScope sends for a mark on that page (geometryForAdd).
      expect(page?.geometry).toStrictEqual({ ...countPageGeometry(frame), view_box: [...countPageGeometry(frame).view_box] });
      expect(planTraceCommandPageSchema.safeParse(page).success).toBe(true);
    }
  });

  it("keeps the descriptor a page was registered with, and names nothing without a geometry", () => {
    const registered = { ...countPageGeometry(frames[0]), view_box: [0, 0, 1190.55, 841.89] as [number, number, number, number] };
    expect(handMeasureCommandPage({ plan, page: 2, registered, frameGeometry: frames[2] })?.geometry).toBe(registered);
    expect(handMeasureCommandPage({ plan, page: 2, registered: null, frameGeometry: null })).toBeNull();
    expect(handMeasureCommandPage({ plan, page: 2, registered: null, frameGeometry: frames[0] })).toMatchObject({
      plan_logical_id: plan.logicalId, plan_file_id: plan.planFileId, plan_generation: null, plan_content_sha256: plan.contentSha256, page: 2 });
  });
});

describe("what « retenir » writes", () => {
  it("notes what was measured, where and at which scale", () => {
    expect(handMeasureNote({ counted: 3, pages: [1], provenances: ["échelle posée à la main · 1/50"], leftOut: 0 }))
      .toBe("Mesuré à la main sur le plan : 3 tracés, page 1, échelle posée à la main (1/50).");
    expect(handMeasureNote({ counted: 2, pages: [3, 1, 3, 5], provenances: ["page vérifiée · 1/50", "échelle posée à la main · 1/100"], leftOut: 1 }))
      .toBe("Mesuré à la main sur le plan : 2 tracés, pages 1, 3 et 5, page vérifiée (1/50) ; échelle posée à la main (1/100). "
        + "1 tracé sans échelle n’est pas compté.");
  });

  it("says a long list in short, within the entry's note bound", () => {
    const note = handMeasureNote({ counted: 40, pages: Array.from({ length: 40 }, (_, page) => page + 1),
      provenances: Array.from({ length: 30 }, (_, index) => `zone « Détail ${index} » vérifiée · 1/${index + 10}`), leftOut: 0 });
    expect(note.length).toBeLessThanOrEqual(500);
    expect(note).toBe("Mesuré à la main sur le plan : 40 tracés sur 40 pages, 30 échelles différentes.");
  });

  it("gives the total in the poste's unit to two decimals, and compares an entry with it", () => {
    expect(quantityInUnit(20.504, "m")).toBe(20.5);
    expect(quantityInUnit(20.5, "ml")).toBe(20.5);
    expect(quantityInUnit(20.5, "cm")).toBe(2050);
    expect(quantityInUnit(20.5, "u")).toBeNull();
    expect(entryAgrees({ quantity: 20.5, unit: "ml" }, 20.502, "m")).toBe(true);
    expect(entryAgrees({ quantity: 2050, unit: "cm" }, 20.5, "m")).toBe(true);
    expect(entryAgrees({ quantity: 18, unit: "m" }, 20.5, "m")).toBe(false);
    expect(entryAgrees({ quantity: 20.5, unit: "u" }, 20.5, "m")).toBe(false);
  });
});

describe("a tap", () => {
  it("ends the stroke when it follows the previous one soon and close by", () => {
    expect(isSecondTap(null, { at: 10, x: 0, y: 0 })).toBe(false);
    expect(isSecondTap({ at: 0, x: 100, y: 100 }, { at: 300, x: 105, y: 104 })).toBe(true);
    expect(isSecondTap({ at: 0, x: 100, y: 100 }, { at: 900, x: 100, y: 100 })).toBe(false);
    expect(isSecondTap({ at: 0, x: 100, y: 100 }, { at: 200, x: 160, y: 100 })).toBe(false);
  });
});

describe("the scale a page offers its hand measures", () => {
  const size = { width: 1190, height: 842 };
  const verified: VectorPageRecord["scale"] = {
    status: "verified", reason: null, denominator: 50, cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true },
    format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null,
  };
  // 200 points of paper for a dimension of 3,53 m: 1/50.
  const hand = { from: { x: 100 / 1190, y: 0.8 }, to: { x: 300 / 1190, y: 0.8 }, length: (200 * MM_PER_POINT * 50) / 1000, unit: "m" as const };

  it("is unknown on a page the reader has not registered yet", () => {
    expect(handScaleOffer({ registered: false, scale: null, hand: null, size })).toEqual({ kind: "unknown" });
  });

  it("is the page's own when usable, with no hand scale to pose", () => {
    expect(handScaleOffer({ registered: true, scale: verified, hand, size })).toEqual({ kind: "own", label: "page vérifiée · 1/50" });
  });

  it("says why a scale is to be posed, then names the one posed by hand", () => {
    expect(handScaleOffer({ registered: true, scale: null, hand: null, size }))
      .toEqual({ kind: "none", reason: PLAN_TRACE_SCALE_REFUSALS.no_reading, canPose: true });
    expect(handScaleOffer({ registered: true, scale: null, hand, size }))
      .toEqual({ kind: "hand", label: "échelle posée à la main · 1/50", reason: PLAN_TRACE_SCALE_REFUSALS.no_reading });
  });
});

describe("retaining the tracés of a poste on a plan", () => {
  const lineWith = (reading: ReturnType<typeof fixtureReading>) => fixtureItemTable({
    items: [fixturePoste(1, "Réseau eau froide", { expectedUnit: "m" })], readings: [reading],
  }).page.lines[0]!;

  it("is offered on a plan where the poste has no quantity", () => {
    const line = lineWith(fixtureReading(1, "plan-rdc", fixtureAnswer("uncertain", null)));
    expect(handMeasureRetain({ line, planKey: "plan-rdc", canReview: true, offered: true }))
      .toEqual({ refusal: null, entry: null, affaireEntry: false });
  });

  it("says in one sentence why not otherwise", () => {
    const uncertain = lineWith(fixtureReading(1, "plan-rdc", fixtureAnswer("not_found", null)));
    expect(handMeasureRetain({ line: uncertain, planKey: "plan-rdc", canReview: false, offered: false }).refusal)
      .toBe(HAND_MEASURE_SENTENCES.reader);
    expect(handMeasureRetain({ line: uncertain, planKey: "plan-r1", canReview: true, offered: true }).refusal)
      .toBe(HAND_MEASURE_SENTENCES.noReading);
    const measured = lineWith(fixtureReading(1, "plan-rdc", fixtureAnswer("measured", 12)));
    expect(handMeasureRetain({ line: measured, planKey: "plan-rdc", canReview: true, offered: true }).refusal)
      .toBe("Ce poste a déjà une mesure sur ce plan : les tracés la localisent, ils ne s’y ajoutent pas.");
    const sent = lineWith({ ...fixtureReading(1, "plan-rdc", fixtureAnswer("uncertain", null)), sent: true });
    expect(handMeasureRetain({ line: sent, planKey: "plan-rdc", canReview: true, offered: true }).refusal)
      .toBe("Plan envoyé au devis : ces tracés ne changent plus.");
    const running = lineWith(fixtureReading(1, "plan-rdc", "running"));
    expect(handMeasureRetain({ line: running, planKey: "plan-rdc", canReview: true, offered: true }).refusal)
      .toBe(HAND_MEASURE_SENTENCES.readingRunning);
  });
});

describe("the same printed run taken twice", () => {
  const size = { width: 1000, height: 500 };
  const at = (x: number, y: number) => ({ x: x / size.width, y: y / size.height });
  const run = [at(100, 100), at(400, 100), at(400, 300)];

  it("is one path whichever end it was walked from, up to the rounding of its points", () => {
    expect(samePlanPath(run, [...run].reverse(), size)).toBe(true);
    expect(samePlanPath(run, [at(100.2, 100.1), at(399.9, 100), at(400, 300.3)], size)).toBe(true);
    // The run index may keep a vertex where the other dropped it as collinear.
    expect(samePlanPath(run, [at(100, 100), at(250, 100), at(400, 100), at(400, 300)], size)).toBe(true);
  });

  it("is not a part of it, a longer run through it, nor a parallel line drawn beside it", () => {
    expect(samePlanPath(run, [at(100, 100), at(400, 100)], size)).toBe(false);
    expect(samePlanPath(run, [...run, at(400, 450)], size)).toBe(false);
    expect(samePlanPath(run, [at(100, 101.7), at(401.7, 101.7), at(401.7, 300)], size)).toBe(false);
  });
});
