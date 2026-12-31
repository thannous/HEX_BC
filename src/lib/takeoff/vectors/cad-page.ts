import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, type PDFPage } from "pdf-lib";

import type { VectorPageExtraction, VectorText } from "@/lib/takeoff/vectors/extraction";
import { boxArea, boxContains, boxesOverlap, MM_PER_POINT, textCentre, type Box, type Point } from "@/lib/takeoff/vectors/geometry";

// What a PDF printed by AutoCAD keeps beside its drawing, which a reading of the painted page leaves out:
// - its texts in a stroke font (SHX). The page only draws their strokes, and an annotation titled « AutoCAD SHX Text » has
//   the characters and the frame of each. On some sheets every diameter is there. They join the page's texts, in the size
//   and direction their strokes are drawn in; one without strokes, or already on the page, is left out;
// - the scale each view of the sheet is drawn at (/VP). It only denies the title block's (scale.ts): no length is ever
//   measured at it, docs/testing/precision-metre.md says why.
// The one entry is withCadPage, around the extraction of a page. A file without them gives the page as it was extracted.

const SHX_TITLE = "AutoCAD SHX Text";
/** What a file holding them has in its bytes, or compressed in an object stream; and one holding views. */
const TRACES = [SHX_TITLE, "/ObjStm"], VIEW_TRACES = ["/VP", "/Measure"];
/**
 * What a page may ask. This runs in the server's own process, after the extraction's (its heap and its deadline do not cover
 * it): `work` counts every step a crafted file could multiply, a few nanoseconds each; the most crowded sheet known makes
 * 9 million. Past a limit the page keeps the texts it was extracted with.
 */
const LIMITS = { annotations: 20_000, /** Those of a set of a hundred sheets. */ views: 1_000, textLength: 500, /** Points drawn in one frame; three times the longest note known. */ inkPoints: 50_000,
  /** With the page's own, as many as an extraction returns. */ texts: 50_000, work: 50_000_000 } as const;
type Spend = (steps: number) => void;
function budget(): Spend {
  let work = 0;
  return (steps) => { work += steps; if (!(work <= LIMITS.work)) throw new Error("work budget"); };
}

type CadFile = { document: PDFDocument | null; /** It seems to hold views, whether or not it can be read. */ holdsViews: boolean };
const files = new WeakMap<Uint8Array, Promise<CadFile | null>>();
/** The file of these bytes when it may hold something, parsed once whatever the number of its pages read. */
function fileOf(bytes: Uint8Array) {
  let file = files.get(bytes);
  if (!file) {
    const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), holdsViews = VIEW_TRACES.every((trace) => raw.includes(trace, 0, "latin1"));
    file = holdsViews || TRACES.some((trace) => raw.includes(trace, 0, "latin1"))
      ? PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true }).catch(() => null).then((document) => ({ document, holdsViews }))
      : Promise.resolve(null);
    files.set(bytes, file);
  }
  return file;
}

const arrayAt = (dict: PDFDict, name: string) => { const value = dict.lookup(PDFName.of(name)); return value instanceof PDFArray ? value : null; };
const dictsOf = (array: PDFArray | null, limit: number) => Array.from({ length: Math.min(array?.size() ?? 0, limit) }, (_, index) => array!.lookup(index))
  .filter((value): value is PDFDict => value instanceof PDFDict);
function textAt(dict: PDFDict, name: string, spend: Spend) {
  const value = dict.lookup(PDFName.of(name));
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return null;
  spend(10 * value.asString().length);
  return value.decodeText();
}
function boxAt(dict: PDFDict, name: string, toPage: (x: number, y: number) => Point): Box | null {
  const array = arrayAt(dict, name);
  if (array?.size() !== 4) return null;
  const values = array.asArray().map((value) => (value instanceof PDFNumber ? value.asNumber() : NaN));
  if (!values.every(Number.isFinite)) return null;
  const a = toPage(values[0], values[1]), b = toPage(values[2], values[3]);
  return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
}

