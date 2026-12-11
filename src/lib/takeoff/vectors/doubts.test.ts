import { describe, expect, it } from "vitest";

import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { vectorTotalDoubts } from "@/lib/takeoff/vectors/doubts";
import type { MeasuredNetwork, NetworkRun } from "@/lib/takeoff/vectors/measure";
import type { VectorGroupReading, VectorPageReading } from "@/lib/takeoff/vectors/pipeline";

// The doubts of a vector length (TI-749 v1), on readings built by hand: networks, lengths and labels are fictional.
// Ways the rule could fail its definition:
// - a share exactly at its threshold counts as « more than » it (10 % of L for the unsized family, the twin length and
//   the unassigned shared colour; 50 % for the fragments), or a share just above it is missed;
// - the family takes a network unrelated to the total's (EF for an ECS total), or misses its parent or a sibling;
// - a run on the same axis as another counts as its twin, or a run outside the band or turned beyond 3° does;
// - a run of the total of 2 × BAND_MAX_PT exactly is not a fragment;
// - a doubt that is not retained is not computed (scale, neighbour DN, dashes, conflicts, a model's class, a rule's).

type RunInput = Partial<Omit<NetworkRun, "segment">> & { from?: [number, number]; to?: [number, number] };

/** A run along x from 0 to its length unless placed, of EF copper DN 22 labelled unless told otherwise. */
function run(input: RunInput = {}): NetworkRun {
  const from = input.from ?? [0, 0];
  const to = input.to ?? [from[0] + (input.length_pt ?? 100), from[1]];
  return {
    network: "EF", candidates: [], width_pt: 1, dn: 22, notation: null, material: "cuivre", insulated: false, label: "EF cuivre DN 22",
    attached: "label", ...input, segment: { x0: from[0], y0: from[1], x1: to[0], y1: to[1] },
    length_pt: input.length_pt ?? Math.hypot(to[0] - from[0], to[1] - from[1]),
  };
}

function total(input: Partial<MeasuredNetwork> = {}): MeasuredNetwork {
  return { network: "EF", material: "cuivre", dn: 22, notation: null, insulated_pt: 0, insulated_m: null, runs: 1, length_pt: 100, length_m: 3.5, ...input };
}

function group(network: NetworkCode, input: Partial<VectorGroupReading> = {}): VectorGroupReading {
  return {
    id: `c:${network}`, layer: null, layerName: null, colors: ["#2176d2"], width: 1, dash: null, paths: 1, segments: 1, closed: 0,
    nearWhite: false, grey: false, length_pt: 100, bbox: null, class: network, source: "legend", confidence: null, candidates: [], ...input,
  };
}

function reading(runs: NetworkRun[], options: { groups?: VectorGroupReading[]; scale?: VectorPageReading["scale"]["status"] } = {}) {
  return {
    networks: { rule_version: 11, runs, totals: [], excluded: { legend_boxes: [], diagram_frames: [], segments: 0 },
      labels: { blocks: 0, attached: 0, unattached: 0, superposed: 0, incomplete: 0 } },
    groups: options.groups ?? [group("EF")],
    scale: { status: options.scale ?? "verified" } as VectorPageReading["scale"],
  } satisfies Pick<VectorPageReading, "networks" | "groups" | "scale">;
}

const doubtsOf = (runs: NetworkRun[], of: MeasuredNetwork = total(), options?: Parameters<typeof reading>[1]) => vectorTotalDoubts(reading(runs, options), of);

