import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { assertLoopbackSupabaseUrl } from "./local-supabase-ci";

// The statement timeouts of the Data API on a real PostgREST, after the migrations
// (supabase/migrations/20261201083015_postgrest_schema_cache_load_timeout.sql). Inside a request, current_setting gives
// the limit of the request's transaction, which PostgREST sets from the impersonated role, and pg_settings.reset_val the
// value of the pooled authenticator connection's session: the one PostgREST's schema cache load runs with, as that load
// sets no timeout of its own, and the one every request falls back to when PostgREST fails to read the role settings.
// Run by `npm run db:ci:local` (DATABASE_INTEGRATION_TEST_FILES) after the RLS matrix.

const enabled = process.env.MERGEONE_DATABASE_INTEGRATION === "1";
const probe = "data_api_role_timeouts_probe";
type Limits = { role: string; statement_timeout: string; lock_timeout: string; session_statement_timeout: string };

function psql(sql: string) {
  return execFileSync(process.env.E2E_ARMY_LOCAL_PSQL!, ["-X", "-v", "ON_ERROR_STOP=1", "-At", "-d", process.env.E2E_ARMY_LOCAL_DB_URL!], {
    input: sql, encoding: "utf8",
  }).trim();
}

async function limitsAs(token: string) {
  const response = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/${probe}`, {
    method: "POST",
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
  });
  return { status: response.status, body: await response.json() as Limits };
}

let viewerToken = "";

beforeAll(async () => {
  if (!enabled) return;
  expect(process.env.RLS_E2E_EPHEMERAL).toBe("1");
  assertLoopbackSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  psql(`create function public.${probe}() returns jsonb language sql stable set search_path = '' as $$
      select pg_catalog.jsonb_build_object('role', current_user,
        'statement_timeout', pg_catalog.current_setting('statement_timeout'),
        'lock_timeout', pg_catalog.current_setting('lock_timeout'),
        'session_statement_timeout', (select pg_catalog.concat(reset_val, unit) from pg_catalog.pg_settings
          where name = 'statement_timeout'))
    $$;
    grant execute on function public.${probe}() to anon, authenticated, service_role;
    notify pgrst, 'reload schema';`);
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email: process.env.RLS_E2E_VIEWER_EMAIL!, password: process.env.RLS_E2E_VIEWER_PASSWORD!,
  });
  if (error || !data.session) throw new Error("Could not sign the viewer in");
  viewerToken = data.session.access_token;
  // The probe is served once PostgREST has reloaded its schema cache: until then it answers 404, never anything else.
  for (let status = 0; status !== 200;) {
    ({ status } = await limitsAs(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!));
    if (status !== 200 && status !== 404) throw new Error(`The probe answered ${status} while PostgREST reloaded its schema`);
    if (status === 404) await new Promise((resolve) => setTimeout(resolve, 100));
  }
}, 60_000);

afterAll(() => {
  if (enabled) psql(`drop function if exists public.${probe}(); notify pgrst, 'reload schema';`);
});

it.runIf(enabled)("gives each request its role's limit and PostgREST's own connections 30 s", async () => {
  const received = await Promise.all([
    limitsAs(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!),
    limitsAs(viewerToken),
    limitsAs(process.env.SUPABASE_SERVICE_ROLE_KEY!),
  ]);
  expect(received).toEqual([
    { status: 200, body: { role: "anon", statement_timeout: "3s", lock_timeout: "8s", session_statement_timeout: "30000ms" } },
    { status: 200, body: { role: "authenticated", statement_timeout: "8s", lock_timeout: "8s", session_statement_timeout: "30000ms" } },
    { status: 200, body: { role: "service_role", statement_timeout: "8s", lock_timeout: "8s", session_statement_timeout: "30000ms" } },
  ]);
});
