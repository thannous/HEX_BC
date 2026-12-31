import type { ScopedMutator } from "swr";

import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import {
  manualPosteAllowedSchema,
  manualPosteRemovalPreviewSchema,
  manualPosteRemovalResultSchema,
  manualPosteResultSchema,
  type ManualPosteRemovalRequest,
  type ManualPosteRequest, type UsePosteOnPlan,
} from "@/lib/takeoff/manual-poste-contracts";

/**
 * A network failure or a lost answer: the poste may have been added. Sent again with the same intention key, the same
 * poste is answered, never a second one.
 */
export const MANUAL_POSTE_UNANSWERED = "La réponse du serveur n’est pas arrivée. Vérifiez votre connexion puis réessayez : "
  + "le poste ne sera pas ajouté deux fois.";

/** « Créer et pointer »: the poste added to the list and counted in the analysis named, on its plan. */
export function createManualPoste(projectId: string, request: ManualPosteRequest) {
  return callTakeoffApi(`/api/affaires/${encodeURIComponent(projectId)}/takeoff/manual-postes`,
    { method: "POST", body: JSON.stringify(request) }, manualPosteResultSchema, MANUAL_POSTE_UNANSWERED,
    TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}

/**
 * Reads again what a poste added changes: the affaire's poste tables and their finds, and its quantity review. A failed
 * read leaves the lists as they were: the poste is added all the same.
 */
export function refreshPosteLists(mutate: ScopedMutator, projectId: string) {
  return mutate((key) => Array.isArray(key)
    && ((key[2] === projectId && (key[0] === "item-table" || key[0] === "unlisted-finds"))
      || (key[0] === "affaire-quantity-review" && key[1] === projectId))).catch(() => undefined);
}

/** Whether the analysis of the plan shown takes a poste pointed on it (« Créer et pointer »). */
export function readManualPosteAllowed(projectId: string, jobId: string) {
  return callTakeoffApi(`/api/affaires/${encodeURIComponent(projectId)}/takeoff/manual-postes?analyse=${encodeURIComponent(jobId)}`,
    { method: "GET", cache: "no-store" }, manualPosteAllowedSchema, "Impossible de vérifier l’analyse de ce plan.",
    TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

/** A lost answer to « Supprimer ce poste »: sent again with the same intention key, the same removal is answered. */
export const MANUAL_POSTE_REMOVAL_UNANSWERED = "La réponse du serveur n’est pas arrivée. Vérifiez votre connexion puis réessayez : "
  + "le poste ne sera pas supprimé deux fois.";

const manualPostePath = (projectId: string, itemId: string) =>
  `/api/affaires/${encodeURIComponent(projectId)}/takeoff/manual-postes/${encodeURIComponent(itemId)}`;

/** What « Supprimer ce poste » would take with it, or why the poste stays. */
export function readManualPosteRemoval(projectId: string, itemId: string) {
  return callTakeoffApi(manualPostePath(projectId, itemId), { method: "GET", cache: "no-store" }, manualPosteRemovalPreviewSchema,
    "Impossible de vérifier ce poste.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

/** « Supprimer ce poste », as the member confirmed it. */
export function removeManualPoste(projectId: string, itemId: string, request: ManualPosteRemovalRequest) {
  return callTakeoffApi(manualPostePath(projectId, itemId), { method: "DELETE", body: JSON.stringify(request) },
    manualPosteRemovalResultSchema, MANUAL_POSTE_REMOVAL_UNANSWERED, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}

/** Repeating the same request reopens the existing answer, without revising the list. */
export function reusePosteOnPlan(projectId: string, itemId: string, request: UsePosteOnPlan) {
  return callTakeoffApi(manualPostePath(projectId, itemId), { method: "POST", body: JSON.stringify(request) },
    manualPosteResultSchema, MANUAL_POSTE_UNANSWERED, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}
