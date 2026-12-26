import { pairedSlashes, splitTick, type SplitTick } from "./split-tick";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import {
  MM_PER_POINT, type SegmentGrid, boxContains, distanceToSegment, orientation, orientationGap, pointsToMetres, segmentLength, textCentre, textFrame, type Point, type Segment,
} from "@/lib/takeoff/vectors/geometry";
import type { VectorPageExtraction, VectorText } from "@/lib/takeoff/vectors/extraction";
import { RevisionSegmentIndex } from "@/lib/takeoff/vectors/visible-strokes";

// Scale of a page (TI-662 step 2): the cartouche scale, checked by a cote.
// - Cartouche: a « 1/n » or « 1 : n » text labelled by « Échelle » / « Scale »
//   (same text; or a text after the label on its baseline, within 8 text
//   heights, or under it, within 4; offsets are read along the label's
//   baseline and across it, so a page turned by /Rotate reads as drawn); every
//   value of a text counts. Several labelled values that differ (views at other scales):
//   ambiguous. Without label, a single value of 1/10 or above on the whole
//   page is taken, never a sheet number (« Page 1/2 »); two or more: ambiguous.
// - Format: an ISO A0 to A4 or « 1398x841 » text labelled by « Format » (same
//   text, or placed as a scale value is), compared with the page size (both
//   orientations) within 1 % or 3 mm.
// - Cote: a numeric text (« 5,00 » in metres when it has decimals, « 4500 »
//   in millimetres when it has none, or with its unit) above a stroked segment
//   parallel to it (text centre over the middle 80 % of the segment, 0.1 to 1.5
//   text heights away, the segment at least 4 text heights and 1.5 text widths
//   long), whose two ends are each crossed by another stroke at 30° or more
//   (tick, oblique or extension line); the cote spans the two crossings, the
//   line may run up to 2 % past them. A framed number does not pass: the
//   frame's corners are joints, not crossings. A candidate whose drawn length
//   is more than 4 times, or less than a quarter of, its value is no cote (a
//   number beside a hatch or a table rule): only a print reduction down to A3
//   of an A0 sheet stays within, and is then reported as inconsistent.
// - Consistent within max(2 %, half the rounding unit of the cote) (starting
//   value, Max may change it). Rounding unit: 10^-decimals of the printed unit.
// - Scale bar (TI-750, rule 3): two or more numbers beside one line as a
//   cote's text is, each centred within half a text height on a tick crossing
//   that line (anywhere along it), one of them « 0 » (a cote never prints 0),
//   are its graduations, never cotes of the whole line. Each graduation is a
//   cote of its interval from the zero (« 0 m – 4 m »), consistent within 2 %
//   (the graduations are exact: no rounding unit); a graduation without unit
//   takes the bar's one printed unit (« 0 1 2 5 m »); a second zero checks
//   nothing. A bar whose intervals contradict each other or the cartouche
//   within the plausible ratio of a cote has an inconsistent cote. A bar whose
//   every interval lies beyond that ratio (a detail's bar at 1/1000 under a
//   1/100 cartouche, a bar without unit read in millimetres) is not read, as a
//   number by a hatch is no cote: its numbers stay cote candidates, as do a
//   single number on a tick and numbers on ticks without a zero. A bar never
//   hides a cote.
// - Pipes (rule 9): without a dimension that checks it, the labels of the pipes prove the scale when the edges they
//   point at are, at that scale and no other, as far apart as the diameters they print (tubes/scale-proof.ts):
//   most of them must agree, and their mean width match it closely, or the sheet was printed « to fit ».
// - Status: « calibrated » with a page calibration unless a separate cote
//   contradicts it; « unverified » without cartouche scale, with
//   an ambiguous one, or with any inconsistent cote; « verified » with at
//   least one consistent cote; without cote, « format » when the cartouche
//   format is the page's, « unverified » when it differs or is unknown (a cote
//   is then mandatory). A contradicted calibration keeps the proposed
//   measurements for review. Counts do not depend on the scale.
// - Views (rule 10): a printed scale without a cote, confirmed by the format
//   alone, is denied when the main view AutoCAD wrote in the file is drawn at
//   another one, or cannot be told (cad-page.ts). The page is then one whose
//   format is unknown: its pipes may still prove that scale, which is no longer
//   offered in one gesture (plan-traces/scale.ts).

// 3 (TI-750): a graduated scale bar checks the scale, graduation by graduation, instead of failing it.
// 8: an oblique tick may consist of two strokes meeting exactly on the dimension.
// 9: a page drawing its pipes at their true width proves its scale by the diameters its labels print.
// 10: the views AutoCAD left in the file deny a printed scale that nothing proves.
// 11: a label written in the ink of its pipe looks for its edges in that ink first, and clay is as wide as its maker says (tubes/tube-labels.ts).
export const SCALE_RULE_VERSION = 11;
export const COTE_RELATIVE_TOLERANCE = 0.02;
/** Past this ratio between drawn length and value, a numeric text by a line is not read as a cote. */
export const COTE_PLAUSIBLE_RATIO = 4;
export const FORMAT_TOLERANCE = { relative: 0.01, absoluteMm: 3 } as const;
const DENOMINATORS = new Set([1, 2, 5, 10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500, 1000, 2000, 2500, 5000]);
const ISO_FORMATS: Record<string, [number, number]> = { A0: [1189, 841], A1: [841, 594], A2: [594, 420], A3: [420, 297], A4: [297, 210] };

