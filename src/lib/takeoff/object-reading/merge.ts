import { pointsToMetres, type Point } from "@/lib/takeoff/vectors/geometry";
import { byText } from "@/lib/text/compare";
import type { TileReading } from "./answer";
import { pointOnPage, type NormalBox, type PageSize } from "./grid";

/**
 * The objects of a sheet from the answers of its zones. Everything is judged in real metres on the page. Two points of
 * one zone are never one object: a hot and a cold valve stand side by side. The distances were checked on 7 sheets read
 * twice: the same object given by two zones stood 1 to 10 cm apart, two real valves on either side of a border 18 cm.
 */
export const OBJECT_MERGE = {
  /** A point this far outside its frame may be a centre badly placed: a question. Further, it is another zone's. */
  outsideM: 0.1,
  /**
   * Two zones' points of one kind this close are the same object, seen from both sides of their border. The limit of the
   * method: two real valves closer than this, one on each side, count as one and nobody is asked. `dropped.duplicates`
   * says how many points were left out that way.
   */
  sameObjectM: 0.12,
  /** Up to there they may be: both are kept and the less sure one is asked. */
  maybeSameObjectM: 0.25,
  /** Two kinds this close: one object may have two names. */
  otherKindM: 0.1,
  /** Under this confidence an object is a question. */
  sureConfidence: 0.5,
  /** A find this close to a mark the item already has, kept or refused, is that mark. */
  knownMarkM: 0.3,
} as const;

/** Kinds drawn one on the other: both are real, nobody is asked. A small stop valve is drawn on the appliance it feeds. */
const STACKED: ReadonlyArray<readonly [under: string, over: string]> = [
  ["chauffe-eau", "evier"], ["chauffe-eau", "lavabo"],
  ...["wc", "urinoir", "lavabo", "evier", "douche"].map((appliance) => [appliance, "petit-robinet-arret"] as const),
];
const stacked = (a: string, b: string) => STACKED.some(([under, over]) => (a === under && b === over) || (b === under && a === over));

/** Why an object is asked and not proposed. */
export type ObjectDoubt = "confidence" | "outside_frame" | "same_object" | "other_kind";
/** `point`: on the displayed page, 0..1. `tile` and `rank` name the answer it comes from. */
export type FoundObject = { kind: string; point: Point; confidence: number; doubt: ObjectDoubt | null; tile: number; rank: number };
export type MergedObjects = {
  objects: FoundObject[];
  /** Points left out: of another zone, or already given by a neighbour. */
  dropped: { outside: number; duplicates: number };
};

/** `edge`: just outside the frame of its zone. */
type Placed = FoundObject & { denominator: number; edge: boolean };

/** Real metres between two points of the page; null between two scales, whose parts of the sheet never touch. */
function metresBetween(left: Pick<Placed, "point" | "denominator">, right: Pick<Placed, "point" | "denominator">, page: PageSize) {
  if (left.denominator !== right.denominator) return null;
  return pointsToMetres(Math.hypot((left.point.x - right.point.x) * page.width, (left.point.y - right.point.y) * page.height), left.denominator);
}

function metresOutside(point: Point, [x0, y0, x1, y1]: NormalBox, page: PageSize, denominator: number) {
  const over = (value: number, from: number, to: number) => Math.max(from - value, value - to, 0);
  return pointsToMetres(Math.hypot(over(point.x, x0, x1) * page.width, over(point.y, y0, y1) * page.height), denominator);
}

/** The pairs within reach, the nearest first, each side used once. */
function nearestPairs<L, R>(left: readonly L[], right: readonly R[], reach: number, metres: (left: L, right: R) => number | null) {
  const near = left.flatMap((a, i) => right.flatMap((b, j) => {
    const apart = metres(a, b);
    return apart !== null && apart < reach ? [{ i, j, apart }] : [];
  })).sort((a, b) => a.apart - b.apart || a.i - b.i || a.j - b.j);
  const usedLeft = new Set<number>(), usedRight = new Set<number>();
  return near.filter(({ i, j }) => {
    if (usedLeft.has(i) || usedRight.has(j)) return false;
    usedLeft.add(i);
    usedRight.add(j);
    return true;
  });
}

const surest = (a: Placed, b: Placed) => b.confidence - a.confidence || a.tile - b.tile || a.rank - b.rank;

/** A zone says best what lies in its own frame. */
const bestPlaced = (a: Placed, b: Placed) => Number(a.edge) - Number(b.edge) || surest(a, b);

