import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { isGrey, isNearWhite, parseHexColor } from "@/lib/takeoff/vectors/colors";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { emptyBox, extendBox, textFrame, type Box } from "@/lib/takeoff/vectors/geometry";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { airDuctOfLegendCode, networkOfLegendCode, networkOfLegendText } from "@/lib/takeoff/vectors/vocabulary";

// Legend of a page without layers (TI-662 step 3, keywords): an entry is a
// text that is a network code alone (« ECS », « EU/EV », « EG VC »),
// horizontal as the sheet reads (within 0.02 rad of one page axis, either way:
// a page turned by /Rotate 90, 180 or 270, or drawn turned, reads as drawn; a
// code written across that axis is a pipe's inline tag), with the strokes
// drawn on its row after it. The legend is read along both page axes and the
// one giving more entries is kept (on a tie, the axis most of the page's
// characters run along): vertical labels outnumbering an upright legend do not
// turn the sheet. The row is
// read in the code's own frame (along its baseline, and across it towards the
// top of its glyphs): the strokes' centre within 0.6 text height of the
// text's, after the text, within 40 heights and before the next text on the
// row, no taller than 1.5 heights, the whole sample no longer than 25 heights
// (a longer run is a pipe tagged inline on the plan): their colours are the
// network's. Black, grey and near-white strokes are never a network colour
// (table lines, frames, background).
// - Version 4 (TI-755): the text of a row may also name its network in full
//   (« Eau froide », « Retour eau glacée »), or describe it before its code in
//   brackets (« Eau froide (EF) »): vocabulary.ts networkOfLegendText. A text
//   naming two networks is no entry. The sample may also come before the text:
//   it ends before the text starts, within 40 heights and after the end of the
//   previous text on the row, and the entry's box reaches the end of the text.
//   A legend is read with its samples after its texts and before them, along
//   both axes; the reading with more entries is kept (on a tie, samples after,
//   then the characters' axis). Any row but a code alone followed by its sample
//   counts only beside another row of its reading starting on the same column
//   (within one text height along the row, at most 8 heights across): a name or
//   a code after a short run of pipe on the plan is no legend row.
// - A colour drawn in the samples of one network is that network's. A colour
//   drawn for two networks is shared: when one network contains the others
//   (EUV contains EU and EV; CHW contains CHW-S and CHW-R…), the colour is that
//   network's, otherwise it stays « à revoir » with its candidates, which the
//   labels may decide per run of pipe.
// - The legend box (entries and samples, plus 2 text heights) is excluded from
//   the measure.

export const LEGEND_RULE_VERSION = 4;
/** Longest legend sample, in text heights: a longer run after a code is a pipe tagged inline, not a sample. */
export const LEGEND_SAMPLE_MAX_HEIGHTS = 25;

/** The parent network of a member (EU and EV of EUV, a supply or a return of its network), as the bench's CONFOUNDED_NETWORKS. */
export const PARENT_NETWORK: Partial<Record<NetworkCode, NetworkCode>> = {
  EU: "EUV", EV: "EUV", "CHW-S": "CHW", "CHW-R": "CHW", "HW-S": "HW", "HW-R": "HW", "GLY-S": "GLY", "GLY-R": "GLY",
  "HRC-S": "HRC", "HRC-R": "HRC", "CW-S": "CW", "CW-R": "CW",
};
const PARENT = PARENT_NETWORK;

/** The network containing every one of these (itself included), or null. */
export function commonNetwork(networks: readonly NetworkCode[]): NetworkCode | null {
  const unique = [...new Set(networks)];
  if (unique.length === 1) return unique[0];
  for (const candidate of unique) {
    if (unique.every((network) => network === candidate || PARENT[network] === candidate)) return candidate;
  }
  const parents = new Set(unique.map((network) => PARENT[network] ?? network));
  return parents.size === 1 ? [...parents][0] : null;
}

/** Quarter turn (0 to 3) of a baseline within 0.02 rad of a page axis (by its sine), else null. */
function quarterOf(angle: number): number | null {
  const quarter = Math.round(angle / (Math.PI / 2));
  if (Math.abs(Math.sin(angle - (quarter * Math.PI) / 2)) > 0.02) return null;
  return ((quarter % 4) + 4) % 4;
}

/** The axis most of the page's characters run along: 0 along page x, 1 along page y (x on a tie). */
function readingAxis(texts: readonly VectorText[]) {
  const characters = [0, 0];
  for (const text of texts) {
    const quarter = quarterOf(text.angle);
    if (quarter !== null) characters[quarter % 2] += text.str.trim().length;
  }
  return characters[1] > characters[0] ? 1 : 0;
}