/** A point of the PDF's own space on the page as the extraction gives it: turned, from the top left of its crop box. */
function pageSpace(page: PDFPage, { rotate, userUnit }: Pick<VectorPageExtraction, "rotate" | "userUnit">) {
  const media = page.getMediaBox(), crop = page.getCropBox();
  const x0 = Math.max(media.x, crop.x), y0 = Math.max(media.y, crop.y);
  const x1 = Math.min(media.x + media.width, crop.x + crop.width), y1 = Math.min(media.y + media.height, crop.y + crop.height);
  const turns = ((Math.round(rotate / 90) % 4) + 4) % 4;
  return (x: number, y: number): Point => {
    const [px, py] = [[x - x0, y1 - y], [y - y0, x - x0], [x1 - x, y - y0], [y1 - y, x1 - x]][turns];
    return { x: px * userUnit, y: py * userUnit };
  };
}

/** The codes AutoCAD writes in a text for the signs a stroke font has no key for: « %%c » is a diameter. */
const SIGNS: Readonly<Record<string, string>> = { c: "Ø", d: "°", p: "±", "%": "%", u: "", o: "", k: "" };
export const cadText = (contents: string) => contents.replace(/%%([cdpuok%]|\d{3})/giu, (_, code: string) => SIGNS[code.toLowerCase()] ?? String.fromCharCode(Number(code)))
  .replace(/\\U\+([0-9A-F]{4})/giu, (_, code: string) => String.fromCharCode(parseInt(code, 16))).replace(/\s+/gu, " ").trim().slice(0, LIMITS.textLength);

/** The blank AutoCAD leaves between a text and its frame, which is then rounded outwards to a whole point. */
const FRAME_BLANK_PT = 1.95;
/** Capitals and digits are this share of a font's height, the tails of small letters go this far under its baseline. */
const CAPITALS = 0.72, TAILS = 0.22;
/** In heights of a capital: a character's advance, in most stroke fonts and in the narrowest; the step from a line to the next. */
const ADVANCE = { usual: 0.8, narrow: 0.45 } as const, LINE_STEP = 5 / 3, LINES_MAX = 40;
/** An oblique text has this many times more strokes along it than along the sheet. */
const OBLIQUE_SHARE = 1.2;

const CELL_PT = 32;

/** The paths drawn inside each frame, by their rank: those of its characters, a path leaving the frame being something else. */
function pathsIn(frames: readonly Box[], { paths, points }: Pick<VectorPageExtraction, "paths" | "points">, spend: Spend): number[][] {
  const inks = frames.map((): number[] => []), cells = new Map<number, number[]>();
  const cell = (value: number) => Math.floor(value / CELL_PT), key = (x: number, y: number) => x * 65_536 + y;
  for (const [id, { x0, y0, x1, y1 }] of frames.entries()) {
    spend(10 * Math.max(0, cell(x1) - cell(x0) + 1) * Math.max(0, cell(y1) - cell(y0) + 1));
    for (let x = cell(x0); x <= cell(x1); x += 1) for (let y = cell(y0); y <= cell(y1); y += 1) {
      const list = cells.get(key(x, y));
      if (list) list.push(id);
      else cells.set(key(x, y), [id]);
    }
  }
  for (const [rank, { start, count }] of paths.entries()) {
    const near = count > 1 ? cells.get(key(cell(points[2 * start]), cell(points[2 * start + 1]))) : undefined;
    for (const id of near ?? []) {
      const { x0, y0, x1, y1 } = frames[id];
      let at = 2 * start;
      const end = at + 2 * count;
      while (at < end && points[at] >= x0 && points[at] <= x1 && points[at + 1] >= y0 && points[at + 1] <= y1) at += 2;
      spend(1 + at / 2 - start);
      if (at === end) inks[id].push(rank);
    }
  }
  return inks;
}

/** The strokes of some paths, as x0, y0, x1, y1…; empty when they are too many for a text. */
function strokesOf(ranks: readonly number[], { paths, points }: Pick<VectorPageExtraction, "paths" | "points">, spend: Spend): number[] {
  const count = ranks.reduce((sum, rank) => sum + paths[rank].count, 0), strokes: number[] = [];
  if (count > LIMITS.inkPoints) return strokes;
  spend(ranks.length + 8 * count);
  for (const rank of ranks) {
    const { start, count: own } = paths[rank];
    for (let i = 2 * start; i < 2 * (start + own - 1); i += 2) strokes.push(points[i], points[i + 1], points[i + 2], points[i + 3]);
  }
  return strokes;
}

/**
 * How long the strokes of characters are, none longer than `most`, that run along a direction or across it within 3°, and
 * the direction they really have. Each stroke is its length and its direction.
 */
