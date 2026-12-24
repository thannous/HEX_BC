import type { VectorGroupKey } from "@/lib/takeoff/vectors/extraction";
import { distanceToSegment, orientation, orientationGap, SegmentIndex, segmentLength, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { distance, edge, ends, routeBetweenFaces, type RouteStep } from "@/lib/takeoff/vectors/face-route";
import type { NetworkRun, RawSegment, Run } from "@/lib/takeoff/vectors/measure";
import type { TerminalMark } from "@/lib/takeoff/vectors/terminal-symbols";

type Ink = { style: number; t: number; end: number; n: number; offset: number };

function frame(a: Point, b: Point) {
  const length = distance(a, b), x = (b.x - a.x) / length, y = (b.y - a.y) / length;
  return {
    along: (p: Point) => (p.x - a.x) * x + (p.y - a.y) * y,
    across: (p: Point) => (p.y - a.y) * x - (p.x - a.x) * y,
    point: (t: number, n: number) => ({ x: a.x + t * x - n * y, y: a.y + t * y + n * x }),
  };
}

function lateralFace(run: Run, side: Segment, body: [Point, Point], bore: number,
  styles: readonly VectorGroupKey[], raw: readonly RawSegment[], index: SegmentIndex) {
  const main = frame(...body);
  let [a, b] = ends(side);
  if (Math.abs(main.across(a)) < Math.abs(main.across(b))) [a, b] = [b, a];
  const length = distance(a, b), obliquity = Math.abs(main.across(a) - main.across(b)) / length;
  if (length < bore || obliquity < 0.25 || obliquity > 0.98 || Math.abs(main.across(a)) < 2 * bore) return null;
  const axis = frame(a, b);
  const ink: Ink[] = [];
  for (const id of index.near(body[0], distance(...body) + 4 * bore)) {
    const { segment, style } = raw[id];
    if (!run.styles.includes(style)) continue;
    let [p, q] = ends(segment);
    if (axis.along(p) > axis.along(q)) [p, q] = [q, p];
    const t = axis.along(p), end = axis.along(q), n = axis.across(p), offset = axis.across(q);
    if (end < -bore || t > length + bore || end - t < 0.3 * bore || Math.abs(offset - n) > 0.06 * (end - t)
      || Math.max(Math.abs(n), Math.abs(offset)) > 1.6 * bore) continue;
    ink.push({ style, t, end, n, offset });
  }
  // An axial stroke and the end of a nominal-width rail meet a collar of a wider
  // fitting. A plain crossing, a cap alone or two candidate faces are inconclusive.
  const stations: { t: number; point: Point }[] = [];
  for (const centre of ink) for (const [t, n] of [[centre.t, centre.n], [centre.end, centre.offset]]) {
    if (t < -0.05 || t > length + 0.05 || Math.abs(n) > 0.17 * bore) continue;
    const point = axis.point(t, n), onBody = main.along(point), normal = Math.abs(main.across(point));
    if (onBody < -0.2 * bore || onBody > distance(...body) || normal < 0.9 * bore || normal > 2.5 * bore) continue;
    const distinct = (rail: Ink) => styles[centre.style].layer === styles[rail.style].layer
      && styles[centre.style].color !== styles[rail.style].color;
    if (ink.some(r => distinct(r) && Math.abs(r.end - t) < 0.05 * bore && Math.abs(Math.abs(r.offset - n) - bore / 2) < 0.028 * bore)
      && ink.some(r => distinct(r) && Math.abs(r.t - t) < 0.11 * bore && Math.abs(r.n - n) > 0.54 * bore && Math.abs(r.n - n) < 0.9 * bore)) {
      stations.push({ t, point });
    }
  }
  if (!stations.length || Math.max(...stations.map(s => s.t)) - Math.min(...stations.map(s => s.t)) > 0.12 * bore) return null;
  return { x: stations.reduce((s, v) => s + v.point.x, 0) / stations.length, y: stations.reduce((s, v) => s + v.point.y, 0) / stations.length };
}

const sameSpec = (a: NetworkRun, b: NetworkRun) => a.network === b.network && a.dn === b.dn && a.material === b.material
  && a.notation === b.notation && a.insulated === b.insulated;

export function measureBranchesAtFaces(runs: readonly Run[], result: readonly NetworkRun[], neighbours: readonly number[][],
  marks: readonly TerminalMark[], raw: readonly RawSegment[], styles: readonly VectorGroupKey[], gap: number, trimmed: ReadonlyMap<number, NetworkRun[]>) {
  const edits = new Map(trimmed);
  if (marks.length < 2) return edits;
  let index: SegmentIndex | undefined;
  const ambiguous = new Set<number>();
  const proposals: { ids: number[]; kept: Map<number, NetworkRun[]> }[] = [];
  const candidates = new Set<number>();
  for (let i = 1; i < runs.length - 1; i++) {
    const transition = runs[i];
    if (transition.profileWidth !== null || !transition.labelledWidths) continue;
    let input = i - 1, output = i + 1;
    if (runs[input].labelledWidths !== transition.labelledWidths || runs[output].labelledWidths !== transition.labelledWidths) continue;
    if ((runs[input].profileWidth ?? 0) > (runs[output].profileWidth ?? 0)) [input, output] = [output, input];
    const bore = runs[input].profileWidth, outlet = runs[output].profileWidth, spec = result[input];
    if (!bore || !outlet || outlet <= bore * 1.125 || !spec.dn || !spec.material || !["EU", "EV", "EUV"].includes(spec.network ?? "")) continue;
    const body = ends(result[i].segment);
    if (input > output) body.reverse();
    if (distance(...body) < bore || distance(...body) > 8 * bore) continue;
    const layer = styles[runs[input].styles[0]].layer;
    const belongs = (id: number) => sameSpec(result[id], spec) && styles[runs[id].styles[0]].layer === layer;
    const group = new Set([input]);
    // Start from both sides of the fitting, whose transition itself carries no DN.
    for (const near of neighbours[i]) if (belongs(near)) group.add(near);
    for (const id of group) {
      if (group.size > 64) break;
      for (const near of neighbours[id]) if (belongs(near)) group.add(near);
    }
    if (group.size > 64 || [...group].some(id => trimmed.has(id))) continue;
    const axes = [...group].map(id => ({ id, segment: result[id].segment }));
    const terminals = marks.filter(m => Math.abs(m.bore - bore) <= 0.05 * bore
      && styles[m.style].layer === styles[runs[input].styles[0]].layer
      && axes.some(r => runs[r.id].styles.some(s => styles[s].color === styles[m.style].color)
        && distanceToSegment(m.centre, r.segment) < bore / 2));
    if (terminals.length !== 2) continue;
    const nearbyIndex = index ??= new SegmentIndex(raw.map(r => r.segment), 1);
    const laterals = axes.flatMap(({ id, segment }) => {
      if (id === input || distanceToSegment(body[0], segment) > 8 * bore) return [];
      const face = lateralFace(runs[id], segment, body, bore, styles, raw, nearbyIndex);
      return face ? [face] : [];
    });
    if (laterals.length !== 1) continue;
    const faces = [body[0], laterals[0]];
    const paths = terminals.map(m => faces.map(face => routeBetweenFaces(axes, m.centre, face, gap)));
    const pairs = [[paths[0][0], paths[1][1]], [paths[0][1], paths[1][0]]].flatMap(([a, b]) => {
      if (!a || !b || a.length < 3 * bore || b.length < 3 * bore) return [];
      const used = new Set(a.steps.flatMap(s => s.id === null ? [] : [s.id]));
      if (b.steps.some(s => s.id !== null && used.has(s.id))) return [];
      return [[...a.steps, ...b.steps]];
    });
    if (pairs.length !== 1) continue;
    const steps = pairs[0], landmarks = [...terminals.map(m => m.centre), ...faces];
    // Unused long or separately documented branches prevent a two-branch reading.
    // Small remnants near a fitting/terminal or alongside a measured axis stay in review.
    const used = new Set(steps.map(s => s.id));
    // A separate callout on a stroke long enough to show two distinct pipe faces
    // can name an additional branch, on the very same layer and specification.
    // Abstain rather than booking only two branches of a three-branch drawing.
    if (axes.some(({ id }) => !used.has(id) && result[id].attached === "label" && result[id].length_pt >= bore)) continue;
    // Even a used axis may continue well past the projected terminal.
    if (axes.some(({ segment }) => ends(segment).some(p =>
      landmarks.every(c => distance(c, p) > 9 * bore) && steps.every(s => distanceToSegment(p, s.segment) > bore)))) continue;
    const pipeStyles = new Set(axes.flatMap(axis => runs[axis.id].styles));
    const supported = steps.every(({ id, segment }) => {
      if (id !== null) return true;
      const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
      const length = segmentLength(segment);
      const nearby = nearbyIndex.near(mid, bore + length / 2).filter(i => pipeStyles.has(raw[i].style));
      if (nearby.some(i => distanceToSegment(mid, raw[i].segment) <= (length <= bore / 4 ? bore / 2 : bore / 4)
        && (length <= bore / 4 || orientationGap(orientation(segment), orientation(raw[i].segment)) <= Math.PI / 5))) return true;
      // A bend can have ink only on its two curved cheeks. Both sides must bracket the chord,
      // with the same pen and a separation consistent with the bore, at each station.
      const bend = frame(...ends(segment));
      return [0.25, 0.5, 0.75].every(fraction => {
        const station = length * fraction;
        const sides = new Map<number, number>();
        for (const id of nearby) {
          const { segment: printed, style } = raw[id];
          if (orientationGap(orientation(segment), orientation(printed)) > Math.PI / 4) continue;
          let [p, q] = ends(printed);
          if (bend.along(p) > bend.along(q)) [p, q] = [q, p];
          const a = bend.along(p), b = bend.along(q);
          if (station < a - 0.03 || station > b + 0.03 || b - a < 1e-6) continue;
          const n = bend.across(p) + (bend.across(q) - bend.across(p)) * (station - a) / (b - a);
          if (Math.abs(Math.abs(n) - bore / 2) > bore / 5) continue;
          const mask = (sides.get(style) ?? 0) | (n < 0 ? 1 : 2);
          if (mask === 3) return true;
          sides.set(style, mask);
        }
        return false;
      });
    });
    if (!supported) continue;
    const kept = reconcile(axes.map(a => a.id), steps, result, input);
    for (const id of group) {
      if (candidates.has(id)) ambiguous.add(id);
      candidates.add(id);
    }
    proposals.push({ ids: [...group], kept });
  }
  for (const { ids, kept } of proposals) if (ids.every(id => !ambiguous.has(id))) {
    for (const [id, pieces] of kept) edits.set(id, pieces);
  }
  return edits;
}

function reconcile(ids: number[], steps: RouteStep[], result: readonly NetworkRun[], input: number) {
  const kept = new Map<number, NetworkRun[]>();
  for (const id of ids) {
    const old = result[id], [a, b] = ends(old.segment), axis = frame(a, b), length = distance(a, b);
    const pieces: NetworkRun[] = [];
    const append = (t: number, end: number, priced: boolean) => {
      if (end - t <= 1e-7) return;
      const segment = edge(axis.point(t, 0), axis.point(end, 0));
      pieces.push({ ...old, ...(!priced && !old.reviewExtent && { reviewExtent: true as const, dn: null, notation: null, material: null, insulated: false, attached: null }),
        segment, length_pt: segmentLength(segment) });
    };
    const intervals = steps.filter(s => s.id === id).map(s => ends(s.segment).map(axis.along).sort((x, y) => x - y))
      .sort((left, right) => left[0] - right[0]);
    let cursor = 0;
    for (const [start, end] of intervals) {
      append(cursor, start, false); append(Math.max(cursor, start), end, true); cursor = Math.max(cursor, end);
    }
    append(cursor, length, false);
    kept.set(id, pieces);
  }
  for (const step of steps) if (step.id === null) {
    // The pipe between the faces carries the input's DN: as it came to the input when inherited at a tee, else carried on.
    kept.get(input)!.push({ ...result[input], attached: result[input].attached === "inherited" ? "inherited" : "propagated",
      segment: step.segment, length_pt: segmentLength(step.segment) });
  }
  return kept;
}
