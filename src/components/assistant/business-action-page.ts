"use client";

import type { PricingRoundController } from "@/components/estimates/editor/pricing-round-controller";
import { readPricingReceipt } from "@/components/estimates/editor/pricing-receipt";
import type { TakeoffReviewController } from "@/components/takeoff/takeoff-review-controller";
import { businessItemRevision, type BusinessCommand, type BusinessScope } from "@/lib/assistant/business-command";
import type { BusinessTarget } from "@/lib/assistant/business-target-server";
import { modalDialogOpen } from "@/lib/assistant/dock-presentation";
import { assistantPageDestinationLink } from "@/lib/assistant/page-context";
import { memberIsTyping } from "@/lib/webmcp/ui-agent-policy";

export type BusinessControllers = { round: PricingRoundController | null; review: TakeoffReviewController | null };
export type BusinessReceipt = { erreur: string } | { message: string; etat: string };

export const changedPage = "La page ou la sélection a changé. Relancez la demande depuis la vue actuelle.";
export const occupied = "Terminez la saisie ou la confirmation en cours avant de reprendre cette demande.";

/** Derive the address locally. There is no tool accepting a URL. */
export function businessPath(target: BusinessTarget) {
  return target.page === "devis"
    ? "/dashboard/estimates/" + target.versionId + (target.editor ? "/edit" : "")
    : assistantPageDestinationLink(target.projectId, target.page).href;
}

export function targetName(target: BusinessTarget) {
  return [target.project, target.reference, target.page === "devis" ? "V" + target.number : null].filter(Boolean).join(" · ");
}

export function sameDestination(left: BusinessTarget, right: BusinessTarget) {
  return left.projectId === right.projectId && businessPath(left) === businessPath(right) && targetName(left) === targetName(right)
    && (left.page !== "devis" || right.page === "devis" && left.revision === right.revision)
    && (left.page !== "metre" || right.page === "metre" && JSON.stringify(left.item) === JSON.stringify(right.item));
}

