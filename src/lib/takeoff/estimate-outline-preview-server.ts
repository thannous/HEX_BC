import "server-only";

import type { Json } from "@/types/database";
import type { TakeoffJobProcessingRow } from "./job-lifecycle";
import { dialogueSnapshot, type OutlineDialogue } from "./estimate-outline-dialogue";
import type { OutlineObservation } from "./estimate-outline";
import type { Supabase } from "./processing-context";

type Attempt = Pick<TakeoffJobProcessingRow, "id" | "project_id" | "tenant_id" | "processing_lease_token">;
type Preview = { dialogue?: OutlineDialogue; rows: OutlineObservation[]; limited: boolean };
const MAX_ROWS = 4000;
const MAX_BYTES = 4 * 1024 * 1024;

/** No provider payload, plan bytes, file path or credential. The DB checks the live lease and retires the
 * preview on publication, interruption or handover. Never fail or replay a paid call for a preview. */
export function outlinePreview(client: Supabase, job: Attempt) {
  const parts = new Map<string, OutlineObservation[]>();
  const delivered = new Set<string>();
  return async (part: string, observations: () => OutlineObservation[], received: string[] = [], defer = false) => {
    if (!job.processing_lease_token || !job.project_id) return;
    try {
      // The independent check replaces exactly the fragment it checked, including an empty correction.
      received.forEach(token => delivered.add(token));
      parts.set(part, observations().slice(0, MAX_ROWS + 1).map(row => received.length ? { ...row, received } : row));
      if (defer) return;
      const rows: OutlineObservation[] = [];
      let limited = false;
      for (const batch of parts.values()) {
        const remaining = MAX_ROWS - rows.length;
        rows.push(...batch.slice(0, remaining));
        if (batch.length > remaining) { limited = true; break; }
      }
      let dialogue = dialogueSnapshot(job.id, rows, [...delivered]);
      while (rows.length && Buffer.byteLength(JSON.stringify({ rows, dialogue })) > MAX_BYTES) {
        rows.length = Math.floor(rows.length / 2);
        limited = true;
        dialogue = dialogueSnapshot(job.id, rows, [...delivered]);
      }
      const { error, data } = await client.rpc("takeoff_outline_preview", {
        p_tenant_id: job.tenant_id, p_project_id: job.project_id, p_job_id: job.id, p_lease: job.processing_lease_token,
        p_snapshot: { rows, limited, ...(dialogue && { dialogue }) } satisfies Preview as Json,
      }).abortSignal(AbortSignal.timeout(2000));
      if (error || data !== true) console.warn("takeoff.outline.preview_unavailable", { jobId: job.id, part });
    } catch { console.warn("takeoff.outline.preview_unavailable", { jobId: job.id, part }); }
  };
}

export async function readOutlinePreview(client: Supabase, tenantId: string, projectId: string, jobId: string) {
  const { data, error } = await client.rpc("takeoff_outline_preview",
    { p_tenant_id: tenantId, p_project_id: projectId, p_job_id: jobId });
  if (error) throw new Error("Lecture du relevé provisoire indisponible.");
  return data as Preview | null;
}
