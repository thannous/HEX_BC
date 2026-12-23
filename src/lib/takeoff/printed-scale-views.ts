import { PLAN_WORD_CONFIDENCE } from "@/lib/imports/pdf-zone-reader-ocr-models";
import type { VectorText } from "./vectors/extraction";
import { boxContains, boxesOverlap, boxWithin, type Box, type Point } from "./vectors/geometry";
import { cartoucheScale, SCALE_ZONE_LIMIT } from "./vectors/scale";

type Word = VectorText & { confidence?: number; clipped?: boolean };
export type PrintedView = {
  ocr?: boolean;
  title: string;
  bounds: Box;
  ratio: number | null;
  mention: Box | null;
  issue: string | null;
};
export type PrintedViews = { views: PrintedView[] };

const CONFLICT = "Échelles contradictoires";
const TITLE = /^(?:plan|d[ée]tail|coupe|vue|façade|agrandissement|enlarged view)\b/iu;
const LABEL = /(?:[ée]chell?es?|\b[ée]ch\b|\bscale\b)/iu;
const RATIO = /(?:^|[^\d/])1\s*[/:]\s*(\d{1,4})(?![\d/])/gu;
const textBox = (word: Word) => ({ x0: word.x, y0: word.y - word.height, x1: word.x + word.width, y1: word.y });
const unreliable = (word: Word) => word.clipped || (word.confidence ?? 1) < PLAN_WORD_CONFIDENCE || Math.abs(word.angle) > 0.05;

/** A suggestion lives only in a closed drawing frame. No "rest of page" view, nearest title or neighbouring ratio. */
export function printedViews(frames: Box[], words: Word[], visible?: (bounds: Box) => boolean): PrintedView[] {
  const relevant = words.filter(word => TITLE.test(word.str.trim()) || LABEL.test(word.str) || /1\s*[/:]/u.test(word.str));
  if (relevant.length > 500) return [];
  const views: PrintedView[] = [];
  for (const bounds of frames) {
    // A sheet border or enclosing frame cannot borrow a label from a smaller frame.
    if (frames.some(other => other !== bounds && boxesOverlap(bounds, other, -1) && !boxWithin(bounds, other, -1))) continue;
    const inside = relevant.filter(word => boxesOverlap(bounds, textBox(word)));
    const titles = inside.filter(word => TITLE.test(word.str.trim()));
    if (titles.length !== 1) continue;
    const title = titles[0].str.split(LABEL)[0].trim().slice(0, 100);
    const { scale, multipleScales, ambiguous } = cartoucheScale(inside);
    const ratios = inside.flatMap(word => [...word.str.matchAll(RATIO)].map(match => ({ word, value: Number(match[1]) })));
    const mention = ratios[0]?.word;
    const unclear = inside.filter(word => LABEL.test(word.str)).length > ratios.length || inside.some(word => unreliable(word) || !boxWithin(textBox(word), bounds, -1)
        || (visible && !visible(textBox(word))))
      || ratios.some(({ word }) => /1\s*[/:]\s*\d+(?:[.,]\d|[a-z])/iu.test(word.str))
      || inside.some(word => /1\s*[/:]/u.test(word.str) && !word.str.match(RATIO));
    const conflict = multipleScales || ambiguous || new Set(ratios.map(({ value }) => value)).size > 1;
    const issue = conflict ? CONFLICT : unclear ? "Mention illisible ou coupée"
      : !scale?.labelled || !mention ? "Échelle manquante ou non identifiable" : null;
    views.push({ title, bounds, issue, ratio: issue ? null : scale?.denominator ?? null, mention: mention ? textBox(mention) : null });
  }
  return views.length <= SCALE_ZONE_LIMIT ? views : [];
}

