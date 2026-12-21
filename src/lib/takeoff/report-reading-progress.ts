import type { Supabase } from "./processing-context";
import type { ReportReadingProgress } from "./reading-progress";

/** Keep progress separate from the result. A delayed worker must never touch a later attempt. */
export function readingReporter(supabase: Supabase, job: { id: string; tenant_id: string; processing_lease_token?: string | null }): ReportReadingProgress {
  const token = job.processing_lease_token;
  let warned = false;
  return async (progress) => {
    if (!token) {
      if (!warned) console.warn("Étape du métré sans bail actif.", { jobId: job.id });
      warned = true;
      return;
    }
    try {
      const { data, error } = await supabase.from("takeoff_jobs").update({ reading_progress: progress })
        .eq("tenant_id", job.tenant_id).eq("id", job.id).eq("status", "processing")
        .eq("processing_lease_token", token).select("id").abortSignal(AbortSignal.timeout(4000)).maybeSingle();
      if (!error && data?.id === job.id) return;
    } catch {
      // Observability must not fail the analysis or replay a paid call.
    }
    if (!warned) console.warn("Étape du métré non enregistrée.", { jobId: job.id });
    warned = true;
  };
}