function strokesAlong(strokes: readonly number[], angle: number, most: number) {
  let length = 0, aside = 0;
  for (let i = 0; i < strokes.length; i += 2) {
    const long = strokes[i], turn = strokes[i + 1] - angle, off = turn - Math.round(turn / (Math.PI / 2)) * (Math.PI / 2);
    if (long > most || Math.abs(off) > 0.05) continue;
    length += long;
    aside += long * off;
  }
  return { length, angle: length ? angle + aside / length : angle };
}

/** The words of a text on so many lines, as even as they can be. */
function wrapped(str: string, lines: number, spend: Spend): string[] {
  const words = str.split(" "), fits = (most: number) => (spend(10 * words.length), words.reduce<string[]>((rows, word) => {
    const row = rows.at(-1);
    if (row !== undefined && row.length + 1 + word.length <= most) rows[rows.length - 1] = `${row} ${word}`;
    else rows.push(word);
    return rows;
  }, []));
  let most = Math.ceil(str.length / lines);
  while (fits(most).length > lines && most < str.length) most += 1;
  return fits(most);
}

/** The words of a text on lines of these widths, at least one on each. */
function brokenAt(str: string, widths: readonly number[]): string[] {
  const words = str.split(" "), perWidth = str.length / widths.reduce((sum, width) => sum + width, 0);
  return widths.map((width, row) => {
    let line = words.shift()!;
    const left = widths.length - row - 1;
    while (words.length > left && (!left || Math.abs(line.length + 1 + words[0].length - width * perWidth) < Math.abs(line.length - width * perWidth))) line += ` ${words.shift()}`;
    return line;
  });
}

/** One line in the box its characters cover, along the sheet or up it. */
function straightLine(str: string, { x0, y0, x1, y1 }: Box, upwards: boolean): VectorText {
  const tails = /[gjpqy(),;]/u.test(str), tall = upwards ? x1 - x0 : y1 - y0, height = tall / (tails ? CAPITALS + TAILS : CAPITALS), base = tails ? TAILS * height : 0;
  return { str, x: upwards ? x1 - base : x0, y: upwards ? y1 : y1 - base, width: upwards ? y1 - y0 : x1 - x0, height, angle: upwards ? -Math.PI / 2 : 0 };
}

/**
 * The lines of a text where its strokes are drawn. One frame may hold several lines, whose breaks are not written; or an
 * oblique text, when its strokes run along neither side of the sheet: its slope and its size then come from the shape of
 * what it covers, its side and its last degrees from the strokes.
 */
function textsOf(str: string, ink: readonly number[], spend: Spend): VectorText[] {
  const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let i = 0; i < ink.length; i += 2) {
    box.x0 = Math.min(box.x0, ink[i]); box.x1 = Math.max(box.x1, ink[i]); box.y0 = Math.min(box.y0, ink[i + 1]); box.y1 = Math.max(box.y1, ink[i + 1]);
  }
  const across = box.x1 - box.x0, down = box.y1 - box.y0, upwards = str.length > 1 && down > across;
  if (Math.max(across, down) >= ADVANCE.narrow * str.length * Math.min(across, down)) return [straightLine(str, box, upwards)];
  // As many lines as make the characters of the longest one the width stroke fonts have.
  let lines = [str], error = Infinity;
  const capitalOf = (rows: readonly string[]) => down / (1 + (rows.length - 1) * LINE_STEP);
  for (let count = 1; count <= Math.min(str.split(" ").length, LINES_MAX); count += 1) {
    const rows = wrapped(str, count, spend), off = Math.abs(Math.log(across / (ADVANCE.usual * capitalOf(rows) * Math.max(...rows.map(({ length }) => length)))));
    if (off < error) { lines = rows; error = off; }
  }
  const tall = capitalOf(lines);
  const shape = ADVANCE.usual * str.length, slope = Math.atan2(Math.max(shape * down - across, 0), Math.max(shape * across - down, 1e-6));
  const capital = (across + down) / ((shape + 1) * (Math.cos(slope) + Math.sin(slope)));
  // Every direction tried, then every line, goes through all the strokes.
  spend((2 * 25 + 10 + lines.length) * (ink.length / 4));
  const strokes: number[] = [];
  for (let i = 0; i < ink.length; i += 4) strokes.push(Math.hypot(ink[i + 2] - ink[i], ink[i + 3] - ink[i + 1]), Math.atan2(ink[i + 3] - ink[i + 1], ink[i + 2] - ink[i]));
  let oblique = { angle: 0, length: OBLIQUE_SHARE * strokesAlong(strokes, 0, 1.5 * tall).length };
  for (const side of [-1, 1]) for (let degree = -12; degree <= 12; degree += 1) {
    const found = strokesAlong(strokes, side * slope + (degree * Math.PI) / 180, 1.5 * capital);
    if (found.length > oblique.length && Math.abs(found.angle) > 0.1) oblique = found;
  }
  if (oblique.angle) {
    const cos = Math.cos(oblique.angle), sin = Math.sin(oblique.angle), width = shape * capital;
    return [{ str, x: (box.x0 + box.x1 - width * cos - capital * sin) / 2, y: (box.y0 + box.y1 - width * sin + capital * cos) / 2, width, height: capital / CAPITALS, angle: oblique.angle }];
  }
  const rows = lines.map((_, row) => {
    const y0 = box.y0 + row * LINE_STEP * tall, y1 = y0 + tall;
    let x0 = Infinity, x1 = -Infinity;
    for (let i = 0; i < ink.length; i += 2) if (ink[i + 1] >= y0 && ink[i + 1] <= y1) { x0 = Math.min(x0, ink[i]); x1 = Math.max(x1, ink[i]); }
    return x0 < x1 ? { x: x0, y: y1, width: x1 - x0 } : { x: box.x0, y: y1, width: across };
  });
  const written = brokenAt(str, rows.map(({ width }) => width));
  return rows.map((row, id) => ({ str: written[id], ...row, height: tall / CAPITALS, angle: 0 }));
}

