import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { isGrey, isNearWhite, isPaleColor, parseHexColor } from "@/lib/takeoff/vectors/colors";
import type { VectorGroupKey, VectorText } from "@/lib/takeoff/vectors/extraction";
import { boxContains, distanceToSegment, emptyBox, extendBox, orientation, orientationGap, segmentEntersBox, segmentLength, SegmentIndex, textFrame, type Box, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { GroupStats, PageModel } from "@/lib/takeoff/vectors/page-model";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import { mayStartStatus, saysStatus, saysToLay, withoutStatus, withoutToLay } from "@/lib/takeoff/vectors/pipe-status";
import { airDuctOfLegendCode, askedPipesOf, COMES_BACK, LEAVES, legendPipeSpecification, networkOfLegendCode, networkOfLegendText, normalizeToken, statusOfText } from "@/lib/takeoff/vectors/vocabulary";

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
// - Version 5 (TI-754, TI-756): keep the PDF dash pattern of each sample. If
//   two networks share a colour, resolve by the pattern, leaving ambiguities
//   to the labels. Ignore sample width and dash phase. Rows marked existing,
//   retained or to be removed keep their strokes for review. A tint or shade
//   can inherit a network only when drawn along strokes of the named colour.
// - Version 7: a code printed alone beside a stroke is no row when the legend
//   found (at least 3 different rows in columns, or codes on one line) already
//   names its network and the stroke brings no colour of its own (already in
//   that legend, or pale): it is a pipe's own label. The reading kept is the one
//   whose legend found names the most networks, then has the most different
//   rows, before the one with more entries: neither codes stacked at the end of
//   pipes nor codes printed along them win over it.
// - Version 8: a legend is a block, one row beside another, in a column or on one line, naming two networks (three when
//   it only prints codes) with at most half of its colours shared between two of them. Codes written on the drawing beside
//   ducts, doors or radiators in several colours are no block. A code printed alone still counts on its own only when it
//   stands apart from the drawing (standsApart). A row may name the trade before its network and where the pipe runs after it.
//   Its sample ends at the first wide blank (sampleOf): a pipe of the plan on the same row is no part of it.
// - Version 9: a legend may show what is there with its sample before the text, and what is to lay in the column beside with
//   its sample after (besideLegend). « À créer », « à poser » or « projeté » no longer hide the network, and the width of the
//   line tells an existing pipe from a new one of the same colour (networksOfWidth).
// - Version 10: every way to say that nobody lays a network counts (pipe-status.ts: « à démolir », « abandonné », « hors lot »,
//   « hors projet »…), not « existant », « conservé » and « à déposer » alone. A row that also speaks of a new work, of a
//   connection or of a place around the pipe (« bâtiment existant ») is no row.
// - Version 11: beside the rows of a legend, one whose words may be said of a pipe to lay or of one that is there (« Branchement
//   EU existant », « Liaison existante », « EU DEP ») keeps its pen for a question (askedRows). Naming no network, it has that of
//   the row of its colour. It never makes a legend, nor changes what the other rows name. A symbol
//   (drawnAsPipe) holds nothing of a network, nor does a row of the column beside it (`near`).
// - The legend box (entries and samples, plus 2 text heights) is excluded from
//   the measure.

export const LEGEND_RULE_VERSION = 11;
/** Longest legend sample, in text heights: a longer run after a code is a pipe tagged inline, not a sample. */
export const LEGEND_SAMPLE_MAX_HEIGHTS = 25;

/** The parent network of a member (EU and EV of EUV, a supply or a return of its network), as the bench's CONFOUNDED_NETWORKS. */
export const PARENT_NETWORK: Partial<Record<NetworkCode, NetworkCode>> = {
  EU: "EUV", EV: "EUV", "CHW-S": "CHW", "CHW-R": "CHW", "HW-S": "HW", "HW-R": "HW", "GLY-S": "GLY", "GLY-R": "GLY",
  "HRC-S": "HRC", "HRC-R": "HRC", "CW-S": "CW", "CW-R": "CW",
};
const PARENT = PARENT_NETWORK;

/** A DN passes between two joined runs of one network, or of a parent and one of its members (EUV and EU), never two members. */
export function networksJoin(from: NetworkCode | null, to: NetworkCode | null) {
  if (from === to) return true;
  if (from === null || to === null) return false;
  return PARENT_NETWORK[from] === to || PARENT_NETWORK[to] === from;
}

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

type LegendStroke = { color: string; dashPattern: string | null; width?: number };
type NonProjectStroke = LegendStroke & { network: NetworkCode };
/** The pen of a row that may draw pipes nobody has to lay. `named`: its own words name their networks, not its colour. */
type AskedStroke = LegendStroke & { networks: NetworkCode[]; named: boolean };
export type LegendEntry = { text: string; network: NetworkCode; colors: string[]; strokes: LegendStroke[]; box: Box; sampleLength_pt: number };
export type LegendColor = { color: string; network: NetworkCode | null; candidates: NetworkCode[] };
export type PageLegend = { version: number; entries: LegendEntry[]; colors: LegendColor[]; nonProject: NonProjectStroke[]; asked?: AskedStroke[]; boxes: Box[] };

function dashPattern(dash: string | null) {
  return dash?.split("@", 1)[0] ?? null;
}

/** Match only an exact, unambiguous legend sample. A simple code or a
 * retained network drawn with the same pen makes its material uncertain. */
export function completeLegendMaterials(legend: PageLegend, groups: readonly VectorGroupKey[], geometry: ReadonlyArray<{ readonly styles: readonly number[] }>, measured: NetworkRun[]) {
  type Specification = NonNullable<ReturnType<typeof legendPipeSpecification>> & { source: string };
  const byInk = new Map<string, Specification | null>();
  const ink = (color: string, dash: string | null) => color + ":" + (dash ?? "");
  for (const entry of legend.entries) {
    const specification = legendPipeSpecification(entry.text);
    for (const stroke of entry.strokes) {
      const key = ink(stroke.color, stroke.dashPattern);
      const previous = byInk.get(key);
      const conflicting = previous !== undefined && (!previous || !specification ||
        previous.network !== specification.network || previous.material !== specification.material ||
        previous.notation !== specification.notation || previous.dn !== specification.dn);
      byInk.set(key, !specification || conflicting ? null : { ...specification, source: entry.text });
    }
  }
  for (const stroke of legend.nonProject) byInk.delete(ink(stroke.color, stroke.dashPattern));
  if (![...byInk.values()].some(Boolean)) return;
  const specifications = groups.map(group => byInk.get(ink(group.color, dashPattern(group.dash))) ?? null);
  for (const [id, run] of measured.entries()) {
    if (run.material !== null || run.dn === null) continue;
    const styles = geometry[id].styles;
    const first = specifications[styles[0]];
    if (!first || !styles.every(style => {
      const spec = specifications[style];
      return spec?.network === run.network && spec.dn === run.dn && spec.notation === run.notation && spec.material === first.material;
    })) continue;
    run.material = first.material;
    run.materialLegend = first.source;
  }
}

/** A candidate filter limits row starts, never the texts that can interrupt a sample or complete a split label. */
export function readLegend(model: PageModel, candidates?: ReadonlySet<VectorText>): PageLegend {
  // The legend along each page axis, its samples after or before its texts; the reading whose legend found names more
  // networks, then more entries, is the sheet's. On a tie, samples after their texts (TI-662) first, then the
  // characters' axis.
  const preferred = readingAxis(model.extraction.texts);
  const readings = (["after", "before"] as const).flatMap((side) =>
    [readLegendAlong(model, preferred, side, candidates), readLegendAlong(model, 1 - preferred, side, candidates)]);
  const better = (left: LegendReading, right: LegendReading) =>
    (left.networks - right.networks || left.different - right.different || left.rows - right.rows) > 0;
  const best = readings.reduce((left, reading) => (better(reading, left) ? reading : left));
  const other = readings.find(({ axis, side }) => axis === best.axis && side !== best.side);
  const beside = other ? besideLegend(best.kept, other.kept) : [];
  const loop = printsLoop(model), asked = [...askedRows(model, best.kept, best, loop, candidates), ...(other ? askedRows(model, beside, other, loop, candidates) : [])];
  // Written in two texts, « Eaux usées » then « DEP », a row was read without its status.
  const whole = new Set(asked.map(({ text }) => text));
  return legendOf([...best.kept, ...beside].filter(({ text }) => !whole.has(text)), asked, loop, best.axis);
}

/** A row of a legend: a code text, what it names, and the colours drawn on its row after it (or before it). */
type LegendRow<T> = {
  /** `description`: what is printed after its sample; `near`: whether close enough to be of this row and not of the column beside. */
  text: VectorText; value: T; description?: string; near?: boolean; colors: string[]; strokes: LegendStroke[]; box: Box; sampleLength_pt: number;
  /** The segments of its sample. */
  sample: readonly number[];
  /** In the text's own frame: its reading direction along the sheet's axis, its start along its row, its row's centre line across it, its height. */
  sign: number; start: number; centre: number; height: number;
  /** Whether the sample's line goes on across the text: the pipe the code is written on (goesOnAcross). */
  written: () => boolean;
  /** Its extent when nothing touches it (freeExtent). */
  free: () => [number, number] | null;
  /** Whether the sample stands apart from the drawing (standsApart). */
  apart: () => boolean;
  /** The strokes of the sample, and those of its colours across its text. */
  ink: () => readonly number[];
};

/** Where a legend draws a row's sample: after its text (« EF ——— »), or before it (« ——— Eau froide (EF) »). */
type SampleSide = "after" | "before";

type PlacedLegendText = { text: VectorText; sign: number; cu: number; start: number; end: number; h: number };
type PlacedLegendLabel<T> = PlacedLegendText & { value: T; continuation?: readonly PlacedLegendText[] };

function adjacentText(left: PlacedLegendText, right: PlacedLegendText, height: number) {
  const gap = right.start - left.end;
  return gap >= 0 && gap <= height;
}

/** Recover a name and a scope status split into adjacent PDF text fragments before their sample. `complete`: whether a text says both. */
function splitStatusLabels<T>(placed: readonly PlacedLegendText[], codeOf: (text: string) => T | null, candidates?: ReadonlySet<VectorText>,
  complete = (text: string) => Boolean(nonProjectOf(text)?.network)) {
  const labels: PlacedLegendLabel<T>[] = [];
  for (const marker of placed) {
    if (candidates && !candidates.has(marker.text)) continue;
    const token = normalizeToken(marker.text.str).trim();
    if (!mayStartStatus(token) || complete(marker.text.str)) continue;
    const row = placed.filter((entry) => entry.sign === marker.sign && Math.abs(entry.start - marker.start) <= 40 * marker.h
      && Math.abs(entry.cu - marker.cu) <= 0.6 * marker.h).sort((left, right) => left.start - right.start);
    const at = row.indexOf(marker);
    let first = at, last = at;
    while (first > 0 && adjacentText(row[first - 1], row[first], marker.h)) first--;
    while (last + 1 < row.length && adjacentText(row[last], row[last + 1], marker.h)) last++;
    for (let from = at; from >= first; from--) {
      for (let to = at; to <= last; to++) {
        if (from === to) continue;
        const continuation = row.slice(from + 1, to + 1);
        const phrase = [row[from], ...continuation].map(({ text }) => text.str).join(" ");
        if (!complete(phrase)) continue;
        const value = codeOf(phrase);
        if (value !== null) labels.push({ ...row[from], end: row[to].end, value, continuation });
      }
    }
  }
  return labels;
}

/** Widest blank inside a sample, in text heights: between its dashes, or between the two samples of a row. */
const SAMPLE_GAP_HEIGHTS = 3;

/** A stroke is only put to the codes of its strip of the sheet, this high (pt): a page has hundreds of thousands of strokes. */
const ROW_STRIP_PT = 10;
const stripOf = (up: number) => Math.floor(up / ROW_STRIP_PT);

/** A stroke on a code's row, coloured or a dark one as long as a sample: its extent along the row, in the code's frame. */
type RowStroke = { id: number; first: number; last: number; color: string };

/**
 * The coloured strokes of a row's sample: from the text outwards, up to the first wide blank. A stroke of the plan lies
 * beyond it, or beyond the black or grey sample of a row that names no colour.
 */
function sampleOf(strokes: readonly RowStroke[], side: SampleSide, gap: number, repeated: (stroke: RowStroke) => boolean = () => false) {
  const near = ({ first, last }: RowStroke) => (side === "after" ? first : -last), far = ({ first, last }: RowStroke) => (side === "after" ? last : -first);
  const coloured = strokes.filter(({ color }) => !isGrey(color)), outwards = [...coloured].sort((left, right) => near(left) - near(right));
  const column = coloured.filter(repeated);
  if (coloured.length === 0 || strokes.some((stroke) => isGrey(stroke.color) && near(outwards[0]) - far(stroke) > gap)) return column;
  let reach = far(outwards[0]);
  for (const stroke of outwards) {
    if (near(stroke) - reach > gap) break;
    reach = Math.max(reach, far(stroke));
  }
  return coloured.filter((stroke) => near(stroke) <= reach || column.includes(stroke));
}

/**
 * The rows of a legend along one axis (0: the sheet's horizontal along page x, 1: along page y): every text that
 * `codeOf` reads as a code, with the colours of its samples (none black, grey or near-white), drawn on its row after
 * the text or before it.
 */
function legendRowsAlong<T>(model: PageModel, axis: number, codeOf: (text: string) => T | null, side: SampleSide = "after",
  candidates?: ReadonlySet<VectorText>, complete?: (text: string) => boolean): LegendRow<T>[] {
  const { extraction, segmentGroup, segmentNearWhite, groups } = model;
  // Rows are read in the sheet's frame (along its horizontal, up across it), reversed for a code that reads the other way.
  const sheet = textFrame((axis * Math.PI) / 2);
  const placed = extraction.texts.flatMap((text): PlacedLegendText[] => {
    const quarter = quarterOf(text.angle);
    if (quarter === null || quarter % 2 !== axis || text.height <= 0) return [];
    const sign = quarter === axis ? 1 : -1;
    const start = sign * sheet.along(text.x, text.y);
    // In the code's frame: its row's centre line half a height above its baseline, its end one width along it.
    return [{ text, sign, cu: sign * sheet.up(text.x, text.y) + text.height / 2, start, end: start + text.width, h: text.height }];
  });
  const codes: PlacedLegendLabel<T>[] = placed.flatMap((entry) => {
    if (candidates && !candidates.has(entry.text)) return [];
    const value = codeOf(entry.text.str);
    return value === null ? [] : [{ ...entry, value }];
  });
  codes.push(...splitStatusLabels(placed, codeOf, candidates, complete));
  if (codes.length === 0) return [];
  // The other texts of a code's row, in its frame. A slanted one names a symbol drawn beside the row (« EF » on its arrow).
  const rowTexts = (code: (typeof codes)[number]) => extraction.texts
    .filter((text) => text !== code.text && quarterOf(text.angle) !== null && Math.abs(code.sign * sheet.up(text.x, text.y) + code.h / 2 - code.cu) <= 0.6 * code.h);
  // After its text, a row's samples end before the next text on that row (a multi-column legend puts the next code there).
  // Before its text, they start after the end of the previous text on that row, within 40 heights.
  const windows = codes.map((code) => {
    if (side === "after") {
      const following = rowTexts(code).map((text) => ({ text, start: code.sign * sheet.along(text.x, text.y) }))
        .filter(({ start }) => start > code.end && start < code.end + 40 * code.h).sort((a, b) => a.start - b.start);
      return { from: code.end, to: following[0]?.start ?? code.end + 40 * code.h, following };
    }
    const ends = rowTexts(code).map((text) => Math.max(code.sign * sheet.along(text.x, text.y),
      code.sign * sheet.along(text.x + text.width * Math.cos(text.angle), text.y + text.width * Math.sin(text.angle))));
    return { from: Math.max(code.start - 40 * code.h, ...ends.filter((end) => end <= code.start)), to: code.start };
  });
  const drawn = codes.map((): RowStroke[] => []);
  // The codes by strip, a whole text height on each side of their row: the test below takes 0.6.
  const codesAt = new Map<number, number[]>();
  codes.forEach(({ sign, cu, h }, index) => {
    for (let strip = stripOf(sign * cu - h); strip <= stripOf(sign * cu + h); strip += 1) codesAt.set(strip, [...codesAt.get(strip) ?? [], index]);
  });
  model.segments.forEach((segment, id) => {
    const up0 = sheet.up(segment.x0, segment.y0), up1 = sheet.up(segment.x1, segment.y1), facing = codesAt.get(stripOf((up0 + up1) / 2));
    if (!facing) return;
    // The segment in the sheet's frame: its extent along the rows (a0..a1) and across them (u0..u1).
    const along0 = sheet.along(segment.x0, segment.y0), along1 = sheet.along(segment.x1, segment.y1);
    const a0 = Math.min(along0, along1), a1 = Math.max(along0, along1), u0 = Math.min(up0, up1), u1 = Math.max(up0, up1);
    for (const index of facing) {
      const code = codes[index];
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
      if (own.length !== 1 || (isGrey(own[0]) && last - first < LONE_SAMPLE_MIN_HEIGHTS * code.h)) continue;
      drawn[index].push({ id, first, last, color: own[0] });
    }
  });
  // A column of samples (« existant | projeté », « aller | retour ») repeats a stroke's place on another row beside it.
  const repeatedOn = (index: number) => (stroke: RowStroke) => codes.some((other, at) => {
    const code = codes[index], height = Math.max(code.h, other.h), across = Math.abs(other.cu - code.cu);
    return at !== index && other.text !== code.text && other.sign === code.sign && across > 0.6 * height && across <= LEGEND_COLUMN_GAP_HEIGHTS * height
      && Math.abs(other.start - code.start) <= height && drawn[at].some(({ first, last, color }) => !isGrey(color) && last - first >= LONE_SAMPLE_MIN_HEIGHTS * code.h
        && Math.abs(first - stroke.first) <= height / 4 && Math.abs(last - stroke.last) <= height / 4);
  });
  const samples = codes.map((code, index) => {
    const sample = { styles: new Map<number, LegendStroke>(), box: emptyBox(), first: Infinity, last: -Infinity, strokes: [] as number[] };
    for (const { id, first, last, color } of sampleOf(drawn[index], side, SAMPLE_GAP_HEIGHTS * code.h, repeatedOn(index))) {
      const { x0, y0, x1, y1 } = model.segments[id], style = model.segmentStyle[id];
      if (!sample.styles.has(style)) sample.styles.set(style, { color, dashPattern: dashPattern(extraction.groups[style].dash), width: extraction.groups[style].width });
      extendBox(sample.box, x0, y0);
      extendBox(sample.box, x1, y1);
      sample.first = Math.min(sample.first, first);
      sample.last = Math.max(sample.last, last);
      sample.strokes.push(id);
    }
    return sample;
  });
  // Prefer a complete split label when it has its own sample. Keep the original label if it alone has a sample.
  const rowStarts = new Map<VectorText, number>();
  codes.forEach((code, index) => {
    const sample = samples[index];
    if (sample.styles.size > 0 && sample.last - sample.first <= LEGEND_SAMPLE_MAX_HEIGHTS * code.h) rowStarts.set(code.text, index);
  });
  const continuations = new Set([...rowStarts.values()].flatMap((index) => codes[index].continuation?.map(({ text }) => text) ?? []));
  const rows: LegendRow<T>[] = [];
  for (const index of rowStarts.values()) {
    const code = codes[index];
    if (continuations.has(code.text)) continue;
    const sample = samples[index];
    const fragments: string[] = [];
    let end = Infinity, near = false;
    // Text with its own sample starts a new column. Nearby status fragments belong to this row.
    for (const { text, start } of windows[index].following ?? []) {
      if (rowStarts.has(text) || start - end > code.h) break;
      if (fragments.push(text.str) === 1) near = start - sample.last <= SAMPLE_GAP_HEIGHTS * code.h;
      end = start + text.width;
    }
    const box = { ...sample.box };
    // The top of the code's glyphs at its start: they rise along (sin, −cos) of its frame.
    extendBox(box, code.text.x + code.sign * sheet.sin * code.h, code.text.y - code.sign * sheet.cos * code.h);
    // A sample before its text: the box reaches the end of the text's baseline, past the sample.
    if (side === "before") {
      const width = code.end - code.start;
      extendBox(box, code.text.x + code.sign * sheet.cos * width, code.text.y + code.sign * sheet.sin * width);
    }
    for (const id of freeExtent(model, sample.strokes, code.text, side) ? strokesAcross(model, sample.strokes, code.text, side) : []) for (const { x, y } of endsOf(model.segments[id])) extendBox(box, x, y);
    const strokes = [...sample.styles.values()];
    rows.push({ text: code.text, value: code.value, description: fragments.join(" "), near, strokes, sample: sample.strokes,
      colors: [...new Set(strokes.map((stroke) => stroke.color))].sort(), box, sampleLength_pt: sample.last - sample.first,
      sign: code.sign, start: code.start, centre: code.cu, height: code.h,
      written: () => goesOnAcross(model, sample.strokes, code.text, side), free: () => freeExtent(model, sample.strokes, code.text, side), apart: () => standsApart(model, sample.strokes, code.text, side),
      ink: () => [...sample.strokes, ...strokesAcross(model, sample.strokes, code.text, side)] });
  }
  return rows;
}

/** Shortest sample of a code printed alone, or in black or grey, in text heights. */
const LONE_SAMPLE_MIN_HEIGHTS = 2;
/** Furthest from a text, in text heights, a pipe goes on after the gap left for its name. */
const NAME_GAP_HEIGHTS = 2;

/** The strokes of a page by place, read once however many codes it prints. */
const inks = new WeakMap<PageModel, SegmentIndex>();
function inkNear(model: PageModel, point: Point, radius: number) {
  let index = inks.get(model);
  if (!index) inks.set(model, index = new SegmentIndex(model.segments, model.extraction.width));
  return index.near(point, radius);
}

const colorOf = (model: PageModel, id: number) => model.extraction.groups[model.segmentStyle[id]].color;
const endsOf = ({ x0, y0, x1, y1 }: Segment) => [{ x: x0, y: y0 }, { x: x1, y: y1 }];

/** The strokes of the sample's colours that go on, on the text's row, on the side of the text away from the sample. */
function strokesAcross(model: PageModel, strokes: readonly number[], text: VectorText, side: SampleSide) {
  const { along, up, cos, sin } = textFrame(text.angle), h = text.height;
  const colors = new Set(strokes.map((id) => colorOf(model, id)));
  const row = up(text.x, text.y) + h / 2, start = along(text.x, text.y), end = start + text.width;
  // From half a height inside the text to the end of the gap its name leaves.
  const [from, to] = side === "after" ? [start - NAME_GAP_HEIGHTS * h, start + h / 2] : [end - h / 2, end + NAME_GAP_HEIGHTS * h];
  const middle = (from + to) / 2, centre = { x: middle * cos + row * sin, y: middle * sin - row * cos };
  return inkNear(model, centre, to - from).filter((id) => {
    const segment = model.segments[id];
    return colors.has(colorOf(model, id)) && Math.abs(up(segment.x1, segment.y1) - up(segment.x0, segment.y0)) <= h
      && endsOf(segment).some(({ x, y }) => Math.abs(up(x, y) - row) <= 0.6 * h && along(x, y) >= from && along(x, y) <= to);
  });
}

const goesOnAcross = (...of: Parameters<typeof strokesAcross>) => strokesAcross(...of).length > 0;

/** Whether no other stroke of its colours touches a sample. */
function untouched(model: PageModel, strokes: readonly number[], reach: number) {
  const { segments } = model, own = new Set(strokes), colors = new Set(strokes.map((id) => colorOf(model, id)));
  return !strokes.some((id) => {
    const sample = segments[id], steps = Math.max(1, Math.ceil(segmentLength(sample) / (2 * reach)));
    return Array.from({ length: steps }, (_, step) => (step + 0.5) / steps).some((t) =>
      inkNear(model, { x: sample.x0 + t * (sample.x1 - sample.x0), y: sample.y0 + t * (sample.y1 - sample.y0) }, 2 * reach).some((other) =>
        !own.has(other) && colors.has(colorOf(model, other)) && (endsOf(sample).some((end) => distanceToSegment(end, segments[other]) <= reach)
          || endsOf(segments[other]).some((end) => distanceToSegment(end, sample) <= reach))));
  });
}

/** The extent along its text of a sample drawn on both sides of its code (« —— EF —— »), or on one, that nothing touches; null for a pipe's. */
function freeExtent(model: PageModel, strokes: readonly number[], text: VectorText, side: SampleSide): [number, number] | null {
  const { along } = textFrame(text.angle), all = [...new Set([...strokes, ...strokesAcross(model, strokes, text, side)])];
  const ends = all.flatMap((id) => endsOf(model.segments[id]).map(({ x, y }) => along(x, y))), first = Math.min(...ends), last = Math.max(...ends);
  // Written in its sample, a code stands in the middle of it: along a pipe it stands anywhere.
  const start = along(text.x, text.y);
  if (all.length > strokes.length && Math.abs((first + last) / 2 - start - text.width / 2) > text.height) return null;
  return last - first >= LONE_SAMPLE_MIN_HEIGHTS * text.height && last - first <= LEGEND_SAMPLE_MAX_HEIGHTS * text.height && untouched(model, all, text.height / 2) ? [first, last] : null;
}

/**
 * Whether a sample is a legend's on its own: one straight line of one colour along the text, that no other stroke of its
 * colour touches and that does not go on across the text. On the drawing a code stands beside a duct, a door or a radiator,
 * on the pipe it names, or in a gap of it.
 */
function standsApart(model: PageModel, strokes: readonly number[], text: VectorText, side: SampleSide) {
  const { segments } = model, { along } = textFrame(text.angle), color = colorOf(model, strokes[0]);
  if (strokes.some((id) => colorOf(model, id) !== color)) return false;
  let length = 0, advance = 0, first = Infinity, last = -Infinity;
  for (const id of strokes) {
    const { x0, y0, x1, y1 } = segments[id], from = along(x0, y0), to = along(x1, y1);
    length += Math.hypot(x1 - x0, y1 - y0);
    advance += Math.abs(to - from);
    first = Math.min(first, from, to);
    last = Math.max(last, from, to);
  }
  if (last - first < LONE_SAMPLE_MIN_HEIGHTS * text.height || advance < 0.9 * length) return false;
  return untouched(model, strokes, text.height / 2) && !goesOnAcross(model, strokes, text, side);
}

/** A legend stands this far from the pipes of the drawing at least, in text heights. */
const CLEAR_HEIGHTS = 4;

/** Whether no other coloured stroke comes near a block of rows: a legend stands beside the drawing, not in it. */
function standsClear(model: PageModel, block: readonly LegendRow<unknown>[]) {
  const own = new Set(block.flatMap((row) => row.ink())), room = CLEAR_HEIGHTS * block[0].height, box = emptyBox();
  for (const row of block) for (const [x, y] of [[row.box.x0, row.box.y0], [row.box.x1, row.box.y1]]) extendBox(box, x, y);
  const around = { x0: box.x0 - room, y0: box.y0 - room, x1: box.x1 + room, y1: box.y1 + room };
  return !model.segments.some(({ x0, y0, x1, y1 }, id) => !model.segmentNearWhite[id] && !own.has(id) && !isGrey(colorOf(model, id)) && segmentEntersBox(x0, y0, x1, y1, around));
}

/** Furthest across a column, in text heights, between a row and the next row of its legend. */
const LEGEND_COLUMN_GAP_HEIGHTS = 8;
/** Different rows (network and colours), in columns or on one line, from which the legend of the sheet is found. */
const LEGEND_FOUND_ROWS = 3;
/** Furthest along a line, in text heights, between a code and the third of its legend: two windows of a sample. */
const LEGEND_LINE_GAP_HEIGHTS = 80;

const networksOf = (rows: readonly LegendRow<{ network: NetworkCode }>[]) => new Set(rows.map((row) => row.value.network));
const differentRows = (rows: readonly LegendRow<{ network: NetworkCode }>[]) => new Set(rows.map((row) => `${row.value.network} ${row.colors}`)).size;

/**
 * Whether a block of rows reads as a legend: it names two networks, with at most half of its colours shared between two of
 * them; three networks when it only prints codes, none written on its pipe. Below that, each of its samples stands apart.
 */
function isLegendBlock(model: PageModel, block: readonly LegendRow<{ network: NetworkCode }>[]) {
  const owners = new Map<string, Set<NetworkCode>>();
  for (const row of block) for (const color of row.colors) owners.set(color, (owners.get(color) ?? new Set()).add(row.value.network));
  const shared = [...owners.values()].filter((networks) => networks.size > 1).length;
  const codesOnly = block.every((row) => networkOfLegendCode(row.text.str) !== null);
  // Codes in a column, clear of the drawing, whose free samples all start and end at one place, each in its colour, are a legend.
  const extents = codesOnly && block.length > 1 && shared === 0 ? block.map((row) => row.free()) : [null];
  const aligned = [0, 1].every((end) => extents.every((extent) => extent !== null && Math.abs(extent[end] - extents[0]![end]) <= block[0].height));
  return (networksOf(block).size >= (codesOnly ? LEGEND_FOUND_ROWS : 2) && 2 * shared <= owners.size && !(codesOnly && block.some((row) => row.written())))
    || (aligned && standsClear(model, block)) || block.every((row) => row.apart());
}

/** Whether two rows stand one under the other, on the same column. */
function inColumn(row: LegendRow<unknown>, other: LegendRow<unknown>) {
  const height = Math.max(row.height, other.height), across = Math.abs(other.centre - row.centre);
  return other.sign === row.sign && Math.abs(other.start - row.start) <= height && across > 0.6 * height && across <= LEGEND_COLUMN_GAP_HEIGHTS * height;
}

/**
 * The rows of one legend layout that count: those of its blocks (isLegendBlock), rows beside one another, starting on the
 * same column (within one text height along the row), at most 8 heights apart, or, for codes alone, on one line (« EF — ECS
 * — EU »). A code alone with its sample after it also counts on its own (TI-662) when it stands apart from the drawing,
 * unless a legend of LEGEND_FOUND_ROWS rows already names its network and its colour brings nothing: it is then a pipe's
 * own label (version 7). A colour found nowhere else in the legend is a second block of it.
 * `found`: the rows of the legend found, none below LEGEND_FOUND_ROWS different ones.
 */
function columnRows<T extends { network: NetworkCode }>(model: PageModel, rows: readonly LegendRow<T>[], allowSingleCode: boolean) {
  const singles = new Set(allowSingleCode ? rows.filter((row) => networkOfLegendCode(row.text.str) !== null) : []);
  const beside = (row: LegendRow<T>, other: LegendRow<T>) => {
    if (other.sign !== row.sign) return false;
    const height = Math.max(row.height, other.height), across = Math.abs(other.centre - row.centre), along = Math.abs(other.start - row.start);
    return inColumn(row, other) || (singles.has(row) && singles.has(other) && across <= 0.6 * height && along <= LEGEND_LINE_GAP_HEIGHTS * height);
  };
  const inBlock = new Set<LegendRow<T>>(), isColumn = (row: LegendRow<T>, other: LegendRow<T>) => Math.abs(other.start - row.start) <= Math.max(row.height, other.height);
  // The columns first: a name of the drawing on the line of a legend is no part of it.
  for (const columns of [true, false]) {
    const left = new Set(rows.filter((row) => !inBlock.has(row)));
    for (const start of [...left]) {
      if (!left.delete(start)) continue;
      const block = [start];
      for (const row of block) for (const other of left) if (beside(row, other) && (!columns || isColumn(row, other))) {
        left.delete(other);
        block.push(other);
      }
      if (block.length > (columns ? 2 : 1) && isLegendBlock(model, block)) for (const row of block) inBlock.add(row);
    }
  }
  const found = differentRows([...inBlock]) >= LEGEND_FOUND_ROWS ? [...inBlock] : [];
  const named = networksOf(found), drawn = new Set(found.flatMap((row) => row.colors));
  const ownLabel = (row: LegendRow<T>) => named.has(row.value.network) && row.colors.every((color) => drawn.has(color) || isPaleColor(color));
  return { found, rows: rows.filter((row) => inBlock.has(row) || (singles.has(row) && !ownLabel(row) && row.apart())) };
}

/**
 * For locating labels, a lone code and a coloured leader are not enough to hide a place on the plan. Keep only
 * aligned columns, on either axis and with either sample layout. Explicit headings are handled by installationRegions.
 * The network reader still uses isolated colour evidence, independently of these exclusion boxes.
 */
export function labelLegendBoxes(model: PageModel): Box[] {
  return [0, 1].flatMap((axis) => (["after", "before"] as const).flatMap((side) =>
    legendBoxes(columnRows(model, legendRowsAlong(model, axis, legendValue, side), false).rows, axis)));
}

/** What is left of a row's text once its status is out of it. */
const nameLeft = (text: string) => text.replace(/\(\s*\)/g, "").replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "");

