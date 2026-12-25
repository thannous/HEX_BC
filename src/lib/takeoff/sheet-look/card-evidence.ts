import { isAirNetwork } from "@/lib/takeoff/trade-keys";
import { isNetworkClass } from "@/lib/takeoff/vectors/classify";
import { isGrey, isNearWhite, parseHexColor } from "@/lib/takeoff/vectors/colors";
import type { VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { boxContains, boxesOverlap, emptyBox, extendBox, type Box } from "@/lib/takeoff/vectors/geometry";
import {
  buildGroupEvidence, readLegendBlocks, type CandidateEvidence, type EvidenceCandidate, type EvidenceLayout, type LegendBlock, type LegendSample, type PageEvidence,
} from "@/lib/takeoff/vectors/group-evidence";
import { mergeTextLines } from "@/lib/takeoff/vectors/labels";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { layerSegments, mentionsNetwork, networkOfSegments, networksNamedInFull } from "@/lib/takeoff/vectors/vocabulary";

/**
 * What a card is shown and told of its sheet: the legends that are ones, the codes the sheet writes, and where to look at each pen.
 * The questions asked pen by pen (group-evidence.ts) keep the choices they were measured with.
 */

/** How large a pen's close view is on an A1 and above, and on a small sheet, whose texts are small too; its surroundings are five times that. */
const DETAIL_PT = { most: 160, least: 80, sheet: 2_384 } as const;
const CONTEXT = 5;
/** A place counts when it holds this share of the pen's best one; a kind of place, or a view, when it holds this length of the pen (pt). */
const PLACE_SHARE = 0.25, PLACE_PT = 40;
/** Two pens of one width whose colours are one, mixed with white, grey or black: this close in hue (degrees) and in each channel. */
const BLEND = { hue: 1, channel: 64 } as const;
const MAX_CODES = 30;

/** The colours that say what a pen is: a layer of many colours is told by none of them. */
const tellingColors = (colors: readonly string[]) => (colors.length > 2 ? [] : colors);
const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");
const keyColor = (color: string | undefined): color is string => color !== undefined && !isNearWhite(color) && !isGrey(color);
const horizontal = ({ angle }: VectorText) => Math.abs(Math.sin(angle)) < 0.02 && Math.cos(angle) > 0;
const isTitle = ({ str }: VectorText) => /l[ée]gende|legend|nomenclature/i.test(str);
/** Whether a text speaks of a network or of its pipes, by a code, a name or « réseau du hall (aller/retour) ». */
const speaksOfPipe = (text: string) => mentionsNetwork(text) || /r[ée]seau|canalisation|tuyauterie|\baller\b|\bd[ée]part\b|bouclage/i.test(text);

/** A text of a column and what is drawn on one side of it. `last`: no other text follows there, so a sample is of this one. */
type Row = { line: VectorText; samples: Array<LegendSample & { box: Box; path: number }>; last: boolean };

/** The short flat coloured strokes of the sheet, from top to bottom: any may be a legend's sample. */
function flatStrokes(model: PageModel, columns: readonly (readonly VectorText[])[]) {
  const { groups, points, paths } = model.extraction, colored = groups.map(({ color }) => keyColor(color)), strokes: Array<{ path: number; middle: number; box: Box }> = [];
  const heights = columns.flat().map(({ height }) => height), least = Math.min(...heights), most = Math.max(...heights);
  for (const [path, { group, start, count }] of paths.entries()) {
    if (!colored[group]) continue;
    const box = emptyBox();
    for (let index = start; index < start + count; index += 1) extendBox(box, points[2 * index], points[2 * index + 1]);
    if (box.y1 - box.y0 <= 1.5 * most && box.x1 - box.x0 >= least && box.x1 - box.x0 <= 25 * most + 2) strokes.push({ path, middle: (box.y0 + box.y1) / 2, box });
  }
  return strokes.sort((a, b) => a.middle - b.middle);
}

/** The strokes drawn on the row of each text of a column, on its left then on its right, up to the text that follows there. */
function rowsWithSamples(model: PageModel, reading: Pick<VectorPageReading, "groups">, lines: readonly VectorText[], column: readonly VectorText[], strokes: ReturnType<typeof flatStrokes>): [Row[], Row[]] {
  const { groups, paths } = model.extraction;
  const side = (sign: -1 | 1) => column.map((line): Row => {
    const { height } = line, middle = line.y - height / 2, start = sign < 0 ? line.x : line.x + line.width;
    // A code written on or beside its sample (« ── EF ── ») is of the row.
    const next = lines.filter((other) => other !== line && other.width > 3 * line.height && Math.abs(other.y - other.height / 2 - middle) <= 0.6 * line.height && codeOf(other.str) === null)
      .map((other) => sign * ((sign < 0 ? other.x + other.width : other.x) - start)).filter((gap) => gap > -1);
    const reach = Math.min(25 * height, ...next), from = sign < 0 ? start - reach : start, to = sign < 0 ? start : start + reach, samples: Row["samples"] = [];
    let low = 0, high = strokes.length;
    while (low < high) {
      const half = (low + high) >> 1;
      if (strokes[half].middle < middle - 0.6 * height) low = half + 1;
      else high = half;
    }
    for (; low < strokes.length && strokes[low].middle <= middle + 0.6 * height; low += 1) {
      const { path, box } = strokes[low];
      if (box.y1 - box.y0 > 1.5 * height || box.x1 - box.x0 < height || box.x0 < from - 1 || box.x1 > to + 1) continue;
      const key = groups[paths[path].group], group = model.groupOf[paths[path].group];
      samples.push({ group, color: key.color!, width: key.width, dash: key.dash, keywordClass: reading.groups[group]?.class ?? null, box, path });
    }
    return { line, samples: samples.sort((a, b) => a.path - b.path), last: reach === 25 * height };
  });
  return [side(-1), side(1)];
}

/** The title of a legend, above its first row and over it. */
const titlesOf = (lines: readonly VectorText[], box: Box, height: number) => lines.filter((line) => horizontal(line) && isTitle(line)
  && line.y <= box.y0 + height && line.y >= box.y0 - 12 * height && line.x + line.width / 2 >= box.x0 && line.x + line.width / 2 <= box.x1);

/** Whether most rows show their sample, `least` of them, one under the other: beside notes on the plan a stroke is anywhere. */
function samplesAligned(rows: readonly Row[], least: number) {
  const centres = rows.filter(({ samples }) => samples.length > 0)
    .map(({ samples }) => (Math.min(...samples.map(({ box }) => box.x0)) + Math.max(...samples.map(({ box }) => box.x1))) / 2).sort((a, b) => a - b);
  const middle = centres[centres.length >> 1], aligned = centres.filter((x) => Math.abs(x - middle) <= 3 * rows[0].line.height).length;
  return aligned >= least && aligned >= rows.length / 2;
}

/** The rows of a column that make legends: from a network to the last one, with three rows more (an insulation), as long as most show their sample (a note does not). */
function namedParts(rows: readonly Row[], lines: readonly VectorText[]): Row[][] {
  const parts: number[][] = [], legends: Row[][] = [], { height } = rows[0].line;
  for (const [index, { line }] of rows.entries()) {
    if (!speaksOfPipe(line.str)) continue;
    const part = parts.at(-1);
    if (part && index - part.at(-1)! <= 3) part.push(index);
    else parts.push([index]);
  }
  for (let first = 0; first < parts.length; first += 1) {
    // Radiators and ducts may stand between two networks, each beside its sample: the longest legend that holds.
    for (let end = parts.length - 1; end >= first; end -= 1) {
      const named = parts.slice(first, end + 1).flat();
      if (new Set(named.map((index) => rows[index].line.str.trim())).size < 3) break;
      const legend = rows.slice(Math.max(0, named[0] - 3), named.at(-1)! + 4);
      while (legend.at(-1)!.samples.length === 0 && !speaksOfPipe(legend.at(-1)!.line.str)) legend.pop();
      while (legend[0].samples.length === 0 && !speaksOfPipe(legend[0].line.str)) legend.shift();
      const top = legend[0].line, box = { x0: top.x - 25 * height, y0: top.y - height, x1: top.x + top.width, y1: top.y };
      if (!samplesAligned(legend, titlesOf(lines, box, height).length > 0 ? 3 : 4)) continue;
      legends.push(legend);
      first = end;
      break;
    }
  }
  return legends;
}

/** The columns of texts, one under the other, of which at least three name networks, beside their samples: legends, however they are laid out. */
function namedColumns(model: PageModel, reading: Pick<VectorPageReading, "groups">, lines: readonly VectorText[]): Row[][] {
  const flat = lines.filter(horizontal).sort((a, b) => a.y - b.y);
  const seen = new Set<VectorText>(), columns: VectorText[][] = [];
  for (const seed of flat) {
    if (seen.has(seed) || !(networksNamedInFull(seed.str).length > 0 || /r[ée]seau/i.test(seed.str))) continue;
    const { x, height } = seed, aligned = flat.filter((line) => Math.abs(line.x - x) <= 0.6 * height && Math.abs(line.height - height) <= 0.3 * height);
    let first = aligned.indexOf(seed), last = first;
    while (first > 0 && aligned[first].y - aligned[first - 1].y <= 6 * height) first -= 1;
    while (last + 1 < aligned.length && aligned[last + 1].y - aligned[last].y <= 6 * height) last += 1;
    const column = aligned.slice(first, last + 1);
    for (const line of column) seen.add(line);
    if (new Set(column.map(({ str }) => str.trim()).filter(speaksOfPipe)).size >= 3) columns.push(column);
  }
  if (!columns.length) return [];
  const strokes = flatStrokes(model, columns), taken = new Set<number>(), found: Row[][][] = columns.map(() => []);
  let open = columns.map((column, index) => ({ index, sides: rowsWithSamples(model, reading, lines, column, strokes) }));
  // Between two columns a sample may be of either: the clearest column first, and what it takes is no longer its neighbour's.
  while (open.length) {
    const sided = open.map(({ index, sides }) => {
      const [left, right] = sides.map((rows) => rows.map((row) => ({ ...row, samples: row.samples.filter(({ path }) => !taken.has(path)) })));
      const [toLeft, toRight] = [left, right].map((rows) => rows.reduce((sum, { samples, last }) => sum + (samples.length ? (last ? 2 : 1) : 0), 0));
      return { index, rows: toLeft >= toRight ? left : right, lead: Math.abs(toLeft - toRight), clear: toLeft !== toRight || left.some(({ samples, last }) => last && samples.length > 0) };
    });
    const { index, rows, clear } = sided.reduce((best, one) => (one.lead > best.lead ? one : best));
    open = open.filter((one) => one.index !== index);
    // A column nothing tells the side of is left to the other blocks: the name of its neighbour would be a wrong one.
    if (!clear) continue;
    found[index] = namedParts(rows, lines);
    for (const { samples } of found[index].flat()) for (const { path } of samples) taken.add(path);
  }
  return found.flat();
}

/** A legend by its block, as large as its texts, their samples and its title, and how much it says of the networks. */
type Legend = { block: LegendBlock; names: number };

function legendOf(rows: readonly Row[], lines: readonly VectorText[]): Legend {
  const box = emptyBox(), height = Math.max(...rows.map(({ line }) => line.height));
  const cover = ({ x, y, width, height: tall }: VectorText) => { extendBox(box, x, y - tall); extendBox(box, x + width, y + 0.3 * tall); };
  for (const { line, samples } of rows) {
    cover(line);
    for (const { box: { x0, y0, x1, y1 } } of samples) { extendBox(box, x0, y0); extendBox(box, x1, y1); }
  }
  // The short texts of the rows themselves (a code before the name), then the title above.
  lines.filter((line) => horizontal(line) && line.width <= 8 * height && line.x + line.width >= box.x0 - 6 * height && line.x <= box.x1
    && rows.some((row) => Math.abs(row.line.y - line.y) <= 0.6 * height)).forEach(cover);
  titlesOf(lines, box, height).forEach(cover);
  const margin = 1.5 * height;
  const textsOf = ({ line: { y } }: Row) => [...new Set(lines.filter((line) => horizontal(line) && Math.abs(line.y - y) <= 0.6 * height && line.x >= box.x0 && line.x + line.width <= box.x1)
    .sort((a, b) => a.x - b.x).map(({ str }) => str.trim()))];
  return {
    names: new Set(rows.map(({ line }) => line.str.trim()).filter(speaksOfPipe)).size,
    block: { box: { x0: box.x0 - margin, y0: box.y0 - margin, x1: box.x1 + margin, y1: box.y1 + margin },
      rows: rows.filter(({ samples }) => samples.length > 0).map((row) => ({ texts: textsOf(row),
        samples: row.samples.filter((sample, index, all) => all.findIndex(({ color, width, dash }) => color === sample.color && width === sample.width && dash === sample.dash) === index)
          .map(({ group, color, width, dash, keywordClass }) => ({ group, color, width, dash, keywordClass })) })) },
  };
}

/** The legends of a sheet: the columns that name networks, then the other blocks whose rows say different things. Rows that repeat a text are a bit of plan. */
function legendsOf(model: PageModel, reading: Pick<VectorPageReading, "groups">, lines: readonly VectorText[]): Legend[] {
  const named = namedColumns(model, reading, lines).map((rows) => legendOf(rows, lines));
  const others = readLegendBlocks(model, reading, lines).filter(({ box }) => !named.some(({ block }) => boxesOverlap(block.box, box))).flatMap((block): Legend[] => {
    const texts = block.rows.map((row) => row.texts.join(" ")), distinct = new Set(texts);
    return distinct.size >= 2 && distinct.size >= 0.75 * texts.length ? [{ block, names: [...distinct].filter(speaksOfPipe).length }] : [];
  });
  return [...named, ...others];
}

/** The code a text of the sheet stands for: what comes before a size (« EP-Ø100 »), a network's code first, or one word of capitals; « EP04 » is one of the « EP ». */
function codeOf(text: string): string | null {
  const [head, sized] = text.trim().split(/\bDN\s?\d|[øØ]\s?\d|\bD\s?\d{2,3}\b/, 2);
  const words = head.trim().split(/\s+/), word = words[0].replace(/[^\p{L}\p{N}]+$/u, "");
  if (!/^[A-Z][A-Za-zÀ-ÿ0-9+/.-]+$/.test(word) || word.length > 10 || /\p{Ll}{2}/u.test(word)) return null;
  const code = word.replace(/^([A-Z]{2,})\d+$/, "$1");
  return sized !== undefined || words.length === 1 || networkOfSegments(layerSegments(code)) !== null ? code : null;
}

type CardCode = { code: string; count: number; colors: string[] };

/** The codes written on the sheet outside its legends: those of a network, those with a size, and those written in colour, with the colours. */
function codesOfSheet(lines: readonly VectorText[], inLegend: (x: number, y: number) => boolean): CardCode[] {
  const codes = new Map<string, { count: number; sized: boolean; colors: Map<string, number> }>();
  for (const { str, x, y, color } of lines) {
    const code = codeOf(str);
    if (!code || inLegend(x, y)) continue;
    const entry = codes.get(code) ?? { count: 0, sized: false, colors: new Map() };
    entry.count += 1;
    entry.sized ||= /[øØ]|\bDN/.test(str);
    if (keyColor(color)) entry.colors.set(color, (entry.colors.get(color) ?? 0) + 1);
    codes.set(code, entry);
  }
  return [...codes].map(([code, { count, sized, colors }]) => ({ code, count, sized, network: networkOfSegments(layerSegments(code)) !== null,
    colors: [...colors].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([color]) => color) }))
    .filter(({ count, sized, network, colors }) => network || (count >= 2 && (sized || colors.length > 0)))
    .sort((a, b) => Number(b.network) - Number(a.network) || b.count - a.count).slice(0, MAX_CODES).map(({ code, count, colors }) => ({ code, count, colors }));
}

