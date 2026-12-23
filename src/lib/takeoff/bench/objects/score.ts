import { matchWithin } from "@/lib/takeoff/bench/count-pins/score";
import type { ObjectTruthFile } from "@/lib/takeoff/bench/schemas";
import type { NormalBox, PageSize } from "@/lib/takeoff/object-reading/grid";
import type { FoundObject } from "@/lib/takeoff/object-reading/merge";
import { MM_PER_POINT, pointInRing } from "@/lib/takeoff/vectors/geometry";
import { byText } from "@/lib/text/compare";

// The objects read on a sheet against its reference, by position: one to one, kind by kind, over the whole sheet. A
// right total never counts as a success. « Alone »: what the reading proposes without a question. « Asked »: the same
// once the person has answered yes to every question that names a real object.

export type ObjectCounts = {
  real: number;
  found_alone: number; found_asked: number;
  /** Proposed where there is nothing of this kind; `false_asked` counts the questions too: how many end in « no ». */
  false_alone: number; false_asked: number;
  questions: number;
  missed: number;
  /** Of the missed ones, those whose zone was not read: the person knows it. */
  missed_unread: number;
  /** Answers on something arguable, neither found nor false. */
  neutral: number;
};
export type ObjectDetail = { type: "missed" | "false"; kind: string; point: [number, number]; asked: boolean; confidence: number | null; tile: number | null };

type Truth = Pick<ObjectTruthFile, "document" | "page" | "kinds" | "objects" | "neutral" | "book" | "zone">;
type Pt = readonly [number, number];

export const emptyCounts = (): ObjectCounts => ({ real: 0, found_alone: 0, found_asked: 0, false_alone: 0, false_asked: 0, questions: 0, missed: 0, missed_unread: 0, neutral: 0 });

export function sumCounts(counts: readonly ObjectCounts[]) {
  const total = emptyCounts();
  for (const one of counts) for (const key of Object.keys(total) as Array<keyof ObjectCounts>) total[key] += one[key];
  return total;
}

const inBox = ([x, y]: Pt, [x0, y0, x1, y1]: NormalBox) => x >= x0 && x <= x1 && y >= y0 && y <= y1;

export function scoreObjects(input: { truth: Truth; objects: readonly FoundObject[]; page: PageSize; denominator: number; unread: readonly NormalBox[] }) {
  const { truth, page, denominator } = input;
  const pointsPerMetre = 1000 / (MM_PER_POINT * denominator);
  const ring = truth.zone?.flat();
  const counted = ([x, y]: Pt) => !ring || pointInRing({ x, y }, ring, 0, ring.length / 2);
  // An object framed as an example on this very page was given to the reader.
  const given = truth.book.filter((example) => example.document === truth.document && example.page === truth.page);
  const isGiven = (kind: string, point: Pt) => given.some((example) => example.kind === kind && inBox(point, example.box));
  const real = truth.objects.filter(({ point, kind }) => counted(point) && !isGiven(kind, point));
  const read = input.objects.map((object) => ({ ...object, at: [object.point.x * page.width, object.point.y * page.height] as const }))
    .filter(({ kind, at }) => counted(at) && !isGiven(kind, at));
  type Real = (typeof real)[number];
  type Read = (typeof read)[number];

  /** How far a point is from an object, as a share of what this object tolerates; null beyond. */
  const reach = (object: Real, { at }: Read) => {
    const share = Math.hypot(object.point[0] - at[0], object.point[1] - at[1]) / ((object.tolerance_m ?? truth.kinds[object.kind].tolerance_m) * pointsPerMetre);
    return share <= 1 ? share : null;
  };
  const pair = (objects: readonly Real[], points: readonly Read[]) => matchWithin(objects.length, points.length, (i, j) => reach(objects[i], points[j]));

  function judge(objects: readonly Real[], points: readonly Read[]) {
    const drawn = objects.filter((object) => object.drawn === "yes"), unsure = objects.filter((object) => object.drawn === "unsure");
    const found = pair(drawn, points);
    const used = new Set(found.map(([, j]) => j));
    const rest = points.filter((_, j) => !used.has(j));
    const arguable = new Set(pair(unsure, rest).map(([, j]) => j));
    const wrong = rest.filter((point, j) => !arguable.has(j)
      && !truth.neutral.some(({ kinds, box }) => kinds.includes(point.kind) && inBox(point.at, box))
      && !real.some((object) => object.also?.includes(point.kind) && reach(object, point) !== null));
    const matched = new Set(found.map(([i]) => i));
    return { found: found.length, wrong, neutral: rest.length - wrong.length, missed: drawn.filter((_, i) => !matched.has(i)) };
  }

  const kinds: Record<string, ObjectCounts> = {};
  const details: ObjectDetail[] = [];
  for (const kind of [...new Set([...Object.keys(truth.kinds), ...read.map((object) => object.kind)])].sort(byText)) {
    const objects = real.filter((object) => object.kind === kind), points = read.filter((object) => object.kind === kind);
    const alone = judge(objects, points.filter((point) => point.doubt === null)), asked = judge(objects, points);
    const lost = asked.missed.filter(({ point: [x, y] }) => input.unread.some((frame) => inBox([x / page.width, y / page.height], frame)));
    kinds[kind] = {
      real: objects.filter((object) => object.drawn === "yes").length,
      found_alone: alone.found, found_asked: asked.found, false_alone: alone.wrong.length, false_asked: asked.wrong.length,
      questions: points.filter((point) => point.doubt !== null).length, missed: asked.missed.length, missed_unread: lost.length, neutral: asked.neutral,
    };
    details.push(
      ...asked.missed.map(({ point }) => ({ type: "missed" as const, kind, point, asked: false, confidence: null, tile: null })),
      ...asked.wrong.map(({ at, doubt, confidence, tile }) => ({ type: "false" as const, kind, point: [at[0], at[1]] as [number, number], asked: doubt !== null, confidence, tile })),
    );
  }
  return { kinds, total: sumCounts(Object.values(kinds)), details };
}
