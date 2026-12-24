import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { reportingFetch } from "@/lib/observability/database-failures";
import type { Database } from "@/types/database";
import { localInstanceHeaders } from "./local-instance";

let cached: SupabaseClient<Database> | null = null;

export function hasServiceRoleConfig() {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

export function createOptionalServiceRoleClient() {
  if (!hasServiceRoleConfig()) {
    return null;
  }

  return createServiceRoleClient();
}

/**
 * Returns a Supabase client authenticated with the service role key.
 * Bypasses RLS — use only in server-side code for operations
 * that don't have an authenticated user context (e.g. portal pages).
 */
export function createServiceRoleClient(): SupabaseClient<Database> {
  if (cached) return cached;

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY."
    );
  }

  cached = createClient<Database>(supabaseUrl, serviceRoleKey, {
    global: { headers: localInstanceHeaders(), fetch: reportingFetch },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  return cached;
}
