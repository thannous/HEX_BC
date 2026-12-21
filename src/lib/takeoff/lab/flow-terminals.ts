import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { isGrey, isNearWhite, parseHexColor } from "@/lib/takeoff/vectors/colors";
import { distance, type Point } from "@/lib/takeoff/vectors/geometry";

// A grille next to an arrow is not a pipe connection. Look for an actual coloured
// ring or a cross centred on the shaft end, including circles exported as short arcs.
type Ink = { h: number; v: number; rings: Map<number, number> };
const CELL = 10;
const key = (x: number, y: number) => Math.floor(x / CELL) + ":" + Math.floor(y / CELL);

function mark(ink: Ink, c: Point, a: Point, b: Point) {
  const x = a.x - c.x, y = a.y - c.y, xx = b.x - c.x, yy = b.y - c.y;
  if (Math.hypot(x - xx, y - yy) < 0.04) return;
  if (Math.abs(x - xx) < 0.05 && Math.abs(x) < 0.65 && Math.min(Math.abs(y), Math.abs(yy)) < 0.75) {
    if (Math.min(y, yy) < -0.85) ink.v |= 1;
    if (Math.max(y, yy) > 0.85) ink.v |= 2;
  }
  if (Math.abs(y - yy) < 0.05 && Math.abs(y) < 0.65 && Math.min(Math.abs(x), Math.abs(xx)) < 0.75) {
    if (Math.min(x, xx) < -0.85) ink.h |= 1;
    if (Math.max(x, xx) > 0.85) ink.h |= 2;
  }
  const r = distance(a, c), s = distance(b, c);
  if (r < 0.35 || r > CELL || Math.abs(s - r) > 0.16 || distance(a, b) > r * 1.15) return;
  const radius = Math.round((r + s) * 4);
  const sector = (u: number, v: number) => 1 << (Math.round(Math.atan2(v, u) * 6 / Math.PI) + 12) % 12;
  ink.rings.set(radius, (ink.rings.get(radius) ?? 0) | sector(x, y) | sector(xx, yy));
}

function terminalColor(colors: Map<string, Ink>) {
  const eligible: string[] = [];
  for (const [color, ink] of colors) {
    // Require coverage around the centre, not just seven points on a semicircle.
    const ring = Array.from(ink.rings).some(([radius, mask]) => {
      if (mask.toString(2).replaceAll("0", "").length < 7) return false;
      // The shaft may land slightly off centre. Confirm the missing sectors within 0.25 pt.
      let coverage = mask;
      for (let k = radius - 2; k <= radius + 2; k++) coverage |= ink.rings.get(k) ?? 0;
      const sectors = coverage.toString(2).padStart(12, "0");
      return !(sectors + sectors).includes("000");
    });
    if (ring || (ink.h === 3 && ink.v === 3 && ink.rings.size > 0)) eligible.push(color);
  }
  // Prefer the saturated stroke of a family of overprinted tints. Distinct hues are ambiguous.
  function hue(color: string) {
    const rgb = parseHexColor(color)!;
    const values = [rgb.r, rgb.g, rgb.b];
    const min = Math.min(...values), span = Math.max(...values) - min;
    return { span, normalized: values.map(v => (v - min) / span) };
  }
  eligible.sort((a, b) => hue(b).span - hue(a).span || a.localeCompare(b));
  if (!eligible.length) return null;
  const strongest = hue(eligible[0]);
  return eligible.some(color => hue(color).normalized.some((v, i) => Math.abs(v - strongest.normalized[i]) > 0.08)) ? null : eligible[0];
}

export function terminalColors(p: VectorPageExtraction, sites: Point[]) {
  if (!sites.length) return [];
  const cells = new Map<string, number[]>();
  sites.forEach(({ x, y }, i) => {
    for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
      const k = key(x + u * CELL, y + v * CELL);
      const indices = cells.get(k) ?? [];
      indices.push(i);
      cells.set(k, indices);
    }
  });
  const result = sites.map(() => new Map<string, Ink>());
  const colors = p.groups.map(g => !g.dash && !g.fill && parseHexColor(g.color) && !isGrey(g.color) && !isNearWhite(g.color) ? g.color : null);
  let budget = 1_000_000;
  for (const path of p.paths) {
    const color = colors[path.group];
    if (!color || path.clipped) continue;
    for (let j = 1; j < path.count; j++) {
      const k = (path.start + j - 1) * 2;
      const x = p.points[k], y = p.points[k + 1];
      const indices = cells.get(key(x, y));
      if (!indices) continue;
      for (const index of indices) {
        if (--budget < 0) return null;
        const c = sites[index];
        const a = { x, y }, b = { x: p.points[k + 2], y: p.points[k + 3] };
        if (distance(a, c) > CELL || distance(b, c) > CELL) continue;
        const ink = result[index].get(color) ?? { h: 0, v: 0, rings: new Map<number, number>() };
        result[index].set(color, ink);
        mark(ink, c, a, b);
      }
    }
  }
  return result.map(terminalColor);
}
