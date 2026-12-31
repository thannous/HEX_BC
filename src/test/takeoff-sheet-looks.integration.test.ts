import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument } from "pdf-lib";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as follow, POST as ask } from "@/app/api/affaires/[projectId]/takeoff/sheet-looks/route";
import { GET as followChecks, POST as askCheck } from "@/app/api/takeoff/jobs/[jobId]/drawing-checks/route";
import { defaultAiAccessDirectory } from "@/lib/ai/access/api-key-store";
import { claudeKeyAccess } from "@/lib/ai/access/claude-api";
import { CLAUDE_PRICES, costOfClaudeUsage } from "@/lib/ai/access/claude-pricing";
import { E2E_SECRET_STORE } from "@/lib/ai/access/secret-store";
import { ownerKey } from "@/lib/ai/chatgpt-local-store";
import { usdCentsForEuros } from "@/lib/ai/request-ceilings";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { renderSheetPdf, type Sheet } from "@/lib/takeoff/bench/fictional-plans/sheet";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import { createTakeoffPreparationSnapshot, takeoffPreparationSourceSchema, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import { loadPreparedPlanSource } from "@/lib/takeoff/preparation-source-loader";
import { changePlanScope } from "@/lib/takeoff/plan-scope";
import { getPreparationPlanSourceVersion } from "@/lib/takeoff/preparation-sources";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";
import { jsonbTextBytes } from "@/lib/takeoff/rules/jsonb-size";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { CARD_BRIEF } from "@/lib/takeoff/sheet-look/card-prompt";
import type { CheckResult } from "@/lib/takeoff/sheet-look/check-answer";
import type { DrawingCheckPreview, DrawingCheckView } from "@/lib/takeoff/sheet-look/check-contracts";
import { readStoredLines } from "@/lib/takeoff/sheet-look/check-lines-server";
import { CHECK_ANSWER_SCHEMA, CHECK_BRIEF } from "@/lib/takeoff/sheet-look/check-prompt";
import { drawCheck, planCheck } from "@/lib/takeoff/sheet-look/check-request-server";
import type { SheetCardPreview, SheetLookView } from "@/lib/takeoff/sheet-look/contracts";
import { keptCardsOfJob } from "@/lib/takeoff/sheet-look/kept-cards-server";
import { DRAWING_CHECK, SHEET_CARD } from "@/lib/takeoff/sheet-look/reader";
import { VECTOR_ITEM_EXCLUSION_REASON } from "@/lib/takeoff/vectors/alternatives";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { penId } from "@/lib/takeoff/vectors/review-questions.test-utils";
import { buildTakeoffVectorPersistence } from "@/lib/takeoff/vectors/worker-persistence-server";
import { readTakeoffVectorPages, type VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";
import type { Database } from "@/types/database";
import { assertLoopbackSupabaseUrl } from "./local-supabase-status";

// The card of a sheet, from its route to the reading that uses it: a real PostgreSQL, PostgREST and Storage, the real adapter
// of the member's key, and a provider that answers here. Ways it could lie:
// - a request sent twice or without its last checks: a double click, two people, a lost answer of the database, a slow drawing;
// - one more paid for beside another than the last one, which ended after the price was shown;
// - a cost that is not the bill: 0 for what may have been billed, a bill for what never left;
// - another price sealed than the one shown, or paid with another key;
// - a sheet that leaves although part of it was hidden, set aside, or belongs to someone else;
// - a company without the switch whose affaire is read all the same;
// - a card that failed, or was made for other bytes or another affaire, that changes a reading;
// - the key, the brief, a picture, the answer or the token of the process in a log or in an answer.
// Run by `npm run db:ci:local` after the RLS matrix. Fictional sheets and keys only: nothing leaves this machine.

const enabled = process.env.MERGEONE_DATABASE_INTEGRATION === "1";
const HOST = "localhost:3164";
const ids = { tenant: randomUUID(), project: randomUUID(), other: randomUUID(), planSet: randomUUID(), otherSet: randomUUID(), user: "" };
const PLANS = { sheet: randomUUID(), copy: randomUUID(), reference: randomUUID(), foreign: randomUUID() };
const NAMES = { project: "École fictive des Tilleuls", plan: "etage-fictif.pdf", tenant: "Fiches fictives" };
/** The sheet asked by default: a pen the rules name, two they leave open. */
const SHEET = { planFileId: PLANS.sheet, page: 1 }, SECOND = { planFileId: PLANS.sheet, page: 2 };
const PENS = { open: "#00a0ff", other: "#e00000" }, OPEN = penId(PENS.open, 1.2);
/** Written in every answer of the provider, nowhere else. */
const CONVENTION = "Convention inventée du bureau fictif";

let session: SupabaseClient<Database>;
let directory = "", backend = "";
/** What runs once the request is answered. */
const afterwards: Array<() => Promise<void>> = [];
/** The pictures drawn for real, once for each request; `undrawn`: they cannot be. How many were drawn at once. */
const drawing = { undrawn: false, now: 0, most: 0 };
/** Until when the database does not answer; a wait lasts here a hundredth of its time. */
let awayUntil = 0;
const HASTE = 100;
const opened = { on: HOST };

vi.mock("next/server", async (original) => ({ ...await original<object>(), after: (task: () => Promise<void>) => { afterwards.push(task); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: opened.on }) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => session }));
vi.mock("@/lib/ai/local-profile-root", async (original) => ({ ...await original<object>(), localProfileRoot: () => directory }));
vi.mock("node:timers/promises", async (original) => {
  const real = await original<typeof import("node:timers/promises")>();
  // Not the short ones around the member's key.
  const setTimeout = (ms: number) => real.setTimeout(ms >= 500 ? ms / HASTE : ms);
  return { ...real, setTimeout, default: { ...real, setTimeout } };
});
/** The same bytes give the same page and the same pictures: read and drawn for real the first time. */
function once<T>(effect: (key: string) => Promise<T>) {
  const known = new Map<string, Promise<T>>();
  return (key: string) => { const made = known.get(key) ?? effect(key); known.set(key, made); return made; };
}
vi.mock("@/lib/takeoff/vectors/extraction", async (original) => {
  const real = await original<typeof import("@/lib/takeoff/vectors/extraction")>(), inputs = new Map<string, Uint8Array>();
  const read = once((key) => real.extractVectorPage(inputs.get(key)!, Number(key.split(":")[1])));
  return { ...real, extractVectorPage: (bytes: Uint8Array, page: number) => { const key = `${sha256Hex(bytes)}:${page}`; inputs.set(key, bytes); return read(key); } };
});
vi.mock("@/lib/takeoff/sheet-look/card-request-server", async (original) => {
  const real = await original<typeof import("@/lib/takeoff/sheet-look/card-request-server")>(), inputs = new Map<string, Parameters<typeof real.drawCard>>();
  const draw = once((key) => real.drawCard(...inputs.get(key)!));
  const drawCard: typeof real.drawCard = async (bytes, plan) => {
    const key = `${sha256Hex(bytes)}:${JSON.stringify([plan.parts, plan.evidence])}`;
    inputs.set(key, [bytes, plan]);
    drawing.most = Math.max(drawing.most, drawing.now += 1);
    try {
      return drawing.undrawn ? null : await draw(key);
    } finally {
      drawing.now -= 1;
    }
  };
  return { ...real, drawCard };
});
vi.mock("@/lib/takeoff/sheet-look/check-request-server", async (original) => {
  const real = await original<typeof import("@/lib/takeoff/sheet-look/check-request-server")>(), inputs = new Map<string, Parameters<typeof real.drawCheck>>();
  const draw = once((key) => real.drawCheck(...inputs.get(key)!));
  const drawCheck: typeof real.drawCheck = async (bytes, plan) => {
    const key = `${sha256Hex(bytes)}:${sha256Hex(JSON.stringify([plan.parts, plan.views]))}`;
    inputs.set(key, [bytes, plan]);
    drawing.most = Math.max(drawing.most, drawing.now += 1);
    try {
      return await draw(key);
    } finally {
      drawing.now -= 1;
    }
  };
  return { ...real, drawCheck };
});

/** What is read in the answer of a check, when a test decides it. */
const kept: { result: CheckResult | null } = { result: null };
vi.mock("@/lib/takeoff/sheet-look/check-answer", async (original) => {
  const real = await original<typeof import("@/lib/takeoff/sheet-look/check-answer")>();
  return { ...real, readCheckAnswer: (...said: Parameters<typeof real.readCheckAnswer>) => kept.result ?? real.readCheckAnswer(...said) };
});

function psql(sql: string) {
  return execFileSync(process.env.E2E_ARMY_LOCAL_PSQL!, ["-X", "-v", "ON_ERROR_STOP=1", "-qAt", "-d", process.env.E2E_ARMY_LOCAL_DB_URL!], { input: sql, encoding: "utf8" }).trim();
}
const switchOn = () => psql(`insert into private.takeoff_sheet_look_activation (tenant_id, card_from) values ('${ids.tenant}', now()) on conflict do nothing`);
const switchOff = () => psql(`delete from private.takeoff_sheet_look_activation where tenant_id = '${ids.tenant}'`);
const role = (name: string) => psql(`update public.tenant_memberships set role = '${name}' where tenant_id = '${ids.tenant}' and user_id = '${ids.user}'`);
const mask = () => psql(`insert into public.takeoff_object_books (tenant_id, project_id, revision, kinds, masks, updated_by)
  values ('${ids.tenant}', '${ids.project}', 1, '[]', '[{"sha256":"${"a".repeat(64)}","page":1,"box":[0,0,1,1]}]', '${ids.user}')`);
const unmask = () => psql(`delete from public.takeoff_object_books where project_id = '${ids.project}'`);
type Row = Database["public"]["Tables"]["takeoff_sheet_looks"]["Row"];
const rows = () => JSON.parse(psql(`select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at), '[]') from public.takeoff_sheet_looks l where l.tenant_id = '${ids.tenant}'`)) as Row[];
const rowOf = (id: string) => rows().find((row) => row.id === id)!;
const change = (id: string, set: string) => psql(`update public.takeoff_sheet_looks set ${set} where id = '${id}'`);

// The provider ------------------------------------------------------------------------------------------------------

type Asked = { aliases: string[]; pictures: string[]; body: string };
/** Every request that reached the provider, as it was received. */
const sent: Asked[] = [];
/** What the database was asked, what it answered with an error, and the functions whose next answer is lost once they have run. */
const requests: string[] = [], refusals: string[] = [];
const lost: Array<{ rpc: string; then?: () => void }> = [];
/** The reads that also asked for a count or skipped rows: the member's right is asked again to the lines they do not give. */
const twice: string[] = [];
/** What happens just before the next read or call of this name, and the reads the database cannot answer. */
const meanwhile: Array<{ name: string; happens: () => Promise<unknown> }> = [];
let unread: string | null = null;
/** Everything written in the log and answered to a screen, and what must never be found there. */
const told: string[] = [], tokens = new Set<string>(), keys: string[] = [];
let answer: ((asked: Asked) => Response | Promise<Response>) | null = null;

const USAGE = { input: 21_000, output: 4_300 };
const BILL = costOfClaudeUsage({ ...USAGE, cacheRead: 0, cacheWrite: 0, region: "global" });
const stream = (text: string, stop: string | null = "end_turn") => new Response([
  { type: "message_start", message: { model: CLAUDE_PRICES.model, usage: { input_tokens: USAGE.input, output_tokens: 1, inference_geo: "global" } } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  ...(stop ? [{ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: USAGE.output } }, { type: "message_stop" }] : []),
].map((value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`).join(""));
/** The first pen is cold water, sure; the others are existing pipes. */
const card = ({ aliases }: Asked, network = "EF") => stream(JSON.stringify({ convention: CONVENTION, stylos: aliases.map((g, index) => (
  { g, reponse: network, statut: index === 0 ? "à poser" : "existant", sur: 0.95, pourquoi: "légende fictive" })) }));
const refuse = (status: number, message = "Fictif") => () => Response.json({ type: "error", error: { type: "fictional", message } }, { status });

// The affaire -------------------------------------------------------------------------------------------------------

async function createMember() {
  const account = { email: `fiches-${randomUUID()}@example.test`, password: `Fiches-${randomUUID()}-A1!` };
  const created = await createServiceRoleClient().auth.admin.createUser({ ...account, email_confirm: true });
  return { id: created.data.user!.id, async signIn() {
    const client = createClient<Database>(backend, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    expect((await client.auth.signInWithPassword(account)).error).toBeNull();
    return client;
  } };
}
async function saveKey(userId = ids.user, tenantId = ids.tenant) {
  const key = `sk-ant-api03-${randomBytes(30).toString("base64url")}`;
  keys.push(key);
  expect((await claudeKeyAccess().save({ userId, tenantId }, { key })).status).toBe("saved");
}
/** Someone else, in this company or in another one that has the card too. */
async function someone(as: string, tenant = ids.tenant) {
  const { id, signIn } = await createMember();
  psql(`insert into public.tenants (id, name, slug) values ('${tenant}', 'Autre fictif', 'autre-${tenant}') on conflict do nothing;
update public.tenant_memberships set is_default = false where user_id = '${id}';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values ('${tenant}', '${id}', '${as}', true);
insert into public.feature_flags (tenant_id, flag_key, enabled) values ('${tenant}', 'TAKEOFF_MODULE_ENABLED', true) on conflict (tenant_id, flag_key) do update set enabled = true;
insert into private.takeoff_sheet_look_activation (tenant_id, card_from) values ('${tenant}', now()) on conflict do nothing;`);
  await saveKey(id, tenant);
  return signIn();
}

/** A frame, a pipe its layer names, and the pens the rules leave open, each at its height. A page copied to another file loses its layers. */
const drawn = (open: Array<[color: string, y: number]>) => renderSheetPdf({ title: "Fictif", subject: "Fictif", draw(page: Sheet) {
  page.rectangle(10, 10, 400, 277, { stroke: { color: "#404040", width: 1 } });
  if (open.length === 0) return;
  page.layer("PLB_EF", () => page.polylines([[[30, 200], [250, 200]]], { color: "#0000ff", width: 1.2 }));
  page.text("EF Cuivre Ø22", [100, 202], 8);
  for (const [color, y] of open) page.polylines([[[30, y], [y + 100, y], [y + 100, y + 30]]], { color, width: 1.2 });
} });
async function planBytes() {
  const both: Array<[string, number]> = [[PENS.open, 120], [PENS.other, 60]];
  const pdf = await PDFDocument.load(await drawn(both));
  for (const open of [both.slice(0, 1), []]) pdf.addPage((await pdf.copyPages(await PDFDocument.load(await drawn(open)), [0]))[0]);
  // A scan, then a sheet with a contour, and a section.
  const canvas = createCanvas(1200, 850), context = canvas.getContext("2d");
  context.fillStyle = "#f4f4f4";
  context.fillRect(0, 0, 1200, 850);
  const { width, height } = pdf.getPage(0).getSize(), scan = pdf.addPage([width, height]);
  scan.drawImage(await pdf.embedPng(canvas.toBuffer("image/png")), { x: 0, y: 0, width, height });
  for (let page = 5; page <= 6; page += 1) pdf.addPage((await pdf.copyPages(await PDFDocument.load(await drawn(both)), [0]))[0]);
  return pdf.save();
}

let plan: { bytes: Uint8Array; sha256: string }, preparation: TakeoffPreparation;
const withContour = (page: number): TakeoffPreparation => ({ ...preparation, scope: { ...preparation.scope, plan_areas: preparation.scope.plan_areas!.map((area) => ({ ...area, page })) } });
const writeDraft = (draft: TakeoffPreparation = preparation) => psql(`insert into public.takeoff_preparations (tenant_id, project_id, draft, updated_by)
  values ('${ids.tenant}', '${ids.project}', $json$${JSON.stringify(draft)}$json$, '${ids.user}') on conflict (tenant_id, project_id) do update set draft = excluded.draft, revision = takeoff_preparations.revision + 1`);
const planRow = (id: string, set = ids.planSet, name = NAMES.plan) => `insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count, updated_at)
  values ('${id}', '${ids.tenant}', '${set}', '${name}', '${ids.tenant}/${set}/${id}/${name}', 'application/pdf', ${plan.bytes.length}, 6, '2026-12-01T10:00:00Z');`;

beforeAll(async () => {
  if (!enabled) return;
  expect(process.env.RLS_E2E_EPHEMERAL).toBe("1");
  backend = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  assertLoopbackSupabaseUrl(backend);
  directory = await mkdtemp(path.join(tmpdir(), "mergeone-fiches-"));
  for (const [name, value] of Object.entries({ CI: "", VERCEL: "", E2E_ARMY: "1", MERGEONE_CHATGPT_LOCAL: "1", PORT: HOST.split(":")[1], TAKEOFF_LEVEL_C_MAX_COST_CENTS: "2000" })) vi.stubEnv(name, value);
  const secrets = new Map<string, string>();
  (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE] = { kind: "e2e-memory", placeLabel: "Trousseau fictif",
    read: (service: string, account: string) => secrets.get(`${service}:${account}`) ?? null,
    write: (service: string, account: string, value: string) => secrets.set(`${service}:${account}`, value),
    remove: (service: string, account: string) => secrets.delete(`${service}:${account}`) };
  for (const method of ["debug", "log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation((...said: unknown[]) => { told.push(inspect(said, { depth: 9, maxStringLength: null })); });

  const fetchLocal = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === new URL(backend).origin) {
      if (Date.now() < awayUntil || (unread && url.search.includes(unread))) throw new TypeError("fetch failed");
      const due = meanwhile.findIndex(({ name }) => url.pathname.endsWith(`/${name}`));
      if (due !== -1) await meanwhile.splice(due, 1)[0].happens();
      requests.push(url.pathname);
      if (url.searchParams.has("offset") || new Headers(init?.headers).get("prefer")?.includes("count=")) twice.push(url.pathname);
      const response = await fetchLocal(input, init), at = lost.findIndex(({ rpc }) => url.pathname.endsWith(`/rpc/${rpc}`));
      if (!response.ok) refusals.push(await response.clone().text());
      if (at === -1) return response;
      lost.splice(at, 1)[0].then?.();
      throw new TypeError("fetch failed");
    }
    expect(url.origin).toBe("https://api.anthropic.com");
    if (url.pathname === `/v1/models/${CLAUDE_PRICES.model}`) return Response.json({ type: "model", id: CLAUDE_PRICES.model });
    expect(url.pathname).toBe("/v1/messages");
    const body = await new Response(init!.body).text();
    const parts = (JSON.parse(body) as { messages: [{ content: Array<{ text?: string; source?: { data: string } }> }] }).messages[0].content;
    const asked: Asked = { body, pictures: parts.flatMap(({ source }) => source?.data ?? []), aliases: parts.flatMap(({ text }) => /^Stylo (G\d+)\.$/.exec(text ?? "")?.[1] ?? []) };
    sent.push(asked);
    return (answer ?? card)(asked);
  });

  const service = createServiceRoleClient(), member = await createMember();
  ids.user = member.id;
  const bytes = await planBytes();
  plan = { bytes, sha256: sha256Hex(bytes) };
  psql(`begin;
insert into public.tenants (id, name, slug) values ('${ids.tenant}', '${NAMES.tenant}', 'fiches-${ids.tenant}');
update public.tenant_memberships set is_default = false where user_id = '${ids.user}';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values ('${ids.tenant}', '${ids.user}', 'engineer', true);
insert into public.feature_flags (tenant_id, flag_key, enabled) values ('${ids.tenant}', 'TAKEOFF_MODULE_ENABLED', true) on conflict (tenant_id, flag_key) do update set enabled = true;
insert into public.estimate_projects (id, tenant_id, user_id, name) values ('${ids.project}', '${ids.tenant}', '${ids.user}', '${NAMES.project}'), ('${ids.other}', '${ids.tenant}', '${ids.user}', 'Autre affaire fictive');
insert into public.plan_sets (id, tenant_id, project_id, name) values ('${ids.planSet}', '${ids.tenant}', '${ids.project}', 'Plans fictifs'), ('${ids.otherSet}', '${ids.tenant}', '${ids.other}', 'Autres plans fictifs');
${planRow(PLANS.sheet)} ${planRow(PLANS.copy, ids.planSet, "copie-fictive.pdf")} ${planRow(PLANS.reference, ids.planSet, "reference-fictive.pdf")} ${planRow(PLANS.foreign, ids.otherSet, "ailleurs-fictif.pdf")}
commit;`);
  const { data: files } = await service.from("plan_files").select("id,plan_set_id,file_path,file_name,file_size_bytes,file_hash,page_count,updated_at,metadata").eq("tenant_id", ids.tenant);
  for (const { file_path } of files!) expect((await service.storage.from("plan-files").upload(file_path, bytes, { contentType: "application/pdf" })).error).toBeNull();
  preparation = confirmedPreparationFixture().preparation;
  preparation.conventions.measurement_basis = "dimensioned";
  // The copy is in the dossier only: nobody has chosen it for the takeoff yet.
  preparation.sources = files!.filter(({ id }) => id === PLANS.sheet || id === PLANS.reference).map((file) => takeoffPreparationSourceSchema.parse({ document_id: file.id, document_name: file.file_name,
    kind: "plan", revision: "A", source_version: getPreparationPlanSourceVersion(file as never), pages: [], active: true, confirmed: true, plan_set_id: ids.planSet, file_path: file.file_path,
    page_count: 6, content_hash: plan.sha256, ...(file.id === PLANS.reference ? { plan_scope: "reference" } : {
      sheet_scales: { sha256: plan.sha256, pages: [1, 2].map((page) => ({ page, denominator: 50, basis: "confirmed" })) }, reviewed_views: [{ page: 6, kind: "coupe" }] }) }));
  preparation.scope.plan_areas = [{ id: randomUUID(), document_id: PLANS.sheet, source_sha256: plan.sha256, page: 5, label: "Zone fictive", mode: "include",
    outline: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.1 }, { x: 0.4, y: 0.4 }] }];
  writeDraft();
  switchOn();
  session = await member.signIn();
  await saveKey();
}, 120_000);

const keepTokens = () => rows().forEach((row) => tokens.add(row.run_token));
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE];
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  if (!enabled) return;
  keepTokens();
  psql(`delete from public.takeoff_sheet_looks where tenant_id = '${ids.tenant}'`);
  [requests.length, lost.length, meanwhile.length, afterwards.length, awayUntil, unread, opened.on, answer] = [0, 0, 0, 0, 0, null, HOST, null];
  Object.assign(drawing, { undrawn: false, now: 0, most: 0 });
  leaving = sent.length;
});

// The screen --------------------------------------------------------------------------------------------------------

let leaving = 0;
/** How many requests left since the test began. */
const left = () => sent.length - leaving;
async function call<T>(body?: object, projectId = ids.project) {
  const handler = body ? ask : follow;
  const response = await handler(new Request(`http://${HOST}/api/affaires/${projectId}/takeoff/sheet-looks`, body && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    { params: Promise.resolve({ projectId }) });
  const text = await response.text(), json = JSON.parse(text) as { data: T; error?: { code: string; message: string } };
  told.push(text);
  return { status: response.status, data: json.data, code: json.error?.code };
}
const looks = async () => (await call<SheetLookView[]>()).data;
const lookOf = async (id: string) => (await looks()).find((look) => look.id === id)!;
const preview = async (...sheets: Array<typeof SHEET>) => (await call<SheetCardPreview>({ action: "preview", sheets })).data;
/** What the person confirms: the key, the price and the card they were shown. */
async function shownOf(at = SHEET) {
  const { connectionId, sheets: [shown] } = await preview(at);
  if (shown.status !== "ready") throw new Error(`No price: ${shown.status}`);
  return { shown, body: { action: "launch", ...at, intentKey: randomUUID(), expectedConnectionId: connectionId, ceilingEuroCents: shown.ceilingEuroCents, lastCardId: shown.lastCardId } };
}
async function launch(at = SHEET) {
  const { shown, body } = await shownOf(at), { status, data } = await call<SheetLookView>(body);
  expect([status, data.state, afterwards.length]).toEqual([202, "preparing", 1]);
  return { id: data.id, shown, body };
}
/** This machine goes to the end of what it was asked. */
const run = () => afterwards.shift()!();

describe.runIf(enabled)("The card of a sheet", () => {
  it("shows a price that sends and writes nothing, seals it, asks once and says what it brought and cost", { timeout: 120_000 }, async () => {
    expect(await call()).toMatchObject({ status: 200, data: [] });
    const { shown, body } = await shownOf();
    expect(shown).toMatchObject({ ...SHEET, pens: 2, leftOut: 0, lastCardId: null });
    expect(shown.ceilingEuroCents % 10).toBe(0);
    expect(shown.estimateEuroCents).toBeLessThan(shown.ceilingEuroCents);
    expect([rows(), left(), requests.filter((one) => /(start|send|finish)_takeoff/.test(one))]).toEqual([[], 0, []]);

    const { status, data: { id, ...started } } = await call<SheetLookView>(body);
    expect([status, started]).toEqual([202, { ...SHEET, state: "preparing", failure: null, named: null, held: null, costEuroCents: null, finishedAt: null }]);
    // Sent again before anything left (a double click, a lost answer), then asked by another tab.
    expect(await call<SheetLookView>(body)).toMatchObject({ status: 202, data: { id } });
    expect((await call({ ...body, intentKey: randomUUID() })).code).toBe("TAKEOFF_LOOKS_RUNNING");
    expect([afterwards.length, left()]).toEqual([1, 0]);

    await run();
    expect(left()).toBe(1);
    const row = rowOf(id);
    expect(row).toMatchObject({ state: "done", failure: null, plan_content_sha256: plan.sha256, ceiling_nano_usd: usdCentsForEuros(shown.ceilingEuroCents) * 10_000_000, cost_nano_usd: BILL,
      tokens: USAGE.input + USAGE.output, created_by: ids.user, reader: { provider: "anthropic", model: CLAUDE_PRICES.model, effort: SHEET_CARD.effort, promptVersion: SHEET_CARD.promptVersion },
      result: { pens: [{ id: OPEN, network: "EF" }], nothing_to_count: [], counts: { asked: 2, named: 1, held: 1, nothing_to_count: 0, unsure: 0 } } });
    expect(row.answer).toEqual({ text: expect.stringContaining(CONVENTION), model: CLAUDE_PRICES.model });
    expect(row.bound_nano_usd).toBeLessThanOrEqual(row.ceiling_nano_usd);
    // In euros and never below the bill: 0.17 $ is 0.157 €.
    expect(await looks()).toEqual([{ id, ...SHEET, state: "done", failure: null, named: 1, held: 1, costEuroCents: 16, finishedAt: expect.any(String) }]);
    expect(await preview(SHEET)).toMatchObject({ sheets: [{ status: "ready", lastCardId: id }] });
    expect(await call<SheetLookView>(body)).toMatchObject({ status: 202, data: { id, state: "done" } });
    expect([afterwards.length, left()]).toEqual([0, 1]);
    // Neither a mandate nor a line of the takeoff's ledger.
    expect(psql(`select (select count(*) from private.takeoff_api_mandates where tenant_id = '${ids.tenant}') + (select count(*) from private.takeoff_api_calls where scope_id = '${id}')`)).toBe("0");
  });

  it("sends the pictures and what was read near the pens, never a name of the company, the affaire, the plan or the member", () => {
    const { body, pictures, aliases } = sent[0];
    expect([aliases, pictures.length]).toEqual([["G01", "G02"], 1 + 2 + 2]);
    expect(body).toContain(JSON.stringify(CARD_BRIEF).slice(1, 200));
    for (const secret of [...Object.values(ids), ...Object.values(PLANS), ...Object.values(NAMES), plan.sha256, "example.test", ...keys]) expect(body).not.toContain(secret);
  });

  it.each<[name: string, answer: NonNullable<typeof answer>, failure: string, cost: number | null]>([
    ["a key it refuses", refuse(401), "KEY", 0],
    ["a key without the model", refuse(403), "KEY", 0],
    ["an empty account", refuse(400, "You have reached your specified API usage limits."), "CREDIT", 0],
    ["an account that asks for another retention", refuse(400, "This model needs a data retention setting."), "RETENTION", 0],
    ["too many requests", refuse(429), "BUSY", 0],
    ["a provider overloaded", refuse(529), "BUSY", 0],
    ["no way to it", () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED", syscall: "connect" } }); }, "BUSY", 0],
    ["a request it does not take", refuse(413), "REJECTED", 0],
    ["a failure on its side", refuse(500), "LOST", null],
    ["a connection that ends", () => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET", syscall: "read" } }); }, "LOST", null],
    ["an answer that ends in the middle", () => stream(CONVENTION, null), "LOST", null],
    ["an answer cut at its limit", () => stream(CONVENTION, "max_tokens"), "CUT", BILL],
    ["a refusal to look", () => stream("", "refusal"), "REFUSED", BILL],
    ["an answer in words", () => stream(CONVENTION), "INVALID", BILL],
    ["an answer to something else", () => stream(JSON.stringify({ convention: CONVENTION })), "INVALID", BILL],
  ])("writes what %s cost, and never asks again", async (_, said, failure, cost) => {
    answer = said;
    const { id, body } = await launch();
    await run();
    const row = rowOf(id);
    expect(row).toMatchObject({ state: "failed", failure, cost_nano_usd: cost, tokens: cost ? USAGE.input + USAGE.output : null, result: null });
    expect(row.bound_nano_usd).toBeGreaterThan(0);
    expect(await lookOf(id)).toMatchObject({ state: "failed", failure, named: null, held: null, costEuroCents: cost ? 16 : cost });
    expect(await call<SheetLookView>(body)).toMatchObject({ data: { id, failure } });
    expect([left(), afterwards.length]).toEqual([1, 0]);
  });

  it("keeps the rest of an answer it cannot store", async () => {
    // Longer than what the database takes: the pens it names are kept all the same.
    answer = ({ aliases }) => stream(JSON.stringify({ convention: `${CONVENTION} `.repeat(10_000), stylos: aliases.map((g) => ({ g, reponse: "EF", statut: "non dit", sur: 0.9, pourquoi: "" })) }));
    const { id } = await launch();
    await run();
    expect(rowOf(id)).toMatchObject({ state: "done", cost_nano_usd: BILL, answer: null, result: { counts: { named: 2 } } });
  });

  it("sends nothing of a sheet it cannot draw whole", async () => {
    drawing.undrawn = true;
    const { id } = await launch();
    await run();
    expect([left(), requests.some((one) => one.endsWith("/send_takeoff_sheet_look"))]).toEqual([0, false]);
    expect(rowOf(id)).toMatchObject({ failure: "NOT_DRAWN", cost_nano_usd: 0, sent_at: null });
    expect(await lookOf(id)).toMatchObject({ state: "failed", failure: "NOT_DRAWN", costEuroCents: 0 });
  });

  it.each<[reason: string, happens: string, change: (id: string) => unknown, back: () => unknown]>([
    ["DISABLED", "the switch is turned off", switchOff, switchOn],
    ["PAYER_NOT_ELIGIBLE", "the payer may no longer pay", () => role("director"), () => role("engineer")],
    ["PLAN_REPLACED", "the plan is gone", () => psql(`delete from public.plan_files where id = '${PLANS.sheet}'`), () => psql(planRow(PLANS.sheet))],
    ["MASKED", "something is hidden on a plan of the affaire", mask, unmask],
    ["OVER_CEILING", "the request costs more than was announced", (id) => change(id, "ceiling_nano_usd = 10000000"), () => undefined],
    ["LEFT_OUT", "a contour is drawn on it", () => writeDraft(withContour(1)), () => writeDraft()],
    ["LEFT_OUT", "its plan becomes a reference", () => writeDraft(changePlanScope(preparation, PLANS.sheet, "reference")), () => writeDraft()],
    ["LAPSED", "its contours can no longer be read", () => writeDraft({} as never), () => writeDraft()],
    ["LAPSED", "the drawing took too long", (id) => change(id, "expires_at = now() - interval '1 second'"), () => undefined],
  ])("says %s and sends nothing when, while the sheet is drawn, %s", async (reason, _, happens, back) => {
    const { id } = await launch();
    happens(id);
    try {
      await run();
    } finally {
      back();
    }
    expect(left()).toBe(0);
    expect(rowOf(id)).toMatchObject({ state: "failed", failure: reason, sent_at: null, bound_nano_usd: null });
    expect(await lookOf(id)).toMatchObject({ failure: reason, costEuroCents: 0 });
  });

  it("asks once although every answer of the database is lost the first time", async () => {
    lost.push(...["start", "send", "finish"].map((verb) => ({ rpc: `${verb}_takeoff_sheet_look` })));
    const { id } = await launch();
    await run();
    expect([lost.length, left(), rows().length]).toEqual([0, 1, 1]);
    expect(rowOf(id)).toMatchObject({ state: "done", cost_nano_usd: BILL });
  });

  it("does not leave, and costs nothing, when what the database said was lost and it no longer agrees", async () => {
    const { id } = await launch();
    lost.push({ rpc: "send_takeoff_sheet_look", then: switchOff });
    try {
      await run();
    } finally {
      switchOn();
    }
    expect(left()).toBe(0);
    expect(rowOf(id)).toMatchObject({ failure: "LAPSED", cost_nano_usd: 0 });
    expect(await lookOf(id)).toMatchObject({ failure: "LAPSED", costEuroCents: 0 });
  });

  it("does not leave, and costs nothing, when the key's file cannot be read once the database has said yes", async () => {
    const { id } = await launch(), file = path.join(defaultAiAccessDirectory(), `${ownerKey({ userId: ids.user, tenantId: ids.tenant })}.claude.json`);
    // A folder in its place: the file is really read, and really fails.
    meanwhile.push({ name: "send_takeoff_sheet_look", happens: async () => { await rename(file, `${file}.kept`); await mkdir(file); } });
    try {
      await run();
    } finally {
      await rm(file, { recursive: true });
      await rename(`${file}.kept`, file);
    }
    expect(left()).toBe(0);
    expect(rowOf(id)).toMatchObject({ failure: "LAPSED", cost_nano_usd: 0, sent_at: expect.any(String) });
    expect(await lookOf(id)).toMatchObject({ failure: "LAPSED", costEuroCents: 0 });
  });

  it("keeps an answer already paid while the database is away, and says it is lost only when nobody could write it", async () => {
    answer = (asked) => { awayUntil = Date.now() + 40_000 / HASTE; return card(asked); };
    const { id } = await launch();
    await run();
    expect(rowOf(id)).toMatchObject({ state: "done", cost_nano_usd: BILL });

    answer = (asked) => { awayUntil = Infinity; return card(asked); };
    const { id: gone } = await launch(SECOND);
    await run();
    awayUntil = 0;
    expect(told.at(-1)).toMatch(new RegExp(`takeoff\\.sheet_look\\.unrecorded.*${gone}`, "s"));
    expect(await lookOf(gone)).toMatchObject({ state: "sent", costEuroCents: null, finishedAt: null });
    change(gone, "expires_at = now() - interval '1 second'");
    expect(await lookOf(gone)).toMatchObject({ state: "failed", failure: "LOST", costEuroCents: null, finishedAt: expect.any(String) });
    // The sheet can be asked again, by a gesture only.
    expect(left()).toBe(2);
    await launch(SECOND);
    expect(rowOf(gone)).toMatchObject({ state: "failed", failure: "LOST", cost_nano_usd: null });
  });

  it("does not leave when the database cannot be asked, nor when the server stopped while it drew", async () => {
    const { id } = await launch();
    awayUntil = Infinity;
    await run();
    awayUntil = 0;
    expect([left(), (await lookOf(id)).state]).toEqual([0, "preparing"]);
    change(id, "expires_at = now() - interval '1 second'");
    expect(await lookOf(id)).toMatchObject({ state: "failed", failure: "LAPSED", costEuroCents: 0 });
  });

  it("pays once when two people, or two tabs of one person, ask for the same sheet together", async () => {
    const mine = session, { body } = await shownOf();
    const both = await Promise.all([call<SheetLookView>(body), call<SheetLookView>(body)]);
    expect(both.map(({ status }) => status)).toEqual([202, 202]);
    expect([both[0].data.id === both[1].data.id, afterwards.length]).toEqual([true, 1]);
    await run();

    session = await someone("admin");
    const theirs = (await shownOf()).body;
    // The intention of someone else is not theirs to follow, nor to pay.
    expect(await call({ ...theirs, intentKey: body.intentKey })).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_INTENT_CONFLICT" });
    const asked = await Promise.all([theirs, { ...theirs, intentKey: randomUUID() }].map((one) => call<SheetLookView>(one)));
    session = mine;
    expect(asked.map(({ status, code }) => code ?? status).sort()).toEqual([202, "TAKEOFF_LOOKS_RUNNING"]);
    expect([afterwards.length, rows().length]).toEqual([1, 2]);
    await run();
    expect([left(), rows().map(({ state }) => state)]).toEqual([2, ["done", "done"]]);
    // The last one asked, whoever asked for it.
    expect((await looks()).map(({ id }) => id)).toEqual([rows()[1].id]);
  });

  it("does not pay again for a card that came since the price was shown, unless the person was shown it", async () => {
    const { body } = await shownOf(), later = { ...body, intentKey: randomUUID() };
    const asked = async () => { await call(body); await run(); };
    // A heavy plan takes minutes to open: the card is asked and arrives meanwhile. The same intention follows it, another one does not pay.
    meanwhile.push({ name: "takeoff_preparations", happens: asked });
    expect(await call<SheetLookView>(body)).toMatchObject({ status: 202, data: { state: "done" } });
    expect(await call(later)).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
    expect([left(), rows().length, afterwards.length]).toEqual([1, 1, 0]);
    const again = await launch();
    const [{ id: lastCardId }] = rows();
    expect(again.shown.lastCardId).toBe(lastCardId);
    // One still awaited is not either, even if it arrives before the start is recorded.
    meanwhile.push({ name: "start_takeoff_sheet_look", happens: run });
    expect(await call({ ...later, lastCardId })).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_RUNNING" });
    // A process that ended without a word holds nobody.
    change(again.id, "expires_at = now() - interval '1 second'");
    meanwhile.length = 0;
    expect(await call({ ...later, lastCardId })).toMatchObject({ status: 202 });
    expect(left()).toBe(1);
  });

  /** When someone else's look ends once the price of one more was shown: before it is asked, or once the server has looked for one. */
  const SINCE: Array<[when: string, rpc: string | null]> = [["before it is asked", null], ["between the last look for one and its start", "start_takeoff_sheet_look"]];
  it.each(SINCE)("does not pay for one more card when someone else's comes %s, and shows that one", async (_, rpc) => {
    const mine = session, theirs = await someone("admin"), { id: first } = await launch();
    await run();
    const { shown, body } = await shownOf();
    expect(shown.lastCardId).toBe(first);
    const colleague = async () => { session = theirs; await launch(); await run(); session = mine; };
    if (rpc) meanwhile.push({ name: rpc, happens: colleague });
    else await colleague();
    for (const time of ["asked", "sent again"]) expect(await call(body), time).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
    const [, { id: newer }, ...stopped] = rows();
    expect([left(), afterwards.length, stopped.map(({ failure, cost_nano_usd: cost, sent_at: at }) => [failure, cost, at])]).toEqual([2, 0, rpc ? [["CARD_ARRIVED", 0, null]] : []]);
    expect(await looks()).toEqual([expect.objectContaining({ id: newer, state: "done" })]);
    // Shown that card, the person may pay for another one.
    expect((await launch()).shown.lastCardId).toBe(newer);
  });

  it("does not pay again for a card that came while its own start was lost and asked again, and shows that card", async () => {
    const { body } = await shownOf(), theirs = { ...body, intentKey: randomUUID() };
    // The start never arrives; before it is asked again, another tab's card is asked, and finished.
    meanwhile.push({ name: "start_takeoff_sheet_look", happens: async () => { await call(theirs); await run(); throw new TypeError("fetch failed"); } });
    // Sent again after a lost answer, it is refused in the same words.
    for (const time of ["asked", "sent again"]) expect(await call(body), time).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
    const [ready, stopped] = rows();
    expect([left(), rows().length, afterwards.length]).toEqual([1, 2, 0]);
    expect(stopped).toMatchObject({ state: "failed", failure: "CARD_ARRIVED", cost_nano_usd: 0, sent_at: null });
    expect(await looks()).toEqual([expect.objectContaining({ id: ready.id, state: "done" })]);
    // Shown that card, the person may pay for another one, with another intention.
    expect(await call({ ...body, lastCardId: ready.id })).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
    expect(await call({ ...body, lastCardId: ready.id, intentKey: randomUUID() })).toMatchObject({ status: 202, data: { state: "preparing" } });
  });

  it("starts nothing, and holds nobody, when it cannot look again for a card that came", async () => {
    const { body } = await shownOf();
    meanwhile.push({ name: "start_takeoff_sheet_look", happens: async () => { unread = "state=eq.done"; } });
    expect(await call(body)).toMatchObject({ status: 500, code: "INTERNAL_ERROR" });
    unread = null;
    await run();
    expect([left(), drawing.most, afterwards.length]).toEqual([0, 0, 0]);
    expect(rows()).toEqual([expect.objectContaining({ state: "failed", failure: "LAPSED", cost_nano_usd: 0, sent_at: null })]);
    // Unread once only, it looks again, and the card is asked.
    meanwhile.push({ name: "start_takeoff_sheet_look", happens: async () => { meanwhile.push({ name: "takeoff_sheet_looks", happens: () => Promise.reject(new TypeError("fetch failed")) }); } });
    await launch();
    expect(meanwhile).toEqual([]);
  });

  it("refuses what the person was not shown: another price, another key, another sheet, more than the company allows", async () => {
    const { body, shown: { ceilingEuroCents } } = await shownOf();
    for (const wrong of [{ action: "preview", sheets: [SHEET, SHEET, SHEET, SHEET] }, { ...body, ceilingEuroCents: undefined }, { ...body, lastCardId: undefined }, { ...body, lastCardId: true }, { ...body, resend: true }]) expect((await call(wrong)).status).toBe(400);
    for (const ceiling of [ceilingEuroCents - 10, ceilingEuroCents + 10]) {
      expect(await call({ ...body, ceilingEuroCents: ceiling })).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_PRICE_CHANGED" });
    }
    vi.stubEnv("TAKEOFF_LEVEL_C_MAX_COST_CENTS", "10");
    expect(await preview(SHEET)).toMatchObject({ sheets: [{ ...SHEET, status: "over_company_maximum" }] });
    expect(await call(body)).toMatchObject({ status: 422, code: "TAKEOFF_LOOKS_OVER_COMPANY_MAXIMUM" });
    vi.stubEnv("TAKEOFF_LEVEL_C_MAX_COST_CENTS", "2000");
    // Replaced, then removed since the price was shown.
    await saveKey();
    expect(await call(body)).toMatchObject({ status: 409 });
    await claudeKeyAccess().remove({ userId: ids.user, tenantId: ids.tenant });
    expect(await call(body)).toMatchObject({ status: 422, code: "TAKEOFF_LOOKS_KEY_REQUIRED" });
    expect(await preview(SHEET)).toMatchObject({ connectionId: null, sheets: [{ status: "ready" }] });
    await saveKey();
    opened.on = "mergeone.example.test";
    for (const asked of [body, { action: "preview", sheets: [SHEET] }]) expect(await call(asked)).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_NOT_LOCAL" });
    expect((await call()).status).toBe(200);
    expect([rows(), afterwards.length, left()]).toEqual([[], 0, 0]);
  });

  it("announces and asks nothing while the most the company allows cannot be read", async () => {
    const { body } = await shownOf();
    psql(`insert into public.feature_flags (tenant_id, flag_key, enabled, value) values ('${ids.tenant}', 'TAKEOFF_C_MAX_COST_CENTS', true, '10')`);
    try {
      expect(await preview(SHEET)).toMatchObject({ sheets: [{ status: "over_company_maximum" }] });
      unread = "TAKEOFF_C_MAX_COST_CENTS";
      for (const asked of [{ action: "preview", sheets: [SHEET] }, body]) expect(await call(asked)).toMatchObject({ status: 500, code: "INTERNAL_ERROR" });
    } finally {
      psql(`delete from public.feature_flags where tenant_id = '${ids.tenant}' and flag_key = 'TAKEOFF_C_MAX_COST_CENTS'`);
    }
    expect([rows(), afterwards.length]).toEqual([[], 0]);
  });

  it("does not take a request sent again with another sheet or price for the one it is paying", async () => {
    const { body } = await launch(), second = (await shownOf(SECOND)).body;
    expect(await call({ ...second, intentKey: body.intentKey })).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_INTENT_CONFLICT" });
    expect(await call({ ...body, ceilingEuroCents: body.ceilingEuroCents + 10 })).toMatchObject({ status: 409 });
    expect([rows().length, afterwards.length]).toEqual([1, 1]);
  });

  it("does not use a key replaced once the card is asked, and still gives that card to who asks again", async () => {
    const { id, body } = await launch();
    await saveKey();
    expect(await call<SheetLookView>(body)).toMatchObject({ status: 202, data: { id } });
    await run();
    expect(left()).toBe(0);
    expect(await lookOf(id)).toMatchObject({ failure: "KEY", costEuroCents: 0 });
  });

  it("asks nothing of a sheet that has no open pen, that is not read, or of which a person set a part aside", async () => {
    const on = (page: number, planFileId = PLANS.sheet) => ({ planFileId, page });
    const refused: Array<[typeof SHEET, string, number, string]> = [
      [on(3), "nothing", 422, "NOTHING"], [on(4), "scanned", 422, "SCANNED"], [on(6), "left_out", 422, "LEFT_OUT"], [on(1, PLANS.reference), "left_out", 422, "LEFT_OUT"],
      // A contour hides the rest of the sheet, on a copy of the same file too; a list to follow does not change it.
      [on(5), "left_out", 422, "LEFT_OUT"], [on(5, PLANS.copy), "left_out", 422, "LEFT_OUT"], [on(7), "left_out", 422, "LEFT_OUT"],
    ];
    const { body } = await shownOf();
    writeDraft({ ...preparation, measurement_method: { kind: "item_list", list_revision: 1 } });
    for (const [at, status, http, code] of refused) {
      expect((await preview(at)).sheets, `${at.planFileId} ${at.page}`).toEqual([{ ...at, status }]);
      expect(await call({ ...body, ...at }), `${at.planFileId} ${at.page}`).toMatchObject({ status: http, code: `TAKEOFF_LOOKS_${code}` });
    }
    // A contour put aside with its plan, or chosen and not drawn yet, still says that the sheet is not whole; not on a plan read whole.
    const scoped = (choice: Parameters<typeof changePlanScope>[2], draft = preparation) => writeDraft(changePlanScope(draft, PLANS.sheet, choice));
    for (const [choice, at, status] of [["excluded", on(5), "left_out"], ["excluded", on(5, PLANS.copy), "left_out"], ["excluded", on(1, PLANS.copy), "ready"],
      ["reference", on(5, PLANS.copy), "left_out"], ["whole", on(5), "ready"]] as const) {
      scoped(choice);
      expect((await preview(at)).sheets, `${choice} ${at.planFileId} ${at.page}`).toEqual([expect.objectContaining({ ...at, status })]);
    }
    // Nor on a copy read whole by choice, unless a contour is in force: then the sheet is not whole for the takeoff.
    const copy = { ...preparation.sources.find((one) => one.document_id === PLANS.sheet)!, document_id: PLANS.copy, document_name: "copie-fictive.pdf" };
    const twins = changePlanScope({ ...preparation, sources: [...preparation.sources, copy] }, PLANS.copy, "whole");
    for (const [choice, status] of [["zone", "left_out"], ["excluded", "ready"], ["reference", "ready"]] as const) {
      scoped(choice, twins);
      expect((await preview(on(5, PLANS.copy))).sheets, `copy whole, ${choice}`).toEqual([expect.objectContaining({ status })]);
    }
    scoped("zone", { ...preparation, scope: { ...preparation.scope, plan_areas: [] } });
    expect(await call(body)).toMatchObject({ status: 422, code: "TAKEOFF_LOOKS_LEFT_OUT" });
    writeDraft();
    // The copy, that nobody chose yet, is a sheet like another one.
    expect((await preview(on(1, PLANS.copy), on(2, PLANS.copy), on(3, PLANS.copy))).sheets.map(({ status }) => status)).toEqual(["ready", "ready", "nothing"]);
    // Nor one of another affaire, of the same company.
    for (const asked of [{ action: "preview", sheets: [on(1, PLANS.foreign)] }, { ...body, planFileId: PLANS.foreign }]) {
      expect(await call(asked)).toMatchObject({ status: 404, code: "TAKEOFF_LOOKS_PLAN_UNKNOWN" });
    }
    mask();
    expect(await preview(SHEET, SECOND)).toMatchObject({ sheets: [{ ...SHEET, status: "masked" }, { ...SECOND, status: "masked" }] });
    expect(await call(body)).toMatchObject({ status: 422, code: "TAKEOFF_LOOKS_MASKED" });
    unmask();
    expect([rows(), afterwards.length, left()]).toEqual([[], 0, 0]);
  });

  it("does not ask again a pen a member answered, nor anything once they answered them all", async () => {
    const say = (color: string, network: string) => psql(`set session_replication_role = replica;
insert into takeoff_internal.vector_correspondences (id, tenant_id, plan_file_id, source_page, vector_page_id, group_id, network, created_by)
  values ('${randomUUID()}', '${ids.tenant}', '${PLANS.copy}', 1, '${randomUUID()}', '${penId(color, 1.2)}', '${network}', '${ids.user}')`);
    const at = { planFileId: PLANS.copy, page: 1 };
    say(PENS.open, "ECS");
    expect((await preview(at)).sheets).toEqual([expect.objectContaining({ status: "ready", pens: 1 })]);
    const { id } = await launch(at);
    await run();
    expect(rowOf(id).result).toMatchObject({ pens: [{ id: penId(PENS.other, 1.2) }] });
    say(PENS.other, "autre");
    expect((await preview(at)).sheets).toEqual([{ ...at, status: "nothing" }]);
  });

  it("is read by who sees the affaire, asked by who operates it", async () => {
    const mine = session, { body } = await launch();
    const asks = () => Promise.all([call({ action: "preview", sheets: [SHEET] }), call({ ...body, intentKey: randomUUID() }), call(body)]);
    try {
      for (const stranger of [await someone("engineer", randomUUID()), await someone("viewer"), await someone("engineer")]) {
        session = stranger;
        expect([await call(), ...await asks()].map(({ status }) => status)).toEqual([404, 404, 404, 404]);
      }
      session = await someone("director");
      expect(await call()).toMatchObject({ status: 200, data: [{ ...SHEET, state: "preparing" }] });
      expect((await asks()).map(({ status, code }) => `${status} ${code}`)).toEqual(Array(3).fill("403 TAKEOFF_LOOKS_FORBIDDEN"));
    } finally {
      session = mine;
    }
    expect([rows().length, afterwards.length]).toEqual([1, 1]);
  });

  it("answers 404 to every verb when the switch is off, before anything of the affaire or of the request is read", async () => {
    const { body } = await shownOf();
    switchOff();
    requests.length = 0;
    try {
      for (const asked of [undefined, body, { action: "preview", sheets: [SHEET] }, { nonsense: true }]) {
        expect(await call(asked)).toMatchObject({ status: 404, code: "TAKEOFF_LOOKS_DISABLED" });
      }
      expect(new Set(requests.filter((one) => !one.startsWith("/auth/")))).toEqual(new Set(["/rest/v1/tenant_memberships", "/rest/v1/feature_flags", "/rest/v1/rpc/takeoff_sheet_look_is_active"]));
    } finally {
      switchOn();
    }
  });

  it("is not there on a hosted MergeOne, even for a company that has it", async () => {
    const { body } = await launch();
    vi.stubEnv("VERCEL", "1");
    requests.length = 0;
    try {
      for (const asked of [undefined, body, { action: "preview", sheets: [SHEET] }]) expect(await call(asked)).toMatchObject({ status: 404, code: "NOT_FOUND" });
      expect(new Set(requests.filter((one) => !one.startsWith("/auth/")))).toEqual(new Set(["/rest/v1/tenant_memberships", "/rest/v1/feature_flags"]));
    } finally {
      vi.stubEnv("VERCEL", "");
    }
  });

  it("draws one sheet at a time when several are asked together", async () => {
    const { id } = await launch(), other = await call<SheetLookView>((await shownOf(SECOND)).body);
    expect([other.status, afterwards.length]).toEqual([202, 2]);
    drawing.most = 0;
    await Promise.all(afterwards.splice(0).map((task) => task()));
    expect([drawing.most, left()]).toEqual([1, 2]);
    expect(rows().map((row) => [row.id, row.state])).toEqual([[id, "done"], [other.data.id, "done"]]);
  });

  // The reading -----------------------------------------------------------------------------------------------------

  /** The job of a launch, or of its relaunch: the confirmed preparation, read again from the files themselves. */
  async function jobOf() {
    const job = { id: randomUUID(), tenant_id: ids.tenant, project_id: ids.project, plan_set_id: ids.planSet, estimate_version_id: null } as TakeoffJobProcessingRow;
    const [source] = preparation.sources.filter(({ document_id: id }) => id === PLANS.sheet).map((one) => ({ ...one, pages: [1, 2] }));
    const snapshot = createTakeoffPreparationSnapshot({ preparation: { ...preparation, sources: [source], scope: { ...preparation.scope, plan_areas: undefined } }, confirmedBy: ids.user, confirmedAt: new Date().toISOString(), revision: 1 });
    return { job, source: await loadPreparedPlanSource({ supabase: createServiceRoleClient(), job, snapshot, maxPages: 50 }) };
  }
  type Job = Awaited<ReturnType<typeof jobOf>>;
  const readingOf = async ({ job, source }: Job) => {
    const cards = await keptCardsOfJob(createServiceRoleClient(), job, source);
    return { cards, pages: await readTakeoffVectorPages(source, { extract: extractVectorPage, ...cards }) };
  };
  const isProposed = ({ geometry }: VectorPageOutcome["items"][number]) => geometry.proposed === true;

  it("proposes the network of the open pen to the job of that very plan, and to its relaunch, and changes no other line", async () => {
    const plain = await readTakeoffVectorPages((await jobOf()).source, { extract: extractVectorPage });
    await launch();
    await run();
    for (const job of [await jobOf(), await jobOf()]) {
      expect(job.source.originalPdfSources!.map(({ document }) => document)).toEqual([{ kind: "plan_file", plan_file_id: PLANS.sheet }]);
      const { pages } = await readingOf(job);
      expect(pages.map(({ items }) => items.filter(isProposed).map(({ geometry: { network, groups } }) => ({ network, groups })))).toEqual([[{ network: "EF", groups: [OPEN] }], []]);
      expect(pages.map(({ items }) => items.filter((item) => !isProposed(item)))).toEqual(plain.map(({ items }) => items));
    }
    expect(left()).toBe(1);
  });

  it("reads the same, byte for byte, with a card that failed, is for other bytes or another affaire, or cannot be read", async () => {
    const job = await jobOf(), plain = JSON.stringify(await readTakeoffVectorPages(job.source, { extract: extractVectorPage }));
    const { id } = await launch();
    const same = async (why: string) => expect(JSON.stringify((await readingOf(job)).pages), why).toBe(plain);
    await same("a card that is being drawn");
    await run();
    const { result } = rowOf(id), written = JSON.stringify(result);
    expect(JSON.stringify((await readingOf(job)).pages)).not.toBe(plain);
    for (const [why, spoil, repair] of [
      ["another version of the plan", `plan_content_sha256 = '${"0".repeat(64)}'`, `plan_content_sha256 = '${plan.sha256}'`],
      ["another affaire", `project_id = '${ids.other}'`, `project_id = '${ids.project}'`],
      ["another plan", `plan_file_id = '${PLANS.copy}'`, `plan_file_id = '${PLANS.sheet}'`],
      ["another page", "page = 3", "page = 1"],
      ["a check of the drawing", "kind = 'check'", "kind = 'card'"],
      ["a result of another version", `result = '{"schema_version":2}'`, `result = '${written}'`],
      ["a network nobody knows", `result = '${written.replace('"EF"', '"XX"')}'`, `result = '${written}'`],
      ["a pen the page does not have", `result = '${written.replace(OPEN, penId("#123456"))}'`, `result = '${written}'`],
    ]) {
      change(id, spoil);
      await same(why);
      change(id, repair);
    }
    switchOff();
    await same("a company whose switch is off");
    switchOn();
    awayUntil = Infinity;
    expect((await readingOf(job)).cards).toEqual({});
    awayUntil = 0;
    expect(told.at(-1)).toContain("takeoff.vector.cards_unread");
    // A later card of the sheet that failed takes nothing away from the one it has; one that names nothing does.
    answer = refuse(529);
    await launch();
    await run();
    expect(JSON.stringify((await readingOf(job)).pages)).not.toBe(plain);
    answer = (asked) => card(asked, "je ne sais pas");
    await launch();
    await run();
    await same("a later card that names nothing");
  });

  // The check of the drawing ------------------------------------------------------------------------------------------

  describe("The check of its drawing, once the takeoff has measured it", () => {
    const MEASURED = randomUUID(), NAME = "mesure-fictive.pdf";
    let bytes: Uint8Array, outcome: VectorPageOutcome, snapshot: object, draft: TakeoffPreparation;
    type Said = Record<string, string>;
    type Fact = { n: number; reseau: string; longueur_m: number; longe_m?: number; vues: number[] };
    const contentOf = ({ body }: Pick<Asked, "body">) => (JSON.parse(body) as { messages: [{ content: Array<{ text?: string }> }] }).messages[0].content;
    /** What Claude says of the numbers of each network: the others are pipes. */
    const review = (said: Said = { EU: "cadre", ECS: "compté plusieurs fois" }) => (asked: Asked) => {
      const { numeros } = JSON.parse(/<faits>\n(.*)\n<\/faits>/.exec(contentOf(asked).at(-1)!.text!)![1]) as { numeros: Fact[] };
      return stream(JSON.stringify({ convention: CONVENTION, avis: numeros.map(({ n, reseau }) => ({ n: [n], reponse: said[reseau] ?? "tuyau", sur: 0.9, pourquoi: "légende fictive" })) }));
    };

    /** Cold water with its size, then what has none: two waste pipes, rain water, and hot water drawn twice. A pen no rule names. */
    const drawnToMeasure = () => renderSheetPdf({ title: "Fictif", subject: "Fictif", draw(page: Sheet) {
      page.rectangle(10, 10, 400, 277, { stroke: { color: "#404040", width: 1 } });
      const pipes = (layer: string, color: string, ...lines: Array<[x0: number, x1: number, y: number]>) =>
        page.layer(layer, () => lines.forEach(([x0, x1, y]) => page.polylines([[[x0, y], [x1, y]]], { color, width: 1.2 })));
      pipes("PLB_EF", "#0000ff", [30, 390, 250], [30, 390, 235]);
      for (const y of [252, 237]) page.text("EF Cuivre Ø22", [100, y], 8);
      pipes("PLB_EU", "#804000", [30, 180, 200], [30, 170, 190]);
      pipes("PLB_EP", "#008000", [220, 300, 200]);
      pipes("PLB_ECS", "#ff0000", [30, 130, 100], [30, 125, 101]);
      page.polylines([[[250, 60], [350, 60], [350, 90]]], { color: PENS.open, width: 1.2 });
    } });

    /** As the takeoff's own writes would be, without their triggers: the state is what matters here. */
    const quietly = (sql: string) => psql(`begin; set local session_replication_role = replica; ${sql}; commit;`);
    const insert = (table: string, all: object[]) => {
      const columns = Object.keys(all[0]).join(",");
      return `insert into public.${table} (${columns}) select ${columns} from jsonb_populate_recordset(null::public.${table}, $json$${JSON.stringify(all)}$json$);`;
    };
    /** A finished takeoff of the invented sheet, as the worker keeps it. `lines`: the id of the line of each network, page by page. */
    function measure(pages: Array<Partial<VectorPageOutcome>> = [{}], job: object = {}) {
      const built = buildTakeoffVectorPersistence(pages.map((page) => ({ ...outcome, ...page })), []), own = { tenant_id: ids.tenant, job_id: randomUUID() }, result_id = randomUUID();
      quietly([insert("takeoff_jobs", [{ id: own.job_id, tenant_id: ids.tenant, project_id: ids.project, plan_set_id: ids.planSet, level: "C", status: "completed", preparation_snapshot: snapshot, ...job }]),
        insert("takeoff_results", [{ id: result_id, ...own, extracted_json: {} }]), insert("takeoff_vector_pages", built.pages.map((page) => ({ ...page, ...own, result_id }))),
        insert("takeoff_items", built.items.map((item) => ({ ...item, ...own, result_id }))), insert("takeoff_item_geometries", built.geometries.map((one) => ({ ...one, ...own })))].join("\n"));
      const lines = built.pages.map(({ id }) => Object.fromEntries(built.geometries.filter((one) => one.vector_page_id === id).map((one) => [one.geometry.network!, one.takeoff_item_id])));
      return { job: own.job_id, page: built.pages[0].id, pages: built.pages.map(({ id }) => id), line: lines[0], lines, built };
    }
    const setLine = (id: string, to: string) => quietly(`update public.takeoff_items set ${to} where id = '${id}'`);
    const setCheck = (from: "now()" | "null", where = `tenant_id = '${ids.tenant}'`) => psql(`update private.takeoff_sheet_look_activation set check_from = ${from} where ${where}`);

    async function checks<T = DrawingCheckView[]>(job: string, body?: object) {
      const response = await (body ? askCheck : followChecks)(new Request(`http://${HOST}/api/takeoff/jobs/${job}/drawing-checks`, body && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
        { params: Promise.resolve({ jobId: job }) });
      const text = await response.text(), json = JSON.parse(text) as { data: T; error?: { code: string; message: string } };
      told.push(text);
      return { status: response.status, data: json.data, code: json.error?.code, message: json.error?.message };
    }
    const price = (job: string, vectorPageId: string) => checks<DrawingCheckPreview>(job, { action: "preview", vectorPageId });
    async function shownCheck({ job, page }: { job: string; page: string }) {
      const { status, data: shown, code } = await price(job, page);
      expect([status, code]).toEqual([200, undefined]);
      return { shown, body: { action: "launch", vectorPageId: page, intentKey: randomUUID(), expectedConnectionId: shown.connectionId, ceilingEuroCents: shown.ceilingEuroCents, lastCheckId: shown.lastCheckId } };
    }
    async function launchCheck(at: { job: string; page: string }) {
      const { shown, body } = await shownCheck(at), { status, data } = await checks<{ id: string }>(at.job, body);
      expect([status, Object.keys(data), afterwards.length]).toEqual([202, ["id"], 1]);
      return { id: data.id, shown, body };
    }
    const checked = async (at: { job: string; page: string }) => { const one = await launchCheck(at); await run(); return one; };
    const lastOf = async ({ job, page }: { job: string; page: string }) => (await checks(job)).data.find(({ vectorPageId }) => vectorPageId === page)!;

    beforeAll(async () => {
      const pdf = await PDFDocument.load(await drawnToMeasure());
      // The same sheet three times again: what its takeoff kept of it says what is asked.
      for (let copy = 0; copy < 3; copy += 1) pdf.addPage((await pdf.copyPages(pdf, [0]))[0]);
      bytes = await pdf.save();
      psql(planRow(MEASURED, ids.planSet, NAME));
      const service = createServiceRoleClient(), sha256 = sha256Hex(bytes);
      const { data: file } = await service.from("plan_files").select("id,plan_set_id,file_path,file_name,file_size_bytes,file_hash,page_count,updated_at,metadata").eq("id", MEASURED).single();
      expect((await service.storage.from("plan-files").upload(file!.file_path, bytes, { contentType: "application/pdf" })).error).toBeNull();
      const source = takeoffPreparationSourceSchema.parse({ document_id: MEASURED, document_name: NAME, kind: "plan", revision: "A", source_version: getPreparationPlanSourceVersion(file as never), pages: [], active: true, confirmed: true,
        plan_set_id: ids.planSet, file_path: file!.file_path, page_count: 4, content_hash: sha256, sheet_scales: { sha256, pages: [{ page: 1, denominator: 50, basis: "confirmed" }] } });
      draft = { ...preparation, sources: [...preparation.sources, source] };
      snapshot = createTakeoffPreparationSnapshot({ preparation: { ...draft, sources: [{ ...source, pages: [1] }], scope: { ...draft.scope, plan_areas: undefined } }, confirmedBy: ids.user, confirmedAt: new Date().toISOString(), revision: 1 });
      const job = { id: randomUUID(), tenant_id: ids.tenant, project_id: ids.project, plan_set_id: ids.planSet, estimate_version_id: null } as TakeoffJobProcessingRow;
      [outcome] = await readTakeoffVectorPages(await loadPreparedPlanSource({ supabase: service, job, snapshot: snapshot as never, maxPages: 50 }), { extract: extractVectorPage });
      expect(outcome.items.map(({ geometry: { network, dn } }) => [network, dn])).toEqual([["EF", 22], ["EU", null], ["ECS", null], ["EP", null]]);
    }, 60_000);
    beforeEach(() => {
      writeDraft(draft);
      switchOn();
      setCheck("now()");
      answer = review();
      kept.result = null;
    });
    afterAll(() => { if (enabled) writeDraft(); });

    it("shows a price that sends and writes nothing, seals it, asks once, and says which strokes to look at", { timeout: 60_000 }, async () => {
      const reading = measure(), { job, page, line } = reading;
      expect(await checks(job)).toMatchObject({ status: 200, data: [] });
      requests.length = 0;
      const { shown, body } = await shownCheck(reading);
      expect(shown).toEqual({ connectionId: expect.any(String), estimateEuroCents: expect.any(Number), ceilingEuroCents: expect.any(Number), lastCheckId: null });
      expect([shown.ceilingEuroCents % 10, shown.estimateEuroCents < shown.ceilingEuroCents]).toEqual([0, true]);
      expect([rows(), left(), requests.filter((one) => /(start|send|finish)_takeoff/.test(one))]).toEqual([[], 0, []]);

      const { status, data } = await checks<{ id: string }>(job, body);
      expect([status, data]).toEqual([202, { id: expect.any(String) }]);
      expect(await checks(job, body)).toMatchObject({ status: 202, data });
      expect((await checks(job, { ...body, intentKey: randomUUID() })).code).toBe("TAKEOFF_LOOKS_RUNNING");
      expect((await checks(job)).data).toEqual([{ id: data.id, vectorPageId: page, state: "preparing", failure: null, costEuroCents: null, lastCheckId: null, found: null }]);
      expect([afterwards.length, left()]).toEqual([1, 0]);

      await run();
      expect(left()).toBe(1);
      expect(rowOf(data.id)).toMatchObject({ kind: "check", state: "done", plan_file_id: MEASURED, page: 1, plan_content_sha256: sha256Hex(bytes), ceiling_nano_usd: usdCentsForEuros(shown.ceilingEuroCents) * 10_000_000, cost_nano_usd: BILL,
        tokens: USAGE.input + USAGE.output, reader: { provider: SHEET_CARD.provider, model: CLAUDE_PRICES.model, effort: DRAWING_CHECK.effort, promptVersion: DRAWING_CHECK.promptVersion, vectorPageId: page } });
      // EF 36 m, EU 14.5 m, ECS 9.75 m, EP 4 m: the frames first, then a length to look at that no figure is told of.
      const metres = (value: number) => expect.closeTo(value, 2);
      const found = { doubts: [{ kind: "not_pipe", seen: ["cadre"], lines: [{ id: line.EU, metres: metres(14.5), strokes: [0, 1] }] }, { kind: "repeated", lines: [{ id: line.ECS, metres: null, strokes: [1] }] }],
        tooMany: false, changed: 0, waiting: 0, others: { count: 0, metres: 0 }, lengths: { shown: metres(64.25), asked: metres(28.25), unsure: 0 } };
      expect((await checks(job)).data).toEqual([{ id: data.id, vectorPageId: page, state: "done", failure: null, costEuroCents: 16, lastCheckId: data.id, found }]);
      expect((await price(job, page)).data.lastCheckId).toBe(data.id);
      // Its takeoff was sent to the estimate since: a lost answer asked again is still the check that was paid.
      quietly(`update public.takeoff_jobs set status = 'applied' where id = '${job}'`);
      expect(await checks(job, body)).toMatchObject({ status: 202, data });
      expect([afterwards.length, left()]).toEqual([0, 1]);
      // No other request of the affaire sees it: the cards of its sheets are as they were.
      expect(await looks()).toEqual([]);
    });

    it("sends the very request that was planned, byte for byte, and no name of a line, the company, the affaire, the plan nor the member", async () => {
      const reading = measure(), { built } = reading;
      quietly(`update public.takeoff_items set designation = 'Appellation fictive du membre' where job_id = '${reading.job}'`);
      // A line a member set aside is neither drawn nor asked about.
      setLine(reading.line.EP, "exclusion_reason = 'Hors de notre lot'");
      await checked(reading);
      const plan = planCheck({ page: 1, reading: outcome.record!, lines: built.geometries.filter((one) => one.takeoff_item_id !== reading.line.EP).map(({ takeoff_item_id: id, geometry }) => ({ id, item: built.items.find((item) => item.id === id)!, geometry })) });
      if (plan === "nothing") throw new Error("Expected a request.");
      const { effort, maxTokens, system, schema } = plan.request, { body } = sent.at(-1)!;
      expect([system, schema, effort]).toEqual([CHECK_BRIEF, CHECK_ANSWER_SCHEMA, DRAWING_CHECK.effort]);
      const content = (await drawCheck(bytes, plan))!.map((part) => (part.type === "text" ? part
        : { type: "image", source: { type: "base64", media_type: part.mimeType, data: part.data }, transformations: { oversized_image: "error" } }));
      expect(content.filter(({ type }) => type === "image").length).toBeGreaterThan(1);
      expect(body === JSON.stringify({ model: CLAUDE_PRICES.model, max_tokens: maxTokens, stream: true, system, messages: [{ role: "user", content }], output_config: { effort, format: { type: "json_schema", schema } } })).toBe(true);
      for (const secret of [...Object.values(ids), ...Object.values(PLANS), ...Object.values(NAMES), ...Object.values(reading.line), MEASURED, NAME, reading.job, reading.page, sha256Hex(bytes), "Appellation fictive", "example.test", ...keys]) expect(body).not.toContain(secret);
    });

    it("draws the strokes only on the plan that was measured, whole, and only for a finished takeoff that nobody sent", async () => {
      const reading = measure(), { body } = await shownCheck(reading), wrong = "0".repeat(64);
      const stranger = measure([{ page: 2 }]), upload = measure([{ document: { kind: "takeoff_job", job_id: randomUUID() } as never }]), sized = measure([{ page: 3, items: outcome.items.filter(({ geometry }) => geometry.dn !== null) }]);
      const refused = async (why: string, at: { job: string; page: string }, status: number, code: string, message?: string) => {
        for (const asked of [{ action: "preview", vectorPageId: at.page }, { ...body, intentKey: randomUUID(), vectorPageId: at.page }]) {
          expect(await checks(at.job, asked), `${why}, ${asked.action}`).toMatchObject({ status, code: `TAKEOFF_LOOKS_${code}`, ...(message && { message: expect.stringMatching(message) }) });
        }
      };
      const until = async (happens: string, back: string, why: string, status: number, code: string, message?: string) => { quietly(happens); await refused(why, reading, status, code, message); quietly(back); };
      const job = (set: string) => `update public.takeoff_jobs set ${set} where id = '${reading.job}'`, sealed = JSON.stringify(snapshot);
      await refused("a page of another takeoff", { job: reading.job, page: stranger.page }, 422, "INVALID");
      for (const status of ["processing", "applied", "failed"]) await until(job(`status = '${status}'`), job("status = 'completed'"), status, 422, "INVALID");
      await refused("a file that is in no plan of the affaire", upload, 404, "PLAN_UNKNOWN", "^MergeOne ne sait plus quelle version du plan");
      await until(job("preparation_snapshot = null"), job(`preparation_snapshot = $json$${sealed}$json$`), "an old takeoff", 404, "PLAN_UNKNOWN", "^MergeOne ne sait plus quelle version du plan");
      await until(job(`preparation_snapshot = $json$${sealed.replaceAll(sha256Hex(bytes), wrong)}$json$`), job(`preparation_snapshot = $json$${sealed}$json$`), "other bytes than those measured", 409, "PLAN_REPLACED");
      await refused("only lines that have their size", sized, 422, "NOTHING", "^Rien à contrôler sur cette feuille");
      writeDraft({ ...draft, scope: { ...draft.scope, plan_areas: [{ ...draft.scope.plan_areas![0], document_id: MEASURED, source_sha256: sha256Hex(bytes), page: 1 }] } });
      await refused("a contour", reading, 422, "LEFT_OUT");
      writeDraft(draft);
      mask();
      await refused("a mask", reading, 422, "MASKED");
      unmask();
      expect([rows(), left(), afterwards.length]).toEqual([[], 0, 0]);
      // Nothing of this was the sheet's own: it can be asked.
      expect(await checks(reading.job, body)).toMatchObject({ status: 202 });
    });

    it("refuses what the person was not shown: another price, another key, more than the company allows, another machine", async () => {
      const reading = measure(), { job } = reading, { body, shown: { ceilingEuroCents } } = await shownCheck(reading);
      for (const wrong of [{ ...body, lastCheckId: undefined }, { ...body, lastCheckId: true }, { ...body, planFileId: MEASURED }, { ...body, vectorPageId: "1" }, { action: "preview" }]) expect((await checks(job, wrong)).status).toBe(400);
      for (const ceiling of [ceilingEuroCents - 10, ceilingEuroCents + 10]) expect(await checks(job, { ...body, ceilingEuroCents: ceiling })).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_PRICE_CHANGED" });
      vi.stubEnv("TAKEOFF_LEVEL_C_MAX_COST_CENTS", "10");
      for (const asked of [body, { action: "preview", vectorPageId: reading.page }]) expect(await checks(job, asked)).toMatchObject({ status: 422, code: "TAKEOFF_LOOKS_OVER_COMPANY_MAXIMUM" });
      vi.stubEnv("TAKEOFF_LEVEL_C_MAX_COST_CENTS", "2000");
      await saveKey();
      expect((await checks(job, body)).status).toBe(409);
      await claudeKeyAccess().remove({ userId: ids.user, tenantId: ids.tenant });
      expect(await checks(job, body)).toMatchObject({ status: 422, code: "TAKEOFF_LOOKS_KEY_REQUIRED" });
      expect((await price(job, reading.page)).data.connectionId).toBeNull();
      await saveKey();
      opened.on = "mergeone.example.test";
      for (const asked of [body, { action: "preview", vectorPageId: reading.page }]) expect(await checks(job, asked)).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_NOT_LOCAL" });
      expect([rows(), left(), afterwards.length]).toEqual([[], 0, 0]);
    });

    it.each<[reason: string, happens: string, change: (page: string) => unknown, back: () => unknown]>([
      ["LEFT_OUT", "its takeoff is deleted", (page) => psql(`delete from public.takeoff_vector_pages where id = '${page}'`), () => undefined],
      ["LEFT_OUT", "its takeoff is sent to the estimate", (page) => quietly(`update public.takeoff_jobs set status = 'applied' where id = (select job_id from public.takeoff_vector_pages where id = '${page}')`), () => undefined],
      ["LEFT_OUT", "a contour is drawn on it", () => writeDraft({ ...draft, scope: { ...draft.scope, plan_areas: [{ ...draft.scope.plan_areas![0], document_id: MEASURED, source_sha256: sha256Hex(bytes), page: 1 }] } }), () => undefined],
      ["MASKED", "something is hidden on a plan of the affaire", mask, unmask],
      ["DISABLED", "the check is closed, the card is not", () => setCheck("null"), () => undefined],
      ["PLAN_REPLACED", "the plan is gone", () => psql(`delete from public.plan_files where id = '${MEASURED}'`), () => psql(planRow(MEASURED, ids.planSet, NAME))],
    ])("says %s, sends nothing and costs nothing when, while the sheet is drawn, %s", async (reason, _, happens, back) => {
      const reading = measure(), { id } = await launchCheck(reading);
      happens(reading.page);
      try {
        await run();
      } finally {
        back();
      }
      expect(left()).toBe(0);
      expect(rowOf(id)).toMatchObject({ state: "failed", failure: reason, cost_nano_usd: reason === "LEFT_OUT" ? 0 : null, sent_at: null });
    });

    it("pays once for one reading, whoever asks and whenever", async () => {
      const mine = session, theirs = await someone("admin"), reading = measure(), { job } = reading, { body } = await shownCheck(reading), other = { ...body, intentKey: randomUUID() };
      session = theirs;
      const { body: admin } = await shownCheck(reading);
      session = mine;
      const asked = await Promise.all([checks<{ id: string }>(job, body), checks<{ id: string }>(job, other)]);
      expect(asked.map(({ status, code }) => code ?? status).sort()).toEqual([202, "TAKEOFF_LOOKS_RUNNING"]);
      await run();
      // It came since the price was shown: neither another tab nor another member pays for it again without having seen it.
      const late = asked[0].status === 202 ? other : body;
      expect(await checks(job, late)).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
      session = theirs;
      expect(await checks(job, admin)).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
      session = mine;
      expect([left(), rows().length, afterwards.length]).toEqual([1, 1, 0]);
      expect(await checks(job, { ...late, lastCheckId: rows()[0].id })).toMatchObject({ status: 202 });
    });

    it.each(SINCE)("does not pay for one more check when a colleague's ends %s, and shows that one", async (_, rpc) => {
      const mine = session, theirs = await someone("admin"), reading = measure(), { job } = reading, { id: first } = await checked(reading), { shown, body } = await shownCheck(reading);
      expect([shown.lastCheckId, (await lastOf(reading)).lastCheckId]).toEqual([first, first]);
      const colleague = async () => { session = theirs; await checked(reading); session = mine; };
      if (rpc) meanwhile.push({ name: rpc, happens: colleague });
      else await colleague();
      for (const time of ["asked", "sent again"]) expect(await checks(job, body), time).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
      const [, { id: newer }, ...stopped] = rows();
      expect([left(), afterwards.length, stopped.map(({ failure, cost_nano_usd: cost, sent_at: at }) => [failure, cost, at])]).toEqual([2, 0, rpc ? [["CARD_ARRIVED", 0, null]] : []]);
      expect((await checks(job)).data).toEqual([expect.objectContaining({ id: newer, state: "done", lastCheckId: newer })]);
      // Shown that check, the member may pay for another one.
      expect((await launchCheck(reading)).shown.lastCheckId).toBe(newer);
    });

    it("pays for one more check when nothing better came since: one that failed, or the answer of an earlier one", async () => {
      const reading = measure(), { job } = reading, { id: first } = await checked(reading), { id: second } = await checked(reading), { body } = await shownCheck(reading);
      answer = refuse(529);
      const { id: failed } = await checked(reading);
      // The answer of the first came after the second had ended: the list and the price still say the second.
      change(first, "finished_at = now() + interval '1 minute'");
      expect([body.lastCheckId, (await price(job, reading.page)).data.lastCheckId]).toEqual([second, second]);
      expect(await lastOf(reading)).toMatchObject({ id: failed, state: "failed", lastCheckId: second });
      expect(await checks(job, body)).toMatchObject({ status: 202 });
      await run();
      // None is left on these bytes: none came.
      psql(`delete from public.takeoff_sheet_looks where id in ('${first}', '${second}')`);
      expect(await checks(job, { ...body, intentKey: randomUUID() })).toMatchObject({ status: 202 });
    });

    it("does not pay for a check that came while its own start was lost, and shows that check", async () => {
      const reading = measure(), { job } = reading, { body } = await shownCheck(reading);
      meanwhile.push({ name: "start_takeoff_sheet_look", happens: async () => { await checks(job, { ...body, intentKey: randomUUID() }); await run(); throw new TypeError("fetch failed"); } });
      for (const time of ["asked", "sent again"]) expect(await checks(job, body), time).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_CARD_ARRIVED" });
      expect([left(), rows().map(({ state, failure }) => failure ?? state), afterwards.length]).toEqual([1, ["done", "CARD_ARRIVED"], 0]);
      expect((await checks(job)).data).toEqual([expect.objectContaining({ id: rows()[0].id, state: "done", found: expect.anything() })]);
    });

    it("answers a paid launch although nothing of the takeoff can be read any more, and does not ask it again", async () => {
      const reading = measure(), { body } = await shownCheck(reading);
      meanwhile.push({ name: "start_takeoff_sheet_look", happens: async () => { unread = "takeoff_items"; } });
      const { status, data } = await checks<{ id: string }>(reading.job, body);
      expect(status).toBe(202);
      await run();
      expect(await checks(reading.job)).toMatchObject({ status: 500, code: "INTERNAL_ERROR" });
      unread = null;
      expect(await lastOf(reading)).toMatchObject({ id: data.id, state: "done" });
      expect(left()).toBe(1);
    });

    it("keeps two readings of one sheet apart, one asked at a time, and a card and a check of that sheet together", async () => {
      const [first, second] = [measure(), measure()], { id } = await launchCheck(first), { body } = await shownCheck(second);
      // Not « a check came »: another reading is being checked.
      expect(await checks(second.job, body)).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_RUNNING" });
      const theCard = await call<SheetLookView>((await shownOf({ planFileId: MEASURED, page: 1 })).body);
      expect([theCard.status, afterwards.length]).toEqual([202, 2]);
      drawing.most = 0;
      answer = (asked) => (asked.aliases.length ? card(asked) : review()(asked));
      await Promise.all(afterwards.splice(0).map((task) => task()));
      expect([drawing.most, left()]).toEqual([1, 2]);
      expect([(await looks()).map((one) => one.id), (await checks(first.job)).data.map((one) => one.id), (await checks(second.job)).data]).toEqual([[theCard.data.id], [id], []]);
      // The intention of one is not that of the other.
      expect(await checks(second.job, { ...body, intentKey: rows().find((row) => row.id === id)!.intent_key })).toMatchObject({ status: 409, code: "TAKEOFF_LOOKS_INTENT_CONFLICT" });
      expect(await checks(second.job, body)).toMatchObject({ status: 202 });
    });

    it("says what still holds as the takeoff is worked on, and nothing of another reading", async () => {
      const reading = measure([{}, { page: 2 }]), { job, line } = reading, { id } = await checked(reading);
      const kinds = async () => { const { found } = await lastOf(reading); return [found!.doubts.map(({ kind }) => kind), found!.changed]; };
      expect(await kinds()).toEqual([["not_pipe", "repeated"], 0]);
      setLine(line.EU, "is_excluded = false, exclusion_reason = null");
      expect(await kinds()).toEqual([["not_pipe", "repeated"], 0]);
      setLine(line.EU, "is_verified = true, verified_at = now()");
      expect(await kinds()).toEqual([["repeated"], 1]);
      setLine(line.ECS, "exclusion_reason = 'Hors de notre lot'");
      expect(await kinds()).toEqual([[], 2]);
      setLine(line.ECS, `exclusion_reason = '${VECTOR_ITEM_EXCLUSION_REASON}', designation = 'Autre appellation fictive'`);
      expect(await kinds()).toEqual([[], 2]);
      setLine(line.EU, "is_verified = false, verified_at = null");
      expect(await kinds()).toEqual([["not_pipe"], 1]);

      // What was paid for stays while another check is under way, and once it has failed.
      const again = await launchCheck(reading);
      expect(again.shown.lastCheckId).toBe(id);
      expect(await lastOf(reading)).toMatchObject({ id: again.id, state: "preparing", lastCheckId: id, found: { doubts: [{ kind: "not_pipe" }] } });
      answer = refuse(529);
      await run();
      expect(await lastOf(reading)).toMatchObject({ id: again.id, state: "failed", failure: "BUSY", costEuroCents: 0, lastCheckId: id, found: { doubts: [{ kind: "not_pipe" }] } });
      // The other page was never asked about: it is not in the list.
      expect((await checks(job)).data.map(({ vectorPageId }) => vectorPageId)).toEqual([reading.page]);
      // Accepted since the first check, a line stays answered when the next one says it again. Only that first check knows it was asked.
      setLine(line.EU, "is_verified = true, verified_at = now()");
      answer = review();
      const next = await checked(reading), unreadable = `result = '{"schema_version":2}'`;
      expect(await kinds()).toEqual([["repeated"], 1]);
      change(id, unreadable);
      expect(await kinds()).toEqual([["not_pipe", "repeated"], 0]);
      // Written by a version that is not this one, it fails as what the server cannot read, not as a wrong request.
      change(next.id, unreadable);
      expect(await checks(job)).toMatchObject({ status: 500, code: "INTERNAL_ERROR" });
    });

    it("reads a sheet of more lines than the database gives at once, whole, and no line of it twice", { timeout: 30_000 }, async () => {
      const large = measure([{ items: Array.from({ length: 1001 }, () => outcome.items[1]) }]);
      twice.length = 0;
      const lines = await readStoredLines({ context: { supabase: session, tenantId: ids.tenant } } as never, large.page);
      expect([lines.map(({ id }) => id).sort(), twice]).toEqual([large.built.items.map(({ id }) => id).sort(), []]);
    });

    it("no longer says a pipe is counted twice once the other line is set aside, whichever line that is", async () => {
      const rain = outcome.items.find(({ geometry }) => geometry.network === "EP")!, [[x0, y, x1]] = rain.geometry.segments_m;
      // The same pipe drawn a second time, with its size: another line of the takeoff, that the stored result does not name.
      const sized = { ...rain, geometry: { ...rain.geometry, dn: 100, segments_m: [[x0, y + 0.02, x1, y + 0.02] as [number, number, number, number]] } };
      const reading = measure([{ items: [...outcome.items, sized] }]), [plain, twin] = [null, 100].map((dn) => reading.built.geometries.find(({ geometry }) => geometry.network === "EP" && geometry.dn === dn)!.takeoff_item_id);
      answer = review({ EP: "compté plusieurs fois" });
      await checked(reading);
      const said = async () => { const { found } = await lastOf(reading); return [found!.doubts.flatMap(({ lines }) => lines), found!.changed]; };
      expect(await said()).toEqual([[{ id: plain, metres: null, strokes: [0] }], 0]);
      setLine(reading.line.EU, "exclusion_reason = 'Hors de notre lot'");
      expect(await said()).toEqual([[{ id: plain, metres: null, strokes: [0] }], 0]);
      setLine(twin, "exclusion_reason = 'Hors de notre lot'");
      expect(await said()).toEqual([[], 1]);
    });

    it("lists ten doubts for a whole takeoff, and the next ones as they are settled", { timeout: 60_000 }, async () => {
      const reading = measure([1, 2, 3, 4].map((page) => ({ page }))), sheets = reading.pages.map((page) => ({ job: reading.job, page }));
      answer = review({ EU: "cadre", ECS: "bâtiment", EP: "flèche" });
      for (const at of sheets) await checked(at);
      const total = async () => (await checks(reading.job)).data.map((one) => one.found!).reduce(([listed, waiting, changed], one) => [listed + one.doubts.length, waiting + one.waiting, changed + one.changed], [0, 0, 0]);
      expect(await total()).toEqual([10, 2, 0]);
      setLine(reading.lines[2].EU, "exclusion_reason = 'Hors de notre lot'");
      expect(await total()).toEqual([10, 1, 1]);
    });

    it("records a result as heavy as the database takes, and what a heavier one cost", async () => {
      // One doubt about some 45,000 strokes, a dozen lines of a diagram: read so of a small sheet, for the time it takes to draw them.
      const strokes = (count: number) => Array.from({ length: count }, (_, at) => at);
      const heavy = (last: number): CheckResult => ({ schema_version: 1, doubts: [{ kind: "not_pipe", seen: ["schéma"], lines: [...Array<number>(11).fill(4000), last].map((count) => ({ id: randomUUID(), print: "0".repeat(64), metres: count / 32, strokes: strokes(count) })) }],
        others: { count: 0, metres: 0 }, lengths: { counted: 4000, asked: 4000, unsure: 0 } });
      // Six bytes a stroke here: its place, a comma and a space.
      let last = 4000 - Math.floor((jsonbTextBytes(heavy(4000)) - 262_144) / 6);
      while (jsonbTextBytes(heavy(last)) > 262_144) last -= 1;
      const reading = measure();
      kept.result = heavy(last);
      const { id } = await checked(reading);
      expect(rowOf(id)).toMatchObject({ state: "done", cost_nano_usd: BILL });
      expect(Number(psql(`select octet_length(result::text) from public.takeoff_sheet_looks where id = '${id}'`))).toBe(jsonbTextBytes(kept.result));
      expect((await lastOf(reading)).found).toMatchObject({ doubts: [], changed: 1 });
      kept.result = heavy(last + 1);
      expect(rowOf((await checked(reading)).id)).toMatchObject({ state: "failed", failure: "INVALID", cost_nano_usd: BILL, tokens: USAGE.input + USAGE.output, result: null });
    });

    it("is read by who sees the affaire, asked by who operates it", async () => {
      const mine = session, reading = measure(), { body } = await launchCheck(reading), { job, page } = reading;
      const asks = () => Promise.all([price(job, page), checks(job, { ...body, intentKey: randomUUID() }), checks(job, body)]);
      try {
        for (const stranger of [await someone("engineer", randomUUID()), await someone("viewer"), await someone("engineer")]) {
          setCheck("now()", "true");
          session = stranger;
          expect([await checks(job), ...await asks()].map(({ status, code }) => `${status} ${code}`)).toEqual(Array(4).fill("404 NOT_FOUND"));
        }
        session = await someone("director");
        expect(await checks(job)).toMatchObject({ status: 200, data: [{ vectorPageId: page, state: "preparing" }] });
        expect((await asks()).map(({ status, code }) => `${status} ${code}`)).toEqual(Array(3).fill("403 TAKEOFF_LOOKS_FORBIDDEN"));
      } finally {
        session = mine;
      }
      expect([rows().length, afterwards.length]).toEqual([1, 1]);
    });

    it("has its own switch: closed, it reads nothing of the takeoff nor of the request, and the card keeps its own", async () => {
      const { job, page } = measure(), closed = new Set(["/rest/v1/tenant_memberships", "/rest/v1/feature_flags", "/rest/v1/rpc/takeoff_sheet_look_is_active"]);
      const read = () => new Set(requests.filter((one) => !one.startsWith("/auth/")));
      setCheck("null");
      requests.length = 0;
      for (const asked of [undefined, { action: "preview", vectorPageId: page }, { nonsense: true }]) expect(await checks(job, asked)).toMatchObject({ status: 404, code: "TAKEOFF_LOOKS_DISABLED" });
      expect(read()).toEqual(closed);
      expect((await call()).status).toBe(200);
      psql(`update private.takeoff_sheet_look_activation set card_from = null, check_from = now() where tenant_id = '${ids.tenant}'`);
      try {
        expect([(await call()).code, (await checks(job)).status, (await price(job, page)).status]).toEqual(["TAKEOFF_LOOKS_DISABLED", 200, 200]);
        vi.stubEnv("VERCEL", "1");
        requests.length = 0;
        for (const asked of [undefined, { action: "preview", vectorPageId: page }]) expect(await checks(job, asked)).toMatchObject({ status: 404, code: "NOT_FOUND" });
        expect(read()).toEqual(new Set(["/rest/v1/tenant_memberships", "/rest/v1/feature_flags"]));
      } finally {
        vi.stubEnv("VERCEL", "");
        psql(`update private.takeoff_sheet_look_activation set card_from = now() where tenant_id = '${ids.tenant}'`);
      }
    });

    it("has written no brief, picture, answer, print of a line nor token of a process anywhere", () => {
      const everything = told.join("\n"), checksSent = sent.filter(({ aliases }) => aliases.length === 0);
      expect([checksSent.length > 5, tokens.size > 20]).toEqual([true, true]);
      for (const secret of [...tokens, ...keys, ...checksSent.flatMap(({ pictures }) => pictures.map((data) => data.slice(0, 200))), CONVENTION, CHECK_BRIEF.slice(0, 60), "légende fictive", "\"print\""]) expect(everything).not.toContain(secret);
    });
  });

  // Last ------------------------------------------------------------------------------------------------------------

  it("does not repeat what the database quotes of the row it refuses", async () => {
    psql("alter table public.takeoff_sheet_looks add constraint fictional_refusal check (page <> 2) not valid");
    try {
      refusals.length = 0;
      const { body } = await shownOf(SECOND);
      expect(await call(body)).toMatchObject({ status: 500, code: "INTERNAL_ERROR" });
    } finally {
      psql("alter table public.takeoff_sheet_looks drop constraint fictional_refusal");
    }
    // The row, with the token of this process, is in what the database answered.
    const quoted = refusals.flatMap((one) => one.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) ?? []).filter((id) => ![...Object.values(ids), ...Object.values(PLANS)].includes(id));
    expect(quoted.length).toBeGreaterThan(1);
    for (const id of quoted) tokens.add(id);
    expect(told.at(-2)).toContain("takeoff.sheet_look.database_failed");
  });

  it("asks nothing more once the affaire is deleted", async () => {
    const { id } = await launch();
    keepTokens();
    psql(`delete from public.estimate_projects where id = '${ids.project}'`);
    await run();
    expect([left(), psql(`select count(*) from public.takeoff_sheet_looks where id = '${id}'`)]).toEqual([0, "0"]);
  });

  it("has written no key, brief, picture, answer nor token of a process anywhere", () => {
    const everything = told.join("\n"), pictures = new Set(sent.flatMap((one) => one.pictures.map((data) => data.slice(0, 200))));
    expect([sent.length > 20, tokens.size > 20, keys.length > 5, pictures.size > 3, told.length > 100]).toEqual(Array(5).fill(true));
    for (const secret of [...keys, ...tokens, ...pictures, CONVENTION, CARD_BRIEF.slice(0, 60), "légende fictive"]) expect(everything).not.toContain(secret);
  });
});