export type LegendEntry = { text: string; network: NetworkCode; colors: string[]; box: Box; sampleLength_pt: number };
export type LegendColor = { color: string; network: NetworkCode | null; candidates: NetworkCode[] };
export type PageLegend = { version: number; entries: LegendEntry[]; colors: LegendColor[]; boxes: Box[] };

export function readLegend(model: PageModel): PageLegend {
  // The legend along each page axis, its samples after or before its texts; the reading with more entries is the
  // sheet's. On a tie, samples after their texts (TI-662) first, then the characters' axis.
  const preferred = readingAxis(model.extraction.texts);
  const readings = (["after", "before"] as const).flatMap((side) => [readLegendAlong(model, preferred, side), readLegendAlong(model, 1 - preferred, side)]);
  return readings.reduce((best, reading) => (reading.entries.length > best.entries.length ? reading : best));
}

/** A row of a legend: a code text, what it names, and the colours drawn on its row after it (or before it). */
type LegendRow<T> = {
  text: VectorText; value: T; colors: string[]; box: Box; sampleLength_pt: number;
  /** In the text's own frame: its reading direction along the sheet's axis, its start along its row, its row's centre line across it, its height. */
  sign: number; start: number; centre: number; height: number;
};

/** Where a legend draws a row's sample: after its text (« EF ——— »), or before it (« ——— Eau froide (EF) »). */
type SampleSide = "after" | "before";

/**
 * The rows of a legend along one axis (0: the sheet's horizontal along page x, 1: along page y): every text that
 * `codeOf` reads as a code, with the colours of its samples (none black, grey or near-white), drawn on its row after
 * the text or before it.
 */
function legendRowsAlong<T>(model: PageModel, axis: number, codeOf: (text: string) => T | null, side: SampleSide = "after"): LegendRow<T>[] {
  const { extraction, segments, segmentGroup, segmentNearWhite, groups } = model;
  // Rows are read in the sheet's frame (along its horizontal, up across it), reversed for a code that reads the other way.
  const sheet = textFrame((axis * Math.PI) / 2);
  const codes = extraction.texts.flatMap((text) => {
    const value = codeOf(text.str);
    const quarter = quarterOf(text.angle);
    if (value === null || quarter === null || quarter % 2 !== axis || text.height <= 0) return [];
    const sign = quarter === axis ? 1 : -1;
    const start = sign * sheet.along(text.x, text.y);
    // In the code's frame: its row's centre line half a height above its baseline, its end one width along it.
    return [{ text, value, sign, cu: sign * sheet.up(text.x, text.y) + text.height / 2, start, end: start + text.width, h: text.height }];
  });
  if (codes.length === 0) return [];
  // The other texts of a code's row, in its frame.
  const rowTexts = (code: (typeof codes)[number]) => extraction.texts
    .filter((text) => text !== code.text && Math.abs(code.sign * sheet.up(text.x, text.y) + code.h / 2 - code.cu) <= 0.6 * code.h);
  // After its text, a row's samples end before the next text on that row (a multi-column legend puts the next code there).
  // Before its text, they start after the end of the previous text on that row, within 40 heights.
  const windows = codes.map((code) => {
    if (side === "after") {
      return { from: code.end, to: Math.min(code.end + 40 * code.h, ...rowTexts(code)
        .filter((text) => code.sign * sheet.along(text.x, text.y) > code.end).map((text) => code.sign * sheet.along(text.x, text.y))) };
    }
    const ends = rowTexts(code).map((text) => Math.max(code.sign * sheet.along(text.x, text.y),
      code.sign * sheet.along(text.x + text.width * Math.cos(text.angle), text.y + text.width * Math.sin(text.angle))));
    return { from: Math.max(code.start - 40 * code.h, ...ends.filter((end) => end <= code.start)), to: code.start };
  });
  const samples = codes.map(() => ({ colors: new Set<string>(), box: emptyBox(), first: Infinity, last: -Infinity }));
  segments.forEach((segment, id) => {
    const top = Math.min(segment.y0, segment.y1), bottom = Math.max(segment.y0, segment.y1);
    const left = Math.min(segment.x0, segment.x1), right = Math.max(segment.x0, segment.x1);
    // The segment in the sheet's frame: its extent along the rows (a0..a1) and across them (u0..u1).
    const along0 = sheet.along(segment.x0, segment.y0), along1 = sheet.along(segment.x1, segment.y1);
    const up0 = sheet.up(segment.x0, segment.y0), up1 = sheet.up(segment.x1, segment.y1);
    const a0 = Math.min(along0, along1), a1 = Math.max(along0, along1), u0 = Math.min(up0, up1), u1 = Math.max(up0, up1);
    for (const [index, code] of codes.entries()) {
      // In the code's own frame (reversed when it reads the other way).
      const first = code.sign > 0 ? a0 : -a1, last = code.sign > 0 ? a1 : -a0;
      const low = code.sign > 0 ? u0 : -u1, high = code.sign > 0 ? u1 : -u0;
      if (high - low > 1.5 * code.h || Math.abs((low + high) / 2 - code.cu) > 0.6 * code.h) continue;
      const window = windows[index];
      if (side === "after" && (first < window.from || first > window.to || last > window.to + code.h)) continue;
      if (side === "before" && (last > window.to || last < window.from || first < window.from - code.h)) continue;
      // The segment's own colour: its group's, unless near-white; a layer of several colours does not tell it, and
      // its sample is not read (only the air-duct legend reads a page with layers).
      if (segmentNearWhite[id]) continue;
      const own = groups[segmentGroup[id]].colors.filter((color) => !isNearWhite(color));
      if (own.length !== 1 || isGrey(own[0])) continue;
      const sample = samples[index];
      sample.colors.add(own[0]);
      extendBox(sample.box, left, top);
      extendBox(sample.box, right, bottom);
      sample.first = Math.min(sample.first, first);
      sample.last = Math.max(sample.last, last);
    }
  });
  const rows: LegendRow<T>[] = [];
  for (const [index, code] of codes.entries()) {
    const sample = samples[index];
    if (sample.colors.size === 0 || sample.last - sample.first > LEGEND_SAMPLE_MAX_HEIGHTS * code.h) continue;
    const box = { ...sample.box };
    // The top of the code's glyphs at its start: they rise along (sin, −cos) of its frame.
    extendBox(box, code.text.x + code.sign * sheet.sin * code.h, code.text.y - code.sign * sheet.cos * code.h);
    // A sample before its text: the box reaches the end of the text's baseline, past the sample.
    if (side === "before") extendBox(box, code.text.x + code.sign * sheet.cos * code.text.width, code.text.y + code.sign * sheet.sin * code.text.width);
    rows.push({ text: code.text, value: code.value, colors: [...sample.colors].sort(), box, sampleLength_pt: Math.max(0, sample.last - sample.first),
      sign: code.sign, start: code.start, centre: code.cu, height: code.h });
  }
  return rows;
}

