import { pipeSourceKey, pipeSourceNote, pipeSourceRef } from "./pipe-source";
import { describe, expect, it } from "vitest";

import type { PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import { HAND_MEASURE_SENTENCES } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  TRACE_PICK_DRAFT_ID, TRACE_PICK_SENTENCES, tracePickDoneSentence, tracePickName, tracePickPostes, tracePickRetain, tracePickSaved,
  tracePickSum, tracePickUnavailableReason, tracePickView, type TracePicked,
} from "@/lib/takeoff/plan-traces/trace-pick";
import type { PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { clueFromLabel, type PreselectionPoste } from "@/lib/takeoff/poste-preselection";
import type { SharedBandExclusion } from "@/lib/takeoff/shared-bands/bands";

const scale = { usable: true as const, denominator: 50, provenance: { kind: "page" as const, status: "verified" as const } };
const metres = (value: number): PlanTraceValue => ({ measure: "length", metres: value, scale });
const squareMetres = (value: number): PlanTraceValue => ({ measure: "surface", squareMetres: value, scale });

// Fictional postes of a fictional list.
const EF = "d0000000-0000-4000-8000-000000000001";
const EU = "d0000000-0000-4000-8000-000000000002";
const SOL = "d0000000-0000-4000-8000-000000000003";
const WC = "d0000000-0000-4000-8000-000000000004";
const postes: PreselectionPoste[] = [
  { itemId: EF, label: "Réseau EF cuivre Ø22", sectionPath: ["Plomberie"], expectedUnit: "ml" },
  { itemId: EU, label: "Évacuation EU PVC Ø100", sectionPath: ["Plomberie"], expectedUnit: "m" },
  { itemId: SOL, label: "Chape fictive", sectionPath: ["Sols"], expectedUnit: "m²" },
  { itemId: WC, label: "WC suspendu fictif", sectionPath: ["Sanitaires"], expectedUnit: "u" },
];

const picked = (value: PlanTraceValue | null, kind: "length" | "surface" = "length"): TracePicked =>
  ({ page: 2, kind, points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.1 }], value });

function view(traces: Array<{ itemId: string; page: number; value: PlanTraceValue; kind?: "length" | "surface" }>): PlanTracesView {
  const pages = [1, 2, 3].map((page) => ({ page, traces: traces.filter((trace) => trace.page === page).map((trace, index) => ({
    id: `f0000000-0000-4000-8000-${String(page * 10 + index).padStart(12, "0")}`, itemId: trace.itemId, kind: trace.kind ?? "length",
    origin: "hand", points: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }], createdBy: EF, createdAt: "2026-12-09T09:00:00Z", value: trace.value })) }));
  return { pages, sentItemIds: [], viewerId: EF } as unknown as PlanTracesView;
}

describe("the postes a tracé may go to", () => {
  it("offers the postes its measure serves, in the list's order without a clue, never one sent on this plan", () => {
    expect(tracePickPostes(postes, "length", null).map((poste) => poste.itemId)).toEqual([EF, EU]);
    expect(tracePickPostes(postes, "surface", null).map((poste) => poste.itemId)).toEqual([SOL]);
    expect(tracePickPostes(postes, "length", null, [EF.toUpperCase()]).map((poste) => poste.itemId)).toEqual([EU]);
  });

  it("puts first what « Postes compatibles » ranks for the label printed beside the tracé, with why", () => {
    const clue = clueFromLabel("EU - PVC Ø100", { measure: "length", places: [] });
    const ranked = tracePickPostes(postes, "length", clue);
    expect(ranked[0]).toMatchObject({ itemId: EU, unit: "m" });
    expect(ranked[0]!.reasons).toContain("EU");
    expect(ranked.map((poste) => poste.itemId)).toEqual([EU, EF]);
  });

  it("names a poste to create after the first label printed beside it, nothing without one", () => {
    expect(tracePickName({ ...clueFromLabel("EU - PVC Ø100", { measure: "length", places: [] }), printed: "EU - PVC Ø100 / EU Ø100" }))
      .toBe("EU - PVC Ø100");
    expect(tracePickName(null)).toBe("");
  });
});

