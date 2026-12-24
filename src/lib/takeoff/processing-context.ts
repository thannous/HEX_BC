import type { getAuthenticatedContext } from "@/lib/auth/tenant-context";

export type Supabase = Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"];

/** The only level a job is still read at; a stored analysis may keep a former one (enums.ts, TAKEOFF_LEVELS). */
export const TAKEOFF_LEVEL_C = "C";
