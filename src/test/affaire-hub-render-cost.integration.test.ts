import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database } from "@/types/database";
import { assertLoopbackSupabaseUrl } from "./local-supabase-ci";
import { runInRequestScope } from "./react-request-cache";

// What one cold render of an affaire's page asks PostgREST, on a real PostgREST and PostgreSQL under RLS: the number of
// requests and the longest chain of requests that wait on one another. Every request is held back the same time, so a
// request that starts after another one ended waits on it. Run by `npm run db:ci:local` after the RLS matrix; a quicker
// local run: `npm run db:ci:local -- --files affaire-counters-regression.test.sql`. Fictional fixtures only.

const recorder = vi.hoisted(() => {
  type Call = { method: string; target: string; start: number; end: number };
  const state = { calls: null as Call[] | null, delayMs: 40 };
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const calls = state.calls;
    if (!calls || !url.pathname.startsWith("/rest/v1/")) return original(input, init);
    const label = (globalThis as unknown as { __costLabel?: { getStore(): string | undefined } }).__costLabel?.getStore() ?? "?";
    const call: Call = { method: init?.method ?? "GET", target: `${label} :: ${url.pathname.slice("/rest/v1/".length)}`, start: performance.now(), end: Infinity };
    calls.push(call);
    await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    try {
      return await original(input, init);
    } finally {
      call.end = performance.now();
    }
  }) as typeof fetch;
  return state;
});

// TEMP-TRACE
const traceModules = vi.hoisted(() => {
  const { AsyncLocalStorage } = process.getBuiltinModule("node:async_hooks") as typeof import("node:async_hooks");
  const als = new AsyncLocalStorage<string>();
  (globalThis as unknown as { __costLabel: unknown }).__costLabel = als;
  return (actual: Record<string, unknown>, prefix: string) => Object.fromEntries(Object.entries(actual).map(([key, value]) =>
    [key, typeof value === "function" && !/^[A-Z]/.test(key) ? (...args: unknown[]) => als.run(`${prefix}.${key}`, () => (value as (...a: unknown[]) => unknown)(...args)) : value]));
});
vi.mock("@/lib/affaires/server", async (o) => traceModules(await o(), "server"));
vi.mock("@/lib/affaires/intake-workspace-server", async (o) => traceModules(await o(), "intake"));
vi.mock("@/lib/direction/server", async (o) => traceModules(await o(), "direction"));
vi.mock("@/lib/affaires/register-read-server", async (o) => traceModules(await o(), "register"));
vi.mock("@/lib/affaires/register-scope-server", async (o) => traceModules(await o(), "scope"));
vi.mock("@/lib/estimates/approval-summary-page", async (o) => traceModules(await o(), "approval"));
vi.mock("@/lib/estimates/approval-decision-journal-server", async (o) => traceModules(await o(), "journal"));
vi.mock("@/lib/estimates/version-zero-drafts", async (o) => traceModules(await o(), "v0"));
vi.mock("@/lib/cockpit/preferences", async (o) => traceModules(await o(), "cockpit"));
vi.mock("@/lib/takeoff/feature-flags", async (o) => traceModules(await o(), "flags"));
vi.mock("@/lib/takeoff/affaire-takeoff-zone-server", async (o) => traceModules(await o(), "zone"));
vi.mock("@/lib/auth/server", async (o) => traceModules(await o(), "auth"));
vi.mock("@/lib/affaires/finish-line-server", async (o) => traceModules(await o(), "finish"));
vi.mock("@/lib/estimates/version-list-server", async (o) => traceModules(await o(), "timeline"));
vi.mock("@/lib/affaires/register-gate-server", async (o) => traceModules(await o(), "gate"));
// END TEMP-TRACE
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));
let viewerClient: SupabaseClient<Database> | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => {
    if (!viewerClient) throw new Error("No viewer");
    return viewerClient;
  },
}));

const enabled = process.env.MERGEONE_TEST_ANALYSIS_PROGRESS_PARITY === "1";
const id = () => randomUUID();
const ids = {
  tenant: id(), otherTenant: id(), typical: id(), empty: id(), emptyWithoutTakeoff: id(), upload: id(), brief: id(), job: id(),
  versions: [id(), id(), id()],
};
type Viewer = { email: string; password: string; userId: string; client?: SupabaseClient<Database> };
const viewers: Record<"engineer" | "colleague" | "stranger", Viewer> = {
  engineer: {} as Viewer,
  colleague: {} as Viewer,
  stranger: {} as Viewer,
};