export type PageCalibration =
  /** `printed`: the title block's own ratio, retained with nothing but the format to confirm it. */
  | { page: number; denominator: number; source: string; span_pt?: number; reference_m?: number; printed?: true }
  | { page: number; from: { x: number; y: number }; to: { x: number; y: number }; distance_m: number; source: string };

export type Cote = {
  text: string;
  value_m: number;
  measured_m: number;
  deviation: number;
  delta_m?: number;
  tolerance: number;
  consistent: boolean;
};

export type ScaleStatus = "verified" | "format" | "calibrated" | "unverified" | "zoned";

/** Paper coordinates are pdf.js page points after its rotation. The main view is outside all detail frames. */
export type ScaleZone = {
  title: string;
  bounds_pt: { x0: number; y0: number; x1: number; y1: number } | null;
  denominator: number;
  status: "verified" | "no_dimension" | "dimension_mismatch";
  /** Networks present on paper whose length could not be established in this view. */
  unmeasured_networks?: NetworkCode[];
  cotes: Pick<Cote, "text" | "value_m" | "measured_m" | "consistent">[];
};
export const SCALE_ZONE_LIMIT = 12;
// In stored readings these exact titles distinguish reviewed frames from automatically detected details.
export const OUTSIDE_REVIEWED_FRAMES = "Hors des cadres";
export const reviewedZoneTitle = (index: number, include: boolean) => `Zone ${index}${include ? "" : " · hors métré"}`;
export function excludedScaleView(zones: readonly ScaleZone[] | undefined, index: number) {
  return zones?.[0]?.title === OUTSIDE_REVIEWED_FRAMES && (index === 0 || zones[index]?.title === reviewedZoneTitle(index, false));
}
export const CROSSING_PREVIEW_LIMIT = 80;
export type ScaleReason =
  | "no_scale" | "ambiguous_scale" | "dimension_mismatch" | "no_dimension_format_differs" | "no_dimension_format_unknown" | null;

export type PageScale = {
  zones?: ScaleZone[];
  crossings?: { paths: number; networks: NetworkCode[]; segments_pt: Segment[] };
  rule_version: number;
  status: ScaleStatus;
  reason: ScaleReason;
  /** The denominator lengths use: null when the page is not measurable. */
  denominator: number | null;
  cartouche: { denominator: number; text: string; labelled: boolean } | null;
  candidates: number[];
  format: { cartouche: string | null; cartouche_mm: [number, number] | null; page_mm: [number, number]; matches: boolean | null };
  cotes: Cote[];
  calibration: { denominator: number; source: string; reference_span_pt?: number; reference_line?: [Point, Point]; multiple_scales: boolean } | null;
  /** Labels whose pipe is as wide as they print at this scale, when they prove it (tubes/scale-proof.ts), of those pointing at one. */
  pipes?: { matched: number; labels: number };
};

/** Pipes as wide as they print, for each number read as a dimension that says otherwise, before the pipes decide. */
const PIPES_PER_MISMATCH = 10;

/**
 * A page left without a checked scale takes the one its own pipes prove. Several scales overrule them, and so does a
 * dimension, unless many more pipes agree with the printed scale: a lone number beside a tick is then no dimension.
 */
export function scaleProvenByPipes(scale: PageScale, prove: (printed: number | null) => { denominator: number; matched: number; labels: number } | null): PageScale {
  if (scale.status !== "unverified" || scale.calibration || scale.reason === "ambiguous_scale") return scale;
  const proof = prove(scale.cartouche?.denominator ?? null);
  if (!proof || proof.matched < PIPES_PER_MISMATCH * scale.cotes.filter(({ consistent }) => !consistent).length) return scale;
  return { ...scale, status: "verified", reason: null, denominator: proof.denominator, pipes: { matched: proof.matched, labels: proof.labels } };
}