export function mergeTiles(readings: readonly TileReading[], page: PageSize, sureConfidence: number = OBJECT_MERGE.sureConfidence): MergedObjects {
  let outside = 0, duplicates = 0;
  // Zone after zone, whatever the order the answers came in: the points compared first decide for the next ones.
  const zones = readings.toSorted((a, b) => a.tile - b.tile).map(({ tile, frame, framePx, denominator, points }) => points.flatMap(({ kind, x, y, confidence, rank, uncounted }): Placed[] => {
    const point = pointOnPage({ x, y }, framePx, frame);
    const over = metresOutside(point, frame, page, denominator);
    if (over > OBJECT_MERGE.outsideM) {
      outside += 1;
      return [];
    }
    // A point just outside is its neighbour's object: asked, unless the neighbour gives it too.
    const edge = over > 0;
    return [{ kind, point, confidence, tile, rank, denominator, edge, doubt: uncounted || confidence < sureConfidence ? "confidence" : edge ? "outside_frame" : null }];
  }));

  // One object seen by several zones: the best placed point stays. A zone's points are compared together with the
  // objects of the zones before it, one to one: they stand for as many objects as the zone saw.
  const kept: Placed[] = [];
  for (const kind of [...new Set(zones.flat().map((object) => object.kind))].sort(byText)) {
    const objects: Placed[] = [];
    for (const zone of zones) {
      const own = zone.filter((object) => object.kind === kind);
      const given = new Set<Placed>();
      for (const { i, j, apart } of nearestPairs(objects, own, OBJECT_MERGE.maybeSameObjectM, (a, b) => metresBetween(a, b, page))) {
        const [first, second] = [objects[i], own[j]].sort(bestPlaced);
        if (apart < OBJECT_MERGE.sameObjectM) {
          // What was asked of the point left out is still to be asked of the one that stands for it.
          if (second.doubt === "same_object") first.doubt ??= second.doubt;
          objects[i] = first;
          given.add(own[j]);
          duplicates += 1;
        } else second.doubt ??= "same_object";
      }
      objects.push(...own.filter((object) => !given.has(object)));
    }
    kept.push(...objects);
  }
  // Two names for one place: the less sure one is asked.
  kept.sort(surest);
  for (const [index, object] of kept.entries()) {
    if (object.doubt === null && kept.slice(0, index).some((other) => other.kind !== object.kind && !stacked(other.kind, object.kind)
      && (metresBetween(other, object, page) ?? Infinity) < OBJECT_MERGE.otherKindM)) object.doubt = "other_kind";
  }
  return {
    objects: kept.map(({ kind, point, confidence, doubt, tile, rank }) => ({ kind, point, confidence, doubt, tile, rank }))
      .sort((a, b) => a.tile - b.tile || a.rank - b.rank),
    dropped: { outside, duplicates },
  };
}

/** A find with the scale of its zone. */
export type ScaledObject = FoundObject & { denominator: number };
/** A mark in any state, at every place it was seen. `kinds`: it stands for the finds of those kinds only; null: of any kind. */
export type KnownMark = { kinds: readonly string[] | null; places: readonly Point[] };
/** What may be an object already known: a find where it was seen, or a mark that would come to the item, at every place it was seen. */
export type SoughtObject = { kind: string; denominator: number; point: Point; places?: readonly Point[] };

/**
 * The mark that stands for each object, by their places in the lists; none: not in the map. One mark stands for one object
 * at most, and as many objects as possible get theirs: between two valves side by side, taking the nearest first would
 * leave one out that a mark can stand for. The one left out is then the farthest: never the find a mark comes from, in
 * favour of its neighbour.
 */
export function marksOf(objects: readonly SoughtObject[], marks: readonly KnownMark[], page: PageSize): Map<number, number> {
  const near = objects.map(({ kind, denominator, point, places: seen = [point] }) => marks.flatMap(({ kinds, places }, j) => {
    if (kinds !== null && !kinds.includes(kind)) return [];
    const apart = Math.min(...seen.flatMap((a) => places.map((b) => metresBetween({ point: a, denominator }, { point: b, denominator }, page) ?? Infinity)));
    return apart < OBJECT_MERGE.knownMarkM ? [{ j, apart }] : [];
  }).sort((a, b) => a.apart - b.apart));
  const findOf = new Map<number, number>();
  // A find takes a free mark, or one whose own find can take another.
  const take = (i: number, tried: Set<number>): boolean => near[i].some(({ j }) => {
    if (tried.has(j)) return false;
    tried.add(j);
    const holder = findOf.get(j);
    if (holder !== undefined && !take(holder, tried)) return false;
    findOf.set(j, i);
    return true;
  });
  const first = (i: number) => near[i][0]?.apart ?? Infinity;
  for (const i of [...objects.keys()].filter((one) => near[one].length > 0).sort((a, b) => first(a) - first(b))) take(i, new Set());
  return new Map([...findOf].map(([j, i]) => [i, j]));
}

/** The finds an item does not know yet. `marks` are those it has in any state: an object the person refused does not come back. */
export function newObjects<Find extends SoughtObject>(objects: readonly Find[], marks: readonly KnownMark[], page: PageSize): Find[] {
  const known = marksOf(objects, marks, page);
  return objects.filter((_, i) => !known.has(i));
}
