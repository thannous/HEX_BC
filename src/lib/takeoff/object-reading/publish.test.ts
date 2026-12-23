import { describe, expect, it } from "vitest";
import type { ScaledObject } from "./merge";
import { findsByPoste, kindsOf, publicationOf, type ObjectPoste } from "./publish";

// What a reading found, against what the postes already hold. Ways to mislead:
// - an object proposed twice because two kinds go to one poste, or because it was refused there;
// - a kind said without anything to propose when nobody told why its finds went nowhere;
// - a poste decided or verified that receives something nobody asked for;
// - a zone's scale taken for another's; a point just off the page that the database refuses.

/** A page of 20 real metres at 1:50. */
const PAGE = { width: 1133.86, height: 1133.86 }, metres = (value: number) => value / 20;
const find = (kind: string, x: number, rank = 0, doubt: ScaledObject["doubt"] = null): ScaledObject =>
  ({ kind, point: { x: metres(x), y: 0.5 }, confidence: doubt ? 0.4 : 0.9, doubt, tile: 3, rank, denominator: 50 });
const poste = (more: Partial<ObjectPoste>): ObjectPoste =>
  ({ item_id: "poste-a", kinds: ["vanne"], label: "Vannes", answer_id: "lecture-a", marks_revision: 4, held: null, to_check: 0, elsewhere: [], marks: [], seal: "sceau", ...more });
const known = (x: number, kind?: string) => ({ kinds: kind ? [kind] : null, places: [{ x: metres(x), y: 0.5 }] });
/** What was proposed on the poste the kind left, and where the person moved it. */
const left = (x: number, kind = "vanne", to = x) => ({ mark: `${kind} ${x}`, kind, x: metres(to), y: 0.5, places: [{ x: metres(x), y: 0.5 }, { x: metres(to), y: 0.5 }] });
const named = (...keys: string[]) => keys.map((key) => ({ key, label: key.toUpperCase() }));
const compare = (postes: ObjectPoste[], ...finds: ScaledObject[]) => ({ finds, compared: findsByPoste(finds, postes, PAGE, () => 50) });
const places = (published: ReturnType<typeof publicationOf>) => published.map(({ answer_id: answer, moved, marks }) => [answer, moved, marks.map(({ kind, x }) => `${kind} ${Math.round(x * 20)}`)]);

describe("what the screen is told of each kind", () => {
  it("counts the finds, the questions and what its poste does not have yet", () => {
    const { finds, compared } = compare([poste({ to_check: 3, marks: [known(2)] })], find("vanne", 2), find("vanne", 6, 1), find("vanne", 9, 2, "confidence"));
    expect(kindsOf(named("vanne", "wc"), finds, compared)).toEqual([
      { key: "vanne", label: "VANNE", objects: 3, questions: 1, itemId: "poste-a", poste: "Vannes", toPropose: 2, held: null, toCheck: 3, checked: false },
      { key: "wc", label: "WC", objects: 0, questions: 0, itemId: null, poste: null, toPropose: 0, held: null, toCheck: 0, checked: false },
    ]);
  });

  it.each([
    ["still to decide", { to_check: 2 }, { toCheck: 2, checked: false }],
    ["decided, the page not verified yet", {}, { toCheck: 0, checked: false }],
    ["verified", { held: "verified" }, { toCheck: 0, checked: true }],
    ["accepted with marks still to decide", { held: "decided", to_check: 1 }, { toCheck: 1, checked: false }],
  ] as const)("says how far the person is on its poste: %s", (_what, more, expected) => {
    const { finds, compared } = compare([poste({ ...more, marks: [known(2)] })], find("vanne", 2));
    expect(kindsOf(named("vanne"), finds, compared)[0]).toMatchObject(expected);
  });

  it.each([
    ["no_poste", [poste({ item_id: null, label: null, answer_id: null, marks_revision: null })]],
    ["off", []],
    ["verified", [poste({ held: "verified" })]],
    ["not_on_sheet", [poste({ held: "not_on_sheet", answer_id: null, marks_revision: 0 })]],
  ] as const)("says why its finds are not proposed: %s", (held, postes) => {
    const { finds, compared } = compare([...postes], find("vanne", 2));
    expect(kindsOf(named("vanne"), finds, compared)[0]).toMatchObject({ objects: 1, toPropose: 1, held });
    expect(publicationOf(compared)).toEqual([]);
  });

  it("does not say verified what has nothing left to propose", () => {
    const { finds, compared } = compare([poste({ held: "verified", marks: [known(2)] })], find("vanne", 2));
    expect(kindsOf(named("vanne"), finds, compared)[0]).toMatchObject({ toPropose: 0, held: null });
  });
});