/** A non-project status alone, or with a network (pipe-status.ts). Unrelated or ambiguous text gives no status. */
function nonProjectOf(text: string): { network: NetworkCode | null } | null {
  if (statusOfText(text) !== "out") return null;
  const name = nameLeft(withoutStatus(normalizeToken(text)));
  if (name.length === 0) return { network: null };
  const network = networkOfLegendText(name);
  return network === null ? null : { network };
}

/** The network of the pipes to lay (« Réseau EU à créer »): the plan's own work. */
function networkToLay(text: string) {
  const normalized = normalizeToken(text);
  return saysStatus(normalized) || !saysToLay(normalized) ? null : networkOfLegendText(nameLeft(withoutToLay(normalized)));
}

function legendValue(text: string): { network: NetworkCode; nonProject: boolean } | null {
  const nonProject = nonProjectOf(text);
  const network = nonProject?.network ?? networkOfLegendText(text) ?? networkToLay(text);
  return network === null ? null : { network, nonProject: nonProject !== null };
}

function legendColor(color: string, networks: readonly NetworkCode[]): LegendColor {
  return { color, network: commonNetwork(networks), candidates: [...new Set(networks)].sort() };
}

type NetworkRow = LegendRow<{ network: NetworkCode; nonProject: boolean }>;
/** `networks` and `different`: the networks and the different rows of its legend found (columnRows), 0 without one. */
type LegendReading = { networks: number; different: number; rows: number; axis: number; side: SampleSide; kept: NetworkRow[] };

