import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { boxArea, boxesOverlap, type Box, type SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import { findCotes, SCALE_ZONE_LIMIT, type PageScale, type ScaleZone } from "@/lib/takeoff/vectors/scale";

// The scale a PDF printed by AutoCAD draws each of its views at (cad-page.ts CadView), against the one it prints. The file
// does not say the unit of its drawing: millimetres, centimetres or metres, whichever brings the widest view nearest to a
// printed scale.
// - Every view has the printed scale: it is verified, whatever a number read as a dimension says.
// - Some have it and others do not (a detail): each is measured at its own (scale-regions.ts). A key plan in a corner, small
//   and at a smaller scale, holds no pipe: it does not count.
// - None has it: a sheet printed « to fit », or a title block nobody changed. The dimensions of the page decide, for the
//   scale they are nearest to. Without any, the page waits for a calibration, both scales shown: lengths are never
//   corrected on the file's word alone.

const UNITS_PER_MM = [1, 10, 1000];
/** Two scales this close are one: a frame is known to the last digit. */
const SAME_SCALE = 0.005;
/** The widest view covers this share of the page at least; one smaller than the second share is a symbol. */
const MAIN_SHARE = 0.1, VIEW_SHARE = 0.01;
/** Alone on its page, a smaller view this close to the printed scale still tells a sheet printed « to fit »: all of it shrank alike. */
const FITTED = 0.1;
/** A frame may pass the edge of its page by this much. */
const OUTSIDE_PT = 72;

type Views = Pick<VectorPageExtraction, "views" | "width" | "height">;
type ScaledView = { box: Box; denominator: number };
const same = (left: number, right: number) => Math.abs(left / right - 1) <= SAME_SCALE;

/** The scales a page prints for its drawings, a detail's 1/5 aside. */
const printedOf = ({ cartouche, candidates, reason }: PageScale) => (reason === "ambiguous_scale" ? candidates.filter((value) => value >= 10) : cartouche ? [cartouche.denominator] : []);

/**
 * The views of a page with their scales, the widest first, key plans aside; empty without a view as wide as a drawing or a
 * printed scale, or when one leaves the page: a tool has resized it since, and its frames no longer say anything.
 */
function scaledViews({ views, width, height }: Views, printed: readonly number[]): ScaledView[] {
  const wide = (views ?? []).filter(({ box }) => boxArea(box) >= VIEW_SHARE * width * height).sort((left, right) => boxArea(right.box) - boxArea(left.box));
  if (!wide.length || !printed.length) return [];
  if (wide.some(({ box }) => box.x0 < -OUTSIDE_PT || box.y0 < -OUTSIDE_PT || box.x1 > width + OUTSIDE_PT || box.y1 > height + OUTSIDE_PT)) return [];
  const off = (unit: number) => Math.min(...printed.map((denominator) => Math.abs(Math.log((wide[0].unitsPerMm * unit) / denominator))));
  const unit = UNITS_PER_MM.reduce((best, one) => (off(one) < off(best) ? one : best));
  const scaled = wide.map(({ box, unitsPerMm }) => {
    const denominator = unitsPerMm * unit;
    return { box, denominator: printed.find((one) => same(denominator, one)) ?? Math.round(denominator * 100) / 100 };
  });
  const plan = (scaled.find(({ denominator }) => printed.includes(denominator)) ?? scaled[0]).denominator;
  if (boxArea(scaled[0].box) < MAIN_SHARE * width * height && !printed.every((one) => one !== plan && Math.abs(plan / one - 1) <= FITTED)) return [];
  return scaled.filter(({ box, denominator }) => denominator <= plan || boxArea(box) >= MAIN_SHARE * width * height);
}

/** The views at another scale than the printed one, as zones of the page; null without any, or when they cover each other. */
function zonesOf(views: readonly ScaledView[], printed: readonly number[]): ScaleZone[] | null {
  const base = views.find(({ denominator }) => printed.includes(denominator))?.denominator;
  const details = views.filter(({ denominator }) => denominator !== base);
  if (!base || !details.length || details.length >= SCALE_ZONE_LIMIT) return null;
  // A detail may lie on the drawing, never under it.
  if (details.some(({ box }, id) => views.some((other) => other.box !== box && boxesOverlap(box, other.box)
    && (other.denominator === base ? boxArea(other.box) <= boxArea(box) : details.indexOf(other) < id)))) return null;
  const zone = (title: string, bounds_pt: Box | null, denominator: number): ScaleZone => ({ title, bounds_pt, denominator, status: "verified", cotes: [] });
  return [zone("Plan d’ensemble", null, base), ...details.map(({ box, denominator }, id) => zone(`Vue ${id + 2}`, box, denominator))];
}

/** The views of a page drawn at several scales, each at its own; null when they do not account for them. */
export function zonesOfViews(scale: PageScale, extraction: Views): ScaleZone[] | null {
  const printed = printedOf(scale);
  return zonesOf(scaledViews(extraction, printed), printed);
}

/** How far dimensions are from what they measure, on average. */
const offBy = (cotes: PageScale["cotes"]) => (cotes.length ? cotes.reduce((sum, { deviation }) => sum + deviation, 0) / cotes.length : Infinity);

/** The scale of a page checked against its views; one a member calibrated stands. */
export function scaleOfViews(scale: PageScale, extraction: Views & Pick<VectorPageExtraction, "texts">, index: () => SegmentGrid): PageScale {
  if (!extraction.views || scale.calibration) return scale;
  const printed = printedOf(scale), views = scaledViews(extraction, printed);
  if (!views.length) return scale;
  const [{ denominator }] = views, view = { denominator };
  if (zonesOf(views, printed)) return { ...scale, status: "unverified", reason: "ambiguous_scale", denominator: null };
  if (scale.reason === "ambiguous_scale" && views.some((other) => other.denominator !== denominator)) return scale;
  if (printed.includes(denominator)) return { ...scale, status: "verified", reason: null, denominator, view };
  if (scale.reason === "ambiguous_scale") return scale;
  const cotes = findCotes(extraction.texts, index(), denominator);
  if (cotes.length && cotes.every(({ consistent }) => consistent) && offBy(cotes) < offBy(scale.cotes)) return { ...scale, status: "verified", reason: null, denominator, cotes, view };
  return scale.status === "verified" ? { ...scale, view } : { ...scale, status: "unverified", reason: "view_scale_differs", denominator: null, view };
}