describe("the total « … et retenir » announces", () => {
  const onPlan = view([{ itemId: EU, page: 1, value: metres(12.5) }, { itemId: EU, page: 3, value: metres(4) },
    { itemId: EF, page: 1, value: metres(99) }, { itemId: EU, page: 2, value: squareMetres(30), kind: "surface" }]);

  it("adds the tracé to the poste's tracés of its measure on this copy, every page, and names their pages", () => {
    const { sum, pages } = tracePickSum(onPlan, EU, picked(metres(3.53)));
    expect(sum).toMatchObject({ total: 20.03, counted: 3 });
    expect(pages).toEqual([1, 3, 2]);
    expect(tracePickSum(onPlan, null, picked(metres(3.53))).sum).toMatchObject({ total: 3.53, counted: 1 });
  });

  it("reads the poste's tracés once written, the tracé laid among them", () => {
    expect(tracePickSaved(onPlan, EU, "length")).toMatchObject({ sum: { total: 16.5, counted: 2 }, pages: [1, 3] });
  });

  it("lie le calcul aux tracés exacts et à la copie, même pour deux métrés de même valeur", async () => {
    const source = { ...onPlan, planLogicalId: EF, planContentSha256: "1".repeat(64) };
    const key = pipeSourceKey(source, EU)!;
    expect(pipeSourceKey({ ...source, pages: [...source.pages].reverse() }, EU)).toBe(key);
    expect(pipeSourceKey({ ...source, planLogicalId: SOL }, EU)).not.toBe(key);
    expect(pipeSourceKey({ ...source, pages: source.pages.map(p => ({ ...p, traces: p.traces.map(t => ({ ...t, id: WC })) })) }, EU)).not.toBe(key);
    expect(pipeSourceKey(source, WC)).toBeNull();
    const ref = await pipeSourceRef(key);
    const note = pipeSourceNote("Mesuré à la main sur le plan", 3, ["EF - Cuivre DN25"], ref);
    expect(note).toContain("Repère imprimé p. 3");
    expect(note.endsWith(ref)).toBe(true);
    expect(pipeSourceNote("Calcul", 2, ["A".repeat(700)], ref)).toHaveLength(500);
  });

  it("offers the total in the poste's unit, said before the gesture, with the tool's note", () => {
    const { sum, pages } = tracePickSum(onPlan, EU, picked(metres(3.53)));
    const offer = tracePickRetain({ unit: "m", measure: "length", sum, pages, refusal: null, entry: null });
    expect(offer).toMatchObject({ kind: "offer", quantity: 20.03, shown: "20,03 m", counted: 3, replaces: null,
      label: "Retenir 20,03 m (3 tracés sur ce plan)" });
    expect(offer.kind === "offer" && offer.note).toContain("3 tracés");
  });

  it("says « Remplacer la saisie » over an entry that says another quantity, nothing to retain over the same", () => {
    const { sum, pages } = tracePickSum(null, EU, picked(metres(3.53)));
    expect(tracePickRetain({ unit: "m", measure: "length", sum, pages, refusal: null, entry: { quantity: 18, unit: "m" } }))
      .toMatchObject({ kind: "offer", replaces: { quantity: 18, unit: "m" }, label: "Remplacer la saisie (18,00 m) par 3,53 m (1 tracé sur ce plan)" });
    expect(tracePickRetain({ unit: "m", measure: "length", sum, pages, refusal: null, entry: { quantity: 3.53, unit: "m" } }))
      .toEqual({ kind: "unavailable", reason: "La saisie de ce plan dit déjà 3,53 m : il n’y a rien à retenir de plus." });
  });

  it("is « Ajouter » alone, with why, where « Retenir » would refuse", () => {
    const { sum, pages } = tracePickSum(null, EU, picked(metres(3.53)));
    expect(tracePickRetain({ unit: "m", measure: "length", sum, pages, refusal: HAND_MEASURE_SENTENCES.noReading, entry: null }))
      .toEqual({ kind: "unavailable", reason: HAND_MEASURE_SENTENCES.noReading });
    expect(tracePickRetain({ unit: "m²", measure: "length", sum, pages, refusal: null, entry: null }))
      .toEqual({ kind: "unavailable", reason: HAND_MEASURE_SENTENCES.unitNotServed });
    // A first tracé of a page whose scale comes with it: its value is read once written.
    const unknown = tracePickSum(null, EU, picked(null));
    expect(tracePickRetain({ unit: "m", measure: "length", sum: unknown.sum, pages: unknown.pages, refusal: null, entry: null }))
      .toEqual({ kind: "unavailable", reason: expect.any(String) });
  });

  it("leaves out what the shared bands leave out, says it in the note, and refuses a surface they could not cut", () => {
    const { sum, pages } = tracePickSum(null, EU, picked(metres(10)));
    const band: SharedBandExclusion = { measure: "length", excluded: 2, traces: [], flagged: 0, countedOn: ["Z2"] };
    const offer = tracePickRetain({ unit: "m", measure: "length", sum, pages, refusal: null, entry: null, band });
    expect(offer).toMatchObject({ kind: "offer", quantity: 8, shown: "8,00 m" });
    expect(offer.kind === "offer" && offer.note).toContain("Z2");
    expect(tracePickRetain({ unit: "m", measure: "length", sum, pages, refusal: null, entry: null, band: { ...band, flagged: 1 } }).kind)
      .toBe("unavailable");
  });

  it("lays the tracé picked in the copy the bands are read on, for the poste chosen", () => {
    const laid = tracePickView(onPlan, TRACE_PICK_DRAFT_ID, picked(metres(3.53)));
    expect(laid?.pages.find((page) => page.page === 2)?.traces.at(-1)).toMatchObject({ id: TRACE_PICK_DRAFT_ID, itemId: TRACE_PICK_DRAFT_ID });
    expect(tracePickView(onPlan, EU, picked(null))).toBe(onPlan);
  });
});

