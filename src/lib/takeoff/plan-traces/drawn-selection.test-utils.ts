import type { DrawnStrokeStyle, DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";

// Fictional plans laid out by hand in page points, for the selection tools: each polyline a subpath, each drawing one
// pen (blue, 1.4 pt, solid, no layer, unless said).

export const PAGE = { width: 1190.55, height: 841.89 };
export const RED: Partial<DrawnStrokeStyle> = { color: "#d93a2b" };
export const GREY_WALL: Partial<DrawnStrokeStyle> = { color: "#8c8c8c", width: 2.5 };

export type Pt = readonly [number, number];
export type Drawing = { lines: ReadonlyArray<readonly Pt[]>; style?: Partial<DrawnStrokeStyle> };

export function strokesOf(...drawings: Drawing[]): DrawnStrokes {
  const styles: DrawnStrokeStyle[] = [];
  const segments: number[] = [], styleOf: number[] = [], subpathOf: number[] = [];
  let subpath = 0;
  for (const drawing of drawings) {
    const style: DrawnStrokeStyle = { color: "#2176d2", width: 1.4, dashed: false, layer: null, ...drawing.style };
    let index = styles.findIndex((known) => JSON.stringify(known) === JSON.stringify(style));
    if (index < 0) index = styles.push(style) - 1;
    for (const line of drawing.lines) {
      subpath += 1;
      for (let k = 1; k < line.length; k += 1) {
        segments.push(line[k - 1][0], line[k - 1][1], line[k][0], line[k][1]);
        styleOf.push(index);
        subpathOf.push(subpath);
      }
    }
  }
  return { pageSize: PAGE, count: styleOf.length, segments: Float32Array.from(segments), styleOf: Uint32Array.from(styleOf),
    subpathOf: Uint32Array.from(subpathOf), styles };
}

/** Separate segments along a polyline, one subpath each, as an export that writes one line per segment. */
export const pieces = (line: readonly Pt[]): Pt[][] => line.slice(1).map((point, index) => [line[index], point]);

/** `count` dashes along x from (x, y), `drawn` long and `blank` apart. */
export const dashes = (x: number, y: number, count: number, drawn = 9, blank = 4.5): Pt[][] =>
  Array.from({ length: count }, (_, index) => [[x + index * (drawn + blank), y], [x + index * (drawn + blank) + drawn, y]]);

/** An arc of `steps` chords round (cx, cy), from one angle to another in degrees. */
export const arc = (cx: number, cy: number, radius: number, from: number, to: number, steps: number): Pt[] =>
  Array.from({ length: steps + 1 }, (_, index) => {
    const angle = ((from + ((to - from) * index) / steps) * Math.PI) / 180;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)] as Pt;
  });

export const p = (x: number, y: number): PlanPagePoint => ({ x, y });

export const rounded = (points: readonly PlanPagePoint[], digits = 2) =>
  points.map(({ x, y }) => [Math.round(x * 10 ** digits) / 10 ** digits, Math.round(y * 10 ** digits) / 10 ** digits]);

export const lengthOf = (line: readonly Pt[]) => line.slice(1).reduce((sum, point, index) => sum + Math.hypot(point[0] - line[index][0], point[1] - line[index][1]), 0);
