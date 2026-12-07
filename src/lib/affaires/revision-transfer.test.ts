import { preservesPhysicalScale } from "./revision-transfer";
import { expect, it } from "vitest";
import { IDENTITY } from "../cad/geometry";
import type { XY } from "../takeoff/measurement-shapes";
import { changedRegion, matchesRevisionQuantity, projectRevisionShape, revisionGeometryPage } from "./revision-transfer";
import { revisionContribution } from "./intake-revision-contribution";

it("carries a linked net contribution using its actual geometry, sheet, source hash and current quantity", () => {
  const geometryId = "72000000-0000-4000-8000-000000000001";
  const pageId = "72000000-0000-4000-8000-000000000002";
  const hash = "a".repeat(64);
  const binding = { geometry_id: geometryId, page_id: pageId, source_hash: hash };
  const item = { job_id: "job", source_page: 1, is_excluded: false, quantity: 94, unit: "m2", quantity_entry_category: null, binding };
  const observation = { page: 1, job_id: "job", vector_item_id: null, takeoff_item_id: "model-line", quantity: 100, unit: "m²", item };
  const net = revisionContribution(observation);
  expect(net).toMatchObject({ geometryId, quantity: 94, unit: "m2", binding: { pageId, sourceHash: hash } });
  const page = { id: pageId, source_sha256: hash, items: [{ takeoff_item_id: geometryId }] };
  expect(revisionGeometryPage([{ ...page, id: "other-reading" }, page], net)).toBe(page);
  expect(revisionGeometryPage([{ ...page, source_sha256: "b".repeat(64) }], net)).toBeUndefined();
  expect(matchesRevisionQuantity(net, 94)).toBe(true);
  expect(matchesRevisionQuantity(net, 94.001)).toBe(false);
  for (const change of [{ is_excluded: true }, { source_page: 2 }, { job_id: "other-job" }, { binding: { previous: binding } }, { quantity_entry_category: "correction" }]) {
    expect(revisionContribution({ ...observation, item: { ...item, ...change } }).geometryId).toBeNull();
  }
  expect(revisionContribution({ ...observation, item: null }).geometryId).toBeNull();
  expect(revisionContribution({ ...observation, vector_item_id: geometryId, item: { ...item, binding: null } }))
    .toEqual({ page: 1, geometryId, quantity: 100, unit: "m²" });
});

it("reports an unchanged pipe, sends changed rooms and off-sheet traces to review, honors room openings", () => {
  const raster = { width: 100, height: 100, changes: new Uint8Array(10000), older: IDENTITY };
  raster.changes[5050] = 1;
  const changed = changedRegion(raster);
  const square = (a: number, b: number): XY[] => [
    [a, a],
    [b, a],
    [b, b],
    [a, b],
    [a, a],
  ];
  const classify = (rings: XY[][]) =>
    projectRevisionShape({ lines: [], polygons: [rings] }, raster, raster, raster, IDENTITY, changed);
  expect(classify([square(0.1, 0.9)]).review).toContain("Modification");
  expect(classify([square(0.1, 0.9), square(0.4, 0.6)]).review).toBeNull();
  const pipe = {
    lines: [
      [
        [0.1, 0.1],
        [0.2, 0.1],
      ],
    ] as XY[][],
    polygons: [],
  };
  expect(projectRevisionShape(pipe, raster, raster, raster, IDENTITY, changed).review).toBeNull();
  expect(projectRevisionShape(pipe, raster, raster, raster, [1, 0, 0, 1, 100, 0], changed).review).toContain(
    "hors",
  );
});

it("requires the same physical dimensions after pixel registration", () => {
  const canvas = { width: 800, height: 500 },
    site = { width: 16, height: 10 };
  expect(preservesPhysicalScale(canvas, canvas, site, site, [1, 0, 0, 1, 18, 0])).toBe(true);
  expect(preservesPhysicalScale(canvas, canvas, site, { width: 32, height: 20 }, [1, 0, 0, 1, 0, 0])).toBe(
    false,
  );
  expect(preservesPhysicalScale(canvas, canvas, site, site, [2, 0, 0, 2, 0, 0])).toBe(false);
});
