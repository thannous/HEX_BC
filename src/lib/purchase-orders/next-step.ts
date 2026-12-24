import type { OrderStatus } from "@/lib/purchase-orders/lifecycle";

/**
 * What comes next on an order of an affaire (TI-691): send it to the supplier, confirm it with the supplier's
 * confirmation as proof, receive it. The page shows the action itself; this names its group for a screen reader.
 */
const NEXT_STEP_TITLES: Record<OrderStatus, string> = {
  draft: "Envoyer le bon au fournisseur",
  sent: "Confirmer la commande",
  confirmed: "Enregistrer la réception",
  received: "Commande reçue",
  canceled: "Bon annulé",
};

/** `toValidate`: the company's circuit asks for an internal validation before a draft is sent. */
export function orderNextStepTitle(status: OrderStatus, toValidate = false): string {
  return status === "draft" && toValidate ? "Valider le bon en interne" : NEXT_STEP_TITLES[status];
}