const letters = (text: string) => text.replace(/\s+/gu, "").toUpperCase();

/** The stroke texts of a page that its own texts do not already write. */
function shxTexts(annotations: readonly PDFDict[], toPage: (x: number, y: number) => Point, extraction: VectorPageExtraction): VectorText[] {
  const spend = budget(), sheet = { x0: 0, y0: 0, x1: extraction.width, y1: extraction.height };
  const found = [...new Map(annotations.flatMap((annotation) => {
    const str = textAt(annotation, "T", spend) === SHX_TITLE ? cadText(textAt(annotation, "Contents", spend) ?? "") : "", drawn = str ? boxAt(annotation, "Rect", toPage) : null;
    if (!drawn || !boxesOverlap(drawn, sheet)) return [];
    const frame = { x0: Math.max(drawn.x0, sheet.x0), y0: Math.max(drawn.y0, sheet.y0), x1: Math.min(drawn.x1, sheet.x1), y1: Math.min(drawn.y1, sheet.y1) };
    return [[JSON.stringify([str, frame]), { str, frame }] as const];
  })).values()];
  if (!found.length) return [];
  const inks = pathsIn(found.map(({ frame: { x0, y0, x1, y1 } }) => ({ x0: x0 + FRAME_BLANK_PT, y0: y0 + FRAME_BLANK_PT, x1: x1 - FRAME_BLANK_PT, y1: y1 - FRAME_BLANK_PT })), extraction, spend);
  const own = extraction.texts.map((text) => ({ centre: textCentre(text), letters: letters(text.str) })), added: VectorText[] = [];
  for (const [id, { str, frame }] of found.entries()) {
    const ink = strokesOf(inks[id], extraction, spend);
    if (!ink.length) continue;
    spend(own.length);
    const already = own.filter(({ centre }) => boxContains(frame, centre)).map((text) => text.letters).join("");
    spend(already.length);
    if (!already.includes(letters(str))) added.push(...textsOf(str, ink, spend));
    if (own.length + added.length > LIMITS.texts) throw new Error("text budget");
  }
  return added;
}

/** What a layout may measure its paper in (mm, m, inches, cm), in units a millimetre: the scale of the entry of the sheet itself. */
const PAPER_UNITS = [1, 0.001, 1 / 25.4, 0.1];
/** In shares of the page: a sheet nobody resized since covers more; a smaller view is a key plan, beside a drawing without an entry. */
const SHEET_SHARE = 0.5, DRAWING_SHARE = 0.1;
/** A frame is rounded to whole points. */
const FRAME_PT = 3, SAME_SIZE = 0.98;

/**
 * The scales the main drawing of a page may have, in drawing units a millimetre of paper: those of its largest view and of
 * the views at least half as large. A layout has an entry for its sheet too, as large as the page: alone, it says nothing.
 * Several are the sheets published together, all written on every page: which views are this one's is not said, so all count.
 * Empty when an entry cannot be read or when nothing tells the main drawing; absent from a page without views.
 */
