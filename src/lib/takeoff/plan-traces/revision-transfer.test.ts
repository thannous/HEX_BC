import { describe, expect, it } from "vitest";

import { IDENTITY, type Affine } from "@/lib/cad/geometry";
import { PLAN_TRACE_SHAPE_REFUSALS } from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_TRACE_SCALE_REFUSALS } from "@/lib/takeoff/plan-traces/scale";
import {
  HAND_TRACE_TRANSFER_SENTENCES,
  handTraceToTransferRow,
  projectHandTracesForRevision,
  samePlanSurface,
  type HandTraceTransferSource,
} from "@/lib/takeoff/plan-traces/revision-transfer";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

const ITEM_PIPE = "d0000000-0000-4000-8000-000000000001";
const ITEM_ROOM = "d0000000-0000-4000-8000-000000000002";
const TRACE_PIPE = "e0000000-0000-4000-8000-000000000001";
const TRACE_ROOM = "e0000000-0000-4000-8000-000000000002";

const PAGE_PT = { width: 1000, height: 800 };
const CANVAS = { width: 1000, height: 800 };
const SITE_50 = {
  width: pointsToMetres(PAGE_PT.width, 50),
  height: pointsToMetres(PAGE_PT.height, 50),
};
const VERIFIED_50 = {
  usable: true as const,
  denominator: 50,
  provenance: { kind: "page" as const, status: "verified" as const },
};

function makeRaster(changedPixels: Array<[number, number]> = [], older: Affine = IDENTITY) {
  const changes = new Uint8Array(CANVAS.width * CANVAS.height);
  for (const [x, y] of changedPixels) {
    changes[y * CANVAS.width + x] = 1;
  }
  return { width: CANVAS.width, height: CANVAS.height, changes, older };
}

const pipeTrace = (overrides: Partial<HandTraceTransferSource> = {}): HandTraceTransferSource => ({
  id: TRACE_PIPE,
  itemId: ITEM_PIPE,
  itemLabel: "Réseau cuivre DN22",
  expectedUnit: "ml",
  kind: "length",
  origin: "hand",
  points: [
    { x: 0.1, y: 0.2 },
    { x: 0.3, y: 0.2 },
  ],
  value: { measure: "length", metres: 12.5, scale: VERIFIED_50 },
  sourcePageSize: PAGE_PT,
  ...overrides,
});

const roomTrace = (overrides: Partial<HandTraceTransferSource> = {}): HandTraceTransferSource => ({
  id: TRACE_ROOM,
  itemId: ITEM_ROOM,
  itemLabel: "Chape acoustique local technique",
  expectedUnit: "m²",
  kind: "surface",
  origin: "drawing",
  points: [
    { x: 0.2, y: 0.2 },
    { x: 0.5, y: 0.2 },
    { x: 0.5, y: 0.5 },
    { x: 0.2, y: 0.5 },
  ],
  value: { measure: "surface", squareMetres: 18.4, scale: VERIFIED_50 },
  sourcePageSize: PAGE_PT,
  ...overrides,
});

