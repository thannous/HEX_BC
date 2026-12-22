import { randomUUID } from "node:crypto";

import type { Browser, Cookie } from "@e2e-dev/web";
import { createServerClient } from "@supabase/ssr";

import { querySql } from "./calculation-gate-support";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type DedicatedOwner = {
  tenantId: string; userId: string; email: string; uiMode: "simplified" | "expert";
};

/**
 * A disposable owner for one journey on the owned loopback stack. The critical campaign shares one
 * account and one ARMY tenant between its two workers: per-tenant state (the v3 policy of V3P01) and
 * per-account state (the Expert UI mode of bulk-edit-sync-sources) must never change there. The
 * journey signs up its own account (self sign-up without confirmation, anon key only), renames its
 * personal tenant `ARMY <tag> <run>`, sets its UI mode as the native owner when asked, and swaps this
 * browser context's Supabase session cookies for it; the other contexts keep the campaign account.
 * The password never leaves this process and the session lives only in this context's cookies, unless the
 * journey supplies it (`password`) to sign its own worker child in as this owner (takeoff worker journeys, TI-662).
 *
 * The new tenant starts without saved calculation settings.
 */
export async function signUpDedicatedOwner(
  browser: Browser, appBaseUrl: string, runPrefix: string,
  role: { tag: string; uiMode?: "expert"; password?: string },
): Promise<DedicatedOwner> {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const app = new URL(appBaseUrl);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname) || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST ||
    !anonKey || !/^http:\/\/localhost:\d+$/.test(app.origin) || !/^ARMY-[A-Za-z0-9-]{5,80}$/.test(runPrefix) ||
    !/^[A-Z0-9]{2,8}$/.test(role.tag)) {
    throw new Error("A dedicated owner requires the owned loopback stack and app (npm run e2e:army:local or e2e:army:ci).");
  }
  if (role.password !== undefined && role.password.length < 16) throw new Error("A dedicated owner's own password needs 16 characters or more.");
  const current = await browser.cookies();
  const written: Array<{ name: string; value: string; remove: boolean }> = [];
  const client = createServerClient(backend.origin, anonKey, {
    cookies: {
      getAll: () => current.map(cookie => ({ name: cookie.name, value: cookie.value })),
      setAll: (cookies) => {
        for (const cookie of cookies) written.push({ name: cookie.name, value: cookie.value, remove: cookie.options?.maxAge === 0 });
      },
    },
  });
  const signUp = async (email: string) => {
    const startedAt = Date.now();
    const answer = await client.auth.signUp({ email, password: role.password ?? `Army-${randomUUID()}-A1!` });
    return { ...answer, email, duration: Date.now() - startedAt };
  };
  const address = `${runPrefix.toLowerCase()}-${role.tag.toLowerCase()}-owner`;
  let answer = await signUp(`${address}@example.test`);
  // The account is a fixture, not what the journey checks: when the runner's disk stalls (a commit held 13 s in #1494), the
  // auth service gives up after 10 s. Ask once more, for another address since the first may have been written.
  if (answer.error && (!answer.error.status || answer.error.status >= 500)) answer = await signUp(`${address}-2@example.test`);
  const { data, error, email } = answer;
  const userId = data.user?.id ?? "";
  // Say which of the three it was, and how long the answer took: never the account, the message or the session (#1494).
  const refusal = error ? `refused by the auth service (status ${error.status ?? "none"}, code ${error.code ?? error.name})`
    : !data.session ? "answered without a session" : !UUID.test(userId) ? "answered with an invalid identifier" : null;
  if (refusal) throw new Error(`The dedicated owner could not be signed up locally: ${refusal}, after ${answer.duration} ms.`);
  if (!written.some(cookie => !cookie.remove)) throw new Error("The dedicated owner session produced no cookie.");
  await browser.setCookies(written.map((cookie): Cookie => ({
    name: cookie.name, value: cookie.remove ? "" : cookie.value, url: app.origin, sameSite: "Lax",
    ...(cookie.remove ? { expires: 1 } : {}),
  })));
  const tag = `$army_${randomUUID().replaceAll("-", "")}$`;
  const output = await querySql(`BEGIN;
DO ${tag}
BEGIN
  IF current_user <> 'postgres' THEN RAISE EXCEPTION 'Native owner identity differs'; END IF;
  UPDATE public.tenants t SET name = 'ARMY ${role.tag} ${runPrefix}'
  WHERE t.created_by = '${userId}' AND t.is_active AND t.id = (SELECT m.tenant_id FROM public.tenant_memberships m
    WHERE m.user_id = '${userId}' AND m.role = 'admin' AND m.is_default);
  IF NOT FOUND THEN RAISE EXCEPTION 'The dedicated owner must own its personal admin tenant'; END IF;
${role.uiMode ? `  UPDATE public.profiles SET ui_mode = '${role.uiMode}' WHERE id = '${userId}';
  IF NOT FOUND THEN RAISE EXCEPTION 'The dedicated owner has no profile'; END IF;
` : ""}END ${tag};
COMMIT;
SELECT jsonb_build_object(
  'tenants', (SELECT coalesce(jsonb_agg(m.tenant_id), '[]'::jsonb) FROM public.tenant_memberships m WHERE m.user_id = '${userId}'),
  'uiMode', (SELECT p.ui_mode FROM public.profiles p WHERE p.id = '${userId}'),
  'calcPolicyEngine', (SELECT p.new_estimate_calc_engine FROM public.tenant_calc_policies p JOIN public.tenant_memberships m
    ON m.tenant_id = p.tenant_id AND m.user_id = '${userId}'));
`);
  const { tenants, uiMode, calcPolicyEngine } = JSON.parse(output.at(-1) ?? "{}") as {
    tenants?: string[]; uiMode?: string; calcPolicyEngine?: number | null;
  };
  if (tenants?.length !== 1 || !UUID.test(tenants[0])) throw new Error("The dedicated owner must have exactly one tenant.");
  if (uiMode !== (role.uiMode ?? "simplified")) throw new Error("The dedicated owner's UI mode differs from the requested one.");
  if (calcPolicyEngine !== null) throw new Error("The dedicated owner must start without saved calculation settings.");
  return { tenantId: tenants[0], userId, email, uiMode };
}
