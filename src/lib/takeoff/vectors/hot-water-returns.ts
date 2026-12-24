import type { GroupClass } from "@/lib/takeoff/vectors/classify";
import { isGrey, isNearWhite } from "@/lib/takeoff/vectors/colors";
import { twinStretches } from "@/lib/takeoff/vectors/doubts";
import { segmentLength } from "@/lib/takeoff/vectors/geometry";
import { isTintOrShade } from "@/lib/takeoff/vectors/legend";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { covered } from "@/lib/takeoff/vectors/pipe-edges";

// The return of the hot water runs beside its supply and is often drawn in the same layer, which only names the hot water: a
// second colour tells them apart, in each layer by itself. A second colour that runs beside nothing is another branch of the
// hot water, three colours or more tell sizes, and one colour in two shades is one pipe.

/** The styles of each layer a name alone gives to the hot water, drawn in two colours: those of the one that draws most, and of the other. None where the sheet draws the return in a pen of its own. */
function hotWaterColours(model: PageModel, classes: readonly GroupClass[]): Array<{ first: Set<number>; second: Set<number> }> {
  if (classes.some(({ class: network }) => network === "RECS")) return [];
  const { groups } = model.extraction, at = readStrokes(model), layers = new Map<number, Map<string, number>>();
  model.segmentStyle.forEach((style, id) => {
    const group = model.segmentGroup[id], { layer, color } = groups[style], { class: network, source } = classes[group];
    if (layer === null || network !== "ECS" || source !== "keyword" || isGrey(color) || isNearWhite(color)) return;
    const lengths = layers.get(group) ?? new Map<string, number>();
    layers.set(group, lengths.set(color, (lengths.get(color) ?? 0) + segmentLength(at(id))));
  });
  return [...layers].flatMap(([group, lengths]) => {
    const [least, most] = [...lengths].sort((left, right) => left[1] - right[1]).map(([color]) => color);
    if (lengths.size !== 2 || isTintOrShade(least, most) || isTintOrShade(most, least)) return [];
    const drawnIn = (colour: string) => new Set(groups.flatMap(({ color }, style) => (model.groupOf[style] === group && color === colour ? [style] : [])));
    return [{ first: drawnIn(most), second: drawnIn(least) }];
  });
}

/** The runs that may be the return of the hot water, by index: those of a second colour that runs beside the first of its layer for most of its length, and that no label gives to the hot water. */
export function hotWaterReturns(model: PageModel, classes: readonly GroupClass[], runs: ReadonlyArray<{ styles: readonly number[] }>, read: readonly NetworkRun[], named: (id: number) => boolean): number[] {
  return hotWaterColours(model, classes).flatMap(({ first, second }) => {
    const hot = [...read.keys()].filter((id) => read[id].network === "ECS"), returns = hot.filter((id) => runs[id].styles.every((style) => second.has(style)));
    const one = hot.filter((id) => runs[id].styles.some((style) => first.has(style))).map((id) => read[id]), other = returns.map((id) => read[id]);
    // Its supply is cut in pieces where the size changes, and may run on both sides of it.
    const beside = other.reduce((sum, run) => sum + Math.min(run.length_pt, covered(twinStretches(run, one))), 0), length = other.reduce((sum, run) => sum + run.length_pt, 0);
    return beside > length / 2 && !returns.some(named) ? returns : [];
  });
}
