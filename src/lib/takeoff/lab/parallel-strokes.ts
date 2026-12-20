import { drawingTextOverImages } from "@/lib/takeoff/count-mark-labels";
import { isGrey, isNearWhite } from "@/lib/takeoff/vectors/colors";
import {
  MM_PER_POINT, boxContains, distanceToSegment, segmentEntersBox, type Box, type Segment,
} from "@/lib/takeoff/vectors/geometry";
import { readLabelBlocks } from "@/lib/takeoff/vectors/labels";
import { labelLegendBoxes } from "@/lib/takeoff/vectors/legend";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { isRasterExtraction } from "@/lib/takeoff/vectors/pipeline";
import { cartoucheScale } from "@/lib/takeoff/vectors/scale";
import { printedSize } from "@/lib/takeoff/vectors/vocabulary";
import type { LabSideHint } from "./contracts";

// A hint is a pair of straight, coextensive coloured strokes near a compatible label.
// The ink and the gap do not establish network, nominal size or material. Never add
// these lengths to the vector totals or use them to calibrate a drawing.
const CELL = 14; // maximum separation in paper points
const MATCH = 0.035; // compare both ends at the extractor's 0.01 pt precision
type Side = Segment & { length: number; x: number; y: number; group: number; matches: number };

function separation(a: Side, b: Side) {
  if (a.group !== b.group || Math.abs(a.length - b.length) > MATCH) return;
  const dx = (a.x1 - a.x0) / a.length, dy = (a.y1 - a.y0) / a.length;
  const along = (b.x - a.x) * dx + (b.y - a.y) * dy;
  if (Math.abs(along) > MATCH || Math.abs(dx * (b.y1 - b.y0) - dy * (b.x1 - b.x0)) > MATCH) return;
  const gap = Math.abs((b.y - a.y) * dx - (b.x - a.x) * dy);
  if (gap > CELL || gap < 0.4 || gap * 2 > a.length) return;
  return gap;
}

// Index midpoints, keeping a match only when neither stroke has another partner.
// On a dense hatch, drop the supplemental reading instead of returning a prefix.
function pairSides({ extraction: p }: PageModel) {
  const ink = p.groups.map(g => !g.dash && !g.fill && /^#[0-9a-f]{6}$/i.test(g.color) && !isGrey(g.color) && !isNearWhite(g.color));
  const grid = new Map<string, Side[]>();
  const known = new Set<string>();
  const pairs: { a: Side; b: Side; gap: number }[] = [];
  for (const path of p.paths) {
    if (!ink[path.group] || path.closed || path.count !== 2 || path.clipped) continue;
    const i = path.start * 2;
    const x0 = p.points[i], y0 = p.points[i + 1], x1 = p.points[i + 2], y1 = p.points[i + 3];
    if (Math.min(x0, x1, y0, y1) < 0 || Math.max(x0, x1) > p.width || Math.max(y0, y1) > p.height) continue;
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (length < 5) continue;
    const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    const key = x0 < x1 || (x0 === x1 && y0 < y1) ? [path.group, x0, y0, x1, y1].join() : [path.group, x1, y1, x0, y0].join();
    if (known.has(key)) continue;
    if (known.size === 30_000) return null;
    known.add(key);
    const a = { x0, y0, x1, y1, x, y, group: path.group, length, matches: 0 };
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
    for (let u = gx - 1; u <= gx + 1; u++) for (let v = gy - 1; v <= gy + 1; v++) {
      const cell = grid.get(u + ":" + v);
      if (!cell) continue;
      for (const b of cell) {
        const gap = separation(a, b);
        if (!gap) continue;
        if (++b.matches === 1 && a.matches === 0) pairs.push({ a, b, gap });
        a.matches++;
      }
    }
    const cell = grid.get(gx + ":" + gy) ?? [];
    if (cell.length >= 128) return null;
    cell.push(a);
    grid.set(gx + ":" + gy, cell);
  }
  return pairs.filter(({ a, b }) => a.matches === 1 && b.matches === 1);
}

export function pairedStrokeHints(model: PageModel, excluded: Box[]): LabSideHint[] | null {
  const { extraction: p } = model;
  if (!p.paths.length || p.layers.some(l => !l.visible) || (isRasterExtraction(p) && !drawingTextOverImages(p))) return [];
  if (p.texts.length > 30_000 || excluded.length > 200) return null;
  const { scale, multipleScales } = cartoucheScale(p.texts);
  if (!scale?.labelled || multipleScales) return [];
  const boxes = [...excluded, ...labelLegendBoxes(model)];
  if (boxes.length > 200) return null;
  const labels = readLabelBlocks(p.texts).filter(({ label, centre }) => label.network && label.dn
    && !boxes.some(box => boxContains(box, centre)));
  if (!labels.length) return [];
  if (labels.length > 2000) return null;
  const pairs = pairSides(model);
  if (!pairs || pairs.length * labels.length > 2_000_000) return null;
  const groups = new Map<string, LabSideHint>();
  const axes = new Set<string>();
  const crosses = (r: Side) => boxes.some(box => segmentEntersBox(r.x0, r.y0, r.x1, r.y1, box));
  for (const { a, b, gap } of pairs.sort((u, v) => v.a.length - u.a.length)) {
    if (crosses(a) || crosses(b)) continue;
    const width = gap * MM_PER_POINT * scale.denominator;
    const radius = Math.min(1, MATCH * MM_PER_POINT * scale.denominator);
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    const aligned = (a.x1 - a.x0) * (b.x1 - b.x0) + (a.y1 - a.y0) * (b.y1 - b.y0) > 0;
    const axisLine = {
      x0: (a.x0 + (aligned ? b.x0 : b.x1)) / 2, y0: (a.y0 + (aligned ? b.y0 : b.y1)) / 2,
      x1: (a.x1 + (aligned ? b.x1 : b.x0)) / 2, y1: (a.y1 + (aligned ? b.y1 : b.y0)) / 2,
    };
    const near = labels.filter(l => Math.abs((l.label.dn ?? 0) - width) <= radius
      && distanceToSegment(l.centre, axisLine) <= Math.min(140, 20 * l.height));
    const source = near[0]?.label;
    if (!source?.dn || near.some(l => l.label.dn !== source.dn || l.label.notation !== source.notation)) continue;
    const size = printedSize(source.dn, source.notation);
    const color = p.groups[a.group].color;
    const { x0, y0, x1, y1 } = axisLine;
    const sign = x0 < x1 || (x0 === x1 && y0 < y1) ? 1 : -1;
    const axis = [x, y, sign * (x1 - x0), sign * (y1 - y0)].map(v => v.toFixed(2)).join();
    if (axes.has(axis)) continue;
    axes.add(axis);
    const key = [color, size].join();
    const g = groups.get(key) ?? { color, nearby_size: size, pairs: 0, paper_mm: 0,
      x_pct: Math.round(1000 * x / p.width) / 10, y_pct: Math.round(1000 * y / p.height) / 10 };
    g.paper_mm += (a.length + b.length) / 2 * MM_PER_POINT;
    g.pairs++;
    groups.set(key, g);
  }
  // An isolated pair can be a fitting, a joint or an equipment detail.
  return [...groups.values()].filter(g => g.pairs > 1).map(g => ({ ...g, paper_mm: Math.round(g.paper_mm * 100) / 100 }))
    .sort((a, b) => b.paper_mm - a.paper_mm);
}