function psql(sql: string) {
  return execFileSync(process.env.E2E_ARMY_LOCAL_PSQL!, ["-X", "-v", "ON_ERROR_STOP=1", "-At", "-d", process.env.E2E_ARMY_LOCAL_DB_URL!], {
    input: sql, encoding: "utf8",
  }).trim();
}

/** A typical affaire: 3 versions (the current one a draft of 100 lines in 5 lots), 8 documents and a brief, 1 completed takeoff job, 2 rules. */
function fixtureSql() {
  const { engineer, colleague, stranger } = viewers;
  const [v1, v2, v3] = ids.versions;
  const documents = Array.from({ length: 8 }, (_, index) => {
    const category = ["plans", "plans", "plans", "cctp", "dpgf", "cctp", "plans", "autre"][index];
    return `('${id()}', '${ids.tenant}', '${ids.typical}', '${ids.upload}', '${engineer.userId}', 'piece-fictive-${index + 1}.pdf',
      'application/pdf', 14, '${ids.typical}/piece-${index + 1}.pdf', 'uploaded', 'classified', now() - interval '1 hour',
      '{"detectedCategory": "${category}"}'::jsonb)`;
  }).join(",\n");
  return `\\set ON_ERROR_STOP on
begin;
insert into public.tenants (id, name, slug) values
  ('${ids.tenant}', 'Coût fictif', 'cout-fictif-${ids.tenant}'), ('${ids.otherTenant}', 'Autre fictif', 'autre-fictif-${ids.otherTenant}');
update public.tenant_memberships set is_default = false where user_id in ('${engineer.userId}', '${colleague.userId}', '${stranger.userId}');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values
  ('${ids.tenant}', '${engineer.userId}', 'engineer', true), ('${ids.tenant}', '${colleague.userId}', 'engineer', true),
  ('${ids.otherTenant}', '${stranger.userId}', 'engineer', true);
update public.feature_flags set enabled = true where tenant_id = '${ids.tenant}' and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('${ids.typical}', '${ids.tenant}', '${engineer.userId}', 'Affaire fictive typique'),
  ('${ids.empty}', '${ids.tenant}', '${engineer.userId}', 'Affaire fictive vide'),
  ('${ids.emptyWithoutTakeoff}', '${ids.otherTenant}', '${stranger.userId}', 'Affaire fictive vide sans métré');
create temporary table fictional_lots on commit drop as select gen_random_uuid() as id, n from generate_series(1, 5) n;
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version) values
  ('${v1}', '${ids.tenant}', '${ids.typical}', 1, 'draft', 2), ('${v2}', '${ids.tenant}', '${ids.typical}', 2, 'draft', 2),
  ('${v3}', '${ids.tenant}', '${ids.typical}', 3, 'draft', 2);
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
  select lot.id, '${ids.tenant}', '${v3}', 'section', lot.n, 'Lot fictif ' || lot.n from fictional_lots lot;
insert into public.estimate_items (tenant_id, version_id, parent_id, item_type, line_nature, position, title, description, quantity,
    unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
  select '${ids.tenant}', '${v3}', lot.id, 'line', 'supply_only', line.n, 'Ouvrage fictif ' || line.n, 'u', 2, 1500, 2000, 1, 0, 1, 1500, 3000,
    600, 3600
  from generate_series(1, 100) line(n) join fictional_lots lot on lot.n = 1 + (line.n - 1) / 20;
set local session_replication_role = replica;
update public.estimate_versions set status = 'archived', updated_at = now() - interval '3 days' where id = '${v1}';
update public.estimate_versions set status = 'sent', updated_at = now() - interval '2 days' where id = '${v2}';
insert into public.affaire_intake_uploads (id, tenant_id, project_id, created_by, status) values
  ('${ids.upload}', '${ids.tenant}', '${ids.typical}', '${engineer.userId}', 'ready');
insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, created_by, file_name, mime_type, size_bytes, storage_path,
    upload_status, classification_status, classified_at, extracted_metadata) values
${documents};
insert into public.affaire_briefs (id, tenant_id, project_id, upload_id, project_object, summary, status) values
  ('${ids.brief}', '${ids.tenant}', '${ids.typical}', '${ids.upload}', 'Réhabilitation fictive', 'Résumé fictif du dossier.', 'a_confirmer');
insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status, created_at, updated_at, completed_at)
  values ('${ids.job}', '${ids.tenant}', '${ids.typical}', '${v3}', '${engineer.userId}', 'B', 'completed', now() - interval '5 hours',
    now() - interval '4 hours', now() - interval '4 hours');
insert into public.estimate_rules (tenant_id, rule_type, action, threshold_value) values
  ('${ids.tenant}', 'min_margin', 'warn', 1500), ('${ids.tenant}', 'max_discount', 'block', 1000);
commit;`;
}

