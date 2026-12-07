import { CAD_PATH_COMPOUND, cadOpenGates, type CadDrawing } from "./model";
import type { XY } from "../takeoff/measurement-shapes";
import { pointInRing } from "../takeoff/vectors/geometry";

export const WALL_TYPES = [
  "mur",
  "cloison",
  "retombée",
  "comptoir",
  "panneau de chambre froide",
  "à revoir",
] as const;
export type WallType = (typeof WALL_TYPES)[number];
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function wallType(label: string): WallType {
  const text = fold(label);
  if (/chambre[ _-]*froide|cold[ _-]*(room|panel)/.test(text)) return "panneau de chambre froide";
  if (/retombe|soffit|bulkhead/.test(text)) return "retombée";
  if (/comptoir|counter/.test(text)) return "comptoir";
  if (/cloison|partition/.test(text)) return "cloison";
  if (/(?:^|[^a-z])(?:mur|murs|wall|walls|voile)(?:[^a-z]|$)/.test(text)) return "mur";
  return "à revoir";
}
type Hatch = { id: number; key: string; label: string; rings: XY[][]; swatch: boolean; guess: WallType };
const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mid = (a: XY, b: XY): XY => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
export function drawingHatches(d: CadDrawing, shown: boolean[], metres: number): Hatch[] {
  const gates = cadOpenGates(d, (i) => shown[i] ?? d.layers[i].visible),
    visible = (layer: number, gate: number) =>
      (shown[layer] ?? d.layers[layer].visible) && (gate < 0 || gates[gate] === 1);
  const texts = d.texts.filter((t) => visible(t.layer, t.gate)),
    legends = texts.filter((t) => /\b(?:legende|legend)\b/.test(fold(t.text)));
  const labels = texts.filter(
    (t) =>
      wallType(t.text) !== "à revoir" &&
      legends.some((l) => Math.hypot(t.x - l.x, t.y - l.y) < 50 * Math.max(t.height, l.height)),
  );
  const hatches: Hatch[] = [],
    guesses = new Map<string, Set<WallType>>(),
    p = d.paths;
  for (let i = 0; i < p.count; i++) {
    const pattern = d.hatchPatterns?.[i];
    if (!pattern || p.flags[i] & CAD_PATH_COMPOUND || !visible(p.layer[i], p.gate[i])) continue;
    if (hatches.length >= 2500)
      throw new Error("Masquez des calques pour contrôler au plus 2 500 hachures à la fois.");
    const start = i,
      layer = d.layers[p.layer[i]].name,
      key = [pattern, p.color[i]].join("/"),
      rings: XY[][] = [];
    do {
      const ring: XY[] = [];
      for (let j = p.start[i]; j < p.start[i] + p.size[i]; j++)
        ring.push([d.points[j * 2] * metres, d.points[j * 2 + 1] * metres]);
      rings.push(ring);
      if (i + 1 >= p.count || !(p.flags[i + 1] & CAD_PATH_COMPOUND)) break;
      i++;
    } while (true);
    if (rings[0].length < 3) continue;
    const centre: XY = [0, 0];
    for (const [x, y] of rings[0]) {
      centre[0] += x / rings[0].length;
      centre[1] += y / rings[0].length;
    }
    const nearby = labels.filter(
      (t) =>
        Math.abs(t.y - centre[1] / metres) < 2.5 * t.height &&
        t.x >= centre[0] / metres &&
        t.x - centre[0] / metres <= 15 * t.height,
    );
    for (const text of nearby) {
      const values = guesses.get(key) ?? new Set();
      values.add(wallType(text.text));
      guesses.set(key, values);
    }
    hatches.push({
      id: start,
      key: layer + "/" + key,
      label: layer + " · " + pattern,
      rings,
      swatch: nearby.length > 0,
      guess: wallType(layer),
    });
  }
  for (const hatch of hatches) {
    const key = hatch.key.slice(hatch.key.indexOf("/") + 1),
      options = guesses.get(key);
    if (options) hatch.guess = options.size === 1 ? [...options][0] : "à revoir";
  }
  return hatches;
}