const SCALE_PATTERN = /(?:^|[^\d/])1\s*[/:]\s*(\d{1,4})(?![\d/])/g;
const SHEET_NUMBER_PREFIX = /\b(?:page|planche|pl\.|folio|feuille|f°)[\s:：.;,#=–—-]*(?:n[°ºo.]?[\s:：.;,#=–—-]*)?$/i;
const LABEL_PATTERN = /[ée]chelle|\bscale\b|\bech\b/i;

function near(label: VectorText, value: VectorText) {
  const h = Math.max(label.height, value.height, 1);
  // The value's offset in the label's own frame: along its baseline, and down across it. A page turned by /Rotate
  // (texts at ±90° or 180°) reads as drawn; at 0° this is the page's x and y.
  const frame = textFrame(label.angle);
  const along = frame.along(value.x - label.x, value.y - label.y), down = -frame.up(value.x - label.x, value.y - label.y);
  const below = Math.abs(along) <= Math.max(label.width, value.width) + 2 * h && down > 0 && down <= 4 * h;
  const after = along - label.width >= -h && along - label.width <= 8 * h && Math.abs(down) <= h;
  return below || after;
}

export function cartoucheScale(texts: readonly VectorText[]) {
  // Every scale of a text (« ECHELLES : 1/50 - 1/20 » names two).
  const scales = texts.flatMap((text) => [...text.str.matchAll(SCALE_PATTERN)].map(match => ({ text, denominator: Number(match[1]),
    folio: SHEET_NUMBER_PREFIX.test(text.str.slice(0, match.index + match[0].indexOf("1"))) })));
  const values = scales.filter(entry => DENOMINATORS.has(entry.denominator));
  const labels = texts.filter((text) => LABEL_PATTERN.test(text.str));
  const marked = new Set(scales.filter(({ text, denominator, folio }) => !folio && denominator > 0 &&
    (LABEL_PATTERN.test(text.str) || labels.some(label => label !== text && near(label, text)))));
  const labelled = values.filter(entry => marked.has(entry));
  const distinct = (entries: typeof values) => [...new Set(entries.map((entry) => entry.denominator))];
  const candidates = distinct(values).sort((a, b) => a - b);
  const nativeScale = texts.map(text => text.str.match(/Échelle CAO\s*·\s*1\/([\d.]+)/u)?.[1]).find(Boolean);
  if (texts.some(text => text.str.includes("Échelles multiples CAO")) || (nativeScale && [...marked].some(entry => entry.denominator !== Number(nativeScale)))) {
    return { scale: null, ambiguous: true, candidates, multipleScales: true, visible: [] };
  }
  const visibleScales = new Set([...marked].map(entry => entry.denominator));
  for (const { denominator, folio } of values) {
    if (denominator >= 10 && !folio) visibleScales.add(denominator);
  }
  const multipleScales = visibleScales.size > 1;
  const visible = [...visibleScales].sort((a, b) => a - b);
  if (labelled.length > 0) {
    const found = distinct(labelled);
    return found.length === 1 ? { scale: { denominator: found[0], text: labelled[0].text.str, labelled: true }, ambiguous: false, candidates, multipleScales, visible }
      : { scale: null, ambiguous: true, candidates, multipleScales, visible };
  }
  // Unlabelled, only a drawing scale (1/10 and above) outside a sheet number (« Page 1/2 », « Planche 1/5 »).
  const unlabelled = distinct(values.filter(({ folio, denominator }) => denominator >= 10 && !folio));
  if (unlabelled.length === 1) {
    const entry = values.find((value) => value.denominator === unlabelled[0]) as (typeof values)[number];
    return { scale: { denominator: unlabelled[0], text: entry.text.str, labelled: false }, ambiguous: false, candidates, multipleScales, visible };
  }
  return { scale: null, ambiguous: unlabelled.length > 1, candidates, multipleScales, visible };
}

/**
 * Every scale the page prints for its drawings, the main view's first (the largest denominator: a detail is drawn bigger): its title block's alone, or all of them where it names
 * several (a detail view's beside the plan's). Never a sheet number (« Page 1/2 »). Empty where none can be said.
 */
export function printedScales(texts: readonly VectorText[]): number[] {
  const { scale, multipleScales, visible } = cartoucheScale(texts);
  return multipleScales ? [...visible].reverse() : scale ? [scale.denominator] : [];
}

function cartoucheFormat(texts: readonly VectorText[]): { text: string; mm: [number, number] } | null {
  const labels = texts.filter((text) => /\bformat\b/i.test(text.str));
  for (const text of texts) {
    const iso = /^\s*(?:format\s*:?\s*)?(A[0-4])\s*$/i.exec(text.str);
    const custom = /^\s*(?:format\s*:?\s*)?(\d{3,4})\s*[x×]\s*(\d{3,4})\s*(?:ht|mm)?\s*$/i.exec(text.str);
    if (!iso && !custom) continue;
    if (!/format/i.test(text.str) && !labels.some((label) => near(label, text))) continue;
    if (iso) return { text: text.str.trim(), mm: ISO_FORMATS[iso[1].toUpperCase()] };
    return { text: text.str.trim(), mm: [Number(custom![1]), Number(custom![2])] };
  }
  return null;
}

function formatMatches(cartouche: [number, number], page: [number, number]) {
  const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(FORMAT_TOLERANCE.absoluteMm, FORMAT_TOLERANCE.relative * b);
  const [w, h] = cartouche;
  return (close(page[0], w) && close(page[1], h)) || (close(page[0], h) && close(page[1], w));
}

export type LengthUnit = "m" | "cm" | "mm";
const METRES_PER_UNIT: Record<LengthUnit, number> = { m: 1, cm: 0.01, mm: 0.001 };
export const toLengthMetres = (value: number, unit: LengthUnit) => value * METRES_PER_UNIT[unit];

export function dimensionTolerance(value: number, roundingUnit: number) {
  return Math.max(COTE_RELATIVE_TOLERANCE * value, roundingUnit / 2);
}

export function compareDimension(text: string, value: number, measured: number, roundingUnit: number, detail = false): Cote {
  const tolerance = dimensionTolerance(value, roundingUnit);
  const delta = measured - value;
  const deviation = Math.abs(delta);
  return { text, value_m: value, measured_m: Math.round(measured * 1e4) / 1e4,
    ...(detail ? { delta_m: delta } : {}),
    deviation: Math.round(deviation * 1e4) / 1e4, tolerance: Math.round(tolerance * 1e4) / 1e4,
    consistent: deviation <= tolerance + 1e-9 };
}

export function dimensionSpan([from, to]: readonly [Point, Point]) {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

/** A reused span cannot confirm itself, even when only part of it is used. */
export function sameDimensionLine([a, b]: readonly [Point, Point], [c, d]: readonly [Point, Point]) {
  const length = dimensionSpan([a, b]);
  if (length === 0) return false;
  const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
  // Allow for small pointing errors on a fitted PDF page without changing the length tolerance.
  const pointingTolerancePt = 3;
  if ([c, d].some(p => Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux) > pointingTolerancePt)) return false;
  const [from, to] = [c, d].map(p => (p.x - a.x) * ux + (p.y - a.y) * uy).sort((left, right) => left - right);
  return Math.min(length, to) - Math.max(0, from) > Math.min(1, length / 2);
}

type PrintedNumber = { value: number; decimals: number; unit: LengthUnit | null };

function readNumber(text: string): PrintedNumber | null {
  const match = /^\s*(\d{1,6})(?:[.,](\d{1,3}))?\s*(mm|cm|m)?\s*$/i.exec(text);
  if (!match) return null;
  const decimals = match[2]?.length ?? 0;
  return { value: Number(`${match[1]}${decimals ? `.${match[2]}` : ""}`), decimals, unit: (match[3]?.toLowerCase() as LengthUnit | undefined) ?? null };
}

/** Metres per unit of a printed number: its own unit, else `fallback` (a scale bar's), else metres with decimals and millimetres without. */
function metresPerUnit(number: PrintedNumber, fallback: LengthUnit | null = null) {
  return METRES_PER_UNIT[number.unit ?? fallback ?? (number.decimals > 0 ? "m" : "mm")];
}

/** Value in metres and rounding unit of a cote text, or null. */
export function parseCote(text: string): { value_m: number; unit_m: number } | null {
  const number = readNumber(text);
  if (!number || number.value <= 0) return null;
  const metres = metresPerUnit(number);
  return { value_m: number.value * metres, unit_m: metres * 10 ** -number.decimals };
}

/**
 * Where another stroke crosses a line: the parameter along the line (0 at its
 * start, 1 at its end), or null. The stroke is at 30° or more, the crossing
 * lies within its middle 70 % (a crossing, not a frame corner), on the line or
 * up to 2 % past it: CAD lines often run a little past their ticks.
 */
function crossingAt(line: Segment, other: Segment, end?: 0 | 1): number | null {
  const rx = line.x1 - line.x0, ry = line.y1 - line.y0, sx = other.x1 - other.x0, sy = other.y1 - other.y0;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-9) return null;
  const qx = other.x0 - line.x0, qy = other.y0 - line.y0;
  const u = (qx * ry - qy * rx) / denominator;
  if (u < 0.15 || u > 0.85) return null;
  const t = (qx * sy - qy * sx) / denominator;
  // A cote needs a tick in the first or the last 15 %. A scale bar accepts the whole segment.
  if (t < (end === 1 ? 0.85 : -0.02) || t > (end === 0 ? 0.15 : 1.02)) return null;
  if (orientationGap(orientation(line), orientation(other)) < Math.PI / 6) return null;
  return t;
}

