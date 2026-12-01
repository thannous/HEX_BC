import { z } from "zod";

import { buildingPerimeter } from "@/lib/takeoff/rules/coverage-perimeter";
import { PageAnchorsSchema, REGISTRATION, registerPages, type PageAnchors } from "@/lib/takeoff/rules/registration";
import { perimeterOf, ZONE_OVERLAP, type Perimeter } from "@/lib/takeoff/rules/zone-overlap";
import { detailScaleReasonSchema } from "@/lib/takeoff/review-context-contracts";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";

const scaleSchema = z.object({ denominator: z.number().finite().positive().nullable(), reason: z.string().nullable() });
// At most 66 scale trials on the sample, then one confirmation with all labels.
const MAX_SPATIAL_ANCHORS = 12;

export type DetailScalePage = {
  id: string;
  job_id: string;
  plan_file_id: string | null;
  source_file_name: string | null;
  source_page: number;
  level: string | null;
  scale: unknown;
  rule_anchors: unknown;
};

export function hasOverviewDrawing(page: DetailScalePage) {
  const scale = scaleSchema.safeParse(page.scale);
  const anchors = PageAnchorsSchema.safeParse(page.rule_anchors);
  return Boolean(page.source_file_name && scale.data?.denominator
    && anchors.success && anchors.data.lines.length >= REGISTRATION.minLines);
}

function drawingBounds(lines: PageAnchors["lines"]): Perimeter[] {
  const outline = buildingPerimeter(lines);
  if (outline) return outline;
  const bounds = perimeterOf(lines);
  return bounds ? [bounds] : [];
}

function onDrawing(x: number, y: number, bounds: readonly Perimeter[], margin: number) {
  return bounds.some(([left, top, right, bottom]) =>
    x >= left - margin && x <= right + margin && y >= top - margin && y <= bottom + margin);
}

type SharedAnchor = { text: string; x: number; y: number; at: { x: number; y: number } };

/** Spread proposals across the drawing so a dense group does not fill the budget. */
function spatialAnchors(common: SharedAnchor[]) {
  if (common.length <= MAX_SPATIAL_ANCHORS) return common;
  common.sort((left, right) => left.x - right.x || left.y - right.y);
  const selected: SharedAnchor[] = [];
  const distances = new Float64Array(common.length).fill(Infinity);
  let next = 0;
  for (let count = 0; count < MAX_SPATIAL_ANCHORS; count++) {
    const anchor = common[next];
    selected.push(anchor);
    distances[next] = -1;
    let farthest = -1;
    for (const [index, { x, y }] of common.entries()) {
      distances[index] = Math.min(distances[index], Math.hypot(x - anchor.x, y - anchor.y));
      if (distances[index] > farthest) {
        farthest = distances[index];
        next = index;
      }
    }
  }
  return selected;
}

/** Place the detail's building footprint in the overview's page metres.
 * Two shared text positions suggest a uniform enlargement.
 * The existing registration verifies the proposal on walls and on text printed on those walls.
 * The overview's denominator only undoes the unit conversion of its stored anchors. */
