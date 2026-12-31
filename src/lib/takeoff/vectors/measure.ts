import { measureTubes, runsBesideTubes, straysBeside } from "@/lib/takeoff/vectors/tubes/tube-runs";
import { retainedExistingSegments } from "./retained-existing";
import { attachBareSizes } from "@/lib/takeoff/vectors/bare-sizes";
import { measureBranchesAtFaces } from "@/lib/takeoff/vectors/branch-faces";
import { isAirNetwork, type MaterialCode, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { airDuctBand, isAirDuct, joinDuctEnds, labelledSharedDucts } from "@/lib/takeoff/vectors/air-ducts";
import { isMarked, isMeasuredNetwork, type GroupClass } from "@/lib/takeoff/vectors/classify";
import {
  SegmentIndex,
  axisNeighbours,
  boxContains,
  pointsToMetres,
  segmentLength,
  type Box,
  type Segment,
} from "@/lib/takeoff/vectors/geometry";
import { labelFrameStrokes } from "@/lib/takeoff/vectors/label-frames";
import { riserArrowStrokes } from "@/lib/takeoff/vectors/riser-arrows";
import { withoutTerminalSymbols, type TerminalMark } from "@/lib/takeoff/vectors/terminal-symbols";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { commonNetwork, completeLegendMaterials, type PageLegend } from "@/lib/takeoff/vectors/legend";
import { connectPipeRuns } from "./pipe-continuity";
import { gapLabels, type PipeBridge } from "./pipe-gaps";
import { joinDashSeries, joinDottedLines, type Dot } from "@/lib/takeoff/vectors/pipe-dashes";
import { closedBeside, joinNamedGaps } from "@/lib/takeoff/vectors/pipe-names";
import { joinOwnBlanks } from "@/lib/takeoff/vectors/pipe-own-blank";
import { dropRepeatedBoxes } from "@/lib/takeoff/vectors/repeated-boxes";
import { inOtherPens, runsAcrossGaps } from "@/lib/takeoff/vectors/size-gaps";
import { spreadSizes, type SizeSeed } from "@/lib/takeoff/vectors/size-spread";
import { hasPipeSpecification, railCallouts, specificationsConflict } from "@/lib/takeoff/vectors/pipe-callouts";
import { straightPathIds } from "@/lib/takeoff/vectors/pipe-insulation";
import { isHeldWhole } from "@/lib/takeoff/vectors/doubts";
import { hotWaterReturns } from "@/lib/takeoff/vectors/hot-water-returns";
import { loosePieces } from "@/lib/takeoff/vectors/loose-pieces";
import { closedOutlineBands, triangleSeams, wideLineBands } from "@/lib/takeoff/vectors/pipe-outlines";
import { pageStrokes, readStrokes, type PageModel, type PageStrokes } from "@/lib/takeoff/vectors/page-model";
import { cutBackgroundRuns } from "@/lib/takeoff/vectors/background-runs";
import { fadedStyles } from "@/lib/takeoff/vectors/faded-strokes";
import { strokesInBodies } from "@/lib/takeoff/vectors/pipe-bodies";
import { removeRepeatedPipeStrokes, runSegment, trimEnclosedTint } from "@/lib/takeoff/vectors/pipe-strokes";
import { foldSubNetwork, isDuctSectionLabel, isDuctSizeAlone, preferredSpelling, subNetworkOfLabel, type SizeNotation } from "@/lib/takeoff/vectors/vocabulary";
import { findDiagramFrames, findLegendFrames, isLegendTitle } from "@/lib/takeoff/vectors/drawing-frames";
import { sampleColumns } from "@/lib/takeoff/vectors/legend-samples";
import { labelledLines } from "@/lib/takeoff/vectors/labelled-lines";
import { levelLeaderStrokes } from "@/lib/takeoff/vectors/level-leaders";
import { titleBlocks } from "@/lib/takeoff/vectors/title-block";
import { darkLeaderIndex, traceLeaderTips } from "@/lib/takeoff/vectors/label-leaders";
import { ANGLE_SPAN, BAND_GAP_PT, BAND_MAX_PT, JOIN_PT, LEADER_REACH_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { bundle, clippedAt, dropCapsAndFittings, dropParentDoubles, PIPE_BAND, type RawSegment, type Run } from "@/lib/takeoff/vectors/run-bundling";
import { dropCoveredRuns, joinPipeEdges } from "@/lib/takeoff/vectors/pipe-edges";
import { sizePrintedAlong } from "@/lib/takeoff/vectors/sized-strokes";
import { symbolStrokes } from "@/lib/takeoff/vectors/symbol-strokes";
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
//   DN only decides the network of a shared colour; a label whose leader's tip
//   touches a detached tint (held from the votes, label-votes.ts) attaches by
//   that tip alone, to a run of its own network (or its parent) whose band
//   holds the tip (axis within half its width plus INK_TOLERANCE), never
//   inline, to a shared colour or at a crossing; it is fallback evidence:
//   it never cuts a run, a piece holding a label attached directly drops it,
//   and held labels alone size a piece (DN; material, insulation each when
//   they all print it the same), « conflict » when their DN differ;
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
//   EU/EV, whatever their order); nearest label first along the pipe (drawn
//   length: a bend changes no diameter), and of labels as near, one naming
//   the run's own network, then the first; at a tee a DN goes straight on
//   before it turns into a branch, and a branch no DN reached straight takes
//   the DN of the pipe it leaves as « inherited » (when the network prints
//   more than one size: size-spread.ts); each network carried goes its own
//   way (a run another network's DN reached first still passes this one on
//   to the runs it may reach); a run reached by none keeps DN null (« à revoir »).
//   A run of a shared legend colour takes the network of its component's
//   labels among its candidates, else stays « à revoir ».
// Network strokes are those of a measured network (classify.ts
// isMeasuredNetwork): a Decisions network under its accepted margin is a proposal, neither
// measured, nor a network for the frames and leaders.
// Real lengths: sheet points × 25.4/72 mm × the page's denominator; null when
// the page scale is not measurable.
// Totals keep the network, material, size and printed notation (TI-683), and the sub-network the runs' labels print
// (rule 23).

// 11: count band outlines once and stop an inferred size at a visible change of bore.
// 12: a closed outline drawn over its own fill is one band between the edges facing each other across its inside (TI-751).
// 13: dashes drawn one by one, of regular pitch, are one pipe from the first dash to the last (TI-752).
// 14: bound a pair of waste branches by their terminal marks and the faces of a mixed-bore fitting.
// 15: remove only the explicitly retained original pipe from the measured scope.
// 16: a printed centre and both concentric rail pairs give one insulated pipe axis.
// 17: select symmetric rail pairs when parallel jackets overlap or share an edge.
// 18: a size leader exactly at an unjoined crossing leaves its diameter for review.
// 19 (TI-662): complete a missing material from the matching legend sample and keep its source.
// 20 (TI-788): a label whose leader touches a detached tint gives its DN to the pipe of its own network whose band holds the tip.
// 21 (TI-788): a DN goes to the nearest runs by drawn length, straight on at tees; a branch inherits the DN of the pipe it leaves.
// 22 (TI-788 review): a held label is fallback evidence; a size starts at its label's station; ties by geometry; a
// leg overshooting its corner is no tee; a branch is inherited where its network prints several diameters on the page.
// 23: a total keeps the sub-network its runs' labels print in their head (« EF-Nord » of an EF run, vocabulary.ts
// networkOfHead), spelled as most of its runs print it; two sub-networks of one network are two totals, a run without one
// stays in the network's own. A run's own label without DN keeps naming its sub-network when a size reaches it.
// 24 (air ducts, lot 1): an air duct's strokes are bundled in a band as wide as the widest duct its page prints
// (air-ducts.ts airDuctBand), its joints dropped as a pipe's caps; ducts meeting at an elbow or a tee end at the crossing
// of their axes (joinDuctEnds); a duct takes an air label or a size printed alone (« 400x200 », « Ø 200 »), a pipe neither.
// 25: record the blanks between dashes. Rejoin isolated, compatible ends only across a proven interruption.
// 26: where the labels of a page prove that its pipes are drawn at their true width, each is measured on the axis of its
// two edges and takes its diameter from their spacing (tubes/read-tubes.ts); the other strokes of its networks wait
// for review (tube-runs.ts runsBesideTubes), while a network the page draws in single line is read as before.
// 27: a pipe drawn at its true width goes on to the axis of the riser it meets and of the pipe it leaves, as it did at an
// elbow (tube-runs.ts TO_THE_AXIS).
// 28: the slanted arrows a sheet draws at its risers in the pen of their network are no pipe; each still leads the name
// written along it to the pipe it leaves (riser-arrows.ts).
// 29: in a colour the legend gives to several networks, what a member says of it goes to the strokes no label names
// (classify.ts `rest`); the labelled ones keep their network.
// 30: a size printed without its network, along a pipe or at the end of its leader, is that pipe's where nothing on the page
// says otherwise (bare-sizes.ts), and a size goes on past the gaps of its pipe's line (size-gaps.ts). In a pen the page does
// not decide, the line a complete label is written on, in its own ink, is that pipe (labelled-lines.ts).
// 31: a length drawn only in the grey another network's layer proves to be the background waits for review, its size kept
// (faded-strokes.ts `held`, background-runs.ts): one total for each network, whatever its sizes.
// 32: three more reasons hold a length, removing none of it: the edges of a filled surface as wide as a duct, a size printed
// along it without its network or the elbows of a round one in it (symbol-strokes.ts), the second colour of a hot-water layer
// where it runs beside the first (hot-water-returns.ts), the small strokes that touch no pipe (loose-pieces.ts). A length so
// held keeps its insulation, held with it.
// 33: where the pipes are drawn at their true width, a label looks for its two edges in its own ink where the page writes its labels
// so. In an ink that writes none, they are a pipe where the labels that find none in theirs mostly point at it, else held
// (tubes/read-tubes.ts); clay is as wide as its maker says, concrete as the page draws it (tubes/outer-diameters.ts). A passage
// longer than a manhole, which may be the ground between two works, waits for review unless the name of the pipe fills it
// (tubes/read-tubes.ts), as does what the pipes leave of a stroke, the end of a branch at its manhole and small strokes whose ink
// touches (tubes/tube-runs.ts).
// Also in 33: an arrow drawn as the others of its sheet is no pipe, whatever its ends touch (riser-arrows.ts).
export const MEASURE_RULE_VERSION = 33;

/**
 * Why a length is only to be checked: strokes no pipe explains (true), or a reason its line gives (items.ts), one line for
 * each network, sub-network and reason: the grey of the sheet's background, a surface as wide as a duct (symbol-strokes.ts), the second
 * colour of a hot-water layer (hot-water-returns.ts), small strokes that touch no pipe (loose-pieces.ts). « proposed »: a card alone
 * names its pens (pipeline.ts withProposed); its lines keep their sizes, one for each.
 */
export type ReviewExtent = true | "background" | "surface" | "return" | "loose" | "proposed";

export type NetworkRun = {
  /** Portions inferred between printed ends, in sheet points. */
  bridges?: PipeBridge[];
  materialLegend?: string;
  scale_zone?: number;
  reviewExtent?: ReviewExtent;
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
  /**
   * « conflict »: two of its labels disagree at the same place along it; DN stays null (« à revoir »), a DN passes through it.
   * « inherited » (rule 21): a branch given, at a tee, the DN of the pipe it leaves, which no label reached straight on.
   */
  attached: "label" | "propagated" | "inherited" | "conflict" | null;
};

export type MeasuredNetwork = {
  materialLegend?: string;
  scale_zone?: number;
  reviewExtent?: ReviewExtent;
  network: NetworkCode;
  material: MaterialCode | null;
  dn: number | null;
  /** The notation of its size, as its runs' labels print it: « DN 100 » and « Ø 100 » are two totals (TI-683). */
  notation?: SizeNotation | null;
  /**
   * The sub-network its runs' labels print (« EF-Nord » of an EF run: vocabulary.ts subNetworkOfLabel), as the first of
   * its runs prints it; two sub-networks of one network are two totals. Absent without one, and from readings of before.
   */
  subNetwork?: string;
  /** Length of the runs the labels say are insulated (part of length_pt). */
  insulated_pt: number;
  insulated_m: number | null;
  /** Length of its branches whose DN is inherited at a tee (part of length_pt); absent when none, and from rule 19 and before. */
  inherited_pt?: number;
  inherited_m?: number | null;
  /** The pens a card names in its network, by group id, on a « proposed » total alone: no class of the page names them. */
  proposedGroups?: readonly string[];
  runs: number;
  length_pt: number;
  length_m: number | null;
};

export type NetworkMeasure = {
  rule_version: number;
  runs: NetworkRun[];
  totals: MeasuredNetwork[];
  scopeReviewNetworks?: NetworkCode[];
  /** The networks a colour leaves open for strokes a member alone named, or said to be no pipe: any of them may still miss some. */
  settledNetworks?: NetworkCode[];
  excluded: { legend_boxes: Box[]; diagram_frames: Box[]; segments: number };
  labels: { blocks: number; attached: number; unattached: number; superposed: number; incomplete: number };
};

export function measureNetworks(input: {
  model: PageModel;
  classes: readonly GroupClass[];
  legend: PageLegend;
  labels: readonly LabelBlock[];
  /** Labels held at a detached tint (label-votes.ts): fallback evidence of a run's size, never a cut (run-labels.ts). */
  tintHeldLabels?: readonly LabelBlock[];
  denominator: number | null;
  viewFrame?: Box | null;
  /** The strokes of the page around a point, when its reading has indexed them already. */
  allStrokes?: PageStrokes;
  /** The groups a card alone names, by index: what they draw by themselves is « proposed ». */
  proposed?: ReadonlySet<number>;
  /** Filled with the groups whose pipes the labels name, by index: their lines (labelled-lines.ts), and the pipes drawn at their width. */
  spoken?: Set<number>;
}): NetworkMeasure {
  const { model, classes, allStrokes = pageStrokes(input.model) } = input;
  // A diagram frame must contain some network ink. Without any, neither
  // the frame test nor the segment pass below can select a stroke.
  const eligible = classes.map(entry => isMeasuredNetwork(entry) || entry.candidates.length > 0);
  // In a pen the page does not decide, the lines that carry a complete label are the pipe it names (labelled-lines.ts).
  const written = labelledLines(model, classes, input.labels, allStrokes).strokes;
  for (const id of written.keys()) input.spoken?.add(model.segmentGroup[id]);
  const active = eligible.some(Boolean) || written.size > 0;
  const frames = active ? findDiagramFrames(model, classes, input.viewFrame) : [];
  const legendBoxes = active ? [...input.legend.boxes, ...findLegendFrames(model, classes, eligible), ...sampleColumns(model, isLegendTitle)] : input.legend.boxes;
  // The title block of the sheet, whose frame may be drawn in the pen of a network (title-block.ts).
  const titles = active ? titleBlocks(model, (id) => eligible[model.segmentGroup[id]] && !model.segmentNearWhite[id]) : [];
  const excludedBoxes = [...legendBoxes, ...frames, ...titles];
  const inBody = active ? strokesInBodies(model, classes, eligible) : new Set<number>();
  const eligibleStrokes: number[] = [], dots: Dot[] = [];
  let excluded = 0;
  const at = readStrokes(model);
  const { faded, held } = active ? fadedStyles(model, classes) : { faded: new Set<number>(), held: new Set<number>() };
  /** The strokes of a network's pen that draw no pipe: seams of wide lines, framed labels, leaders of levels. */
  const framed = active ? labelFrameStrokes(model, eligible, allStrokes) : null, drawn = framed ? [triangleSeams(model), framed.strokes, levelLeaderStrokes(model, eligible, allStrokes)] : [];
  if (active) model.segmentGroup.forEach((group, id) => {
    if (!eligible[group] && !written.has(id)) return;
    // A near-white stroke of a network layer is background drawn in that layer, never pipe.
    if (model.segmentNearWhite[id]) return;
    if (inBody.has(id) || faded.has(model.segmentStyle[id]) || drawn.some((strokes) => strokes.has(id))) return;
    const segment = at(id);
    const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    if (excludedBoxes.some((box) => boxContains(box, mid))) {
      excluded += 1;
      return;
    }
    if (segmentLength(segment) > 1e-6) eligibleStrokes.push(id);
    else dots.push({ x: segment.x0, y: segment.y0, style: model.segmentStyle[id] });
  });
  // The slanted arrow of a riser is a symbol, drawn in the pen of its network (riser-arrows.ts).
  const arrows = riserArrowStrokes(model, eligibleStrokes, input.labels);
  excluded += arrows.strokes.size;
  const lines = arrows.strokes.size ? eligibleStrokes.filter((id) => !arrows.strokes.has(id)) : eligibleStrokes;
  // So are the circles, arrow heads, valves and letters a network's pen draws (symbol-strokes.ts).
  const sized = sizePrintedAlong(input.labels), { symbols, surfaces } = symbolStrokes(model, lines, sized);
  excluded += symbols.size;
  const read = symbols.size ? lines.filter((id) => !symbols.has(id)) : lines;
  const width = Math.max(model.extraction.width, 1);
  const leaders = input.labels.length || input.tintHeldLabels?.length
    ? { ...darkLeaderIndex(model, classes, width, undefined, false, { arrows: arrows.shafts, leaders: framed?.leaders }), frames: framed?.frames } : { index: new SegmentIndex([], width) };
  const { excluded: retained, review: scopeReview } = retainedExistingSegments(model, classes, input.labels, read,
    block => traceLeaderTips(block, leaders, "size").map(trace => trace.tip), LEADER_REACH_PT);
  excluded += retained.size;
  // A legend colour shared by air networks only is a duct's too, before its labels tell the network (air-ducts.ts isAirDuct).
  const isDuctSegment = (id: number) => {
    const entry = classes[model.segmentGroup[id]];
    return isAirNetwork(entry.class) || (!isMeasuredNetwork(entry) && isAirDuct(null, entry.candidates));
  };
  // An air duct's band is as wide as the widest duct the page prints (air-ducts.ts), a pipe's BAND_MAX_PT.
  const ductBand = airDuctBand(input.labels, input.denominator, { segments: read.filter(isDuctSegment).map((id) => at(id)), width,
    tips: (block) => traceLeaderTips(block, leaders, "size").map((trace) => trace.tip) });
  // A closed outline is its band: the edges facing each other across its inside are its two sides, cut to its axis.
  const outlined = retained.size ? read.filter(id => !retained.has(id)) : read;
  const outlines = closedOutlineBands(model, new Set(outlined.filter(id => !isDuctSegment(id))), { angle: ANGLE_SPAN, width: BAND_MAX_PT });
  const ductOutlined = outlined.filter(isDuctSegment);
  if (ductOutlined.length) {
    for (const [id, side] of closedOutlineBands(model, new Set(ductOutlined), { angle: ANGLE_SPAN, width: ductBand.width })) outlines.set(id, side);
  }
  // So is a wide line printed as two filled triangles: its ends are no pipe across it.
  const wide = wideLineBands(model, new Set(outlined), BAND_MAX_PT);
  for (const [id, side] of wide.sides) outlines.set(id, side);
  const straight = read.length ? straightPathIds(model, eligible) : [];
  const clipped = new Map<number, number>();
  if (read.length) model.extraction.paths.forEach((path, id) => {
    const start = model.pathSegment[id];
    if (!path.clipped || start < 0) return;
    const last = start + path.count - 2;
    if (path.clipped & 1) clipped.set(start, 1);
    if (path.clipped & 2) clipped.set(last, (clipped.get(last) ?? 0) | 2);
  });
  const raw = read.filter((id) => !wide.ends.has(id)).map((id): RawSegment => {
    const entry = classes[model.segmentGroup[id]];
    const side = outlines.get(id);
    return { segment: side?.segment ?? at(id), network: written.get(id) ?? (isMeasuredNetwork(entry) ? entry.class : null), candidates: entry.candidates,
      style: model.segmentStyle[id], band: side?.band, straight: straight[id], ...(clipped.has(id) && { clipped: clipped.get(id) }), ...(retained.has(id) && { retained: true }), ...(surfaces.has(id) && !side && !isDuctSegment(id) && { surface: true }) };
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
  // A duct's section alone (« 400x200 ») names no network: it would mark any pipe's rail. Only an air run takes it.
  const pipeSpecifications = input.labels.filter((block) => !isDuctSectionLabel(block.label));
  const independentlyMarked = railCallouts(raw, pipeSpecifications, width, LEADER_REACH_PT, block => (block.unlistedTarget?.retargeted ? [block.unlistedTarget.tip] : traceLeaderTips(block, leaders, "size").map(trace => trace.tip)), fitsNetwork);
  const bandOf = (segments: readonly RawSegment[]) => (segments[0] && isAirDuct(segments[0].network, segments[0].candidates) ? ductBand : PIPE_BAND);
  const bundleMarked = (segments: readonly RawSegment[]) => bundle(segments, independentlyMarked, retained.size ? scopeReview : undefined, bandOf(segments));
  const bands = [...byNetwork.keys()].sort().flatMap((key) => {
    const segments = byNetwork.get(key) ?? [];
    const band = bandOf(segments);
    return dropCapsAndFittings(bundleMarked(withoutTerminalSymbols(segments, model.extraction.groups, BAND_MAX_PT, terminals)), band === PIPE_BAND ? undefined : band, wide.sides);
  });
  // Distinct specifications at the two printed leader tips identify separate pipes. A station outside the
  // other trace does not say which pipe occupies their common footprint.
  const described = pipeSpecifications.filter(hasPipeSpecification);
  const labelledApart = (set: readonly Run[]) => {
    let own: Attachment[][] | undefined;
    return (a: number, b: number) => {
      if (described.length < 2) return false;
      own ??= attachLabels(set, leaders, described, width, model.groupOf, true).labels;
      if (!own[a].length || !own[b].length) return false;
      const over = (entries: Attachment[], run: Run, other: Run) => entries.filter(({ t }) => {
        const x = t * run.u.x + run.offset * run.n.x, y = t * run.u.y + run.offset * run.n.y;
        const projected = x * other.u.x + y * other.u.y;
        return projected >= other.a - RUN_GAP_PT && projected <= other.b + RUN_GAP_PT;
      }).map(entry => entry.block.label);
      const left = over(own[a], set[a], set[b]), right = over(own[b], set[b], set[a]);
      return left.length > 0 && right.length > 0 && left.every(l => right.every(r => specificationsConflict(l, r)));
    };
  };
  const tolerance = { angle: ANGLE_SPAN, band: BAND_MAX_PT, gap: RUN_GAP_PT };
  const repeated = removeRepeatedPipeStrokes(bands, model.extraction.groups, width, tolerance, bundleMarked, labelledApart(bands));
  // Dashes drawn one by one, of regular pitch, are one pipe from the first dash to the last (pipe-dashes.ts).
  const nearbyLabels = gapLabels(input.labels);
  // A line that writes its name in its gaps (« — EF — EF — ») is one pipe too, names included (pipe-names.ts), and so is
  // a dash-dot line (« — · — »).
  // The dashes first: the two beside a name, joined to it, would be too long for their series.
  const dashed = joinDashSeries(joinDottedLines(repeated, width, dots, RUN_GAP_PT), width, { ...tolerance, edge: BAND_GAP_PT }, input.labels.length ? nearbyLabels : undefined);
  const closed = closedBeside(model, allStrokes, wide.ends), worded = joinNamedGaps(dashed, width, input.labels, closed, model.extraction);
  // And a line whose pen repeats one blank all over the page (pipe-own-blank.ts).
  const named = joinOwnBlanks(worded, model, allStrokes, RUN_GAP_PT, closed, nearbyLabels);
  // The two edges of a pipe drawn at its width are one pipe, on its axis (pipe-edges.ts).
  let onRuns: Attachment[][] | undefined;
  const joined = joinPipeEdges(named, { model, allStrokes, labels: input.labels, denominator: input.denominator, width,
    networks: classes.map((entry) => (isMeasuredNetwork(entry) ? entry.class : null)), apart: labelledApart(named),
    labelsOf: (id) => (onRuns ??= attachLabels(named, leaders, input.labels, width, model.groupOf).labels)[id].map(({ block }) => block) });
  const single = dropCoveredRuns(joined, width, labelledApart(joined));
  // The radiators and the air inlets a pen repeats as closed boxes are no pipe (repeated-boxes.ts).
  const distinct = dropRepeatedBoxes(single, model, allStrokes, wide.ends, sized);
  // The labels held at a detached tint are attached and counted with the others, as fallback evidence of a run's size
  // (splitAtLabelChanges, the seeds below); no other rule sees them.
  const readLabels = input.tintHeldLabels?.length ? [...input.labels, ...input.tintHeldLabels] : input.labels;
  // Ducts meeting at an elbow or a tee end at the crossing of their axes (air-ducts.ts); in a colour air networks share,
  // only when their labels name one network.
  const undoubled = dropParentDoubles(distinct, width);
  const ended = joinDuctEnds(undoubled, labelledSharedDucts(undoubled, (runs) => attachLabels(runs, leaders, readLabels, width, model.groupOf).labels));
  // A pipe drawn in the background's grey ends where its ink changes: a new one in colour may lie over it, or go on from it.
  const bundled = held.size ? cutBackgroundRuns(ended, joined, held) : ended;
  const attached = attachLabels(bundled, leaders, readLabels, width, model.groupOf);
  // A size printed without its network, along a pipe whose network is read (bare-sizes.ts).
  const bareSizes = attachBareSizes({ model, allStrokes, classes, runs: bundled, labels: input.labels, leaders, sized: attached.labels, denominator: input.denominator });
  for (const { id, entry } of bareSizes.attached) attached.labels[id].push(entry);
  attached.count += bareSizes.blocks.size;
  const pieces = splitAtLabelChanges(bundled, attached.labels, attached.crossings);
  const runs = pieces.map((piece) => piece.run);
  const segments = runs.map(runSegment);
  const runIndex = new SegmentIndex(segments, width);
  const result: NetworkRun[] = runs.map((run, id) => ({
    network: run.network, candidates: [...run.candidates].sort(), segment: segments[id], length_pt: run.b - run.a, width_pt: run.width,
    ...(pieces[id].reviewDiameterCrossing && { reviewDiameterCrossing: true }),
    dn: null, notation: null, material: null, insulated: false, label: null, attached: pieces[id].conflict ? "conflict" : null,
  }));
  // A duct's section alone is no pipe label left incomplete: it never decides a pipe's length (lot 1 of the air ducts).
  // Nor is a duct's diameter alone (« Ø 400 ») attached to a duct; one attached to none stays a pipe's label without its
  // network.
  const ductSized = new Set(pieces.flatMap((piece, id) => (isAirDuct(result[id].network, result[id].candidates)
    ? piece.labels.map(({ block }) => block).filter(isDuctSizeAlone) : [])));
  const incomplete = readLabels.filter((block) => !isDuctSectionLabel(block.label) && !ductSized.has(block) && !bareSizes.blocks.has(block)
    && (block.label.dn === null || block.label.network === null)).length;
  const cutEnds = clipped.size ? runs.map(run =>
    (run.printed.some(stroke => clippedAt(stroke, run.u, run.a)) ? 1 : 0)
    | (run.printed.some(stroke => clippedAt(stroke, run.u, run.b)) ? 2 : 0)) : undefined;
  const neighbours = axisNeighbours(runIndex, JOIN_PT, id => result[id].width_pt, cutEnds);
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
  // The strokes no label names take what a member says of their shared colour (classify.ts `rest`): one network, or no
  // pipe when it is said of every ink of the run.
  const saidOf = (styles: readonly number[]) => {
    const said = new Set(styles.map((style) => classes[model.groupOf[style]].rest)), networks = [...said].filter((rest) => rest !== undefined && rest !== "autre");
    return networks.length === 1 ? networks[0] : said.size === 1 ? [...said][0] : undefined;
  };
  const dismissed = new Set<number>(), settled = new Set<NetworkCode>();
  result.forEach((run, id) => {
    if (run.network !== null || componentNetwork.has(component[id])) return;
    const said = saidOf(runs[id].styles);
    if (said !== undefined) for (const candidate of run.candidates) settled.add(candidate);
    if (said === "autre") dismissed.add(id);
    else run.network = said ?? null;
  });
  // The label of each run: one with a DN when there is one (all of a piece's DN-bearing labels agree), and the
  // network its DN carries: the one containing every network its DN-bearing labels name (« EU » and « EU/EV »: EU/EV).
  const labelled = new Map<number, { block: LabelBlock; networks: NetworkCode[] }>();
  pieces.forEach((piece, id) => {
    for (const { block } of piece.labels) {
      // An air duct's size printed alone (run-labels.ts) is its run's, of the network the duct is classed in, or that the
      // labels of its component name in a colour air networks share (resolved above).
      if (block.label.network === null && (block.label.dn === null || !(isAirNetwork(result[id].network) || (bareSizes.blocks.has(block) && result[id].network !== null)))) continue;
      const known = labelled.get(id);
      if (!known) labelled.set(id, { block, networks: [] });
      else if (known.block.label.dn === null && block.label.dn !== null) known.block = block;
      if (block.label.dn !== null && block.label.network !== null) labelled.get(id)?.networks.push(block.label.network);
    }
  });
  // DN and material: from labelled runs to connected runs of the same network, or of a parent and its members
  // (never two members, even through their parent's run: a DN carries its label's network), nearest by drawn length
  // along the pipe, straight on at tees before a branch inherits the size of the pipe it leaves (size-spread.ts).
  // Each network carried goes its own way: a run another network's DN reached first still lets this one pass on.
  // A conflict run keeps DN null but lets the DN pass on to the runs beyond it.
  const seeds: SizeSeed[] = [];
  for (const [id, { block, networks }] of labelled) {
    const run = result[id];
    // A run's own label without DN still names its sub-network: the size it is given along the pipe keeps that label
    // (size-spread.ts), never the one of the pipe the size comes from.
    if (block.label.dn === null && !block.heldTint && run.attached !== "conflict") run.label = block.text;
    if (block.label.dn === null || run.attached === "conflict") continue;
    // Labels held at a detached tint size a piece only where no label is attached to it directly (run-labels.ts): their
    // DN, and their material and their insulation each where they all print the same (« + calo » on one alone: no
    // insulation, the material kept).
    const held = pieces[id].labels.filter((entry) => entry.block.heldTint).map((entry) => entry.block.label);
    run.dn = block.label.dn;
    run.notation = block.label.notation;
    run.material = held.every((other) => other.material === block.label.material) ? block.label.material : null;
    run.insulated = held.every((other) => other.insulated === block.label.insulated) ? block.label.insulated : false;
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
    const mappedBand = runs[id].network === null && block.unlistedTarget && run.network === block.label.network
      ? { component: component[id], groups: block.unlistedTarget.groups } : undefined;
    // The stations on the run of its labels that print the size it keeps (its DN and notation): where its size starts
    // along the pipe (size-spread.ts). A label held at a detached tint is among them only where the held labels sized the
    // run (no label attached directly holds a DN there: run-labels.ts left them out otherwise).
    const piece = runs[id];
    const stationOf = (t: number) => {
      const along = Math.min(piece.b, Math.max(piece.a, t));
      return { x: along * piece.u.x + piece.offset * piece.n.x, y: along * piece.u.y + piece.offset * piece.n.y };
    };
    const agreeing = pieces[id].labels.filter((entry) => entry.block.label.dn === block.label.dn && entry.block.label.notation === block.label.notation);
    const stations = agreeing.length ? agreeing.map((entry) => stationOf(entry.t)) : [stationOf((piece.a + piece.b) / 2)];
    seeds.push({ id, stations, carried: { network, dn: run.dn, notation: run.notation ?? null, material: run.material, insulated: run.insulated,
      label: block.text, sizeKey, mappedBand } });
  }
  // A size goes on past the gaps of its pipe's line, and not onto a pipe of another pen (size-gaps.ts); its length does not.
  let continued = neighbours;
  if (seeds.length) {
    const apart = inOtherPens(model, runs, segments, input.labels, allStrokes);
    continued = neighbours.map((others, id) => others.filter((other) => !apart(id, other)));
    for (const [one, other] of runsAcrossGaps(result, runIndex, neighbours, input.labels, closed, cutEnds)) { continued[one].push(other); continued[other].push(one); }
  }
  const mappedBands = spreadSizes({ result, runs, neighbours: continued, seeds, join: JOIN_PT });
  // A pipe drawn at the width of a size the page prints beside others of its pen has that size.
  runs.forEach(({ drawnSize }, id) => {
    if (drawnSize && result[id].dn === null && result[id].attached === null) Object.assign(result[id], { ...drawnSize, attached: "propagated" });
  });
  completeLegendMaterials(input.legend, model.extraction.groups, runs, result);
  // The edges of a surface as wide as a duct keep their length too, to be checked (symbol-strokes.ts): not the axis of a pipe
  // drawn at the width of its size, nor the edge that carries the label of a pipe.
  const isNamed = (id: number) => pieces[id].labels.some(({ block: { label } }) => label.network !== null);
  runs.forEach(({ printed, drawnSize }, id) => {
    if (surfaces.size > 0 && printed.length > 0 && printed.every(({ surface }) => surface) && !drawnSize && !isNamed(id)) result[id].reviewExtent = "surface";
  });
  // So does the second colour of the hot water that runs beside the first (hot-water-returns.ts).
  if (active) for (const id of hotWaterReturns(model, classes, runs, result, isNamed)) result[id].reviewExtent = "return";
  // The second of two lines that may be one pipe's edges keeps its length, to be checked, and orders no size.
  runs.forEach(({ second }, id) => {
    if (second) Object.assign(result[id], { reviewExtent: true, dn: null, notation: null, material: null, insulated: false, attached: null });
  });
  // A pipe drawn only in the grey another layer proves to be the background: its length and what is read of it are kept, to be checked.
  runs.forEach(({ background }, id) => { if (background) result[id].reviewExtent = "background"; });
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
  const connected = connectPipeRuns({ runs, raw, result, edits, index: runIndex,
    nearbyLabels, attached: new Set([...attached.labels.flatMap(row => row.map(entry => entry.block)), ...bareSizes.blocks]), excludedBoxes });
  const { extraLabels } = connected, kept = connected.origins.flatMap((origin, id) => (dismissed.has(origin) ? [] : [id]));
  const strokeRuns = kept.map((id) => connected.measuredRuns[id]), origins = kept.map((id) => connected.origins[id]);
  // A page whose labels end between edges as far apart as the size they print draws its pipes at their true width: its
  // tubes are read by that width (tubes/read-tubes.ts), and the runs of its strokes only stand where no tube does. A pen
  // that draws no tube, single lines beside pipes of another colour, keeps its runs as they are.
  const tubes = input.denominator === null ? null : measureTubes({ model, allStrokes, labels: readLabels, denominator: input.denominator, classes, excluded: excludedBoxes });
  const tubeSaid = (tubes?.runs ?? []).map((run, id) => (tubes && run.network === null && run.attached !== "label" ? saidOf(tubes.edgeStyles[tubes.pens[id]]) : undefined));
  tubeSaid.forEach((said, id) => { if (said !== undefined) for (const candidate of tubes!.runs[id].candidates) settled.add(candidate); });
  const pipes = tubeSaid.flatMap((said, id) => (said === "autre" ? [] : [id]));
  const byWidth = tubes && { ...tubes, pens: pipes.map((id) => tubes.pens[id]),
    runs: pipes.map((id) => ({ ...tubes.runs[id], network: tubes.runs[id].network ?? (tubeSaid[id] as NetworkCode | undefined) ?? null,
      ...(tubes.edgeStyles[tubes.pens[id]].every((style) => held.has(style)) && { reviewExtent: "background" as const }) })) };
  for (const pen of byWidth?.pens ?? []) for (const style of byWidth!.edgeStyles[pen]) input.spoken?.add(model.groupOf[style]);
  // The edges of a tube are the undashed strokes of its pen: a size printed with its material in the legend alone has it.
  if (byWidth) completeLegendMaterials(input.legend, model.extraction.groups, byWidth.pens.map((pen) => ({ styles: byWidth.edgeStyles[pen] })), byWidth.runs);
  const beside = byWidth && runsBesideTubes(strokeRuns.map((run, id) => ({ run, styles: runs[origins[id]].styles, pipe: runs[origins[id]].drawnSize != null })), byWidth, input.denominator as number);
  if (beside) excluded += beside.dropped;
  // The small pieces that touch no pipe, neither a new one nor what is there already, are to be checked (loose-pieces.ts).
  const drawnRuns = byWidth && beside ? [...byWidth.runs, ...beside.runs] : strokeRuns;
  // What a label points at in an ink that writes none is told where nothing else is read.
  const allRuns = byWidth ? [...drawnRuns, ...straysBeside(byWidth.strays, drawnRuns, input.denominator as number)] : drawnRuns;
  const isAside = (id: number) => (retained.has(id) || faded.has(model.segmentStyle[id]) || isMarked(classes[model.segmentGroup[id]])) && !model.segmentNearWhite[id];
  const aside = retained.size > 0 || faded.size > 0 || classes.some(isMarked) ? model.segments.filter((_, id) => isAside(id)) : [];
  const loose = loosePieces(allRuns, width, input.denominator, aside);
  // What a card's pens draw by themselves, of the lengths that would be counted: another pen speaks for the plan, and what is held
  // under any name stays out of what is proposed.
  const { proposed } = input, stylesOf = new Map(!proposed ? [] : [...strokeRuns.map((run, id) => [run, runs[origins[id]].styles] as const),
    ...(byWidth?.runs ?? []).map((run, id) => [run, byWidth!.edgeStyles[byWidth!.pens[id]]] as const)]);
  const isProposed = (run: NetworkRun) => {
    const groups = (stylesOf.get(run) ?? []).map((style) => model.groupOf[style]);
    return groups.length > 0 && groups.every((group) => proposed!.has(group));
  };
  const measuredRuns = allRuns.map((run, id) => (run.reviewExtent ? run : loose.has(id) ? { ...run, reviewExtent: "loose" as const }
    : isProposed(run) ? { ...run, reviewExtent: "proposed" as const } : run));
  const attachedLabels = byWidth ? new Set([...byWidth.labels, ...attached.labels.flatMap(row => row.map(entry => entry.block))]).size : attached.count + extraLabels;
  const totals = new Map<string, MeasuredNetwork>();
  const spellings = new Map<string, Map<string, number>>();
  for (const run of measuredRuns) {
    if (run.network === null) continue;
    const subNetwork = subNetworkOfLabel(run.label, run.network);
    const { reviewExtent } = run, sizes = isHeldWhole(reviewExtent) ? [] : [run.material, run.dn, run.notation ?? null];
    const key = JSON.stringify([run.network, ...sizes, reviewExtent ?? false, subNetwork === null ? null : foldSubNetwork(subNetwork)]);
    const total = totals.get(key) ?? { ...(reviewExtent && { reviewExtent }), network: run.network,
      ...(subNetwork !== null && { subNetwork }), material: run.material, dn: run.dn, notation: run.notation ?? null, runs: 0,
      length_pt: 0, length_m: null, insulated_pt: 0, insulated_m: null };
    // One line for what a network holds for one reason: a size or a material only where all of it has the same.
    if (total.dn !== run.dn || total.notation !== (run.notation ?? null)) Object.assign(total, { dn: null, notation: null });
    if (total.material !== run.material) total.material = null;
    total.runs += 1;
    if (subNetwork !== null) {
      const counts = spellings.get(key) ?? new Map<string, number>();
      spellings.set(key, counts.set(subNetwork, (counts.get(subNetwork) ?? 0) + 1));
    }
    if (run.materialLegend && !total.materialLegend) total.materialLegend = run.materialLegend;
    total.length_pt += run.length_pt;
    if (run.insulated && reviewExtent !== "background") total.insulated_pt += run.length_pt;
    if (run.attached === "inherited") total.inherited_pt = (total.inherited_pt ?? 0) + run.length_pt;
    totals.set(key, total);
  }
  // A sub-network printed two ways (« EF-Nord », « EF Nord ») is spelled as most of its runs print it.
  for (const [key, counts] of spellings) {
    const total = totals.get(key);
    const spelling = preferredSpelling(counts);
    if (total && spelling !== null) total.subNetwork = spelling;
  }
  const metresOf = (points: number) => input.denominator === null ? null : Math.round(pointsToMetres(points, input.denominator) * 1000) / 1000;
  const measured = [...totals.values()].map((total) => ({
    ...total, length_pt: Math.round(total.length_pt * 100) / 100, insulated_pt: Math.round(total.insulated_pt * 100) / 100,
    length_m: metresOf(total.length_pt), insulated_m: metresOf(total.insulated_pt),
    ...(total.inherited_pt !== undefined && { inherited_pt: Math.round(total.inherited_pt * 100) / 100, inherited_m: metresOf(total.inherited_pt) }),
  })).sort((left, right) => right.length_pt - left.length_pt);
  return {
    ...(scopeReview.size && { scopeReviewNetworks: [...scopeReview].sort() }),
    ...(settled.size && { settledNetworks: [...settled].sort() }),
    rule_version: MEASURE_RULE_VERSION, runs: measuredRuns, totals: measured,
    excluded: { legend_boxes: [...legendBoxes], diagram_frames: frames, segments: excluded },
    labels: { blocks: readLabels.length, attached: attachedLabels, unattached: readLabels.length - attachedLabels,
      superposed: readLabels.filter((block) => block.superposed).length, incomplete },
  };
}