/**
 * Whether a text near a pen is written in the colour of a network already read, and not in the pen's own: it names that network,
 * whose pipes run beside. By the text as printed; one also written otherwise is kept.
 */
function namesAnother(lines: readonly VectorText[], networkColors: ReadonlySet<string>) {
  const written = new Map<string, Set<string | undefined>>();
  for (const { str, color } of lines) {
    const text = oneLine(str);
    written.set(text, (written.get(text) ?? new Set()).add(color));
  }
  return (label: string, own: readonly string[]) => {
    const text = oneLine(label);
    // The label of several lines starts with its first one.
    let end = text.length;
    while (end > 0 && !written.has(text.slice(0, end))) end = text.lastIndexOf(" ", end - 1);
    const colors = [...(written.get(text.slice(0, end)) ?? [])];
    return colors.length > 0 && colors.every((color) => color !== undefined && networkColors.has(color) && !own.includes(color));
  };
}

/**
 * The pens, by index, that one picture shows together: one line drawn through several transparencies comes out in as many
 * colours. `beside`: whether the close view of the first shows the other too. Two shades far apart are two networks.
 */
function sharedPictures(pens: ReadonlyArray<{ layer: string | null; colors: readonly string[]; width: number; dash: string | null }>, beside: (first: number, other: number) => boolean, most = 4): number[][] {
  const toneOf = (color: string) => {
    const rgb = parseHexColor(color);
    if (!rgb) return null;
    const { r, g, b } = rgb, max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
    return { channels: [r, g, b], hue: chroma === 0 ? null : 60 * (max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma) };
  };
  const pictures: number[][] = [];
  pens.forEach((pen, index) => {
    const same = pictures.find(([head, ...others]) => {
      const first = pens[head];
      if (others.length + 1 >= most || [pen, first].some(({ layer, colors }) => layer !== null || colors.length !== 1) || pen.width !== first.width || pen.dash !== first.dash) return false;
      const a = toneOf(pen.colors[0]), b = toneOf(first.colors[0]);
      if (!a || !b || a.hue === null || b.hue === null) return false;
      const turn = Math.abs(a.hue - b.hue);
      return Math.min(turn, 360 - turn) <= BLEND.hue && a.channels.every((value, at) => Math.abs(value - b.channels[at]) <= BLEND.channel) && beside(head, index);
    });
    if (same) same.push(index);
    else pictures.push([index]);
  });
  return pictures;
}

