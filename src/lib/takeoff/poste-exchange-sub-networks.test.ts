import { describe, expect, it } from "vitest";

import { buildPdfChunks, ownedChunkPages } from "@/lib/takeoff/chunking";
import { planPosteExchangeCalls, PosteExchangeOutputSchema, validatePosteExchangeOutput } from "@/lib/takeoff/poste-exchange";
import { mergePosteReadings, remapPosteFragmentReading, type PosteVectorReading } from "@/lib/takeoff/poste-exchange-merge";
import type { Poste } from "@/lib/takeoff/poste-list";

// Which vector totals a poste is given when its network, or the plan's labels, name a sub-network (« EF-Nord »). Heads
// fictional, codes generic. The tests guard that:
// - a poste naming a sub-network gets the totals of that sub-network only, however it is spelled, never another
//   sub-network's nor the network's own; a sub-network the plan does not print gets nothing;
// - when the plan prints no sub-network of its network at all, such a poste gets the network's totals;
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
      schema_version: "v4", prompt_version: "takeoff-c-postes-v6", chunk_id: call.manifest.chunk_id,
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

const vector = (key: string, designation: string, subNetwork?: string): PosteVectorReading => ({ key, page: 22, kind: "network", room: null,
  ...(subNetwork !== undefined && { subNetwork }), designation, quantity: 10, unit: "ml", confidence: 0.9, evidence: "Lecture vectorielle : 2 tronçons d’axe." });

describe("vector totals of a poste naming a sub-network", () => {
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
    // A sub-network the plan does not print: nothing, never the network's other totals.
    expect(found.get("Tube cuivre est")).toEqual([]);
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
    // ECS prints sub-networks on this plan: another one's total is never given.
    expect(found.get("Tube ECS sud")).toEqual([]);
  });

  it("still requires the material and size of the poste", () => {
    const steel = { ...poste("00000000-0000-4000-8000-000000000007", "Tube acier nord", "EF-Nord"),
      qualifiers: { network: "EF-Nord", material: "acier", diameter: "DN 22" } };
    expect(candidates([steel], readings).get("Tube acier nord")).toEqual([]);
  });
});
