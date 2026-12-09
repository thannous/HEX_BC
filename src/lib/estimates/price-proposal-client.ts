import { requestJson } from "@/lib/estimates/client-requests";
import { getEstimateDraftLockSessionId } from "@/lib/estimates/draft-lock-session-client";
import { ESTIMATE_DRAFT_LOCK_SESSION_HEADER } from "@/lib/estimates/lock-session";
import {
  priceProposalApplySchema, priceProposalPreviewSchema, type PriceProposalApplyInput, type PriceProposalApplyResult,
  type PriceProposalPreview,
} from "@/lib/estimates/price-proposal-contracts";

/**
 * « Proposer les prix » : recherche sans écriture (TI-808). Le verrou de la page accompagne la demande : le serveur fait
 * simuler chaque prix par l'écrivain de lot, qui n'accepte que la page qui tient le brouillon.
 */
export async function previewEstimatePriceProposals(versionId: string): Promise<PriceProposalPreview> {
  return requestJson(
    `/api/estimates/${versionId}/price-proposals/preview`,
    { method: "POST", headers: { "Content-Type": "application/json",
      [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: getEstimateDraftLockSessionId(versionId) }, body: "{}" },
    "Impossible de rechercher les prix.",
    (value) => priceProposalPreviewSchema.parse(value)
  );
}

/** Prix proposés confirmés : une écriture atomique de l'éditeur, au jeton du brouillon. */
export async function applyEstimatePriceProposals(versionId: string, input: PriceProposalApplyInput,
  updatedAt: string): Promise<PriceProposalApplyResult> {
  return requestJson(
    `/api/estimates/${versionId}/price-proposals`,
    { method: "POST", headers: { "Content-Type": "application/json", "If-Match": updatedAt }, body: JSON.stringify(input) },
    "Impossible d’appliquer les prix.",
    (value) => priceProposalApplySchema.parse(value),
    { mutation: { versionId, structural: true } }
  );
}