/** Furthest across a column, in text heights, between a row and the next row of its legend. */
const LEGEND_COLUMN_GAP_HEIGHTS = 8;

/**
 * The rows of one legend layout that count. A code alone with its sample after it counts on its own (TI-662). Any
 * other row (a name in full, a description with its code in brackets, or a sample before its text) counts only beside
 * another row of the layout starting on the same column (within one text height along the row), on another row at
 * most 8 heights away: a network name or code after a short run of pipe on the plan is no legend.
 */
function columnRows(rows: readonly LegendRow<NetworkCode>[], side: SampleSide) {
  return rows.filter((row) => (side === "after" && networkOfLegendCode(row.text.str) !== null) || rows.some((other) => {
    const height = Math.max(row.height, other.height), across = Math.abs(other.centre - row.centre);
    return other !== row && other.sign === row.sign && Math.abs(other.start - row.start) <= height
      && across > 0.6 * height && across <= LEGEND_COLUMN_GAP_HEIGHTS * height;
  }));
}

/** The legend read with the sheet's horizontal along page x (axis 0) or page y (axis 1), its samples after or before its texts. */
function readLegendAlong(model: PageModel, axis: number, side: SampleSide): PageLegend {
  const entries: LegendEntry[] = columnRows(legendRowsAlong(model, axis, networkOfLegendText, side), side).map((row) => ({
    text: row.text.str.trim(), network: row.value, colors: row.colors, box: row.box, sampleLength_pt: row.sampleLength_pt,
  }));
  const byColor = new Map<string, NetworkCode[]>();
  for (const entry of entries) {
    for (const color of entry.colors) byColor.set(color, [...(byColor.get(color) ?? []), entry.network]);
  }
  const colors = [...byColor.entries()].map(([color, networks]) => ({
    color, network: commonNetwork(networks), candidates: [...new Set(networks)].sort(),
  })).sort((left, right) => (left.color < right.color ? -1 : 1));
  return { version: LEGEND_RULE_VERSION, entries, colors, boxes: legendBoxes(entries, axis) };
}

/** The air-duct rows of a page's legend (TI-704): their codes and the colours of their samples, sorted. */
export type AirDuctLegend = { codes: string[]; colors: string[] };

