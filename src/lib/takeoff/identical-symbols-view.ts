import type { IdenticalSymbolOccurrence, IdenticalSymbolsResponse } from "./identical-symbols-contracts";

/**
 * What « Symboles identiques » shows of an answer (identical-symbols-contracts.ts): the copies counted and the order they
 * are visited in, where a ring is drawn and which copies lie off screen (what the bar says: identicalSymbolsWords.tsx). Positions are normalised on
 * the page, from its top left corner, unless they say pixels.
 */

type Box = IdenticalSymbolOccurrence["box"];
export type IdenticalSymbolsRegion = { x0: number; y0: number; x1: number; y1: number };

type IdenticalSymbolsShown = {
  counted: IdenticalSymbolOccurrence[]; doubtful: IdenticalSymbolOccurrence[]; visited: IdenticalSymbolOccurrence[];
  legend: IdenticalSymbolOccurrence[]; partial: boolean; setAside: number; unpresented: number;
};
const shownOf = new WeakMap<IdenticalSymbolsResponse, IdenticalSymbolsShown>();

/**
 * The copies counted (the tapped one first, then in reading order), the doubtful ones (symbol-doubts.ts: shown apart,
 * never counted, the most probable first), those of a legend (shown apart, never counted), and what is only announced:
 * the copies set aside (their lettering differs) and the doubtful ones not shown. `visited`: the copies the bar visits,
 * the counted then the doubtful. The same arrays for the same answer: what is drawn from them (the rings) is not
 * computed again at each render.
 */
export function identicalSymbolsShown(answer: IdenticalSymbolsResponse): IdenticalSymbolsShown {
  const kept = shownOf.get(answer);
  if (kept) return kept;
  const counted = answer.occurrences.filter(({ legend, doubts }) => !legend && !doubts);
  const doubtful = answer.occurrences.filter(({ legend, doubts }) => !legend && doubts);
  const legend = answer.occurrences.filter(({ legend }) => legend);
  const shown = { counted, doubtful, visited: [...counted, ...doubtful], legend, partial: answer.status === "limited",
    setAside: answer.setAside ?? 0, unpresented: answer.unpresented ?? 0 };
  shownOf.set(answer, shown);
  return shown;
}

/** The box around a copy, in pixels of the page drawn: a quarter of the symbol's size around it, never less than `min`. */
export function identicalSymbolRing(box: Box, page: { width: number; height: number }, options: { pad: number; min: number }) {
  const width = (box.x1 - box.x0) * page.width, height = (box.y1 - box.y0) * page.height;
  const pad = Math.max(options.pad, Math.max(width, height) / 4);
  const side = (value: number) => Math.max(options.min, value + 2 * pad);
  const cx = (box.x0 + box.x1) / 2 * page.width, cy = (box.y0 + box.y1) / 2 * page.height;
  const w = side(width), h = side(height);
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h, radius: Math.min(w, h) / 4 };
}

const centreOf = (box: Box) => ({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 });

export type IdenticalSymbolsEdge = "top" | "right" | "bottom" | "left";

/**
 * The counted copies outside the region shown, by the edge they lie beyond (a copy beyond a corner goes to the edge it is
 * farther beyond), each edge with its count and the index of its copy nearest to the region's centre.
 */
export function identicalSymbolsOffscreen(counted: readonly IdenticalSymbolOccurrence[], region: IdenticalSymbolsRegion) {
  const middle = { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 };
  const edges = new Map<IdenticalSymbolsEdge, { count: number; nearest: number; distance: number }>();
  counted.forEach(({ box }, index) => {
    const { x, y } = centreOf(box);
    const beyond = { left: region.x0 - x, right: x - region.x1, top: region.y0 - y, bottom: y - region.y1 };
    const [edge, by] = (Object.entries(beyond) as Array<[IdenticalSymbolsEdge, number]>).sort((a, b) => b[1] - a[1])[0];
    if (by <= 0) return;
    const distance = Math.hypot(x - middle.x, y - middle.y);
    const entry = edges.get(edge);
    if (!entry) edges.set(edge, { count: 1, nearest: index, distance });
    else {
      entry.count++;
      if (distance < entry.distance) Object.assign(entry, { nearest: index, distance });
    }
  });
  return (["top", "right", "bottom", "left"] as const).flatMap((edge) => {
    const entry = edges.get(edge);
    return entry ? [{ edge, count: entry.count, nearest: entry.nearest }] : [];
  });
}

/** Whether a point of the page falls in a copy's box (a tap on a highlighted copy makes it the current one). */
export function identicalSymbolAt(occurrences: readonly IdenticalSymbolOccurrence[], point: { x: number; y: number }, reach: number) {
  return occurrences.findIndex(({ box }) => point.x >= box.x0 - reach && point.x <= box.x1 + reach
    && point.y >= box.y0 - reach && point.y <= box.y1 + reach);
}
