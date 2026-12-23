import { levelHeight } from "../level-stack";
import { emptyRun, frenchMetres, runQuantities, type VerticalLevel } from "../vertical-register";
import { pointsToMetres } from "../vectors/geometry";
import { markRadiusPt, type LocatedPassage, type PassageChain } from "./chain-passages";
import { pageKey } from "./model";

/** The estimator's height of a level whose altitudes are not known. */
export const DEFAULT_LEVEL_HEIGHT_M = 3.5;
/** What the rubric shows beside such a height. */
export const DEFAULT_HEIGHT_NOTE = frenchMetres(DEFAULT_LEVEL_HEIGHT_M) + " m par niveau, par défaut";

/** A riser in one piece: from a level up to the floor of another one, null above the last level of the building. */
export type RiserRun = { bottom: VerticalLevel; top: VerticalLevel | null; typed_height_m: number | null };
/**
 * A riser: its first `crossed` circles cross their level from floor to ceiling, a last one may be where it arrives.
 * Nothing is crossed, and `runs` is empty, for a circle that keeps a single tag.
 */
export type RiserChain = PassageChain & { crossed: number; runs: RiserRun[]; doubt: string | null };

/**
 * The risers of the sheets, each level counted once. A level is crossed from floor to ceiling by a circle tagged above
 * and below, or by two circles side by side, one where the pipe arrives and one where it leaves. One tag is enough, to be
 * checked, when the same circle beyond that slab carries the tag that faces it. A circle left with a single tag is most
 * often the end of a pipe that turns in its level, over a fifth of its height: shown, never counted.
 */
export function chainRisers(
  passages: readonly LocatedPassage[],
  stack: readonly VerticalLevel[],
  denominator: number | null,
): RiserChain[] {
  const spot = markRadiusPt(denominator, true);
  // Two marks of a riser stay under the distance from which the rubric counts an offset.
  const shift = markRadiusPt(denominator) - spot;
  const gap = (a: LocatedPassage, b: LocatedPassage) =>
    Math.hypot(a.framePoint.x - b.framePoint.x, a.framePoint.y - b.framePoint.y);
  const nearest = (group: readonly LocatedPassage[], p: LocatedPassage, reach = spot) =>
    group
      .filter((q) => q.nature === p.nature && q.diameter === p.diameter && gap(p, q) <= reach)
      .sort((left, right) => gap(p, left) - gap(p, right))[0];
  const floors = new Map<number, LocatedPassage[]>();
  for (const p of passages) {
    const floor = floors.get(p.level.rank) ?? [];
    floors.set(p.level.rank, floor);
    // The strip two sheets of a level share draws the same riser twice, each with the tags it had room for: one by one,
    // and with the room their alignment may leave, so that no riser counts twice.
    const sheet = pageKey(p.calage);
    const twin = nearest(
      floor.filter((q) => pageKey(q.calage) !== sheet),
      p,
      shift,
    );
    const mates = twin && passages.filter((q) => q.level.rank === p.level.rank && pageKey(q.calage) === sheet);
    if (twin && nearest(mates!, twin, shift) === p) Object.assign(twin, { up: twin.up || p.up, down: twin.down || p.down, material: twin.material ?? p.material });
    else floor.push({ ...p });
  }
  // The circle where a pipe leaves its level, by the one where it arrives.
  const exits = new Map<LocatedPassage, LocatedPassage>();
  for (const floor of floors.values()) {
    const arrivals = floor.filter((p) => p.down && !p.up);
    const departures = floor.filter((p) => p.up && !p.down);
    for (const p of arrivals) {
      const exit = nearest(departures, p, shift);
      if (exit && nearest(arrivals, exit, shift) === p) exits.set(p, exit);
    }
  }
  const leaves = new Set(exits.values());
  // Without the scale of the frame, the writer accepts no distance between two levels: each stands alone.
  const beside = (p: LocatedPassage, by: 1 | -1) => {
    if (!denominator) return undefined;
    const found = nearest(floors.get(p.level.rank + by) ?? [], p);
    return found && nearest(floors.get(p.level.rank)!, found) === p ? found : undefined;
  };
  const above = (p: LocatedPassage) => beside(exits.get(p) ?? p, 1);
  const tagged = (p: LocatedPassage) => (p.up || exits.has(p)) && p.down;
  const crosses = (p: LocatedPassage) =>
    !leaves.has(p) && (tagged(p) || ((p.up || above(p)?.down) && (p.down || beside(p, -1)?.up)));
  // Cast iron that goes on in PVC is two risers for the rubric, as it is for two diameters.
  const sameMaterial = (members: readonly LocatedPassage[], next: LocatedPassage) =>
    !next.material || members.every(({ material }) => !material || material === next.material);
  const ordered = [...floors].sort(([left], [right]) => left - right).flatMap(([, floor]) => floor);
  const used = new Set<LocatedPassage>(leaves);
  const chain = (members: LocatedPassage[], crossed: number, doubt: string | null): RiserChain => {
    for (const p of members) used.add(p);
    return {
      passages: members.map((p) => (exits.has(p) ? { ...p, up: true } : p)),
      nature: members[0].nature,
      number: null,
      gaps: members.slice(1).map((p, i) => gap(members[i], p) * pointsToMetres(1, denominator!)),
      ambiguous: false,
      crossed,
      runs: riserRuns(members.slice(0, crossed), stack),
      doubt,
    };
  };
  const chains: RiserChain[] = [];
  for (const first of ordered) {
    if (used.has(first) || !crosses(first)) continue;
    const members = [first];
    let next = above(first);
    while (next && crosses(next) && sameMaterial(members, next)) {
      members.push(next);
      next = above(next);
    }
    const untold = members.filter((p) => !tagged(p)).map((p) => p.level.level);
    chains.push(
      // The circle of the level where the pipe arrives is the end of this riser, not another one.
      chain(
        next?.down && !crosses(next) ? [...members, next] : members,
        members.length,
        untold.length ? "étiquette manquante au " + untold.join(", ") : null,
      ),
    );
  }
  for (const p of ordered) if (!used.has(p)) chains.push(chain([p], 0, "une seule étiquette"));
  return chains;
}

