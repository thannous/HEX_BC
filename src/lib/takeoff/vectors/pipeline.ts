import {
  applyCorrespondences, applyDecisions, classifyByKeywords, detectionShare, groupsToReview, isMarked, openToProposal, type DecisionsAnswer, type GroupClass,
} from "@/lib/takeoff/vectors/classify";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { type SegmentGrid, boxContains } from "@/lib/takeoff/vectors/geometry";
import { groupsNearLabels, groupsUnderLabel } from "@/lib/takeoff/vectors/labelled-lines";
import { mergeTextLines, readMergedLabelBlocks, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { LEGEND_RULE_VERSION, networksJoin, readLegend, type PageLegend } from "@/lib/takeoff/vectors/legend";
import { classifyByLabels, measureNetworks, type NetworkMeasure, type ReviewExtent } from "@/lib/takeoff/vectors/measure";
import { namePageCodes } from "@/lib/takeoff/vectors/page-codes";
import { isRasterExtraction, isScannedPage } from "@/lib/takeoff/vectors/page-images";
import { answersByGroup, buildPageModel, pageStrokes, type GroupStats, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { readPageScale, scaleProvenByPipes, type PageCalibration, type PageScale } from "@/lib/takeoff/vectors/scale";
import { readRoomSurfaces, type RoomSurface } from "@/lib/takeoff/vectors/surfaces";
import type { ZoneSheet } from "../sheet-zones";
import type { NetworkCode } from "../trade-keys";
import { DETAIL_TITLE, measureAtLocalScales, reviewedScaleZones, withoutOmittedViews, type SecondMeasure } from "@/lib/takeoff/vectors/scale-regions";
import { readTubes } from "@/lib/takeoff/vectors/tubes/read-tubes";
import { readRisers, type Riser } from "@/lib/takeoff/vectors/tubes/risers";
import { provePageScale, proveScale } from "@/lib/takeoff/vectors/tubes/scale-proof";
import { saysNotToLay, statusOfText, type VectorClass } from "@/lib/takeoff/vectors/vocabulary";

// The vector reading of one page (TI-662 steps 1 to 4):
// extraction → groups → scale → legend, keyword and label-vote classes, then
// Decisions answers when given (group-decisions-server.ts), then document or
// user correspondences → network centrelines, labels, DN → room surfaces
// (rings, else the floor filled between walls).
// A page whose raster images cover ≥ 90 % of it, with no drawing over them
// (page-images.ts isScannedPage), is « raster »: its vectors are read (texts,
// scale) but no network is measured from them; the level C reading stays the
// source (TI-658 pipeline step 5).

// 11 (TI-683): runs and totals keep the notation their labels print a size in.
// 12: physical fluids outside the nomenclature are recognised before a document assigns an estimate network.
// 13 (TI-750): a graduated scale bar checks the page scale (scale rule 3) instead of failing it.
// 14 (TI-760): a leader trace ending on its own ink loses a tie to one that does not; a label's vote also goes to every
// non-pale group of the landing stroke's tint family its tip reaches alike, unless another family is reached as near.
// 15 (TI-755): a legend row may draw its sample before its text and name its network in full (legend rule 4).
// 16 (TI-751): a pipe drawn as a closed outline over its fill is measured once, on its axis (measure rule 12).
// 17 (TI-752): dashes drawn one by one, of regular pitch, are one pipe from the first dash to the last (measure rule 13).
// 18: distinguish pipe up to a fitting face from terminal and fitting traces held for review.
// 19 (TI-753): a dimensioned detail frame measures its own paths independently of the main view.
// 20: an explicitly retained original pipe is excluded before aggregation (measure rule 15).
// 21 (TI-754, TI-756): legend rule 5 with PDF dash patterns and restrained tint inheritance.
// 22 (TI-762): measure the centre of an insulated pipe and preserve independently specified parallel pipes.
// 23 (TI-770): match each insulated axis with its own rails when parallel jackets overlap.
// 24 (TI-766): hold a diameter for review when its leader points to an unjoined crossing.
// 25 (TI-662): read uniformly start-aligned scale bars and specifications printed beside a legend sample.
// 26 (TI-662): resolve competing label alignments from the marks on the page.
// 27 (TI-704): a label of a fluid outside the nomenclature whose leader strokes land at a tie on several bands goes to
// the one another label of its fluid holds alone when every other keeps its keyword network by its own labels
// (classify.ts strayLeaderLanding).
// 28 (TI-788): a label held at a detached tint still gives its DN to its own pipe under its tip (measure rule 20).
// 29 (TI-788): a DN follows its pipe straight on at tees; a branch inherits the DN of the pipe it leaves (measure rule 21).
// 30 (TI-788 review): measure rule 22.
// 31: totals split by the sub-network their labels print (measure rule 23).
// 32: the texts of a font embedded without its character table are read (extraction 7, glyph-index-text.ts): the scale
// of a title block, the printed surfaces and the labels set in such a font.
// 33 (air ducts, lot 1): air networks read on a legend, a layer or a label (vocabulary.ts), their ducts measured at the
// axis (measure rule 24), as evidence only: never matched to a poste nor sent to an estimate.
// 34: pipe crossings, inline labels and elbows between dash series (measure rule 25, extraction 8).
// 35: recover paired half ticks on CAD dimensions (scale rule 8).
// 36: pipes drawn at their true width are measured on their axis and sized by it (tubes/, measure rule 26), and prove the
// scale of a page without a dimension (scale rule 9); a page covered by images whose drawing is strokes is measured
// (page-images.ts isScannedPage); EUH joins the networks; a legend in columns wins over the codes printed along the pipes,
// and a lone code row no longer adds its colour to a network it names (legend rule 7).
// 37: pumped waste water (EUR) joins the networks, and « REC » is the return of the hot water where its page bears it out
// (page-codes.ts); a pipe is measured to the axis of its riser and of the pipe it leaves (measure rule 27).
// 38: a printed scale that only the format confirms is not used where the views AutoCAD left in the file deny it (scale rule 10).
// 39: French drawings without layers. Codes written on the drawing are no legend (legend rule 8), and the slanted arrows of
// its risers are no pipe (measure rule 28). A line that writes its name in its gaps takes that network (label-votes.ts) and
// is measured names included (pipe-names.ts), as a dash-dot line is (pipe-dashes.ts); « CHf » names the heating. Left out as
// well: the mid-grey strokes of a coloured network layer, the seam between the two filled triangles of a wide line
// (pipe-outlines.ts), the samples of a framed legend (drawing-frames.ts), and the frame and leader of a label drawn in
// the pen of its network (label-frames.ts).
// 40: a member's answer leaves to its labels what a shared legend colour draws (measure rule 29), and « pas du tuyau » never
// undoes a wall (classify.ts applyCorrespondences). A page without a member's answer reads as at 39.
// 41: a size printed without its network goes to the pipe it is written for (measure rule 30, bare-sizes.ts); labels are read
// in more writings (label-writings.ts). A pipe drawn by its two edges, or twice, counts once (pipe-edges.ts); circles, arrow
// heads, valves, letters, legend samples and label frames are no pipe (symbol-strokes.ts, legend-samples.ts). A line written
// with its complete label is read in a pen the page leaves undecided (labelled-lines.ts), and a legend with its samples on
// both sides of its texts (legend rule 9).
// Also in 41: the blank a pen repeats is pipe, and the letters drawn in it are not (pipe-own-blank.ts); a pipe goes under its
// name on a slope or a curve (pipe-names.ts). A wide line printed as two triangles is one pipe on its axis (pipe-outlines.ts).
// Radiators drawn as repeated boxes (repeated-boxes.ts), the cross of a trap, an arrow head in two halves (riser-arrows.ts)
// and the filled-in forms of manholes (label-frames.ts) are no pipe. Two pipes side by side stay two (side-by-side.ts).
// 42: what is there already is no longer counted as new. The grey another layer proves to be the background waits for review
// (measure rule 31). A layer or a legend row that says « existant », « à déposer », « hors lot »… (legend rule 10,
// pipe-status.ts) is set aside whatever its labels or a model say of it, and only a member counts it; where the words may
// speak of the place (« EU bâtiment existant »), the member is asked.
// 43: what the page asks is stored otherwise (review-questions.ts): a colour printed as wide filled lines is a question however
// little it draws, and a pen a model said to be no pipe is told, and holds the lengths of its page as a member's word does
// (classify.ts dismissedGroups). The classes and the lengths are those of 42.
// 44: what may not be the pipe it is counted as waits for review, one line for each network, sub-network and reason (measure
// rule 32): the surfaces as wide as a duct, the second colour of the hot water beside the first, the small strokes away from
// the pipes.
// 45: « neuf » on a layer of the heating or of the plumbing is new work, no fresh air, and « reprise », « rejet » or « soufflage »
// beside a word that only speaks of pipes name no duct (vocabulary.ts airNetworkOfLayerSegments). The ways offices shorten « existant », « déposé » or
// « hors lot » are read on a layer and in a legend (pipe-status.ts, legend rule 11): set aside where they can mean nothing else
// (« EXI »), asked about where they can (« DEP », « EX »), as the row « Branchement existant » of a legend is.
// 46: on a plan of sewers drawn at their true width, a label written in the ink of its pipe speaks of that ink first, and clay and
// concrete have the widths of their makers (measure rule 33, tubes/).
// Also in 46: a layer whose name tells no network and that draws in two frank colours is two groups, each with its own question,
// unless the layer already has an answer (layer-tints.ts).
export const VECTOR_READING_VERSION = 46;
export { isRasterExtraction, isScannedPage, RASTER_COVERAGE } from "@/lib/takeoff/vectors/page-images";

export type VectorGroupReading = Pick<GroupStats, "id" | "layer" | "layerName" | "tint" | "colors" | "width" | "dash" | "paths" | "segments" | "closed" | "nearWhite" | "grey"> & {
  length_pt: number;
  bbox: [number, number, number, number] | null;
} & GroupClass;

export type VectorPageReading = {
  version: number;
  page: number;
  mode: "layers" | "colours" | "raster";
  size_pt: [number, number];
  userUnit: number;
  rotate: number;
  /** `to_review`: groups the review must still decide (classify.ts groupsToReview). */
  counts: VectorPageExtraction["counts"] & { texts: number; groups: number; groups_visible: number; to_review: number };
  scale: PageScale;
  legend: PageLegend;
  groups: VectorGroupReading[];
  detection: number | null;
  networks: NetworkMeasure | null;
  surfaces: RoomSurface[];
  timings: VectorPageExtraction["timings"] & { reading_ms: number };
  memory: VectorPageExtraction["memory"];
};

function round(value: number) {
  return Math.round(value * 100) / 100;
}

type ReadOptions = {
  sheet?: ZoneSheet;
  calibration?: PageCalibration | null;
  correspondences?: ReadonlyMap<string, VectorClass>;
  correspondenceSource?: "document" | "user";
  /** Decisions answers by group id (classify.ts applyDecisions): only groups without class nor candidates take them. */
  decisions?: ReadonlyMap<string, DecisionsAnswer>;
  /** What a look at the whole sheet proposes for the pens left open, by group id: lines of their own, and nothing else (withProposed). */
  card?: ReadonlyMap<string, NetworkCode>;
  clock?: () => number;
};

export function readVectorPage(extraction: VectorPageExtraction, options: ReadOptions = {}): VectorPageReading {
  return prepareVectorPage(extraction, options).reading;
}

/**
 * The same page supplies the group classifier's evidence and its second reading.
 * Keep the model and the inputs that precede decisions. The index of its strokes
 * lives only for the reading, never across an asynchronous classifier call.
 */
export function prepareVectorPage(extraction: VectorPageExtraction, given: ReadOptions = {}) {
  const clock = given.clock ?? (() => performance.now());
  const startedAt = clock();
  // Large plans can have hundreds of thousands of strokes but only a
  // few eligible networks. Keep hand-picked measurements sparse.
  const { correspondences, decisions: classified, card } = given, named = new Set([correspondences, classified, card].flatMap((answers) => [...answers?.keys() ?? []]));
  const model = buildPageModel(extraction, { deferSegments: extraction.paths.length >= 10_000, named });
  const options: ReadOptions = { ...given, correspondences: correspondences && answersByGroup(model, correspondences), decisions: classified && answersByGroup(model, classified), card: card && answersByGroup(model, card) };
  const index = pageStrokes(model);
  const context = pageContext(model, options, index), page = classifyPage(context, options, index);
  // Count both local passes before rounding, leaving the classifier's wait out.
  const { reading, elapsedMs, spoken } = measurePage(page, options, index, clock, startedAt);
  return {
    model, reading,
    withDecisions: (decisions: ReadonlyMap<string, DecisionsAnswer>) =>
      measurePage(page, { ...options, decisions }, pageStrokes(model), clock, clock(), elapsedMs).reading,
    /**
     * The same drawing as if no member had answered, its omitted views left out: what the questions are read from
     * (review-questions.ts), so that an answer never changes what is asked of the rest. Nothing is measured.
     */
    withoutMember: (decisions: ReadonlyMap<string, DecisionsAnswer> | undefined = options.decisions) => {
      const kept: ReadOptions = options.correspondenceSource === "user" ? { decisions } : { ...options, decisions };
      const drawn = kept.correspondences === options.correspondences ? page : classifyPage(context, kept, pageStrokes(model));
      return { model: withoutOmittedViews(model, options.sheet),
        reading: { mode: page.mode, legend: page.legend, groups: groupReadings(model, answeredClasses(drawn, kept)) } };
    },
    /** The test a card's names are put to, so that a pen is only asked for what the reader would take (openToCard). */
    openToCard: () => openToCard(page, answeredClasses(page, options), spoken, pageStrokes(model)).takes,
  };
}

/** Compare the same drawing with and without a pen. A mapping can change label votes, never the printed legend or scale. */
export function compareNetworkReadings(model: PageModel, calibration: PageCalibration | null,
  before: ReadonlyMap<string, VectorClass>, after: ReadonlyMap<string, VectorClass>) {
  const index = pageStrokes(model);
  const context = pageContext(model, { calibration }, index);
  const read = (correspondences: ReadonlyMap<string, VectorClass>) => {
    const options: ReadOptions = correspondences.size ? { correspondences, correspondenceSource: "user" } : {};
    const { groups, networks } = measureDrawing(classifyPage(context, options, index), options, index);
    return { groups, networks };
  };
  return { before: read(answersByGroup(model, before)), after: read(answersByGroup(model, after)) };
}

/** The risers of a page whose labels prove that its pipes are drawn at their true width (tubes/risers.ts); none elsewhere. */
export function readPageRisers(model: PageModel): Riser[] {
  const allStrokes = pageStrokes(model);
  const { labels, classes, legend, pageScale: { denominator } } = classifyPage(pageContext(model, {}, allStrokes), {}, allStrokes);
  const tubes = denominator && readTubes({ model, allStrokes, labels, classes, denominator, excluded: legend.boxes });
  return tubes && proveScale(tubes.labels, denominator, tubes.strokes) ? readRisers(tubes, denominator, legend.boxes) : [];
}

function pageContext(model: PageModel, options: ReadOptions, index: () => SegmentGrid) {
  const { extraction } = model;
  const mode: VectorPageReading["mode"] = isScannedPage(extraction) ? "raster" : extraction.layers.length > 0 && model.groups.some((group) => group.layer !== null) ? "layers" : "colours";
  const pageScale = readPageScale({ texts: extraction.texts, get index() { return index(); },
    width: extraction.width, height: extraction.height, calibration: options.sheet ? null : options.calibration ?? null,
    viewScales: options.sheet ? undefined : extraction.viewScales });
  const legend = mode === "colours" ? readLegend(model) : { version: LEGEND_RULE_VERSION, entries: [], colors: [], nonProject: [], boxes: [] };
  // The legend's own codes are not pipe labels.
  const mergedLines = mode === "raster" ? undefined : mergeTextLines(extraction.texts);
  const labels = !mergedLines ? [] : namePageCodes(readMergedLabelBlocks(mergedLines, { air: true, writings: true })
    .filter((block) => !legend.boxes.some((box) => boxContains(box, block.centre))), mergedLines);
  const scale = options.sheet || !labels.length ? pageScale : scaleProvenByPipes(pageScale, (printed) => provePageScale(model, labels, printed, index));
  return { model, mode, pageScale: scale, legend, labels, mergedLines } as const;
}

function classifyPage(context: ReturnType<typeof pageContext>, options: ReadOptions, index: () => SegmentGrid) {
  const { model, mode, legend } = context;
  let { labels } = context;
  let classes: GroupClass[] = classifyByKeywords(model, legend);
  let tintHeldLabels: LabelBlock[] = [];
  if (mode === "colours" || labels.some((block) => block.label.unlistedFluid)) {
    ({ classes, labels, tintHeldLabels } = classifyByLabels(model, classes, labels, options.correspondences, index));
  } else if (classes.some(isMarked)) {
    // The size printed on a pipe its layer sets aside is not its neighbour's. The layers keep their classes.
    ({ labels } = classifyByLabels(model, classes, labels, options.correspondences, index));
  }
  return { ...context, labels, tintHeldLabels, classes };
}

/** The classes of the page once the classification's answers, then the document's or the member's, are applied. */
function answeredClasses({ model, mode, classes }: ReturnType<typeof classifyPage>, options: ReadOptions) {
  let answered = classes;
  if (mode !== "raster" && options.decisions && options.decisions.size > 0) answered = applyDecisions(model, answered, options.decisions);
  if (options.correspondences && options.correspondences.size > 0) {
    answered = applyCorrespondences(model, answered, options.correspondences, options.correspondenceSource ?? "document");
  }
  return answered;
}

function groupReadings(model: PageModel, classes: readonly GroupClass[]): VectorGroupReading[] {
  return model.groups.map((group, position) => ({
    id: group.id, layer: group.layer, layerName: group.layerName, ...(group.tint && { tint: group.tint }), colors: group.colors, width: group.width, dash: group.dash,
    paths: group.paths, segments: group.segments, closed: group.closed, nearWhite: group.nearWhite, grey: group.grey,
    length_pt: round(group.length_pt),
    bbox: Number.isFinite(group.bbox.x0) ? [round(group.bbox.x0), round(group.bbox.y0), round(group.bbox.x1), round(group.bbox.y1)] : null,
    ...classes[position],
  }));
}

function measureDrawing(page: ReturnType<typeof classifyPage>, options: ReadOptions, index: () => SegmentGrid) {
  const { model, mode, pageScale, legend, labels, tintHeldLabels } = page;
  const { extraction } = model;
  const classes = answeredClasses(page, options);
  // The groups whose pipes the labels name, of any of its views: the first measure says them, a card leaves them alone.
  const spoken = new Set<number>();
  // Keep the measurements derived from a contradicted calibration as proposals for review.
  const locally = (read: GroupClass[], again?: SecondMeasure) => measureAtLocalScales({ sheet: options.sheet, model, classes: read,
    get index() { return index(); }, scale: pageScale, legend, labels, tintHeldLabels, again, spoken });
  const local = mode === "raster" ? null : locally(classes);
  // A preparation can attest a ruler without identifying its view. Never apply it to a printed detail with an unresolved frame.
  const unboundedDetail = !local && pageScale.calibration?.multiple_scales &&
    (pageScale.cartouche === null || extraction.texts.some(text => DETAIL_TITLE.test(text.str)));
  const rasterZones: PageScale | null = mode === "raster" && options.sheet ? { ...pageScale, status: "zoned",
    reason: null, denominator: null, zones: reviewedScaleZones(options.sheet, extraction, index()) } : null;
  const scale: PageScale = local?.scale ?? rasterZones ?? (unboundedDetail
    ? { ...pageScale, status: "unverified", reason: "ambiguous_scale", denominator: null }
    : pageScale);
  const measurementDenominator = local || rasterZones || unboundedDetail ? null : scale.denominator ?? scale.calibration?.denominator ?? null;
  const measure = (read: GroupClass[], proposed?: ReadonlySet<number>) => measureNetworks({
    model, classes: read, legend, labels, tintHeldLabels, denominator: measurementDenominator, allStrokes: index, proposed, spoken,
  });
  let networks = mode === "raster" ? null : local?.networks ?? measure(classes);
  if (networks && options.card?.size) {
    // A card is an aid: its failure never costs the page its reading.
    try {
      networks = withProposed(page, classes, options.card, spoken, index, networks,
        (read, proposed) => (local ? locally(read, { proposed, zones: local.scale.zones ?? [] })?.networks : measure(read, proposed)));
    } catch (error) {
      console.error("takeoff.vector.card_failed", { page: extraction.page, message: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
    }
  }
  return { classes, local, scale, measurementDenominator, networks, spoken, groups: groupReadings(model, classes) };
}

/**
 * Whether a card may name a pen, by its index, for a network, and the labels that say so. A pen the plan speaks of is left as it is:
 * one whose pipes the first measure read by their labels (`spoken`), or near a label that says its pipe is not to lay, though it
 * names neither its network nor its size (« Conduite existante »).
 */
function openToCard({ model, mergedLines }: ReturnType<typeof classifyPage>, classes: readonly GroupClass[], spoken: ReadonlySet<number>, index: () => SegmentGrid) {
  const isStatus = (text: string) => statusOfText(text) === "out";
  const labels = readMergedLabelBlocks(mergedLines ?? [], { air: true, writings: true, alsoKeeps: isStatus });
  let staying: ReadonlySet<number> | undefined;
  const readStaying = () => groupsNearLabels(model, classes, labels.filter(({ label, text }) => (label.network === null ? isStatus(text) : saysNotToLay(text))), index());
  return { labels, takes: (position: number, network: NetworkCode) => openToProposal(model, classes, position, network) && !spoken.has(position) && !(staying ??= readStaying()).has(position) };
}

/**
 * The reading with what a card proposes. The page is measured once more with the pens the card names, and only what they draw by
 * themselves is added, in runs and totals of its own (« proposed »): with or without a card, everything else of the page is the same.
 * A pen under a complete label, of any ink, that gives it another network than the card is left as it is too.
 */
function withProposed(page: ReturnType<typeof classifyPage>, classes: readonly GroupClass[], card: ReadonlyMap<string, NetworkCode>,
  spoken: ReadonlySet<number>, index: () => SegmentGrid, drawn: NetworkMeasure, again: (classes: GroupClass[], proposed: ReadonlySet<number>) => NetworkMeasure | undefined): NetworkMeasure {
  const { model } = page, { labels, takes } = openToCard(page, classes, spoken, index);
  const named = new Map(model.groups.flatMap(({ id }, position) => {
    const network = card.get(id);
    return network && takes(position, network) ? [[position, network] as const] : [];
  }));
  if (!named.size) return drawn;
  const withNames = () => classes.map((entry, position): GroupClass => {
    const network = named.get(position);
    return network ? { class: network, source: "rule", confidence: null, candidates: [] } : entry;
  });
  const under = groupsUnderLabel(model, withNames(), index());
  for (const block of labels) {
    const { network, dn } = block.label;
    if (network !== null && dn !== null) for (const position of under(block)) if (!networksJoin(network, named.get(position) ?? null)) named.delete(position);
  }
  if (!named.size) return drawn;
  const read = again(withNames(), new Set(named.keys()));
  const isProposed = ({ reviewExtent }: { reviewExtent?: ReviewExtent }) => reviewExtent === "proposed";
  return !read ? drawn : { ...drawn, runs: [...drawn.runs, ...read.runs.filter(isProposed)], totals: [...drawn.totals, ...read.totals.filter(isProposed)
    .map((total) => ({ ...total, proposedGroups: [...named].flatMap(([position, network]) => (network === total.network ? [model.groups[position].id] : [])) }))] };
}

function measurePage(page: ReturnType<typeof classifyPage>, options: ReadOptions, index: () => SegmentGrid,
  clock: () => number, startedAt: number, previousMs = 0) {
  const { model, mode, legend } = page;
  const { extraction } = model;
  const { classes, local, scale, measurementDenominator, networks, spoken, groups } = measureDrawing(page, options, index);
  // The walls of a page covered by images are in the images: none to fill between, even where its pipes are strokes.
  const surfaces = local?.surfaces ?? readRoomSurfaces(extraction, measurementDenominator, isRasterExtraction(extraction) ? undefined : { model, classes, mergedLines: page.mergedLines });
  const reading: VectorPageReading = {
    version: VECTOR_READING_VERSION, page: extraction.page, mode, size_pt: [round(extraction.width), round(extraction.height)],
    userUnit: extraction.userUnit, rotate: extraction.rotate,
    counts: { ...extraction.counts, texts: extraction.texts.length, groups: model.groups.length,
      groups_visible: model.groups.filter((group) => !group.nearWhite).length, to_review: local?.toReview ?? groupsToReview(model, classes) },
    scale, legend, groups, detection: detectionShare(model, classes), networks, surfaces,
    timings: { ...extraction.timings, reading_ms: 0 },
    memory: extraction.memory,
  };
  const elapsedMs = previousMs + (clock() - startedAt);
  reading.timings.reading_ms = Math.round(elapsedMs);
  return { reading, elapsedMs, spoken };
}
