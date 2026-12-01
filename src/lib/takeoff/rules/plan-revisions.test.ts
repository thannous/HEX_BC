import { describe, expect, it } from "vitest";

import type { PlanRevisionDecision } from "@/lib/takeoff/plan-revision-identity";
import { takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { planRevisionSelection, type PlanRevisionIssue } from "@/lib/takeoff/rules/plan-revisions";

function plan(id: string, revision: string | null = id.toUpperCase()) {
  return takeoffPreparationSourceSchema.parse({
    document_id: id,
    document_name: `Distribution - indice ${revision ?? "inconnu"}.pdf`,
    kind: "plan",
    revision,
    source_version: id,
    logical_document_id: "PLO-R1",
    content_hash: id.repeat(64),
    pages: [1],
    active: true,
    confirmed: true,
  });
}

type Plan = ReturnType<typeof plan>;

function choose(left: Plan, right: Plan, choice: PlanRevisionDecision["choice"] = "right"): PlanRevisionDecision {
  return {
    left: { document_id: left.document_id, content_hash: left.content_hash! },
    right: { document_id: right.document_id, content_hash: right.content_hash! },
    choice,
  };
}

function outcomes(issues: PlanRevisionIssue[]) {
  return issues.map(({ issue, other }) => [issue, other.document_id, other.revision]);
}

describe("planRevisionSelection", () => {
  it("reports only the retained version for both reads in a replacement chain", () => {
    const [a, b, c] = [plan("a"), plan("b"), plan("c")];
    const select = planRevisionSelection([a, b, c], [choose(a, b), choose(c, b, "left")]);

    expect(outcomes(select(a))).toEqual([["replaced", "c", "C"]]);
    expect(outcomes(select(b))).toEqual([["replaced", "c", "C"]]);
    expect(select({ ...c, revision: null })).toEqual([]);
  });

  it("only cites terminal versions when the historical document ID has disappeared", () => {
    const [a, b, c] = [plan("a"), plan("b"), plan("c")];
    const select = planRevisionSelection([b, c], [choose(b, c)]);

    expect(outcomes(select(a))).toEqual([["replaced", "c", "C"]]);
  });

  it("honors choices still bound to the exact read after its document disappears", () => {
    const [a, b, c, d, e] = [plan("a"), plan("b"), plan("c"), plan("d"), plan("e")];
    const select = planRevisionSelection([e, d, c, b], [choose(a, b), choose(b, c), choose(d, a, "distinct")]);

    expect(outcomes(select(a))).toEqual([["replaced", "c", "C"], ["unselected", "e", "E"]]);
    expect(outcomes(select({ ...a, content_hash: "f".repeat(64) }))).toEqual([
      ["unselected", "c", "C"], ["unselected", "d", "D"], ["unselected", "e", "E"],
    ]);
  });

  it("leaves a sole alternative unresolved when a saved choice retained the missing read over it", () => {
    const [a, b] = [plan("a"), plan("b")];
    const select = planRevisionSelection([b], [choose(b, a)]);

    expect(outcomes(select(a))).toEqual([["unselected", "b", "B"]]);
  });

  it("uses each historical snapshot's identity even when both snapshots refer to the same bytes", () => {
    const [a, b] = [plan("a"), plan("b")];
    const differentSheet = { ...a, logical_document_id: "PLO-R2" };
    const select = planRevisionSelection([b], []);

    expect(outcomes(select(a))).toEqual([["replaced", "b", "B"]]);
    expect(select(differentSheet)).toEqual([]);
  });

  it.each([2, 1, 0])("leaves the choice unresolved with two copies of the upload and %i still in the library", (availableCopies) => {
    const [a, b, c] = [plan("a"), plan("b"), plan("c")];
    const copy = { ...a, document_id: "copy" };
    const select = planRevisionSelection([b, c, ...[a, copy].slice(0, availableCopies)], [choose(a, b), choose(copy, c)]);
    const upload = { ...a, document_id: `upload:${a.content_hash}` };

    expect(outcomes(select(upload))).toEqual([["unselected", "b", "B"], ["unselected", "c", "C"]]);
  });

  it("keeps an undecided version visible and a declared distinct sheet separate, in either input order", () => {
    const [a, b, c, d, e, f] = [plan("a"), plan("b"), plan("c"), plan("d"), plan("e"), plan("f")];
    const plans = [a, b, c, d, e, f];
    const choices = [choose(a, b), choose(b, c), choose(c, e, "distinct"), choose(a, f, "distinct")];

    for (const select of [planRevisionSelection(plans, choices), planRevisionSelection(plans.toReversed(), choices.toReversed())]) {
      expect(outcomes(select(a))).toEqual([["replaced", "c", "C"], ["unselected", "d", "D"]]);
      expect(outcomes(select(c))).toEqual([["unselected", "d", "D"], ["unselected", "f", "F"]]);
    }
  });

  it("keeps competing terminal choices and reports the conflict between them", () => {
    const [a, b, c, d, e] = [plan("a"), plan("b"), plan("c"), plan("d"), plan("e")];
    const select = planRevisionSelection([e, d, c, b, a], [choose(a, b), choose(a, c), choose(b, d), choose(c, d), choose(c, e)]);

    expect(outcomes(select(a))).toEqual([["replaced", "d", "D"], ["replaced", "e", "E"]]);
    expect(outcomes(select(d))).toEqual([["unselected", "e", "E"]]);
  });

  it("keeps a cyclic branch unresolved even when another branch reaches a terminal version", () => {
    const [a, b, c, d] = [plan("a"), plan("b"), plan("c"), plan("d")];
    const select = planRevisionSelection([d, c, b, a], [choose(a, b), choose(b, c), choose(c, b), choose(a, d)]);

    expect(outcomes(select(a))).toEqual([["unselected", "b", "B"], ["unselected", "c", "C"], ["replaced", "d", "D"]]);
    expect(outcomes(select(b))).toEqual([["unselected", "c", "C"], ["unselected", "d", "D"]]);
  });

  it("keeps a replacement chain unresolved if its terminal version was declared distinct from the read", () => {
    const [a, b, c] = [plan("a"), plan("b"), plan("c")];
    const select = planRevisionSelection([a, b, c], [choose(a, b), choose(b, c), choose(a, c, "distinct")]);

    expect(outcomes(select(a))).toEqual([["unselected", "c", "C"]]);
  });

  it("follows a replacement of the current file when its stored ID was reused for different bytes", () => {
    const [old, b] = [plan("a"), plan("b")];
    const a = { ...plan("a", "A2"), content_hash: "f".repeat(64), source_version: "a2" };
    const select = planRevisionSelection([a, b], [choose(a, b)]);

    expect(outcomes(select(old))).toEqual([["replaced", "b", "B"]]);
  });

  it("ignores a saved choice after a participant's fingerprint changes", () => {
    const [a, b] = [plan("a"), plan("b")];
    const changed = { ...b, content_hash: "f".repeat(64), source_version: "b2" };
    const select = planRevisionSelection([a, changed], [choose(a, b)]);

    expect(outcomes(select(a))).toEqual([["unselected", "b", "B"]]);
  });
});
