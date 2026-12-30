import { areFrankColors, hueGap, isNearWhite, isPaleColor, isPen } from "@/lib/takeoff/vectors/colors";
import type { VectorGroupKey, VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { polylineLength } from "@/lib/takeoff/vectors/geometry";
import { classOfLayerName } from "@/lib/takeoff/vectors/vocabulary";

// A layer whose name tells no network may draw two: « PLOMBERIE », its cold water in blue and its hot water in red. One
// answer for both would be wrong for one of them, so each colour is a group of its own, with its own question
// (page-model.ts). Two shades of one colour, or two greens, are one pen, and a pale tint draws no network. From three
// colours on, the layer holds symbols and blocks, or tells sizes: it stays whole. So does one a member, or a card, already
// named as a whole: what was said holds.

/** What the second colour of a layer draws at least, in points, over what the first one draws, and over what the sheet does. */
const SECOND_MIN_PT = 57, SECOND_SHARE = 0.1, SECOND_SHEET_SHARE = 0.001;

/** The two colours of a layer, the one that draws most first. */
type Tints = readonly [first: string, second: string];
export type LayerTints = ReadonlyMap<string, Tints>;

/** Which of the two colours of its layer a stroke goes with, if it has two: the one its pen is a shade of. Black and greys go with the first. */
export function tintOf({ layer, color }: Pick<VectorGroupKey, "layer" | "color">, tints: LayerTints): string | undefined {
  const pair = layer === null ? undefined : tints.get(layer);
  return pair && (isPen(color) && hueGap(color, pair[1]) < hueGap(color, pair[0]) ? pair[1] : pair[0]);
}

/** The visible layers whose name tells nothing and that draw in two frank colours, by id. `named`: the ids of the groups that have an answer. */
export function layerTints({ layers, groups, paths, points }: Pick<VectorPageExtraction, "layers" | "groups" | "paths" | "points">, named: ReadonlySet<string> = new Set()): LayerTints {
  const isWhole = (layer: string) => named.has(`oc:${layer}`) && ![...named].some((id) => id.startsWith(`oc:${layer}|`));
  const drawn = new Map(layers.flatMap(({ id, name, visible }) => (visible && classOfLayerName(name) === null && !isWhole(id) ? [[id, new Map<string, number>()] as const] : [])));
  const inks = groups.map(({ layer, color }) => (layer !== null && isPen(color) && !isPaleColor(color) ? drawn.get(layer) : undefined));
  if (inks.every((ink) => ink === undefined)) return new Map();
  const hidden = new Set(layers.flatMap(({ id, visible }) => (visible ? [] : [id])));
  const counts = groups.map(({ layer, color }) => !isNearWhite(color) && (layer === null || !hidden.has(layer)));
  let sheet = 0;
  for (const { group, start, count } of paths) {
    if (!counts[group]) continue;
    const { color } = groups[group], length = polylineLength(points, start, count);
    sheet += length;
    inks[group]?.set(color, (inks[group].get(color) ?? 0) + length);
  }
  return new Map([...drawn].flatMap(([layer, lengths]) => {
    const [[first, most] = ["", 0], ...others] = [...lengths].sort((left, right) => right[1] - left[1]);
    const apart = others.filter(([color, length]) => length >= Math.max(SECOND_MIN_PT, SECOND_SHARE * most, SECOND_SHEET_SHARE * sheet) && areFrankColors(color, first));
    return apart.length === 1 ? [[layer, [first, apart[0][0]]] as const] : [];
  }));
}
