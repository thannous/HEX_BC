import { pointsToMetres, type Point } from "@/lib/takeoff/vectors/geometry";
import { byText } from "@/lib/text/compare";
import type { TileReading } from "./answer";
import { pointOnPage, type NormalBox, type PageSize } from "./grid";

/**
 * The objects of a sheet from the answers of its zones. Everything is judged in real metres on the page. Two points of
 * one zone are never one object: a hot and a cold valve stand side by side. The distances were checked on 7 sheets read
 * twice: the same object given by two zones stood 1 to 10 cm apart, two real valves on either side of a border 19 cm.
 */
export const OBJECT_MERGE = {
  /** A point this far outside its frame may be a centre badly placed: a question. Further, it is another zone's. */
  outsideM: 0.1,
  /** Two zones' points of one kind this close are the same object, seen from both sides of their border. */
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

/** Kinds drawn one under the other: both are real, nobody is asked. */
const STACKED: ReadonlyArray<readonly [under: string, over: string]> = [["chauffe-eau", "evier"], ["chauffe-eau", "lavabo"]];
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

type Placed = FoundObject & { denominator: number };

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

export function mergeTiles(readings: readonly TileReading[], page: PageSize, sureConfidence: number = OBJECT_MERGE.sureConfidence): MergedObjects {
  const inside: Placed[] = [], edge: Placed[] = [];
  let outside = 0, duplicates = 0;
  for (const { tile, frame, framePx, denominator, points } of readings) {
    for (const { kind, x, y, confidence, rank } of points) {
      const point = pointOnPage({ x, y }, framePx, frame);
      const over = metresOutside(point, frame, page, denominator);
      if (over > OBJECT_MERGE.outsideM) outside += 1;
      else (over > 0 ? edge : inside).push({ kind, point, confidence, tile, rank, denominator, doubt: confidence < sureConfidence ? "confidence" : null });
    }
  }

  // One object seen by two zones: the surer point stays. Zone by zone, so that one point stands for one other at most.
  const kept: Placed[] = [];
  for (const kind of [...new Set(inside.map((object) => object.kind))].sort(byText)) {
    const objects: Placed[] = [];
    for (const tile of new Set(inside.map((object) => object.tile))) {
      const own = inside.filter((object) => object.kind === kind && object.tile === tile);
      const given = new Set<Placed>();
      for (const { i, j, apart } of nearestPairs(objects, own, OBJECT_MERGE.maybeSameObjectM, (a, b) => metresBetween(a, b, page))) {
        const [first, second] = [objects[i], own[j]].sort(surest);
        if (apart < OBJECT_MERGE.sameObjectM) {
          objects[i] = first;
          given.add(own[j]);
          duplicates += 1;
        } else second.doubt ??= "same_object";
      }
      objects.push(...own.filter((object) => !given.has(object)));
    }
    kept.push(...objects);
  }
  // A point just outside its frame is its neighbour's object, unless the neighbour did not see it.
  for (const object of edge.sort(surest)) {
    const seen = kept.some((other) => other.kind === object.kind && other.tile !== object.tile
      && (metresBetween(other, object, page) ?? Infinity) < OBJECT_MERGE.sameObjectM);
    if (seen) duplicates += 1;
    else kept.push({ ...object, doubt: object.doubt ?? "outside_frame" });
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

/**
 * The finds an item does not know yet. `marks` are those it has in any state, refused ones included: an object the
 * person refused does not come back. One mark stands for one find at most.
 */
export function newObjects(objects: readonly FoundObject[], marks: ReadonlyArray<{ kind: string; point: Point }>, page: PageSize, denominator: number) {
  const pairs = nearestPairs(objects, marks, OBJECT_MERGE.knownMarkM, (object, mark) =>
    (object.kind === mark.kind ? metresBetween({ ...object, denominator }, { ...mark, denominator }, page) : null));
  const known = new Set(pairs.map(({ i }) => i));
  return objects.filter((_, index) => !known.has(index));
}
