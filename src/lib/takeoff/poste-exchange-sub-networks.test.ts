import { describe, expect, it } from "vitest";

import { buildPdfChunks, ownedChunkPages } from "@/lib/takeoff/chunking";
import {
  planPosteExchangeCalls, POSTE_EXCHANGE_PROMPT_VERSION, PosteExchangeOutputSchema, validatePosteExchangeOutput,
} from "@/lib/takeoff/poste-exchange";
import { mergePosteReadings, remapPosteFragmentReading, type PosteVectorReading } from "@/lib/takeoff/poste-exchange-merge";
import type { Poste } from "@/lib/takeoff/poste-list";

// Which vector totals a poste is given when its network, or the plan's labels, name a sub-network (« EF-Nord »). Heads
// fictional, codes generic. The tests guard that:
// - a poste naming a sub-network gets the totals of that sub-network only, however it is spelled, never another
//   sub-network's nor the network's own;
// - a poste naming a sub-network the plan does not print (or spells otherwise) gets only its network's totals that print
//   no sub-network, never a printed sub-network's, and its value is always partial (review round 2); a printed
//   sub-network's value is partial when a run of its network prints no sub-network;
// - an ordinary word beside the network (« EF sanitaire », « ECS bouclage ») never makes a sub-network poste;
// - a poste naming its network alone (« EF », « Eau froide ») gets every total of it, sub-networks included;
// - a poste whose network names no sub-network reads its own words exactly as before (« ECS-R », « bouclage ECS »,
//   « EF-Incendie », « EF existant »);
// - material and size still decide.

function poste(id: string, label: string, network: string): Poste {
  return { id, label, expectedUnit: "ml", measurementBasis: null, qualifiers: { network, material: "cuivre", diameter: "DN 22" }, sections: [],
    synonyms: [], referenceQuantity: null,
    origin: { kind: "manual", intentId: `intent-${id}`, addedBy: "u-1", addedAt: "2026-11-22T08:00:00.000Z", addedInRevision: 1 } };
}

const PLAN_PAGES = [21, 22, 23];

/** The model finds nothing: every vector total an item matches is a candidate of it. */
function candidates(items: Poste[], vectorReadings: PosteVectorReading[]) {
  const fragments = buildPdfChunks(3, { thresholdPages: 5, chunkSizePages: 6, overlapPages: 2 });
  const calls = planPosteExchangeCalls({ listRevision: 2, items, fragments, ownedPages: ownedChunkPages(fragments) });
  const readings = calls.map((call) => {
    const output = PosteExchangeOutputSchema.parse({
      schema_version: "v5", prompt_version: POSTE_EXCHANGE_PROMPT_VERSION, chunk_id: call.manifest.chunk_id,
      responses: call.manifest.requested_posts.map((entry) => ({ post_id: entry.post_id, outcome: "not_found",
        searched_pages: call.manifest.page_scope.pages, reason_code: "NO_INDICATION", reason_text: "Aucun indice sur les pages lues.", observations: [] })),
      unreadable_pages: [], unlisted_findings: [], warnings: [],
    });
    validatePosteExchangeOutput(call, output);
    return remapPosteFragmentReading(call, output, (page) => 20 + page);
  });
  const merged = mergePosteReadings({ items, planPages: PLAN_PAGES, fragments: readings, vectorReadings });
  return new Map(items.map((item) => [item.label, merged.answers.find((answer) => answer.itemId === item.id)!.observations
    .map((entry) => entry.vectorKey).sort()]));
}

/** The plan's answers, in the items' order, the model finding nothing. */
function answersOf(items: Poste[], vectorReadings: PosteVectorReading[]) {
  const fragments = buildPdfChunks(3, { thresholdPages: 5, chunkSizePages: 6, overlapPages: 2 });
  const calls = planPosteExchangeCalls({ listRevision: 2, items, fragments, ownedPages: ownedChunkPages(fragments) });
  const readings = calls.map((call) => {
    const output = PosteExchangeOutputSchema.parse({
      schema_version: "v5", prompt_version: POSTE_EXCHANGE_PROMPT_VERSION, chunk_id: call.manifest.chunk_id,
      responses: call.manifest.requested_posts.map((entry) => ({ post_id: entry.post_id, outcome: "not_found",
        searched_pages: call.manifest.page_scope.pages, reason_code: "NO_INDICATION", reason_text: "Aucun indice.", observations: [] })),
      unreadable_pages: [], unlisted_findings: [], warnings: [],
    });
    validatePosteExchangeOutput(call, output);
    return remapPosteFragmentReading(call, output, (page) => 20 + page);
  });
  const merged = mergePosteReadings({ items, planPages: PLAN_PAGES, fragments: readings, vectorReadings });
  return items.map((item) => merged.answers.find((answer) => answer.itemId === item.id)!);
}

const vector = (key: string, designation: string, subNetwork?: string): PosteVectorReading => ({ key, page: 22, kind: "network", room: null,
  ...(subNetwork !== undefined && { subNetwork }), designation, quantity: 10, unit: "ml", confidence: 0.9, evidence: "Lecture vectorielle : 2 tronçons d’axe." });