async function prepareItem(
  review: TakeoffReviewController, item: NonNullable<Extract<BusinessTarget, { page: "metre" }>["item"]>,
  command: BusinessCommand, signal: AbortSignal, fromAgent: boolean,
) {
  const prior = review.shownDetail();
  if (typeof prior !== "string" && prior.confirming) return { erreur: occupied };
  if (typeof prior === "string" || prior.line.itemId !== item.id || command.action === "verifier_ecarts") {
    const refusal = await review.start(item.section, { id: item.id, gap: item.gap, signal });
    if (refusal) return { erreur: refusal };
  }
  const decision = command.action === "preparer_mesure";
  const shown = await review.store.wait(() => {
    const detail = review.shownDetail();
    if (typeof detail === "string" || detail.line.itemId !== item.id) return;
    if (!detail.decision.shown && detail.decision.pending) return;
    const plan = review.store.read().plan;
    const current = plan?.query === detail.query && plan.identity === detail.planIdentity ? plan : null;
    if (decision && !current?.painted && !current?.unavailable) return;
    return { detail, plan: current };
  }, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
  if (signal.aborted) return { erreur: changedPage };
  if (!shown) return { erreur: "La fiche ou sa preuve n’a pas fini de s’afficher. Vérifiez le poste à l’écran." };
  const { detail, plan } = shown;
  const { line } = detail;
  if (review.shownDetail() !== detail || businessItemRevision(line.targets) !== item.revision ||
      line.label !== item.label || (line.observed?.quantity ?? null) !== item.observed ||
      (line.reference?.quantity ?? null) !== item.reference) return { erreur: "Le poste a changé. Relisez la fiche avant de poursuivre." };
  if (command.action === "verifier_ecarts") {
    return { etat: "fiche_affichee", message: "Fiche ouverte · " + item.label, poste: item.label,
      plan_affiche: Boolean(plan?.painted), quantite: item.observed, dpgf: item.reference };
  }
  if (!detail.decision.shown) return { erreur: detail.decision.message };
  if (decision && !plan?.painted) return { erreur: "Le plan n’est pas affiché. Vérifiez la preuve avant de retenir la mesure." };
  if (memberIsTyping() || modalDialogOpen()) return { erreur: occupied };
  const refusal = item.proposal
    ? review.prepare({ type: "prepare", itemId: line.itemId, gesture: "enter_quantity", prefill: { dpgf: item.proposal, ...(fromAgent && { fromAgent }) } })
    : review.prepare({ type: "prepare", itemId: line.itemId, gesture: "accept_measured", prefill: {} });
  if (refusal) return { erreur: refusal };
  const retention = decision ? detail.retention : null;
  const deadline = Date.now() + 1_500;
  while (!signal.aborted && Date.now() < deadline) {
    const now = review.shownDetail();
    if (typeof now === "string" || now.line.itemId !== item.id || businessItemRevision(now.line.targets) !== item.revision) break;
    const opened = retention
      ? document.querySelector<HTMLElement>("[data-assistant-retention]")?.dataset.assistantRetention === retention.revision
      : now.confirming && modalDialogOpen();
    if (opened) {
      const quantity = item.proposal?.quantity ?? retention?.quantity ?? line.observed?.quantity;
      const unit = item.proposal?.unit ?? retention?.unit ?? line.observed?.unit;
      const source = item.proposal ? "DPGF" : "Mesure";
      return { etat: "confirmation_attendue", enregistre: false, poste: item.label, source, quantite: quantity, unite: unit,
        page: plan?.painted ? detail.planIdentity.page : null, controles_manuels: retention?.checks,
        message: source + (quantity != null ? " · " + quantity.toLocaleString("fr-FR") + " " + (unit || "") : "")
          + ". Confirmation ouverte. Vérifiez les justificatifs et confirmez vous-même." };
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return { erreur: "L’ouverture de la confirmation n’a pas pu être vérifiée. Contrôlez la fiche avant toute décision." };
}

export async function runBusinessAction(
  target: BusinessTarget, command: BusinessCommand, scope: BusinessScope, controllers: BusinessControllers, signal: AbortSignal, fromAgent = false,
): Promise<BusinessReceipt> {
  if (signal.aborted) return { erreur: changedPage };
  if ("totals" in target && target.totals) {
    const { ht, ttc, currency, basis, warnings } = target.totals;
    return { etat: "totaux_lus", message: [targetName(target) + " · " + ht + " HT · " + ttc + " TTC", ...warnings].join(" "),
      ...{ total_ht: ht, total_ttc: ttc, devise: currency, base: basis, revision: target.revision, avertissements: warnings } };
  }
  if (businessPath(target) !== window.location.pathname) return { erreur: changedPage };
  if (command.action.startsWith("ouvrir_")) return { etat: "page_ouverte", message: "Page ouverte · " + targetName(target) };
  if (memberIsTyping() || modalDialogOpen()) return { erreur: occupied };
  if (target.page === "metre" && target.item && controllers.review?.projectId === target.projectId) {
    return prepareItem(controllers.review, target.item, command, signal, fromAgent);
  }
  const { round } = controllers;
  if (target.page !== "devis" || round?.versionId !== target.versionId) return { erreur: changedPage };
  const menu = command.action === "menu_ligne";
  const selected = !command.libelle && scope.versionId === target.versionId ? scope.lineId : undefined;
  const line = round.findLine(command.libelle ?? null, target.revision, menu ? "menu" : "simulate", selected, command.lot);
  if (typeof line === "string") return { erreur: line };
  if (menu) {
    const { showEstimateLineMenu } = await import("@/components/webmcp/UiAgentBridge");
    const opened = await showEstimateLineMenu(line, () => window.location.pathname === businessPath(target) &&
      !modalDialogOpen() && round.isCurrentLine(line), signal);
    return opened ? { etat: "menu_ouvert", message: "Menu ouvert · " + line.title + ". Choisissez vous-même une action." }
      : { erreur: "Le menu de cette ligne n’est pas disponible dans la vue actuelle. Aucune action choisie." };
  }
  const refusal = await round.prepare(line.id, { type: "cheapest" }, signal);
  if (refusal) return { erreur: refusal };
  return readPricingReceipt(round, line.id, signal);
}
