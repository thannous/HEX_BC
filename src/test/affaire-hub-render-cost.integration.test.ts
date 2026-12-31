import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ComponentProps, ReactElement } from "react";
import type { AffaireHub } from "@/components/affaires/AffaireHub";
import { AFFAIRE_HUB_PANELS, type AffaireHubPanel } from "@/lib/affaires/hub-panels";
import { AFFAIRE_HUB_PANEL_RESPONSE_SCHEMAS } from "@/lib/openapi/route-contracts-affaire-hub";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database } from "@/types/database";
import { assertLoopbackSupabaseUrl } from "./local-supabase-status";
import { runInRequestScope } from "./react-request-cache";

// One cold render of an affaire's page on a real PostgREST and PostgreSQL under RLS: how many requests it sends (the
// bounds), then what its closed panels answer when they are opened. Run by `npm run db:ci:local` after the RLS matrix; a
// quicker local run: `npm run db:ci:local -- --files affaire-counters-regression.test.sql`. Fictional fixtures only.
//
// Every PostgREST request is held back 100 ms before it leaves, and the log gives the longest chain of requests where each
// one started after the previous one ended. That chain is an estimate, not a bound: two requests that run together may
// end in either order, and a later request then counts after either of them.

const recorder = vi.hoisted(() => {
  type Call = { target: string; search: string; start: number; end: number };
  const state = { calls: null as Call[] | null };
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const calls = state.calls;
    if (!calls || !url.pathname.startsWith("/rest/v1/")) return original(input, init);
    const call: Call = { target: `${init?.method ?? "GET"} ${url.pathname.slice("/rest/v1/".length)}`, search: decodeURIComponent(url.search),
      start: performance.now(), end: Infinity };
    calls.push(call);
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      return await original(input, init);
    } finally {
      call.end = performance.now();
    }
  }) as typeof fetch;
  return state;
});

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
/**
 * What a member pays for the typical affaire, case by case, as measured by this test at the bounds' commit. Every case
 * after the first visit renders after the approval projection's write, as a later visit does. Each note gives the page's
 * cost before #812, at 317a377fe, when its first response read every panel: measured the same way, with the same
 * fixtures, and kept as a record only. A first or later visit with « Chiffrage » opened is that visit plus the timeline
 * (logged, not bounded: it follows from the two bounds).
 */
const COSTS = {
  /** The first response on a first visit, « Dossier » (the approval projection writes), + the overview's item-decisions
   *  count, #1063 (the page opens on the overview of an affaire whose reading ended). Before #812, at 317a377fe: 72. */
  firstVisit: 61,
  /** The same response on a later visit, + the overview's item-decisions count, #1063. Before #812, at 317a377fe: 70. */
  laterVisit: 59,
  /** An expert's later visit (the margin card in the first response), then « Chiffrage » opened, + the overview's
   *  item-decisions count, #1063. Before #812: 70. */
  expert: 68,
  /** The same, on an affaire whose accepted version is not the current one, + the overview's item-decisions count,
   *  #1063. Before #812, at 317a377fe: 70. */
  expertAcceptedVersion: 69,
  /** An expert director on the engineer's affaire, then « Chiffrage » opened. Before #812, at 317a377fe: 62. */
  expertDirector: 60,
} as const;
/** The typical affaire's cold first response as the first test measured it (before its approval projection). */
let typicalFirstPaint = Number.NaN;
const id = () => randomUUID();
const ids = {
  tenant: id(), otherTenant: id(), typical: id(), empty: id(), emptyWithoutTakeoff: id(), upload: id(), brief: id(), job: id(),
  versions: [id(), id(), id()],
  // The engineer's archived affaire, with one version: its owner is refused like any other member.
  archived: id(), archivedVersion: id(),
};
type Viewer = { email: string; password: string; userId: string; client?: SupabaseClient<Database> };
const viewers: Record<"engineer" | "colleague" | "stranger" | "director", Viewer> = {
  // Owns the typical and the empty affaire.
  engineer: {} as Viewer,
  // A director of the same tenant: reads every affaire of the tenant, the engineer's included.
  director: {} as Viewer,
  // An engineer of the same tenant: the page answers 404 on an affaire of another member.
  colleague: {} as Viewer,
  // A member of another tenant, whose tenant has no takeoff module; owns the empty affaire without takeoff.
  stranger: {} as Viewer,
};