/**
 * Where a text stands beside a line as a cote's text does, or null: parallel within 2°, its centre 0.1 to 1.5
 * text heights from the line and facing it between parameters `from` and `to`, the line at least 4 text heights
 * and 1.5 text widths long.
 */
function besideLine(text: VectorText, line: Segment, from: number, to: number, c: Point) {
  const h = text.height;
  // Reject distant or tiny strokes in the same grid cells before computing
  // a length and angle. The final distance limit is 1.5 heights.
  const pad = 2 * h;
  if (c.x < Math.min(line.x0, line.x1) - pad || c.x > Math.max(line.x0, line.x1) + pad
    || c.y < Math.min(line.y0, line.y1) - pad || c.y > Math.max(line.y0, line.y1) + pad) return null;
  const min = Math.max(1.5 * text.width, 4 * h);
  if (Math.abs(line.x1 - line.x0) < min / 2 && Math.abs(line.y1 - line.y0) < min / 2) return null;
  const length = segmentLength(line);
  if (length < min || orientationGap(orientation(line), ((text.angle % Math.PI) + Math.PI) % Math.PI) > (2 * Math.PI) / 180) return null;
  const t = ((c.x - line.x0) * (line.x1 - line.x0) + (c.y - line.y0) * (line.y1 - line.y0)) / (length * length);
  if (t < from || t > to) return null;
  const distance = distanceToSegment(c, line);
  return distance < 0.1 * h || distance > 1.5 * h ? null : { t, distance };
}

