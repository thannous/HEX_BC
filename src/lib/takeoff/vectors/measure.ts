import { retainedExistingSegments } from "./retained-existing";
import { measureBranchesAtFaces } from "@/lib/takeoff/vectors/branch-faces";
import type { MaterialCode, NetworkCode } from "@/lib/takeoff/trade-keys";
import { isMeasuredNetwork, type GroupClass } from "@/lib/takeoff/vectors/classify";
import {
  SegmentIndex,
  axisNeighbours,
  boxContains,
  pointsToMetres,
  segmentLength,
  type Box,
  type Segment,
} from "@/lib/takeoff/vectors/geometry";
import { withoutTerminalSymbols, type TerminalMark } from "@/lib/takeoff/vectors/terminal-symbols";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { commonNetwork, completeLegendMaterials, networksJoin, type PageLegend } from "@/lib/takeoff/vectors/legend";
import { joinDashSeries } from "@/lib/takeoff/vectors/pipe-dashes";
import { hasPipeSpecification, railCallouts, specificationsConflict } from "@/lib/takeoff/vectors/pipe-callouts";
import { straightPathIds } from "@/lib/takeoff/vectors/pipe-insulation";
import { closedOutlineBands } from "@/lib/takeoff/vectors/pipe-outlines";
import { passesProfile, recordFirstBores, type BoreHints } from "@/lib/takeoff/vectors/pipe-profile";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { removeRepeatedPipeStrokes, runSegment, trimEnclosedTint } from "@/lib/takeoff/vectors/pipe-strokes";
import type { SizeNotation } from "@/lib/takeoff/vectors/vocabulary";
import { findDiagramFrames } from "@/lib/takeoff/vectors/drawing-frames";
import { darkLeaderIndex, traceLeaderTips } from "@/lib/takeoff/vectors/label-leaders";
import { ANGLE_SPAN, BAND_GAP_PT, BAND_MAX_PT, JOIN_PT, LEADER_REACH_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { bundle, dropCapsAndFittings, dropParentDoubles, type RawSegment, type Run } from "@/lib/takeoff/vectors/run-bundling";
import { attachLabels, fitsNetwork, splitAtLabelChanges, type Attachment } from "@/lib/takeoff/vectors/run-labels";

export { drawingFrames, findDiagramFrames } from "@/lib/takeoff/vectors/drawing-frames";
export { leaderTips } from "@/lib/takeoff/vectors/label-leaders";
export { LABEL_FAMILY, LABEL_VOTES, TIP_PRECISION_PT, classifyByLabels } from "@/lib/takeoff/vectors/label-votes";
export { BAND_GAP_PT, BAND_MAX_PT, JOIN_PT, LABEL_CUT_MIN_PT, LEADER_REACH_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
export { bundle, dropCapsAndFittings, dropParentDoubles, type RawSegment, type Run } from "@/lib/takeoff/vectors/run-bundling";

// Network lengths of a page (TI-662 step 4). A pipe is drawn as a band: two
// outlines and up to three tints, so the stroke length of a network is 2 to 4
// times its length. The measure takes the centreline:
// - the segments of each network's groups (networks apart) are put in angle classes (consecutive
//   orientations within 0.5°, a class spanning at most 3°, 0 and π being one
//   orientation), then in local offset clusters (strokes within BAND_GAP_PT
//   across that overlap along, a cluster at most BAND_MAX_PT wide), then in runs (intervals along the
//   direction merged across gaps up to RUN_GAP_PT): a run's length is the
//   union of its intervals, so overlapping or duplicated strokes count once;
// - the edges of a closed outline drawn over its own fill that face each other across its inside are the sides
//   of one band, however far apart within BAND_MAX_PT, cut where its axis ends or turns (TI-751,
//   pipe-outlines.ts); the edges closing it then lie across its end, dropped as caps below. The strokes of its
//   network between its sides and along them are the band's, and so are those just outside its sides, within
//   BAND_GAP_PT, the whole within BAND_MAX_PT, as for any band. An outline lying within another and meeting it
//   along (drawn twice, an insulation outline, a reducer's two sections) is the same band; two outlines whose
//   widths only partly overlap are two. Two pipes inside an outline (inner outlines, or strokes further apart
//   than BAND_GAP_PT) make it a sleeve: its edges are ordinary strokes. Without a fill, a closed stroke keeps
//   its strokes (a loop of single-line pipe);
// - dashes drawn one by one (three runs or more of up to 20 pt, of one pen and network, on one line end to end,
//   blanks of 1 to 10 pt and regular, dashes 1.5 times longer) are one run from the first dash to the last, blanks
//   included (TI-752, pipe-dashes.ts); a blank that breaks their pitch, or a dash off the line from the first dash to
//   the last (a curve), ends the pipe. Along half their length, beside another such series, inside a run of their
//   network or within BAND_GAP_PT of its edge, or beside such a run with a third line of the network beyond either
//   along the stretch the three share, they draw that pipe (a band's edges, a tint, a centre line, an insulation's
//   edges) and stay as drawn; alone beside a pipe, further out, they are a pipe;
// - a run no longer than 2 × BAND_MAX_PT lying across a longer run of its own
//   network (centre within its half width plus 1 pt, at 30° or more) is a cap
//   or a fitting outline, not pipe; a short pipe of another network is kept;
// - a pipe whose strokes fall in a parent network and one of its members (the
//   outlines read as a supply by its labels, the tint as its parent by the
//   legend) is one pipe: the part of a parent's run that lies along a member's
//   run, its axis within the larger of half the member's band width and
//   RUN_GAP_PT of the member's axis, is the member's and is dropped from the
//   parent's run; the rest stays the parent's. Pipes of unrelated networks side
//   by side stay two pipes. Limit: a label naming only the parent, printed on
//   such a pipe, no longer attaches to it (a parent's label never fits a
//   member's run): the pipe stays « à revoir », or that label goes to the
//   nearest other run of the parent within its reach;
// - strokes in the legend boxes or in a diagram frame (a dark closed rectangle,
//   its four corners drawn, of 0.3 % to 40 % of the page holding network strokes but almost no
//   background: grey or near-white length under 5 % of the network length)
//   are not measured: samples, details and schematics are not at scale (a
//   frame is never a network stroke and is at least 10 band widths on each side);
// - labels (labels.ts) attach to a run of their network: by a leader (a dark
//   stroke starting at the label's box, along it as an underline or away from
//   it, never a wall that only passes under the label, followed over up to
//   5 joins of its PDF subpath, whose far end lies within LEADER_REACH of the run), else
//   inline (the nearest run parallel to the label within 10°, 2.5 label heights away);
//   a label without network attaches to none (« à revoir »), a label without
//   DN only decides the network of a shared colour;
// - a run whose labels disagree on DN, its notation (« DN 100 » and « Ø 100 »
//   are two sizes: TI-683), material or insulation (sections of one
//   network touching end to end at a reducer) is cut between each two
//   disagreeing labels: at the stroke end nearest their middle, or at that
//   middle when no stroke ends between them. Labels within LABEL_CUT_MIN_PT of
//   each other along the run (printed at the same place) are one place, never
//   cut apart: a place whose labels disagree leaves its piece DN null
//   (« conflict », « à revoir »), given no DN but letting a DN pass through it
//   to the runs beyond, and the run is still cut between that place and a
//   clear label further along;
// - DN and material go from labelled runs to connected runs (an end within
//   JOIN_PT of another run) of the same network, or of a parent and one of its
//   members (EUV and EU or EV, HW and HW-S or HW-R: PARENT_NETWORK), never
//   between two members (EU and EV are two pipes), even through their parent:
//   a DN carries the network its label names (« EU - PVC DN 40 » on an EU/EV
//   run reaches EU runs, never EV ones), or the network holding every one its
//   run's agreeing labels name (« EU » and « EU/EV », or « EU » and « EV »:
//   EU/EV, whatever their order); nearest label first (in joins), and of
//   labels as near, one naming the run's own network; each network carried
//   goes its own way (a run another network's DN reached first still passes
//   this one on to the runs it may reach); a run reached by none keeps DN null
//   (« à revoir »).
//   A run of a shared legend colour takes the network of its component's
//   labels among its candidates, else stays « à revoir ».
// Network strokes are those of a measured network (classify.ts
// isMeasuredNetwork): a Decisions network under its accepted margin is a proposal, neither
// measured, nor a network for the frames and leaders.
// Real lengths: sheet points × 25.4/72 mm × the page's denominator; null when
// the page scale is not measurable.
// Totals keep the network, material, size and printed notation (TI-683).

// 11: count band outlines once and stop an inferred size at a visible change of bore.
// 12: a closed outline drawn over its own fill is one band between the edges facing each other across its inside (TI-751).
// 13: dashes drawn one by one, of regular pitch, are one pipe from the first dash to the last (TI-752).
// 14: bound a pair of waste branches by their terminal marks and the faces of a mixed-bore fitting.
// 15: remove only the explicitly retained original pipe from the measured scope.
// 16: a printed centre and both concentric rail pairs give one insulated pipe axis.
// 17: select symmetric rail pairs when parallel jackets overlap or share an edge.
// 18: a size leader exactly at an unjoined crossing leaves its diameter for review.
// 19 (TI-662): complete a missing material from the matching legend sample and keep its source.
export const MEASURE_RULE_VERSION = 19;

export type NetworkRun = {
  materialLegend?: string;
  scale_zone?: number;
  reviewExtent?: true;
  reviewDiameterCrossing?: true;
  network: NetworkCode | null;
  candidates: NetworkCode[];
  /** Centreline in page space. */
  segment: Segment;
  length_pt: number;
  width_pt: number;
  dn: number | null;
  /** The notation its label prints the size in (TI-683); absent from a reading of before, whose sizes print « DN n ». */
  notation?: SizeNotation | null;
  material: MaterialCode | null;
  insulated: boolean;
  label: string | null;
  /** « conflict »: two of its labels disagree at the same place along it; DN stays null (« à revoir »), a DN passes through it. */
  attached: "label" | "propagated" | "conflict" | null;
};

export type MeasuredNetwork = {
  materialLegend?: string;
  scale_zone?: number;
  reviewExtent?: true;
  network: NetworkCode;
  material: MaterialCode | null;
  dn: number | null;
  /** The notation of its size, as its runs' labels print it: « DN 100 » and « Ø 100 » are two totals (TI-683). */
  notation?: SizeNotation | null;
  /** Length of the runs the labels say are insulated (part of length_pt). */
  insulated_pt: number;
  insulated_m: number | null;
  runs: number;
  length_pt: number;
  length_m: number | null;
};

export type NetworkMeasure = {
  rule_version: number;
  runs: NetworkRun[];
  totals: MeasuredNetwork[];
  scopeReviewNetworks?: NetworkCode[];
  excluded: { legend_boxes: Box[]; diagram_frames: Box[]; segments: number };
  labels: { blocks: number; attached: number; unattached: number; superposed: number; incomplete: number };
};

export function measureNetworks(input: {
  model: PageModel;
  classes: readonly GroupClass[];
  legend: PageLegend;
  labels: readonly LabelBlock[];
  denominator: number | null;
  viewFrame?: Box | null;
}): NetworkMeasure {
  const { model, classes } = input;
  const frames = findDiagramFrames(model, classes, input.viewFrame);
  const excludedBoxes = [...input.legend.boxes, ...frames];
  const read: number[] = [];
  let excluded = 0;
  model.segments.forEach((segment, id) => {
    const entry = classes[model.segmentGroup[id]];
    if (!isMeasuredNetwork(entry) && entry.candidates.length === 0) return;
    // A near-white stroke of a network layer is background drawn in that layer, never pipe.
    if (model.segmentNearWhite[id]) return;
    const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    if (excludedBoxes.some((box) => boxContains(box, mid))) {
      excluded += 1;
      return;
    }
    if (segmentLength(segment) > 1e-6) read.push(id);
  });
  const width = Math.max(model.extraction.width, 1);
  const leaders = darkLeaderIndex(model, classes, width);
  const { excluded: retained, review: scopeReview } = retainedExistingSegments(model, classes, input.labels, read,
    block => traceLeaderTips(block, leaders, "size").map(trace => trace.tip), LEADER_REACH_PT);
  excluded += retained.size;
  // A closed outline is its band: the edges facing each other across its inside are its two sides, cut to its axis.
  const outlines = closedOutlineBands(model, new Set(retained.size ? read.filter(id => !retained.has(id)) : read), { angle: ANGLE_SPAN, width: BAND_MAX_PT });
  const straight = straightPathIds(model);
  const raw = read.map((id): RawSegment => {
    const entry = classes[model.segmentGroup[id]];
    const side = outlines.get(id);
    return { segment: side?.segment ?? model.segments[id], network: isMeasuredNetwork(entry) ? entry.class : null, candidates: entry.candidates,
      style: model.segmentStyle[id], band: side?.band, straight: straight[id], ...(retained.has(id) && { retained: true }) };
  });
  // Networks are bundled apart: two pipes of different networks side by side never make one run.
  const byNetwork = new Map<string, RawSegment[]>();
  for (const entry of raw) {
    const network = entry.network ?? `?${entry.candidates.join("+")}`;
    const key = `${network}:${JSON.stringify(model.extraction.groups[entry.style].layer)}`;
    const list = byNetwork.get(key);
    if (list) list.push(entry);
    else byNetwork.set(key, [entry]);
  }
  // A cap or a fitting outline lies across a pipe of its own network: another network's short pipe is pipe.
  // A parent's run on a member's axis is that member's pipe drawn again: it counts once, as the member.
  const terminals: TerminalMark[] = [];
  const independentlyMarked = railCallouts(raw, input.labels, width, LEADER_REACH_PT, block => (block.unlistedTarget?.retargeted ? [block.unlistedTarget.tip] : traceLeaderTips(block, leaders, "size").map(trace => trace.tip)), fitsNetwork);
  const bundleMarked = (segments: readonly RawSegment[]) => bundle(segments, independentlyMarked, retained.size ? scopeReview : undefined);
  const bands = [...byNetwork.keys()].sort().flatMap((key) => dropCapsAndFittings(bundleMarked(withoutTerminalSymbols(byNetwork.get(key) ?? [], model.extraction.groups, BAND_MAX_PT, terminals))));
  // Distinct specifications at the two printed leader tips identify separate pipes. A station outside the
  // other trace does not say which pipe occupies their common footprint.
  const described = input.labels.filter(hasPipeSpecification);
  let originalLabels: Attachment[][] | undefined;
  const independentlyLabelled = (a: number, b: number) => {
    if (described.length < 2) return false;
    originalLabels ??= attachLabels(bands, leaders, described, width, model.groupOf, true).labels;
    if (!originalLabels[a].length || !originalLabels[b].length) return false;
    const over = (entries: Attachment[], run: Run, other: Run) => entries.filter(({ t }) => {
      const x = t * run.u.x + run.offset * run.n.x, y = t * run.u.y + run.offset * run.n.y;
      const projected = x * other.u.x + y * other.u.y;
      return projected >= other.a - RUN_GAP_PT && projected <= other.b + RUN_GAP_PT;
    }).map(entry => entry.block.label);
    const left = over(originalLabels[a], bands[a], bands[b]), right = over(originalLabels[b], bands[b], bands[a]);
    return left.length > 0 && right.length > 0 && left.every(l => right.every(r => specificationsConflict(l, r)));
  };
  const tolerance = { angle: ANGLE_SPAN, band: BAND_MAX_PT, gap: RUN_GAP_PT };
  const repeated = removeRepeatedPipeStrokes(bands, model.extraction.groups, width, tolerance, bundleMarked, independentlyLabelled);
  // Dashes drawn one by one, of regular pitch, are one pipe from the first dash to the last (pipe-dashes.ts).
  const distinct = joinDashSeries(repeated, width, { ...tolerance, edge: BAND_GAP_PT });
  const bundled = dropParentDoubles(distinct, width);
  const attached = attachLabels(bundled, leaders, input.labels, width, model.groupOf);
  const pieces = splitAtLabelChanges(bundled, attached.labels, attached.crossings);
  const runs = pieces.map((piece) => piece.run);
  const segments = runs.map(runSegment);
  const runIndex = new SegmentIndex(segments, width);
  const result: NetworkRun[] = runs.map((run, id) => ({
    network: run.network, candidates: [...run.candidates].sort(), segment: segments[id], length_pt: run.b - run.a, width_pt: run.width,
    ...(pieces[id].reviewDiameterCrossing && { reviewDiameterCrossing: true }),
    dn: null, notation: null, material: null, insulated: false, label: null, attached: pieces[id].conflict ? "conflict" : null,
  }));
  const attachedLabels = attached.count;
  const incomplete = input.labels.filter((block) => block.label.dn === null || block.label.network === null).length;
  // The label of each run: one with a DN when there is one (all of a piece's DN-bearing labels agree), and the
  // network its DN carries: the one containing every network its DN-bearing labels name (« EU » and « EU/EV »: EU/EV).
  const labelled = new Map<number, { block: LabelBlock; networks: NetworkCode[] }>();
  pieces.forEach((piece, id) => {
    for (const { block } of piece.labels) {
      if (block.label.network === null) continue;
      const known = labelled.get(id);
      if (!known) labelled.set(id, { block, networks: [] });
      else if (known.block.label.dn === null && block.label.dn !== null) known.block = block;
      if (block.label.dn !== null && block.label.network !== null) labelled.get(id)?.networks.push(block.label.network);
    }
  });
  const neighbours = axisNeighbours(runIndex, JOIN_PT, id => result[id].width_pt);
  // Shared colours: the network of the labels of the component, among its candidates.
  const component = result.map(() => -1);
  let components = 0;
  result.forEach((_, id) => {
    if (component[id] >= 0) return;
    const queue = [id];
    component[id] = components;
    while (queue.length) {
      const current = queue.shift() as number;
      // A component joins runs of one network, or shared-colour runs of the same candidates: never across networks.
      const same = (other: NetworkRun) => (result[current].network !== null ? other.network === result[current].network
        : other.network === null && other.candidates.join() === result[current].candidates.join());
      for (const next of neighbours[current]) if (component[next] < 0 && same(result[next])) {
        component[next] = components;
        queue.push(next);
      }
    }
    components += 1;
  });
  // Every label attached to the component counts: two candidates named on one run leave it « à revoir ».
  const componentNetwork = new Map<number, NetworkCode | null>();
  pieces.forEach((piece, id) => {
    const run = result[id];
    for (const { block } of piece.labels) {
      if (run.network !== null) continue;
      if (block.label.network === null) {
        if (block.unlistedTarget) componentNetwork.set(component[id], null);
        continue;
      }
      if (!run.candidates.includes(block.label.network)) continue;
      const known = componentNetwork.get(component[id]);
      componentNetwork.set(component[id], known === undefined || known === block.label.network ? block.label.network : null);
    }
  });
  result.forEach((run, id) => {
    const decided = componentNetwork.get(component[id]) ?? null;
    if (run.network === null && decided !== null && run.candidates.includes(decided)) run.network = decided;
  });
  // DN and material: from labelled runs to connected runs of the same network, or of a parent and its members
  // (never two members, even through their parent's run: a DN carries its label's network), nearest first
  // (breadth first, one join at a time; of the DN reaching a run at once, one of the run's own network first).
  // Each network carried goes its own way: a run another network's DN reached first still lets this one pass on.
  // A conflict run keeps DN null but lets the DN pass on to the runs beyond it.
  type MappedBand = { component: number; groups: readonly number[] };
  type Carried = { network: NetworkCode | null; dn: number; notation: SizeNotation | null; material: MaterialCode | null; insulated: boolean;
    label: string; sizeKey: string; mappedBand?: MappedBand };
  const mappedBands = new Map<number, MappedBand>();
  const permitsSize = (run: Run, sizeKey: string) => {
    const widths = run.labelledWidths?.get(sizeKey);
    return !widths || [...widths].some(width => passesProfile(width, run.profileWidth));
  };
  const passed = new Set<string>();
  const pass = (id: number, network: NetworkCode | null) => `${id}|${network ?? ""}`;
  let frontier: Array<{ id: number; carried: Carried }> = [];
  for (const [id, { block, networks }] of labelled) {
    const run = result[id];
    if (block.label.dn === null || run.attached === "conflict") continue;
    run.dn = block.label.dn;
    run.notation = block.label.notation;
    run.material = block.label.material;
    run.insulated = block.label.insulated;
    run.label = block.text;
    run.attached = "label";
    const network = commonNetwork(networks) ?? run.network;
    const sizeKey = JSON.stringify([run.material, run.dn, run.notation]);
    const { labelledWidths, profileWidth } = runs[id];
    if (labelledWidths && typeof profileWidth === "number") {
      const widths = labelledWidths.get(sizeKey) ?? new Set<number>();
      widths.add(profileWidth);
      labelledWidths.set(sizeKey, widths);
    }
    passed.add(pass(id, network));
    const mappedBand = runs[id].network === null && block.unlistedTarget && run.network === block.label.network
      ? { component: component[id], groups: block.unlistedTarget.groups } : undefined;
    frontier.push({ id, carried: { network, dn: run.dn, notation: run.notation ?? null, material: run.material, insulated: run.insulated,
      label: block.text, sizeKey, mappedBand } });
  }
  while (frontier.length > 0) {
    // Of each network carried to a run at once, the first; the run's DN: of its own network first.
    const offers = new Map<number, Map<NetworkCode | null, Carried>>();
    for (const { id: current, carried } of frontier) {
      for (const next of neighbours[current]) {
        const run = result[next];
        // A labelled run keeps its own DN (its seed already passed it for its own network) but lets the others go on.
        if (passed.has(pass(next, carried.network))) continue;
        if (!networksJoin(result[current].network, run.network) || !networksJoin(carried.network, run.network)) continue;
        const nextRun = runs[next];
        if (!passesProfile(runs[current].profileWidth, nextRun.profileWidth)) continue;
        // A tee may also touch both faces. An indirect path does not carry an
        // explicitly sized bore into a different section of that same axis.
        if (!permitsSize(nextRun, carried.sizeKey)) continue;
        const known = offers.get(next) ?? new Map<NetworkCode | null, Carried>();
        if (!known.has(carried.network)) known.set(carried.network, carried);
        offers.set(next, known);
      }
    }
    const firstBores: { hints: BoreHints; size: string; width: number }[] = [];
    for (const [next, offersByNetwork] of offers) {
      const { labelledWidths, profileWidth } = runs[next];
      if (!labelledWidths || typeof profileWidth !== "number") continue;
      for (const carried of offersByNetwork.values()) {
        firstBores.push({ hints: labelledWidths, size: carried.sizeKey, width: profileWidth });
      }
    }
    recordFirstBores(firstBores);
    frontier = [];
    for (const [next, carriedBy] of offers) {
      const run = result[next];
      for (const [network, carried] of carriedBy) {
        if (!permitsSize(runs[next], carried.sizeKey)) {
          carriedBy.delete(network);
          continue;
        }
        passed.add(pass(next, network));
        frontier.push({ id: next, carried });
      }
      if (run.attached !== null || run.reviewDiameterCrossing || !carriedBy.size) continue;
      const carried = carriedBy.get(run.network) ?? (carriedBy.values().next().value as Carried);
      run.dn = carried.dn;
      run.notation = carried.notation;
      run.material = carried.material;
      run.insulated = carried.insulated;
      run.label = carried.label;
      run.attached = "propagated";
      if (carried.mappedBand) mappedBands.set(next, carried.mappedBand);
    }
  }
  completeLegendMaterials(input.legend, model.extraction.groups, runs, result);
  // A mapped tint can be measured before its shared outlines have a network. Now that the component is resolved,
  // keep its centreline where the tint took that same callout, and measure only the tint's uncovered lengths.
  const trimmed = new Map<number, NetworkRun[]>();
  for (const [id, mappedBand] of mappedBands) {
    const run = result[id];
    const tint = runs[id];
    if (tint.network === null || tint.styles.length !== 1 || tint.width > RUN_GAP_PT) continue;
    const tintGroup = model.groupOf[tint.styles[0]];
    const { source } = classes[tintGroup];
    if ((source !== "document" && source !== "user") || !mappedBand.groups.includes(tintGroup)) continue;
    const outlines = neighbours[id].filter((other) => {
      const outline = result[other];
      return component[other] === mappedBand.component && outline.network === run.network && outline.width_pt > 0
        && outline.dn === run.dn && outline.notation === run.notation && outline.material === run.material && outline.insulated === run.insulated;
    }).map((other) => runs[other]);
    const isMappedOutline = (style: number) => {
      const group = model.groupOf[style];
      return classes[group].sharedLabelStyle === true && mappedBand.groups.includes(group);
    };
    const parts = trimEnclosedTint(tint, outlines, model.extraction.groups, tolerance, isMappedOutline);
    if (parts.length !== 1 || parts[0] !== tint) {
      trimmed.set(id, parts.map(part => ({ ...run, segment: runSegment(part), length_pt: part.b - part.a })));
    }
  }
  const edits = measureBranchesAtFaces(runs, result, neighbours, terminals, raw, model.extraction.groups, JOIN_PT, trimmed);
  const measuredRuns = edits.size ? result.flatMap((row, id) => edits.get(id) ?? [row]) : result;
  const totals = new Map<string, MeasuredNetwork>();
  for (const run of measuredRuns) {
    if (run.network === null) continue;
    const key = JSON.stringify([run.network, run.material, run.dn, run.notation ?? null, run.reviewExtent ?? false]);
    const total = totals.get(key) ?? { ...(run.reviewExtent && { reviewExtent: true as const }), network: run.network, material: run.material, dn: run.dn, notation: run.notation ?? null, runs: 0,
      length_pt: 0, length_m: null, insulated_pt: 0, insulated_m: null };
    total.runs += 1;
    if (run.materialLegend && !total.materialLegend) total.materialLegend = run.materialLegend;
    total.length_pt += run.length_pt;
    if (run.insulated) total.insulated_pt += run.length_pt;
    totals.set(key, total);
  }
  const measured = [...totals.values()].map((total) => ({
    ...total, length_pt: Math.round(total.length_pt * 100) / 100, insulated_pt: Math.round(total.insulated_pt * 100) / 100,
    length_m: input.denominator === null ? null : Math.round(pointsToMetres(total.length_pt, input.denominator) * 1000) / 1000,
    insulated_m: input.denominator === null ? null : Math.round(pointsToMetres(total.insulated_pt, input.denominator) * 1000) / 1000,
  })).sort((left, right) => right.length_pt - left.length_pt);
  return {
    ...(scopeReview.size && { scopeReviewNetworks: [...scopeReview].sort() }),
    rule_version: MEASURE_RULE_VERSION, runs: measuredRuns, totals: measured,
    excluded: { legend_boxes: [...input.legend.boxes], diagram_frames: frames, segments: excluded },
    labels: { blocks: input.labels.length, attached: attachedLabels, unattached: input.labels.length - attachedLabels,
      superposed: input.labels.filter((block) => block.superposed).length, incomplete },
  };
}
