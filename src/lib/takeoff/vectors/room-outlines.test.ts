import { describe, expect, it } from "vitest";

import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import {
  buildRoomOutlineGeometry,
  measureRoomOutlineArea,
  measureRoomOutlineOverlaps,
  proposeRoomOutline,
  ROOM_OUTLINE_GROUP_ID,
  roomOutlineScaleUsable,
} from "@/lib/takeoff/vectors/room-outlines";

function ptForMetres(metres: number, denominator: number) {
  return metres / pointsToMetres(1, denominator);
}

function extractionWithRects(
  denominator: number,
  rects: Array<{ x0: number; y0: number; x1: number; y1: number; visible?: boolean }>,
): VectorPageExtraction {
  const points: number[] = [];
  const paths: VectorPageExtraction["paths"] = [];
  const groups: VectorPageExtraction["groups"] = [];
  const layers: VectorPageExtraction["layers"] = [];

  rects.forEach((rect, index) => {
    const layerId = `layer-${index}`;
    layers.push({ id: layerId, name: layerId, visible: rect.visible ?? true });
    groups.push({ layer: layerId, color: "#000000", width: 1, dash: null });
    const start = points.length / 2;
    const x0 = ptForMetres(rect.x0, denominator);
    const y0 = ptForMetres(rect.y0, denominator);
    const x1 = ptForMetres(rect.x1, denominator);
    const y1 = ptForMetres(rect.y1, denominator);
    points.push(x0, y0, x1, y0, x1, y1, x0, y1, x0, y0);
    paths.push({ group: index, start, count: 5, closed: true });
  });

  return {
    page: 1,
    pages: 1,
    width: ptForMetres(20, denominator),
    height: ptForMetres(15, denominator),
    userUnit: 1,
    rotate: 0,
    layers,
    groups,
    points: Float32Array.from(points),
    paths,
    texts: [],
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

describe("room-outlines geometry", () => {
  const denominator = 100;
  const pageBounds = [20, 15] as const;

  it("picks the smallest visible closed room polygon enclosing the seed point", () => {
    const extraction = extractionWithRects(denominator, [
      // Sheet border (> 90 % of page area): must be ignored.
      { x0: 0.1, y0: 0.1, x1: 19.9, y1: 14.9 },
      // Larger building wing.
      { x0: 1, y0: 1, x1: 12, y1: 10 },
      // Target room (4 m x 3 m = 12 m²).
      { x0: 2, y0: 2, x1: 6, y1: 5 },
      // Hidden layer room smaller than target: must be ignored.
      { x0: 3, y0: 3, x1: 5, y1: 4, visible: false },
      // Tiny text frame (< 0.05 m²): must be ignored.
      { x0: 3.9, y0: 3.4, x1: 4.1, y1: 3.6 },
    ]);

    const outline = proposeRoomOutline(extraction, denominator, pageBounds, [4, 3.5]);
    expect(outline).not.toBeNull();
    expect(measureRoomOutlineArea(outline!)).toBe(12);
  });

  it("returns null when no closed room contour encloses the point", () => {
    const extraction = extractionWithRects(denominator, [{ x0: 2, y0: 2, x1: 6, y1: 5 }]);
    expect(proposeRoomOutline(extraction, denominator, pageBounds, [10, 10])).toBeNull();
  });

  it("measures overlaps with existing rooms while ignoring wall-adjacent rooms", () => {
    const existing = [
      {
        itemId: "11111111-1111-4111-8111-111111111111",
        designation: "Bureau 101",
        geometry: buildRoomOutlineGeometry([[0, 0], [4, 0], [4, 3], [0, 3]], 12, {
          location: { zone: null, level: null, source: null },
        }),
      },
      {
        itemId: "22222222-2222-4222-8222-222222222222",
        designation: "Couloir",
        geometry: buildRoomOutlineGeometry([[4, 0], [8, 0], [8, 3], [4, 3]], 12, {
          location: { zone: null, level: null, source: null },
        }),
      },
    ];

    // Adjacent to Bureau 101 along y = 3, zero overlap.
    const adjacent = measureRoomOutlineOverlaps([[0, 3], [4, 3], [4, 6], [0, 6]], existing);
    expect(adjacent).toEqual({ overlaps: [], overlap_m2: 0 });

    // Overlaps 1 m x 3 m = 3 m² of Bureau 101 and 2 m x 3 m = 6 m² of Couloir.
    const overlapping = measureRoomOutlineOverlaps([[3, 0], [6, 0], [6, 3], [3, 3]], existing);
    expect(overlapping.overlap_m2).toBe(9);
    expect(overlapping.overlaps).toEqual([
      { item_id: "22222222-2222-4222-8222-222222222222", designation: "Couloir", overlap_m2: 6 },
      { item_id: "11111111-1111-4111-8111-111111111111", designation: "Bureau 101", overlap_m2: 3 },
    ]);
  });

  it("enforces scale usability and calibration checks on proposed outlines", () => {
    const baseScale = {
      status: "verified" as const,
      reason: null,
      denominator: 100,
      cartouche: null,
      format: { cartouche: null, page_mm: [420, 297] as [number, number], matches: true },
      cotes: [],
      calibration: null,
    };
    expect(roomOutlineScaleUsable(baseScale)).toBe(true);
    expect(roomOutlineScaleUsable({ ...baseScale, status: "unverified" })).toBe(false);
    expect(roomOutlineScaleUsable({ ...baseScale, status: "zoned" })).toBe(false);

    const outline = [[2, 2], [6, 2], [6, 5], [2, 5]] as [number, number][];
    const geometry = buildRoomOutlineGeometry(outline, 12, { location: { zone: "Z1", level: "RDC", source: "page_triage" } });
    expect(geometry.groups).toEqual([ROOM_OUTLINE_GROUP_ID]);
    expect(geometry.area_m2).toBe(12);
    expect(geometry.zone).toBe("Z1");
    expect(geometry.level).toBe("RDC");
  });

  it("allows rooms outside a localized zoned calibration contradiction while rejecting rooms overlapping it", () => {
    const pt = (m: number) => ptForMetres(m, 100);
    const zonedScale = {
      status: "calibrated" as const,
      reason: null,
      denominator: 100,
      cartouche: null,
      format: { cartouche: null, page_mm: [420, 297] as [number, number], matches: true },
      cotes: [],
      calibration: {
        denominator: 100,
        source: "Cote test",
        checks: [
          {
            id: "a".repeat(64),
            zone: [{ x: pt(0), y: pt(0) }, { x: pt(5), y: pt(5) }] as [{ x: number; y: number }, { x: number; y: number }],
            calibration_line: [{ x: pt(0), y: pt(0) }, { x: pt(5), y: pt(0) }] as [{ x: number; y: number }, { x: number; y: number }],
            check_line: [{ x: pt(0), y: pt(1) }, { x: pt(4), y: pt(1) }] as [{ x: number; y: number }, { x: number; y: number }],
            expected: "10",
            unit: "m" as const,
            comparison: {
              text: "10 m",
              value_m: 10,
              measured_m: 4,
              delta_m: 6,
              consistent: false,
              tolerance: 0.2,
              tolerance_rate: 0.02,
            },
          },
        ],
      },
    };
    expect(roomOutlineScaleUsable(zonedScale, [[1, 1], [4, 1], [4, 4], [1, 4]])).toBe(false);
    expect(roomOutlineScaleUsable(zonedScale, [[8, 8], [12, 8], [12, 11], [8, 11]])).toBe(true);
  });
});