function mainViewScales(page: PDFPage, { width, height, userUnit }: Pick<VectorPageExtraction, "width" | "height" | "userUnit">): number[] | undefined {
  const entries = page.node.lookup(PDFName.of("VP"));
  if (!entries || (entries instanceof PDFArray && !entries.size())) return undefined;
  if (!(entries instanceof PDFArray) || entries.size() > LIMITS.views) return [];
  const views = dictsOf(entries, LIMITS.views).flatMap((entry) => {
    const box = boxAt(entry, "BBox", (x, y) => ({ x: x * userUnit, y: y * userUnit })), measure = entry.lookup(PDFName.of("Measure"));
    if (!box || !(measure instanceof PDFDict)) return [];
    const [across, up = across] = ["X", "Y"].flatMap((axis) => dictsOf(arrayAt(measure, axis), 1)).map((unit) => unit.lookup(PDFName.of("C")));
    const perPoint = across instanceof PDFNumber && up instanceof PDFNumber && across.asNumber() === up.asNumber() ? across.asNumber() : 0;
    return perPoint > 0 ? [{ box, area: boxArea(box), unitsPerMm: perPoint / (MM_PER_POINT * userUnit) }] : [];
  }).sort((left, right) => right.area - left.area);
  if (views.length < entries.size()) return [];
  const [{ box: { x0, y0, x1, y1 }, area: widest }] = views, size = width * height;
  // A page may have been turned since, its frames left as they were.
  const fits = Math.max(x1 - x0, y1 - y0) <= Math.max(width, height) + FRAME_PT && Math.min(x1 - x0, y1 - y0) <= Math.min(width, height) + FRAME_PT;
  if (!fits || widest < SHEET_SHARE * size) return [];
  const isSheet = (unit: number) => ({ area, unitsPerMm }: typeof views[number]) => area >= SAME_SIZE * widest && Math.abs(unitsPerMm / unit - 1) <= 0.005;
  const paper = PAPER_UNITS.find((unit) => views.some(isSheet(unit))), drawings = paper ? views.filter((view) => !isSheet(paper)(view)) : views;
  if (!drawings.length || drawings[0].area < DRAWING_SHARE * size) return [];
  const several = views.length - drawings.length > 1;
  return drawings.filter(({ area }) => several || area >= drawings[0].area / 2).map(({ unitsPerMm }) => unitsPerMm);
}

/** What a part of a page says; `otherwise` when it cannot be read or asks too much. */
function attempt<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

/** A page's extraction with what AutoCAD wrote beside the drawing; the same extraction when it wrote nothing. */
export async function withCadPage(bytes: Uint8Array, extraction: VectorPageExtraction): Promise<VectorPageExtraction> {
  const file = await fileOf(bytes), document = file?.document, page = document ? attempt(() => document.getPage(extraction.page - 1), null) : null;
  if (!document || !page) return file?.holdsViews ? { ...extraction, viewScales: [] } : extraction;
  const viewScales = attempt(() => mainViewScales(page, extraction), []);
  const texts = document.isEncrypted ? [] : attempt(() => shxTexts(dictsOf(arrayAt(page.node, "Annots"), LIMITS.annotations), pageSpace(page, extraction), extraction), []);
  return texts.length || viewScales ? { ...extraction, ...(texts.length && { texts: [...extraction.texts, ...texts] }), ...(viewScales && { viewScales }) } : extraction;
}

// Image readings have the original PDF but no vector extraction. Reuse one parse across all its pages.
const imageFiles = new WeakMap<object, Promise<PDFDocument | null>>();
export async function imageViewScales(bytes: Uint8Array, pageNumber: number) {
  const key = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes;
  let file = imageFiles.get(key);
  if (!file) {
    file = PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true }).catch(() => null);
    imageFiles.set(key, file);
  }
  const document = await file;
  if (!document) return [];
  return attempt(() => {
    const page = document.getPage(pageNumber - 1);
    const unit = page.node.lookup(PDFName.of("UserUnit"));
    const userUnit = unit instanceof PDFNumber ? unit.asNumber() : 1;
    const { width, height } = page.getCropBox();
    return mainViewScales(page, { width: width * userUnit, height: height * userUnit, userUnit });
  }, []);
}