type Graduation = { text: VectorText; number: PrintedNumber; t: number; offset: number };

/**
 * The graduations of the page's scale bars, by bar line: a number (zero
 * included) placed beside a line as a cote's text is, whose centre faces,
 * within half a text height, a stroke crossing that line (a tick, as a cote's,
 * anywhere along the line). A line is a bar with two graduations or more, one
 * of them 0: two cotes printed on ticks of one line are no bar.
 */
function barsAtAnchor(texts: readonly VectorText[], index: SegmentGrid, nearby: ReturnType<typeof nearbyStrokes>,
  zeroes: readonly VectorText[], atStart: boolean): Map<number, Graduation[]> {
  const bars = new Map<number, Graduation[]>();
  const locate = (text: VectorText, scaleLines?: number[]) => {
    const h = text.height;
    let best: { line: number; t: number; distance: number; offset: number } | null = null;
    const anchor = textCentre(text);
    if (atStart) {
      anchor.x -= Math.cos(text.angle) * text.width / 2;
      anchor.y -= Math.sin(text.angle) * text.width / 2;
    }
    // A competing non-bar line can still win. Only skip an anchor if no
    // line with a zero could possibly have been selected.
    if (scaleLines && !scaleLines.some(id => besideLine(text, index.at(id), -0.02, 1.02, anchor))) return null;
    for (const id of nearby(anchor, Math.max(1.5 * h, text.width), anchor, anchor, 2 * h + 1)) {
      const line = index.at(id);
      const beside = besideLine(text, line, -0.02, 1.02, anchor);
      if (!beside || (best && beside.distance >= best.distance)) continue;
      const length = segmentLength(line);
      const facing = { x: line.x0 + beside.t * (line.x1 - line.x0), y: line.y0 + beside.t * (line.y1 - line.y0) };
      let tick: number | undefined;
      for (const other of nearby(facing, 3 * h, facing, facing, h / 2 + 1)) {
        if (other === id) continue;
        const candidate = index.at(other);
        const t = crossingAt(line, candidate);
        if (t === null || Math.abs(t - beside.t) * length > h / 2 || segmentLength(candidate) > 6 * h) continue;
        if (tick === undefined || Math.abs(t - beside.t) < Math.abs(tick - beside.t)) tick = t;
      }
      if (tick !== undefined) best = { line: id, t: tick, distance: beside.distance, offset: Math.abs(tick - beside.t) * length };
    }
    return best;
  };
  // On large drawings a single unrelated « 0 » would otherwise make
  // every dimension search for a graduation, twice. Bound the shortlist.
  let scaleLines: number[] | undefined;
  if (texts.length >= 128 && zeroes.length <= 8) {
    scaleLines = [];
    for (const zero of zeroes) {
      if (zero.height <= 0) continue;
      const match = locate(zero);
      if (match && !scaleLines.includes(match.line)) scaleLines.push(match.line);
    }
    if (!scaleLines.length) return bars;
  }
  for (const text of texts) {
    const number = readNumber(text.str);
    if (!number || text.height <= 0) continue;
    const best = locate(text, scaleLines);
    if (best) {
      const entries = bars.get(best.line) ?? [];
      entries.push({ text, number, t: best.t, offset: best.offset });
      bars.set(best.line, entries);
    }
  }
  return new Map([...bars].filter(([, graduations]) => graduations.length >= 2 && graduations.some((graduation) => graduation.number.value === 0)));
}

function scaleBars(texts: readonly VectorText[], index: SegmentGrid, nearby: ReturnType<typeof nearbyStrokes>): [Segment, Graduation[][]][] {
  const zeroes = texts.filter(text => readNumber(text.str)?.value === 0);
  if (!zeroes.length) return [];
  const bars = new Map([...barsAtAnchor(texts, index, nearby, zeroes, false)].map(([line, marks]) => [line, [marks]]));
  for (const [line, start] of barsAtAnchor(texts, index, nearby, zeroes, true)) {
    const middle = bars.get(line)?.[0];
    if (!middle) {
      bars.set(line, [start]);
      continue;
    }
    // Infer the alignment from the distance of each shared label to its tick,
    // independently of the printed denominator. Preserve separate inscriptions.
    const starts = new Map(start.map(mark => [mark.text, mark]));
    let difference = 0, shared = 0, differentTick = false;
    for (const mark of middle) {
      const other = starts.get(mark.text);
      if (!other) continue;
      shared++;
      difference += mark.offset - other.offset;
      if (Math.abs(mark.t - other.t) > 1e-6) differentTick = true;
    }
    if (!shared || (differentTick && Math.abs(difference) <= 0.01 * shared)) {
      // Equally plausible geometry: keep both readings for verification.
      bars.set(line, [middle, start]);
      continue;
    }
    const marks = new Map<VectorText, Graduation>();
    const [preferred, other] = difference > 0 ? [start, middle] : [middle, start];
    for (const mark of [...preferred, ...other]) if (!marks.has(mark.text)) marks.set(mark.text, mark);
    bars.set(line, [[...marks.values()]]);
  }
  return Array.from(bars, ([id, marks]) => [index.at(id), marks]);
}