describe("projectHandTracesForRevision", () => {
  it("projects intact lengths and surfaces under a shifted registration with 9-decimal rounding", () => {
    // Shift right by 50 px (0.05 normalized x) and down by 40 px (0.05 normalized y).
    const shift: Affine = [1, 0, 0, 1, 50, 40];
    const raster = makeRaster([[900, 700]]);
    const results = projectHandTracesForRevision({
      traces: [pipeTrace(), roomTrace()],
      source: CANVAS,
      target: CANVAS,
      raster,
      registration: shift,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
    });

    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      status: "transferable",
      statusReason: HAND_TRACE_TRANSFER_SENTENCES.transferable,
      review: null,
      projectedPoints: [
        { x: 0.15, y: 0.25 },
        { x: 0.35, y: 0.25 },
      ],
    });
    expect(results[1]).toMatchObject({
      status: "transferable",
      statusReason: HAND_TRACE_TRANSFER_SENTENCES.transferable,
      review: null,
      projectedPoints: [
        { x: 0.25, y: 0.25 },
        { x: 0.55, y: 0.25 },
        { x: 0.55, y: 0.55 },
        { x: 0.25, y: 0.55 },
      ],
    });

    const pipeRow = handTraceToTransferRow(results[0]);
    expect(pipeRow).toMatchObject({
      itemId: ITEM_PIPE,
      label: "Réseau cuivre DN22",
      quantity: 12.5,
      unit: "m",
      geometryId: null,
      review: null,
      sourceKind: "hand_trace",
      traceId: TRACE_PIPE,
    });
    expect(pipeRow.shape?.lines).toHaveLength(1);

    const roomRow = handTraceToTransferRow(results[1]);
    expect(roomRow).toMatchObject({
      itemId: ITEM_ROOM,
      quantity: 18.4,
      unit: "m²",
      review: null,
      sourceKind: "hand_trace",
      traceId: TRACE_ROOM,
    });
    expect(roomRow.shape?.polygons).toHaveLength(1);
  });

  it("flags lengths and surfaces intersecting the changed-ink mask (including a surface closing edge)", () => {
    // Pixel on pipe segment (x=200, y=160) and pixel on closing edge of room (x=200, y=280)
    const raster = makeRaster([
      [200, 160],
      [200, 280],
    ]);
    const results = projectHandTracesForRevision({
      traces: [pipeTrace(), roomTrace()],
      source: CANVAS,
      target: CANVAS,
      raster,
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
    });

    expect(results[0]).toMatchObject({
      status: "review",
      review: HAND_TRACE_TRANSFER_SENTENCES.changedRegion,
    });
    expect(results[1]).toMatchObject({
      status: "review",
      review: HAND_TRACE_TRANSFER_SENTENCES.changedRegion,
    });
    expect(handTraceToTransferRow(results[1]).review).toBe(HAND_TRACE_TRANSFER_SENTENCES.changedRegion);
  });

  it("flags traces projected outside the new frame", () => {
    const outOfFrameShift: Affine = [1, 0, 0, 1, 800, 0];
    const [result] = projectHandTracesForRevision({
      traces: [pipeTrace()],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: outOfFrameShift,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
    });

    expect(result.status).toBe("review");
    expect(result.review).toBe(HAND_TRACE_TRANSFER_SENTENCES.outOfFrame);
    expect(result.projectedPoints).toBeNull();
  });

  it("flags degenerate lengths and collapsed or self-intersecting surfaces after affine projection", () => {
    // Singular affine matrix collapses X onto 0.5 -> flat surface & zero-length horizontal pipe
    const collapseX: Affine = [0, 0, 0, 1, 500, 0];
    const [collapsedPipe, collapsedRoom] = projectHandTracesForRevision({
      traces: [pipeTrace(), roomTrace()],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: collapseX,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
    });

    expect(collapsedPipe.status).toBe("review");
    expect(collapsedPipe.review).toBe(PLAN_TRACE_SHAPE_REFUSALS.emptyLength);
    expect(collapsedPipe.projectedPoints).toBeNull();

    expect(collapsedRoom.status).toBe("review");
    expect(collapsedRoom.review).toBe(PLAN_TRACE_SHAPE_REFUSALS.crossingSurface);
    expect(collapsedRoom.projectedPoints).toBeNull();

    // Bow-tie self-intersecting surface
    const bowTie = roomTrace({
      points: [
        { x: 0.2, y: 0.2 },
        { x: 0.5, y: 0.5 },
        { x: 0.5, y: 0.2 },
        { x: 0.2, y: 0.5 },
      ],
    });
    const [crossing] = projectHandTracesForRevision({
      traces: [bowTie],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
    });
    expect(crossing.status).toBe("review");
    expect(crossing.review).toBe(PLAN_TRACE_SHAPE_REFUSALS.crossingSurface);
    expect(crossing.projectedPoints).toBeNull();
  });

  it("requires verified matching physical scale before marking a trace transferable", () => {
    const raster = makeRaster();
    // Missing target scale
    const [noTargetScale] = projectHandTracesForRevision({
      traces: [pipeTrace()],
      source: CANVAS,
      target: CANVAS,
      raster,
      registration: IDENTITY,
      siteTarget: null,
      targetPageSize: PAGE_PT,
    });
    expect(noTargetScale.status).toBe("review");
    expect(noTargetScale.review).toBe(HAND_TRACE_TRANSFER_SENTENCES.unverifiedScale);

    // Mismatched physical scale (1/100 target vs 1/50 source)
    const site100 = { width: SITE_50.width * 2, height: SITE_50.height * 2 };
    const [scaleMismatch] = projectHandTracesForRevision({
      traces: [pipeTrace()],
      source: CANVAS,
      target: CANVAS,
      raster,
      registration: IDENTITY,
      siteTarget: site100,
      targetPageSize: PAGE_PT,
    });
    expect(scaleMismatch.status).toBe("review");
    expect(scaleMismatch.review).toBe(HAND_TRACE_TRANSFER_SENTENCES.unverifiedScale);

    // Source trace had refused scale
    const [noSourceScale] = projectHandTracesForRevision({
      traces: [pipeTrace({ value: { measure: "length", refused: "Aucune échelle lue." } })],
      source: CANVAS,
      target: CANVAS,
      raster,
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
    });
    expect(noSourceScale.status).toBe("review");
    expect(noSourceScale.review).toBe(HAND_TRACE_TRANSFER_SENTENCES.unverifiedScale);
    expect(handTraceToTransferRow(noSourceScale).quantity).toBeNull();
  });

  it("detects duplicates already present on the target page (reversed lengths & rotated/reversed surfaces)", () => {
    const results = projectHandTracesForRevision({
      traces: [pipeTrace(), roomTrace()],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
      existingTargetTraces: [
        // Reversed direction for length
        {
          id: "f0000000-0000-4000-8000-000000000001",
          itemId: ITEM_PIPE,
          kind: "length",
          points: [
            { x: 0.3, y: 0.2 },
            { x: 0.1, y: 0.2 },
          ],
        },
        // Rotated & reversed winding for surface
        {
          id: "f0000000-0000-4000-8000-000000000002",
          itemId: ITEM_ROOM,
          kind: "surface",
          points: [
            { x: 0.5, y: 0.5 },
            { x: 0.5, y: 0.2 },
            { x: 0.2, y: 0.2 },
            { x: 0.2, y: 0.5 },
          ],
        },
      ],
    });

    expect(results[0]).toMatchObject({
      status: "already_present",
      statusReason: HAND_TRACE_TRANSFER_SENTENCES.alreadyPresent,
      review: null,
    });
    expect(results[1]).toMatchObject({
      status: "already_present",
      statusReason: HAND_TRACE_TRANSFER_SENTENCES.alreadyPresent,
      review: null,
    });
    // Intact duplicates stay green on the PDF overlay
    expect(handTraceToTransferRow(results[0]).review).toBeNull();
  });

  it("keeps transferable traces when another surface of the batch overlaps its poste on the target", () => {
    const shifted = roomTrace().points.map(({ x, y }) => ({ x: x + 0.1, y }));
    const traces = [roomTrace(), pipeTrace(), roomTrace({ id: "other", points: shifted })];
    const project = (existingTargetTraces: HandTraceTransferSource[]) => projectHandTracesForRevision({
      traces, existingTargetTraces, source: CANVAS, target: CANVAS, raster: makeRaster(), registration: IDENTITY,
      siteTarget: SITE_50, targetPageSize: PAGE_PT, enforceTargetTraceScale: true,
      targetHandScale: { from: { x: 0.1, y: 0.1 }, to: { x: 0.3, y: 0.1 }, length: pointsToMetres(200, 50), unit: "m" },
    }).map(({ status }) => status);
    expect(project([])).toEqual(["transferable", "transferable", "review"]);
    expect(project([roomTrace({ id: "kept", points: shifted })])).toEqual(["review", "transferable", "already_present"]);
    expect(project([roomTrace({ id: "kept", points: shifted, itemId: ITEM_PIPE })])).toEqual(["transferable", "transferable", "review"]);
  });

  it("distinguishes nested surfaces from identical outlines in samePlanSurface", () => {
    const outer = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.9, y: 0.9 },
      { x: 0.1, y: 0.9 },
    ];
    const inner = [
      { x: 0.3, y: 0.3 },
      { x: 0.7, y: 0.3 },
      { x: 0.7, y: 0.7 },
      { x: 0.3, y: 0.7 },
    ];
    expect(samePlanSurface(outer, inner, PAGE_PT)).toBe(false);
    expect(samePlanSurface(outer, [outer[2], outer[1], outer[0], outer[3]], PAGE_PT)).toBe(true);
  });

  it("marks intact traces for items already sent on Indice B as frozen", () => {
    const [frozenPipe, openRoom] = projectHandTracesForRevision({
      traces: [pipeTrace(), roomTrace()],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
      sentItemIds: [ITEM_PIPE.toUpperCase()],
    });

    expect(frozenPipe).toMatchObject({
      status: "frozen",
      statusReason: HAND_TRACE_TRANSFER_SENTENCES.frozen,
      review: null,
    });
    expect(handTraceToTransferRow(frozenPipe).review).toBe(HAND_TRACE_TRANSFER_SENTENCES.frozen);
    expect(openRoom.status).toBe("transferable");
  });

  it("refuses projection when source or target image dimensions are non-positive", () => {
    const [result] = projectHandTracesForRevision({
      traces: [pipeTrace()],
      source: { width: 0, height: 800 },
      target: CANVAS,
      raster: makeRaster(),
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
    });

    expect(result).toMatchObject({
      status: "review",
      review: HAND_TRACE_TRANSFER_SENTENCES.outOfFrame,
      projectedPoints: null,
      projectedShape: null,
    });
  });

  it("refuses lengths on a format-only target scale while allowing surfaces or a hand-calibrated target", () => {
    const formatOnlyScale: VectorPageRecord["scale"] = {
      status: "format",
      reason: null,
      denominator: 50,
      cartouche: { denominator: 50, text: "1/50", labelled: true },
      format: { cartouche: "A1", page_mm: [841, 594], matches: true },
      cotes: [],
      calibration: null,
    };

    const [lengthResult, surfaceResult] = projectHandTracesForRevision({
      traces: [pipeTrace(), roomTrace()],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
      targetScale: formatOnlyScale,
      targetHandScale: null,
      enforceTargetTraceScale: true,
    });

    expect(lengthResult.status).toBe("review");
    expect(lengthResult.review).toBe(PLAN_TRACE_SCALE_REFUSALS.format_only);
    expect(surfaceResult.status).toBe("transferable");
    expect(surfaceResult.review).toBeNull();

    // Once Indice B has a matching hand scale (~1/50: 200 pt = 70.5556 mm on paper -> 3.52778 m at 1/50), length is transferable
    const [handCalibratedLength] = projectHandTracesForRevision({
      traces: [pipeTrace()],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: IDENTITY,
      siteTarget: null,
      targetPageSize: PAGE_PT,
      targetScale: formatOnlyScale,
      targetHandScale: {
        from: { x: 0.1, y: 0.1 },
        to: { x: 0.3, y: 0.1 },
        length: pointsToMetres(200, 50),
        unit: "m",
      },
      enforceTargetTraceScale: true,
    });
    expect(handCalibratedLength.status).toBe("transferable");
    expect(handCalibratedLength.review).toBeNull();

    // Unsealed PDF-only preview also refuses lengths on format-only inspected scale
    const [unsealedFormatLength] = projectHandTracesForRevision({
      traces: [pipeTrace()],
      source: CANVAS,
      target: CANVAS,
      raster: makeRaster(),
      registration: IDENTITY,
      siteTarget: SITE_50,
      targetPageSize: PAGE_PT,
      enforceTargetTraceScale: false,
      targetInspectStatus: "format",
    });
    expect(unsealedFormatLength.status).toBe("review");
    expect(unsealedFormatLength.review).toBe(PLAN_TRACE_SCALE_REFUSALS.format_only);
  });
});