describe("what is published", () => {
  it("names each find, a doubtful one as a question, inside the page", () => {
    const { compared } = compare([poste({})], find("vanne", 2), find("vanne", 20.05, 7, "outside_frame"));
    expect(publicationOf(compared)).toEqual([{ answer_id: "lecture-a", revision: 4, seal: "sceau", again: false, moved: [], marks: [
      { kind: "vanne", tile: 3, rank: 0, x: 0.1, y: 0.5, question: false, confidence: 0.9 },
      { kind: "vanne", tile: 3, rank: 7, x: 1, y: 0.5, question: true, confidence: 0.4 },
    ] }]);
  });

  it("compares the kinds of one poste together: one mark stands for one find", () => {
    const { compared } = compare([poste({ kinds: ["vanne", "robinet"], marks: [known(2)] })], find("vanne", 2), find("robinet", 2.1, 1));
    expect(publicationOf(compared)[0].marks.map(({ kind }) => kind)).toEqual(["robinet"]);
    // Decided for one kind on the poste it went to before, or proposed here for a kind that goes elsewhere now: the other's finds are not concerned.
    const moved = compare([poste({ kinds: ["vanne", "robinet"], marks: [known(2, "vanne")] })], find("robinet", 2), find("vanne", 2, 1)).compared;
    expect(publicationOf(moved)[0].marks.map(({ kind }) => kind)).toEqual(["robinet"]);
  });

  it("leaves a poste decided or verified alone until the person asks for one of its kinds", () => {
    const { compared } = compare([poste({ held: "decided" }), poste({ item_id: "poste-b", answer_id: "lecture-b", kinds: ["wc"], held: "sent" })], find("vanne", 2), find("wc", 4));
    expect(publicationOf(compared, ["wc"])).toEqual([]);
    expect(publicationOf(compared, ["vanne", "wc"])).toMatchObject([{ answer_id: "lecture-a", again: true }]);
  });

  it("takes along the marks that a kind left on another poste, as the person moved them, and proposes their finds no more", () => {
    const { finds, compared } = compare([poste({ elsewhere: [left(2, "vanne", 2.2), left(6, "vanne", 8)] })], find("vanne", 2), find("vanne", 6, 1), find("vanne", 9, 2));
    expect(places(publicationOf(compared))).toEqual([["lecture-a", ["vanne 2", "vanne 6"], ["vanne 9"]]]);
    expect(kindsOf(named("vanne"), finds, compared)[0]).toMatchObject({ toPropose: 3 });
  });

  it("still takes from the other poste a mark whose object is known here, without proposing it", () => {
    const { compared } = compare([poste({ elsewhere: [left(2)], marks: [known(2)] })], find("vanne", 2));
    expect(publicationOf(compared)).toMatchObject([{ answer_id: "lecture-a", seal: "sceau", moved: [], marks: [] }]);
  });

  it("joins the marks of two kinds on one poste, each with its find: a neighbour's mark hides neither", () => {
    const joined = [poste({ kinds: ["vanne", "robinet"], elsewhere: [left(2)], marks: [known(2.1)] })];
    for (const finds of [[find("vanne", 2), find("robinet", 2.1, 1)], [find("robinet", 2.1, 1)]]) {
      expect(places(publicationOf(compare(joined, ...finds).compared))).toEqual([["lecture-a", ["vanne 2"], []]]);
    }
  });

  it("lets two kinds swap their postes: what goes elsewhere does not hide what arrives at the same place", () => {
    const swapped = (more: Partial<ObjectPoste> = {}) => [poste({ kinds: ["wc"], elsewhere: [left(2, "wc")], marks: [known(2, "vanne"), known(6)] }),
      poste({ item_id: "poste-b", answer_id: "lecture-b", elsewhere: [left(2)], marks: [known(2, "wc")], ...more })];
    const finds = [find("wc", 2), find("wc", 6, 1), find("vanne", 2, 2)];
    expect(places(publicationOf(compare(swapped(), ...finds).compared))).toEqual([["lecture-a", ["wc 2"], []], ["lecture-b", ["vanne 2"], []]]);
    // A poste that receives nothing takes nothing, until the person asks.
    const { compared } = compare(swapped({ held: "decided" }), ...finds);
    expect(places(publicationOf(compared))).toEqual([["lecture-a", ["wc 2"], []]]);
    expect(places(publicationOf(compared, ["vanne"]))).toEqual([["lecture-a", ["wc 2"], []], ["lecture-b", ["vanne 2"], []]]);
  });
});