/** The legend read with the sheet's horizontal along page x (axis 0) or page y (axis 1), its samples after or before its texts. */
function readLegendAlong(model: PageModel, axis: number, side: SampleSide, candidates?: ReadonlySet<VectorText>): LegendReading {
  const { rows, found } = columnRows(model, legendRowsAlong(model, axis, legendValue, side, candidates), side === "after");
  return { networks: networksOf(found).size, different: differentRows(found), rows: rows.length, axis, side, kept: rows };
}

/**
 * The rows a legend draws on the other side of their texts, in a column beside it (« ——— Réseau EU existant » then
 * « Réseau EU à créer ——— »): a column with a row on one of its lines, no sample read twice.
 */
function besideLegend(legend: readonly NetworkRow[], others: readonly NetworkRow[]) {
  const read = new Set(legend.flatMap(({ sample }) => sample)), texts = new Set(legend.map(({ text }) => text));
  const free = others.filter((row) => !texts.has(row.text) && row.sample.every((id) => !read.has(id)));
  const level = free.filter((row) => legend.some((other) => {
    const height = Math.max(row.height, other.height);
    return other.sign === row.sign && Math.abs(other.centre - row.centre) <= 0.6 * height && Math.abs(other.start - row.start) <= LEGEND_LINE_GAP_HEIGHTS * height;
  }));
  return free.filter((row) => level.some((other) => other.sign === row.sign && Math.abs(other.start - row.start) <= Math.max(row.height, other.height)));
}

