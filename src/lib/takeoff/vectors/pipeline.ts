import {
  applyCorrespondences, applyDecisions, classifyByKeywords, detectionShare, groupsToReview, type DecisionsAnswer, type GroupClass,
} from "@/lib/takeoff/vectors/classify";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { type SegmentGrid, boxContains } from "@/lib/takeoff/vectors/geometry";
import { mergeTextLines, readMergedLabelBlocks, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { LEGEND_RULE_VERSION, readLegend, type PageLegend } from "@/lib/takeoff/vectors/legend";
import { classifyByLabels, measureNetworks, type NetworkMeasure } from "@/lib/takeoff/vectors/measure";
import { namePageCodes } from "@/lib/takeoff/vectors/page-codes";
import { isRasterExtraction, isScannedPage } from "@/lib/takeoff/vectors/page-images";
import { buildPageModel, pageScaleIndex, type GroupStats, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { readPageScale, scaleProvenByPipes, type PageCalibration, type PageScale } from "@/lib/takeoff/vectors/scale";
import { readRoomSurfaces, type RoomSurface } from "@/lib/takeoff/vectors/surfaces";
import type { ZoneSheet } from "../sheet-zones";
import { DETAIL_TITLE, measureAtLocalScales, reviewedScaleZones } from "@/lib/takeoff/vectors/scale-regions";
import { provePageScale } from "@/lib/takeoff/vectors/tubes/scale-proof";
import { scaleOfViews, viewsWithRuns, zonesOfViews } from "@/lib/takeoff/vectors/view-scale";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";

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
// (page-codes.ts); a pipe is measured to the axis of its riser and of the pipe it leaves (measure rule 27);
// the stroke texts and the view frames of a PDF printed by AutoCAD are read (cad-page.ts), the frames checking the scale.
export const VECTOR_READING_VERSION = 37;
export { isRasterExtraction, isScannedPage, RASTER_COVERAGE } from "@/lib/takeoff/vectors/page-images";

export type VectorGroupReading = Pick<GroupStats, "id" | "layer" | "layerName" | "colors" | "width" | "dash" | "paths" | "segments" | "closed" | "nearWhite" | "grey"> & {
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
  clock?: () => number;
};

export function readVectorPage(extraction: VectorPageExtraction, options: ReadOptions = {}): VectorPageReading {
  return prepareVectorPage(extraction, options).reading;
}

// Only a printed scale, a calibration or a local frame needs the spatial index.
function scaleIndex(model: PageModel) {
  let index: SegmentGrid | undefined;
  return () => index ??= pageScaleIndex(model);
}

/**
 * The same page supplies the group classifier's evidence and its second reading.
 * Keep the model and the inputs that precede decisions. The scale index lives
 * only for the reading, never across an asynchronous classifier call.
 */
export function prepareVectorPage(extraction: VectorPageExtraction, options: ReadOptions = {}) {
  const clock = options.clock ?? (() => performance.now());
  const startedAt = clock();
  // Large plans can have hundreds of thousands of strokes but only a
  // few eligible networks. Keep hand-picked measurements sparse.
  const model = buildPageModel(extraction, { deferSegments: extraction.paths.length >= 10_000 });
  const index = scaleIndex(model);
  const page = classifyPage(pageContext(model, options, index), options);
  // Count both local passes before rounding, leaving the classifier's wait out.
  const { reading, elapsedMs } = measurePage(page, options, index, clock, startedAt);
  return {
    model, reading,
    withDecisions: (decisions: ReadonlyMap<string, DecisionsAnswer>) =>
      measurePage(page, { ...options, decisions }, scaleIndex(model), clock, clock(), elapsedMs).reading,
  };
}

/** Compare the same drawing with and without a pen. A mapping can change label votes, never the printed legend or scale. */
export function compareNetworkReadings(model: PageModel, calibration: PageCalibration | null,
  before: ReadonlyMap<string, VectorClass>, after: ReadonlyMap<string, VectorClass>) {
  const index = scaleIndex(model);
  const context = pageContext(model, { calibration }, index);
  const read = (correspondences: ReadonlyMap<string, VectorClass>) => {
    const options: ReadOptions = correspondences.size ? { correspondences, correspondenceSource: "user" } : {};
    const { groups, networks } = measureDrawing(classifyPage(context, options), options, index);
    return { groups, networks };
  };
  return { before: read(before), after: read(after) };
}

function pageContext(model: PageModel, options: ReadOptions, index: () => SegmentGrid) {
  const { extraction } = model;
  const mode: VectorPageReading["mode"] = isScannedPage(extraction) ? "raster" : extraction.layers.length > 0 && model.groups.some((group) => group.layer !== null) ? "layers" : "colours";
  const calibration = options.sheet ? null : options.calibration ?? null;
  const checked = (given: PageCalibration | null) => {
    const printed = readPageScale({ texts: extraction.texts, get index() { return index(); }, width: extraction.width, height: extraction.height, calibration: given });
    return options.sheet || mode === "raster" ? { scale: printed, plan: [], aside: [] } : scaleOfViews(printed, extraction, index);
  };
  // A ratio the preparation took from the title block is the title block's own word: the views check it as such.
  const claimed = extraction.views && calibration && "denominator" in calibration && calibration.basis === "title_block" ? checked(null) : null;
  const views = claimed?.scale.view ? claimed : checked(calibration);
  const legend = mode === "colours" ? readLegend(model) : { version: LEGEND_RULE_VERSION, entries: [], colors: [], nonProject: [], boxes: [] };
  // The legend's own codes are not pipe labels.
  const mergedLines = mode === "raster" ? undefined : mergeTextLines(extraction.texts);
  const labels = !mergedLines ? [] : namePageCodes(readMergedLabelBlocks(mergedLines, { air: true })
    .filter((block) => !legend.boxes.some((box) => boxContains(box, block.centre))), mergedLines);
  const scale = options.sheet || !labels.length ? views.scale : scaleProvenByPipes(views.scale, (printed) => provePageScale(model, labels, printed));
  return { model, mode, pageScale: scale, views, legend, labels, mergedLines } as const;
}

function classifyPage(context: ReturnType<typeof pageContext>, options: ReadOptions) {
  const { model, mode, legend } = context;
  let { labels } = context;
  let classes: GroupClass[] = classifyByKeywords(model, legend);
  let tintHeldLabels: LabelBlock[] = [];
  if (mode === "colours" || labels.some((block) => block.label.unlistedFluid)) {
    ({ classes, labels, tintHeldLabels } = classifyByLabels(model, classes, labels, options.correspondences));
  }
  return { ...context, labels, tintHeldLabels, classes };
}

function measureDrawing(page: ReturnType<typeof classifyPage>, options: ReadOptions, index: () => SegmentGrid) {
  const { model, mode, views, legend, labels, tintHeldLabels } = page;
  const { extraction } = model;
  let { classes } = page;
  if (mode !== "raster" && options.decisions && options.decisions.size > 0) classes = applyDecisions(model, classes, options.decisions);
  if (options.correspondences && options.correspondences.size > 0) {
    classes = applyCorrespondences(model, classes, options.correspondences, options.correspondenceSource ?? "document");
  }
  const measured = (denominator: number | null) => measureNetworks({ model, classes, legend, labels, tintHeldLabels, denominator });
  // A view at another scale counts as soon as the page has a pipe in it: its pipes are set apart from the plan's, or the page
  // has no one scale.
  const whole = views.aside.length && page.pageScale.denominator ? measured(page.pageScale.denominator) : null;
  const aside = whole ? viewsWithRuns(whole.runs, views.aside) : [];
  const viewZones = aside.length && page.pageScale.denominator ? zonesOfViews(page.pageScale.denominator, views.plan, aside) : null;
  const pageScale: PageScale = aside.length && !viewZones ? { ...page.pageScale, status: "unverified", reason: "ambiguous_scale", denominator: null } : page.pageScale;
  // Keep the measurements derived from a contradicted calibration as proposals for review.
  const local = mode === "raster" ? null : measureAtLocalScales({ sheet: options.sheet, model, classes,
    get index() { return index(); }, scale: pageScale, viewZones, legend, labels, tintHeldLabels });
  // A preparation can attest a ruler without identifying its view. Never apply it to a printed detail with an unresolved frame.
  const unboundedDetail = !local && pageScale.calibration?.multiple_scales &&
    (pageScale.cartouche === null || extraction.texts.some(text => DETAIL_TITLE.test(text.str)));
  const rasterZones: PageScale | null = mode === "raster" && options.sheet ? { ...pageScale, status: "zoned",
    reason: null, denominator: null, zones: reviewedScaleZones(options.sheet, extraction, index()) } : null;
  const scale: PageScale = local?.scale ?? rasterZones ?? (unboundedDetail
    ? { ...pageScale, status: "unverified", reason: "ambiguous_scale", denominator: null }
    : pageScale);
  const measurementDenominator = local || rasterZones || unboundedDetail ? null : scale.denominator ?? scale.calibration?.denominator ?? null;
  const networks = mode === "raster" ? null : local?.networks ?? (whole && !aside.length ? whole : measured(measurementDenominator));
  const groups: VectorGroupReading[] = model.groups.map((group, position) => ({
    id: group.id, layer: group.layer, layerName: group.layerName, colors: group.colors, width: group.width, dash: group.dash,
    paths: group.paths, segments: group.segments, closed: group.closed, nearWhite: group.nearWhite, grey: group.grey,
    length_pt: round(group.length_pt),
    bbox: Number.isFinite(group.bbox.x0) ? [round(group.bbox.x0), round(group.bbox.y0), round(group.bbox.x1), round(group.bbox.y1)] : null,
    ...classes[position],
  }));
  return { classes, local, scale, measurementDenominator, networks, groups };
}

function measurePage(page: ReturnType<typeof classifyPage>, options: ReadOptions, index: () => SegmentGrid,
  clock: () => number, startedAt: number, previousMs = 0) {
  const { model, mode, legend } = page;
  const { extraction } = model;
  const { classes, local, scale, measurementDenominator, networks, groups } = measureDrawing(page, options, index);
  // The walls of a page covered by images are in the images: none to fill between, even where its pipes are strokes.
  const surfaces = local?.surfaces ?? readRoomSurfaces(extraction, measurementDenominator, isRasterExtraction(extraction) ? undefined : { model, classes, mergedLines: page.mergedLines })
    // The scale of the page is not that of a room drawn in a view at another one.
    .map((room) => (page.views.aside.some(({ box }) => boxContains(box, room.anchor)) ? { ...room, polygon_m2: null, deviation: null } : room));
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
  return { reading, elapsedMs };
}
