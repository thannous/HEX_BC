import { describe, expect, it } from "vitest";

import type { RoomOutlinePoint } from "@/lib/takeoff/room-outline-contracts";
import type { VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import {
  proposeRoomOutlineBatch,
  ROOM_BATCH_MAX_RINGS,
} from "@/lib/takeoff/vectors/room-outline-batch";
import { buildRoomOutlineGeometry, type ExistingRoomSurface } from "@/lib/takeoff/vectors/room-outlines";

// Ways a one-pass room detection could mislead the estimator, written before the module (all plans fictional):
// - a room is lost, or its area ignores the scale's square;
// - a building envelope, a drawing frame, a title block or its cells, a text frame, a piece of furniture, a column,
//   the outer face of a room's walls or an outline drawn twice is proposed as a room;
// - a labelled room is proposed with a labelled room inside it, and validating both counts the inner floor twice;
// - a symbol (a fixture, a tag box, a thin duct) is proposed as a room;
// - an outline on a hidden layer, left open, self-intersecting or off the sheet is proposed;
// - a room already measured is proposed again, or a partial overlap is hidden from the estimator;
// - the designation keeps the printed area, the height, a dimension or the finish mark, loses a room number beside
//   a name, or a room abbreviation (« WC 1 », « SDB-1 ») is read as a floor finish;
// - a row of rooms whose centres differ by a few centimetres is read out of order;
// - the ceiling drops labelled rooms before unlabelled ones, or hides how many were found, or rings left unexamined.

const POINTS_PER_MM = 72 / 25.4;
const pt = (metres: number, denominator: number) => ((metres * 1000) / denominator) * POINTS_PER_MM;

type Shape = { points: RoomOutlinePoint[]; hidden?: boolean; open?: boolean };
/** One text line, baseline start at (x, y) metres on site, height in sheet points. */
type Label = { str: string; x: number; y: number; height?: number; after?: number };

const rect = (x0: number, y0: number, x1: number, y1: number, extra: Omit<Shape, "points"> = {}): Shape => ({
  points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  ...extra,
});
const label = (str: string, x: number, y: number, height = 7): Label => ({ str, x, y, height });

/** A sheet whose shapes are drawn in metres at 1/denominator (closed, or `open` 3 points short of their start). */
function sheet(denominator: number, shapes: Shape[], labels: Label[] = []): VectorPageExtraction {
  const coordinates: number[] = [];
  const paths: VectorPath[] = [];
  for (const shape of shapes) {
    const start = coordinates.length / 2;
    const ring = shape.points.map(([x, y]) => [pt(x, denominator), pt(y, denominator)] as const);
    for (const [x, y] of ring) coordinates.push(x, y);
    coordinates.push(ring[0][0], ring[0][1] + (shape.open ? 3 : 0));
    paths.push({ group: shape.hidden ? 1 : 0, start, count: ring.length + 1, closed: !shape.open });
  }
  const texts: VectorText[] = labels.map(({ str, x, y, height = 7 }) => ({
    str, x: pt(x, denominator), y: pt(y, denominator), width: str.length * height * 0.55, height, angle: 0,
  }));
  return {
    page: 1, pages: 1, width: pt(20, denominator), height: pt(15, denominator), userUnit: 1, rotate: 0,
    layers: [{ id: "plan", name: "Plan", visible: true }, { id: "masque", name: "Masque", visible: false }],
    groups: [{ layer: "plan", color: "#000000", width: 0.5, dash: null }, { layer: "masque", color: "#000000", width: 0.5, dash: null }],
    texts, paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

/** A piece split by pdfjs at a font change: the second item starts right after the first on its baseline. */
function splitLine(first: string, second: string, x: number, y: number, denominator: number, height = 7): VectorText[] {
  const head = { str: first, x: pt(x, denominator), y: pt(y, denominator), width: first.length * height * 0.55, height, angle: 0 };
  return [head, { ...head, str: second, x: head.x + head.width + 0.2 * height, width: second.length * height * 0.55 }];
}

const PAGE = [20, 15] as const;
const summary = (extraction: VectorPageExtraction, denominator = 100, existing: ExistingRoomSurface[] = [], bounds: readonly [number, number] = PAGE) =>
  proposeRoomOutlineBatch(extraction, denominator, bounds, existing).candidates
    .map(({ area_m2, designation, finish_tag }) => ({ area_m2, designation, finish_tag }));

/** The draft read from the labels of one 6 m × 5 m room at 1/100. */
function labelsOf(labels: Label[], extra: VectorText[] = []) {
  const extraction = sheet(100, [rect(1, 1, 7, 6)], labels);
  extraction.texts.push(...extra);
  const [candidate, ...others] = proposeRoomOutlineBatch(extraction, 100, PAGE, []).candidates;
  expect(others).toEqual([]);
  return { designation: candidate.designation, finish_tag: candidate.finish_tag };
}

function existingSurface(itemId: string, designation: string, outline: RoomOutlinePoint[], area: number): ExistingRoomSurface {
  return { itemId, designation, geometry: buildRoomOutlineGeometry(outline, area, { location: { zone: null, level: null, source: null } }) };
}

describe("proposeRoomOutlineBatch", () => {
  const threeRooms = (denominator: number) => sheet(denominator,
    [rect(1, 1, 5, 4), rect(5, 1, 8, 4), rect(1, 4, 3, 7)],
    [label("Bureau 101", 1.5, 2.5), label("Chambre", 5.5, 2.5), label("WC", 1.5, 5.5)]);

  it("detects several rooms in one pass and measures them with the square of the scale", () => {
    const rooms = [
      { area_m2: 12, designation: "Bureau 101", finish_tag: null },
      { area_m2: 9, designation: "Chambre", finish_tag: null },
      { area_m2: 6, designation: "WC", finish_tag: null },
    ];
    expect(summary(threeRooms(100))).toEqual(rooms);
    expect(summary(threeRooms(50), 50)).toEqual(rooms);
    // The same sheet read at 1/50 instead of 1/100: every side halves, every area quarters.
    expect(summary(threeRooms(100), 50, [], [10, 7.5]).map((room) => room.area_m2)).toEqual([3, 2.25, 1.5]);
    const [first] = proposeRoomOutlineBatch(threeRooms(100), 100, PAGE, []).candidates;
    expect(first.outline).toEqual([[1, 1], [5, 1], [5, 4], [1, 4]]);
    expect(first).toMatchObject({ overlaps: [], overlap_m2: 0 });
  });

  it("keeps two rooms sharing a diagonal wall and the same bounding box", () => {
    const extraction = sheet(100, [
      { points: [[1, 1], [5, 1], [5, 5]] },
      { points: [[1, 1], [5, 5], [1, 5]] },
    ], [label("Est", 3.5, 2), label("Ouest", 1.5, 4)]);
    expect(summary(extraction)).toEqual([
      { area_m2: 8, designation: "Est", finish_tag: null },
      { area_m2: 8, designation: "Ouest", finish_tag: null },
    ]);
  });

  it("ignores a legend block even when its text takes up little of the box", () => {
    const extraction = sheet(100, [rect(1, 1, 10, 8), rect(11, 1, 17, 7)], [
      label("LÉGENDE DES RÉSEAUX", 2, 2),
      label("Trait plein : existant", 2, 3),
      label("Trait pointillé : à créer", 2, 4),
      label("Salle de réunion", 12, 2),
    ]);
    expect(summary(extraction)).toEqual([{ area_m2: 36, designation: "Salle de réunion", finish_tag: null }]);
  });

  describe("labels read from the texts inside an outline", () => {
    it("takes a hyphenated finish mark out of the designation, with the printed area", () => {
      expect(labelsOf([label("Bureau 101", 2, 2), label("12,50 m²", 2, 2.5), label("LVT-1", 2, 3)]))
        .toEqual({ designation: "Bureau 101", finish_tag: "LVT-1" });
      expect(labelsOf([label("Dégagement SOL-1A", 2, 2)])).toEqual({ designation: "Dégagement", finish_tag: "SOL-1A" });
    });

    it("accepts a known finish prefix without a hyphen and normalises it", () => {
      expect(labelsOf([label("Chambre 2", 2, 2), label("PAR 2", 2, 2.5)])).toEqual({ designation: "Chambre 2", finish_tag: "PAR-2" });
      expect(labelsOf([label("Salon moq1", 2, 2)])).toEqual({ designation: "Salon", finish_tag: "MOQ-1" });
    });

    it("keeps room abbreviations, levels and room numbers in the designation, never as a finish", () => {
      expect(labelsOf([label("Chambre", 2, 2), label("CH 2", 2, 2.5)])).toEqual({ designation: "Chambre CH 2", finish_tag: null });
      expect(labelsOf([label("WC 1", 2, 2)])).toEqual({ designation: "WC 1", finish_tag: null });
      expect(labelsOf([label("SDB-1", 2, 2)])).toEqual({ designation: "SDB-1", finish_tag: null });
      expect(labelsOf([label("BUREAU 101", 2, 2)])).toEqual({ designation: "BUREAU 101", finish_tag: null });
      expect(labelsOf([label("Hall RDC-01", 2, 2)])).toEqual({ designation: "Hall RDC-01", finish_tag: null });
      expect(labelsOf([label("Palier R+1", 2, 2)])).toEqual({ designation: "Palier R+1", finish_tag: null });
      // An unknown prefix written in lower case, or without a hyphen, is part of the name.
      expect(labelsOf([label("Salon-2", 2, 2)])).toEqual({ designation: "Salon-2", finish_tag: null });
      expect(labelsOf([label("Atelier ABC 2", 2, 2)])).toEqual({ designation: "Atelier ABC 2", finish_tag: null });
    });

    it("never reads a room, dwelling or joinery mark as a finish", () => {
      for (const name of ["SALLE-1", "LOCAL-3", "APPT-12", "LOGT-12", "FE-1", "PIECE-2", "VR-1", "PP-3"]) {
        expect(labelsOf([label(name, 2, 2)])).toEqual({ designation: name, finish_tag: null });
      }
    });

    it("strips an inline printed area, label prefixes, heights and bare dimensions", () => {
      expect(labelsOf([label("Bureau 101 12.50 m²", 2, 2)])).toEqual({ designation: "Bureau 101", finish_tag: null });
      expect(labelsOf([label("Local", 2, 2), label("S = 9,00 m²", 2, 2.5), label("HSP 2.50", 2, 3), label("250x120", 2, 3.5), label("2.50", 2, 4)]))
        .toEqual({ designation: "Local", finish_tag: null });
      expect(labelsOf([label("Réserve", 2, 2), label("Surface :", 2, 2.5), label("6 m2", 2, 3)])).toEqual({ designation: "Réserve", finish_tag: null });
    });

    it("joins a text split in two items on one baseline", () => {
      expect(labelsOf([label("CAR-2", 2, 3)], splitLine("Salle de", "réunion", 2, 2, 100)))
        .toEqual({ designation: "Salle de réunion", finish_tag: "CAR-2" });
    });

    it("takes the first finish mark in reading order and gives no designation to a lone number", () => {
      expect(labelsOf([label("101", 2, 2), label("LVT-1", 2, 3), label("CAR-2", 2, 2.5)])).toEqual({ designation: null, finish_tag: "CAR-2" });
    });

    it("cuts a long designation to the limit", () => {
      const { designation } = labelsOf([label(`Bureau ${"tres ".repeat(60)}long`, 2, 2, 1)]);
      expect(designation?.length).toBeLessThanOrEqual(200);
      expect(designation?.startsWith("Bureau tres")).toBe(true);
    });
  });

  it("drops an envelope around labelled rooms and keeps an unlabelled corridor inside it", () => {
    const extraction = sheet(100, [rect(0.5, 0.5, 12, 9), rect(1, 1, 5, 4), rect(5, 1, 9, 4), rect(1, 4, 9, 6)],
      [label("Bureau", 2, 2.5), label("Archives", 6, 2.5)]);
    expect(summary(extraction)).toEqual([
      { area_m2: 12, designation: "Bureau", finish_tag: null },
      { area_m2: 12, designation: "Archives", finish_tag: null },
      { area_m2: 16, designation: null, finish_tag: null },
    ]);
  });

  it("drops the drawing frame, the title block and its cells, filled or empty", () => {
    const cells: Shape[] = [];
    const texts: Label[] = [];
    for (let row = 0; row < 5; row += 1) {
      for (let column = 0; column < 2; column += 1) {
        const x0 = 11 + 2.75 * column, y0 = 10 + 0.7 * row;
        cells.push(rect(x0, y0, x0 + 2.75, y0 + 0.7));
        // The last cell is empty.
        if (row < 4 || column === 0) texts.push(label(`Projet ${row}${column}`, x0 + 0.05, y0 + 0.6, 10));
      }
    }
    // The block (with an empty logo strip on top) is not filled by its text: it is dropped as a table of text cells.
    cells.push(rect(11, 9, 16.5, 10));
    const extraction = sheet(100, [rect(0.3, 0.3, 17, 14), rect(1, 1, 5, 4), rect(5, 1, 9, 4), rect(11, 9, 16.5, 13.5), ...cells],
      [label("Bureau", 2, 2.5), label("Archives", 6, 2.5), ...texts]);
    expect(summary(extraction).map((room) => room.designation)).toEqual(["Bureau", "Archives"]);
  });

  it("drops wide, low title-block cells whose text is a small share of them, and keeps a narrow WC", () => {
    // At 1/100 a 60 × 7 mm cell holding a 7 pt line is about 6 % text, yet only 2.8 text heights high.
    const cells: Shape[] = [];
    const texts: Label[] = [];
    ["Indice A", "Projet fictif", "Échelle 1/100", "Date 08/12/2026", null].forEach((str, row) => {
      const y0 = 10 + 0.7 * row;
      cells.push(rect(12, y0, 18, y0 + 0.7));
      if (str) texts.push(label(str, 12.1, y0 + 0.55));
    });
    // A 0.9 m WC at 1/100 with 2.5 mm text keeps 3.6 text heights across its width: a room.
    const extraction = sheet(100, [rect(0.3, 0.3, 19.5, 14.5), rect(1, 1, 5, 4), rect(6, 1, 6.9, 2.5), rect(12, 10, 18, 13.5), ...cells],
      [label("Bureau", 2, 2.5), label("WC", 6.1, 2, 2.5 * POINTS_PER_MM), ...texts]);
    expect(summary(extraction).map((room) => room.designation)).toEqual(["Bureau", "WC"]);
  });

  it("proposes one room per outline: a labelled room around another labelled room is not proposed", () => {
    const extraction = sheet(100, [rect(1, 1, 7, 6), rect(4, 1, 7, 3)], [label("Chambre", 1.5, 4.5), label("Dressing", 4.5, 2)]);
    expect(summary(extraction)).toEqual([{ area_m2: 6, designation: "Dressing", finish_tag: null }]);
  });

  it("drops a text frame, and a room keeps the label drawn in a box inside it", () => {
    // At 1/200 a box tightly drawn around a note passes the room size; it is mostly filled by its text.
    const alone = sheet(200, [rect(1, 1, 4.8, 1.8)], [label("Voir détail 3", 1.1, 1.7)]);
    expect(summary(alone, 200, [], [40, 30])).toEqual([]);
    const boxed = sheet(200, [rect(1, 1, 9, 7), rect(2, 2, 5.8, 2.8)], [label("Bureau 12", 2.1, 2.7)]);
    expect(summary(boxed, 200, [], [40, 30])).toEqual([{ area_m2: 48, designation: "Bureau 12", finish_tag: null }]);
  });

  it("drops furniture, a column or a shaft drawn inside a room", () => {
    const extraction = sheet(100, [rect(1, 1, 6, 5), rect(2.5, 2.5, 4, 3.5), rect(8, 1, 11, 4), rect(9, 2, 10, 3)],
      [label("Séjour", 1.5, 2)]);
    expect(summary(extraction)).toEqual([
      { area_m2: 20, designation: "Séjour", finish_tag: null },
      { area_m2: 9, designation: null, finish_tag: null },
    ]);
  });

  it("keeps the inner ring of a double wall line and one copy of an outline drawn twice", () => {
    const extraction = sheet(100, [rect(1, 1, 5, 4), rect(0.8, 0.8, 5.2, 4.2), rect(7, 1, 10, 4), rect(7, 1, 10, 4)],
      [label("Bureau", 2, 2.5), label("Stock", 8, 2.5)]);
    expect(summary(extraction)).toEqual([
      { area_m2: 12, designation: "Bureau", finish_tag: null },
      { area_m2: 9, designation: "Stock", finish_tag: null },
    ]);
  });

  it("drops a ring without text around a single labelled room (outer wall face or frame)", () => {
    const extraction = sheet(100, [rect(0.5, 0.5, 7, 6), rect(1.5, 1.5, 6, 5)], [label("Laboratoire", 2, 3)]);
    expect(summary(extraction)).toEqual([{ area_m2: 15.75, designation: "Laboratoire", finish_tag: null }]);
  });

  it("ignores symbols, hidden-layer, open, self-intersecting and off-page outlines", () => {
    const extraction = sheet(100, [
      rect(1, 1, 1.8, 1.8),
      rect(1, 3, 8, 3.4),
      rect(1, 5, 5, 8, { hidden: true }),
      rect(6, 5, 10, 8, { open: true }),
      { points: [[11, 1], [17, 1], [17, 5], [13, 5], [13, 3], [19, 3], [19, 6], [11, 6]] },
      rect(18, 9, 22, 12),
      rect(1, 10, 4, 13),
    ], [label("WC", 1.1, 1.5), label("Masqué", 2, 6), label("Ouvert", 7, 6), label("Croisé", 12, 2), label("Hors", 18.5, 10), label("Cellier", 2, 11)]);
    expect(summary(extraction)).toEqual([{ area_m2: 9, designation: "Cellier", finish_tag: null }]);
  });

  it("drops a room already measured and reports a partial overlap", () => {
    const extraction = threeRooms(100);
    const existing = [
      existingSurface("11111111-1111-4111-8111-111111111111", "Bureau 101", [[1, 1], [5, 1], [5, 4], [1, 4]], 12),
      existingSurface("22222222-2222-4222-8222-222222222222", "Chambre (partie)", [[5, 1], [6, 1], [6, 4], [5, 4]], 3),
      // Exactly half of the WC: already covered.
      existingSurface("33333333-3333-4333-8333-333333333333", "WC", [[1, 4], [3, 4], [3, 5.5], [1, 5.5]], 3),
    ];
    const { candidates, total } = proposeRoomOutlineBatch(extraction, 100, PAGE, existing);
    expect(total).toBe(1);
    expect(candidates).toEqual([{
      outline: [[5, 1], [8, 1], [8, 4], [5, 4]], area_m2: 9, designation: "Chambre", finish_tag: null,
      overlaps: [{ item_id: "22222222-2222-4222-8222-222222222222", designation: "Chambre (partie)", overlap_m2: 3 }], overlap_m2: 3,
    }]);
  });

  it("reads rooms by rows, left to right, even when centres in a row differ by a few centimetres", () => {
    const extraction = sheet(100,
      [rect(7, 1.02, 10, 4), rect(4, 0.95, 7, 4), rect(1, 1, 4, 4.05), rect(4, 5.03, 7, 8), rect(1, 5, 4, 8)],
      [label("Pièce C", 7.5, 2.5), label("Pièce B", 4.5, 2.5), label("Pièce A", 1.5, 2.5), label("Pièce E", 4.5, 6.5), label("Pièce D", 1.5, 6.5)]);
    expect(summary(extraction).map((room) => room.designation)).toEqual(["Pièce A", "Pièce B", "Pièce C", "Pièce D", "Pièce E"]);
  });

  it("keeps labelled rooms first, then the largest, under the ceiling, in reading order, and counts all", () => {
    const extraction = sheet(100,
      [rect(1, 1, 3, 2), rect(4, 1, 9, 6), rect(10, 1, 14, 5), rect(1, 7, 3, 8), rect(4, 7, 7, 10)],
      [label("Cellier", 1.2, 1.8, 4), label("Placard", 1.2, 7.8, 4)]);
    const capped = proposeRoomOutlineBatch(extraction, 100, PAGE, [], { limit: 3 });
    expect(capped.candidates.map(({ area_m2, designation }) => ({ area_m2, designation }))).toEqual([
      { area_m2: 2, designation: "Cellier" },
      { area_m2: 25, designation: null },
      { area_m2: 2, designation: "Placard" },
    ]);
    expect(capped).toMatchObject({ total: 5, truncated: true });
    expect(proposeRoomOutlineBatch(extraction, 100, PAGE, [], { limit: 0 }).candidates).toHaveLength(1);
    expect(proposeRoomOutlineBatch(extraction, 100, PAGE, [], { limit: 500 })).toMatchObject({ total: 5, truncated: false });
  });

  it("bounds the rings it examines to the largest ones and the candidates to the batch ceiling", () => {
    const shapes: Shape[] = [];
    for (let index = 0; index < ROOM_BATCH_MAX_RINGS + 20; index += 1) {
      const x = 1.5 * (index % 31), y = 1.5 * Math.floor(index / 31);
      const side = index < ROOM_BATCH_MAX_RINGS ? 1.2 : 1.1;
      shapes.push(rect(x, y, x + side, y + side));
    }
    const result = proposeRoomOutlineBatch(sheet(100, shapes), 100, [48, 32], []);
    expect(result).toMatchObject({ total: ROOM_BATCH_MAX_RINGS, truncated: true });
    expect(result.candidates).toHaveLength(80);
    expect(result.candidates.every((candidate) => candidate.area_m2 === 1.44)).toBe(true);
    // Few candidates come out, but the smallest rings were never examined: the answer says it may be incomplete.
    const few = proposeRoomOutlineBatch(sheet(100, shapes), 100, [48, 32], [], { accept: (outline) => outline[0][0] < 1 });
    expect(few.candidates.length).toBeLessThan(80);
    expect(few).toMatchObject({ total: few.candidates.length, truncated: true });
  });

  it("spends the ring budget on distinct outlines, not on outlines drawn twice", () => {
    const shapes: Shape[] = [];
    const half = ROOM_BATCH_MAX_RINGS / 2;
    for (let index = 0; index < half + 20; index += 1) {
      const x = 1.5 * (index % 31), y = 1.5 * Math.floor(index / 31);
      const side = index < half ? 1.2 : 1.1;
      shapes.push(rect(x, y, x + side, y + side));
      if (index < half) shapes.push(rect(x, y, x + side, y + side));
    }
    const result = proposeRoomOutlineBatch(sheet(100, shapes), 100, [48, 32], []);
    expect(result).toMatchObject({ total: half + 20, truncated: true });
  });

  it("applies the caller's acceptance test before counting", () => {
    const accept = (outline: readonly RoomOutlinePoint[]) => outline[0][0] !== 5;
    const result = proposeRoomOutlineBatch(threeRooms(100), 100, PAGE, [], { accept });
    expect(result.candidates.map((candidate) => candidate.designation)).toEqual(["Bureau 101", "WC"]);
    expect(result).toMatchObject({ total: 2, truncated: false });
  });

  it("returns nothing for an empty or unusable sheet", () => {
    const empty = { candidates: [], total: 0, truncated: false };
    expect(proposeRoomOutlineBatch(sheet(100, []), 100, PAGE, [])).toEqual(empty);
    expect(proposeRoomOutlineBatch(threeRooms(100), 0, PAGE, [])).toEqual(empty);
    expect(proposeRoomOutlineBatch(threeRooms(100), Number.NaN, PAGE, [])).toEqual(empty);
    const broken = threeRooms(100);
    broken.points[0] = Number.NaN;
    expect(proposeRoomOutlineBatch(broken, 100, PAGE, []).candidates.map((candidate) => candidate.designation)).toEqual(["Chambre", "WC"]);
  });
});
