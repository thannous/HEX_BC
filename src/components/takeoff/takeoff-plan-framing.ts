import { z } from "zod";
import { modalDialogOpen } from "@/lib/modal-dialog";
import type { PlanFocus } from "@/lib/takeoff/plan-framing";
import type { activeSheet } from "./takeoff-tool-context";
import type { TakeoffToolViewStore } from "./takeoff-tool-view";

export const frameInput = z.strictObject({
  repere: z.uuid().describe("Repère de cadrage de la feuille affichée, renvoyé par lire_contexte_metre ou ouvrir_preuve_ecart."),
  x: z.number().min(0).max(100).describe("Centre horizontal, en % de la feuille entière depuis le bord gauche."),
  y: z.number().min(0).max(100).describe("Centre vertical, en % de la feuille entière depuis le haut."),
  zoom: z.number().min(1).max(12).describe("Grossissement absolu. 1 ajuste la feuille entière, 4 agrandit quatre fois."),
});

const unavailable = { erreur: "Cadrage indisponible. Relisez le contexte du métré et vérifiez la feuille affichée dans l’Atelier." };

function matches(a: PlanFocus, b: PlanFocus) {
  return Math.abs(a.zoom - b.zoom) < 0.0001 && Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
}

export function createPlanFraming(store: TakeoffToolViewStore, read: () => ReturnType<typeof activeSheet>, allowDetail = false) {
  let issued: { owner: object; repere: string } | undefined;
  function visible() {
    const { atelier, atelierFrame: frame } = store.read();
    const sheet = read();
    if (!sheet?.sheet.affiche || !frame || frame.owner !== sheet.owner || modalDialogOpen()) return;
    if (atelier ? !atelier.canLeavePlan() : !allowDetail || store.read().plan !== sheet.owner) return;
    if (issued?.owner !== sheet.owner) issued = { owner: sheet.owner, repere: crypto.randomUUID() };
    return { sheet, frame, cadrage: { repere: issued.repere, lecture: frame.lecture, zoom: frame.position.zoom } };
  }
  return {
    offer() {
      const current = visible();
      return current ? { cadrage: current.cadrage } : {};
    },
    async move(input: unknown, signal: AbortSignal) {
      const parsed = frameInput.safeParse(input);
      if (!parsed.success) return { erreur: "Utilisez le repère de la feuille, x et y de 0 à 100 et un zoom de 1 à 12." };
      const current = visible();
      const visit = store.read().atelier?.visit();
      if (signal.aborted || (!visit && (store.read().atelier || !allowDetail)) || !current || parsed.data.repere !== current.cadrage.repere) return unavailable;
      const { x, y, zoom } = parsed.data;
      const target = zoom === 1 ? { x: 50, y: 50, zoom } : { x, y, zoom };
      if (!current.frame.move(target)) return unavailable;
      // Do not acknowledge a queued movement. Wait for the same visit to paint the requested view.
      const deadline = AbortSignal.any([signal, ...(visit ? [visit.controller.signal] : []), AbortSignal.timeout(10_000)]);
      const locate = () => {
        if (store.read().atelier?.visit() !== visit) return unavailable;
        const next = visible();
        if (!next) return;
        const before = current.sheet.proof;
        const after = next.sheet.proof;
        if (("documentKey" in before && (!("documentKey" in after) || after.documentKey !== before.documentKey)) ||
            after.itemId !== before.itemId || after.answerId !== before.answerId ||
            after.answerRevision !== before.answerRevision || after.page !== before.page) return unavailable;
        if (!matches(next.frame.position, target)) return;
        return next;
      };
      const result = await store.wait(locate, deadline);
      if (!result || "erreur" in result || deadline.aborted) return unavailable;
      const tile = result.frame.pendingDetail?.();
      if (tile) {
        const stopped = Promise.withResolvers<boolean>();
        const cancel = () => stopped.resolve(false);
        deadline.addEventListener("abort", cancel, { once: true });
        const ready = await Promise.race([tile, stopped.promise]);
        deadline.removeEventListener("abort", cancel);
        if (!ready) return unavailable;
      }
      const shown = locate();
      if (!shown || "erreur" in shown || deadline.aborted || shown.frame.pendingDetail?.()) return unavailable;
      return { plan: shown.sheet.sheet, cadrage: shown.cadrage, centre: { x: target.x, y: target.y } };
    },
  };
}