type DimensionFilter = (ends: [Point, Point], expectedMetres: number) => boolean;
const allDimensions: DimensionFilter = () => true;
const pointAlong = (line: Segment, t: number) => ({
  x: line.x0 + t * (line.x1 - line.x0), y: line.y0 + t * (line.y1 - line.y0),
});

/**
 * A scale bar as cotes: each graduation against its interval from the bar's
 * zero (its smallest graduation), within COTE_RELATIVE_TOLERANCE (a bar's
 * graduations are exact: no rounding unit). A graduation without unit takes
 * the one unit the bar prints (« 0 1 2 5 m »). A bar whose every interval is
 * implausible as a cote is not read: no cote.
 */
function barCotes(line: Segment, graduations: readonly Graduation[], denominator: number, include: DimensionFilter, detailed: boolean) {
  const units = [...new Set(graduations.flatMap((graduation) => (graduation.number.unit ? [graduation.number.unit] : [])))];
  const marks = graduations.map((graduation) => ({ ...graduation,
    value_m: graduation.number.value * metresPerUnit(graduation.number, units.length === 1 ? units[0] : null) }))
    .sort((left, right) => left.value_m - right.value_m);
  // A second zero (a text extracted twice, a « 0,00 » on each side of the line) checks nothing.
  const [zero, ...rest] = marks.filter((mark, rank) => rank === 0 || mark.value_m > marks[0].value_m);
  return rest.map((mark) => {
    const value = mark.value_m - zero.value_m;
    const ends: [Point, Point] = [pointAlong(line, zero.t), pointAlong(line, mark.t)];
    const measured = pointsToMetres(dimensionSpan(ends), denominator);
    const cote = compareDimension(`${zero.text.str.trim()} – ${mark.text.str.trim()}`, value, measured, 0, detailed);
    return { plausible: measured <= COTE_PLAUSIBLE_RATIO * value && measured * COTE_PLAUSIBLE_RATIO >= value,
      included: include(ends, value), cote: { ...cote, value_m: Math.round(value * 1e6) / 1e6 } };
  });
}

// Include a spare point around each query for floating-point roundoff.
// Coarse bounds for dense dimension queries. Round both ends down into
// one-point bins. A span of 255 or more is always kept on that axis.
// An overlap implies 0 <= strokeEnd - low <= querySpan + strokeSpan.
// Taking only its low byte may admit extra cells but never drops a hit.
function nearbyStrokes(index: SegmentGrid) {
  let boxes: Uint8Array | undefined;
  let visited = 0;
  return (point: Point, radius: number, a: Point, b: Point, pad: number) => {
    const ids = index.near(point, radius);
    visited += ids.length;
    // Do not pay for an index if a drawing has only a few candidates.
    if (!boxes && (index.length < 512 || visited <= index.length / 8)) return ids;
    // Keep the ordinary path for off-sheet coordinates well outside PDF precision.
    if (Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y)) > 2 ** 24) return ids;
    if (!boxes) {
      boxes = new Uint8Array(index.length * 4);
      for (let id = 0; id < index.length; id++) {
        const stroke = index.at(id);
        if (!stroke) continue; // An unassigned id cannot occur in a grid cell.
        const { x0, x1, y0, y1 } = stroke;
        const i = id * 4;
        if (Math.max(Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1)) > 2 ** 24) {
          boxes[i + 1] = boxes[i + 3] = 255;
          continue;
        }
        const x = Math.floor(Math.max(x0, x1)), y = Math.floor(Math.max(y0, y1));
        boxes[i] = x;
        boxes[i + 1] = Math.min(255, x - Math.floor(Math.min(x0, x1)));
        boxes[i + 2] = y;
        boxes[i + 3] = Math.min(255, y - Math.floor(Math.min(y0, y1)));
      }
    }
    const left = Math.floor(Math.min(a.x, b.x) - pad), width = Math.floor(Math.max(a.x, b.x) + pad) - left;
    const top = Math.floor(Math.min(a.y, b.y) - pad), height = Math.floor(Math.max(a.y, b.y) + pad) - top;
    let n = 0;
    for (const id of ids) {
      const i = 4 * id;
      const dx = boxes[i + 1], dy = boxes[i + 3];
      if (((boxes[i] - left) & 255) > width + dx || ((boxes[i + 2] - top) & 255) > height + dy) continue;
      ids[n++] = id;
    }
    ids.length = n;
    return ids;
  };
}