describe("the doubts of a vector length (rule version 1)", () => {
  it("doubts a total without DN or without material, and neither when both are read", () => {
    const unsized = run({ dn: null, label: null, attached: null });
    expect(doubtsOf([unsized], total({ dn: null }))).toEqual(["DN_NOT_READ"]);
    expect(doubtsOf([run({ material: null })], total({ material: null }))).toEqual(["MATERIAL_NOT_READ"]);
    expect(doubtsOf([run()])).toEqual([]);
  });

  it("doubts a sized total when the runs of its family without DN are longer than 10 % of it, not at 10 % exactly", () => {
    const unsized = (length: number, network: NetworkCode = "EF") => run({ network, dn: null, label: null, attached: null, from: [0, 50], length_pt: length });
    expect(doubtsOf([run(), unsized(10)])).toEqual([]);
    expect(doubtsOf([run(), unsized(10.5)])).toEqual(["NETWORK_PARTLY_UNSIZED"]);
    // Its family: a parent and a sibling count; another network does not.
    expect(doubtsOf([run({ network: "EU" }), unsized(10.5, "EUV")], total({ network: "EU" }))).toEqual(["NETWORK_PARTLY_UNSIZED"]);
    expect(doubtsOf([run({ network: "EU" }), unsized(10.5, "EV")], total({ network: "EU" }))).toEqual(["NETWORK_PARTLY_UNSIZED"]);
    expect(doubtsOf([run(), unsized(10.5, "ECS")])).toEqual([]);
  });

  it("doubts a sized total whose branches inherited at a tee are longer than 10 % of it, not at 10 % exactly (TI-788)", () => {
    // 90 pt labelled and 10 pt inherited: 10 % exactly, no doubt; 10.5 pt of 100.5: just over it.
    const inherited = (length: number) => run({ attached: "inherited", from: [100, 0], length_pt: length });
    expect(doubtsOf([run({ length_pt: 90 }), inherited(10)])).toEqual([]);
    expect(doubtsOf([run({ length_pt: 90 }), inherited(10.5)])).toEqual(["DN_INHERITED_AT_BRANCH"]);
    // A total without DN holds no inherited branch.
    expect(doubtsOf([run({ dn: null, attached: null, label: null })], total({ dn: null }))).not.toContain("DN_INHERITED_AT_BRANCH");
  });

  it("doubts a total made for more than half of runs of at most 2 × BAND_MAX_PT, not at half exactly", () => {
    const fragments = (count: number) => Array.from({ length: count }, (_, index) => run({ from: [200 + 20 * index, 0], length_pt: 14 }));
    // 7 × 14 = 98 of 196, then 8 × 14 = 112 of 210.
    expect(doubtsOf([run({ length_pt: 98 }), ...fragments(7)])).toEqual([]);
    expect(doubtsOf([run({ length_pt: 98 }), ...fragments(8)])).toEqual(["LENGTH_IN_FRAGMENTS"]);
    // A run just longer than 2 × BAND_MAX_PT is no fragment.
    expect(doubtsOf([run({ length_pt: 14.5, from: [500, 0] }), run({ length_pt: 14.5, from: [600, 0] }), run({ length_pt: 14 })])).toEqual([]);
  });

  it("doubts a total whose runs have a parallel twin within the band along more than 10 % of it, not at 10 % exactly", () => {
    // Another material: in the family, not in the total (a twin within the total counts from each side).
    const twin = (from: [number, number], to: [number, number], network: NetworkCode = "EF") => run({ network, material: "pvc", from, to });
    expect(doubtsOf([run(), twin([0, 3], [10, 3])])).toEqual([]);
    expect(doubtsOf([run(), twin([0, 3], [11, 3])])).toEqual(["PARALLEL_TWIN_RUNS"]);
    // Only the overlap along the run counts: 11 drawn, 6 beside it.
    expect(doubtsOf([run(), twin([-5, 3], [6, 3])])).toEqual([]);
    // A twin of a related network counts; of another network, beyond the band, on the same axis or turned beyond 3°, not.
    expect(doubtsOf([run({ network: "CW-S" }), twin([0, 3], [20, 3], "CW-R")], total({ network: "CW-S" }))).toEqual(["PARALLEL_TWIN_RUNS"]);
    expect(doubtsOf([run(), twin([0, 3], [20, 3], "ECS")])).toEqual([]);
    expect(doubtsOf([run(), twin([0, 7.5], [20, 7.5])])).toEqual([]);
    expect(doubtsOf([run(), twin([0, 0.04], [20, 0.04])])).toEqual([]);
    const at = (degrees: number): [number, number] => [20, 3 + 20 * Math.tan((degrees * Math.PI) / 180)];
    expect(doubtsOf([run(), twin([0, 3], at(2.9))])).toEqual(["PARALLEL_TWIN_RUNS"]);
    expect(doubtsOf([run(), twin([0, 3], at(3.1))])).toEqual([]);
    // Two runs of the total side by side: each is the other's twin, 2 × 6 of 106.
    expect(doubtsOf([run(), run({ from: [0, 3], length_pt: 6 })])).toEqual(["PARALLEL_TWIN_RUNS"]);
  });

  it("doubts a total when runs without network that may be its own are longer than 10 % of it, not at 10 % exactly", () => {
    const shared = (length: number, candidates: NetworkCode[]) => run({ network: null, candidates, dn: null, material: null, label: null, attached: null,
      from: [0, 80], length_pt: length });
    expect(doubtsOf([run(), shared(10, ["EF", "ECS"])])).toEqual([]);
    expect(doubtsOf([run(), shared(10.5, ["EF", "ECS"])])).toEqual(["SHARED_COLOUR_UNRESOLVED"]);
    expect(doubtsOf([run(), shared(10.5, ["ECS", "RECS"])])).toEqual([]);
  });

  it("computes the doubts it does not retain: scale, a DN from a neighbour only, dashes, label conflicts, a model's class, a rule's", () => {
    expect(doubtsOf([run()], total(), { scale: "format" })).toEqual(["SCALE_NOT_CHECKED"]);
    expect(doubtsOf([run()], total(), { scale: "calibrated" })).toEqual([]);
    expect(doubtsOf([run({ attached: "propagated" })])).toEqual(["DN_FROM_NEIGHBOUR_ONLY"]);
    expect(doubtsOf([run()], total(), { groups: [group("EF", { dash: "6,3@0" })] })).toEqual(["DASHED_STROKE"]);
    // A dashed group of another network, or one under the model's accepted confidence, is not this total's.
    expect(doubtsOf([run()], total(), { groups: [group("ECS", { dash: "6,3@0" }), group("EF")] })).toEqual([]);
    expect(doubtsOf([run(), run({ dn: null, attached: "conflict", from: [0, 50], length_pt: 5 })])).toEqual(["LABEL_CONFLICT"]);
    expect(doubtsOf([run()], total(), { groups: [group("EF", { source: "decisions", confidence: 0.99 })] })).toEqual(["CLASS_FROM_MODEL"]);
    expect(doubtsOf([run()], total(), { groups: [group("EF", { source: "decisions", confidence: 0.1 })] })).toEqual([]);
    // A geometric rule's class (TI-704): of this network only, beside a group the legend names.
    expect(doubtsOf([run()], total(), { groups: [group("EF"), group("EF", { id: "c:band", source: "rule" })] })).toEqual(["CLASS_FROM_RULE"]);
    expect(doubtsOf([run()], total(), { groups: [group("EF"), group("ECS", { source: "rule" })] })).toEqual([]);
    // A member's colour on the plan page (TI-662), never the bench's document correspondences.
    expect(doubtsOf([run()], total(), { groups: [group("EF", { source: "user" })] })).toEqual(["CLASS_FROM_MEMBER"]);
    expect(doubtsOf([run()], total(), { groups: [group("EF", { source: "document" })] })).toEqual([]);
  });
});

