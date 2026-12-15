import { itemDpgfProposal } from "@/lib/takeoff/item-dpgf-proposal";
import { modalDialogOpen } from "@/lib/modal-dialog";
import { ITEM_TABLE_PARAM_PREFIX, readItemDetailAddress } from "@/lib/takeoff/item-detail-address";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";

import { atelierCountProof, atelierProofs, type AtelierReviewNavigation } from "./atelier-review-navigation";
import { cut } from "./takeoff-tool-readings";
import type { TakeoffToolViews } from "./takeoff-tool-view";

const unavailable = { erreur: "La vue du métré n’est pas à jour. Attendez son affichage puis relisez le contexte." };
const pagination = (page: { total: number; offset?: number; lines: unknown[] }) => ({
  totalVue: page.total, premiereLigne: page.lines.length ? (page.offset ?? 0) + 1 : null, lignesChargees: page.lines.length,
});
const name = (value?: string | null) => value ? cut(value, 70) : null;

/** Never infer a displayed sheet from the URL alone. The painter must belong to this visit and answer. */
export function readTakeoffContext(projectName: string | undefined, params: URLSearchParams, views: Partial<TakeoffToolViews>,
  atelier: AtelierReviewNavigation | undefined, hasResults: boolean, enabled: boolean) {
  const { table, detail, plan, atelierPlan } = views;
  const query = params.toString();
  const { scope, filter } = readItemTableAddress(params, ITEM_TABLE_PARAM_PREFIX);
  const lots = filter.sections ?? [];
  const actions = ["auditer_metre"];
  const common = {
    affaire: name(projectName), portee: scope.kind, lots: lots.slice(0, 4).map(lot => cut(lot, 60)),
    autresLots: Math.max(lots.length - 4, 0), filtreEcarts: filter.gap === "review", actions,
  };
  if (atelier) {
    if (!atelier.current() || atelier.query !== query) return unavailable;
    const line = atelier.selected();
    if (atelier.workshop && !line) return unavailable;
    const visit = atelier.visit();
    const proof = line && (params.get("comptage") === "1"
      ? atelierCountProof(line, params.get("lecture") ?? "", Number(params.get("feuille")))
      : atelierProofs(line).find(atelier.currentProof));
    const sheet = atelier.workshop && proof && atelier.currentProof(proof) && visit?.query === query && !visit.controller.signal.aborted &&
      atelierPlan?.query === query && atelierPlan.visitId === visit.id && atelierPlan.answerRevision === proof.answerRevision
      ? { nom: name(atelierPlan.name), page: proof.page, affiche: atelierPlan.painted && !atelierPlan.unavailable } : null;
    const canLeave = atelier.canLeavePlan();
    if (canLeave) actions.push("filtrer_ecarts_metre");
    if (hasResults) {
      actions.push("lister_preuves_poste");
      if (canLeave) actions.push("ouvrir_preuve_ecart");
    }
    return { ...common, vue: atelier.workshop ? "atelier" : "revue", ...pagination(atelier.data.page),
      selection: line ? 1 : 0, libellePoste: name(line?.label), lotPoste: name(line?.sectionPath[0]), feuille: sheet };
  }

  const address = readItemDetailAddress(params);
  if (address.kind === "invalid") return unavailable;
  if (address.kind === "detail") {
    if (detail?.query !== query || !("line" in detail) || detail.line.itemId !== address.address.itemId) return unavailable;
    const { line, queue } = detail;
    if (!detail.confirming && !modalDialogOpen()) {
      actions.push("filtrer_ecarts_metre");
      if (enabled && (!queue || queue.index + 1 < queue.total)) actions.push("poste_suivant");
      if (enabled && detail.canDecide && detail.decision.shown && detail.offered.length) actions.push("preparer_decision_poste");
      if (enabled && detail.canDecide && detail.offered.includes("enter_quantity") && itemDpgfProposal(line)) {
        actions.push("proposer_quantite_dpgf");
      }
    }
    const sheet = plan?.query === query && plan.identity === detail.planIdentity && plan.identity.itemId === line.itemId
      ? { nom: name(plan.name), page: plan.identity.page, affiche: plan.painted && !plan.unavailable } : null;
    return { ...common, vue: "detail", totalVue: queue?.total ?? null, premiereLigne: null, lignesChargees: null, selection: 1,
      libellePoste: name(line.label), lotPoste: name(line.sectionPath[0]), feuille: sheet };
  }
  if (table?.query !== query || !("page" in table)) return unavailable;
  actions.push("filtrer_ecarts_metre");
  if (hasResults) actions.push("lister_preuves_poste", "ouvrir_preuve_ecart");
  return { ...common, vue: "tableau", ...pagination(table.page), selection: table.selected ?? null,
    libellePoste: null, lotPoste: null, feuille: null };
}
