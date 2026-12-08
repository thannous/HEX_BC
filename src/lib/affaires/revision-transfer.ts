import type { Affine } from "../cad/geometry";
import { mapShape, type MeasurementShape, type XY } from "../takeoff/measurement-shapes";
import type { ImageSize } from "./plan-revision-overlay";
import type { RevisionContribution } from "./intake-revision-contribution";

/** Multiple readings can refer to the same numbered sheet. A bound net surface belongs to one reading. */
export function revisionGeometryPage<T extends { id: string; source_sha256?: string; items: readonly { takeoff_item_id: string }[] }>(
  pages: readonly T[], { geometryId, binding }: RevisionContribution,
) {
  return pages.find((page) => (!binding || (page.id === binding.pageId &&
    (!binding.sourceHash || page.source_sha256 === binding.sourceHash))) &&
    page.items.some((item) => item.takeoff_item_id === geometryId));
}

export function matchesRevisionQuantity(entry: RevisionContribution, measured: number | null) {
  if (entry.quantity === null || measured === null) return false;
  return entry.binding
    ? Math.round(entry.quantity * 1000) === Math.round(measured * 1000)
    : Math.abs(measured - entry.quantity) <= 0.011;
}

export type RevisionRaster = ImageSize & { changes: Uint8Array; older: Affine };
export type TransferRow = {
  itemId: string;
  answerId: string;
  label: string;
  quantity: number | null;
  unit: string | null;
  geometryId: string | null;
  shape: MeasurementShape | null;
  review: string | null;
  sourceKind?: "vector" | "hand_trace";
  traceId?: string;
};
export type TransferRecord = {
  schema: 1;
  source: { documentId: string; page: number; sha256: string };
  target: { documentId: string; page: number; sha256: string };
  alignment: Affine;
  comparison_px: [number, number];
  rows: TransferRow[];
};

/** Convert both axes of the pixel registration into site metres before retaining any quantity. */
export function preservesPhysicalScale(
  source: ImageSize,
  target: ImageSize,
  siteSource: ImageSize,
  siteTarget: ImageSize,
  registration: Affine,
) {
  const [a, b, c, d] = registration;
  const x = target.width > 0 ? siteTarget.width / target.width : 0,
    y = target.height > 0 ? siteTarget.height / target.height : 0;
  const u = [(a * x * source.width) / siteSource.width, (b * y * source.width) / siteSource.width],
    v = [(c * x * source.height) / siteSource.height, (d * y * source.height) / siteSource.height];
  return (
    Math.abs(Math.hypot(...u) - 1) <= 0.005 &&
    Math.abs(Math.hypot(...v) - 1) <= 0.005 &&
    Math.abs(u[0] * v[1] - u[1] * v[0] - 1) <= 0.01
  );
}
const apply = ([a, b, c, d, e, f]: Affine, [x, y]: XY): XY => [a * x + c * y + e, b * x + d * y + f];
const paths = (shape: MeasurementShape) => [...shape.lines, ...shape.polygons.flat()];

/** Per-row prefix sums make checking a filled room independent of its area and include holes by even/odd crossing. */
export function changedRegion({ width, height, changes }: RevisionRaster) {
  const stride = width + 1,
    sums = new Uint32Array(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) sums[row + x + 1] = sums[row + x] + changes[y * width + x];
  }
  function changed(y: number, x0: number, x1: number) {
    if (y < 0 || y >= height) return false;
    const left = Math.max(0, Math.min(width, Math.floor(x0) - 1));
    const right = Math.max(0, Math.min(width, Math.ceil(x1) + 2));
    return sums[y * stride + right] !== sums[y * stride + left];
  }
  return (shape: MeasurementShape) => {
    for (const line of paths(shape)) {
      for (let i = 1; i < line.length; i++) {
        const [x, y] = line[i - 1],
          [u, v] = line[i];
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x - u), Math.abs(y - v))));
        for (let k = 0; k <= steps; k++) {
          const xx = x + ((u - x) * k) / steps,
            yy = Math.floor(y + ((v - y) * k) / steps);
          if (changed(yy, xx, xx) || changed(yy - 1, xx, xx) || changed(yy + 1, xx, xx)) return true;
        }
      }
    }
    for (const polygon of shape.polygons) {
      let minY = height,
        maxY = -1;
      for (const ring of polygon)
        for (const [, y] of ring) {
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      const first = Math.max(0, Math.floor(minY)),
        last = Math.min(height - 1, Math.ceil(maxY));
      for (let y = first; y <= last; y++) {
        const crosses: number[] = [];
        for (const ring of polygon)
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [a, b] = ring[j],
              [c, d] = ring[i];
            if (b > y + 0.5 !== d > y + 0.5) crosses.push(a + ((c - a) * (y + 0.5 - b)) / (d - b));
          }
        crosses.sort((a, b) => a - b);
        for (let i = 0; i + 1 < crosses.length; i += 2)
          if (changed(y, crosses[i], crosses[i + 1])) return true;
      }
    }
    return false;
  };
}

export function projectRevisionShape(
  shape: MeasurementShape,
  source: ImageSize,
  target: ImageSize,
  raster: RevisionRaster,
  registration: Affine,
  intersects: (s: MeasurementShape) => boolean,
) {
  const from = (p: XY): XY => [p[0] * source.width, p[1] * source.height];
  const mapped = mapShape(shape, (p) => {
    const [x, y] = apply(registration, from(p));
    return [x / target.width, y / target.height];
  });
  if (paths(mapped).some((line) => line.some(([x, y]) => x < 0 || y < 0 || x > 1 || y > 1))) {
    return { shape: mapped, review: "Tracé hors du nouveau cadre." };
  }
  const differs = intersects(mapShape(shape, (p) => apply(raster.older, from(p))));
  return { shape: mapped, review: differs ? "Modification sur le tracé ou dans la zone." : null };
}