/** How much of a segment stands in a box (Liang-Barsky). */
function clippedLength(px: number, py: number, qx: number, qy: number, box: Box) {
  const dx = qx - px, dy = qy - py;
  let from = 0, to = 1;
  for (const [across, least, most] of [[dx, box.x0 - px, box.x1 - px], [dy, box.y0 - py, box.y1 - py]]) {
    if (across === 0) {
      if (least > 0 || most < 0) return 0;
      continue;
    }
    from = Math.max(from, Math.min(least / across, most / across));
    to = Math.min(to, Math.max(least / across, most / across));
  }
  return to > from ? (to - from) * Math.hypot(dx, dy) : 0;
}

type CardLayout = EvidenceLayout & {
  /** How many rows of each block name a network or its pipes. */
  legendNames: number[];
  /** The colours of the networks already read. */
  networkColors: ReadonlySet<string>;
  /** Where to look at a pen, `linked` the texts a leader ties to it: `focus` is this place without any. */
  viewOf(group: number, linked: readonly string[]): CandidateEvidence["focus"];
  /** The length of a pen printed in a view of the sheet (pt). */
  lengthIn(group: number, view: Box): number;
};

function cardLayout(model: PageModel, reading: Pick<VectorPageReading, "groups" | "legend">, candidates: ReadonlyArray<{ group: number }>): CardLayout {
  const { extraction } = model, { width, height, points } = extraction;
  const lines = mergeTextLines(extraction.texts), legends = legendsOf(model, reading, lines), blocks = legends.map(({ block }) => block);
  const inLegend = (x: number, y: number) => [...blocks.map(({ box }) => box), ...reading.legend.boxes].some((box) => boxContains(box, { x, y }));

  const detail = Math.round(Math.min(DETAIL_PT.most, Math.max(DETAIL_PT.least, DETAIL_PT.most * Math.max(width, height) / DETAIL_PT.sheet))), cell = 0.625 * detail;
  const cellOf = (x: number, y: number) => `${Math.floor(x / cell)}:${Math.floor(y / cell)}`;
  const hidden = new Set(extraction.layers.filter(({ visible }) => !visible).map(({ id }) => id));
  const printed = extraction.groups.map(({ color, layer }) => !isNearWhite(color) && !(layer !== null && hidden.has(layer)));
  const classOf = (group: number) => reading.groups[group]?.class ?? null;
  const networks = new Set<string>(), networkColors = new Set<string>();
  model.groups.forEach((group, index) => {
    const read = classOf(index);
    if (read !== null && isNetworkClass(read) && !isAirNetwork(read) && !group.hidden) for (const color of tellingColors(group.colors.filter(keyColor))) networkColors.add(color);
  });
  type Place = { key: number; all: number };
  const pens = new Map(candidates.map(({ group }) => [group, { cells: new Map<string, Place>(), paths: [] as VectorPath[], lengthAll: 0, lengthInLegend: 0 }]));
  for (const path of extraction.paths) {
    if (!printed[path.group]) continue;
    const group = model.groupOf[path.group], pen = pens.get(group), read = classOf(group);
    const network = read !== null && isNetworkClass(read) && !isAirNetwork(read);
    if (!pen && !network) continue;
    pen?.paths.push(path);
    const key = keyColor(extraction.groups[path.group].color);
    for (let index = path.start + 1; index < path.start + path.count; index += 1) {
      const x0 = points[2 * index - 2], y0 = points[2 * index - 1], dx = points[2 * index] - x0, dy = points[2 * index + 1] - y0;
      // A long straight line is in every cell it crosses.
      const pieces = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / cell)), length = Math.hypot(dx, dy) / pieces;
      for (let piece = 0; piece < pieces; piece += 1) {
        const x = x0 + ((piece + 0.5) / pieces) * dx, y = y0 + ((piece + 0.5) / pieces) * dy, legend = inLegend(x, y);
        if (network && !legend) networks.add(cellOf(x, y));
        if (!pen) continue;
        pen.lengthAll += length;
        if (legend) pen.lengthInLegend += length;
        else {
          const at = cellOf(x, y), place = pen.cells.get(at) ?? { key: 0, all: 0 };
          place.all += length;
          if (key) place.key += length;
          pen.cells.set(at, place);
        }
      }
    }
  }
  const lengthIn: CardLayout["lengthIn"] = (group, view) => {
    let sum = 0;
    for (const { start, count } of pens.get(group)!.paths) {
      for (let index = start + 1; index < start + count; index += 1) sum += clippedLength(points[2 * index - 2], points[2 * index - 1], points[2 * index], points[2 * index + 1], view);
    }
    return sum;
  };
  const named = lines.flatMap((line) => {
    const { x, y, width: long, height: tall, angle, color, str } = line, code = codeOf(str);
    if (code === null || inLegend(x, y)) return [];
    const c = Math.cos(angle), s = Math.sin(angle);
    return [{ text: oneLine(str), x: x + (c * long + s * tall) / 2, y: y + (s * long - c * tall) / 2, color: keyColor(color) ? color : null,
      network: networkOfSegments(layerSegments(code)) !== null }];
  });
  const viewOf: CardLayout["viewOf"] = (group, linked) => {
    const { cells } = pens.get(group)!, colors = tellingColors(model.groups[group].colors.filter(keyColor)), all = [...cells].map(([at, place]) => ({ at, ...place }));
    // The coloured strokes of a pen say more than its black ones, and the plan more than its title block: where the networks already read are.
    const kinds = [all.map(({ at, key }) => ({ at, length: networks.has(at) ? key : 0 })), all.map(({ at, all: length }) => ({ at, length: networks.has(at) ? length : 0 })),
      all.map(({ at, key }) => ({ at, length: key })), all.map(({ at, all: length }) => ({ at, length }))];
    const places = kinds.find((kind) => kind.reduce((sum, { length }) => sum + length, 0) >= PLACE_PT) ?? kinds[3];
    const best = places.reduce((most, { length }) => Math.max(most, length), 0);
    const centreOf = (at: string) => at.split(":").map((value) => (Number(value) + 0.5) * cell);
    // Among the places that show it well, one with a text in its own colour or tied to it, else with a code no other network's colour writes.
    const far = ({ x, y }: { x: number; y: number }, [cx, cy]: number[]) => Math.max(Math.abs(x - cx), Math.abs(y - cy)) / detail;
    const own = named.filter(({ text, color }) => (color !== null && colors.includes(color)) || linked.some((label) => label === text || label.startsWith(`${text} `)));
    const others = named.filter(({ color, network }) => network && (color === null || !networkColors.has(color)));
    const [chosen] = places.filter(({ length }) => length > 0 && length >= PLACE_SHARE * best).map(({ at, length }) => {
      const centre = centreOf(at), text = own.filter((one) => far(one, centre) <= 0.7).sort((a, b) => far(a, centre) - far(b, centre)).at(0);
      return { centre, text, length, score: (text ? 2 : others.some((one) => far(one, centre) <= 0.45) ? 1 : 0) + length / (2 * best) };
    }).sort((a, b) => b.score - a.score || b.length - a.length);
    // The view moves as little as it takes to show that text whole.
    const toward = (from: number, to: number) => from + Math.sign(to - from) * Math.max(0, Math.abs(to - from) - 0.35 * detail);
    const around = ([cx, cy]: number[], side: number): Box => ({ x0: cx - side / 2, y0: cy - side / 2, x1: cx + side / 2, y1: cy + side / 2 });
    const centre = chosen?.centre ?? [width / 2, height / 2], moved = chosen?.text ? [toward(centre[0], chosen.text.x), toward(centre[1], chosen.text.y)] : centre;
    // The pen before its name, when both do not fit.
    const at = lengthIn(group, around(moved, detail)) >= PLACE_SHARE * lengthIn(group, around(centre, detail)) ? moved : centre;
    return { detail: around(at, detail), context: around(at, CONTEXT * detail) };
  };
  const focus: CardLayout["focus"] = new Map([...pens].map(([group, { lengthAll, lengthInLegend }]) => [group, { lengthAll, lengthInLegend, focus: viewOf(group, []) }]));
  return { lines, blocks, inLegend, focus, legendNames: legends.map(({ names }) => names), networkColors, viewOf, lengthIn };
}

