import { describe, expect, it } from "vitest";

import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import { planTraceCommandPageSchema } from "@/lib/takeoff/plan-traces/api-contracts";
import {
  entryAgrees,
  handFillRefusal,
  handFillTaken,
  HAND_FILL_OVERLAP_MIN_SHARE,
  HAND_FILL_OVERLAP_MIN_THICKNESS_PT,
  HAND_FILL_TAKEN_SENTENCES,
  handMeasureCommandPage,
  handMeasureNote,
  handMeasureOf,
  handMeasureRetain,
  handMeasureSummary,
  handScaleOffer,
  handTraceProblem,
  handTraceTap,
  HAND_MEASURE_GESTURES,
  HAND_MEASURE_SENTENCES,
  HAND_MEASURE_WORDS,
  handMeasuresOffered,
  handMeasuresUnavailableReason,
  isHandMeasureUnit,
  offMeasureSentence,
  pageScaleFrozen,
  quantityInUnit,
  retainBlocked,
  roundPlanTraceCommand,
  coveredByPlanPaths,
  samePlanPath,
  sameSurfaceOutline,
  surfaceHolding,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { PLAN_TRACE_EDIT_REFUSALS, planTraceCommandSchema, type PlanTraceCommand, type PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import { PLAN_TRACE_SHAPE_REFUSALS } from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_TRACE_SCALE_REFUSALS } from "@/lib/takeoff/plan-traces/scale";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { roomOutlineIntersectionPieces } from "@/lib/takeoff/vectors/room-outlines";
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

  it("gives a surface's total in m² to two decimals, and never lets metres agree with square metres", () => {
    expect(quantityInUnit(36.204, "m²")).toBe(36.2);
    expect(quantityInUnit(36.2, "M2")).toBe(36.2);
    expect(entryAgrees({ quantity: 36.2, unit: "m2" }, 36.203, "m²")).toBe(true);
    expect(entryAgrees({ quantity: 30, unit: "m²" }, 36.2, "m²")).toBe(false);
    // The same figure in the other measure is another quantity.
    expect(entryAgrees({ quantity: 36.2, unit: "m" }, 36.2, "m²")).toBe(false);
    expect(entryAgrees({ quantity: 36.2, unit: "m²" }, 36.2, "m")).toBe(false);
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
    expect(handScaleOffer({ registered: false, scale: null, hand: null, size, measure: "length" })).toEqual({ kind: "unknown" });
  });

  it("is the page's own when usable, with no hand scale to pose", () => {
    expect(handScaleOffer({ registered: true, scale: verified, hand, size, measure: "length" })).toEqual({ kind: "own", label: "page vérifiée · 1/50" });
    expect(handScaleOffer({ registered: true, scale: verified, hand, size, measure: "surface" })).toEqual({ kind: "own", label: "page vérifiée · 1/50" });
  });

  it("stays the page's own when the middle of the page lies in a view at another scale", () => {
    const scale = { ...verified, view: { denominator: 50, aside: [{ x0: 500, y0: 300, x1: 700, y1: 500 }] } };
    for (const measure of ["length", "surface"] as const) {
      expect(handScaleOffer({ registered: true, scale, hand: null, size, measure })).toEqual({ kind: "own", label: "page vérifiée · 1/50" });
    }
  });

  it("says why a scale is to be posed, then names the one posed by hand", () => {
    for (const measure of ["length", "surface"] as const) {
      expect(handScaleOffer({ registered: true, scale: null, hand: null, size, measure }))
        .toEqual({ kind: "none", reason: PLAN_TRACE_SCALE_REFUSALS.no_reading, canPose: true });
      expect(handScaleOffer({ registered: true, scale: null, hand, size, measure }))
        .toEqual({ kind: "hand", label: "échelle posée à la main · 1/50", reason: PLAN_TRACE_SCALE_REFUSALS.no_reading });
    }
  });

  it("is asked for the poste's measure: a title block's unchecked scale serves a surface, never a length", () => {
    const format: VectorPageRecord["scale"] = { ...verified, status: "format" };
    expect(handScaleOffer({ registered: true, scale: format, hand: null, size, measure: "surface" }))
      .toEqual({ kind: "own", label: "échelle du cartouche · 1/50" });
    expect(handScaleOffer({ registered: true, scale: format, hand: null, size, measure: "length" }))
      .toEqual({ kind: "none", reason: PLAN_TRACE_SCALE_REFUSALS.format_only, canPose: true });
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
  it("are the metric lengths, measured as lengths: a forfait written « Ft » is none, nor are feet and inches", () => {
    for (const unit of ["m", "ML", "ml", "cm", "mm", "km", " M "]) {
      expect(isHandMeasureUnit(unit)).toBe(true);
      expect(handMeasureOf(unit)).toBe("length");
    }
    for (const unit of ["Ft", "FT", "ft", "in", "u", "ens", null, undefined]) expect(isHandMeasureUnit(unit)).toBe(false);
    expect(quantityInUnit(67.26, "Ft")).toBeNull();
    expect(quantityInUnit(67.26, "ML")).toBe(67.26);
  });

  it("and the square metre, measured as a surface, however it is written; no other surface unit", () => {
    for (const unit of ["m2", "m²", "M2", " M² ", "m 2"]) {
      expect(isHandMeasureUnit(unit)).toBe(true);
      expect(handMeasureOf(unit)).toBe("surface");
    }
    for (const unit of ["cm2", "mm²", "ha", "km2", "ft2", "m3"]) {
      expect(handMeasureOf(unit)).toBeNull();
      expect(quantityInUnit(12, unit)).toBeNull();
    }
  });

  it("give a length its trace and its printed run, a surface its trace and its zone: a run is no surface, a zone no length", () => {
    expect(HAND_MEASURE_GESTURES.length).toEqual(["trace", "follow"]);
    expect(HAND_MEASURE_GESTURES.surface).toEqual(["trace", "fill"]);
  });
});

describe("« Remplir une zone » on a page", () => {
  it("is offered while the page's strokes are not read, or may be read again; refused, in the surface's words, once they cannot be", () => {
    for (const status of ["idle", "reading", "read"] as const) expect(handFillRefusal({ status })).toBeNull();
    expect(handFillRefusal({ status: "refused", reason: "failed", retry: true })).toBeNull();
    expect(handFillRefusal({ status: "refused", reason: "too_dense" }))
      .toBe("Ce plan est trop chargé pour lire ses traits : tracez la surface à la main.");
    expect(handFillRefusal({ status: "refused", reason: "no_strokes" })).toBe("Cette page n’a aucun trait dessiné : tracez la surface à la main.");
    expect(handFillRefusal({ status: "refused", reason: "failed" })).toBe(HAND_MEASURE_SENTENCES.fillStrokesFailed);
    // Never a length's sentence (« suivre », « tracez par-dessus »): the poste is measured in m².
    for (const reason of ["too_dense", "no_strokes", "failed"] as const) {
      expect(handFillRefusal({ status: "refused", reason })).not.toMatch(/suivre|par-dessus/);
    }
  });

  it("knows a zone the poste already has: the same outline from any vertex, either way round, within half a point", () => {
    const size = { width: 1000, height: 500 };
    const at = (x: number, y: number) => ({ x: x / size.width, y: y / size.height });
    const room = [at(500, 100), at(700, 100), at(700, 200), at(500, 200)];
    expect(sameSurfaceOutline(room, room, size)).toBe(true);
    expect(sameSurfaceOutline(room, [...room.slice(2), ...room.slice(0, 2)], size)).toBe(true);
    expect(sameSurfaceOutline(room, [...room].reverse(), size)).toBe(true);
    expect(sameSurfaceOutline(room, [at(500.4, 100), at(700, 100.3), at(700, 200), at(500, 200)], size)).toBe(true);
    // A corner a point away, a corner more or fewer, another room: another zone.
    expect(sameSurfaceOutline(room, [at(501, 100), at(700, 100), at(700, 200), at(500, 200)], size)).toBe(false);
    expect(sameSurfaceOutline(room, [...room, at(500, 150)], size)).toBe(false);
    expect(sameSurfaceOutline(room, room.slice(0, 3), size)).toBe(false);
    expect(sameSurfaceOutline(room, room.map((point) => ({ x: point.x + 0.2, y: point.y })), size)).toBe(false);
  });

  describe("a tap inside a surface the poste already has", () => {
    // A fictional page of 1000 × 500 points: a room traced by hand a few points inside its walls (500, 100)–(700, 200).
    const size = { width: 1000, height: 500 };
    const at = (x: number, y: number) => ({ x: x / size.width, y: y / size.height });
    const walls = [at(500, 100), at(700, 100), at(700, 200), at(500, 200)];
    const hand = { id: "hand", page: 1, shape: { kind: "surface" as const, points: [at(505, 105), at(695, 105), at(695, 195), at(505, 195)] } };
    const fill = (x: number, y: number, page = 1) => ({ page, points: walls, at: at(x, y) });

    it("is held by that surface, on the page; a tap outside it, or on another page, is not", () => {
      expect(surfaceHolding([hand], 1, at(600, 150), size)).toBe(hand);
      expect(surfaceHolding([hand], 1, at(502, 150), size)).toBeNull();
      expect(surfaceHolding([hand], 1, at(300, 150), size)).toBeNull();
      expect(surfaceHolding([hand], 2, at(600, 150), size)).toBeNull();
      expect(handFillTaken(fill(600, 150), [hand], size)).toBe("inside");
      // Outside it, the zone still covers it: an overlap, not a free zone.
      expect(handFillTaken(fill(502, 150), [hand], size)).toBe("overlap");
      expect(handFillTaken(fill(600, 150, 2), [hand], size)).toBeNull();
      expect(HAND_MEASURE_SENTENCES.fillInside).toBe("Ce point est dans une surface déjà mesurée pour ce poste.");
    });

    it("is never held by a length, even one along the room's walls", () => {
      const run = { id: "run", page: 1, shape: { kind: "length" as const, points: [...walls, walls[0]!] } };
      expect(surfaceHolding([run], 1, at(600, 150), size)).toBeNull();
      expect(handFillTaken(fill(600, 150), [run], size)).toBeNull();
    });

    it("follows a concave outline: a tap in the notch of an L is outside it", () => {
      const ell = { id: "ell", page: 1, shape: { kind: "surface" as const,
        points: [at(500, 100), at(700, 100), at(700, 150), at(600, 150), at(600, 200), at(500, 200)] } };
      expect(surfaceHolding([ell], 1, at(550, 175), size)).toBe(ell);
      expect(surfaceHolding([ell], 1, at(650, 125), size)).toBe(ell);
      expect(surfaceHolding([ell], 1, at(650, 175), size)).toBeNull();
    });

    it("is the smallest surface when several hold the tap", () => {
      const flat = { id: "flat", page: 1, shape: { kind: "surface" as const, points: [at(100, 50), at(900, 50), at(900, 450), at(100, 450)] } };
      expect(surfaceHolding([flat, hand], 1, at(600, 150), size)).toBe(hand);
      expect(surfaceHolding([flat, hand], 1, at(300, 300), size)).toBe(flat);
    });

    it("says first that the zone is the same outline when it is: the zone, not the point, is already measured", () => {
      const drawn = { id: "drawn", page: 1, shape: { kind: "surface" as const, points: [...walls].reverse() } };
      expect(handFillTaken(fill(600, 150), [hand, drawn], size)).toBe("zone");
      expect(handFillTaken(fill(502, 150), [drawn], size)).toBe("zone");
    });
  });

  describe("a zone that overlaps a surface the poste already has, the tap outside it", () => {
    // The zone found: a room of 400 × 200 points, (100, 100)–(500, 300), 80 000 pt².
    const size = { width: 1000, height: 500 };
    const at = (x: number, y: number) => ({ x: x / size.width, y: y / size.height });
    const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
    const surface = (points: ReturnType<typeof at>[], page = 1) => ({ page, shape: { kind: "surface" as const, points } });
    const zone = { page: 1, points: box(100, 100, 500, 300), at: at(450, 250) };

    it("is the third reason, said in its own sentence, and its share a named value", () => {
      expect(HAND_FILL_OVERLAP_MIN_SHARE).toBe(0.1);
      expect(HAND_MEASURE_SENTENCES.fillOverlap).toBe("Cette zone recouvre une surface déjà mesurée pour ce poste.");
      expect(HAND_FILL_TAKEN_SENTENCES.overlap).toBe(HAND_MEASURE_SENTENCES.fillOverlap);
    });

    it("blocks a small surface inside the room tapped beside it, and a room half traced by hand", () => {
      // A cupboard of 40 × 40 in a corner: all of it is shared, 100 % of the smaller.
      expect(handFillTaken(zone, [surface(box(120, 120, 160, 160))], size)).toBe("overlap");
      // The left half of the room traced by hand, the tap in the right half.
      expect(handFillTaken(zone, [surface(box(100, 100, 300, 300))], size)).toBe("overlap");
    });

    it("blocks a zone leaked through an open door over a room the poste has measured", () => {
      const leaked = { page: 1, points: box(100, 100, 900, 300), at: at(200, 200) };
      expect(handFillTaken(leaked, [surface(box(500, 100, 900, 300))], size)).toBe("overlap");
    });

    it("does not block two rooms side by side: a neighbour traced a few points over the wall shares under the share", () => {
      // The neighbour (500, 100)–(900, 300) traced from 495: 5 × 200 = 1 000 pt², 1,25 % of either room.
      expect(handFillTaken(zone, [surface(box(495, 100, 900, 300))], size)).toBeNull();
      // Either side of the share of the smaller area (the zone's 80 000 pt², under the neighbour's 88 000): 7 800 then 8 200.
      expect(handFillTaken(zone, [surface(box(461, 100, 900, 300))], size)).toBeNull();
      expect(handFillTaken(zone, [surface(box(459, 100, 900, 300))], size)).toBe("overlap");
      // Sharing only a wall, or not touching: nothing shared.
      expect(handFillTaken(zone, [surface(box(500, 100, 700, 300))], size)).toBeNull();
      expect(handFillTaken(zone, [surface(box(600, 100, 700, 300))], size)).toBeNull();
    });

    it("measures concave outlines by their area, not their box: an L whose notch holds the zone shares nothing", () => {
      // An L round the zone's top-right: its box covers the zone, its area does not.
      const ell = surface([at(100, 50), at(950, 50), at(950, 450), at(550, 450), at(550, 90), at(100, 90)]);
      expect(handFillTaken(zone, [ell], size)).toBeNull();
      // A concave zone (an L) over a surface lying in its notch: nothing shared; one lying in its arm: shared.
      const ellZone = { page: 1, points: [at(100, 100), at(500, 100), at(500, 150), at(200, 150), at(200, 300), at(100, 300)], at: at(150, 250) };
      expect(handFillTaken(ellZone, [surface(box(250, 200, 450, 290))], size)).toBeNull();
      expect(handFillTaken(ellZone, [surface(box(300, 105, 450, 145))], size)).toBe("overlap");
    });

    it("looks only at surfaces of the zone's page, never at a length", () => {
      expect(handFillTaken(zone, [surface(box(120, 120, 160, 160), 2)], size)).toBeNull();
      const run = { page: 1, shape: { kind: "length" as const, points: box(120, 120, 160, 160) } };
      expect(handFillTaken(zone, [run], size)).toBeNull();
    });

    it("comes after the same outline and the tap inside a surface", () => {
      const same = surface([...zone.points].reverse());
      const holding = surface(box(400, 200, 480, 280));
      const small = surface(box(120, 120, 160, 160));
      expect(handFillTaken(zone, [small, holding, same], size)).toBe("zone");
      expect(handFillTaken(zone, [small, holding], size)).toBe("inside");
      expect(handFillTaken(zone, [small], size)).toBe("overlap");
    });
  });

  // What is shared is told apart by its mean thickness (twice its area over its perimeter: a band's depth, half a square's
  // side): a neighbour traced a few points over the wall lays a thin band along the zone's edge, which a narrow zone
  // (a corridor, a closet) holds as a large share. Fictional rooms in page points; at 1/100 a metre is 28,35 points.
  describe("a band along the zone's edge, told from a part of it by its thickness", () => {
    const size = { width: 2000, height: 1000 };
    type Ring = ReadonlyArray<readonly [number, number]>;
    const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const on = (ring: Ring) => ring.map(([x, y]) => ({ x: x / size.width, y: y / size.height }));
    const area = (ring: Ring) => Math.abs(ring.reduce((sum, [x, y], index) => {
      const [nx, ny] = ring[(index + 1) % ring.length]!;
      return sum + x * ny - nx * y;
    }, 0)) / 2;
    // A neighbour (a room larger than the zone) traced `over` points past the zone's right wall, on its whole height.
    const right = (zone: Ring, over: number) => rect(zone[1]![0] - over, zone[0]![1] - 60, zone[1]![0] + 400, zone[2]![1] + 60);
    const corridor100 = rect(100, 100, 128.35, 400);
    const corridor200 = rect(100, 100, 114.17, 400);
    const closet = rect(100, 100, 160, 160);
    const room = rect(100, 100, 500, 300);
    const wide = rect(600, 400, 1000, 600);
    // [case, zone, tap, surfaces, share of the smaller area by the first surface, its thickness, reason]
    const cases: Array<[string, Ring, readonly [number, number], Ring[], number, number, "overlap" | "inside" | null]> = [
      ["1 m corridor at 1/100, neighbour 3 pt over", corridor100, [110, 250], [right(corridor100, 3)], 0.106, 2.97, null],
      ["1 m corridor at 1/100, neighbour 12 pt over", corridor100, [110, 250], [right(corridor100, 12)], 0.423, 11.54, "overlap"],
      ["1 m corridor at 1/200, neighbour 1,5 pt over", corridor200, [103, 250], [right(corridor200, 1.5)], 0.106, 1.49, null],
      ["1 m corridor at 1/200, neighbour 8 pt over", corridor200, [103, 250], [right(corridor200, 8)], 0.565, 7.79, "overlap"],
      ["60 × 60 closet, neighbour 6,5 pt over", closet, [120, 130], [right(closet, 6.5)], 0.108, 5.86, null],
      ["60 × 60 closet, neighbour 15 pt over", closet, [120, 130], [right(closet, 15)], 0.25, 12, "overlap"],
      ["a 10 pt slot, neighbour 4 pt over: under half of it, still a band", rect(100, 100, 110, 400), [102, 250],
        [right(rect(100, 100, 110, 400), 4)], 0.4, 3.95, null],
      ["a 10 pt slot, neighbour 6 pt over: thin, but most of the zone", rect(100, 100, 110, 400), [102, 250],
        [right(rect(100, 100, 110, 400), 6)], 0.6, 5.88, "overlap"],
      ["a 10 × 10 zone, 8 × 8 of it in a large surface, tapped outside it", rect(100, 100, 110, 110), [109, 109],
        [rect(0, 0, 108, 108)], 0.64, 4, "overlap"],
      ["an L neighbour wrapping the corridor's corner 3 pt over", corridor100, [110, 250],
        [[[50, 40], [600, 40], [600, 450], [125.35, 450], [125.35, 103], [50, 103]]], 0.115, 2.97, null],
      ["four neighbours 4 pt over round the closet (26,7 % together)", closet, [130, 130],
        [rect(100, 0, 160, 104), rect(156, 100, 300, 160), rect(100, 156, 160, 300), rect(0, 100, 104, 160)], 0.067, 3.75, null],
      ["a 40 × 40 cupboard in the room", room, [450, 250], [rect(120, 120, 160, 160)], 1, 20, "overlap"],
      ["a 10 × 10 duct in the room: thin, but all of its surface", room, [450, 250], [rect(300, 150, 310, 160)], 1, 5, "overlap"],
      ["the room half traced by hand", room, [450, 250], [rect(100, 100, 300, 300)], 1, 100, "overlap"],
      ["a leak through a door over a measured room", rect(100, 100, 900, 300), [200, 200], [rect(500, 100, 900, 300)], 1, 133.33, "overlap"],
      ["the corridor in a measured surface but its tapped end", corridor100, [110, 390], [rect(80, 80, 600, 380)], 0.933, 25.74, "overlap"],
      ["the corridor wholly in a measured surface", corridor100, [110, 250], [rect(80, 80, 600, 420)], 1, 25.9, "inside"],
      ["one surface sharing 9,5 % of the zone", wide, [800, 500], [rect(500, 200, 1100, 419)], 0.095, 18.14, null],
      ["four surfaces sharing 9,5 % each (38 % together)", wide, [800, 500],
        [rect(500, 200, 1100, 419), rect(500, 581, 1100, 800), rect(300, 300, 638, 700), rect(962, 300, 1300, 700)], 0.095, 18.14, "overlap"],
    ];

    it.each(cases)("%s", (_, zoneRing, [x, y], rings, share, thickness, reason) => {
      const zone = { page: 1, points: on(zoneRing), at: { x: x / size.width, y: y / size.height } };
      const surfaces = rings.map((ring) => ({ page: 1, shape: { kind: "surface" as const, points: on(ring) } }));
      // The numbers of the table, from the first surface: what it shares, over the smaller area; the thickest piece's thickness.
      const pieces = roomOutlineIntersectionPieces(zoneRing.map(([px, py]) => [px, py]), rings[0]!.map(([px, py]) => [px, py]));
      const shared = pieces.reduce((sum, piece) => sum + piece.area, 0);
      expect(shared / Math.min(area(zoneRing), area(rings[0]!))).toBeCloseTo(share, 3);
      expect(Math.max(...pieces.map((piece) => (2 * piece.area) / piece.perimeter))).toBeCloseTo(thickness, 2);
      expect(handFillTaken(zone, surfaces, size)).toBe(reason);
    });

    it("is a named tolerance of 6 page points, about 2 mm of paper", () => {
      expect(HAND_FILL_OVERLAP_MIN_THICKNESS_PT).toBe(6);
      expect(HAND_FILL_OVERLAP_MIN_THICKNESS_PT * MM_PER_POINT).toBeCloseTo(2.1, 1);
    });
  });
});

describe("a tap on a stroke in progress", () => {
  const tap = (measure: "length" | "surface", laid: number, toFirstPx: number, toLastPx: number, pointer: "mouse" | "pen" | "touch" = "mouse") =>
    handTraceTap({ measure, laid, toFirstPx, toLastPx, pointer });

  it("lays a point anywhere but on the stroke's ends", () => {
    expect(tap("length", 0, 0, 0)).toBe("lay");
    expect(tap("surface", 0, 0, 0)).toBe("lay");
    expect(tap("length", 2, 200, 9)).toBe("lay");
    expect(tap("surface", 3, 9, 200)).toBe("lay");
  });

  it("ends a length on its last point only: its first point is a place like any other", () => {
    expect(tap("length", 2, 200, 8)).toBe("end");
    expect(tap("length", 3, 0, 200)).toBe("lay");
    // A double tap on the only point lays nothing and ends nothing.
    expect(tap("length", 1, 3, 3)).toBe("nothing");
  });

  it("closes a surface on its first point or on its last, from three points; under three it says so", () => {
    expect(tap("surface", 3, 8, 200)).toBe("end");
    expect(tap("surface", 4, 200, 8)).toBe("end");
    expect(tap("surface", 2, 5, 200)).toBe("short");
    expect(tap("surface", 2, 200, 5)).toBe("short");
    expect(tap("surface", 1, 2, 2)).toBe("short");
  });

  it("is wider under a finger than under a mouse or a pen", () => {
    expect(tap("surface", 3, 20, 200, "touch")).toBe("end");
    expect(tap("surface", 3, 20, 200, "pen")).toBe("lay");
    expect(tap("surface", 3, 20, 200, "mouse")).toBe("lay");
  });
});

describe("a stroke that is not saved as it stands", () => {
  const at = (x: number, y: number) => ({ x: x / 1000, y: y / 500 });

  it("is too short for its measure, in that measure's words", () => {
    expect(handTraceProblem("length", [at(100, 100)])).toBe("Posez au moins deux points pour terminer le tracé.");
    expect(handTraceProblem("surface", [at(100, 100), at(300, 100)])).toBe("Posez au moins trois points pour fermer la surface.");
    expect(handTraceProblem("length", [at(100, 100), at(300, 100)])).toBeNull();
    expect(handTraceProblem("surface", [at(100, 100), at(300, 100), at(300, 300)])).toBeNull();
  });

  it("is a shape the contract refuses, in the contract's own sentence", () => {
    // A bow tie: the second edge crosses the closing one.
    expect(handTraceProblem("surface", [at(100, 100), at(300, 300), at(300, 100), at(100, 300)]))
      .toBe(PLAN_TRACE_SHAPE_REFUSALS.crossingSurface);
    expect(handTraceProblem("surface", [at(100, 100), at(200, 100), at(300, 100)])).toBe(PLAN_TRACE_SHAPE_REFUSALS.flatSurface);
    expect(handTraceProblem("length", [at(100, 100), at(100, 100)])).toBe(PLAN_TRACE_SHAPE_REFUSALS.emptyLength);
  });
});

describe("what the tools say of a poste in m²", () => {
  it("names its gesture and how it ends, and never speaks of a printed line, a run or a selection", () => {
    const words = HAND_MEASURE_WORDS.surface;
    expect(words.trace).toBe("Tracer une surface");
    expect(words.tooFewPoints).toBe("Posez au moins trois points pour fermer la surface.");
    for (const said of [words.trace, words.traceHelp, words.start, words.tooFewPoints, words.tracing.one, words.tracing.many, words.keys]) {
      expect(said).not.toMatch(/longueur|trait|parcours|sélection|deux points/i);
    }
  });

  it("leaves a length's words as they were", () => {
    const words = HAND_MEASURE_WORDS.length;
    expect(words.trace).toBe("Tracer une longueur");
    expect(words.traceHelp).toBe("Touchez le plan pour poser chaque point ; touchez le dernier point, ou « Terminer », pour finir.");
    expect(words.start).toBe("Touchez le plan point par point ; touchez le dernier point, ou « Terminer », pour finir.");
    expect(words.keys).toBe("Flèches : déplacer le pointeur (Maj : 10 points) · Espace : poser un point ou sélectionner le trait · "
      + "Entrée : terminer ou prendre la sélection · Tab : trait suivant · Ctrl ou ⌘ + Z : annuler le dernier point · "
      + "Échap : annuler le tracé, puis quitter l’outil");
  });
});

describe("what the panel reads of a poste on its plan", () => {
  const item = "d0000000-0000-4000-8000-000000000001";
  const other = "d0000000-0000-4000-8000-000000000002";
  const sum = (measure: "length" | "surface", total: number) => ({ measure, total, counted: 1, leftOut: 0, provenances: ["page vérifiée · 1/50"],
    mixed: false, note: null });
  const view = { pages: [
    { page: 1, traces: [{ itemId: item, kind: "surface" }, { itemId: item, kind: "length" }, { itemId: other, kind: "length" }] },
    { page: 2, traces: [{ itemId: item, kind: "length" }] },
    { page: 3, traces: [{ itemId: other, kind: "surface" }] },
    { page: 4, traces: [{ itemId: item, kind: "surface" }] },
  ], totals: [{ itemId: item, length: sum("length", 7), surface: sum("surface", 36.2) }] } as unknown as PlanTracesView;

  it("takes the total of its measure, the pages that carry it, and counts apart the tracés of the other measure", () => {
    expect(handMeasureSummary(view, item, "surface", 1)).toEqual({ total: sum("surface", 36.2), measuredPages: [1, 4],
      otherPages: [{ page: 2, count: 1 }, { page: 4, count: 1 }], offMeasure: 2 });
    expect(handMeasureSummary(view, item, "length", 2)).toEqual({ total: sum("length", 7), measuredPages: [1, 2],
      otherPages: [{ page: 1, count: 2 }, { page: 4, count: 1 }], offMeasure: 2 });
    expect(handMeasureSummary(null, item, "surface", 1)).toEqual({ total: null, measuredPages: [], otherPages: [], offMeasure: 0 });
  });

  it("says in one sentence what the total leaves out", () => {
    expect(offMeasureSentence(1, "surface")).toBe("1 longueur tracée pour ce poste n’est pas comptée : son unité attend une surface.");
    expect(offMeasureSentence(2, "surface")).toBe("2 longueurs tracées pour ce poste ne sont pas comptées : son unité attend une surface.");
    expect(offMeasureSentence(1, "length")).toBe("1 surface tracée pour ce poste n’est pas comptée : son unité attend une longueur.");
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
  const offered = { earlierReading: false, sentRevision: false, blocked: false, hidden: false, unit: "m",
    documentUnavailable: false, contentSha256: "c".repeat(64), planFileId: plan.planFileId };

  it("on a poste in a metric length or in m², on the exact copy a reading sealed, from the métré table as in a review", () => {
    expect(handMeasuresOffered(offered)).toBe(true);
    expect(handMeasuresOffered({ ...offered, unit: "m²" })).toBe(true);
  });

  it("nowhere else", () => {
    for (const change of [{ earlierReading: true }, { sentRevision: true }, { blocked: true }, { hidden: true },
      { unit: "u" }, { unit: "Ft" }, { unit: "cm2" }, { unit: "ha" }, { unit: null }, { documentUnavailable: true }, { contentSha256: null }, { planFileId: null }]) {
      expect(handMeasuresOffered({ ...offered, ...change })).toBe(false);
    }
  });

  it("explains why tracing is unavailable in priority order, or returns null when offered", () => {
    expect(handMeasuresUnavailableReason(offered)).toBeNull();
    expect(handMeasuresUnavailableReason({ ...offered, unit: "m²" })).toBeNull();
    expect(handMeasuresUnavailableReason({
      ...offered, sentRevision: true, earlierReading: true, hidden: true, blocked: true, unit: "u",
    })).toBe("Ce métré a été envoyé en devis : le tracé sur le plan est verrouillé.");
    expect(handMeasuresUnavailableReason({ ...offered, earlierReading: true, hidden: true })).toBe(
      "Une lecture plus récente remplace celle-ci : le tracé est désactivé sur une lecture antérieure.");
    expect(handMeasuresUnavailableReason({ ...offered, hidden: true, blocked: true })).toBe(
      "Ce poste est masqué : affichez-le pour tracer sur le plan.");
    expect(handMeasuresUnavailableReason({ ...offered, blocked: true })).toBe(
      "Ce poste ne peut pas être lu sur ce plan pour le moment : le tracé est désactivé.");
    expect(handMeasuresUnavailableReason({ ...offered, documentUnavailable: true, unit: "u" })).toBe(
      "Le plan source de ce poste n’est pas disponible pour le tracé.");
    expect(handMeasuresUnavailableReason({ ...offered, contentSha256: null })).toBe(
      "Le plan source de ce poste n’est pas disponible pour le tracé.");
    expect(handMeasuresUnavailableReason({ ...offered, planFileId: null })).toBe(
      "Le plan source de ce poste n’est pas disponible pour le tracé.");
    // The dossier's copy (no reading of the poste on it): its digest is the confirmed preparation's, or it is not confirmed.
    expect(handMeasuresUnavailableReason({ ...offered, dossier: true, pageCount: 2 })).toBeNull();
    expect(handMeasuresOffered({ ...offered, dossier: true, pageCount: 2 })).toBe(true);
    // Its last page unknown (no source counted it): the writer would refuse page 1, so no
    // tracé is offered, and the member is told to launch its analysis, which records its count.
    for (const pageCount of [null, undefined, 0]) {
      expect(handMeasuresOffered({ ...offered, dossier: true, pageCount }), String(pageCount)).toBe(false);
      expect(handMeasuresUnavailableReason({ ...offered, dossier: true, pageCount }), String(pageCount)).toBe(
        "Le nombre de pages de ce plan n’est pas connu : lancez son analyse depuis « Préparer le métré », puis tracez dessus.");
    }
    // A reading's sealed copy keeps its own bound, checked by the writer: no page count is asked of it here.
    expect(handMeasuresOffered({ ...offered, pageCount: null })).toBe(true);
    expect(handMeasuresUnavailableReason({ ...offered, dossier: true, contentSha256: null })).toBe(
      "Ce poste n’a pas encore été lu sur ce plan : confirmez le plan dans « Paramètres du métré » pour tracer dessus.");
    expect(handMeasuresUnavailableReason({ ...offered, dossier: true, contentSha256: null, documentUnavailable: true })).toBe(
      "Le plan source de ce poste n’est pas disponible pour le tracé.");
    expect(handMeasuresUnavailableReason({ ...offered, unit: "u" })).toBe(
      "Unité « u » : le tracé s’applique aux postes en longueur (m, cm, mm) ou en surface (m²).");
    expect(handMeasuresUnavailableReason({ ...offered, unit: null })).toBe(
      "Le tracé s’applique aux postes mesurés en longueur (m, cm, mm) ou en surface (m²).");
    // A poste no reading covered has no sealed copy: the reason names the reading it lacks, never the plan.
    const unsealed = { ...offered, contentSha256: null, planFileId: null };
    expect(handMeasuresUnavailableReason({ ...unsealed, unread: "any" })).toBe(
      "Ce poste n’a encore été lu sur aucun plan : le tracé à la main se fait sur le plan d’une lecture du métré.");
    expect(handMeasuresUnavailableReason({ ...unsealed, unread: "plan" })).toBe(
      "Ce poste n’a pas encore été lu sur ce plan : confirmez le plan dans « Paramètres du métré » pour tracer dessus.");
    // On a plan no reading answered, the dossier's copy the confirmed preparation names is traced on.
    expect(handMeasuresUnavailableReason({ ...offered, unread: "plan", dossier: true, pageCount: 2 })).toBeNull();
    // A reading would not bring the tracé to a counted poste: its unit stays the reason.
    expect(handMeasuresUnavailableReason({ ...unsealed, unread: "any", unit: "u" })).toBe(
      "Unité « u » : le tracé s’applique aux postes en longueur (m, cm, mm) ou en surface (m²).");
    // What stops the tracé on any poste still comes first.
    expect(handMeasuresUnavailableReason({ ...unsealed, unread: "plan", hidden: true })).toBe(
      "Ce poste est masqué : affichez-le pour tracer sur le plan.");
  });
});
