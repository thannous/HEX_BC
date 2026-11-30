import { z } from "zod";
import { ORGAN_CODES } from "../keys";
import { isNearWhite } from "../../vectors/colors";
import { boxContains, SegmentIndex, type Box } from "../../vectors/geometry";
import type { VectorPageExtraction } from "../../vectors/extraction";
import { indexSymbolPage } from "./symbols";

const coordinates = z.tuple([z.number(), z.number(), z.number(), z.number()])
  .refine(([x0, y0, x1, y1]) => x0 < x1 && y0 < y1, "A rectangle needs a positive width and height");
export const legendSymbolExamplesSchema = z.strictObject({
  page: z.number().int().positive(),
  legend_boxes: z.partialRecord(z.enum(ORGAN_CODES), coordinates),
  legend_regions: z.array(coordinates).optional(),
});
type LegendExamples = z.infer<typeof legendSymbolExamplesSchema>;

const boxOf = ([x0, y0, x1, y1]: [number, number, number, number]): Box => ({ x0, y0, x1, y1 });

export function countLegendSymbols(page: VectorPageExtraction, examples: LegendExamples) {
  const index = indexSymbolPage(page);
  const seeds = Object.entries(examples.legend_boxes).map(([organ, bounds]) => ({ organ, box: boxOf(bounds) }));
  const excluded = [...seeds.map(({ box }) => box), ...(examples.legend_regions ?? []).map(boxOf)];
  const found: Array<{ organ: string; x: number; y: number }> = [];
  const undecodable: string[] = [];
  for (const { organ, box } of seeds) {
    const paths = index.inside(box);
    if (!paths.length || paths.length > 256 || paths.every((id) => isNearWhite(page.groups[page.paths[id].group].color))) {
      undecodable.push(organ);
      continue;
    }
    for (const point of index.match(paths)) {
      if (!excluded.some((region) => boxContains(region, point))) found.push({ organ, x: point.x, y: point.y });
    }
  }
  const spatial = new SegmentIndex(found.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), page.width);
  const ambiguities: Array<{ x: number; y: number; candidates: string[] }> = [];
  const accepted = found.filter((point, position) => {
    const nearby = spatial.near(point, 0.75).filter((index) =>
      Math.hypot(point.x - found[index].x, point.y - found[index].y) < 0.75);
    const candidates = [...new Set(nearby.map((index) => found[index].organ))];
    const first = Math.min(...nearby);
    if (candidates.length > 1) {
      if (first === position) ambiguities.push({ x: point.x, y: point.y, candidates });
      return false;
    }
    return first === position;
  });
  const counts = Object.fromEntries(seeds.map(({ organ }) => [organ, accepted.filter((pin) => pin.organ === organ).length]));
  return { page: page.page, counts, proposals: accepted, ambiguities, undecodable };
}
