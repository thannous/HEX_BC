import { pointsToMetres } from "../vectors/geometry";
import type { Passage } from "./detection-model";
import type { Level, Calage } from "./model";

export const STRAIGHT_LIMIT_M = 0.5;
export const OFFSET_LIMIT_M = 3;
// Keep the SQL writer's same_passage_radius_pt and tight_passage_radius_pt in sync.
export function markRadiusPt(denominator: number | null, tight = false) {
  return denominator ? (tight ? 0.06 : STRAIGHT_LIMIT_M) / pointsToMetres(1, denominator) : tight ? 1 : 6;
}
export type LocatedPassage = Passage & { level: Level; calage: Calage };
export type PassageChain = {
  passages: LocatedPassage[];
  nature: string;
  number: string | null;
  gaps: number[];
  ambiguous: boolean;
};

/** Both ends must have a unique eligible neighbour. A missing floor breaks the chain. */
export function chainPassages(passages: LocatedPassage[], denominator: number | null): PassageChain[] {
  const chains: PassageChain[] = [];
  const levels = new Map<number, LocatedPassage[]>();
  for (const p of passages) {
    const group = levels.get(p.level.rank) ?? [];
    group.push(p);
    levels.set(p.level.rank, group);
  }
  for (const [rank, group] of [...levels].sort(([a], [b]) => a - b)) {
    const previous = chains.filter((c) => c.passages.at(-1)?.level.rank === rank - 1);
    const matches = group.map((p) =>
      previous.flatMap((c) => {
        const last = c.passages.at(-1)!;
        if (
          !denominator ||
          p.nature === "?" ||
          c.nature !== p.nature ||
          last.level.building !== p.level.building ||
          (c.number && p.number && c.number !== p.number)
        )
          return [];
        const gap =
          Math.hypot(last.framePoint.x - p.framePoint.x, last.framePoint.y - p.framePoint.y) *
          pointsToMetres(1, denominator);
        return gap <= STRAIGHT_LIMIT_M || (gap <= OFFSET_LIMIT_M && !!last.number && last.number === p.number)
          ? [{ chain: c, gap }]
          : [];
      }),
    );
    const counts = new Map<PassageChain, number>();
    for (const edges of matches) for (const { chain } of edges) counts.set(chain, (counts.get(chain) ?? 0) + 1);
    group.forEach((p, i) => {
      const edges = matches[i];
      if (edges.length === 1 && counts.get(edges[0].chain) === 1) {
        const { chain, gap } = edges[0];
        chain.passages.push(p);
        chain.gaps.push(gap);
        chain.number ??= p.number;
      } else {
        for (const { chain } of edges) chain.ambiguous = true;
        chains.push({
          passages: [p],
          nature: p.nature,
          number: p.number,
          gaps: [],
          ambiguous: edges.length > 0,
        });
      }
    });
  }
  return chains;
}
