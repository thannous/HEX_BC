import { isGrey, isNearWhite, parseHexColor } from "@/lib/takeoff/vectors/colors";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { distance, type Point } from "@/lib/takeoff/vectors/geometry";

type Side = { end: Point; length: number };
type Head = { group: number; tip: Point; base: Point; height: number };
export type FlowArrow = { joint: Point; end: Point; inbound: boolean; group: number };

// Paper points. Assemble a CAD triangle even if the exporter split its base at the shaft.
// Both edges must meet at a sharp tip. A missing edge is never inferred.
const EPS = 0.045;
const CELL = 14;
const bucket = (x: number, y: number) => Math.floor(x / CELL) + ":" + Math.floor(y / CELL);

function heads(p: VectorPageExtraction, visible: boolean[]) {
  // Index the short edges by vertex rather than assuming PDF paint order.
  const vertices = new Map<string, { point: Point; group: number; sides: Side[] }>();
  const keyOf = (g: number, pt: Point) => g + ":" + pt.x + ":" + pt.y;
  function link(group: number, point: Point, end: Point, length: number) {
    const key = keyOf(group, point);
    const vertex = vertices.get(key) ?? { point, group, sides: [] };
    if (vertex.sides.some(s => s.end.x === end.x && s.end.y === end.y)) return true;
    if (vertex.sides.length >= 24) return false;
    vertex.sides.push({ end, length });
    vertices.set(key, vertex);
    return vertices.size <= 220_000;
  }
  for (const path of p.paths) {
    if (!visible[path.group] || path.clipped || path.count > 5 || path.count < 2) continue;
    for (let j = 1; j < path.count + Number(path.closed); j++) {
      const i = 2 * (path.start + j - 1), k = j === path.count ? 2 * path.start : i + 2;
      const dx = p.points[i] - p.points[k], dy = p.points[i + 1] - p.points[k + 1];
      const sq = dx * dx + dy * dy;
      if (sq < 0.16 || sq > CELL * CELL) continue;
      const a = { x: p.points[i], y: p.points[i + 1] }, b = { x: p.points[k], y: p.points[k + 1] };
      const length = Math.sqrt(sq);
      if (!link(path.group, a, b, length) || !link(path.group, b, a, length)) return null;
    }
  }
  const map = new Map<string, Head[]>();
  let count = 0, budget = 1_000_000;
  for (const { point: tip, group, sides } of vertices.values()) {
    for (let i = 0; i < sides.length; i++) for (let j = 0; j < i; j++) {
      if (--budget < 0) return null;
      const u = sides[i], v = sides[j];
      const length = Math.max(u.length, v.length);
      if (Math.abs(u.length - v.length) > 0.04 * length || length < 2) continue;
      const a = u.end, b = v.end;
      const width = distance(a, b);
      if (width < length * 0.30 || width > length * 0.66) continue;
      const base = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const joins = (x: Point, y: Point) => vertices.get(keyOf(group, x))?.sides.some(s => distance(s.end, y) < EPS);
      if (!joins(a, b) && !(joins(a, base) && joins(b, base))) continue;
      const key = bucket(base.x, base.y);
      const cell = map.get(key) ?? [];
      if (++count > 3000 || cell.length >= 48) return null;
      cell.push({ tip, base, group, height: distance(tip, base) });
      map.set(key, cell);
    }
  }
  return map;
}

function readShaft(h: Head, joint: Point, end: Point): FlowArrow | undefined {
  const length = distance(joint, end);
  if (length < 1.2 * h.height || length > 10 * h.height) return;
  const dx = (end.x - joint.x) / length, dy = (end.y - joint.y) / length;
  if (Math.abs(dy) < 0.36 || Math.abs(dx) < 0.2) return; // the flow legend uses diagonal arrows
  const ux = h.tip.x - h.base.x, uy = h.tip.y - h.base.y;
  if (Math.abs(ux * dy - uy * dx) > 0.065 * h.height) return;
  const inbound = ux * dx + uy * dy < 0;
  const target = inbound ? h.tip : h.base;
  if (distance(target, end) > 0.29 * h.height
    || Math.abs((target.x - end.x) * dy - (target.y - end.y) * dx) > 0.09 * h.height) return;
  return { group: h.group, joint, end, inbound };
}

/** A leader is still just an arrow. The flow reader must also identify a terminal symbol and a legend. */
export function flowArrows(p: VectorPageExtraction): FlowArrow[] | null {
  const visible = p.groups.map(g => {
    const ink = parseHexColor(g.color);
    if (!ink || g.dash || g.fill) return false;
    return ink.r + ink.g + ink.b === 0 || (!isGrey(g.color) && !isNearWhite(g.color));
  });
  const map = heads(p, visible);
  if (!map?.size) return map ? [] : null;
  const arrows: FlowArrow[] = [];
  let budget = 1_000_000;
  for (const path of p.paths) {
    if (!visible[path.group] || path.clipped || path.closed || path.count !== 2) continue;
    const i = 2 * path.start;
    const dx = p.points[i] - p.points[i + 2], dy = p.points[i + 1] - p.points[i + 3];
    if (Math.abs(dx) < 1 || Math.abs(dy) < 1 || dx * dx + dy * dy > 140 ** 2) continue;
    for (const reverse of [0, 2]) {
      const joint = { x: p.points[i + reverse], y: p.points[i + 1 + reverse] };
      const end = { x: p.points[i + 2 - reverse], y: p.points[i + 3 - reverse] };
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
        const candidates = map.get(bucket(end.x + x * CELL, end.y + y * CELL));
        if (!candidates) continue;
        for (const h of candidates) {
          if (--budget < 0) return null;
          if (h.group !== path.group) continue;
          const arrow = readShaft(h, joint, end);
          if (!arrow) continue;
          if (arrows.length >= 2000) return null;
          arrows.push(arrow);
        }
      }
    }
  }
  return arrows;
}