/** Readable cotes of the page with the length the drawing gives them at 1/denominator: cotes, then scale bar graduations. */
export function findCotes(texts: readonly VectorText[], index: SegmentGrid, denominator: number,
  include: DimensionFilter = allDimensions, detailed = false,
  onDimension?: (line: number, firstTick: number, lastTick: number, ...halves: number[]) => void): Cote[] {
  const cotes: Cote[] = [];
  const nearby = nearbyStrokes(index);
  // A bar that is not read gives its numbers back to the cotes.
  const bars = scaleBars(texts, index, nearby).flatMap(([line, readings]) => {
    const cotes = readings.flatMap(marks => barCotes(line, marks, denominator, include, detailed));
    // Plausibility identifies a bar. It cannot resolve equally good text anchors.
    return cotes.some(entry => entry.plausible) ? [{ graduations: readings.flat(), cotes }] : [];
  });
  const graduated = new Set(bars.flatMap((bar) => bar.graduations.map((graduation) => graduation.text)));
  for (const text of texts) {
    if (graduated.has(text)) continue;
    const parsed = parseCote(text.str);
    if (!parsed || text.height <= 0) continue;
    const h = text.height;
    let best: { id: number; segment: Segment; distance: number } | null = null;
    const centre = textCentre(text);
    for (const id of nearby(centre, Math.max(1.5 * h, text.width), centre, centre, 2 * h + 1)) {
      const segment = index.at(id);
      const beside = besideLine(text, segment, 0.1, 0.9, centre);
      if (beside && (!best || beside.distance < best.distance)) best = { id, segment, distance: beside.distance };
    }
    if (!best) continue;
    const { segment: line, id: lineId } = best;
    // Even the closest and furthest possible pair of ticks must bracket a plausible length.
    // Preserve all spans presented to a caller-supplied filter.
    if (include === allDimensions) {
      const shortest = dimensionSpan([pointAlong(line, 0.15), pointAlong(line, 0.85)]);
      const longest = dimensionSpan([pointAlong(line, -0.02), pointAlong(line, 1.02)]);
      if (pointsToMetres(shortest, denominator) > COTE_PLAUSIBLE_RATIO * parsed.value_m ||
          pointsToMetres(longest, denominator) * COTE_PLAUSIBLE_RATIO < parsed.value_m) continue;
    }
    const reach = 3 * h;
    const ends = [{ x: line.x0, y: line.y0 }, { x: line.x1, y: line.y1 }];
    // The cote spans its two ticks, even when the line runs past them.
    const tickAt = (end: 0 | 1): { id: number; t: number } | SplitTick | undefined => {
      let closest: { id: number; t: number } | undefined;
      const a = pointAlong(line, end === 0 ? -0.02 : 0.85);
      const b = pointAlong(line, end === 0 ? 0.15 : 1.02);
      const ids = nearby(ends[end], reach, a, b, 1);
      for (const id of ids) {
        const other = index.at(id);
        if (id === lineId || Math.abs(other.x1 - other.x0) > 2 * reach || Math.abs(other.y1 - other.y0) > 2 * reach) continue;
        const t = crossingAt(line, other, end);
        if (t === null || segmentLength(other) > 2 * reach) continue;
        if (closest === undefined || (end === 0 ? t > closest.t : t < closest.t)) closest = { id, t };
      }
      return closest ?? splitTick(line, end, h, index, ids);
    };
    const start = tickAt(0);
    if (start === undefined) continue;
    const end = tickAt(1);
    if (end === undefined) continue;
    if ("partner" in start && "partner" in end) {
      if (!pairedSlashes(start, end)) continue;
      onDimension?.(lineId, start.id, end.id, start.partner, end.partner);
    } else if ("partner" in start || "partner" in end) continue;
    else onDimension?.(lineId, start.id, end.id);
    const span: [Point, Point] = [pointAlong(line, start.t), pointAlong(line, end.t)];
    if (!include(span, parsed.value_m)) continue;
    const measured = pointsToMetres(dimensionSpan(span), denominator);
    if (measured > COTE_PLAUSIBLE_RATIO * parsed.value_m || measured * COTE_PLAUSIBLE_RATIO < parsed.value_m) continue;
    cotes.push(compareDimension(text.str.trim(), parsed.value_m, measured, parsed.unit_m, detailed));
  }
  for (const bar of bars) cotes.push(...bar.cotes.filter(entry => entry.included).map(entry => entry.cote));
  return cotes;
}

/** The ratio a calibration gives its page (a reference line's length on the sheet against its distance); NaN for none. */
export function calibrationDenominator(calibration: PageCalibration) {
  if ("denominator" in calibration) return calibration.denominator;
  const sheetMm = Math.hypot(calibration.to.x - calibration.from.x, calibration.to.y - calibration.from.y) * MM_PER_POINT;
  return sheetMm > 0 ? (calibration.distance_m * 1000) / sheetMm : NaN;
}

