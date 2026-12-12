import { DRAWN_RUN_RULES, walkIncomplete, type DrawnRun, type DrawnStrokeHit } from "@/lib/takeoff/plan-traces/drawn-run";
import { placeOnPolyline } from "@/lib/takeoff/plan-traces/drawn-polyline";
import { DRAWN_SELECTION_RULES, fitPolyline, type SelectionContext } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import type { DrawnStrokeStyle } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";

/**
 * A pipe drawn by its two faces (two parallel strokes of one pen, its diameter apart at the plan's scale): what it
 * measures is its axis, not the face a click lands on. From a face, or from a click between the faces, the axis is
 * walked both ways by probes across the pipe:
 *
 * - the pair: from the point of the face clicked, the nearest stroke of the same style on each side, parallel to it
 *   (within `axis.parallelSin`), between `axis.minWidthPt` and `axis.maxWidthPt` away; both sides are tried, the side
 *   of the pointer first. A stroke of another pen (a wall, a hatch, a dimension) never pairs;
 * - the walk: a probe is a line across the axis; on each side it takes the stroke of the style that crosses it nearest
 *   half the width (within `axis.widthTolerance` and the slack) and runs along the axis within `axis.faceTurnDeg`. The
 *   axis point is the middle of the two faces, its direction theirs; it steps from vertex to vertex of the faces, so a
 *   straight stretch is exact and a bend drawn in chords is followed chord by chord;
 * - an opening: where one face breaks (a branch leaves, a dash's blank) and the other goes on, the axis carries on in
 *   line half a width from the face that goes on, for at most `axis.openingWidths` widths plus the slack; an opening
 *   whose face turns off at its edge (a branch's face) is counted. Past that, the pair is not credible: one face goes
 *   on alone (a parallel line that is no face, a neighbouring pipe turning away);
 * - where both faces stop: their next legs leaving the two last vertices, parallel and a width apart, are an elbow (the
 *   axis turns at the meeting of the two middle lines: exact for a mitred bend); next legs not parallel but both going
 *   on, a bend drawn coarsely (the axis goes through the middle of the two vertices); a stroke from one last vertex to
 *   the other, a cap; the faces going on in line within an opening's length, a gap (dashed faces, a crossing). Else the
 *   pipe ends: the axis stops at the middle of where the two faces stop (an end cut square or askew alike);
 * - credible: both faces together over at least `axis.minPairedWidths` widths and `axis.minPairedPt`, and no end where
 *   one face went on alone. Otherwise there is no axis, and a click takes the run under it as `pick` does.
 *
 * Length: on a straight stretch and round a mitred elbow, the axis is as long as the mean of the faces; round a bend
 * drawn in chords, within a few tenths of a percent of it; across an opening, as long as the face that goes on. Past
 * PLAN_TRACE_LIMITS.points, the axis is simplified as a run is, or marked `unfit` and never offered.
 *
 * Not handled: a branch's axis stops at its opening in the main's face, half the main's width short of the main's
 * axis; two parallel single-line pipes of one pen that start and end together read as one pipe's two faces (the click
 * between them, or Tab to the run, settles it); a stroke of the style crossing the pipe between its faces is ignored.
 */

export type DrawnAxisEnd = "open" | "cap" | "bound";

export type DrawnAxis = {
  axis: true;
  /** The axis as an ordered polyline, in page points. */
  points: PlanPagePoint[];
  length: number;
  styleIndex: number;
  style: DrawnStrokeStyle;
  /** The distance between the two faces, mean over where both run, in page points. */
  width: number;
  /** Length along which both faces were found (the rest: openings, gaps, the inside of elbows). */
  paired: number;
  ends: { start: DrawnAxisEnd; end: DrawnAxisEnd };
  /** Openings in a face where a branch leaves, walked across. */
  openings: number;
  /** Elbows where both faces turn, walked round. */
  turns: number;
  /** The segments of the two faces met (for highlighting what is taken), in drawn-strokes order. */
  faces: number[];
  /** The axis point beside the pointer. */
  picked: { point: PlanPagePoint; distance: number };
  simplified: DrawnRun["simplified"];
  /** As a run's: no simplification within PLAN_STROKE_LENGTH_BUDGET fits the tracé's limit; never offered. */
  unfit: boolean;
};