function wallAxis(points: XY[]): [XY, XY] | null {
  const ring = points.slice();
  if (ring.length > 1 && dist(ring[0], ring.at(-1)!) < 1e-7) ring.pop();
  if (ring.length !== 4) return null;
  const [a, b, c, d] = ring,
    ab = dist(a, b),
    bc = dist(b, c);
  if (
    !ab ||
    !bc ||
    Math.max(ab, bc) < 2 * Math.min(ab, bc) ||
    Math.abs(ab - dist(c, d)) > ab * 0.015 ||
    Math.abs(bc - dist(d, a)) > bc * 0.015 ||
    Math.abs((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) > 0.02 * ab * bc
  )
    return null;
  return ab > bc ? [mid(a, d), mid(b, c)] : [mid(a, b), mid(d, c)];
}

/** Split the wall axis at every boundary, then measure the union of covered intervals exactly once. */
export function netWallLength(
  [a, b]: [XY, XY],
  obstacles: XY[][][],
): { gross: number; deduction: number; net: number } {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    gross = dist(a, b),
    intervals: [number, number][] = [];
  for (const rings of obstacles) {
    const crossings = [0, 1];
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i],
          q = ring[(i + 1) % ring.length],
          ex = q[0] - p[0],
          ey = q[1] - p[1],
          det = dx * ey - dy * ex;
        if (Math.abs(det) < 1e-12) continue;
        const x = p[0] - a[0],
          y = p[1] - a[1],
          t = (x * ey - y * ex) / det,
          u = (x * dy - y * dx) / det;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) crossings.push(t);
      }
    crossings.sort((l, r) => l - r);
    const flat = rings.map((r) => r.flat());
    for (let i = 1; i < crossings.length; i++) {
      const middle = (crossings[i - 1] + crossings[i]) / 2,
        point = { x: a[0] + middle * dx, y: a[1] + middle * dy };
      if (flat.reduce((inside, ring) => inside !== pointInRing(point, ring, 0, ring.length / 2), false))
        intervals.push([crossings[i - 1], crossings[i]]);
    }
  }
  let end = 0,
    covered = 0;
  for (const [l, r] of intervals.sort((p, q) => p[0] - q[0])) {
    covered += Math.max(0, r - Math.max(l, end));
    end = Math.max(end, r);
  }
  const deduction = Math.min(1, covered) * gross;
  return { gross, deduction, net: gross - deduction };
}

export function checkHatchedWalls(hatches: Hatch[], classes: Record<string, WallType>) {
  const entries = hatches.filter((h) => !h.swatch).map((h) => ({ ...h, kind: classes[h.key] ?? h.guess }));
  const exclusions = entries
    .filter((h) => ["comptoir", "retombée", "panneau de chambre froide"].includes(h.kind))
    .map((h) => h.rings);
  const retained: { axis: [XY, XY]; rings: XY[][] }[] = [];
  return entries
    .filter((h) => h.kind === "mur" || h.kind === "cloison")
    .map((h) => {
      const axis = wallAxis(h.rings[0]);
      if (!axis) return { id: h.id, kind: h.kind, label: h.label, measurement: null };
      const [[x, y], [u, v]] = axis,
        len = dist(axis[0], axis[1]);
      const parallel = retained.filter(
        (w) =>
          Math.abs((u - x) * (w.axis[1][1] - w.axis[0][1]) - (v - y) * (w.axis[1][0] - w.axis[0][0])) <=
          0.01 * len * dist(...w.axis),
      );
      const measure = netWallLength(axis, [
        ...exclusions,
        ...parallel.map((w) => w.rings),
        ...h.rings.slice(1).map((r) => [r]),
      ]);
      retained.push({ axis, rings: h.rings });
      return { id: h.id, kind: h.kind, label: h.label, measurement: measure };
    });
}