function psql(sql: string) {
  return execFileSync(process.env.E2E_ARMY_LOCAL_PSQL!, ["-X", "-v", "ON_ERROR_STOP=1", "-At", "-d", process.env.E2E_ARMY_LOCAL_DB_URL!], {
    input: sql, encoding: "utf8",
  }).trim();
}

/** A typical affaire: 3 versions (the current one a draft of 100 lines in 5 lots), 8 documents and a brief, 1 completed takeoff job, 2 rules. */
function fixtureSql() {
  const { engineer, colleague, stranger, director } = viewers;
  const [v1, v2, v3] = ids.versions;
  const documents = Array.from({ length: 8 }, (_, index) => `('${id()}', '${ids.tenant}', '${ids.typical}', '${ids.upload}',
    '${engineer.userId}', 'piece-fictive-${index + 1}.pdf', 'application/pdf', 14, '${ids.typical}/piece-${index + 1}.pdf', 'uploaded',
    'classified', now() - interval '1 hour')`).join(",\n");
  return `\\set ON_ERROR_STOP on
begin;
insert into public.tenants (id, name, slug) values
  ('${ids.tenant}', 'Coût fictif', 'cout-fictif-${ids.tenant}'), ('${ids.otherTenant}', 'Autre fictif', 'autre-fictif-${ids.otherTenant}');
update public.tenant_memberships set is_default = false
  where user_id in ('${engineer.userId}', '${colleague.userId}', '${stranger.userId}', '${director.userId}');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values
  ('${ids.tenant}', '${engineer.userId}', 'engineer', true), ('${ids.tenant}', '${colleague.userId}', 'engineer', true),
  ('${ids.tenant}', '${director.userId}', 'director', true),
  ('${ids.otherTenant}', '${stranger.userId}', 'engineer', true);
update public.feature_flags set enabled = true where tenant_id = '${ids.tenant}' and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('${ids.typical}', '${ids.tenant}', '${engineer.userId}', 'Affaire fictive typique'),
  ('${ids.empty}', '${ids.tenant}', '${engineer.userId}', 'Affaire fictive vide'),
  ('${ids.emptyWithoutTakeoff}', '${ids.otherTenant}', '${stranger.userId}', 'Affaire fictive vide sans métré'),
  ('${ids.archived}', '${ids.tenant}', '${engineer.userId}', 'Affaire fictive archivée');
create temporary table fictional_lots on commit drop as select gen_random_uuid() as id, n from generate_series(1, 5) n;
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version) values
  ('${v1}', '${ids.tenant}', '${ids.typical}', 1, 'draft', 1), ('${v2}', '${ids.tenant}', '${ids.typical}', 2, 'draft', 1),
  ('${v3}', '${ids.tenant}', '${ids.typical}', 3, 'draft', 1),
  ('${ids.archivedVersion}', '${ids.tenant}', '${ids.archived}', 1, 'draft', 1);
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
  select lot.id, '${ids.tenant}', '${v3}', 'section', lot.n, 'Lot fictif ' || lot.n from fictional_lots lot;
insert into public.estimate_items (tenant_id, version_id, parent_id, item_type, line_nature, position, title, description, quantity,
    unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
  select '${ids.tenant}', '${v3}', lot.id, 'line', 'supply_only', line.n, 'Ouvrage fictif ' || line.n, 'u', 2, 1500, 2000, 1, 0, 1, 1500, 3000,
    600, 3600
  from generate_series(1, 100) line(n) join fictional_lots lot on lot.n = 1 + (line.n - 1) / 20;
set local session_replication_role = replica;
update public.estimate_projects set is_archived = true where id = '${ids.archived}';
update public.estimate_versions set status = 'archived', updated_at = now() - interval '3 days' where id = '${v1}';
update public.estimate_versions set status = 'sent', updated_at = now() - interval '2 days' where id = '${v2}';
insert into public.affaire_intake_uploads (id, tenant_id, project_id, created_by, status) values
  ('${ids.upload}', '${ids.tenant}', '${ids.typical}', '${engineer.userId}', 'ready');
insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, created_by, file_name, mime_type, size_bytes, storage_path,
    upload_status, classification_status, classified_at) values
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

// Importing Next's dependency tree on a mounted Windows checkout can take
// longer than the render timeout. No request or render is made in this hook.
beforeAll(async () => {
  if (enabled) await import("@/app/dashboard/affaires/[projectId]/page");
}, 240_000);

afterAll(() => {
  vi.unstubAllEnvs();
});

/** The longest chain of requests where each one started after the previous one ended. */
function longestChain(calls: Array<{ start: number; end: number }>) {
  const sorted = [...calls].sort((left, right) => left.start - right.start);
  const depth: number[] = [];
  sorted.forEach((call, index) => {
    depth[index] = 1 + Math.max(0, ...sorted.slice(0, index).map((other, otherIndex) => other.end <= call.start ? depth[otherIndex] : 0));
  });
  return Math.max(0, ...depth);
}

/**
 * One server request of the viewer, with the PostgREST requests it sent. A page render shares React's request cache; a
 * Route Handler has none (`routeHandler`), so its request memos read every time.
 */
async function asViewer<T>(viewer: Viewer, run: () => Promise<T>, options: { routeHandler?: boolean } = {}) {
  viewerClient = viewer.client!;
  recorder.calls = [];
  try {
    const result = await (options.routeHandler ? run() : runInRequestScope(run));
    const calls = recorder.calls;
    return { result, calls: calls.length, rounds: longestChain(calls), targets: calls.map((call) => call.target), requests: calls };
  } finally {
    recorder.calls = null;
    viewerClient = null;
  }
}

type HubProps = ComponentProps<typeof AffaireHub>;

async function renderPage(projectId: string, search: Record<string, string> = {}) {
  const { default: AffaireHubPage } = await import("@/app/dashboard/affaires/[projectId]/page");
  const element = await AffaireHubPage({ params: Promise.resolve({ projectId }), searchParams: Promise.resolve(search) }) as ReactElement<HubProps>;
  return element.props;
}

async function readPanel(projectId: string, panel: AffaireHubPanel, search: Record<string, string> = {}) {
  const { GET } = await import("@/app/api/affaires/[projectId]/hub/[panel]/route");
  const query = new URLSearchParams(search);
  const response = await GET(new Request(`http://localhost/api/affaires/${projectId}/hub/${panel}?${query}`),
    { params: Promise.resolve({ projectId, panel }) });
  return { status: response.status, body: await response.json() as { ok: boolean; data?: unknown } };
}

