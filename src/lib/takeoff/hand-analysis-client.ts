import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { handAnalysisPlansSchema, handAnalysisResultSchema, type HandAnalysisRequest } from "@/lib/takeoff/hand-analysis-contracts";

/**
 * A network failure or a lost answer: the plan may have been opened. Sent again with the same intention key, the same
 * analysis is answered, never a second one.
 */
export const HAND_ANALYSIS_UNANSWERED = "La réponse du serveur n’est pas arrivée. Vérifiez votre connexion puis réessayez : "
  + "le plan ne sera pas ouvert deux fois.";

const path = (projectId: string) => `/api/affaires/${encodeURIComponent(projectId)}/takeoff/hand-analyses`;

/** The affaire's plans for « Mesurer ce plan à la main », for the member of the session. */
export function readHandAnalysisPlans(projectId: string, signal?: AbortSignal) {
  return callTakeoffApi(path(projectId), { method: "GET", cache: "no-store", signal }, handAnalysisPlansSchema,
    "Impossible de lire les plans à mesurer à la main.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);
}

/** « Mesurer ce plan à la main »: the plan opened without any automatic reading. */
export function openHandAnalysis(projectId: string, request: HandAnalysisRequest) {
  return callTakeoffApi(path(projectId), { method: "POST", body: JSON.stringify(request) }, handAnalysisResultSchema,
    HAND_ANALYSIS_UNANSWERED, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}
