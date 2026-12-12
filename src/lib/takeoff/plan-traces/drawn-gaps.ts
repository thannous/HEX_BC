import {
  alignedGap, CROSSING_GAP_PT, dashElbow, gapIsClear, gapLabel, regularBlank, type NearbyLabels,
  LABEL_GAP_PT, marksOnTip, pipeIdentity, pipeTip, type PipeBridge,
} from "../vectors/pipe-gaps";
import type { DrawnStrokes } from "./drawn-strokes";
import type { DrawnRunCore } from "./drawn-run";

type End = 0 | 1;
type Vertex = (segment: number, end: End) => { segment: number; end: End } | "free" | "stop";
type Candidate = { segment: number; end: End; join: PipeBridge; series?: Set<number> };
const opposite = (end: End): End => end ? 0 : 1;
const ends = [0, 1] as const;

/** Keep the compact stroke grid. A click has no classified network table, so require legible
 * printed evidence on the line. Never guess a fluid from the colour of the pen. */
export function createGapReader(strokes: DrawnStrokes, near: NearbyLabels, visit: DrawnRunCore["forEachNear"], vertex: Vertex) {
  const { segments: p, styleOf } = strokes;
  const line = (s: number) => ({ x0: p[4 * s], y0: p[4 * s + 1], x1: p[4 * s + 2], y1: p[4 * s + 3] });
  const neighbours = (tip: ReturnType<typeof pipeTip>, reach: number) => {
    const ids: number[] = [];
    visit(tip.at.x, tip.at.y, reach, id => { if (ids.length <= 128) ids.push(id); });
    return ids;
  };

  /** Check both entire rails, not just the two segments facing the blank. A second
   * nearby blank on either rail makes the pairing ambiguous in both directions. */
  function rail(s: number, end: End) {
    const first = pipeTip(line(s), end);
    let id = s, back = opposite(end);
    for (let i = 0; i < 128; i++) {
      const current = pipeTip(line(id), back);
      if (strokes.clippedEnds?.[id] || first.x * current.x + first.y * current.y > -0.9998) return null;
      const dx = first.at.x - current.at.x, dy = first.at.y - current.at.y;
      if (Math.abs(dx * first.y - dy * first.x) > 0.2) return null;
      const next = vertex(id, back);
      if (next === "stop") return null;
      if (next === "free") {
        const ids = neighbours(current, LABEL_GAP_PT);
        if (ids.length > 128 || ids.some(j => j !== id && styleOf[j] === styleOf[s]
          && ends.some(face => alignedGap(current, pipeTip(line(j), face)) !== null))) return null;
        return { ...first, length: Math.hypot(dx, dy) };
      }
      id = next.segment;
      back = opposite(next.end);
    }
    return null;
  }

  /** Walk back two blanks, independently on each leg. Their pitch fixes the missing corner. */
  function series(s: number, end: End) {
    const first = pipeTip(line(s), end);
    if (first.length > 20) return null;
    const segments = [s];
    let current = s, from = opposite(end), pitch = 0, span = first.length;
    for (let i = 0; ; i++) {
      // A partial leg could hide a conflicting size at its far end.
      if (i >= 128) return null;
      const tip = pipeTip(line(current), from);
      let next: { segment: number; end: End; gap: number; length: number } | null = null;
      const candidates = neighbours(tip, 10);
      if (candidates.length > 128) return null;
      for (const id of candidates) {
        if (styleOf[id] !== styleOf[s] || id === current || strokes.clippedEnds?.[id]) continue;
        for (const face of ends) {
          const other = pipeTip(line(id), face);
          const gap = alignedGap(tip, other);
          if (!gap || gap > 10 || other.length > 20 || Math.min(other.length, tip.length) < 1.5 * gap) continue;
          if (!next || next.gap > gap) next = { segment: id, end: face, gap, length: other.length };
        }
      }
      if (!next || (pitch && !regularBlank(next.gap, pitch))) {
        if (i < 2 || next) return null;
        // A second possible corner would attach this leg to both neighbours.
        if (candidates.some(id => id !== current && styleOf[id] === styleOf[s]
          && ends.some(face => dashElbow(tip, pipeTip(line(id), face), pitch, pitch)))) return null;
        break;
      }
      pitch ||= next.gap;
      span += next.gap + next.length;
      segments.push(next.segment);
      current = next.segment;
      from = opposite(next.end);
    }
    return { segments, pitch, tip: { ...first, length: span } };
  }

  return (s: number, end: End, dashed: boolean): Candidate | null => {
    if (strokes.clippedEnds?.[s]) return null;
    const a = pipeTip(line(s), end);
    const blocks = near(a.at, LABEL_GAP_PT);
    const ids = neighbours(a, !dashed && blocks.length ? LABEL_GAP_PT : 10);
    if (ids.length > 128 || blocks.length > 128) return null;
    let found: Candidate | null = null;
    for (const id of ids) {
      if (s === id || styleOf[s] !== styleOf[id] || strokes.clippedEnds?.[id]) continue;
      for (const face of ends) {
        const b = pipeTip(line(id), face);
        const gap = alignedGap(a, b);
        let join: PipeBridge | null = null;
        let first = a, second = b;
        let checked: Set<number> | undefined;
        const text = gap !== null && gap > CROSSING_GAP_PT ? gapLabel(a, b, blocks) : null;
        if (gap === null) {
          if (Math.abs(a.x * b.x + a.y * b.y) > 0.015 || Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y) > 10) continue;
          const before = series(s, end), after = series(id, face);
          if (!before || !after) continue;
          join = dashElbow(a, b, before.pitch, after.pitch);
          if (!join) continue;
          checked = new Set([...before.segments, ...after.segments]);
          first = before.tip;
          second = after.tip;
        } else {
          if (dashed || (gap > CROSSING_GAP_PT && !text)) continue;
          const before = rail(s, end), after = rail(id, face);
          if (!before || !after || vertex(id, face) !== "free") continue;
          first = before;
          second = after;
          join = { kind: text ? "text" : "crossing", from: a.at, to: b.at };
        }
        const left = marksOnTip(first, near), right = marksOnTip(second, near);
        if (!left || !right) continue;
        const network = pipeIdentity([...left, ...right, ...text ? [text] : []]);
        if (!network || !gapIsClear(join, a, gap, network, ids.filter(j => j !== s && j !== id), line, j =>
          styleOf[j] !== styleOf[s] ? pipeIdentity(marksOnTip(pipeTip(line(j), 0), near) ?? []) : null)) continue;
        if (found) return null;
        found = { segment: id, end: face, join, series: checked };
      }
    }
    return found;
  };
}