/** The finish line's checks are dated when they run: two reads of the same version differ by that instant only. */
function undated(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, item) => (key === "checkedAt" ? null : item)));
}

it.runIf(enabled)("renders a typical and an empty affaire within their PostgREST budgets", async () => {
  const typical = await asViewer(viewers.engineer, () => renderPage(ids.typical));
  const empty = await asViewer(viewers.engineer, () => renderPage(ids.empty));
  const emptyWithoutTakeoff = await asViewer(viewers.stranger, () => renderPage(ids.emptyWithoutTakeoff));
  for (const [label, cost] of Object.entries({ typical, empty, emptyWithoutTakeoff })) {
    console.info(`${label}: ${cost.calls} PostgREST requests, ${cost.rounds} rounds\n  ${cost.targets.join("\n  ")}`);
  }

  // Main, whose first response reads every panel (317a377fe): 72 requests in 14 rounds, 35 in 6, 22 in 6.
  typicalFirstPaint = typical.calls;
  expect(typical.calls).toBeLessThanOrEqual(COSTS.firstVisit);
  // The rounds are logged, not bounded: which of two requests that run together ends first is timing, so the same tree
  // measured 10 and 11 (CI, run 46649681476) with the same 60 requests. Before #812, at 317a377fe: 14. The request
  // counts are the bounds; the order assertions below compare a read with the end of a read the code waits on.
  // 26, not 25: with the launch by request active, as in production, the page also asks whether plans are dispatched one by one.
  expect(empty.calls).toBeLessThanOrEqual(26);
  expect(emptyWithoutTakeoff.calls).toBeLessThanOrEqual(15);
  // The first render projects the draft's approval (a write that keeps updated_at) and reads the current version again
  // only once that write is done: the finish line and the hub start from the written row.
  const projection = typical.requests.filter((request) => request.target === "PATCH estimate_versions");
  const currentVersionReads = typical.requests.filter((request) => request.target === "GET estimate_versions" &&
    request.search.includes("order=version_number.desc,updated_at.desc") && request.search.includes("limit=1"));
  expect(projection).toHaveLength(1);
  expect(currentVersionReads).toHaveLength(2);
  expect(currentVersionReads[1].start).toBeGreaterThanOrEqual(projection[0].end);
  // The dossier opens first: the timeline and the margin card wait for « Chiffrage ». The register, the decision journal
  // and the finish line share most of their reads with this response, so it carries them.
  expect(typical.result.deferredPanels).toEqual(AFFAIRE_HUB_PANELS);
  expect(typical.result.timeline).toBeNull();
  expect(typical.result.marginAnalysis ?? null).toBeNull();
  expect(typical.result.registerScopeOptions?.lots).toHaveLength(5);
  expect(typical.result.approvalJournal).not.toBeNull();
  expect(typical.result.finishLineSummary?.versionId).toBe(ids.versions[2]);
}, 120_000);

