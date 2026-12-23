import { isAirNetwork } from "../trade-keys";
import { distanceToSegment, segmentLength, type Box, type Point, SegmentIndex } from "./geometry";
import type { LabelBlock } from "./labels";
import type { NetworkRun, RawSegment, Run } from "./measure";
import {
  alignedGap, gapIsClear, CROSSING_GAP_PT, dashElbow, gapLabel, type NearbyLabels,
  marksOnTip, LABEL_GAP_PT, pipeIdentity, pipeTip, type PipeBridge,
} from "./pipe-gaps";

type End = 0 | 1;
type Input = {
  runs: readonly Run[];
  raw: readonly RawSegment[];
  attached: ReadonlySet<LabelBlock>;
  result: readonly NetworkRun[];
  edits: ReadonlyMap<number, NetworkRun[]>;
  index: SegmentIndex;
  nearbyLabels: NearbyLabels;
  excludedBoxes: readonly Box[];
};

function dashBridges(run: Run, row: NetworkRun): NetworkRun {
  if (!run.dashGaps) return row;
  const point = (t: number) => ({ x: t * run.u.x + run.offset * run.n.x, y: t * run.u.y + run.offset * run.n.y });
  const bridges: PipeBridge[] = [];
  for (const { lo, hi, named } of run.dashGaps) {
    if (lo >= run.a && hi <= run.b) bridges.push({ kind: named ? "text" : "dash", from: point(lo), to: point(hi) });
  }
  return bridges.length ? { ...row, bridges } : row;
}

/** The blanks of a pipe's dashes: a name the pipe writes in its own gap leaves it a continuous one. */
const blanksOf = (row: NetworkRun) => row.bridges?.filter(({ kind }) => kind === "dash") ?? [];

function pitch(row: NetworkRun, end: End) {
  const blanks = blanksOf(row);
  if (blanks.length < 2) return 0;
  const { from, to } = blanks[end ? blanks.length - 1 : 0];
  return Math.hypot(to.x - from.x, to.y - from.y);
}

function extend(row: NetworkRun, end: End, p: Point) {
  const segment = end ? { ...row.segment, x1: p.x, y1: p.y } : { ...row.segment, x0: p.x, y0: p.y };
  return { ...row, segment, length_pt: segmentLength(segment) };
}

function withSize(row: NetworkRun, source: NetworkRun): NetworkRun {
  if (row.dn !== null || source.dn === null) return row;
  const { dn, material, insulated, notation, label } = source;
  return { ...row, dn, material: row.material ?? material, insulated, notation, label: row.label ?? label, attached: "propagated" };
}

type Join = { i: number; j: number; left: End; right: End; bridge: PipeBridge; text: LabelBlock | null };

/**
 * Apply only after the labels, branches and changes of bore have had their say. An interruption
 * must have a unique continuation, with no competing tee or intervening pipe. Do not feed an
 * inferred size back into the junction graph, or cascade through an unlabelled middle piece.
 */