/** Transfer between revisions accepts only an unambiguous printed scale.
 * The worker can zone an ambiguous page, but never turn it into a single
 * verified scale. The check uses the worker's visible lines and dimension checks. */
export function readRevisionScale(page: VectorPageExtraction) {
  const title = cartoucheScale(page.texts);
  if (!title.scale || title.multipleScales) return null;
  const scale = checkPageScale({
    texts: page.texts, width: page.width, height: page.height,
    index: new RevisionSegmentIndex(page), viewScales: page.viewScales,
  }, title);
  return (scale.status === "verified" || scale.status === "format") && scale.denominator !== null
    ? { denominator: scale.denominator, scaleStatus: scale.status }
    : null;
}

type ScaleInput = {
  texts: readonly VectorText[];
  index: SegmentGrid;
  width: number;
  height: number;
  calibration?: PageCalibration | null;
  viewScales?: readonly number[];
};

/**
 * Whether the views of the file deny a printed scale nothing proves: the main one may be drawn at another, or is not known.
 * In millimetres or in metres, not in centimetres: 1/5 in millimetres would then pass for 1/50.
 */
export const deniedByViews = (printed: number, views?: readonly number[]) => views !== undefined &&
  !(views.length > 0 && views.every((unitsPerMm) => [1, 1000].some((unit) => Math.abs((unitsPerMm * unit) / printed - 1) <= 0.01)));

export function readPageScale(input: ScaleInput): PageScale {
  return checkPageScale(input, cartoucheScale(input.texts));
}

function checkPageScale(input: ScaleInput, title: ReturnType<typeof cartoucheScale>): PageScale {
  const page_mm: [number, number] = [Math.round(input.width * MM_PER_POINT), Math.round(input.height * MM_PER_POINT)];
  const { scale, ambiguous, candidates, multipleScales } = title;
  const format = cartoucheFormat(input.texts);
  const formatInfo = { cartouche: format?.text ?? null, cartouche_mm: format?.mm ?? null, page_mm,
    matches: format ? formatMatches(format.mm, page_mm) : null };
  const base = { rule_version: SCALE_RULE_VERSION, cartouche: scale, candidates, format: formatInfo, calibration: null };
  const primary = input.calibration;
  if (primary && !("printed" in primary && deniedByViews(primary.denominator, input.viewScales))) {
    const reference: [Point, Point] | null = "from" in primary ? [primary.from, primary.to] : null;
    const pageBox = { x0: 0, y0: 0, x1: input.width, y1: input.height };
    const denominator = calibrationDenominator(primary);
    if (Number.isFinite(denominator) && denominator > 0 && (!reference || reference.every(point => boxContains(pageBox, point)))) {
      const span = reference ? dimensionSpan(reference) : ("span_pt" in primary ? primary.span_pt : undefined);
      // Older preparations only keep a distance. An equal cote could still be the original one.
      const referenceMetres = "reference_m" in primary ? primary.reference_m : undefined;
      const independent: DimensionFilter = (ends, expected) => reference ? !sameDimensionLine(reference, ends)
        : (span === undefined || Math.abs(dimensionSpan(ends) - span) > Math.max(1, dimensionTolerance(span, 0))) &&
          (referenceMetres === undefined || Math.abs(expected - referenceMetres) > dimensionTolerance(referenceMetres, 0));
      const cotes = findCotes(input.texts, input.index, denominator, independent, true);
      const calibration = { denominator: Number(denominator.toPrecision(14)), source: primary.source,
        ...(span === undefined ? {} : { reference_span_pt: span }), ...(reference ? { reference_line: reference } : {}), multiple_scales: multipleScales };
      return !multipleScales && cotes.some(cote => !cote.consistent)
        ? { ...base, status: "unverified", reason: "dimension_mismatch", denominator: null, cotes, calibration }
        : { ...base, status: "calibrated", reason: null, denominator, cotes, calibration };
    }
  }
  if (!scale) return { ...base, status: "unverified", reason: ambiguous ? "ambiguous_scale" : "no_scale", denominator: null, cotes: [] };
  const cotes = findCotes(input.texts, input.index, scale.denominator);
  if (cotes.some((cote) => !cote.consistent)) return { ...base, status: "unverified", reason: "dimension_mismatch", denominator: null, cotes };
  if (cotes.length > 0) return { ...base, status: "verified", reason: null, denominator: scale.denominator, cotes };
  if (formatInfo.matches === true && !deniedByViews(scale.denominator, input.viewScales)) return { ...base, status: "format", reason: null, denominator: scale.denominator, cotes };
  return { ...base, status: "unverified", reason: formatInfo.matches === false ? "no_dimension_format_differs" : "no_dimension_format_unknown",
    denominator: null, cotes };
}

/** The « n » of a « 1/n » scale as shown to the operator: whole, or with one decimal. */
export function formatDenominator(denominator: number) {
  return Number.isInteger(denominator) ? String(denominator) : denominator.toFixed(1);
}
