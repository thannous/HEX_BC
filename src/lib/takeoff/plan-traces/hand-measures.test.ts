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
  handMeasuresOffered,
  isHandMeasureUnit,
  pageScaleFrozen,
  quantityInUnit,
  retainBlocked,
  roundPlanTraceCommand,
  coveredByPlanPaths,
  samePlanPath,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { PLAN_TRACE_EDIT_REFUSALS, planTraceCommandSchema, type PlanTraceCommand } from "@/lib/takeoff/plan-traces/api-contracts";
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
    expect(quantityInUnit(20.5, "mm")).toBe(20500);
    expect(quantityInUnit(20.5, "km")).toBe(0.02);
    expect(quantityInUnit(1234.5, "km")).toBe(1.23);
    expect(quantityInUnit(20.5, "u")).toBeNull();
    expect(entryAgrees({ quantity: 20.5, unit: "ml" }, 20.502, "m")).toBe(true);
    expect(entryAgrees({ quantity: 2050, unit: "cm" }, 20.5, "m")).toBe(true);
    expect(entryAgrees({ quantity: 18, unit: "m" }, 20.5, "m")).toBe(false);
    expect(entryAgrees({ quantity: 20.5, unit: "u" }, 20.5, "m")).toBe(false);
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

describe("coveredByPlanPaths", () => {
  const size = { width: 1000, height: 500 };
  const at = (x: number, y: number) => ({ x: x / size.width, y: y / size.height });
  const stretch = [at(150, 100), at(300, 100)];

  it("finds a run lying on a longer tracé, drawn either way, or on several tracés end to end", () => {
    const path = [at(100, 100), at(400, 100), at(400, 300)];
    expect(coveredByPlanPaths(stretch, [path], size)).toBe(true);
    expect(coveredByPlanPaths([...stretch].reverse(), [[...path].reverse()], size)).toBe(true);
    expect(coveredByPlanPaths(stretch, [[at(100, 100), at(200, 100)], [at(300.2, 100.1), at(200, 100)]], size)).toBe(true);
  });

  it("does not take a run partly covered, beside a tracé, or across a gap between two tracés as measured", () => {
    expect(coveredByPlanPaths(stretch, [[at(100, 100), at(250, 100)]], size)).toBe(false);
    expect(coveredByPlanPaths(stretch, [[at(100, 101.7), at(400, 101.7)]], size)).toBe(false);
    expect(coveredByPlanPaths(stretch, [[at(100, 100), at(220, 100)], [at(222, 100), at(400, 100)]], size)).toBe(false);
    expect(coveredByPlanPaths(stretch, [], size)).toBe(false);
  });
});

describe("the units a hand measure serves", () => {
  it("are metric lengths only: a forfait written « Ft » is none, nor are feet and inches", () => {
    for (const unit of ["m", "ML", "ml", "cm", "mm", "km", " M "]) expect(isHandMeasureUnit(unit)).toBe(true);
    for (const unit of ["Ft", "FT", "ft", "in", "u", "m2", "ens", null, undefined]) expect(isHandMeasureUnit(unit)).toBe(false);
    expect(quantityInUnit(67.26, "Ft")).toBeNull();
    expect(quantityInUnit(67.26, "ML")).toBe(67.26);
  });
});

describe("the coordinates a command carries", () => {
  const page = { plan_logical_id: plan.logicalId, plan_file_id: plan.planFileId, plan_generation: null, plan_content_sha256: plan.contentSha256,
    page: 1, geometry: { version: 1 as const, view_box: [0, 0, 1000, 500] as [number, number, number, number], rotation: 0 as const,
      user_unit: 1, width: 1000, height: 500 } };
  const command = (gestures: PlanTraceCommand["gestures"]): PlanTraceCommand => ({ command_version: 1,
    intent_key: "90000000-0000-4000-8000-000000000001", page, seen_revision: 0, gestures });

  it("are rounded to 9 decimals, a value clipped at a page edge included, and the command stays well formed", () => {
    const sent = roundPlanTraceCommand(command([
      { type: "add", id: "e0000000-0000-4000-8000-000000000001", item_id: "d0000000-0000-4000-8000-000000000001", kind: "length",
        origin: "drawing", points: [{ x: 7.45e-19, y: 0.123456789123 }, { x: 0.4, y: -3e-17 + 0.2 }] },
      { type: "set_scale", from: { x: 0.1000000000004, y: 0.5 }, to: { x: 0.3, y: 0.5000000000007 }, length: 3.53, unit: "m" },
    ]));
    expect(sent.gestures[0]).toMatchObject({ points: [{ x: 0, y: 0.123456789 }, { x: 0.4, y: 0.2 }] });
    expect(sent.gestures[1]).toMatchObject({ from: { x: 0.1, y: 0.5 }, to: { x: 0.3, y: 0.5 }, length: 3.53 });
    expect(planTraceCommandSchema.safeParse(sent).success).toBe(true);
    // No number of the body has more than 9 decimals, nor an exponent.
    const body = JSON.stringify(sent.gestures);
    expect(body).not.toMatch(/\d\.\d{10,}|e-/);
  });
});

describe("the hand scale of a page", () => {
  it("is frozen once a poste with a live tracé on it was sent, whichever poste is shown", () => {
    const traces = [{ itemId: "a" }, { itemId: "b" }];
    expect(pageScaleFrozen({ traces }, ["b"])).toBe(true);
    expect(pageScaleFrozen({ traces }, ["c"])).toBe(false);
    expect(pageScaleFrozen(null, ["a"])).toBe(false);
  });

  it("is refused by the database in a sentence true of a tracé and of a page's scale alike", () => {
    expect(PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_PLAN_SENT).not.toMatch(/pour ce poste/);
    expect(PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_PLAN_SENT).toMatch(/l’échelle à la main de leur page/);
  });
});

describe("a total retained", () => {
  it("is not a partial one, nor one that rounds to nothing", () => {
    expect(retainBlocked({ leftOut: 0 }, 12.4)).toBeNull();
    expect(retainBlocked({ leftOut: 1 }, 12.4)).toBe("1 tracé sans échelle : posez l’échelle de sa page avant de retenir.");
    expect(retainBlocked({ leftOut: 3 }, 12.4)).toBe("3 tracés sans échelle : posez l’échelle de leur page avant de retenir.");
    expect(retainBlocked({ leftOut: 0 }, 0)).toBe(HAND_MEASURE_SENTENCES.totalNil);
  });
});

describe("where the detail of a poste offers the hand measures", () => {
  const offered = { analysis: false, earlierReading: false, sentRevision: false, blocked: false, hidden: false, unit: "m",
    documentUnavailable: false, contentSha256: "c".repeat(64), planFileId: plan.planFileId };

  it("on a metric length poste, on the exact copy a reading sealed", () => {
    expect(handMeasuresOffered(offered)).toBe(true);
  });

  it("nowhere else", () => {
    for (const change of [{ analysis: true }, { earlierReading: true }, { sentRevision: true }, { blocked: true }, { hidden: true },
      { unit: "u" }, { unit: "Ft" }, { unit: null }, { documentUnavailable: true }, { contentSha256: null }, { planFileId: null }]) {
      expect(handMeasuresOffered({ ...offered, ...change })).toBe(false);
    }
  });
});
