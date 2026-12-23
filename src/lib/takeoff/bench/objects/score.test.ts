import { describe, expect, it } from "vitest";

import { scoreObjects } from "./score";
import type { ObjectTruthFile } from "@/lib/takeoff/bench/schemas";
import type { FoundObject, ObjectDoubt } from "@/lib/takeoff/object-reading/merge";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

// The score of the objects read. Ways it could flatter or punish a reading:
// - a right total with the objects elsewhere; one point counted for two objects;
// - an object the reference is not sure of, or a place nobody can judge, counted as found or as false;
// - an object under a name the reference admits counted false, or found twice over;
// - what lies outside the surveyed part, or was shown to the model as an example, scored like the rest;
// - a missed object of an unread zone said as if the model had not seen it.

/** Positions in metres on a page of 40 by 20 at 1:50. */
const POINTS = 1000 / 50 / MM_PER_POINT;
const page = { width: 40 * POINTS, height: 20 * POINTS };
const at = (x: number, y: number): [number, number] => [x * POINTS, y * POINTS];
const box = (x0: number, y0: number, x1: number, y1: number): [number, number, number, number] => [x0 * POINTS, y0 * POINTS, x1 * POINTS, y1 * POINTS];
const KIND = { counts: "un par objet", excludes: "", tolerance_m: 0.3 };
const truthOf = (part: Partial<ObjectTruthFile>): ObjectTruthFile => ({
  schema_version: 1, document: "fictif", sha256: "a".repeat(64), page: 1, scale: "1/50", method: "Fictif.",
  kinds: { wc: { label: "WC", ...KIND }, lavabo: { label: "Lavabo", ...KIND } }, objects: [], neutral: [], book: [], masks: [], ...part,
});
const found = (kind: string, x: number, y: number, doubt: ObjectDoubt | null = null): FoundObject => ({ kind, point: { x: x / 40, y: y / 20 }, confidence: doubt ? 0.3 : 0.9, doubt, tile: 0, rank: 0 });
const score = (truth: Partial<ObjectTruthFile>, objects: FoundObject[], unread: Array<[number, number, number, number]> = []) => {
  const { kinds, total, details } = scoreObjects({ truth: truthOf(truth), objects, page, denominator: 50, unread });
  return { kinds, total, details };
};
const wc = (x: number, y: number, more: Partial<ObjectTruthFile["objects"][number]> = {}) => ({ kind: "wc", point: at(x, y), drawn: "yes" as const, ...more });

describe("the score of a sheet", () => {
  it("matches by position, one to one, within what each object tolerates", () => {
    expect(score({ objects: [wc(2, 2), wc(8, 2)] }, [found("wc", 4, 2), found("wc", 10, 2)]).total).toMatchObject({ real: 2, found_alone: 0, false_alone: 2, missed: 2 });
    expect(score({ objects: [wc(2, 2), wc(2.2, 2)] }, [found("wc", 2.1, 2)]).total).toMatchObject({ found_alone: 1, missed: 1 });
    // The nearest pair is not always the right one: both objects are found.
    expect(score({ objects: [wc(2, 2), wc(2.25, 2)] }, [found("wc", 2.05, 2), found("wc", 1.8, 2)]).total).toMatchObject({ found_alone: 2, false_alone: 0 });
    expect(score({ objects: [wc(2, 2, { tolerance_m: 0.1 })] }, [found("wc", 2.2, 2)]).total).toMatchObject({ found_alone: 0, false_alone: 1 });
    expect(score({ objects: [wc(2, 2)] }, [found("lavabo", 2, 2)]).total).toMatchObject({ found_alone: 0, false_alone: 1, missed: 1 });
  });

  it("separates what the reading proposes from what it asks", () => {
    const { total, details } = score({ objects: [wc(2, 2), wc(8, 2)] }, [found("wc", 2, 2), found("wc", 8, 2, "confidence"), found("wc", 14, 2, "same_object")]);
    expect(total).toMatchObject({ found_alone: 1, found_asked: 2, false_alone: 0, false_asked: 1, questions: 2, missed: 0 });
    expect(details).toEqual([expect.objectContaining({ type: "false", asked: true, kind: "wc" })]);
  });

  it("counts neither for nor against what the reference cannot judge", () => {
    const truth = { objects: [wc(2, 2, { drawn: "unsure" }), wc(8, 2, { also: ["lavabo"] })], neutral: [{ kinds: ["wc"], box: box(14, 1, 16, 3) }] };
    expect(score(truth, [found("wc", 2, 2), found("wc", 15, 2), found("lavabo", 8, 2)]).total).toMatchObject({ real: 1, found_alone: 0, false_alone: 0, neutral: 3, missed: 1 });
    expect(score(truth, [found("lavabo", 15, 2)]).total).toMatchObject({ false_alone: 1, neutral: 0 });
  });

  it("lets a second name excuse one answer, and only when the object was not given under its own", () => {
    const truth = { objects: [wc(8, 2, { also: ["lavabo"] })] };
    // Both names given: the takeoff would hold two objects for one.
    expect(score(truth, [found("wc", 8, 2), found("lavabo", 8.15, 2)]).total).toMatchObject({ real: 1, found_alone: 1, false_alone: 1, neutral: 0 });
    expect(score(truth, [found("lavabo", 8, 2), found("lavabo", 8.15, 2)]).total).toMatchObject({ found_alone: 0, false_alone: 1, neutral: 1, missed: 1 });
    // Its own name is only a question: nothing is counted twice until the person says yes.
    expect(score(truth, [found("wc", 8, 2, "other_kind"), found("lavabo", 8.15, 2)]).total).toMatchObject({ found_alone: 0, false_alone: 0, found_asked: 1, false_asked: 1 });
  });

  it("leaves out what is beyond the surveyed part and what was shown as an example of this page", () => {
    const objects = [wc(2, 2), wc(30, 2), wc(6, 2)];
    const read = [found("wc", 2, 2), found("wc", 32, 2), found("wc", 6, 2)];
    const zone = [at(0, 0), at(20, 0), at(20, 20), at(0, 20)];
    expect(score({ objects, zone }, read).total).toMatchObject({ real: 2, found_alone: 2, false_alone: 0 });
    const example = { kind: "wc", document: "fictif", page: 1, box: box(5.5, 1.5, 6.5, 2.5), sentence: "deux ronds" };
    expect(score({ objects, zone, book: [example] }, read).total).toMatchObject({ real: 1, found_alone: 1 });
    expect(score({ objects, zone, book: [{ ...example, document: "autre", sha256: "b".repeat(64) }] }, read).total).toMatchObject({ real: 2 });
  });

  it("says which missed objects were in a zone nobody read", () => {
    expect(score({ objects: [wc(2, 2), wc(30, 2)] }, [], [[0, 0, 0.25, 0.5]]).total).toMatchObject({ missed: 2, missed_unread: 1 });
  });
});