export function connectPipeRuns({ runs, raw, attached, result, edits, index, nearbyLabels, excludedBoxes }: Input) {
  // A transverse end cap or valve may no longer be a measured run. Even so, a
  // printed closure at either end rules out a continuous pipe through that gap.
  let ink: SegmentIndex | undefined;
  function blocked(tip: ReturnType<typeof pipeTip>) {
    ink ??= new SegmentIndex(raw.map(stroke => stroke.segment), 1);
    return ink.near(tip.at, 0.25).some(id => {
      const line = ink!.segments[id];
      if (distanceToSegment(tip.at, line) > 0.25) return false;
      const direction = pipeTip(line, 1);
      return raw[id].retained || raw[id].clipped || Math.abs(direction.x * tip.x + direction.y * tip.y) < 0.9998;
    });
  }
  const rows = result.map((row, id) => dashBridges(runs[id], row));
  const eligible = rows.map((row, id) => {
    const run = runs[id];
    return !!run.network && !isAirNetwork(run.network) && run.network === row.network && !edits.has(id)
      && run.styles.length === 1 && run.width < 0.01 && run.profileWidth === undefined
      && !row.reviewDiameterCrossing && !row.reviewExtent && row.attached !== "conflict" && row.attached !== "inherited"
      && !run.printed.some(stroke => stroke.retained || stroke.clipped);
  });
  const proposed: Join[] = [];
  const count = new Uint16Array(rows.length);
  const ends = [0, 1] as const;
  rows.forEach((row, i) => {
    if (!eligible[i]) return;
    for (const left of ends) {
      const a = pipeTip(row.segment, left);
      const blocks = nearbyLabels(a.at, LABEL_GAP_PT);
      const dashed = blanksOf(row).length > 0, reach = dashed ? 10 : blocks.length ? LABEL_GAP_PT : CROSSING_GAP_PT;
      const nearby = index.near(a.at, reach);
      if (nearby.length > 128) continue;
      for (const j of nearby) {
        const other = rows[j];
        if (j <= i || !eligible[j] || row.network !== other.network || runs[i].styles[0] !== runs[j].styles[0]) continue;
        for (const right of ends) {
          const b = pipeTip(other.segment, right);
          const gap = alignedGap(a, b);
          const elbow = dashed && blanksOf(other).length > 0 && dashElbow(a, b, pitch(row, left), pitch(other, right));
          if (!elbow && (gap === null || dashed || blanksOf(other).length > 0)) continue;
          if (excludedBoxes.some(box => Math.max(a.at.x, b.at.x) >= box.x0 && Math.min(a.at.x, b.at.x) <= box.x1
            && Math.max(a.at.y, b.at.y) >= box.y0 && Math.min(a.at.y, b.at.y) <= box.y1)) continue;
          const text = gap !== null && gap > CROSSING_GAP_PT ? gapLabel(a, b, blocks) : null;
          if (gap !== null && gap > CROSSING_GAP_PT && !text) continue;
          const first = marksOnTip(a, nearbyLabels), second = marksOnTip(b, nearbyLabels);
          if (!first || !second) continue;
          const network = pipeIdentity([...first, ...second, ...text ? [text] : []], [row, other]);
          const bridge: PipeBridge = elbow || { kind: text ? "text" : "crossing", from: a.at, to: b.at };
          if (!network || !gapIsClear(bridge, a, gap, network, nearby.filter(id => id !== i && id !== j),
            id => rows[id].segment, id => edits.has(id) ? null : rows[id].network)) continue;
          if (blocked(a) || blocked(b)) continue;
          proposed.push({ i, j, left, right, bridge, text });
          count[i]++;
          count[j]++;
        }
      }
    }
  });
  const absorbed = new Set<number>();
  const newlyAttached = new Set<LabelBlock>();
  for (const { i, j, left, right, bridge, text } of proposed) {
    if (count[i] !== 1 || count[j] !== 1) continue;
    const a = rows[i], b = rows[j];
    if (bridge.via) {
      rows[i] = { ...extend(withSize(a, b), left, bridge.via), bridges: [...a.bridges ?? [], bridge] };
      rows[j] = extend(withSize(b, a), right, bridge.via);
    } else {
      const far = pipeTip(b.segment, right ? 0 : 1).at;
      const source = a.dn === null && b.dn !== null ? b : a;
      const { segment, length_pt } = extend(a, left, far);
      const joined = { ...source, segment, length_pt, label: source.label ?? a.label ?? b.label,
        material: source.material ?? a.material ?? b.material, bridges: [...a.bridges ?? [], ...b.bridges ?? [], bridge] };
      // The centre of a wide label can be outside the normal attachment radius
      // of both printed ends. Keep the actual evidence that spans the blank.
      if (text && text.label.network === source.network && !attached.has(text)) {
        newlyAttached.add(text);
        if (text.label.dn !== null) {
          joined.dn = text.label.dn;
          joined.notation = text.label.notation;
          joined.material ??= text.label.material;
          joined.insulated = text.label.insulated;
          joined.attached = "label";
        }
        if (source.dn === null) joined.label = text.text;
      }
      rows[i] = joined;
      absorbed.add(j);
    }
  }
  const kept = rows.map((row, id) => edits.get(id) ?? (absorbed.has(id) ? [] : [row]));
  return { measuredRuns: kept.flat(), /** The run each comes from. */ origins: kept.flatMap((list, id) => list.map(() => id)),
    extraLabels: newlyAttached.size };
}