describe("vector totals of a poste naming a sub-network", () => {
  it("knows the network of a code only its page could read", () => {
    const read = [vector("v-rec", "RECS · REC-Lot2 cuivre DN 22", "REC-Lot2"), vector("v-recs", "RECS cuivre DN 22"), vector("v-ecs", "ECS cuivre DN 22")];
    expect(candidates([poste("00000000-0000-4000-8000-000000000001", "Tube bouclage", "REC-Lot2")], read).get("Tube bouclage")).toEqual(["v-rec"]);
  });


  const readings = [
    vector("v-nord", "EF · EF-Nord cuivre DN 22", "EF-Nord"), vector("v-sud", "EF · EF-Sud cuivre DN 22", "EF-Sud"),
    vector("v-ef", "EF cuivre DN 22"), vector("v-efs", "EF · EFS-Nord cuivre DN 22", "EFS-Nord"), vector("v-ecs", "ECS · ECS-Nord cuivre DN 22", "ECS-Nord"),
  ];

  it("gives a sub-network's poste its own totals only, and a network's poste all of its network's", () => {
    const items = [
      poste("00000000-0000-4000-8000-000000000001", "Tube cuivre nord", "EF-Nord"),
      poste("00000000-0000-4000-8000-000000000002", "Tube cuivre nord, écrit autrement", "ef nord"),
      poste("00000000-0000-4000-8000-000000000003", "Tube cuivre", "EF"),
      poste("00000000-0000-4000-8000-000000000004", "Tube cuivre en toutes lettres", "Eau froide"),
      poste("00000000-0000-4000-8000-000000000005", "Tube cuivre sanitaire nord", "EFS-Nord"),
      poste("00000000-0000-4000-8000-000000000006", "Tube cuivre est", "EF-Est"),
    ];
    const found = candidates(items, readings);
    expect(found.get("Tube cuivre nord")).toEqual(["v-nord"]);
    expect(found.get("Tube cuivre nord, écrit autrement")).toEqual(["v-nord"]);
    expect(found.get("Tube cuivre")).toEqual(["v-ef", "v-efs", "v-nord", "v-sud"]);
    expect(found.get("Tube cuivre en toutes lettres")).toEqual(["v-ef", "v-efs", "v-nord", "v-sud"]);
    // Its network read through its code segments (EFS is EF), its sub-network through LOT… here NORD.
    expect(found.get("Tube cuivre sanitaire nord")).toEqual(["v-efs"]);
    // A sub-network the plan does not print: only the network's totals without a sub-network (review round 2).
    expect(found.get("Tube cuivre est")).toEqual(["v-ef"]);
  });

  it("reads a poste naming no sub-network in its own words, as before", () => {
    const loop = [...readings, vector("v-recs", "RECS cuivre DN 22"), vector("v-ecs-all", "ECS cuivre DN 22")];
    const items = [
      poste("00000000-0000-4000-8000-000000000011", "Bouclage écrit en code", "ECS-R"),
      poste("00000000-0000-4000-8000-000000000012", "Bouclage écrit en toutes lettres", "bouclage ECS"),
      poste("00000000-0000-4000-8000-000000000013", "Deux réseaux nommés", "EF-Incendie"),
      poste("00000000-0000-4000-8000-000000000014", "Tube existant", "EF existant"),
    ];
    const found = candidates(items, loop);
    expect(found.get("Bouclage écrit en code")).toEqual(["v-recs"]);
    expect(found.get("Bouclage écrit en toutes lettres")).toEqual(["v-recs"]);
    expect(found.get("Deux réseaux nommés")).toEqual([]);
    expect(found.get("Tube existant")).toEqual(["v-ef", "v-efs", "v-nord", "v-sud"]);
  });

  it("gives a sub-network's poste its whole network when the plan prints no sub-network of it", () => {
    const plain = [vector("v-ef", "EF cuivre DN 22"), vector("v-ecs", "ECS · ECS-Nord cuivre DN 22", "ECS-Nord")];
    const items = [poste("00000000-0000-4000-8000-000000000021", "Tube cuivre nord", "EF-Nord"),
      poste("00000000-0000-4000-8000-000000000022", "Tube ECS sud", "ECS-Sud")];
    const found = candidates(items, plain);
    expect(found.get("Tube cuivre nord")).toEqual(["v-ef"]);
    // ECS prints a sub-network on this plan, but not this one, and no ECS total without one: nothing.
    expect(found.get("Tube ECS sud")).toEqual([]);
  });

  it("reads a poste whose network carries an ordinary word (use, material, loop) as before, never as a sub-network", () => {
    const items = [
      poste("00000000-0000-4000-8000-000000000031", "Tube sanitaire", "EF sanitaire"),
      poste("00000000-0000-4000-8000-000000000032", "Tube potable", "EF potable"),
      poste("00000000-0000-4000-8000-000000000034", "Tube EF", "EF"),
    ];
    const found = candidates(items, readings);
    for (const label of ["Tube sanitaire", "Tube potable"]) expect(found.get(label), label).toEqual(found.get("Tube EF"));
    expect(found.get("Tube EF")).toEqual(["v-ef", "v-efs", "v-nord", "v-sud"]);
    // « ECS bouclage » names the loop, as « bouclage ECS » does: never a sub-network « ECS bouclage » of ECS.
    const loop = candidates([poste("00000000-0000-4000-8000-000000000035", "Bouclage", "ECS bouclage"),
      poste("00000000-0000-4000-8000-000000000036", "Bouclage écrit autrement", "bouclage ECS")],
    [...readings, vector("v-recs", "RECS cuivre DN 22")]);
    expect(loop.get("Bouclage")).toEqual(["v-recs"]);
    expect(loop.get("Bouclage écrit autrement")).toEqual(["v-recs"]);
  });

  it("says a sub-network's vector value is partial where a run of its network prints no sub-network", () => {
    const items = [poste("00000000-0000-4000-8000-000000000041", "Tube cuivre nord", "EF-Nord")];
    const answerOf = (vectorReadings: PosteVectorReading[]) => answersOf(items, vectorReadings)[0]!;
    const unlabelled = answerOf([vector("v-nord", "EF · EF-Nord cuivre DN 22", "EF-Nord"), vector("v-ef", "EF cuivre DN 22")]);
    expect(unlabelled.reasons.map(({ code }) => code)).toContain("CANDIDATE_PARTIAL");
    // Another size, or only labelled runs: nothing left out.
    const otherSize = answerOf([vector("v-nord", "EF · EF-Nord cuivre DN 22", "EF-Nord"), vector("v-ef", "EF cuivre DN 40")]);
    expect(otherSize.reasons.map(({ code }) => code)).not.toContain("CANDIDATE_PARTIAL");
    expect(otherSize.candidate).toEqual({ value: 10, unit: "ml" });
  });

  // Review round 2: a sub-network the plan does not print never takes a printed sub-network's runs.
  const est = poste("00000000-0000-4000-8000-000000000051", "Tube cuivre est", "EF-Est");
  const nord = poste("00000000-0000-4000-8000-000000000052", "Tube cuivre nord", "EF-Nord");
  const codes = (answer: { reasons: Array<{ code: string }> }) => answer.reasons.map(({ code }) => code);

  it("gives an unprinted sub-network's poste nothing where the plan prints only another sub-network (A)", () => {
    const [answer] = answersOf([est], [{ ...vector("v-nord", "EF · EF-Nord cuivre DN 22", "EF-Nord"), quantity: 37 }]);
    expect(answer!.observations).toEqual([]);
    expect(answer!.candidate).toBeNull();
  });

  it("gives an unprinted sub-network's poste the unlabelled runs only, partial, the printed one's staying its own (B)", () => {
    const [eastAnswer, northAnswer] = answersOf([est, nord],
      [{ ...vector("v-nord", "EF · EF-Nord cuivre DN 22", "EF-Nord"), quantity: 37 }, { ...vector("v-ef", "EF cuivre DN 22"), quantity: 5 }]);
    expect(eastAnswer!.observations.map(({ vectorKey }) => vectorKey)).toEqual(["v-ef"]);
    expect(codes(eastAnswer!)).toContain("CANDIDATE_PARTIAL");
    expect(northAnswer!.observations.map(({ vectorKey }) => vectorKey)).toEqual(["v-nord"]);
    expect(northAnswer!.candidate).toEqual({ value: 37, unit: "ml" });
  });

  it("treats a sub-network spelled otherwise than the plan prints it as unprinted", () => {
    const [answer] = answersOf([est], [vector("v-efs-est", "EF · EFS-Est cuivre DN 22", "EFS-Est"), vector("v-ef", "EF cuivre DN 22")]);
    expect(answer!.observations.map(({ vectorKey }) => vectorKey)).toEqual(["v-ef"]);
    expect(codes(answer!)).toContain("CANDIDATE_PARTIAL");
  });

  it("adds two sub-networks alike in length, runs and page for a poste naming their network (PR review 1)", () => {
    // EF-Nord and EF-Sud, 200 points each at 1/50: two totals of 3.53 m with the same evidence on the same page.
    const alike = (key: string, subNetwork: string) => ({ ...vector(key, `EF · ${subNetwork} cuivre DN 22`, subNetwork), quantity: 3.53 });
    const [answer] = answersOf([poste("00000000-0000-4000-8000-000000000061", "Tube cuivre", "EF")],
      [alike("v-nord", "EF-Nord"), alike("v-sud", "EF-Sud")]);
    expect(answer!.observations.map(({ vectorKey }) => vectorKey)).toEqual(["v-nord", "v-sud"]);
    expect(answer!.candidate).toEqual({ value: 7.06, unit: "ml" });
  });

  it("still requires the material and size of the poste", () => {
    const steel = { ...poste("00000000-0000-4000-8000-000000000007", "Tube acier nord", "EF-Nord"),
      qualifiers: { network: "EF-Nord", material: "acier", diameter: "DN 22" } };
    expect(candidates([steel], readings).get("Tube acier nord")).toEqual([]);
  });
});