describe("the doubts of an air duct's length (rule version 4, air ducts lot 1)", () => {
  const duct = (input: RunInput = {}) => run({ network: "AS", dn: 400, notation: "x200", material: "acier-galvanise", label: "AS galva 400x200", ...input });
  const ductTotal = total({ network: "AS", material: "acier-galvanise", dn: 400, notation: "x200" });
  const at100 = (runs: NetworkRun[], of: MeasuredNetwork = ductTotal) => vectorTotalDoubts({ ...reading(runs, { groups: [group("AS")] }),
    scale: { status: "verified", denominator: 100 } as VectorPageReading["scale"] }, of);
  // 400 mm at 1/100: 11.34 pt on paper; a quarter of it and a point either way (3.83 pt) is the tolerance.
  const drawn = 400 / 100 * (72 / 25.4);

  it("doubts every air duct's length as evidence, and no pipe's", () => {
    expect(at100([duct({ width_pt: drawn })])).toEqual(["AIR_DUCT_EVIDENCE"]);
    expect(doubtsOf([run()])).toEqual([]);
  });

  it("doubts a duct drawn at another width than its section at the scale, not within a quarter and a point, nor a single line", () => {
    expect(at100([duct({ width_pt: drawn + 3.7 })])).toEqual(["AIR_DUCT_EVIDENCE"]);
    expect(at100([duct({ width_pt: drawn + 3.9 })])).toEqual(["AIR_DUCT_EVIDENCE", "AIR_DUCT_WIDTH_MISMATCH"]);
    // Its sides swapped (200 wide), or its section printed in centimetres and read as millimetres.
    expect(at100([duct({ width_pt: drawn / 2 })])).toContain("AIR_DUCT_WIDTH_MISMATCH");
    expect(at100([duct({ width_pt: 0 })])).toEqual(["AIR_DUCT_EVIDENCE"]);
    expect(vectorTotalDoubts(reading([duct({ width_pt: drawn / 2 })], { groups: [group("AS")] }), ductTotal)).toEqual(["AIR_DUCT_EVIDENCE"]);
  });
});
