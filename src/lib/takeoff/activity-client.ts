// The affaire needs the activity list and dossier sync without the
// schemas for editing or sending measures.
import { requestTakeoffJson } from "@/lib/takeoff/client-http";
import type { TakeoffActivityCenterResponse } from "@/lib/takeoff/types";

export async function reconcileProjectPlanDossier(projectId: string): Promise<boolean> {
  const response = await requestTakeoffJson<{ changed: boolean }>(
    `/api/affaires/${encodeURIComponent(projectId)}/intake/reconcile-plans`,
    { method: "POST" },
    "Impossible d'actualiser les pièces manquantes de l'affaire."
  );
  return response.changed;
}

/* ─── Activity Center API (V3-007) ─── */

export async function fetchTakeoffActivityCenter(
  projectId: string,
  filters: {
    versionId?: string | null;
    lot?: string | null;
    planSetId?: string | null;
    status?: string | null;
    level?: string | null;
    period?: string | null;
    jobId?: string | null;
    limit?: number;
    offset?: number;
    completionsOffset?: number;
    view?: "tracking";
  }
): Promise<TakeoffActivityCenterResponse> {
  const params = new URLSearchParams();
  params.set("project_id", projectId);
  if (filters.versionId) params.set("versionId", filters.versionId);
  if (filters.lot) params.set("lot", filters.lot);
  if (filters.planSetId) params.set("planSetId", filters.planSetId);
  if (filters.status) params.set("status", filters.status);
  if (filters.level) params.set("level", filters.level);
  if (filters.period) params.set("period", filters.period);
  if (filters.jobId) params.set("jobId", filters.jobId);
  if (filters.limit != null) params.set("limit", String(filters.limit));
  if (filters.offset != null) params.set("offset", String(filters.offset));
  if (filters.completionsOffset) params.set("completionsOffset", String(filters.completionsOffset));
  if (filters.view) params.set("view", filters.view);
  return requestTakeoffJson<TakeoffActivityCenterResponse>(
    `/api/takeoff/activity-center?${params.toString()}`,
    { method: "GET" },
    "Impossible de charger le centre d'activité métrés."
  );
}
