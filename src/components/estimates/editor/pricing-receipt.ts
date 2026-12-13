import type { PricingRoundController, PricingRoundProposal } from "./pricing-round-controller";
import { formatSupplierPrice } from "../supplier-comparison-amounts";

/** Only figures returned by the engine. A purchase price is never a selling total. */
export function pricingReceipt(proposal: PricingRoundProposal, visible: boolean) {
  const format = (cents: number | null) => cents === null ? null : formatSupplierPrice(cents, proposal.currency);
  const amounts = (values: PricingRoundProposal["after"]) => ({
    revient_ligne_ht: format(values.cost), vente_ligne_ht: format(values.line), total_devis_ht: format(values.total),
  });
  const after = amounts(proposal.after);
  return {
    etat: visible ? "confirmation_attendue" : "simulation_non_visible",
    ligne: proposal.lineId, libelle: proposal.title.slice(0, 100), revision: proposal.token,
    carte_visible: visible, enregistre: false, devise: proposal.currency, source: "moteur du devis",
    ...(proposal.offer ? { offre: { fournisseur: proposal.offer.supplier.slice(0, 80),
      prix_achat_ht: proposal.offer.price, unite: proposal.offer.unit, ancienne: proposal.offer.stale,
      transport: proposal.offer.transport === "included" ? "inclus" : proposal.offer.transport === "excluded" ? "hors transport" : "non renseigné",
    } } : {}),
    avant: amounts(proposal.before), apres: after,
    message: (visible ? "Simulation affichée." : "Simulation calculée. Ouvrez la carte de chiffrage dans l’assistant pour la vérifier.")
      + " Total HT du devis simulé " + after.total_devis_ht + ". Rien n’est enregistré. Seul le chiffreur peut cliquer sur « Appliquer ».",
  };
}

/** Wait for React to present this exact proposal. A closed dock or a replaced proposal is never a visible result. */
export async function readPricingReceipt(controller: PricingRoundController, lineId: string, signal: AbortSignal, waitMs = 8000) {
  const proposal = controller.store.read()?.proposal;
  if (!proposal || proposal.lineId !== lineId) return { erreur: "La proposition n’est plus disponible." };
  const deadline = Date.now() + waitMs;
  do {
    if (signal.aborted || controller.store.read()?.proposal?.id !== proposal.id) return { erreur: "La simulation a été interrompue." };
    const control = document.querySelector<HTMLElement>('[data-assistant-simulation="' + proposal.id + '"]');
    if (control && !control.closest("[hidden], [inert]") && control.getClientRects().length > 0) return pricingReceipt(proposal, true);
    if (Date.now() >= deadline) return pricingReceipt(proposal, false);
    await new Promise(resolve => setTimeout(resolve, 40));
  } while (true);
}
