import { z } from "zod";
import { ORGAN_CODES, type OrganCode } from "../keys";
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
export type LegendExamples = z.infer<typeof legendSymbolExamplesSchema>;
export const INTERACTING_FILL_CONTOURS = "interacting_fill_contours";

export function excludeFilledPaths(extraction: VectorPageExtraction): VectorPageExtraction {
  const groupIndices = new Map<number, number>();
  const groups = extraction.groups.filter((group, index) => {
    if (group.fill) return false;
    groupIndices.set(index, groupIndices.size);
    return true;
  });
  const paths = extraction.paths.flatMap((path) => {
    const group = groupIndices.get(path.group);
    return group === undefined ? [] : [{ ...path, group }];
  });
  return { ...extraction, groups, paths };
}

const boxOf = ([x0, y0, x1, y1]: [number, number, number, number]): Box => ({ x0, y0, x1, y1 });

export function countLegendSymbols(page: VectorPageExtraction, examples: LegendExamples) {
  const index = indexSymbolPage(page);
  const seeds = ORGAN_CODES.flatMap((organ) => {
    const bounds = examples.legend_boxes[organ];
    return bounds ? [{ organ, box: boxOf(bounds) }] : [];
  });
  const excluded = [...seeds.map(({ box }) => box), ...(examples.legend_regions ?? []).map(boxOf)];
  const found: Array<{ organ: OrganCode; x: number; y: number; pathIds: number[]; ambiguousFill: boolean }> = [];
  const undecodable: string[] = [];
  for (const { organ, box } of seeds) {
    const paths = index.inside(box);
    const groups = paths.length <= 256 ? paths.map((id) => page.groups[page.paths[id].group]) : [];
    if (!paths.length || paths.length > 256 || groups.some((group) => group.ambiguousFill)
      || groups.every((group) => group.knockout || isNearWhite(group.color))) {
      undecodable.push(organ);
      continue;
    }
    for (const point of index.match(paths, { onePerPathSet: true })) {
      const pathIds = point.pathIds ?? [];
      if (!excluded.some((region) => boxContains(region, point))) {
        const ambiguousFill = pathIds.some((id) => page.groups[page.paths[id].group].ambiguousFill);
        found.push({ organ, x: point.x, y: point.y, pathIds, ambiguousFill });
      }
    }
  }
  const byPath = new Map<number, number[]>();
  for (const [index, point] of found.entries()) {
    for (const id of point.pathIds) {
      const matches = byPath.get(id) ?? [];
      matches.push(index);
      byPath.set(id, matches);
    }
  }
  const spatial = new SegmentIndex(found.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), page.width);
  const ambiguities: Array<{ x: number; y: number; candidates: string[]; reason?: typeof INTERACTING_FILL_CONTOURS }> = [];
  const accepted: typeof found = [];
  const visited = new Set<number>();
  for (const [position, point] of found.entries()) {
    if (visited.has(position)) continue;
    const pending = [position];
    const candidates = new Set<string>();
    visited.add(position);
    for (let cursor = 0; cursor < pending.length; cursor += 1) {
      const current = found[pending[cursor]];
      candidates.add(current.organ);
      const nearby = spatial.near(current, 0.75).filter((neighbor) =>
        Math.hypot(current.x - found[neighbor].x, current.y - found[neighbor].y) < 0.75);
      for (const id of current.pathIds) {
        nearby.push(...(byPath.get(id) ?? []));
        byPath.delete(id);
      }
      for (const neighbor of nearby) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        pending.push(neighbor);
      }
    }
    const ambiguousFill = pending.some((index) => found[index].ambiguousFill);
    if (candidates.size > 1 || ambiguousFill) {
      const x = pending.reduce((total, index) => total + found[index].x, 0) / pending.length;
      const y = pending.reduce((total, index) => total + found[index].y, 0) / pending.length;
      ambiguities.push({ x, y, candidates: [...candidates].sort(), ...(ambiguousFill ? { reason: INTERACTING_FILL_CONTOURS } : {}) });
    } else {
      accepted.push(point);
    }
  }
  const counts: Partial<Record<OrganCode, number>> = Object.fromEntries(
    seeds.map(({ organ }) => [organ, accepted.filter((pin) => pin.organ === organ).length]),
  );
  return { page: page.page, counts, proposals: accepted.map(({ organ, x, y }) => ({ organ, x, y })), ambiguities, undecodable };
}
