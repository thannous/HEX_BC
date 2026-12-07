import type {
  EstimatePurchaseOrderDraftBlockedLine,
  EstimatePurchaseOrderDraftBlockedReason,
  EstimatePurchaseOrderStatus,
} from "@/lib/estimates/purchase-order-draft-contracts";
import type { PurchaseOrderReadiness } from "@/lib/estimates/purchase-order-readiness";

export function orderStatusLabel(status: EstimatePurchaseOrderStatus) {
  const labels: Record<EstimatePurchaseOrderStatus, string> = {
    draft: "Brouillon",
    sent: "Envoyée",
    confirmed: "Confirmée",
    received: "Reçue",
    canceled: "Annulée",
    deleted: "Supprimée",
  };
  return labels[status];
}

export function getReadyBadgeVariant(
  status: PurchaseOrderReadiness["status"],
) {
  switch (status) {
    case "ready":
    case "prepared":
      return "success";
    case "warning":
      return "warning";
    case "blocked":
      return "danger";
    case "waiting":
    case "checking":
    case "unavailable":
      return "neutral";
  }
}

export function getReadyBadgeLabel(
  status: PurchaseOrderReadiness["status"],
) {
  switch (status) {
    case "ready":
      return "Prêt";
    case "prepared":
      return "Déjà préparé";
    case "warning":
      return "Partiellement prêt";
    case "blocked":
      return "À fiabiliser";
    case "waiting":
      return "En attente";
    case "checking":
      return "Vérification";
    case "unavailable":
      return "Indisponible";
  }
}

export function formatReasonLabel(reason: EstimatePurchaseOrderDraftBlockedReason) {
  switch (reason) {
    case "selection_missing":
      return "Choix fournisseur à confirmer";
    case "stale":
      return "Prix à revalider";
    case "ambiguous":
      return "Arbitrage fournisseur nécessaire";
    case "no_price":
      return "Aucun prix fournisseur exploitable";
    case "missing_quantity":
      return "Quantité à compléter";
    case "invalid_quantity":
      return "Quantité invalide (trois décimales maximum)";
    case "amount_out_of_range":
      return "Montant hors limites";
    case "missing_unit_price":
      return "Prix de ligne incomplet";
    case "supplier_offer_ineligible":
      return "Conditions fournisseur à revalider";
  }
}

export function formatReasonSummary(
  reason: EstimatePurchaseOrderDraftBlockedReason,
  count: number,
) {
  const label = formatReasonLabel(reason);
  return `${count} ${label.toLowerCase()}`;
}

export function buildBlockedReasonCounts(
  blockedLines: EstimatePurchaseOrderDraftBlockedLine[],
) {
  const counts = new Map<EstimatePurchaseOrderDraftBlockedReason, number>();
  blockedLines.forEach((line) => {
    counts.set(line.reason, (counts.get(line.reason) ?? 0) + 1);
  });
  return Array.from(counts.entries());
}
