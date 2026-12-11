// MergeOne local: the application served on the developer's own Mac against the local Supabase stack, with every
// feature that needs that Mac (local ChatGPT plan, takeoff and intake workers, test-account buttons, HTTPS proxy
// origins, draft estimate terms, the footer's version). The hosted application never is: it reaches the shared
// Supabase and none of these features.
//
// No imports: the browser bundles, the proxy (Next middleware) and the server all read this module. Every
// `process.env.NEXT_PUBLIC_*` and `process.env.NODE_ENV` below is written in full so that `next build` inlines it.

/** Variables Vercel sets in every deployment, at build and at run time; an empty value counts as absent. */
const hostingMarkers = ["VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_TARGET_ENV"] as const;

/** The local stack's API exactly as its launchers validate it: `http://127.0.0.1:<port>`, nothing else. */
export function isLocalSupabaseOrigin(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return Boolean(url && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port &&
    `${url.origin}/` === url.href && value?.replace(/\/$/, "") === url.origin);
}

/** A development server's stack: the local launchers accept any loopback name for it, TesterArmy's included. */
function isLoopbackSupabaseOrigin(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return Boolean(url && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    url.port && `${url.origin}/` === url.href);
}

function ciMarked() {
  const ci = process.env.CI?.trim().toLowerCase();
  return Boolean(ci && ci !== "0" && ci !== "false");
}

/**
 * What the build itself says, readable in the browser: a development server on a loopback Supabase (a plain
 * `next dev` reading a hosted project from .env.local is not local), or a production build made by
 * its local launcher (opt-in baked as NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME, local stack baked as the Supabase URL,
 * no Vercel system variable baked). Client code draws from this; the server decides with isLocalRuntime().
 */
export function isLocalRuntimeBuild() {
  if (process.env.NODE_ENV === "development") return isLoopbackSupabaseOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
  return process.env.NODE_ENV === "production" &&
    process.env.NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME === "1" &&
    !process.env.NEXT_PUBLIC_VERCEL_ENV &&
    isLocalSupabaseOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
}

/**
 * Server side: whether this process is MergeOne local.
 *
 * - `next dev` is on a loopback Supabase, as it always was through the launchers (TesterArmy's development servers
 *   included; each feature keeps its own TesterArmy rule).
 * - A production build is only when the build is local (isLocalRuntimeBuild) and the server was started with
 *   MERGEONE_LOCAL_RUNTIME=1, outside any hosting or CI marker and outside a TesterArmy campaign (E2E_ARMY=1),
 *   whose production builds keep the hosted behaviour their journeys check.
 * - Anything else (tests, scripts, the hosted application) is not.
 *
 * In the browser the server-only variables are absent, so a production build answers false here: use
 * isLocalRuntimeBuild() there.
 */
export function isLocalRuntime() {
  if (!isLocalRuntimeBuild()) return false;
  if (process.env.NODE_ENV === "development") return true;
  return process.env.MERGEONE_LOCAL_RUNTIME === "1" &&
    process.env.E2E_ARMY !== "1" &&
    !ciMarked() &&
    hostingMarkers.every((name) => !process.env[name]);
}
