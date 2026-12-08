import { describe, expect, it } from "vitest";

import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

import { buildPageRoomSummary } from "./room-outline-viewer-helpers";

type VectorReadingPage = TakeoffVectorReadingResponse["pages"][number];
type VectorItem = VectorReadingPage["items"][number];

function makePage(overrides: Partial<VectorReadingPage> = {}): VectorReadingPage {
  return {
    id: "page-1",
    plan_file_id: "file-1",
    source_file_name: "A9.1.pdf",
    source_page: 2,
    reading: {
      size_pt: [1000, 1000],
      scale: {
        status: "verified",
        denominator: 100,
        source: "title_block",
        calibration: null,
        reason: null,
      },
      networks: [],
      surfaces: [],
      doubts: [],
    },
    surface_sheet: {
      name: "A9.1 Sols",
      index: "B",
      retained: true,
      can_edit: true,
      scale_usable: true,
    },
    items: [],
    ...overrides,
  } as unknown as VectorReadingPage;
}

function makeSurfaceItem(overrides: Partial<VectorItem> = {}): VectorItem {
  return {
    takeoff_item_id: "item-1",
    dxf_label: "Bureau 101",
    finish_tag: "LVT-1",
    can_deduct_surface: true,
    surface_scale_usable: true,
    geometry: {
      kind: "surface",
      length_m: null,
      area_m2: 100,
      dn: null,
      polygon_m: [0, 0, 10, 0, 10, 10, 0, 10],
      holes_m: null,
    },
    ...overrides,
  } as unknown as VectorItem;
}

describe("buildPageRoomSummary", () => {
  it("excludes surfaces with unusable scale even when historical geometry and deductions exist", () => {
    const usable = makeSurfaceItem({ takeoff_item_id: "ok", dxf_label: "Bureau OK", surface_scale_usable: true });
    const unusable = makeSurfaceItem({
      takeoff_item_id: "stale",
      dxf_label: "Bureau échelle invalidée",
      surface_scale_usable: false,
      surface_deductions: {
        revision: 1,
        gross_m2: 100,
        deducted_m2: 10,
        net_m2: 90,
        zones: [{ id: "00000000-0000-4000-8000-000000000001", reason: "Trémie", outline: [[2, 2], [4, 2], [4, 7], [2, 7]], inside_m2: 10, deducted_m2: 10 }],
      },
    });
    const page = makePage({ items: [usable, unusable] });

    const summary = buildPageRoomSummary({
      page,
      surfaces: [usable, unusable],
      surfaceLabels: [],
      savedRoomLabels: new Map(),
      savedRoomFinishTags: new Map(),
      newReports: new Map(),
      sourceName: "A9.1.pdf",
    });

    expect(summary.roomCount).toBe(1);
    expect(summary.totalAreaM2).toBe(100);
    expect(summary.groups[0]?.rooms.map((r) => r.itemId)).toEqual(["ok"]);
  });

  it("forwards saved manual deduction zones as deductionsM for DXF export", () => {
    const deducted = makeSurfaceItem({
      takeoff_item_id: "room-1",
      dxf_label: "Hall",
      surface_deductions: {
        revision: 2,
        gross_m2: 100,
        deducted_m2: 10,
        net_m2: 90,
        zones: [{ id: "00000000-0000-4000-8000-000000000002", reason: "Gaine", outline: [[1, 1], [3, 1], [3, 6], [1, 6]], inside_m2: 10, deducted_m2: 10 }],
      },
    });
    const page = makePage({ items: [deducted] });

    const summary = buildPageRoomSummary({
      page,
      surfaces: [deducted],
      surfaceLabels: [],
      savedRoomLabels: new Map(),
      savedRoomFinishTags: new Map(),
      newReports: new Map(),
    });

    expect(summary.roomCount).toBe(1);
    expect(summary.totalAreaM2).toBe(90);
    expect(summary.groups[0]?.rooms[0]?.deductionsM).toEqual([[1, 1, 3, 1, 3, 6, 1, 6]]);
  });
});
