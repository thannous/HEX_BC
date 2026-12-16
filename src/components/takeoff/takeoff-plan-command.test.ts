// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PlanCommand } from "@/lib/assistant/takeoff-review-contract";
import { fixtureItemTable, fixturePoste } from "@/lib/takeoff/item-table.test-fixtures";
import { locatePlanLabel, type PlanLabelResult } from "./locate-plan-label";
import type { PlanMark } from "./plan-mark-view";
import { currentPlanRef, executePlanCommand, previewBox, runPlanCommand } from "./takeoff-plan-command";
import { createTakeoffToolViewStore } from "./takeoff-tool-view";

vi.mock("./locate-plan-label", () => ({ locatePlanLabel: vi.fn() }));

const lookup = vi.mocked(locatePlanLabel);
const box = { x0: 0.1, y0: 0.25, x1: 0.15, y1: 0.29 };
const one = { status: "ok", hits: [{ label: "WC", box }], total: 1 } as const;
const size = { width: 2000, height: 1000 };

function detail() {
  const store = createTakeoffToolViewStore();
  const line = fixtureItemTable({ items: [fixturePoste(1, "Sanitaires")], readings: [] }).page.lines[0];
  const query = "poste=" + line.itemId;
  window.history.replaceState(null, "", "/takeoff?" + query);
  const identity = { itemId: line.itemId, planRequest: "a", documentKey: "a", page: 2 };
  const owner = { query, identity, painted: true, unavailable: null, name: "RDC" };
  store.publish("detail", { line, query, planName: owner.name, planIdentity: identity, decision: { shown: true },
    queue: null, canDecide: false, confirming: false, offered: [], actions: { move: vi.fn(), prepare: vi.fn(), evidence: vi.fn() } });
  store.publish("plan", owner);
  let draft: PlanMark | null = null;
  const preview = vi.fn((mark: PlanMark | null) => { draft = mark; return true; });
  const current = () => draft;
  const surface = { owner, size, sheet: {}, current, preview };
  store.publish("planMark", surface);
  const repere = currentPlanRef(store);
  if (!repere) throw new Error("Feuille non disponible");
  const action = (gesture: Omit<PlanCommand, "type" | "repere">): PlanCommand => ({ type: "plan", repere, ...gesture });
  const change = () => {
    const next = { ...owner };
    store.publish("plan", next);
    store.publish("planMark", { ...surface, owner: next });
  };
  return { store, preview, current, action, change };
}

afterEach(() => {
  lookup.mockReset();
  window.history.replaceState(null, "", "/");
});

describe("Commandes sur la feuille affichée", () => {
  it("change seulement l’outil Gomme sans offrir de suppression et respecte le refus du plan", async () => {
    const { store, action, preview, change } = detail();
    const enable = action({ geste: "gomme" });
    const pause = action({ geste: "quitter_gomme" });
    expect(await executePlanCommand(store, enable)).toHaveProperty("erreur");
    const eraser = { active: false, change: vi.fn<() => string | null>(() => null) };
    store.publish("planMark", { ...store.read().planMark!, eraser });
    eraser.change.mockReturnValueOnce("Lecture seule.");
    expect(await executePlanCommand(store, enable)).toEqual({ erreur: "Lecture seule." });
    expect(await executePlanCommand(store, enable)).toMatchObject({ etat: "gomme_active", enregistre: false, compte: false });
    expect(eraser.change).toHaveBeenLastCalledWith(true);
    eraser.active = true;
    expect(await executePlanCommand(store, action({ geste: "entourer", x: 20, y: 80 }))).toHaveProperty("erreur");
    expect(await executePlanCommand(store, pause)).toMatchObject({ etat: "gomme_quittee" });
    expect(eraser.change).toHaveBeenLastCalledWith(false);
    change();
    expect(await executePlanCommand(store, enable)).toHaveProperty("erreur");
    expect(eraser.change).toHaveBeenCalledTimes(3);
    expect(preview).not.toHaveBeenCalled();
  });

  it("lie un avertissement au plan et le retire au succès, même depuis un autre canal", async () => {
    const { store, action, current } = detail();
    const spoken = action({ geste: "entourer", texte: "toilettes" });
    lookup.mockResolvedValueOnce({ status: "no_text" });
    expect(await runPlanCommand(store, spoken)).toContain("Aucun texte");
    expect(store.read().planNotice?.repere).toBe(spoken.repere);
    expect(current()).toBeNull();
    expect(await executePlanCommand(store, action({ geste: "entourer", x: 45, y: 30 })))
      .toMatchObject({ etat: "apercu", forme: "entourer", x: 45, y: 30, compte: false, enregistre: false });
    expect(store.read().planNotice).toBeNull();
    const original = current()!.box;
    expect(await runPlanCommand(store, action({ geste: "losange" }))).toBeNull();
    expect(current()).toMatchObject({ kind: "diamond", box: original });
    expect(await runPlanCommand(store, action({ geste: "effacer" }))).toBeNull();
    expect(current()).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("ne choisit aucun WC en cas de doublon puis suit le rang explicite", async () => {
    const { store, preview, action, current } = detail();
    const hits = [...one.hits, { label: "WC PMR", box: { ...box, x0: 0.6, x1: 0.65 } }];
    const result = { status: "ok" as const, total: hits.length, hits };
    lookup.mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, selected: hits[1] });
    const circle = action({ geste: "entourer", texte: "WC" });
    expect(await executePlanCommand(store, circle)).toMatchObject({ total: 2, choix: [{ occurrence: 1 }, { occurrence: 2 }] });
    expect(preview).not.toHaveBeenCalled();
    expect(await executePlanCommand(store, { ...circle, occurrence: 2 })).toMatchObject({ x: 62.5, y: 27 });
    expect(current()).toMatchObject({ kind: "circle", label: "WC PMR" });
  });

  it.each(["feuille", "adresse", "brouillon", "annulation"])("invalide une lecture en cours après changement de %s", async mode => {
    const { store, action, preview, change } = detail();
    const pending = Promise.withResolvers<PlanLabelResult>();
    lookup.mockReturnValueOnce(pending.promise);
    const command = action({ geste: "entourer", texte: "WC" });
    const controller = new AbortController();
    const result = executePlanCommand(store, command, controller.signal);
    await expect(executePlanCommand(store, action({ geste: "encadrer", x: 20, y: 70 }))).resolves.toHaveProperty("erreur");
    if (mode === "feuille") change();
    if (mode === "adresse") window.history.replaceState(null, "", "/autre");
    if (mode === "brouillon") preview({ kind: "diamond", box, label: "Autre" });
    if (mode === "annulation") controller.abort();
    pending.resolve({ ...one, hits: [...one.hits] });
    expect(await result).toHaveProperty("erreur");
    expect(preview).toHaveBeenCalledTimes(mode === "brouillon" ? 1 : 0);
    if (mode === "feuille") {
      expect(currentPlanRef(store)).not.toBe(command.repere);
      await expect(runPlanCommand(store, command)).resolves.toContain("feuille a changé");
      expect(store.read().planNotice).toBeFalsy();
    }
  });

  it("garde un cercle rond près du bord d’une feuille paysage", () => {
    const mark = previewBox(size, { x: 0.99, y: 0 }, undefined, 12);
    expect(mark.x1).toBeCloseTo(1);
    expect(mark.y0).toBe(0);
    expect((mark.x1 - mark.x0) * size.width).toBeCloseTo((mark.y1 - mark.y0) * size.height);
  });
});
