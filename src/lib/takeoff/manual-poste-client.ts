import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { manualPosteAllowedSchema, manualPosteResultSchema, type ManualPosteRequest } from "@/lib/takeoff/manual-poste-contracts";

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

/** Whether the analysis of the plan shown takes a poste pointed on it (« Créer et pointer »). */
export function readManualPosteAllowed(projectId: string, jobId: string) {
  return callTakeoffApi(`/api/affaires/${encodeURIComponent(projectId)}/takeoff/manual-postes?analyse=${encodeURIComponent(jobId)}`,
    { method: "GET", cache: "no-store" }, manualPosteAllowedSchema, "Impossible de vérifier l’analyse de ce plan.",
    TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}
