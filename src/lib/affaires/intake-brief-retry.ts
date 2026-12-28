import "server-only";

import { AFFAIRE_INTAKE_LEASE_TTL_MS, AFFAIRE_INTAKE_MAX_ATTEMPTS } from "@/lib/workflows/affaire-intake-lifecycle";
import { isLocalRuntime } from "@/lib/local-runtime";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isRecord } from "@/lib/value-guards";
import { canRunIntakeAiBatch, readIntakeAiBatch, type IntakeAiBatchScope } from "./intake-ai-server";

export const BRIEF_RETRY_COLUMNS = "id,status,created_by,created_at,attempt_count,launch_read_scans,next_retry_at,processing_lease_expires_at";

// Never infer a brief from the absence of scans alone. A rules-only classification
// also has no scans. The private batch records the exact payer, phase and budget.
export async function localBriefRetry(row: unknown, scope: IntakeAiBatchScope, checkConnection = false) {
  if (!isLocalRuntime() || process.env.E2E_ARMY_BLOCK_WORKERS === "1" || !isRecord(row) ||
      typeof row.id !== "string" || row.created_by !== scope.payerId || row.launch_read_scans !== false) return null;
  // Allow the initial after() callback a full lease interval before offering manual
  // recovery when the host exited between reservation and the first claim.
  const initial = row.status === "launch_queued" && row.next_retry_at === null && row.attempt_count === 0;
  const time = initial ? row.created_at : row.status === "launch_queued" ? row.next_retry_at
    : row.status === "launch_processing" ? row.processing_lease_expires_at : null;
  if (typeof time !== "string" || !Number.isFinite(Date.parse(time))) return null;
  const due = Date.parse(time) + (initial ? AFFAIRE_INTAKE_LEASE_TTL_MS : 0) <= Date.now();
  if (!due && (initial || row.status === "launch_processing")) return null;
  const batch = await readIntakeAiBatch(createServiceRoleClient(), row.id, scope);
  if (!batch || batch.launch_id !== row.id || batch.selection.phase !== "brief" || batch.finished_at) return null;
  const exhausted = typeof row.attempt_count === "number" && row.attempt_count >= AFFAIRE_INTAKE_MAX_ATTEMPTS;
  const reason = initial ? "not_started" as const : row.status === "launch_processing" ? "expired" as const : "temporary" as const;
  const unavailable = checkConnection && due && !exhausted && !await canRunIntakeAiBatch(batch);
  return { id: row.id, due, exhausted, reason, unavailable };
}
