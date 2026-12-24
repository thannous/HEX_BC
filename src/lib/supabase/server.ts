import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { requestCache } from "@/lib/http/route-request-scope";

import { reportingFetch } from "@/lib/observability/database-failures";
import type { Database } from "@/types/database";
import { getSupabasePublicEnv, getSupabaseCookieOptions } from "@/lib/supabase/public-env";

import { scopedSupabaseReadClient } from "@/lib/supabase/read-scope";

const createCookieClient = requestCache(async (cookieMode?: "route") => {
  const cookieStore = await cookies();
  const { supabaseUrl, supabaseAnonKey } = getSupabasePublicEnv();

  return createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    global: { fetch: reportingFetch },
    cookieOptions: getSupabaseCookieOptions(),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        // A route outside the streaming proxy owns its refresh. Components leave it to the proxy.
        if (cookieMode === "route") {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        }
      },
    },
  });
});

export function createSupabaseServerClient(cookieMode?: "route") {
  const client = scopedSupabaseReadClient();
  return client ? Promise.resolve(client) : cookieMode ? createCookieClient(cookieMode) : createCookieClient();
}