type AskedRow = LegendRow<{ networks: NetworkCode[]; ofPipes: boolean }>;
/** What a text says of pipes to ask about, unless it proves that nobody lays them (nonProjectOf). */
const askedOf = (text: string, loop: boolean) => (nonProjectOf(text)?.network ? null : askedPipesOf(text, loop));

/** Whether a sheet prints « dép. » and « ret. » in one column, as the two ways of a loop (« Chauffage dép. », « Chauffage ret. »). */
function printsLoop({ extraction: { texts } }: PageModel) {
  const saying = (word: RegExp) => texts.filter(({ str }) => word.test(normalizeToken(str))), returns = saying(COMES_BACK);
  return returns.length > 0 && saying(LEAVES).some((supply) => returns.some((back) => {
    const { along, up } = textFrame(supply.angle), height = Math.max(supply.height, back.height);
    return Math.abs(along(back.x, back.y) - along(supply.x, supply.y)) <= height && Math.abs(up(back.x, back.y) - up(supply.x, supply.y)) <= LEGEND_COLUMN_GAP_HEIGHTS * height;
  }));
}

/** Whether a sample is a stretch of pipe, letters and ends included, at least twice as long as high: a round or square symbol (a downpipe's) has the pen of its network. */
function drawnAsPipe(model: PageModel, row: LegendRow<unknown>) {
  const { along, up } = textFrame(row.text.angle), box = emptyBox();
  for (const id of row.sample) for (const { x, y } of endsOf(model.segments[id])) extendBox(box, along(x, y), up(x, y));
  return box.x1 - box.x0 >= 2 * (box.y1 - box.y0);
}