export type CardEvidence = PageEvidence & {
  /** How many rows of each legend name a network or its pipes. */
  legendNames: number[];
  codes: CardCode[];
  /** The pens each picture shows, by their place in `candidates`. */
  pictures: number[][];
};

/**
 * What is read of the sheet and of its pens for a card. A text that names another network, a legend's row of a near colour and a
 * row of one of a layer's many colours are left out: of a pen the rules could not name, they are wrong nearly every time.
 */
export function buildCardEvidence(model: PageModel, reading: VectorPageReading, candidates: readonly EvidenceCandidate[], unclassed: ReadonlySet<number>): CardEvidence {
  const layout = cardLayout(model, reading, candidates), evidence = buildGroupEvidence(model, reading, candidates, unclassed, layout);
  const another = namesAnother(layout.lines, layout.networkColors);
  const told = evidence.candidates.map((candidate) => {
    const colors = tellingColors(model.groups[candidate.group].colors.filter(keyColor)), own = ({ text }: { text: string }) => !another(text, colors), pointed = candidate.pointed_labels.filter(own);
    return { ...candidate, pointed_labels: pointed, texts: candidate.texts.filter(own), focus: layout.viewOf(candidate.group, pointed.map(({ text }) => text)),
      legend_matches: candidate.legend_matches.filter(({ exact }) => exact && colors.length > 0) };
  });
  return { ...evidence, legendNames: layout.legendNames, codes: codesOfSheet(layout.lines, layout.inLegend), candidates: told,
    pictures: sharedPictures(told.map(({ stats }) => stats), (first, other) => layout.lengthIn(told[other].group, told[first].focus.detail) >= PLACE_PT) };
}
