import { readTakeoffEnvelope } from "@/lib/takeoff/client-http";
import {
  takeoffPageContributionsResponseSchema,
  type TakeoffPageContributionsResponse,
} from "@/lib/takeoff/page-contributions-contracts";

// TI-682 lot D: the read of the pages already in the estimate, for the review and the application.

const FAILURE = "Impossible de vérifier les pages déjà au devis.";

/** `versionId`: the estimate version the review shows (the takeoff's own, or a copy it was carried over into). */
export function fetchTakeoffJobPageContributions(jobId: string, versionId: string, options: { signal?: AbortSignal } = {}): Promise<TakeoffPageContributionsResponse> {
  return readTakeoffEnvelope(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/page-contributions?version_id=${encodeURIComponent(versionId)}`,
    { method: "GET", signal: options.signal }, takeoffPageContributionsResponseSchema, FAILURE);
}