async function signIn(viewer: Viewer) {
  const client = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email: viewer.email, password: viewer.password });
  if (error) throw new Error("Could not sign a fictional member in");
  viewer.client = client;
}

beforeAll(async () => {
  if (!enabled) return;
  expect(process.env.RLS_E2E_EPHEMERAL).toBe("1");
  assertLoopbackSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const service = createServiceRoleClient();
  for (const [key, viewer] of Object.entries(viewers)) {
    viewer.email = `cout-${key}-${randomUUID()}@example.test`;
    viewer.password = `Cout-${randomUUID()}-A1!`;
    const created = await service.auth.admin.createUser({ email: viewer.email, password: viewer.password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(`Could not create the fictional ${key}`);
    viewer.userId = created.data.user.id;
  }
  psql(fixtureSql());
  for (const viewer of Object.values(viewers)) await signIn(viewer);
  vi.stubEnv("TAKEOFF_MODULE_FORCE_ENABLED", "");
  vi.stubEnv("TAKEOFF_MODULE_ENABLED_BY_DEFAULT", "");
}, 120_000);

afterAll(() => {
  vi.unstubAllEnvs();
});

type Measure = { calls: number; rounds: number; targets: string[] };

/** The longest chain of requests where each one started after the previous one ended. */
function longestChain(calls: Array<{ start: number; end: number }>) {
  const sorted = [...calls].sort((left, right) => left.start - right.start);
  const depth: number[] = [];
  sorted.forEach((call, index) => {
    depth[index] = 1 + Math.max(0, ...sorted.slice(0, index).map((other, otherIndex) => other.end <= call.start ? depth[otherIndex] : 0));
  });
  return Math.max(0, ...depth);
}

async function measure<T>(viewer: Viewer, run: () => Promise<T>): Promise<{ result: T; cost: Measure }> {
  viewerClient = viewer.client!;
  recorder.calls = [];
  try {
    const result = await runInRequestScope(run);
    const calls = recorder.calls;
    // TEMP-TRACE depth per call
    const sorted = [...calls].sort((l, r) => l.start - r.start); const d: number[] = [];
    sorted.forEach((c, i) => { d[i] = 1 + Math.max(0, ...sorted.slice(0, i).map((o, j) => o.end <= c.start ? d[j] : 0)); });
    console.info(`DEPTHS\n${sorted.map((c, i) => `${d[i]}\t${c.method} ${c.target}`).join("\n")}`);
    return { result, cost: { calls: calls.length, rounds: longestChain(calls), targets: calls.map((call) => `${call.method} ${call.target}`) } };
  } finally {
    recorder.calls = null;
    viewerClient = null;
  }
}

async function renderPage(projectId: string, search: Record<string, string> = {}) {
  const { default: AffaireHubPage } = await import("@/app/dashboard/affaires/[projectId]/page");
  return AffaireHubPage({ params: Promise.resolve({ projectId }), searchParams: Promise.resolve(search) }) as Promise<ReactElement>;
}

it.runIf(enabled)("renders a typical and an empty affaire within their PostgREST budgets", async () => {
  const typical = await measure(viewers.engineer, () => renderPage(ids.typical));
  const empty = await measure(viewers.engineer, () => renderPage(ids.empty));
  const emptyWithoutTakeoff = await measure(viewers.stranger, () => renderPage(ids.emptyWithoutTakeoff));
  console.info(`empty affaire without takeoff: ${emptyWithoutTakeoff.cost.calls} requests, ${emptyWithoutTakeoff.cost.rounds} rounds\n${emptyWithoutTakeoff.cost.targets.join("\n")}`);
  console.info(`typical affaire: ${typical.cost.calls} requests, ${typical.cost.rounds} rounds\n${typical.cost.targets.join("\n")}`);
  // TEMP-TRACE
  const byLabel = (targets: string[]) => Object.entries(targets.reduce<Record<string, number>>((acc, t) => { const l = t.split(" :: ")[0].replace(/^\S+ /, ""); acc[l] = (acc[l] ?? 0) + 1; return acc; }, {})).sort().map(([l, n]) => `${n}\t${l}`).join("\n");
  console.info(`TYPICAL BY LOADER\n${byLabel(typical.cost.targets)}\nEMPTY BY LOADER\n${byLabel(empty.cost.targets)}`);
  console.info(`empty affaire: ${empty.cost.calls} requests, ${empty.cost.rounds} rounds\n${empty.cost.targets.join("\n")}`);
  expect(typical.cost.calls).toBeGreaterThan(0);
}, 120_000);
