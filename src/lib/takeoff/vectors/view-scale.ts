import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { boxArea, boxContains, boxesOverlap, segmentEntersBox, textCentre, type Box, type Segment, type SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import { RevisionSegmentIndex } from "@/lib/takeoff/vectors/page-model";
import { cartoucheScale, COTE_RELATIVE_TOLERANCE, findCotes, formatDenominator, isSameScale, readPageScale, SCALE_ZONE_LIMIT, USUAL_SCALES, type Cote, type PageScale, type ScaleZone } from "@/lib/takeoff/vectors/scale";

// The scale a PDF printed by AutoCAD draws each of its views at (cad-page.ts CadView), against the one it prints. The file
// does not say the unit of its drawing: millimetres, centimetres or metres, whichever brings the widest view nearest to a
// printed scale.
// - A view has the printed scale: it is verified, whatever a number read as a dimension says; unless several dimensions
//   agree with one another on another scale. A view beside it at another scale (a detail, a principle diagram, a key plan)
//   is left out of the measure: it often enlarges pipes the plan already counts. Its pipes are named and wait for a member
//   (scale-regions.ts), its dimensions say nothing of the plan's, and nothing drawn by hand in it takes the plan's scale
//   (PageScale.view.aside). When nothing says which view a stroke belongs to, the page has no one scale.
// - None has it: a sheet printed « to fit », or a title block nobody changed. The dimensions of the page decide, for the
//   scale they are nearest to. Without any, the page waits for a calibration, both scales shown: lengths are never
//   corrected on the file's word alone.
// - A member calibrated the page: the calibration stands, the view's scale is shown beside it.

const UNITS_PER_MM = [1, 10, 1000];
/** The widest view covers this share of the page at least; one smaller than the second share is a symbol, and says nothing of the page. */
const MAIN_SHARE = 0.1, VIEW_SHARE = 0.01;
/** Alone on its page, a smaller view this close to the printed scale still tells a sheet printed « to fit »: all of it shrank alike. */
const FITTED = 0.1;
/** A frame may pass the edge of its page by this much. */
const OUTSIDE_PT = 72;
/** A view nobody fitted to its frame is this close to a usual scale. */
const USUAL_SCALE = 0.002;
/** So many different dimensions that agree on a scale are no misread numbers. */
const DIMENSIONS_AGREEING = 3;

type Views = Pick<VectorPageExtraction, "views" | "width" | "height">;
export type ScaledView = { box: Box; denominator: number };
/** The scale of a page as its views leave it, and these views: those of the plan, and those at another scale. */
export type PageViews = { scale: PageScale; plan: readonly ScaledView[]; aside: readonly ScaledView[] };

/** The scales a page prints for its drawings: its title block's, or all of them where it prints several, a detail's 1/5 aside. */
const printedOf = ({ cartouche, candidates, reason }: PageScale) => (cartouche ? [cartouche.denominator] : reason === "ambiguous_scale" ? candidates.filter((value) => value >= 10) : []);

/**
 * The views of a page with their scales, the widest first, and the scales they would have in another unit; none without a
 * view as wide as a drawing or a printed scale, or when one leaves the page: a tool has resized it since, and its frames no
 * longer say anything.
 */
function scaledViews({ views, width, height }: Views, printed: readonly number[]): { views: ScaledView[]; otherUnits: number[] } {
  const none = { views: [], otherUnits: [] }, page = width * height;
  const byArea = [...(views ?? [])].sort((left, right) => boxArea(right.box) - boxArea(left.box)), wide = byArea.filter(({ box }) => boxArea(box) >= VIEW_SHARE * page);
  if (!wide.length || !printed.length) return none;
  if (wide.some(({ box }) => box.x0 < -OUTSIDE_PT || box.y0 < -OUTSIDE_PT || box.x1 > width + OUTSIDE_PT || box.y1 > height + OUTSIDE_PT)) return none;
  const off = (unit: number) => Math.min(...printed.map((denominator) => Math.abs(Math.log((wide[0].unitsPerMm * unit) / denominator))));
  const unit = UNITS_PER_MM.reduce((best, one) => (off(one) < off(best) ? one : best));
  const scaled = byArea.map(({ box, unitsPerMm }) => {
    const denominator = unitsPerMm * unit;
    return { box, denominator: printed.find((one) => isSameScale(denominator, one)) ?? [...USUAL_SCALES].find((one) => Math.abs(denominator / one - 1) <= USUAL_SCALE) ?? Math.round(denominator * 100) / 100 };
  });
  const widest = scaled[0].denominator;
  if (boxArea(scaled[0].box) < MAIN_SHARE * page && !printed.every((one) => one !== widest && Math.abs(widest / one - 1) <= FITTED)) return none;
  return { views: scaled, otherUnits: UNITS_PER_MM.filter((one) => one !== unit).map((one) => one / unit) };
}

/** Whether several dimensions, more than those `backing` another scale, agree on one: a number read twice counts once. */
function agree(cotes: readonly Cote[], backing: number) {
  const scales = cotes.map(({ value_m, measured_m }) => ({ value_m, off: value_m / measured_m })).sort((left, right) => left.off - right.off);
  const most = Math.max(DIMENSIONS_AGREEING, backing + 1), numbers = new Map<number, number>();
  let next = 0;
  // A window over the sorted scales, from each one to the last that agrees with it.
  return scales.some(({ value_m, off }, first) => {
    for (; next < scales.length && scales[next].off <= off * (1 + COTE_RELATIVE_TOLERANCE); next += 1) numbers.set(scales[next].value_m, (numbers.get(scales[next].value_m) ?? 0) + 1);
    if (next - first >= most && numbers.size >= DIMENSIONS_AGREEING) return true;
    if (numbers.get(value_m) === 1) numbers.delete(value_m);
    else numbers.set(value_m, numbers.get(value_m)! - 1);
    return false;
  });
}

/** Whether the dimensions of a page prove another scale than its title block and its view have, a power of ten apart included. */
function dimensionsDisagree(cotes: readonly Cote[], otherScales: readonly number[], at: (denominator: number) => Cote[]) {
  const others = cotes.filter(({ consistent }) => !consistent), backing = cotes.length - others.length;
  if (agree(others, backing)) return true;
  return !backing && otherScales.some((denominator) => {
    const found = at(denominator), backed = found.filter(({ consistent }) => consistent);
    return agree(backed, found.length - backed.length);
  });
}

/** The texts of the plan, those of its views at another scale left out: a text belongs to the smallest view it lies in. */
function textsOfPlan(texts: VectorPageExtraction["texts"], views: readonly ScaledView[], denominator: number) {
  const smallestFirst = views.toReversed();
  return texts.filter((text) => (smallestFirst.find(({ box }) => boxContains(box, textCentre(text)))?.denominator ?? denominator) === denominator);
}

/** How far dimensions are from what they measure, on average. */
const offBy = (cotes: PageScale["cotes"]) => (cotes.length ? cotes.reduce((sum, { deviation }) => sum + deviation, 0) / cotes.length : Infinity);

/** The scale of a page checked against its views. */
export function scaleOfViews(scale: PageScale, extraction: Views & Pick<VectorPageExtraction, "texts">, index: () => SegmentGrid): PageViews {
  const unchanged = { scale, plan: [], aside: [] };
  if (!extraction.views) return unchanged;
  const { calibration } = scale, printed = printedOf(scale);
  const { views, otherUnits } = scaledViews(extraction, printed.length || !calibration ? printed : [calibration.denominator]);
  if (!views.length) return unchanged;
  if (calibration) {
    const { denominator } = views.find((one) => isSameScale(one.denominator, calibration.denominator)) ?? views[0];
    return { ...unchanged, scale: { ...scale, view: { denominator } } };
  }
  const base = views.find(({ box, denominator }) => printed.includes(denominator) && boxArea(box) >= VIEW_SHARE * extraction.width * extraction.height);
  const { denominator } = base ?? views[0];
  const apart = { plan: views.filter((one) => one.denominator === denominator), aside: views.filter((one) => one.denominator !== denominator) };
  const view = { denominator, ...(apart.aside.length && { aside: apart.aside.map(({ box }) => box) }) };
  const texts = apart.aside.length ? textsOfPlan(extraction.texts, views, denominator) : extraction.texts;
  const at = (one: number) => findCotes(texts, index(), one);
  if (apart.aside.length && scale.cotes.length) scale = { ...scale, cotes: at(printed[0]) };
  if (base) {
    return dimensionsDisagree(scale.reason === "ambiguous_scale" ? at(denominator) : scale.cotes, otherUnits.map((times) => denominator * times), at)
      ? { scale: { ...scale, status: "unverified", reason: "dimension_mismatch", denominator: null, view }, ...apart }
      : { scale: { ...scale, status: "verified", reason: null, denominator, view }, ...apart };
  }
  if (scale.reason === "ambiguous_scale") return unchanged;
  const cotes = at(denominator);
  if (cotes.length && cotes.every(({ consistent }) => consistent) && offBy(cotes) < offBy(scale.cotes)) return { scale: { ...scale, status: "verified", reason: null, denominator, cotes, view }, ...apart };
  return { scale: scale.status === "verified" ? { ...scale, view } : { ...scale, status: "unverified", reason: "view_scale_differs", denominator: null, view }, ...apart };
}

/** The views some pipe of a page measured at one scale runs in, ends in or crosses. */
export function viewsWithRuns(runs: readonly { segment: Segment }[], views: readonly ScaledView[]): ScaledView[] {
  return views.filter(({ box }) => runs.some(({ segment: { x0, y0, x1, y1 } }) => boxContains(box, { x: x0, y: y0 }) || boxContains(box, { x: x1, y: y1 }) || segmentEntersBox(x0, y0, x1, y1, box)));
}

/** The plan, measured, and the views at another scale, not measured, as zones of the page; null when nothing says which one a stroke belongs to. */
export function zonesOfViews(denominator: number, plan: readonly ScaledView[], aside: readonly ScaledView[]): ScaleZone[] | null {
  if (aside.length >= SCALE_ZONE_LIMIT) return null;
  // A view may lie on the plan, never under it.
  if (aside.some(({ box }) => plan.some((other) => boxesOverlap(box, other.box) && boxArea(other.box) <= boxArea(box)))) return null;
  return [{ title: "Plan d’ensemble", bounds_pt: null, denominator, status: "verified", cotes: [] }, ...aside.map((view, id): ScaleZone => ({
    title: `Vue ${id + 2}, ${USUAL_SCALES.has(view.denominator) ? `1/${formatDenominator(view.denominator)}` : "échelle inhabituelle"}`,
    bounds_pt: view.box, denominator: view.denominator, status: "no_dimension", cotes: [] }))];
}

/** Transfer between revisions accepts only an unambiguous printed scale.
 * The worker can zone an ambiguous page, but never turn it into a single
 * verified scale. The check uses the worker's visible lines, dimension and view checks. */
export function readRevisionScale(page: VectorPageExtraction) {
  const title = cartoucheScale(page.texts);
  if (!title.scale || title.multipleScales) return null;
  const index = new RevisionSegmentIndex(page);
  const { scale } = scaleOfViews(readPageScale({ texts: page.texts, width: page.width, height: page.height, index }), page, () => index);
  return (scale.status === "verified" || scale.status === "format") && scale.denominator !== null
    ? { denominator: scale.denominator, scaleStatus: scale.status }
    : null;
}
