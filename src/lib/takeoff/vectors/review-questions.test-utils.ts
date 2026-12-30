import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";

// Sheets drawn pen by pen, to try what a member is asked: every sheet, layer, colour and text is fictional.

export type Line = readonly [number, number, number, number];
export type Drawn = { color: string; width?: number; dash?: string; layer?: string; lines: readonly Line[];
  /** Printed as filled quadrilaterals, as the extraction reads them: the stroke of their axis, at their width. */
  body?: true };

export const written = (str: string, x: number, y: number): VectorText => ({ str, x, y, width: Math.round(4.4 * str.length * 100) / 100, height: 8, angle: 0 });

/** An A3 sheet: one group per pen (per layer when the drawing names one). */
export function sheet(drawings: readonly Drawn[], texts: readonly VectorText[] = []): VectorPageExtraction {
  const groups: VectorGroupKey[] = [], paths: VectorPath[] = [], points: number[] = [], names = [...new Set(drawings.flatMap(({ layer }) => layer ?? []))];
  for (const { color, width = 0.5, dash = null, layer, lines, body } of drawings) {
    const group = groups.push({ layer: layer === undefined ? null : `L${names.indexOf(layer)}`, color, width, dash, ...(body && { body }) }) - 1;
    for (const line of lines) {
      paths.push({ group, start: points.length / 2, count: 2, closed: false });
      points.push(...line);
    }
  }
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: names.map((name, index) => ({ id: `L${index}`, name, visible: true })),
    groups, texts: [...texts], paths, points: Float32Array.from(points),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

/** Straight lines across the sheet, one every 9 pt from `y`. */
export const across = (count: number, y: number, length = 900): Line[] => Array.from({ length: count }, (_, row) => [60, y + 9 * row, 60 + length, y + 9 * row]);
export const penId = (color: string, width = 0.5) => `c:${color}|w:${width}|d:`;

export const WALLS: Drawn = { color: "#808080", lines: across(40, 60) };
/** A background so heavy that 800 pt of a pen are less than a thousandth of the sheet. */
export const HEAVY: Drawn = { color: "#808080", lines: Array.from({ length: 720 }, (_, k): Line => [20, 20 + 7 * (k % 78) + 0.05 * (k % 9), 1160, 20 + 7 * (k % 78) + 0.05 * (k % 9)]) };
export const PIPE: Drawn = { color: "#c000c0", lines: [[100, 600, 700, 600], [700, 600, 700, 760]] };
