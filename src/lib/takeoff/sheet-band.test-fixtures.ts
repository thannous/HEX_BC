import type { PageAnchors } from "@/lib/takeoff/rules/registration";
import type { SheetFrame } from "@/lib/takeoff/sheet-band";

// A fictional building 60 m long drawn on two sheets of one level: the first view shows x from 0 to 40 m, the second from
// 30 to 60 m; the band from 30 to 40 m is drawn on both. Each sheet places the building at its own place on its page.
export const FIRST = { x: 3, y: 1 };
export const SECOND = { x: -25, y: 2 };
export const VIEWS = { first: [0, 40], second: [30, 60] } as const;

/** Walls of the fictional building (metres of the building), irregular enough that one translation fits them. */
function walls(): Array<[number, number, number, number]> {
  const lines: Array<[number, number, number, number]> = [];
  for (let index = 0; index < 60; index += 1) {
    const x = index + ((index * 7) % 5) * 0.13;
    lines.push([x, 2 + (index % 3), x, 12 + ((index * 3) % 7)]);
    lines.push([x, 20 + (index % 4) * 0.5, x + 0.8 + (index % 3) * 0.2, 20 + (index % 4) * 0.5]);
  }
  return lines;
}

export type Text = [string, number, number];

export function sheet(view: readonly [number, number], at: { x: number; y: number }, texts: readonly Text[],
  titleBlock: readonly Text[] = []): PageAnchors {
  const lines = walls().filter(([x0, , x1]) => Math.min(x0, x1) >= view[0] && Math.max(x0, x1) <= view[1])
    .map(([x0, y0, x1, y1]): [number, number, number, number] => [x0 + at.x, y0 + at.y, x1 + at.x, y1 + at.y]);
  const shown = texts.filter(([, x]) => x >= view[0] && x <= view[1]).map(([text, x, y]): Text => [text, x + at.x, y + at.y]);
  return { version: 1, texts: [...shown, ...titleBlock], lines };
}

// Texts of the building: rooms inside the band (on its walls) and grid bubbles along its top edge, off the walls.
export const ROOMS: Text[] = [["Bureau 12", 34, 8], ["Local technique 3", 36, 15], ["Sanitaires R+1", 38, 6]];
export const BUBBLES: Text[] = [["X1", 32, -4], ["X2", 37, -4]];
// The title block: printed at one place of both pages, whatever the view.
export const TITLE: Text[] = [["Résidence fictive des Tilleuls", 90, 40], ["Indice A", 92, 41]];

export const firstSheet = (texts: readonly Text[]) => sheet(VIEWS.first, FIRST, texts, TITLE);
export const secondSheet = (texts: readonly Text[]) => sheet(VIEWS.second, SECOND, texts, TITLE);

// Pages of 100 × 42.5 m at 1/50 (5,669 × 2,409 points).
export const PAGE: SheetFrame = { width: 5669.29, height: 2409.45, denominator: 50 };
const METRES_WIDE = 100;
const METRES_HIGH = 42.5;

/** A mark at a place of the building, as a sheet placing it at `at` shows it (shares of its page). */
export const markAt = (id: string, building: [number, number], at: { x: number; y: number }) => ({
  id, x: (building[0] + at.x) / METRES_WIDE, y: (building[1] + at.y) / METRES_HIGH,
});