it.runIf(enabled)("reads a closed panel when it opens with what a link to its section renders, behind the page's check", async () => {
  const expectPanel = async (panel: AffaireHubPanel, search: Record<string, string>, shown: unknown) => {
    const { result } = await asViewer(viewers.engineer, () => readPanel(ids.typical, panel, search));
    expect(result.status, panel).toBe(200);
    expect(undated(result.body.data), panel).toEqual(undated(shown));
    // What the OpenAPI contract documents for the panel.
    expect(AFFAIRE_HUB_PANEL_RESPONSE_SCHEMAS[panel].safeParse(result.body.data).error, panel).toBeUndefined();
  };

  const estimate = (await asViewer(viewers.engineer, () => renderPage(ids.typical, { view: "estimate" }))).result;
  expect(estimate.deferredPanels).not.toContain("timeline");
  // Outside expert mode the page shows no margin card: it is not read.
  expect(estimate.marginAnalysis ?? null).toBeNull();
  expect(estimate.timeline?.items.map((item) => item.version_number)).toEqual([3, 2, 1]);
  await expectPanel("timeline", { view: "estimate" }, estimate.timeline);

  // The margin card shows to an expert only: the first response reads it for an expert, whatever the section.
  psql(`update public.profiles set ui_mode = 'expert' where id = '${viewers.engineer.userId}'`);
  try {
    const expert = (await asViewer(viewers.engineer, () => renderPage(ids.typical))).result;
    expect(expert.marginAnalysis).toMatchObject({ currentVersionId: ids.versions[2] });
  } finally {
    psql(`update public.profiles set ui_mode = 'simplified' where id = '${viewers.engineer.userId}'`);
  }
}, 120_000);

it.runIf(enabled)("refuses every panel, with the page's 404, to a member the page refuses", async () => {
  // Another engineer of the tenant, a member of another tenant, and the owner of an archived affaire.
  const refusals = [
    { viewer: viewers.colleague, projectId: ids.typical },
    { viewer: viewers.stranger, projectId: ids.typical },
    { viewer: viewers.engineer, projectId: ids.archived },
  ];
  for (const { viewer, projectId } of refusals) {
    const page = await asViewer(viewer, () => renderPage(projectId).then(() => null, (error: { digest?: string }) => error.digest));
    expect(page.result).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    for (const panel of AFFAIRE_HUB_PANELS) {
      const { result } = await asViewer(viewer, () => readPanel(projectId, panel));
      expect({ panel, projectId, status: result.status, data: result.body.data }).toEqual({ panel, projectId, status: 404, data: undefined });
      // Nothing of the affaire leaves the server: not its versions, not its row.
      expect(JSON.stringify(result.body)).not.toContain(ids.archivedVersion);
      expect(JSON.stringify(result.body)).not.toContain(ids.versions[2]);
    }
  }
}, 120_000);

