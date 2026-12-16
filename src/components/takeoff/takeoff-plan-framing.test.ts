// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { focusOffset, planFrame, type PlanFocus } from "@/lib/takeoff/plan-framing";

import { createPlanFraming } from "./takeoff-plan-framing";
import type { activeSheet } from "./takeoff-tool-context";
import { createTakeoffToolViewStore, type TakeoffToolViews } from "./takeoff-tool-view";

const home = { x: 50, y: 50, zoom: 1 };
const target = { x: 28, y: 71, zoom: 4 };

function workshop() {
  const store = createTakeoffToolViewStore();
  const visit = { controller: new AbortController() };
  const move = vi.fn(() => true);
  let owner = {};
  let proof = { itemId: "poste", page: 2, answerId: "lecture", answerRevision: "A" };
  const sheet = { nom: "Plan", page: 2, affiche: true };
  store.publish("atelier", { visit: () => visit, canLeavePlan: () => true } as unknown as TakeoffToolViews["atelier"]);
  const api = createPlanFraming(store, () => ({ sheet, owner, proof } as unknown as ReturnType<typeof activeSheet>));
  function paint(position: PlanFocus, change = {}, pendingDetail?: () => Promise<boolean> | undefined) {
    owner = {};
    proof = { ...proof, ...change };
    return store.publish("atelierFrame", { owner, lecture: "pdf", move, position, pendingDetail });
  }
  const hide = paint(home);
  const reference = api.offer().cadrage!;
  const input = { repere: reference.repere, ...target };
  return { api, input, reference, hide, paint, move, signal: visit.controller.signal, cancel: () => visit.controller.abort() };
}

describe("cadrage sur la feuille affichée", () => {
  it.each(["centre", "corner"] as const)("retrouve la position dans les marges libres (%s)", (anchor) => {
    const fit = 0.39;
    const center = { x: 391, y: 172 };
    for (const size of [{ width: 841, height: 594 }, { width: 594, height: 841 }]) {
      for (const point of [home, target, { x: 0, y: 100, zoom: 12 }, { x: 100, y: 0, zoom: 1.25 }]) {
        const shift = focusOffset(size, fit, point, anchor);
        const initial = fit * (anchor === "centre" ? point.zoom : 1);
        const origin = { x: center.x - size.width * initial / 2 + shift.x, y: center.y - size.height * initial / 2 + shift.y };
        const frame = planFrame(size, center, origin, fit * point.zoom, point.zoom);
        expect(frame.x).toBeCloseTo(point.x);
        expect(frame.y).toBeCloseTo(point.y);
      }
    }
  });

  it("attend le centre demandé puis le détail et renouvelle le repère à la nouvelle peinture", async () => {
    const { api, input, signal, paint, move, reference } = workshop();
    expect(reference).toEqual({ repere: expect.any(String), zoom: 1, lecture: "pdf" });
    const waiting = api.move(input, signal);
    expect(move).toHaveBeenCalledWith(target);
    const tile = Promise.withResolvers<boolean>();
    let pending = true;
    const detail = vi.fn(() => pending ? tile.promise : undefined);
    paint(target, {}, detail);
    await vi.waitFor(() => expect(detail).toHaveBeenCalled());
    pending = false;
    tile.resolve(true);
    await expect(waiting).resolves.toEqual({ plan: { nom: "Plan", page: 2, affiche: true },
      cadrage: { ...reference, zoom: 4, repere: expect.not.stringMatching(reference.repere) }, centre: { x: 28, y: 71 } });
    await expect(api.move(input, signal)).resolves.toHaveProperty("erreur");
    expect(move).toHaveBeenCalledTimes(1);
  });

  it.each([{ answerRevision: "B" }, { answerId: "autre" }, { itemId: "autre" }, { page: 3 }])(
    "refuse une autre preuve en cours de cadrage %o", async change => {
      const { api, input, signal, paint } = workshop();
      const waiting = api.move(input, signal);
      paint(target, change);
      await expect(waiting).resolves.toHaveProperty("erreur");
    });

  it("refuse les coordonnées invalides, une feuille masquée ou un déplacement interrompu", async () => {
    const { api, input, signal, hide, move, cancel } = workshop();
    for (const values of [{ x: -1 }, { y: 101 }, { zoom: 13 }, { zoom: 0 }, { cote: 15 }]) {
      await expect(api.move({ ...input, ...values }, signal)).resolves.toHaveProperty("erreur");
    }
    expect(move).not.toHaveBeenCalled();
    const waiting = api.move(input, signal);
    hide();
    expect(api.offer()).toEqual({});
    cancel();
    await expect(waiting).resolves.toHaveProperty("erreur");
  });
});
