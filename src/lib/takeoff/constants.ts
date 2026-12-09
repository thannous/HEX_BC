export const TAKEOFF_MODULE_ENABLED_FLAG_KEY = "TAKEOFF_MODULE_ENABLED";
/** « Mesurer ce plan à la main » sans lecture automatique : par entreprise, éteint sans ligne (la base lit le même drapeau). */
export const TAKEOFF_HAND_ANALYSIS_ENABLED_FLAG_KEY = "TAKEOFF_HAND_ANALYSIS_ENABLED";

export const TAKEOFF_C_CHUNK_THRESHOLD_PAGES_FLAG_KEY =
  "TAKEOFF_C_CHUNK_THRESHOLD_PAGES";
export const TAKEOFF_C_CHUNK_SIZE_PAGES_FLAG_KEY = "TAKEOFF_C_CHUNK_SIZE_PAGES";
export const TAKEOFF_C_CHUNK_OVERLAP_PAGES_FLAG_KEY =
  "TAKEOFF_C_CHUNK_OVERLAP_PAGES";
export const TAKEOFF_C_MAX_PDF_PAGES_FLAG_KEY = "TAKEOFF_C_MAX_PDF_PAGES";
export const TAKEOFF_C_TIMEOUT_MS_FLAG_KEY = "TAKEOFF_C_TIMEOUT_MS";
export const TAKEOFF_C_MAX_TOTAL_TOKENS_FLAG_KEY =
  "TAKEOFF_C_MAX_TOTAL_TOKENS";
export const TAKEOFF_C_MAX_COST_CENTS_FLAG_KEY = "TAKEOFF_C_MAX_COST_CENTS";
export const TAKEOFF_LOW_CONFIDENCE_THRESHOLD_FLAG_KEY =
  "TAKEOFF_LOW_CONFIDENCE_THRESHOLD";

export const TAKEOFF_C_CHUNK_THRESHOLD_PAGES_DEFAULT = 15;
export const TAKEOFF_C_CHUNK_SIZE_PAGES_DEFAULT = 10;
export const TAKEOFF_C_CHUNK_OVERLAP_PAGES_DEFAULT = 2;
export const TAKEOFF_C_MAX_PDF_PAGES_DEFAULT = 200;
export const TAKEOFF_C_TIMEOUT_MS_DEFAULT = 300_000;
export const TAKEOFF_C_TIMEOUT_MS_MIN = 120_000;
export const TAKEOFF_C_TIMEOUT_MS_MAX = 900_000;
export const TAKEOFF_C_MAX_TOTAL_TOKENS_DEFAULT = 400_000;
export const TAKEOFF_C_MAX_COST_CENTS_DEFAULT = 2_500;

// The database counts the same three attempts as literals, in every function that reads takeoff_jobs.retry_count: among
// them public.dispatch_next_takeoff_host_job and public.recover_stale_local_takeoff_jobs (20261121231238_takeoff_plan_dispatcher.sql),
// public.recover_takeoff_payment_jobs (20261126190635_takeoff_personal_api_mandate.sql) and public.local_takeoff_host_pulse
// (20261130223249_local_takeoff_host_pulse.sql), whose takeoff flag ignores a failure of the installation id from this
// count on. Changing it needs a migration of each (grep retry_count in supabase/migrations).
export const TAKEOFF_RETRY_MAX = 3;
export const TAKEOFF_RETRY_BACKOFF_SECONDS = [5, 15, 45] as const;

export const TAKEOFF_PROCESSING_LEASE_TTL_SECONDS = 30 * 60;
export const TAKEOFF_BATCH_RECONCILE_LEASE_TTL_SECONDS = 5 * 60;