function detailFootprint(overview: PageAnchors, detail: PageAnchors, metresPerPoint: number): Perimeter[] | null {
  if (overview.lines.length < REGISTRATION.minLines || detail.lines.length < REGISTRATION.minLines) return null;
  const maxFactor = metresPerPoint / ZONE_OVERLAP.enlargedRatio;
  const margin = REGISTRATION.buildingMargin_m;
  const overviewBounds = drawingBounds(overview.lines);
  const detailBounds = drawingBounds(detail.lines);
  const positions = new Map(detail.texts.filter(([, x, y]) => onDrawing(x, y, detailBounds, margin / maxFactor))
    .map(([text, x, y]) => [text, { x, y }]));
  const common = spatialAnchors(overview.texts.flatMap(([text, x, y]) => {
    const at = positions.get(text);
    return at && onDrawing(x, y, overviewBounds, margin) ? [{ text, x, y, at }] : [];
  }));
  const sample: PageAnchors = { ...overview, texts: common.map(({ text, x, y }) => [text, x, y]) };
  const tried = new Set<string>();
  for (const [index, first] of common.entries()) {
    for (const second of common.slice(index + 1)) {
      const dx = second.at.x - first.at.x;
      const dy = second.at.y - first.at.y;
      const x = second.x - first.x;
      const y = second.y - first.y;
      if (Math.hypot(x, y) < REGISTRATION.minLineLength_m) continue;
      const factor = (dx * x + dy * y) / (dx * dx + dy * dy);
      if (!(factor > 0 && factor <= maxFactor)
        || Math.hypot(dx * factor - x, dy * factor - y) > REGISTRATION.lineTolerance_m) continue;
      const key = factor.toPrecision(4);
      if (tried.has(key)) continue;
      tried.add(key);
      const projected: PageAnchors = {
        version: detail.version,
        texts: common.map(({ text, at }) => [text, at.x * factor, at.y * factor]),
        lines: detail.lines.map(([x0, y0, x1, y1]) => [x0 * factor, y0 * factor, x1 * factor, y1 * factor]),
      };
      if (registerPages(sample, projected).status !== "registered") continue;
      // Check for competing translations from all stored labels before accepting the scale.
      const registration = registerPages(overview, {
        ...projected, texts: detail.texts.map(([text, tx, ty]) => [text, tx * factor, ty * factor]),
      });
      if (registration.status !== "registered") return null;
      const footprint = buildingPerimeter(projected.lines);
      const { dx: tx, dy: ty, matched_bounds: bounds } = registration;
      if (footprint) return footprint.map(([left, top, right, bottom]) => [left + tx, top + ty, right + tx, bottom + ty]);
      // With an open outline, only the space spanned by the corroborated building strokes is usable.
      if (bounds && bounds[0] < bounds[2] && bounds[1] < bounds[3]) return [bounds];
      return null;
    }
  }
  return null;
}

const paperSchema = z.object({ paper: PageAnchorsSchema });

function sameSheet(left: DetailScalePage, right: DetailScalePage) {
  return left.source_page === right.source_page && (left.plan_file_id !== null
    ? left.plan_file_id === right.plan_file_id
    : right.plan_file_id === null && left.job_id === right.job_id);
}

/** Only vector pages persisted by the worker can establish a link here. */
export function detailScaleMatches(jobId: string, pages: readonly DetailScalePage[]) {
  const details = pages.flatMap(page => {
    const scale = scaleSchema.safeParse(page.scale);
    const reason = detailScaleReasonSchema.safeParse(scale.data?.reason);
    const anchors = paperSchema.safeParse(page.rule_anchors);
    return scale.data?.denominator === null && reason.success && anchors.success && page.source_file_name && page.level
      ? [{ ...page, fileName: page.source_file_name, reason: reason.data, anchors: anchors.data.paper }] : [];
  });
  if (details.length === 0) return [];

  return pages.flatMap(page => {
    if (page.job_id !== jobId || !page.level || !page.source_file_name) return [];
    const denominator = scaleSchema.safeParse(page.scale).data?.denominator;
    const anchors = PageAnchorsSchema.safeParse(page.rule_anchors);
    if (!denominator || !anchors.success) return [];
    const metrePerPoint = pointsToMetres(1, denominator);
    const sheets = details.flatMap(detail => {
      if (detail.level !== page.level || sameSheet(page, detail)) return [];
      const footprint = detailFootprint(anchors.data, detail.anchors, metrePerPoint);
      return footprint ? [{ file_name: detail.fileName, page: detail.source_page, reason: detail.reason, footprint }] : [];
    })
      .sort((left, right) => left.file_name.localeCompare(right.file_name, "fr") || left.page - right.page || left.reason.localeCompare(right.reason));
    return sheets.length ? [{
      vectorPageId: page.id,
      overview: { plan_file_id: page.plan_file_id, file_name: page.source_file_name, page: page.source_page },
      details: sheets,
    }] : [];
  });
}
