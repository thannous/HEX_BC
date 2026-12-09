import { describe, expect, it } from "vitest";

import {
  ENTRY_NOTE_LIMIT,
  exclusionSentence,
  exclusionZones,
  flaggedSentence,
  joinNames,
  marksInBands,
  noteWithBandSentence,
  zonesCrossedBySegments,
  segmentsShareInBands,
  sharedBandExclusion,
  sharedBandSheetKey,
  sharedBandLabel,
  sharedBandsHere,
  sharedBandsToPlace,
  sharedBandToPlaceLabel,
  type SharedBand,
} from "./bands";
import { rectangleOutline } from "./geometry";

// Fictional plan digests: two sheets of one level, and a third sheet elsewhere.
const Z1 = sharedBandSheetKey("a".repeat(64), 1);
const Z2 = sharedBandSheetKey("b".repeat(64), 1);
const OTHER = sharedBandSheetKey("c".repeat(64), 3);
const SIZE = { width: 2000, height: 1000 };
const STRIP = rectangleOutline({ x: 0.4, y: 0 }, { x: 0.6, y: 1 });

it("cuts a calibrated trace once where a confirmed exclusion overlaps a shared band", () => {
  const excluded = sharedBandExclusion({ measure: "length",
    traces: [{ id: "trace", page: 1, kind: "length", value: 20, points: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }] }],
    pages: new Map([[1, { size: SIZE, zones: [{ outline: STRIP, countedOn: "Z1" }], areas: [{
      id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: "plan-a", source_sha256: "a".repeat(64),
      mode: "exclude", page: 1, label: "Local AEP", outline: rectangleOutline({ x: 0.5, y: 0 }, { x: 0.7, y: 1 }),
    }] }]]),
  });
  expect(excluded?.excluded).toBeCloseTo(6);
  expect(excluded?.planAreaCut).toBe(true);
});

/** Declared on Z2, named « Z1 » on the other side, counted on Z1 unless said. */
const band = (counted: 0 | 1 = 1, placed = false): SharedBand => ({
  id: "6f1c1c55-4b7a-4a43-9a3c-2d3c3d4e5f60",
  sides: [
    { name: "Z2", key: Z2, outline: STRIP },
    { name: "Z1", key: placed ? Z1 : null, outline: placed ? rectangleOutline({ x: 0, y: 0 }, { x: 0.1, y: 1 }) : null },
  ],
  counted,
  createdAt: "2026-12-09T10:00:00.000Z",
});

describe("what a sheet shows of its bands", () => {
  it("labels the band from each sheet, with the sheet that counts it", () => {
    expect(sharedBandLabel("Z1", false)).toBe("Bande commune avec Z1 : comptée sur Z1");
    expect(sharedBandLabel("Z1", true)).toBe("Bande commune avec Z1 : comptée ici");
    const placed = band(1, true);
    expect(sharedBandsHere([placed], Z2).map((here) => here.label)).toEqual(["Bande commune avec Z1 : comptée sur Z1"]);
    expect(sharedBandsHere([placed], Z1).map((here) => here.label)).toEqual(["Bande commune avec Z2 : comptée ici"]);
    expect(sharedBandsHere([placed], OTHER)).toEqual([]);
  });

  it("offers a band not drawn on its other sheet yet to every other sheet", () => {
    expect(sharedBandsToPlace([band()], Z1)).toHaveLength(1);
    expect(sharedBandsToPlace([band()], Z2)).toHaveLength(0);
    expect(sharedBandsToPlace([band(1, true)], OTHER)).toHaveLength(0);
    expect(sharedBandToPlaceLabel(band())).toBe("Bande de Z2 avec Z1, comptée sur Z1");
  });

  it("leaves the band out only on the sheet that does not count it", () => {
    expect(exclusionZones([band(1, true)], Z2)).toEqual([{ outline: STRIP, countedOn: "Z1" }]);
    expect(exclusionZones([band(1, true)], Z1)).toEqual([]);
    expect(exclusionZones([band(0, true)], Z2)).toEqual([]);
    expect(exclusionZones([band(0, true)], Z1)).toHaveLength(1);
  });

  it("joins the names of the sheets that count", () => {
    expect(joinNames(["Z1"])).toBe("Z1");
    expect(joinNames(["Z1", "Z3", "Z1"])).toBe("Z1 et Z3");
    expect(joinNames(["Z1", "Z3", "Z4"])).toBe("Z1, Z3 et Z4");
    expect(joinNames(["Z1", "Z3", "Z4", "Z5"])).toBe("Z1, Z3 et 2 autres");
  });
});

