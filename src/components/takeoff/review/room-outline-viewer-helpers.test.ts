import { describe, expect, it } from "vitest";

import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

import {
  applyRemovedRoomToReading,
  applyUpdatedRoomToReading,
  buildPageRoomSummary,
  isExcludedVectorSurface,
} from "./room-outline-viewer-helpers";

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
      surfaceLabelsById: new Map(),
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
      surfaceLabelsById: new Map(),
      savedRoomLabels: new Map(),
      savedRoomFinishTags: new Map(),
      newReports: new Map(),
    });

    expect(summary.roomCount).toBe(1);
    expect(summary.totalAreaM2).toBe(90);
    expect(summary.groups[0]?.rooms[0]?.deductionsM).toEqual([[1, 1, 3, 1, 3, 6, 1, 6]]);
  });

  it("propagates room_outline edit metadata and applies in-memory update/remove patches", () => {
    const updatedAt = "2026-12-08T10:00:00.123456+00:00";
    const editable = makeSurfaceItem({
      takeoff_item_id: "room-1",
      dxf_label: "Bureau 101",
      finish_tag: "LVT-1",
      room_outline: { updated_at: updatedAt, note: "Seuil alu" },
    });
    const page = makePage({ items: [editable] });

    const summary = buildPageRoomSummary({
      page,
      surfaces: [editable],
      surfaceLabelsById: new Map(),
      savedRoomLabels: new Map(),
      savedRoomFinishTags: new Map(),
      newReports: new Map(),
      canEditSheet: true,
    });
    expect(summary.groups[0]?.rooms[0]).toMatchObject({
      canEdit: true,
      updatedAt,
      note: "Seuil alu",
      hasDeductions: false,
    });

    const reading = { job_id: "job-1", source_download_url: null, attested_plans: true, pages: [page] } as unknown as TakeoffVectorReadingResponse;
    const nextUpdatedAt = "2026-12-08T10:05:00.654321+00:00";
    const afterUpdate = applyUpdatedRoomToReading(reading, {
      itemId: "room-1",
      pageId: "page-1",
      designation: "Bureau 101 rénové",
      finishTag: null,
      note: "Accès PMR",
      areaM2: 18,
      geometry: { ...editable.geometry, area_m2: 18, polygon_m: [0, 0, 6, 0, 6, 3, 0, 3] },
      updatedAt: nextUpdatedAt,
    });
    expect(afterUpdate?.pages[0]?.items[0]).toMatchObject({
      dxf_label: "Bureau 101 rénové",
      room_outline: { updated_at: nextUpdatedAt, note: "Accès PMR" },
    });
    expect(afterUpdate?.pages[0]?.items[0]?.finish_tag).toBeUndefined();

    const afterRemove = applyRemovedRoomToReading(afterUpdate, {
      itemId: "room-1",
      pageId: "page-1",
      updatedAt: "2026-12-08T10:10:00.000000+00:00",
    });
    expect(afterRemove?.pages[0]?.items).toHaveLength(0);
  });

  it("excludes soft-removed room outlines from summary, overlap checks, and sheet surfaces even before surfaceLabels refreshes", () => {
    const active = makeSurfaceItem({
      takeoff_item_id: "room-active",
      dxf_label: "Salle réunion",
      finish_tag: "CAR-2",
      geometry: {
        ...makeSurfaceItem().geometry,
        groups: ["proposal:piece"],
      },
      room_outline: { updated_at: "2026-12-08T10:00:00.000000+00:00", note: null },
    });
    // Server returns excluded room_outline_proposal without dxf_label/finish_tag/room_outline
    const excludedAfterReload = makeSurfaceItem({
      takeoff_item_id: "room-removed",
      dxf_label: undefined,
      finish_tag: undefined,
      geometry: {
        ...makeSurfaceItem().geometry,
        groups: ["proposal:piece"],
      },
      room_outline: undefined,
    });
    const staleLabels = [
      { id: "room-active", designation: "Salle réunion", is_excluded: false },
      { id: "room-removed", designation: "Bureau 101 rénové", is_excluded: false },
    ];
    const page = makePage({ items: [active, excludedAfterReload] });

    const summary = buildPageRoomSummary({
      page,
      surfaces: [active, excludedAfterReload],
      surfaceLabelsById: new Map(staleLabels.map((line) => [line.id, line])),
      savedRoomLabels: new Map(),
      savedRoomFinishTags: new Map(),
      newReports: new Map(),
      canEditSheet: true,
    });
    expect(summary.roomCount).toBe(1);
    expect(summary.groups[0]?.rooms.map((room) => room.itemId)).toEqual(["room-active"]);
  });

  it("keeps worker-detected surfaces awaiting review visible on the plan while excluding them from the validated summary, and rebases empty-zone deduction reports on contour resize", () => {
    const workerSurface = makeSurfaceItem({
      takeoff_item_id: "worker-surface",
      dxf_label: undefined,
      finish_tag: undefined,
      geometry: {
        ...makeSurfaceItem().geometry,
        groups: ["fill:mur"],
      },
    });
    const labels = new Map([[workerSurface.takeoff_item_id, { id: workerSurface.takeoff_item_id, designation: "Local A", is_excluded: true }]]);
    expect(isExcludedVectorSurface(workerSurface, labels, new Map())).toBe(false);

    const page = makePage({ items: [workerSurface] });
    const summaryForWorker = buildPageRoomSummary({
      page,
      surfaces: [workerSurface],
      surfaceLabelsById: labels,
      savedRoomLabels: new Map(),
      savedRoomFinishTags: new Map(),
      newReports: new Map(),
      canEditSheet: true,
    });
    expect(summaryForWorker.roomCount).toBe(0);

    // Room whose last deduction was removed still holds an empty-zones surface_deductions report with old 12 m²
    const resizedRoom = makeSurfaceItem({
      takeoff_item_id: "room-resized",
      dxf_label: "Bureau 101",
      finish_tag: "LVT-1",
      geometry: { ...makeSurfaceItem().geometry, groups: ["proposal:piece"], area_m2: 12 },
      surface_deductions: { gross_m2: 12, deducted_m2: 0, net_m2: 12, revision: 2, zones: [] },
      room_outline: { updated_at: "2026-12-08T10:00:00.000000+00:00", note: null },
    });
    const reading = {
      job_id: "job-1",
      source_download_url: null,
      attested_plans: true,
      pages: [makePage({ items: [resizedRoom] })],
    } as unknown as TakeoffVectorReadingResponse;

    const updatedReading = applyUpdatedRoomToReading(reading, {
      itemId: "room-resized",
      pageId: "page-1",
      designation: "Bureau 101",
      finishTag: "LVT-1",
      note: null,
      areaM2: 18,
      geometry: { ...resizedRoom.geometry, area_m2: 18, polygon_m: [0, 0, 6, 0, 6, 3, 0, 3] },
      updatedAt: "2026-12-08T10:05:00.000000+00:00",
    });
    const updatedItem = updatedReading!.pages[0]!.items[0]!;
    expect(updatedItem.surface_deductions).toMatchObject({ gross_m2: 18, net_m2: 18, deducted_m2: 0, zones: [] });

    const staleEmptyCache = new Map([
      ["room-resized", { gross_m2: 12, deducted_m2: 0, net_m2: 12, revision: 2, zones: [] }],
    ]);
    const resizedSummary = buildPageRoomSummary({
      page: updatedReading!.pages[0]!,
      surfaces: [updatedItem],
      surfaceLabelsById: new Map(),
      savedRoomLabels: new Map(),
      savedRoomFinishTags: new Map(),
      newReports: staleEmptyCache,
      canEditSheet: true,
    });
    expect(resizedSummary.totalAreaM2).toBe(18);
  });
});