/** The rows to ask about on the columns of a legend, one after another, with their samples on the same side (version 11). */
function askedRows(model: PageModel, legend: readonly NetworkRow[], { axis, side }: Pick<LegendReading, "axis" | "side">, loop: boolean, candidates?: ReadonlySet<VectorText>) {
  const owner = new Map(legend.flatMap((row) => row.sample.map((id) => [id, row.text] as const))), found = new Set<AskedRow>();
  if (legend.length === 0) return [];
  // « Existante », then « Eau froide »: read together, they prove it.
  const proven = new Set(legend.flatMap(({ text, value }) => (value.nonProject ? [text] : [])));
  const asks = (text: string) => askedOf(text, loop);
  const rows = legendRowsAlong(model, axis, asks, side, candidates, (text) => asks(text)?.ofPipes === true)
    .filter((row) => !proven.has(row.text) && drawnAsPipe(model, row) && row.sample.every((id) => !owner.has(id) || owner.get(id) === row.text));
  const column: LegendRow<unknown>[] = [...legend];
  for (const row of column) for (const other of rows) if (!found.has(other) && inColumn(row, other)) {
    found.add(other);
    column.push(other);
  }
  return [...found];
}

function legendOf(rows: readonly NetworkRow[], askedBeside: readonly AskedRow[], loop: boolean, axis: number): PageLegend {
  const entries: LegendEntry[] = [];
  const nonProject: NonProjectStroke[] = [], asked: AskedStroke[] = [];
  for (const row of rows) {
    const { network } = row.value;
    const status = row.description ? nonProjectOf(row.description) : null, asks = row.near ? askedOf(`${row.text.str} ${row.description}`, loop) : null;
    if (row.value.nonProject || (status && (status.network === null || status.network === network))) {
      nonProject.push(...row.strokes.map((stroke) => ({ ...stroke, network })));
    } else if (asks && asks.networks.length < 2) {
      asked.push(...row.strokes.map((stroke) => ({ ...stroke, networks: [network], named: true })));
    } else {
      entries.push({ text: row.text.str.trim(), network, colors: row.colors, strokes: row.strokes,
        box: row.box, sampleLength_pt: row.sampleLength_pt });
    }
  }
  const byColor = new Map<string, NetworkCode[]>();
  for (const entry of entries) {
    for (const color of entry.colors) byColor.set(color, [...(byColor.get(color) ?? []), entry.network]);
  }
  const colors = [...byColor.entries()].map(([color, networks]) => legendColor(color, networks))
    .sort((left, right) => (left.color < right.color ? -1 : 1));
  for (const { value: { networks, ofPipes }, strokes } of askedBeside) for (const stroke of strokes) {
    const own = networks.length > 0 ? networks : byColor.get(stroke.color) ?? [];
    if (own.length > 0 || ofPipes) asked.push({ ...stroke, networks: own, named: networks.length > 0 });
  }
  return { version: LEGEND_RULE_VERSION, entries, colors, nonProject, ...(asked.length > 0 && { asked }), boxes: legendBoxes([...rows, ...askedBeside], axis) };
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
function legendBoxes(entries: readonly { box: Box }[], axis: number): Box[] {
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

export type LegendReviewReason = "non_project" | "detached_tint";
/** `asked`: held by a row that proves nothing (version 11). */
type LegendMatch = LegendColor & { review?: LegendReviewReason; asked?: true };

function heldLegendMatch(color: string, review: LegendReviewReason, networks: readonly NetworkCode[]): LegendMatch {
  return { ...legendColor(color, networks), network: null, review };
}

function exactLegendMatch(legend: PageLegend, group: GroupStats): LegendMatch | null {
  if (group.layer !== null || group.hidden || group.nearWhite || group.grey) return null;
  const match = provenLegendMatch(legend, group), { color } = group.key, asked = match?.review ? [] : askedPens(legend, group);
  return asked.length > 0 ? { ...heldLegendMatch(color, "non_project", asked.flatMap(({ networks }) => networks)), asked: true } : match;
}

/** The rows to ask about that draw a group: with its colour and dash, and its width where a row to lay has the same ones. Drawn alike, one that names no network says nothing. */
function askedPens(legend: PageLegend, group: GroupStats) {
  const pattern = dashPattern(group.dash), alike = (stroke: LegendStroke) => stroke.color === group.key.color && stroke.dashPattern === pattern;
  const laid = legend.entries.flatMap(({ strokes }) => strokes.filter(alike));
  return (legend.asked ?? []).filter((stroke) => alike(stroke) && (laid.length === 0
    || (hasWidth(stroke, group) && (stroke.named || !laid.some((other) => hasWidth(other, group))))));
}

function provenLegendMatch(legend: PageLegend, group: GroupStats): LegendMatch | null {
  const { color } = group.key;
  const pattern = dashPattern(group.dash);
  const exact = legend.colors.find((entry) => entry.color === color);
  const excluded = legend.nonProject.filter((stroke) => stroke.color === color);
  if (exact?.candidates.length === 1 && excluded.length === 0) return exact;
  const networks = legend.entries.filter((entry) => entry.strokes.some((stroke) => stroke.color === color && stroke.dashPattern === pattern))
    .map((entry) => entry.network);
  const excludedPattern = excluded.filter((stroke) => stroke.dashPattern === pattern);
  const toLay = excluded.length > 0 ? networksOfWidth(legend, group, excluded) : [];
  if (toLay.length > 0) return legendColor(color, toLay);
  if (excludedPattern.length > 0) {
    return heldLegendMatch(color, "non_project", [...networks, ...excludedPattern.map(({ network }) => network)]);
  }
  if (networks.length > 0) return legendColor(color, networks);
  if (excluded.length > 0) {
    return heldLegendMatch(color, "non_project", [...(exact?.candidates ?? []), ...excluded.map(({ network }) => network)]);
  }
  return exact ? { ...exact, network: null } : null;
}

/** Largest ratio between a pen and the sample drawn with it. */
const SAMPLE_WIDTH_RATIO = 1.15;
const hasWidth = (stroke: LegendStroke, group: GroupStats) => stroke.width !== undefined && group.width > 0
  && Math.max(stroke.width, group.width) <= SAMPLE_WIDTH_RATIO * Math.min(stroke.width, group.width);

/** One colour and dash for pipes to lay and existing ones: the networks whose sample alone has the group's width. */
function networksOfWidth(legend: PageLegend, group: GroupStats, excluded: readonly NonProjectStroke[]) {
  const pattern = dashPattern(group.dash);
  const drawn = (stroke: LegendStroke) => stroke.color === group.key.color && stroke.dashPattern === pattern && hasWidth(stroke, group);
  return excluded.some(drawn) ? [] : legend.entries.filter((entry) => entry.strokes.some(drawn)).map((entry) => entry.network);
}

const TINT_BAND_GAP_PT = 2.5;
const TINT_BAND_ANGLE = 3 * Math.PI / 180;
const TINT_JOIN_PT = 1;
const TINT_STRAIGHTNESS_PT = 0.05;

type Interval = [from: number, to: number];

/** Portion of the witness projected onto a tinted segment, within the band from end to end. */
function bandOverlap(axis: Segment, witness: Segment, length: number): Interval | null {
  const cos = (axis.x1 - axis.x0) / length, sin = (axis.y1 - axis.y0) / length;
  const x0 = witness.x0 - axis.x0, y0 = witness.y0 - axis.y0;
  const x1 = witness.x1 - axis.x0, y1 = witness.y1 - axis.y0;
  const a = x0 * cos + y0 * sin, b = x1 * cos + y1 * sin;
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(length, Math.max(a, b));
  if (hi <= lo) return null;
  const offset = y0 * cos - x0 * sin;
  const slope = ((y1 * cos - x1 * sin) - offset) / (b - a);
  const reach = (along: number) => Math.abs(offset + (along - a) * slope);
  return reach(lo) <= TINT_BAND_GAP_PT && reach(hi) <= TINT_BAND_GAP_PT ? [lo, hi] : null;
}

/** All along the segment, allowing short joins and differences at mitred ends. */
function coversTint(length: number, intervals: Interval[]) {
  let end = 0, covered = 0;
  for (const [lo, hi] of intervals.sort((a, b) => a[0] - b[0])) {
    if (hi <= end) continue;
    if (lo - end > (end === 0 ? TINT_BAND_GAP_PT : TINT_JOIN_PT)) return false;
    covered += hi - Math.max(lo, end);
    end = hi;
  }
  return length - end <= TINT_BAND_GAP_PT && covered >= Math.max(0.75 * length, length - 2 * TINT_BAND_GAP_PT);
}

type InkWitness = { segment: Segment; match: LegendMatch; angle: number };

/** A straight chain has the same coverage whether the PDF prints it in one piece or subdivides it. */
function* tintPathParts(segments: readonly Segment[], first: number, end: number): Generator<Segment> {
  let span: Segment | null = null;
  let ux = 0, uy = 0;
  for (let id = first; id < end; id += 1) {
    const segment = segments[id];
    const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    if (span && dx * ux + dy * uy > 0
      && Math.abs((segment.y1 - span.y0) * ux - (segment.x1 - span.x0) * uy) <= TINT_STRAIGHTNESS_PT) {
      span.x1 = segment.x1;
      span.y1 = segment.y1;
      continue;
    }
    if (span) yield span;
    span = { ...segment };
    ux = dx / length;
    uy = dy / length;
  }
  if (span) yield span;
}

function overlapsTint(segment: Segment, length: number, bases: ReadonlySet<string>, baseStrokes: readonly InkWitness[], index: SegmentIndex) {
  const angle = orientation(segment);
  const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0;
  const nearby = new Set<number>();
  const chunks = Math.ceil(length / index.cell);
  const reach = length / (2 * chunks) + TINT_BAND_GAP_PT;
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const along = (chunk + 0.5) / chunks;
    const point = { x: segment.x0 + along * dx, y: segment.y0 + along * dy };
    for (const other of index.near(point, reach)) nearby.add(other);
  }

  const evidence = new Map<string, { intervals: Interval[]; matches: Set<LegendMatch> }>();
  const close = new Set<string>();
  const midpoint = { x: segment.x0 + dx / 2, y: segment.y0 + dy / 2 };
  for (const local of nearby) {
    const other = baseStrokes[local];
    const { color } = other.match;
    if (!bases.has(color)) continue;
    if (length <= TINT_BAND_GAP_PT && distanceToSegment(midpoint, other.segment) <= TINT_BAND_GAP_PT) close.add(color);
    if (orientationGap(angle, other.angle) > TINT_BAND_ANGLE) continue;
    const overlap = bandOverlap(segment, other.segment, length);
    if (!overlap) continue;
    const family = evidence.get(color) ?? { intervals: [], matches: new Set<LegendMatch>() };
    family.intervals.push(overlap);
    family.matches.add(other.match);
    evidence.set(color, family);
  }
  return { evidence, close };
}

/**
 * Exact samples first. A group can inherit a tint only where its strokes follow the named ink outside the legend. An air
 * duct's sample (air ducts, lot 1) names its exact ink only: its tints and shades stay with the Decisions filter's air
 * ducts, and a pipe drawn in a shade of it is still asked, as before the air codes were read.
 */
export function matchLegendGroups(legend: PageLegend, model: PageModel): Array<LegendMatch | null> {
  const exact = model.groups.map((group) => exactLegendMatch(legend, group));
  const pipeSample = (networks: readonly NetworkCode[]) => !networks.length || !networks.every(isAirNetwork);
  const projectColors = new Map(legend.colors.filter(({ candidates }) => pipeSample(candidates)).map(({ color, candidates }) => [color, candidates]));
  const sampleColors = [...new Set([...projectColors.keys(), ...legend.nonProject.filter(({ network }) => !isAirNetwork(network)).map(({ color }) => color)])];
  const pending = new Map<number, { bases: Set<string>; matches: Set<LegendMatch> }>();
  model.groups.forEach((group, id) => {
    if (exact[id] || group.layer !== null || group.hidden || group.nearWhite || group.grey) return;
    const bases = sampleColors.filter((color) => isTintOrShade(group.key.color, color));
    if (bases.length === 0) return;
    pending.set(id, { bases: new Set(bases), matches: new Set() });
    const networks = bases.flatMap((color) => projectColors.get(color) ?? []);
    if (networks.length > 0) exact[id] = heldLegendMatch(group.key.color, "detached_tint", networks);
  });
  if (pending.size === 0) return exact;

  const baseColors = new Set([...pending.values()].flatMap(({ bases }) => [...bases]));
  const baseStrokes = model.segments.flatMap((segment, id) => {
    const match = exact[model.segmentGroup[id]];
    if (!match || match.review === "detached_tint" || !baseColors.has(match.color) || model.segmentNearWhite[id]) return [];
    const midpoint = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    return legend.boxes.some((box) => boxContains(box, midpoint)) ? [] : [{ segment, match, angle: orientation(segment) }];
  });
  if (baseStrokes.length === 0) return exact;
  const index = new SegmentIndex(baseStrokes.map(({ segment }) => segment), model.extraction.width);
  model.extraction.paths.forEach((path, pathId) => {
    const pendingGroup = pending.get(model.groupOf[path.group]);
    const first = model.pathSegment[pathId];
    if (!pendingGroup || pendingGroup.bases.size === 0 || first < 0) return;
    const { bases, matches } = pendingGroup;
    const coverage = new Map<string, { length: number; matches: Set<LegendMatch> }>();
    let pathLength = 0;
    for (const segment of tintPathParts(model.segments, first, first + path.count - 1)) {
      if (bases.size === 0) break;
      const midpoint = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
      if (legend.boxes.some((box) => boxContains(box, midpoint))) continue;
      const length = Math.hypot(segment.x1 - segment.x0, segment.y1 - segment.y0);
      pathLength += length;
      const { evidence, close } = overlapsTint(segment, length, bases, baseStrokes, index);
      for (const base of bases) {
        const parallel = evidence.get(base);
        if (parallel && coversTint(length, parallel.intervals)) {
          const covered = coverage.get(base) ?? { length: 0, matches: new Set<LegendMatch>() };
          covered.length += length;
          for (const match of parallel.matches) covered.matches.add(match);
          coverage.set(base, covered);
        } else if (!close.has(base)) {
          bases.delete(base);
        }
      }
    }
    // Near ink alone allows two local caps, not a series of unsupported segments along the path.
    for (const base of bases) {
      const covered = coverage.get(base);
      if (pathLength - (covered?.length ?? 0) > 2 * TINT_BAND_GAP_PT) {
        bases.delete(base);
        continue;
      }
      if (!covered || covered.length <= TINT_BAND_GAP_PT) continue;
      for (const match of covered.matches) matches.add(match);
    }
  });

  for (const [id, { bases, matches }] of pending) {
    const supporting = [...matches].filter((match) => bases.has(match.color));
    if (supporting.length === 0) continue;
    const marks = supporting.filter((base) => base.review === "non_project");
    if (marks.length > 0) {
      exact[id] = { ...heldLegendMatch(model.groups[id].key.color, "non_project", supporting.flatMap(({ candidates }) => candidates)), ...(marks.every(({ asked }) => asked) && { asked: true }) };
      continue;
    }
    const networks = supporting.flatMap((match) => match.network ? [match.network] : match.candidates);
    const match = legendColor(model.groups[id].key.color, networks);
    exact[id] = supporting.some((base) => base.network === null) ? { ...match, network: null } : match;
  }
  return exact;
}