type Vec = { x: number; y: number };
type Face = { segment: number; lambda: number; dir: Vec; far: Vec; cutAhead: boolean; cutBehind: boolean };
type Probe = { minus: Face | null; plus: Face | null };
type WalkEnd = DrawnAxisEnd | "unpaired" | "rung";
type Walk = { points: Vec[]; end: WalkEnd; paired: number; widthLength: number; openings: number; turns: number; faces: Set<number> };

const add = (a: Vec, b: Vec, k = 1): Vec => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y;
const cross = (a: Vec, b: Vec) => a.x * b.y - a.y * b.x;
const norm = (a: Vec) => Math.hypot(a.x, a.y);
const unit = (a: Vec): Vec => {
  const length = norm(a);
  return length === 0 ? { x: 1, y: 0 } : { x: a.x / length, y: a.y / length };
};
/** The normal on the left of a direction (y down: on the screen, its right). */
const normal = (u: Vec): Vec => ({ x: -u.y, y: u.x });
const cosOf = (degrees: number) => Math.cos((degrees * Math.PI) / 180);

export function createAxisReader(context: SelectionContext) {
  const { core, strokes } = context;
  const xy = strokes.segments;
  const rules = DRAWN_SELECTION_RULES.axis;
  const faceCos = cosOf(rules.faceTurnDeg);
  const rungCos = cosOf(rules.rungDeg);
  const clipped = (segment: number, bit: 1 | 2) => Boolean((strokes.clippedEnds?.[segment] ?? 0) & bit);
  const ends = (segment: number): [Vec, Vec] => [{ x: xy[4 * segment], y: xy[4 * segment + 1] }, { x: xy[4 * segment + 2], y: xy[4 * segment + 3] }];
  const near = (at: Vec, radius: number, style: number) => {
    const found: number[] = [];
    core.forEachNear(at.x, at.y, radius, (segment) => {
      if (strokes.styleOf[segment] === style) found.push(segment);
    });
    return found;
  };
  /** Where the line through `at` along `n` crosses a segment's line: λ along n, μ along the segment (0 to 1 on it). */
  const across = (at: Vec, n: Vec, segment: number) => {
    const [a, b] = ends(segment);
    const e = sub(b, a), denominator = cross(e, n);
    if (Math.abs(denominator) < 1e-12) return null;
    const r = sub(at, a);
    return { lambda: cross(r, e) / denominator, mu: cross(r, n) / denominator };
  };
  const openingMax = (width: number) => rules.openingWidths * width + rules.openingSlackPt;
  const openingStep = (width: number) => Math.max(0.25, Math.min(width / 2, 2));

  /** The faces a probe across the axis at `at` meets, about half the width each side. */
  const probe = (at: Vec, u: Vec, width: number, style: number): Probe => {
    const n = normal(u);
    const half = width / 2;
    const low = half * (1 - rules.widthTolerance) - rules.widthSlackPt, high = half * (1 + rules.widthTolerance) + rules.widthSlackPt;
    const found: Probe = { minus: null, plus: null };
    const score = { minus: Infinity, plus: Infinity };
    for (const segment of near(at, high, style)) {
      const [a, b] = ends(segment);
      const d = unit(sub(b, a));
      const along = dot(d, u);
      if (Math.abs(along) < faceCos) continue;
      const crossing = across(at, n, segment);
      if (!crossing || crossing.mu < -1e-6 || crossing.mu > 1 + 1e-6) continue;
      const distance = Math.abs(crossing.lambda);
      if (distance < low || distance > high) continue;
      const side = crossing.lambda < 0 ? "minus" : "plus";
      const off = Math.abs(distance - half);
      if (off < score[side] - 1e-9 || (Math.abs(off - score[side]) <= 1e-9 && segment < found[side]!.segment)) {
        score[side] = off;
        found[side] = { segment, lambda: crossing.lambda, dir: along > 0 ? d : { x: -d.x, y: -d.y }, far: along > 0 ? b : a,
          cutAhead: clipped(segment, along > 0 ? 2 : 1), cutBehind: clipped(segment, along > 0 ? 1 : 2) };
      }
    }
    return found;
  };

  /** The directions leaving a vertex along the other segments of the style that end there. */
  const leaving = (vertex: Vec, from: number, style: number) => {
    const weld = core.reachOf(style);
    const out: Array<{ segment: number; dir: Vec; other: Vec }> = [];
    for (const segment of near(vertex, weld, style)) {
      if (segment === from) continue;
      const [a, b] = ends(segment);
      for (const [end, other] of [[a, b], [b, a]] as const) {
        if (clipped(segment, end === a ? 1 : 2)) continue;
        if (norm(sub(end, vertex)) <= weld && norm(sub(other, vertex)) > weld) out.push({ segment, dir: unit(sub(other, vertex)), other });
      }
    }
    return out;
  };

  /**
   * Whether a stroke of the style crosses the axis between two of its points (the last excluded: a cap where the walk
   * ends) from one face to the other: a riser or a branch joining two parallel pipes of one pen, not a pipe's inside.
   */
  const rungAcross = (from: Vec, to: Vec, u: Vec, width: number, style: number) => {
    const step = sub(to, from);
    if (norm(step) === 0) return false;
    const n = normal(u);
    const found: number[] = [];
    core.forEachAlong(from.x, from.y, to.x, to.y, rules.widthSlackPt, (segment) => {
      if (strokes.styleOf[segment] === style) found.push(segment);
    });
    return found.some((segment) => {
      const [a, b] = ends(segment);
      const e = sub(b, a);
      if (Math.abs(dot(unit(e), u)) > rungCos) return false;
      const denominator = cross(step, e);
      if (Math.abs(denominator) < 1e-12) return false;
      const along = cross(sub(a, from), e) / denominator, on = cross(sub(a, from), step) / denominator;
      if (along < 0 || along >= 1 - 1e-9 || on < -1e-6 || on > 1 + 1e-6) return false;
      const [lambdaA, lambdaB] = [dot(sub(a, from), n), dot(sub(b, from), n)];
      return Math.min(lambdaA, lambdaB) <= -rules.rungReach * width && Math.max(lambdaA, lambdaB) >= rules.rungReach * width;
    });
  };

  /** Whether a stroke goes on from a face: the same, one from its far vertex, or one in line with it. */
  const follows = (before: Face, after: Face, style: number) => {
    if (after.segment === before.segment) return true;
    if (after.cutBehind || before.cutAhead) return false;
    const [a, b] = ends(after.segment);
    const weld = core.reachOf(style);
    const nearer = norm(sub(a, before.far)) <= norm(sub(b, before.far)) ? a : b;
    if (norm(sub(nearer, before.far)) <= weld) return true;
    const bridge = DRAWN_RUN_RULES.bridge;
    return dot(before.dir, after.dir) >= cosOf(bridge.angleDeg) && Math.abs(cross(sub(nearer, before.far), before.dir)) <= bridge.lateralPt;
  };

  /** Whether a face that stopped turns off there (a branch's face at the edge of an opening). */
  const turnsOff = (face: Face, style: number) => leaving(face.far, face.segment, style).some((next) => Math.abs(dot(next.dir, face.dir)) < faceCos);

  /** The axis one way from a point between the faces, until the pipe ends. */
  const walk = (start: Vec, direction: Vec, startWidth: number, style: number): Walk | null => {
    let current = probe(start, direction, startWidth, style);
    if (!current.minus || !current.plus) return null;
    const points: Vec[] = [start];
    const faces = new Set<number>([current.minus.segment, current.plus.segment]);
    const last = { minus: current.minus, plus: current.plus };
    let at = start, u = direction, width = startWidth;
    let paired = 0, widthLength = 0, unpaired = 0, lastPaired = 0, openings = 0, turns = 0;
    let lost: { side: "minus" | "plus"; branch: boolean } | null = null;
    let afterTurn = false;
    // A face goes on along a stroke that continues it, or one in line with it past a blank or an opening (as a run
    // bridges a dash): never on a stroke beside it (a hatch's next stroke, a neighbouring line). Round a turn, the
    // legs after it are found afresh.
    const vet = (found: Probe): Probe => (afterTurn ? found : {
      minus: found.minus && !follows(last.minus, found.minus, style) ? null : found.minus,
      plus: found.plus && !follows(last.plus, found.plus, style) ? null : found.plus,
    });
    // Drops the points past a place along the axis and ends there.
    const stopAt = (place: Vec, direction_: Vec) => {
      while (points.length > 1 && dot(sub(points[points.length - 1], place), direction_) > 1e-6) points.pop();
      if (norm(sub(points[points.length - 1], place)) > 1e-9) points.push(place);
    };
    const result = (end: WalkEnd): Walk => ({ points, end, paired, widthLength, openings, turns, faces });

    for (let probes = 0; ; probes += 1) {
      if (probes >= rules.steps) return result("bound");
      const { minus, plus } = current;
      u = unit(add(minus ? minus.dir : { x: 0, y: 0 }, plus ? plus.dir : { x: 0, y: 0 }));
      const n = normal(u);
      // To the next vertex of a face ahead; through an opening, in short steps that look for the face again.
      let ahead = Math.min(...[minus, plus].filter((face): face is Face => face !== null).map((face) => dot(sub(face.far, at), u)));
      if (!minus || !plus) ahead = Math.min(ahead, openingStep(width));
      const there = add(at, u, Math.max(0, ahead));
      const lambdaOf = (face: Face | null) => (face ? across(there, n, face.segment)?.lambda ?? null : null);
      const [lambdaMinus, lambdaPlus] = [lambdaOf(minus), lambdaOf(plus)];
      let centre: Vec;
      if (lambdaMinus !== null && lambdaPlus !== null) {
        centre = add(there, n, (lambdaMinus + lambdaPlus) / 2);
        const stepLength = norm(sub(centre, at));
        paired += stepLength;
        widthLength += (lambdaPlus - lambdaMinus) * stepLength;
        width = lambdaPlus - lambdaMinus;
        unpaired = 0;
      } else {
        centre = lambdaMinus !== null ? add(there, n, lambdaMinus + width / 2) : lambdaPlus !== null ? add(there, n, lambdaPlus - width / 2) : there;
        unpaired += norm(sub(centre, at));
      }
      if (lambdaMinus !== null && lambdaPlus !== null && rungAcross(at, centre, u, width, style)) return result("rung");
      if (norm(sub(centre, at)) > 1e-9) points.push(centre);
      if (lambdaMinus !== null && lambdaPlus !== null) lastPaired = points.length - 1;
      at = centre;
      if ((!minus || !plus) && unpaired > openingMax(width)) {
        points.length = lastPaired + 1;
        return result("unpaired");
      }

      // A window can cut only one of the two faces. Stop there before searching for
      // an opening or an elbow, even when both faces resume just past the window.
      if ((minus?.cutAhead && dot(sub(minus.far, at), u) <= 1e-6)
        || (plus?.cutAhead && dot(sub(plus.far, at), u) <= 1e-6)) return result("open");
      const next = vet(probe(add(at, u, rules.epsilonPt), u, width, style));
      for (const face of [next.minus, next.plus]) if (face) faces.add(face.segment);
      if (next.minus) last.minus = next.minus;
      if (next.plus) last.plus = next.plus;
      if (next.minus && next.plus) {
        if (lost && lost.branch && !afterTurn) openings += 1;
        lost = null;
        afterTurn = false;
        current = next;
        continue;
      }
      if (next.minus || next.plus) {
        if (!lost) {
          const side = next.minus ? "plus" : "minus";
          lost = { side, branch: turnsOff(last[side], style) };
        }
        current = next;
        continue;
      }

      // Both faces stop: an elbow, a bend, a cap, a gap, or the pipe's end.
      const [cornerMinus, cornerPlus] = [last.minus.far, last.plus.far];
      const nextMinus = leaving(cornerMinus, last.minus.segment, style), nextPlus = leaving(cornerPlus, last.plus.segment, style);
      let elbow: { dir: Vec; off: number } | null = null;
      for (const a of nextMinus) {
        for (const b of nextPlus) {
          if (dot(a.dir, b.dir) < cosOf(rules.elbowParallelDeg) || dot(a.dir, u) < -0.5 || Math.abs(cross(a.dir, u)) < 1e-3) continue;
          const apart = Math.abs(cross(sub(cornerPlus, cornerMinus), a.dir));
          const off = Math.abs(apart - width);
          if (off <= width * rules.widthTolerance + 2 * rules.widthSlackPt && (!elbow || off < elbow.off)) elbow = { dir: unit(add(a.dir, b.dir)), off };
        }
      }
      if (elbow) {
        // The axis turns where the middle line of the legs before meets the middle line of the legs after.
        const middle = add(cornerMinus, sub(cornerPlus, cornerMinus), 0.5);
        const s = cross(sub(middle, at), elbow.dir) / cross(u, elbow.dir);
        const corner = add(at, u, s);
        stopAt(corner, u);
        at = corner;
        u = elbow.dir;
        turns += 1;
        afterTurn = true;
        lost = null;
        unpaired = 0;
        lastPaired = points.length - 1;
        current = probe(add(at, u, rules.epsilonPt), u, width, style);
        for (const face of [current.minus, current.plus]) if (face) faces.add(face.segment);
        if (current.minus) last.minus = current.minus;
        if (current.plus) last.plus = current.plus;
        if (current.minus || current.plus) continue;
        return result("open");
      }
      const apartNow = norm(sub(cornerPlus, cornerMinus));
      const goingOn = nextMinus.find((a) => nextPlus.some((b) => dot(a.dir, u) > 0 && dot(b.dir, u) > 0));
      if (goingOn && Math.abs(apartNow - width) <= width * rules.widthTolerance + 2 * rules.widthSlackPt) {
        const b = nextPlus.find((each) => dot(each.dir, u) > 0)!;
        const middle = add(cornerMinus, sub(cornerPlus, cornerMinus), 0.5);
        stopAt(middle, u);
        at = middle;
        u = unit(add(goingOn.dir, b.dir));
        turns += 1;
        afterTurn = true;
        lost = null;
        unpaired = 0;
        lastPaired = points.length - 1;
        current = probe(add(at, u, rules.epsilonPt), u, width, style);
        for (const face of [current.minus, current.plus]) if (face) faces.add(face.segment);
        if (current.minus) last.minus = current.minus;
        if (current.plus) last.plus = current.plus;
        if (current.minus || current.plus) continue;
        return result("open");
      }
      const middle = add(cornerMinus, sub(cornerPlus, cornerMinus), 0.5);
      const capped = nextMinus.some((a) => norm(sub(a.other, cornerPlus)) <= core.reachOf(style));
      if (!capped) {
        // The faces going on in line past a gap.
        let resumed: Probe | null = null, step = 1;
        const reachGap = Math.max(openingMax(width), 0);
        for (; step * openingStep(width) <= reachGap; step += 1) {
          const found = vet(probe(add(at, u, step * openingStep(width)), u, width, style));
          if (found.minus || found.plus) {
            resumed = found;
            break;
          }
        }
        if (resumed) {
          for (const face of [resumed.minus, resumed.plus]) if (face) faces.add(face.segment);
          if (resumed.minus) last.minus = resumed.minus;
          if (resumed.plus) last.plus = resumed.plus;
          lost = resumed.minus && resumed.plus ? null : { side: resumed.minus ? "plus" : "minus", branch: false };
          // Through the gap the axis goes on in line: it is laid at the next vertex.
          current = resumed;
          unpaired += step * openingStep(width);
          continue;
        }
      }
      // The pipe ends at the middle of where its two faces stop.
      const end = add(at, u, dot(sub(middle, at), u));
      stopAt(end, u);
      return result(capped ? "cap" : "open");
    }
  };

  /** The axis through a point between two faces a width apart, walked both ways; null when it is no credible pair. */
  const build = (centre: Vec, u: Vec, width: number, style: number) => {
    const forward = walk(centre, u, width, style);
    const backward = walk(centre, { x: -u.x, y: -u.y }, width, style);
    const incredible = (end: WalkEnd) => end === "unpaired" || end === "rung";
    if (!forward || !backward || incredible(forward.end) || incredible(backward.end)) return null;
    const paired = forward.paired + backward.paired;
    if (paired < Math.max(rules.minPairedWidths * width, rules.minPairedPt)) return null;
    const points = [...backward.points.slice(1).reverse(), ...forward.points];
    const fitted = fitPolyline(points, strokes);
    const axis: DrawnAxis = {
      axis: true, points: fitted.points, length: fitted.length, styleIndex: style, style: strokes.styles[style],
      width: (forward.widthLength + backward.widthLength) / paired, paired,
      ends: { start: backward.end as DrawnAxisEnd, end: forward.end as DrawnAxisEnd },
      openings: forward.openings + backward.openings, turns: forward.turns + backward.turns,
      faces: [...new Set([...forward.faces, ...backward.faces])].sort((a, b) => a - b),
      picked: { point: centre, distance: 0 }, simplified: fitted.simplified,
      unfit: fitted.unfit || forward.end === "bound" || backward.end === "bound",
    };
    return axis;
  };

  /** The other face of a pipe whose face is clicked, each side, nearest first: the signed distance across. */
  const partners = (point: Vec, segment: number) => {
    const style = strokes.styleOf[segment];
    const [a, b] = ends(segment);
    const u = unit(sub(b, a)), n = normal(u);
    const best: { minus: number | null; plus: number | null } = { minus: null, plus: null };
    for (const other of near(point, rules.maxWidthPt, style)) {
      if (other === segment) continue;
      const [c, d] = ends(other);
      if (Math.abs(cross(unit(sub(d, c)), u)) > rules.parallelSin) continue;
      const crossing = across(point, n, other);
      if (!crossing || crossing.mu < 0 || crossing.mu > 1) continue;
      const distance = Math.abs(crossing.lambda);
      if (distance < rules.minWidthPt || distance > rules.maxWidthPt) continue;
      const side = crossing.lambda < 0 ? "minus" : "plus";
      if (best[side] === null || distance < Math.abs(best[side]!)) best[side] = crossing.lambda;
    }
    return { u, n, style, best };
  };

  /** The axis of the pipe one face of which is under a hit, the pointer's side tried first. */
  const fromFace = (hit: Pick<DrawnStrokeHit, "segment" | "x" | "y">, pointer: Vec | null): DrawnAxis | null => {
    const point = { x: hit.x, y: hit.y };
    const { u, n, style, best } = partners(point, hit.segment);
    const side = pointer ? Math.sign(dot(sub(pointer, point), n)) : 0;
    const lambdas = [best.minus, best.plus].filter((lambda): lambda is number => lambda !== null)
      .sort((a, b) => (side !== 0 && Math.sign(a) !== Math.sign(b) ? (Math.sign(a) === side ? -1 : 1) : Math.abs(a) - Math.abs(b)));
    for (const lambda of lambdas) {
      const axis = build(add(point, n, lambda / 2), u, Math.abs(lambda), style);
      if (axis) return axis;
    }
    return null;
  };

  /** The axis of a pipe whose two faces lie either side of a pointer that is on neither. */
  const between = (pointer: Vec): DrawnAxis | DrawnRun | null => {
    const tried = new Set<string>();
    for (const hit of core.hits(pointer, rules.maxWidthPt).slice(0, 16)) {
      const style = strokes.styleOf[hit.segment];
      const [a, b] = ends(hit.segment);
      const u = unit(sub(b, a)), n = normal(u);
      const key = `${style}|${Math.round(Math.atan2(u.y, u.x) * 100)}`;
      if (tried.has(key)) continue;
      tried.add(key);
      let minus: number | null = null, plus: number | null = null;
      let low = -1, high = -1;
      for (const other of near(pointer, rules.maxWidthPt, style)) {
        const [c, d] = ends(other);
        if (Math.abs(cross(unit(sub(d, c)), u)) > rules.parallelSin) continue;
        const crossing = across(pointer, n, other);
        if (!crossing || crossing.mu < 0 || crossing.mu > 1) continue;
        if (crossing.lambda < 0 && (minus === null || crossing.lambda > minus)) [minus, low] = [crossing.lambda, other];
        if (crossing.lambda > 0 && (plus === null || crossing.lambda < plus)) [plus, high] = [crossing.lambda, other];
      }
      if (minus === null || plus === null) continue;
      const width = plus - minus;
      if (width < rules.minWidthPt || width > rules.maxWidthPt) continue;
      const axis = build(add(pointer, n, (minus + plus) / 2), u, width, style);
      if (!axis) continue;
      if (strokes.count > DRAWN_RUN_RULES.runSegments) {
        for (const segment of [low, high]) {
          const face = core.runFrom(core.project(segment, pointer.x, pointer.y));
          if (walkIncomplete(face.ends)) return face;
        }
      }
      return withPointer(axis, pointer);
    }
    return null;
  };

  const withPointer = (axis: DrawnAxis, pointer: Vec): DrawnAxis => {
    const place = placeOnPolyline(axis.points, pointer);
    return { ...axis, picked: { point: place.point, distance: place.distance } };
  };

  return {
    /** The axis under the pointer, else the run as `pick` takes it, else null. */
    pickAxis(point: PlanPagePoint, tolerance: number): DrawnAxis | DrawnRun | null {
      const hit = core.nearest(point, tolerance);
      if (hit) {
        const axis = fromFace(hit, point);
        if (!axis) return core.runFrom(hit);
        // A long serpentine can look like parallel faces. Never substitute a short axis for a truncated walk.
        if (strokes.count > DRAWN_RUN_RULES.runSegments) {
          const face = core.runFrom(hit);
          if (walkIncomplete(face.ends)) return face;
        }
        return withPointer(axis, point);
      }
      return between(point);
    },
    /** The axis of the pipe a run is a face of, or null when no credible pair. */
    axisOf(run: Pick<DrawnRun, "picked" | "ends">): DrawnAxis | null {
      if (walkIncomplete(run.ends)) return null;
      const axis = fromFace({ segment: run.picked.segment, ...run.picked.point }, null);
      return axis ? withPointer(axis, run.picked.point) : null;
    },
  };
}