it.runIf(enabled)("opens « Chiffrage » for a bounded cost, and costs no member more than main's page", async () => {
  const unknown = await asViewer(viewers.engineer, () => readPanel(ids.typical, "unknown" as AffaireHubPanel), { routeHandler: true });
  expect([unknown.result.status, unknown.calls]).toEqual([400, 0]);

  // Each call is one request scope (the route's runInRouteRequestScope; a Route Handler has no React request cache): the
  // loader checks the member and the affaire first, once, and reads the versions only after that check.
  const openEstimate = async (viewer: Viewer) => {
    const opened = await asViewer(viewer, () => readPanel(ids.typical, "timeline"), { routeHandler: true });
    expect(opened.result.status).toBe(200);
    console.info(`open timeline: ${opened.calls} PostgREST requests, ${opened.rounds} rounds\n  ${opened.targets.join("\n  ")}`);
    const [member, affaire, ...reads] = opened.requests;
    expect([member.target, affaire.target]).toEqual(["GET tenant_memberships", "GET estimate_projects"]);
    expect(opened.targets.filter((target) => target === "GET tenant_memberships")).toHaveLength(1);
    for (const read of reads) expect(read.start, read.target).toBeGreaterThanOrEqual(affaire.end);
    return opened.calls;
  };
  const visit = async (viewer: Viewer) => (await asViewer(viewer, () => renderPage(ids.typical))).calls;
  const asExpert = async <T,>(viewer: Viewer, run: () => Promise<T>) => {
    psql(`update public.profiles set ui_mode = 'expert' where id = '${viewer.userId}'`);
    try {
      return await run();
    } finally {
      psql(`update public.profiles set ui_mode = 'simplified' where id = '${viewer.userId}'`);
    }
  };

  // A refused member gets the 404 after the member and the affaire only: nothing of the panel is read.
  const refused = await asViewer(viewers.colleague, () => readPanel(ids.typical, "timeline"), { routeHandler: true });
  expect([refused.result.status, refused.targets]).toEqual([404, ["GET tenant_memberships", "GET estimate_projects"]]);

  const timeline = await openEstimate(viewers.engineer);
  // 5 inside the page, plus the member and the affaire.
  expect(timeline).toBeLessThanOrEqual(7);
  const laterVisit = await visit(viewers.engineer);
  const measured: Record<keyof typeof COSTS, number> = {
    firstVisit: typicalFirstPaint,
    laterVisit,
    expert: await asExpert(viewers.engineer, async () => await visit(viewers.engineer) + await openEstimate(viewers.engineer)),
    expertAcceptedVersion: 0,
    expertDirector: await asExpert(viewers.director, async () => await visit(viewers.director) + await openEstimate(viewers.director)),
  };
  psql(`begin; set local session_replication_role = replica;
    update public.estimate_versions set status = 'accepted' where id = '${ids.versions[1]}'; commit;`);
  try {
    measured.expertAcceptedVersion = await asExpert(viewers.engineer,
      async () => await visit(viewers.engineer) + await openEstimate(viewers.engineer));
  } finally {
    psql(`begin; set local session_replication_role = replica;
      update public.estimate_versions set status = 'sent' where id = '${ids.versions[1]}'; commit;`);
  }

  console.info([
    ...Object.entries(measured).map(([key, value]) => `${key}: ${value} requests`),
    `first visit, then « Chiffrage »: ${typicalFirstPaint + timeline} requests (derived)`,
    `later visit, then « Chiffrage »: ${laterVisit + timeline} requests (derived)`,
  ].join("\n"));
  for (const [key, bound] of Object.entries(COSTS)) expect(measured[key as keyof typeof COSTS], key).toBeLessThanOrEqual(bound);
}, 120_000);