/** On a hybrid scan a printed image may complete a missing view, never settle conflicting mentions. */
export function combinePrintedViews(native: PrintedView[], words: Word[], scanned: PrintedView[]): PrintedViews {
  // Searchable text in an image PDF may be an invisible, stale transcription.
  // Never rely on it unless the visible ink independently gives the same ratio.
  const views = native.map(view => {
    const scan = scanned.find(item => item.bounds === view.bounds);
    if (!view.ratio || scan?.ratio || scan?.issue === CONFLICT) return view;
    return { ...view, ratio: null, issue: "Échelle non confirmée sur l’image" };
  });
  for (const scan of scanned) {
    const index = views.findIndex(view => view.bounds === scan.bounds);
    const hasNativeLabel = () => words.some(word => boxesOverlap(scan.bounds, textBox(word)) && (
      /1\s*[/:]/u.test(word.str) || LABEL.test(word.str) || (index < 0 && TITLE.test(word.str.trim()))
    ));
    if (index < 0) {
      if (!hasNativeLabel()) views.push({ ...scan, ocr: true });
      continue;
    }
    const original = views[index];
    const sameTitle = original.title.localeCompare(scan.title, "fr", { sensitivity: "base" }) === 0;
    if (!sameTitle || (original.ratio && ((scan.ratio && scan.ratio !== original.ratio) || scan.issue === CONFLICT))) {
      views[index] = { ...original, issue: CONFLICT, ratio: null };
    } else if (scan.ratio && !hasNativeLabel()) views[index] = { ...scan, ocr: true };
  }
  return { views };
}

/** Both ends must be strictly inside the same rectangle. An edge or a crossing never gets a ratio. */
export function pointedView(reading: PrintedViews | null, points: readonly Point[]) {
  if (!reading || points.length !== 2) return null;
  const matches = reading.views.filter(view => points.every(point => boxContains(view.bounds, point, -1)));
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Use the visible ink for both scanned and vector plans. Pair horizontal rules with matching ends and require
 * both vertical edges. Bound the work on a page of hatches or a table. Decline skewed or open frames.
 */
export function printedFrames(image: { data: Uint8ClampedArray; width: number; height: number }, size: { width: number; height: number }) {
  const { data, width, height } = image;
  const sx = size.width / width, sy = size.height / height;
  const lines: { x0: number; x1: number; y: number }[] = [];
  const dark = (x: number, y: number) => {
    const i = (width * y + x) * 4;
    return data[i + 3] > 128 && data[i] + data[i + 1] + data[i + 2] < 630;
  };
  const minWidth = Math.max(50, width / 10);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!dark(x, y)) continue;
      const x0 = x;
      while (x + 1 < width && dark(x + 1, y)) x++;
      if (x - x0 < minWidth) continue;
      if (lines.some(line => y - line.y <= 5 && Math.abs(line.x0 - x0) <= 3 && Math.abs(line.x1 - x) <= 3)) continue;
      lines.push({ x0, x1: x, y });
      if (lines.length > 160) return [];
    }
  }
  function edge(x: number, top: number, bottom: number) {
    let gaps = 0;
    for (let y = top; y <= bottom; y++) {
      if (!dark(x, y) && !(x > 0 && dark(x - 1, y)) && !(x < width - 1 && dark(x + 1, y)) && ++gaps > 2) return false;
    }
    return true;
  }
  const frames: Box[] = [];
  for (const top of lines) {
    for (const bottom of lines) {
      if (bottom.y - top.y < Math.max(40, height / 10) || Math.abs(top.x0 - bottom.x0) > 2 || Math.abs(top.x1 - bottom.x1) > 2) continue;
      if (!edge(top.x0, top.y, bottom.y) || !edge(top.x1, top.y, bottom.y)) continue;
      frames.push({ x0: top.x0 * sx, y0: top.y * sy, x1: top.x1 * sx, y1: bottom.y * sy });
      if (frames.length > 80) return [];
      // Only consecutive horizontal rules joined by both sides can enclose one drawing.
      break;
    }
  }
  return frames;
}