/**
 * The air-duct rows of a ventilation legend (« AN », « AS », « AEX »… alone, vocabulary.ts airDuctOfLegendCode), read
 * on their rows as the network legend is, along the axis giving more rows (the characters' axis on a tie). Their
 * colours are ducts, never a network: the Decisions candidates leave them out (group-decisions.ts). They are no
 * entry of the network legend, and their rows are no legend box: the measure never sees them.
 */
export function readAirDuctLegend(model: PageModel): AirDuctLegend {
  const preferred = readingAxis(model.extraction.texts);
  const first = legendRowsAlong(model, preferred, airDuctOfLegendCode);
  const other = legendRowsAlong(model, 1 - preferred, airDuctOfLegendCode);
  const rows = other.length > first.length ? other : first;
  return { codes: [...new Set(rows.map((row) => row.value))].sort(), colors: [...new Set(rows.flatMap((row) => row.colors))].sort() };
}

/** Entries close to each other form one legend box (2 text heights around: a row's thickness, across the sheet's axis). */
function legendBoxes(entries: readonly LegendEntry[], axis: number): Box[] {
  const boxes: Box[] = [];
  for (const entry of entries) {
    const margin = Math.max(4, axis === 0 ? entry.box.y1 - entry.box.y0 : entry.box.x1 - entry.box.x0);
    const grown = { x0: entry.box.x0 - margin, y0: entry.box.y0 - margin, x1: entry.box.x1 + margin, y1: entry.box.y1 + margin };
    const touching = boxes.find((box) => box.x0 <= grown.x1 && grown.x0 <= box.x1 && box.y0 <= grown.y1 && grown.y0 <= box.y1);
    if (touching) {
      extendBox(touching, grown.x0, grown.y0);
      extendBox(touching, grown.x1, grown.y1);
    } else {
      boxes.push(grown);
    }
  }
  return boxes;
}

/** Largest channel gap allowed between a colour and the tint or shade of a legend colour. */
export const TINT_TOLERANCE = 10;

/** t in [0, 1] such that color ≈ base + t × (towards − base), with its largest channel residual. */
function mixOf(color: { r: number; g: number; b: number }, base: { r: number; g: number; b: number }, towards: number) {
  const channels = [[color.r, base.r], [color.g, base.g], [color.b, base.b]] as const;
  let numerator = 0, denominator = 0;
  for (const [value, origin] of channels) {
    numerator += (value - origin) * (towards - origin);
    denominator += (towards - origin) * (towards - origin);
  }
  const t = denominator === 0 ? 0 : Math.max(0, Math.min(1, numerator / denominator));
  const residual = Math.max(...channels.map(([value, origin]) => Math.abs(value - (origin + t * (towards - origin)))));
  return { t, residual };
}

/** Whether a colour is a tint of a base colour (mixed with white, 10 to 85 %), within TINT_TOLERANCE on every channel. */
export function isTint(color: string, base: string) {
  const rgb = parseHexColor(color), origin = parseHexColor(base);
  if (!rgb || !origin) return false;
  const tint = mixOf(rgb, origin, 255);
  return tint.t >= 0.1 && tint.t <= 0.85 && tint.residual <= TINT_TOLERANCE;
}

/**
 * Whether a colour is a tint (mixed with white, 10 to 85 %) or a shade (mixed with black, 10 to 60 %) of a base
 * colour, within TINT_TOLERANCE on every channel. A colour is neither a tint nor a shade of itself.
 */
export function isTintOrShade(color: string, base: string) {
  const rgb = parseHexColor(color), origin = parseHexColor(base);
  if (!rgb || !origin) return false;
  const shade = mixOf(rgb, origin, 0);
  return isTint(color, base) || (shade.t >= 0.1 && shade.t <= 0.6 && shade.residual <= TINT_TOLERANCE);
}

/**
 * The legend colour a stroke colour is drawn in: the colour itself, or a tint
 * (mixed with white, 10 to 85 %) or shade (mixed with black, 10 to 60 %) of
 * it, as drawing tools render a pipe's outline and 3D shading. A colour close
 * to the tints of two networks takes their common network, else stays « à
 * revoir » with both as candidates. Grey and near-white colours never match.
 */
export function matchLegendColor(legend: PageLegend, color: string): LegendColor | null {
  const exact = legend.colors.find((entry) => entry.color === color);
  if (exact) return exact;
  const rgb = parseHexColor(color);
  if (!rgb || isNearWhite(color) || isGrey(color)) return null;
  const matches = legend.colors.filter((entry) => isTintOrShade(color, entry.color));
  if (matches.length === 0) return null;
  const candidates = [...new Set(matches.flatMap((entry) => entry.candidates))].sort();
  return { color, network: commonNetwork(matches.flatMap((entry) => (entry.network ? [entry.network] : entry.candidates))), candidates };
}