/** What its tags say of it on the levels it crosses: the circle where it arrives may belong to the next one. */
export const riserSpec = ({ passages, crossed }: Pick<RiserChain, "passages" | "crossed">) => ({
  material: passages.slice(0, crossed || 1).find((p) => p.material)?.material ?? null,
  diameter: passages[0].diameter,
});

/**
 * The heights of the levels a riser crosses, from the bottom up, in as few pieces as they allow: from the altitudes of the
 * stack, over a level whose own is missing when the next one tells; else the default, level by level.
 */
export function riserRuns(members: readonly LocatedPassage[], stack: readonly VerticalLevel[]): RiserRun[] {
  const floor = ({ level }: LocatedPassage, above = 0) => stack.find((l) => l.building === level.building && l.rank === level.rank + above) ?? null;
  const runs: RiserRun[] = [];
  for (let i = 0; i < members.length; i += 1) {
    const bottom = floor(members[i]);
    if (!bottom) return [];
    const height = (p: LocatedPassage) => { const top = floor(p, 1); return top && levelHeight(top, bottom); };
    let next = i;
    while (!height(members[next]) && members[next + 1]?.level.rank === members[next].level.rank + 1) next += 1;
    const known = (height(members[next])?.value ?? 0) > 0;
    if (known) i = next;
    const top = floor(members[i], 1), last = runs.at(-1);
    // Above the last level no floor is named: apart, so that the rubric still counts the slabs crossed below.
    if (last && top && last.top?.id === bottom.id && known === (last.typed_height_m === null)) {
      last.top = top;
      if (last.typed_height_m !== null) last.typed_height_m += DEFAULT_LEVEL_HEIGHT_M;
    } else runs.push({ bottom, top, typed_height_m: known ? null : DEFAULT_LEVEL_HEIGHT_M });
  }
  return runs;
}

/** The metres of a riser, each tronçon rounded to the centimetre as the rubric counts it. */
export const riserMetres = (runs: readonly RiserRun[]) =>
  runs.reduce((cm, { bottom, top, typed_height_m }) => {
    const levels = new Map([bottom, top ?? bottom].map((level) => [level.id, level]));
    const run = { ...emptyRun({ level_id: bottom.id, label: null }), top: { level_id: top?.id ?? null, label: null }, typed_height_m };
    return cm + runQuantities(run, levels).length_cm!;
  }, 0) / 100;

/** Where they come from. */
export function heightSource(runs: readonly RiserRun[]) {
  const typed = runs.filter((run) => run.typed_height_m !== null).length;
  if (!typed) return "altitudes des niveaux";
  return typed === runs.length ? DEFAULT_HEIGHT_NOTE : `altitudes et ${frenchMetres(DEFAULT_LEVEL_HEIGHT_M)} m par défaut`;
}
