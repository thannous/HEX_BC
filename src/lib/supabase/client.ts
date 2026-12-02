import { createBrowserClient } from "@supabase/ssr";

import type { Database } from "@/types/database";
import { getDevHttpsOrigins, getSupabasePublicEnv, getSupabaseCookieOptions } from "@/lib/supabase/public-env";

export function createSupabaseBrowserClient() {
  const { supabaseUrl, supabaseAnonKey } = getSupabasePublicEnv();
  const origin = typeof window === "undefined" ? undefined : window.location.origin;
  const browserUrl = origin && getDevHttpsOrigins().includes(origin) ? origin : supabaseUrl;
  return createBrowserClient<Database>(browserUrl, supabaseAnonKey, {
    cookieOptions: getSupabaseCookieOptions(),
  });
}