describe("why the tool is greyed", () => {
  const ready = { outside: null, status: "ready" as const, readOnly: null, pointingBlocked: null, planSent: false };
  it("says the plan's reason first, then the tracés' read, the plan sent, the right, the page", () => {
    expect(tracePickUnavailableReason(ready)).toBeNull();
    expect(tracePickUnavailableReason({ ...ready, outside: "Ce poste est masqué.", status: "error" })).toBe("Ce poste est masqué.");
    expect(tracePickUnavailableReason({ ...ready, status: "loading" })).toBe("Chargement des tracés du plan…");
    expect(tracePickUnavailableReason({ ...ready, planSent: true, readOnly: "Lecture seule." })).toBe(HAND_MEASURE_SENTENCES.frozen);
    expect(tracePickUnavailableReason({ ...ready, status: "refused", readOnly: null })).toContain("Droits insuffisants");
    expect(tracePickUnavailableReason({ ...ready, pointingBlocked: HAND_MEASURE_SENTENCES.pageChanged })).toBe(HAND_MEASURE_SENTENCES.pageChanged);
  });
});

describe("what the screen says once chosen", () => {
  it("names where the tracé went and what was retained", () => {
    expect(tracePickDoneSentence({ label: "Réseau EF", created: false, retained: null })).toBe("Tracé ajouté à « Réseau EF ».");
    expect(tracePickDoneSentence({ label: "Chape", created: true, retained: "12,00 m²" }))
      .toBe("Poste « Chape » créé avec ce tracé : 12,00 m² retenus sur ce plan.");
    expect(TRACE_PICK_SENTENCES.tool).toBe("Tracer puis choisir");
  });
});
