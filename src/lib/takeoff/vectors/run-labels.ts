import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { SegmentIndex, boxContains, distanceToSegment, type Point } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { traceLeaderTips, type LeaderIndex } from "@/lib/takeoff/vectors/label-leaders";
import { commonNetwork } from "@/lib/takeoff/vectors/legend";
import { LABEL_CUT_MIN_PT, LEADER_REACH_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { runLabelTargets } from "@/lib/takeoff/vectors/pipe-callouts";
import { INK_TOLERANCE } from "@/lib/takeoff/vectors/pipe-insulation";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";
import { foldSubNetwork, isRectangularNotation, subNetworkOfLabel, type PipeLabel } from "@/lib/takeoff/vectors/vocabulary";

export const fitsNetwork = (run: Pick<Run, "network" | "candidates">, network: NetworkCode | null) => network === null || run.network === network
  || run.candidates.includes(network) || (run.network !== null && commonNetwork([run.network, network]) === run.network);

/** An air duct's run: of an air network, or of a legend colour shared by air networks only (« AS » and « AR »). */
const isAirRun = (run: Pick<Run, "network" | "candidates">) => isAirNetwork(run.network)
  || (run.network === null && run.candidates.length > 0 && run.candidates.every(isAirNetwork));

/**
 * Whether a label's size may be a run's (lot 1 of the air ducts): an air duct's run takes an air label, or a size
 * printed without a network that is no DN (« 400x200 », « Ø 200 »); a pipe's run, or a run of no network, never takes
 * an air label nor a rectangular section.
 */
export function sizeFitsRun(label: Pick<PipeLabel, "network" | "notation">, run: Pick<Run, "network" | "candidates">) {
  if (isAirRun(run)) return label.network === null ? label.notation !== null && label.notation !== "DN" : isAirNetwork(label.network);
  return !isAirNetwork(label.network) && !isRectangularNotation(label.notation);
}

export type Attachment = { block: LabelBlock; t: number; ambiguousLeader: boolean };

/** A run of the label's own network, or its parent: never a shared colour's candidate, never another network (TI-788). */
const ownNetworkRun = (run: Pick<Run, "network">, network: NetworkCode | null) => network !== null && run.network !== null
  && (run.network === network || commonNetwork([run.network, network]) === run.network);

/**
 * Labels on the runs of their network: by a leader whose end is nearest a run (within LEADER_REACH_PT),
 * else inline, on the nearest parallel run within 2.5 label heights. Each attachment keeps its position
 * along the run (t, in the run's direction), where a change of DN is looked for.
 */
export function attachLabels(runs: readonly Run[], leaders: LeaderIndex, labels: readonly LabelBlock[], width: number,
  groupOf: PageModel["groupOf"], leadersOnly = false) {
  const segments = runs.map(runSegment);
  const index = new SegmentIndex(segments, width);
  const targets = runLabelTargets(runs, index, width);
  let textIndex: SegmentIndex | undefined;
  const atOtherLabel = (tip: Point, block: LabelBlock) => {
    textIndex ??= new SegmentIndex(labels.map(({ box }) => box), width);
    return textIndex.near(tip, 0).some(id => labels[id] !== block && labels[id].lines.some(box => boxContains(box, tip)));
  };
  const attached = runs.map(() => [] as Attachment[]);
  const crossings = runs.map(() => [] as number[]);
  let count = 0;
  for (const block of labels) {
    const target = block.unlistedTarget;
    // A duct's size printed alone (« 400x200 », « Ø 200 ») goes to the run of an air network only (lot 1 of the air
    // ducts): a pipe's run never takes a size without its network.
    const ductSize = block.label.network === null && !target && block.label.dn !== null && block.label.notation !== "DN";
    if (block.label.network === null && !target && !ductSize) continue;
    const heldTint = block.heldTint;
    const accepts = (id: number, style?: number) =>
      (!target || (style === undefined ? runs[id].styles : [style]).some(pen => target.groups.includes(groupOf[pen])))
      && (block.label.network !== null || runs[id].network === null || isAirNetwork(runs[id].network))
      && (!ductSize || isAirNetwork(runs[id].network))
      && fitsNetwork(runs[id], block.label.network) && sizeFitsRun(block.label, runs[id])
      && (!heldTint || ownNetworkRun(runs[id], block.label.network));
    const tips = heldTint ? [heldTint.tip] : target ? [target.tip] : traceLeaderTips(block, leaders, "size").flatMap(({ tip, subpathJoins }) => {
      // Two separately printed arrows can meet on the pipe. Following the second arrow backwards
      // ends inside its label. Only their join on actual pipe ink can then identify the target.
      if (!subpathJoins?.length || !atOtherLabel(tip, block)) return [tip];
      return subpathJoins.filter(join => targets.leader([join], INK_TOLERANCE, accepts) !== null);
    });
    let hits = targets.leader(tips, LEADER_REACH_PT, accepts, block.label.dn !== null)
      ?? (!leadersOnly && !target && !heldTint ? targets.inline(block, accepts) : null);
    // A label held at a detached tint attaches only to the pipe whose band holds its tip (the tint drawn inside that
    // pipe), never to a pipe beside the tint, and leaves a crossing to the others.
    if (heldTint && hits && hits !== "shared") {
      const inBand = "crossings" in hits ? []
        : hits.filter(({ id, at }) => distanceToSegment(at, segments[id]) <= runs[id].width / 2 + INK_TOLERANCE);
      hits = inBand.length ? inBand : null;
    }
    if (!hits || hits === "shared") continue;
    if ("crossings" in hits) {
      for (const { id, at } of hits.crossings) {
        const { u } = runs[id];
        crossings[id].push(at.x * u.x + at.y * u.y);
      }
      continue;
    }
    count += 1;
    for (const { id, at } of hits) {
      const run = runs[id];
      const ambiguousLeader = tips.some(tip => !boxContains(block.box, tip) && Math.hypot(tip.x - at.x, tip.y - at.y) > 2.5 * block.height);
      attached[id].push({ block, t: at.x * run.u.x + at.y * run.u.y, ambiguousLeader });
    }
  }
  return { labels: attached, crossings, count };
}

/** Stroke ends within RUN_GAP_PT of each other are one place. */
function places(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const groups: number[][] = [];
  for (const value of sorted) {
    const last = groups[groups.length - 1];
    if (last && value - last[last.length - 1] <= RUN_GAP_PT) last.push(value);
    else groups.push([value]);
  }
  return groups.map((group) => group.reduce((sum, value) => sum + value, 0) / group.length);
}

// The sub-network a label prints (vocabulary.ts subNetworkOfLabel), folded: two sub-networks of one network on one run
// cut it as two sizes would, or make it a conflict where they are printed at one place.
const valueOf = (block: LabelBlock) => {
  if (block.label.dn === null) return null;
  const subNetwork = subNetworkOfLabel(block.text, block.label.network);
  return JSON.stringify([block.label.dn, block.label.notation, block.label.material, block.label.insulated,
    subNetwork === null ? null : foldSubNetwork(subNetwork)]);
};

/** The sub-network a label prints, folded, whether or not it gives a DN; null without one. */
const subNetworkOf = (block: LabelBlock) => {
  const subNetwork = subNetworkOfLabel(block.text, block.label.network);
  return subNetwork === null ? null : foldSubNetwork(subNetwork);
};

/**
 * Whether the labels of a piece disagree: its DN-bearing labels (DN, its notation, material, insulation or sub-network),
 * or two sub-networks printed on it, with or without a DN.
 */
function disagree(labels: readonly Attachment[]) {
  return new Set(labels.map((entry) => valueOf(entry.block)).filter((value) => value !== null)).size > 1
    || new Set(labels.flatMap((entry) => subNetworkOf(entry.block) ?? [])).size > 1;
}

/**
 * Whether two consecutive groups of labels part the run: their DN-bearing labels differ, or the sub-networks they print
 * differ (a label without DN cuts by its sub-network alone; the size then reaches its part from the other: size-spread.ts).
 */
function parts(left: readonly Attachment[], right: readonly Attachment[]) {
  const sized = (group: readonly Attachment[]) => group.filter((entry) => valueOf(entry.block) !== null);
  const subNetworks = (group: readonly Attachment[]) => [...new Set(group.map((entry) => subNetworkOf(entry.block) ?? ""))].sort().join("|");
  return (sized(left).length > 0 && sized(right).length > 0 && valuesOf(sized(left)) !== valuesOf(sized(right)))
    || subNetworks(left) !== subNetworks(right);
}

/** Whether labels held at a detached tint disagree: they give a DN and its notation, nothing else. */
const heldDisagree = (labels: readonly Attachment[]) =>
  new Set(labels.map(({ block }) => JSON.stringify([block.label.dn, block.label.notation]))).size > 1;

/** The distinct values (DN, material, insulation) of a cluster of DN-bearing labels, as one key. */
const valuesOf = (cluster: readonly Attachment[]) => [...new Set(cluster.map((entry) => valueOf(entry.block)))].sort().join("|");

/**
 * Runs cut where their labels change DN, material, insulation or sub-network. A label held at a detached tint (`heldTint`) is fallback
 * evidence: it never cuts a run, and a piece holding a label attached directly drops it; a piece with held labels alone
 * takes them, « conflict » when their DN differ. The DN-bearing labels, and those printing a sub-network without a DN,
 * are grouped by place (consecutive groups part the run as `parts` says): each
 * within LABEL_CUT_MIN_PT of the previous one along the run (printed at the same place, above and below) is in its
 * group. Between two consecutive groups of different values, the run is cut at the stroke end nearest the middle of
 * their facing labels, or at that middle when no stroke ends between them (no cut when it falls off the run). A
 * piece whose labels disagree (a group of two values) stays « conflict ».
 */
export function splitAtLabelChanges(runs: readonly Run[], labels: ReadonlyArray<readonly Attachment[]>, crossings: readonly number[][]) {
  const pieces: Array<{ run: Run; labels: Attachment[]; conflict: boolean; reviewDiameterCrossing?: true }> = [];
  runs.forEach((run, id) => {
    const sorted = [...labels[id]].sort((left, right) => left.t - right.t);
    const own = sorted.filter((entry) => !entry.block.heldTint);
    const fallback = sorted.filter((entry) => entry.block.heldTint);
    // Distinct printed bores were observed on this axis. Competing size callouts on one stable bore
    // with an ambiguous leader do not establish another reducer or a size on either side of it.
    if (typeof run.profileWidth === "number" && own.some(entry => entry.ambiguousLeader && entry.block.label.dn !== null)
      && new Set(own.flatMap(({ block }) => block.label.dn === null ? [] : [block.label.dn])).size > 1) {
      pieces.push({ run, labels: own, conflict: true, ...(crossings[id].length && { reviewDiameterCrossing: true }) });
      return;
    }
    const groups: Attachment[][] = [];
    for (const entry of own) {
      if (valueOf(entry.block) === null && subNetworkOf(entry.block) === null) continue;
      const last = groups[groups.length - 1];
      if (last && entry.t - last[last.length - 1].t <= LABEL_CUT_MIN_PT) last.push(entry);
      else groups.push([entry]);
    }
    const cuts: number[] = [];
    for (let index = 1; index < groups.length; index += 1) {
      if (!parts(groups[index - 1], groups[index])) continue;
      const left = groups[index - 1][groups[index - 1].length - 1], right = groups[index][0];
      const low = Math.max(left.t, run.a + RUN_GAP_PT), high = Math.min(right.t, run.b - RUN_GAP_PT);
      const middle = (left.t + right.t) / 2;
      const between = places(run.breaks.filter((value) => value > low && value < high));
      const cut = between.length === 0 ? middle : between.reduce((best, value) => (Math.abs(value - middle) < Math.abs(best - middle) ? value : best));
      if (cut > low && cut < high) cuts.push(cut);
    }
    const bounds = [run.a, ...cuts, run.b];
    for (let index = 1; index < bounds.length; index += 1) {
      const a = bounds[index - 1], b = bounds[index];
      const first = index === 1, last = index === bounds.length - 1;
      const inPiece = (entry: Attachment) => (first || entry.t >= a) && (last || entry.t < b);
      const direct = own.filter(inPiece);
      const tinted = direct.some((entry) => valueOf(entry.block) !== null) ? [] : fallback.filter(inPiece);
      const held = tinted.length ? [...direct, ...tinted].sort((left, right) => left.t - right.t) : direct;
      const conflict = disagree(direct) || heldDisagree(tinted);
      const reviewDiameterCrossing = crossings[id].some(t => t >= a && t <= b)
        && (conflict || !held.some(entry => valueOf(entry.block) !== null));
      pieces.push({ run: { ...run, a, b, breaks: run.breaks.filter((value) => value > a && value < b) },
        labels: held, conflict, ...(reviewDiameterCrossing && { reviewDiameterCrossing: true }) });
    }
  });
  return pieces;
}