describe("sharedBandExclusion", () => {
  const pages = new Map([[1, { zones: exclusionZones([band()], Z2), size: SIZE }]]);

  it("leaves out of a length the part inside the band, at the tracé's own value", () => {
    // 1,200 points across, 400 of them in the strip: a third of its 24 m.
    const exclusion = sharedBandExclusion({ measure: "length", pages, traces: [
      { id: "t1", page: 1, kind: "length", points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], value: 24 },
      { id: "t2", page: 1, kind: "length", points: [{ x: 0.05, y: 0.5 }, { x: 0.3, y: 0.5 }], value: 10 },
      { id: "t3", page: 2, kind: "length", points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], value: 24 },
    ] });
    expect(exclusion?.excluded).toBeCloseTo(8);
    expect(exclusion?.traces.map((trace) => trace.id)).toEqual(["t1"]);
    expect(exclusionSentence(exclusion!)).toBe("8,00 m exclus : bande commune comptée sur Z1");
  });

  it("leaves nothing out for a tracé without value or of the other measure", () => {
    expect(sharedBandExclusion({ measure: "length", pages, traces: [
      { id: "t1", page: 1, kind: "length", points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], value: null },
      { id: "s1", page: 1, kind: "surface", points: rectangleOutline({ x: 0.3, y: 0.2 }, { x: 0.5, y: 0.4 }), value: 12 },
    ] })).toBeNull();
  });

  it("cuts a surface by a rectangular band and flags one a re-entrant band meets", () => {
    const cut = sharedBandExclusion({ measure: "surface", pages, traces: [
      // Half of it in the strip.
      { id: "s1", page: 1, kind: "surface", points: rectangleOutline({ x: 0.3, y: 0.2 }, { x: 0.5, y: 0.4 }), value: 12 },
    ] });
    expect(cut?.excluded).toBeCloseTo(6);
    expect(exclusionSentence(cut!)).toBe("6,00 m² exclus : bande commune comptée sur Z1");
    const concave = new Map([[1, { size: SIZE, zones: [{ countedOn: "Z1",
      outline: [{ x: 0.4, y: 0 }, { x: 0.6, y: 0 }, { x: 0.6, y: 1 }, { x: 0.5, y: 0.5 }, { x: 0.4, y: 1 }] }] }]]);
    const flagged = sharedBandExclusion({ measure: "surface", pages: concave, traces: [
      { id: "s1", page: 1, kind: "surface", points: rectangleOutline({ x: 0.45, y: 0.1 }, { x: 0.55, y: 0.2 }), value: 2 },
    ] });
    expect(flagged).toMatchObject({ excluded: 0, flagged: 1 });
    expect(flaggedSentence(1)).toBe("1 surface touche une bande commune à angle rentrant ou trop de bandes à la fois : "
      + "sa part dans la bande ne se calcule pas exactement. Retracez la bande sans angle rentrant avant de retenir.");
  });

  // Two bands of 30 % of the page each, 10 % of it in common: the union is 50 %, never 60 %.
  const overlapping = new Map([[1, { size: { width: 10, height: 10 }, zones: [
    { countedOn: "Z1", outline: rectangleOutline({ x: 0, y: 0 }, { x: 0.3, y: 1 }) },
    { countedOn: "Z3", outline: rectangleOutline({ x: 0.2, y: 0 }, { x: 0.5, y: 1 }) },
  ] }]]);

  it("leaves out of a surface the union of two overlapping bands, their common part once", () => {
    // 100 m² over the whole page: 30 + 30 − 10 = 50 m² inside, 50 m² left.
    const exclusion = sharedBandExclusion({ measure: "surface", pages: overlapping, traces: [
      { id: "s1", page: 1, kind: "surface", points: rectangleOutline({ x: 0, y: 0 }, { x: 1, y: 1 }), value: 100 },
    ] });
    expect(exclusion?.excluded).toBeCloseTo(50);
    expect(exclusion?.flagged).toBe(0);
  });

  it("leaves out of a length the part inside two overlapping bands once", () => {
    // 10 m across the page at mid-height: 3 m in the first band, 3 m in the second, 1 m in both: 5 m out.
    const exclusion = sharedBandExclusion({ measure: "length", pages: overlapping, traces: [
      { id: "t1", page: 1, kind: "length", points: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }], value: 10 },
    ] });
    expect(exclusion?.excluded).toBeCloseTo(5);
  });

  it("names only the bands a tracé meets", () => {
    const length = sharedBandExclusion({ measure: "length", pages: overlapping, traces: [
      { id: "t1", page: 1, kind: "length", points: [{ x: 0.05, y: 0.5 }, { x: 0.15, y: 0.5 }], value: 1 },
    ] });
    expect(exclusionSentence(length!)).toBe("1,00 m exclus : bande commune comptée sur Z1");
    const surface = sharedBandExclusion({ measure: "surface", pages: overlapping, traces: [
      { id: "s1", page: 1, kind: "surface", points: rectangleOutline({ x: 0.35, y: 0.1 }, { x: 0.45, y: 0.2 }), value: 1 },
    ] });
    expect(surface?.countedOn).toEqual(["Z3"]);
    const zones = overlapping.get(1)!.zones;
    expect(zonesCrossedBySegments([{ x0: 0.35, y0: 0.5, x1: 0.45, y1: 0.5 }], zones, { width: 10, height: 10 }).map((zone) => zone.countedOn))
      .toEqual(["Z3"]);
  });

  it("keeps the bands' sentence in a note at the entry's limit, the note before it shortened", () => {
    const sentence = exclusionSentence({ excluded: 4.2, measure: "length", countedOn: ["Z1", "Z3", "Z4", "Z5"] });
    expect(sentence).toBe("4,20 m exclus : bande commune comptée sur Z1, Z3 et 2 autres");
    const note = noteWithBandSentence("x".repeat(480), sentence);
    expect(note).toHaveLength(ENTRY_NOTE_LIMIT);
    expect(note.endsWith(`… ${sentence}.`)).toBe(true);
    expect(noteWithBandSentence("Mesuré à la main.", sentence)).toBe(`Mesuré à la main. ${sentence}.`);
  });

  it("finds the marks inside the band and the share of a vector run", () => {
    const zones = exclusionZones([band()], Z2);
    expect(marksInBands([{ x: 0.5, y: 0.5, id: "in" }, { x: 0.1, y: 0.5, id: "out" }], zones).map((mark) => mark.id)).toEqual(["in"]);
    expect(segmentsShareInBands([{ x0: 0.2, y0: 0.5, x1: 0.8, y1: 0.5 }], zones, SIZE)).toBeCloseTo(1 / 3);
    expect(segmentsShareInBands([{ x0: 0.2, y0: 0.5, x1: 0.8, y1: 0.5 }], [], SIZE)).toBe(0);
  });
});
