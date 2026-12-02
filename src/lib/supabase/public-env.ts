// No imports: the browser client, the server client and the proxy (Next
// middleware) all read the public Supabase settings from here.
export function getDevHttpsOrigins() {
  return process.env.NODE_ENV === "development"
    ? process.env.NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS?.split(",").filter(Boolean) ?? []
    : [];
}

// Use the same session cookie on the browser-facing HTTPS origin and the
// server-side loopback connection, regardless of the Supabase client's base URL.
export function getSupabaseCookieOptions() {
  return getDevHttpsOrigins().length
    ? { name: "mergeone-dev-https-auth", secure: true }
    : { secure: process.env.NODE_ENV === "production" };
}

export function getSupabasePublicEnv() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY."
    );
  }

  return { supabaseUrl, supabaseAnonKey };
}
