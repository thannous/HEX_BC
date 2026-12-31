import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readMarks, POST as editMarks } from "@/app/api/affaires/[projectId]/takeoff/count-marks/route";
import { GET as readBook, PUT as writeBook } from "@/app/api/affaires/[projectId]/takeoff/object-book/route";
import { GET as readPictures } from "@/app/api/affaires/[projectId]/takeoff/object-book/pictures/route";
import { GET as find, POST as ask } from "@/app/api/affaires/[projectId]/takeoff/object-readings/route";
import { GET as follow, POST as command } from "@/app/api/affaires/[projectId]/takeoff/object-readings/[readingId]/route";
import { openAiApiKeyAccess } from "@/lib/ai/access/openai-api";
import { E2E_SECRET_STORE } from "@/lib/ai/access/secret-store";
import { usdCentsForEuros } from "@/lib/ai/request-ceilings";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { FICTION_ID, fictionalObjectSheet } from "@/lib/takeoff/bench/fictional-plans/object-sheet";
import { FAULTS, fakeReading } from "@/lib/takeoff/bench/objects/fake";
import { ObjectReadingFileSchema } from "@/lib/takeoff/bench/objects/reading-file";
import { scoreReading } from "@/lib/takeoff/bench/objects/report";
import type { CountMarksEditRequest, CountMarksView } from "@/lib/takeoff/count-marks-contracts";
import { exampleKey, type ObjectBook, type ObjectReadingPreview, type ObjectReadingStatus } from "@/lib/takeoff/object-reading/contracts";
import { examplePicture } from "@/lib/takeoff/object-reading/grid";
import { imageTokens, OBJECT_READER, textTokens } from "@/lib/takeoff/object-reading/reader";
import { createTakeoffPreparationSnapshot, takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { Database } from "@/types/database";
import { assertLoopbackSupabaseUrl } from "./local-supabase-status";

// « Compter les objets », from its routes to the ledger: a real PostgreSQL, PostgREST and Storage, the real adapter of
// the member's key, and a provider that answers here. Ways it could lie:
// - a zone sent twice, or paid without being counted: after a stop, a crash, a refusal of the provider, a cut answer;
// - a picture that leaves before the switch, the payer and the money left were checked;
// - a place that the person hid, sent all the same;
// - an answer paid and thrown away: the database away for a moment, another server that takes over;
// - more zones sent than the person asked for, or on a sheet that is no longer the one they were shown;
// - someone who reads, writes or pays without the right to;
// - a ceiling passed, or another amount sealed than the one shown;
// - a fault taken for « nothing here »;
// - a find lost, proposed twice, brought back after a person took it away, or counted before their click.
// Run by `npm run db:ci:local` after the RLS matrix. Fictional sheet and key only: nothing leaves this machine.

const enabled = process.env.MERGEONE_DATABASE_INTEGRATION === "1";
const MODEL = OBJECT_READER.model;
const HOST = "localhost:3163";
const ids = { tenant: randomUUID(), project: randomUUID(), planSet: randomUUID(), sheet: randomUUID(), examples: randomUUID(), job: randomUUID(), user: "" };

let session: SupabaseClient<Database>;
let directory = "";
/** What runs once the request is answered, and the server that runs it: a dead one does nothing more; `writing`: what it had asked the database. */
const afterwards: Array<() => Promise<void>> = [];
const server = new AsyncLocalStorage<{ dead: boolean; writing: number }>();
/** The pictures as drawn, so that the provider knows what it was shown; drawn for real when `real`. */
const drawing = { real: false, exampleImagesMissing: 0, pictures: new Map<string, { code?: string; width: number; height: number; masks: number }>() };
const waits: number[] = [];
/** Until when the database does not answer; a wait lasts here a hundredth of its time. Whether it refuses the marks only. */
let awayUntil = 0, marksAway = false;
const HASTE = 100;
/** Where MergeOne is opened: on the member's computer, except where a test says otherwise. */
const opened = { on: HOST };

vi.mock("next/server", async (original) => ({ ...await original<object>(), after: (task: () => Promise<void>) => { afterwards.push(task); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: opened.on }) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => session }));
vi.mock("@/lib/ai/local-profile-root", async (original) => ({ ...await original<object>(), localProfileRoot: () => directory }));
vi.mock("node:timers/promises", async (original) => {
  const real = await original<typeof import("node:timers/promises")>();
  // Not the short ones around the member's key.
  const setTimeout = (ms: number) => { if (ms >= 500) waits.push(ms); return real.setTimeout(ms >= 500 ? ms / HASTE : ms); };
  return { ...real, setTimeout, default: { ...real, setTimeout } };
});
vi.mock("@/lib/pdf/page-render-server", async (original) => {
  const real = await original<typeof import("@/lib/pdf/page-render-server")>();
  const renderPdfPages: typeof real.renderPdfPages = async (pdf, options) => {
    const image = options.image;
    if (image?.mode !== "crops") return real.renderPdfPages(pdf, options);
    const quick = !drawing.real && !image.crops.some(({ parts }) => parts);
    const example = !image.crops.some(({ code, parts }) => code ?? parts);
    const result = quick ? { pages: [{ droppedImages: example ? drawing.exampleImagesMissing : 0, crops: image.crops.map(({ box, scale }) => ({
      mimeType: "image/png", data: Buffer.from(randomUUID()).toString("base64"), bytes: 27, inkPixels: 1_000,
      width: Math.round((box.x1 - box.x0) * scale), height: Math.round((box.y1 - box.y0) * scale) })) }] } as never : await real.renderPdfPages(pdf, options);
    result.pages[0].crops?.forEach((crop, i) => { if (crop) drawing.pictures.set(crop.data, { code: image.crops[i].code, width: crop.width, height: crop.height, masks: image.masks?.length ?? 0 }); });
    return result;
  };
  return { ...real, renderPdfPages };
});

function psql(sql: string) {
  return execFileSync(process.env.E2E_ARMY_LOCAL_PSQL!, ["-X", "-v", "ON_ERROR_STOP=1", "-qAt", "-d", process.env.E2E_ARMY_LOCAL_DB_URL!], { input: sql, encoding: "utf8" }).trim();
}
const switchOn = () => psql(`insert into private.takeoff_object_reading_activation (tenant_id) values ('${ids.tenant}') on conflict do nothing`);
const switchOff = () => psql(`delete from private.takeoff_object_reading_activation where tenant_id = '${ids.tenant}'`);
const role = (name: string) => psql(`update public.tenant_memberships set role = '${name}' where tenant_id = '${ids.tenant}'`);
/** The ledger of a reading: its calls, what they cost, and what those of unknown cost may still cost. */
function ledger(readingId: string) {
  const [calls, cost, held] = psql(`select count(*), coalesce(sum(actual_nano_usd), 0), coalesce(sum(bound_nano_usd) filter (where actual_nano_usd is null), 0)
    from private.takeoff_api_calls where scope_id = '${readingId}'`).split("|").map(Number);
  return { calls, cost, held };
}

type Sheet = Awaited<ReturnType<typeof fictionalObjectSheet>>;
let sheet: Sheet, connectionId = "";

// The provider ------------------------------------------------------------------------------------------------------

type Asked = { zone: number; input: number; most: number; text: string; nth: number };
/**
 * Everything the server asked, in order: `check` and `reserve` of a zone in the ledger, `count` and `read` of its picture,
 * with the sizes of the examples shown beside it, and how many places were white on its page and on each of theirs.
 */
const asked: Array<{ what: "check" | "reserve" | "count" | "read"; zone: number; examples?: string; masks?: number[] }> = [];
const requests: string[] = [];
type Counted = { zone: number; input: number; picture: { width: number; height: number } };
const provider = { answer: null as ((asked: Asked) => Response | Promise<Response> | undefined) | null, count: null as ((counted: Counted) => Response | number | undefined) | null,
  answers: new Map<string, { zone: number; text: string }>(), kept: 0, flying: 0, most: 0, mostBeforeFirst: 0, answered: 0 };
const sentOf = (zone: number) => asked.filter((one) => one.what === "read" && one.zone === zone).length;
const sentZones = () => asked.filter(({ what }) => what === "read").map(({ zone }) => zone);
const never = () => new Promise<never>(() => undefined);
const sizes = (pictures: Array<{ width: number; height: number }>) => pictures.map(({ width, height }) => `${width}x${height}`).sort().join(" ");

/** The part every zone shares is kept once the first one was read. */
const usage = (input: number, output = 200) => ({ input_tokens: input, output_tokens: output, total_tokens: input + output,
  input_tokens_details: { cached_tokens: provider.answered > 0 ? provider.kept : 0 } });
const reply = (text: string, input: number, more: object = {}) => Response.json({ status: "completed", model: MODEL, service_tier: "default", usage: usage(input),
  output: [{ type: "message", content: [{ type: "output_text", text }] }], ...more });
const cut = ({ text, input, most }: Asked) => reply(text.slice(0, 20), input, { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, usage: usage(input, most) });
const refusal = (status: number, code: string, headers: Record<string, string> = {}) => Response.json({ error: { type: code, code, message: "Fictif" } }, { status, headers });

async function answer(endpoint: string, body: { max_output_tokens: number; input: Array<{ content: Array<{ type: string; text?: string; image_url?: string; detail?: string }> }> }) {
  const blocks = body.input[1].content, pictures = blocks.flatMap(({ image_url: url, detail }) => (url ? [{ ...drawing.pictures.get(url.split(",")[1])!, detail }] : []));
  expect(new Set(pictures.map(({ detail }) => detail))).toEqual(new Set(["original"]));
  const { zone, text } = provider.answers.get(pictures.at(-1)!.code!)!;
  const input = blocks.reduce((sum, one) => sum + textTokens(one.text?.length ?? 0), 0) + pictures.reduce((sum, picture) => sum + imageTokens(picture), 0);
  provider.kept = input - imageTokens(pictures.at(-1)!) - textTokens(blocks.at(-2)!.text!.length);
  asked.push({ what: endpoint.endsWith("input_tokens") ? "count" : "read", zone, examples: sizes(pictures.slice(0, -1)), masks: pictures.map(({ masks }) => masks) });
  if (endpoint.endsWith("input_tokens")) {
    const counted = provider.count?.({ zone, input, picture: pictures.at(-1)! }) ?? input;
    return typeof counted === "number" ? Response.json({ input_tokens: counted }) : counted;
  }
  provider.flying += 1;
  provider.most = Math.max(provider.most, provider.flying);
  if (provider.answered === 0) provider.mostBeforeFirst = Math.max(provider.mostBeforeFirst, provider.flying);
  // eslint-disable-next-line mergeone/no-fixed-delay -- the time a model takes: without it no two zones are ever read together.
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  try {
    return await (provider.answer?.({ zone, input, text, most: body.max_output_tokens, nth: sentOf(zone) }) ?? reply(text, input));
  } finally {
    provider.flying -= 1;
    provider.answered += 1;
  }
}

// The affaire -------------------------------------------------------------------------------------------------------

async function createMember() {
  const account = { email: `objets-${randomUUID()}@example.test`, password: `Objets-${randomUUID()}-A1!` };
  const created = await createServiceRoleClient().auth.admin.createUser({ ...account, email_confirm: true });
  return { id: created.data.user!.id, async signIn() {
    const client = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    expect((await client.auth.signInWithPassword(account)).error).toBeNull();
    return client;
  } };
}
async function saveKey() {
  expect((await openAiApiKeyAccess().save({ userId: ids.user, tenantId: ids.tenant }, { key: `sk-proj-${"fictionalObjects".repeat(4)}` })).outcome).toBe("saved");
}
/** Someone else, in this company or in another one that has the feature too. */
async function someone(role: string, tenant = ids.tenant) {
  const { id, signIn } = await createMember();
  psql(`insert into public.tenants (id, name, slug) values ('${tenant}', 'Autre fictif', 'autre-${tenant}') on conflict do nothing;
update public.tenant_memberships set is_default = false where user_id = '${id}';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values ('${tenant}', '${id}', '${role}', true);
insert into public.feature_flags (tenant_id, flag_key, enabled) values ('${tenant}', 'TAKEOFF_MODULE_ENABLED', true) on conflict (tenant_id, flag_key) do update set enabled = true;
insert into private.takeoff_object_reading_activation (tenant_id) values ('${tenant}') on conflict do nothing;`);
  return signIn();
}

beforeAll(async () => {
  if (!enabled) return;
  expect(process.env.RLS_E2E_EPHEMERAL).toBe("1");
  const backend = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  assertLoopbackSupabaseUrl(backend);
  directory = await mkdtemp(path.join(tmpdir(), "mergeone-objets-"));
  for (const [name, value] of Object.entries({ CI: "", VERCEL: "", E2E_ARMY: "1", MERGEONE_CHATGPT_LOCAL: "1", PORT: HOST.split(":")[1], TAKEOFF_LEVEL_C_MAX_COST_CENTS: "2000" })) vi.stubEnv(name, value);
  const secrets = new Map<string, string>();
  (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE] = { kind: "e2e-memory", placeLabel: "Trousseau fictif",
    read: (service: string, account: string) => secrets.get(`${service}:${account}`) ?? null,
    write: (service: string, account: string, value: string) => secrets.set(`${service}:${account}`, value),
    remove: (service: string, account: string) => secrets.delete(`${service}:${account}`) };

  const fetchLocal = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input)), life = server.getStore();
    if (life?.dead) return never();
    let response: Response;
    if (url.origin === new URL(backend).origin) {
      if (Date.now() < awayUntil) throw new TypeError("fetch failed");
      requests.push(url.pathname);
      if (marksAway && url.pathname.endsWith("/rpc/publish_takeoff_object_marks")) throw new TypeError("fetch failed");
      if (url.pathname.endsWith("/rpc/reserve_takeoff_object_tile")) {
        const { p_tile: zone, p_bound: bound } = JSON.parse(String(init?.body)) as { p_tile: number; p_bound?: number };
        asked.push({ what: bound === undefined ? "check" : "reserve", zone });
      }
      if (life) life.writing += 1;
      response = await fetchLocal(input, init);
      if (life) life.writing -= 1;
    } else {
      expect(url.origin).toBe("https://api.openai.com");
      response = url.pathname === "/v1/models" ? Response.json({ data: [{ id: MODEL }] }) : await answer(url.pathname, JSON.parse(String(init?.body)));
    }
    return life?.dead ? never() : response;
  });

  const service = createServiceRoleClient(), member = await createMember();
  ids.user = member.id;
  sheet = await fictionalObjectSheet();
  const plans = [{ id: ids.sheet, name: "etage-fictif.pdf", bytes: Buffer.from(sheet.pdfs[FICTION_ID]) },
    { id: ids.examples, name: "exemples-fictifs.pdf", bytes: Buffer.from(Object.entries(sheet.pdfs).find(([name]) => name !== FICTION_ID)![1]) }]
    .map((plan) => ({ ...plan, sha256: sha256Hex(plan.bytes), file: `${ids.tenant}/${ids.planSet}/${plan.id}/${plan.name}` }));
  const { preparation } = confirmedPreparationFixture();
  preparation.conventions.measurement_basis = "dimensioned";
  preparation.sources = plans.map(({ id, name, sha256, file }) => takeoffPreparationSourceSchema.parse({ document_id: id, document_name: name, kind: "plan", revision: "A",
    source_version: "fictif", pages: [1], active: true, confirmed: true, plan_set_id: ids.planSet, file_path: file, page_count: 1, content_hash: sha256,
    // The scale of the sheet is known; the examples are drawn at the sheet's.
    ...(id === ids.sheet && { sheet_scales: { sha256, pages: [{ page: 1, denominator: 50, basis: "confirmed" }] } }) }));
  const snapshot = createTakeoffPreparationSnapshot({ preparation, confirmedBy: ids.user, confirmedAt: new Date().toISOString(), revision: 1 });
  psql(`begin;
insert into public.tenants (id, name, slug) values ('${ids.tenant}', 'Objets fictifs', 'objets-${ids.tenant}');
update public.tenant_memberships set is_default = false where user_id = '${ids.user}';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values ('${ids.tenant}', '${ids.user}', 'engineer', true);
insert into public.feature_flags (tenant_id, flag_key, enabled) values ('${ids.tenant}', 'TAKEOFF_MODULE_ENABLED', true) on conflict (tenant_id, flag_key) do update set enabled = true;
insert into public.estimate_projects (id, tenant_id, user_id, name) values ('${ids.project}', '${ids.tenant}', '${ids.user}', 'École fictive');
insert into public.plan_sets (id, tenant_id, project_id, name) values ('${ids.planSet}', '${ids.tenant}', '${ids.project}', 'Plans fictifs');
${plans.map(({ id, name, file, bytes }) => `insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
  values ('${id}', '${ids.tenant}', '${ids.planSet}', '${name}', '${file}', 'application/pdf', ${bytes.length}, 1);`).join("\n")}
set local session_replication_role = replica;
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, created_by, preparation_snapshot)
  values ('${ids.job}', '${ids.tenant}', '${ids.project}', '${ids.planSet}', 'C', 'completed', '${ids.user}', $json$${JSON.stringify(snapshot)}$json$);
${plans.map(({ id, sha256 }) => `insert into public.takeoff_item_answers (tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id, plan_logical_id, plan_generation,
    plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code, observation_count, contribution_count, reading_revision, content_sha256)
  values ('${ids.tenant}', '${ids.project}', '${ids.job}', '${randomUUID()}', '${randomUUID()}', '${id}', '${id}', '1', '${sha256}', 'not_found', '{1}', '{}',
    '[{"code":"NOT_FOUND","by":"model","text":"Fictif","chunk_id":null}]', 'NOT_FOUND', 0, 0, 1, repeat('c', 64));`).join("\n")}
commit;`);
  for (const { file, bytes } of plans) expect((await service.storage.from("plan-files").upload(file, bytes, { contentType: "application/pdf" })).error).toBeNull();
  switchOn();

  session = await member.signIn();
  await saveKey();

  // The book the person would frame: the kinds of the reference, their examples on the other plan, the legend masked.
  const { data: book } = await call<ObjectBook>(readBook, "object-book");
  expect(book.revision).toBe(0);
  const { truth, page } = sheet, [own, other] = plans;
  const normal = ([x0, y0, x1, y1]: number[], { width, height } = page): [number, number, number, number] => [x0 / width, y0 / height, x1 / width, y1 / height];
  const [examplesPage] = (await (await import("pdf-lib")).PDFDocument.load(other.bytes)).getPages();
  const saving = await call<ObjectBook>(writeBook, "object-book", { ...book, masks: truth.masks.map((mask) => ({ sha256: own.sha256, page: 1, box: normal(mask) })),
    kinds: book.kinds.map((kind) => ({ ...kind, enabled: kind.key in truth.kinds, examples: truth.book.filter((one) => one.kind === kind.key)
      .map(({ box, sentence }) => ({ planFileId: other.id, sha256: other.sha256, page: 1, box: normal(box, examplesPage.getSize()), sentence })) })) }, "PUT");
  expect(saving).toMatchObject({ status: 200, data: { revision: 1 } });
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE];
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  [asked.length, requests.length, waits.length, afterwards.length, drawing.real, awayUntil, marksAway, opened.on] = [0, 0, 0, 0, false, 0, false, HOST];
  Object.assign(provider, { answer: null, count: null, flying: 0, most: 0, mostBeforeFirst: 0, answered: 0 });
});

// The screen --------------------------------------------------------------------------------------------------------

type Handler = (request: Request, context: { params: Promise<{ projectId: string; readingId: string }> }) => Promise<Response>;
async function call<T>(handler: unknown, address: string, body?: object, method = body ? "POST" : "GET") {
  const response = await (handler as Handler)(new Request(`http://${HOST}/api/affaires/${ids.project}/takeoff/${address}`, { method, ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }),
    { params: Promise.resolve({ projectId: ids.project, readingId: address.split(/[/?]/)[1] ?? "" }) });
  const json = await response.json() as { data: T; error?: { code: string } };
  return { status: response.status, data: json.data, code: json.error?.code, json };
}
const statusOf = async (id: string) => (await call<ObjectReadingStatus>(follow, `object-readings/${id}`)).data;
/** What a screen opened anew finds of the sheet. */
const lastRead = (page = 1) => call<ObjectReadingStatus | null>(find, `object-readings?sha256=${sha256Hex(sheet.pdfs[FICTION_ID])}&page=${page}`);
const act = (id: string, body: object) => call<ObjectReadingStatus>(command, `object-readings/${id}`, body);
/** The server reads what it was asked to, to the end. */
const readToTheEnd = () => afterwards.shift()!();
const endLease = (id: string) => psql(`update public.takeoff_object_readings set lease_expires_at = now() - interval '1 second' where id = '${id}'`);
const count = ({ tiles }: ObjectReadingStatus, state: string) => tiles.filter((tile) => tile.state === state).length;

const at = { planFileId: ids.sheet, page: 1 };
const preview = async () => (await call<ObjectReadingPreview>(ask, "object-readings", { action: "preview", ...at })).data;
async function launch(ceilingEuroCents?: number, intentKey: string = randomUUID()) {
  const shown = await preview();
  connectionId = shown.connectionId;
  const body = { action: "launch", ...at, bookRevision: shown.bookRevision, estimateEuroCents: shown.estimateEuroCents, expectedConnectionId: connectionId,
    ceilingEuroCents: ceilingEuroCents ?? shown.ceilingEuroCents, intentKey };
  const started = await call<ObjectReadingStatus>(ask, "object-readings", body);
  expect(started).toMatchObject({ status: 202, data: { state: "reading", mine: true } });
  const { id } = started.data;
  // What a model that sees everything would say of each zone, under the code of its picture.
  const file = ObjectReadingFileSchema.parse((await call(follow, `object-readings/${id}?banc=${FICTION_ID}`)).json);
  provider.answers = new Map(fakeReading(sheet.truth, file, FAULTS[0])!.file.tiles.flatMap(({ code, tile, reply: said }) => (said ? [[code, { zone: tile, text: said.text! }]] : [])));
  return { id, shown, body };
}
/** What must be true of any reading, whatever happened to it. */
async function accounted(id: string) {
  const status = await statusOf(id), { cost, held } = ledger(id);
  expect([status.costNanoUsd, status.heldNanoUsd]).toEqual([cost, held]);
  expect(cost + held).toBeLessThanOrEqual(status.ceilingNanoUsd);
  return status;
}

describe.runIf(enabled)("« Compter les objets »", () => {
  it("reads a whole sheet, each zone sent and paid once, and the bench finds every object in the answer", { timeout: 180_000 }, async () => {
    drawing.real = true;
    expect(await lastRead()).toMatchObject({ status: 200, data: null });
    const { id, shown, body } = await launch();
    expect([shown.tiles.length, shown.tiles.filter(({ state }) => state === "waiting").length, shown.examples]).toEqual([24, 22, 6]);
    // The amount sealed is the one shown, once in dollars; the key and the model too.
    expect(JSON.parse(psql(`select settings from private.takeoff_api_mandates m join public.takeoff_object_readings r on r.mandate_id = m.id where r.id = '${id}'`)))
      .toMatchObject({ maxNanoUsd: usdCentsForEuros(shown.ceilingEuroCents) * 10_000_000, maxTokens: null, model: MODEL, reasoningEffort: OBJECT_READER.effort });
    // Sent again (a double click, a lost answer): the same reading, and nothing more to read.
    expect((await call<ObjectReadingStatus>(ask, "object-readings", body)).data.id).toBe(id);
    expect(afterwards).toHaveLength(1);
    expect((await call(ask, "object-readings", { ...body, intentKey: randomUUID() })).code).toBe("TAKEOFF_OBJECTS_RUNNING");

    await readToTheEnd();
    const status = await accounted(id);
    expect(status).toMatchObject({ state: "done", stopReason: null, nothing: false, heldNanoUsd: 0 });
    expect([count(status, "read"), count(status, "blank"), status.objects.length]).toEqual([22, 2, 60]);
    // Each zone once, checked before its picture leaves, held before it is read; the last ones wait for their room.
    expect(sentZones().sort((a, b) => a - b)).toEqual(status.tiles.filter(({ state }) => state === "read").map(({ tile }) => tile));
    for (const zone of sentZones()) expect([...new Set(asked.filter((one) => one.zone === zone).map(({ what }) => what))]).toEqual(["check", "count", "reserve", "read"]);
    expect(provider.mostBeforeFirst).toBe(1);
    expect(ledger(id).calls).toBe(22);

    const file = ObjectReadingFileSchema.parse((await call(follow, `object-readings/${id}?banc=${FICTION_ID}`)).json);
    const { levels, zones, cost_usd: cost } = scoreReading(sheet.truth, "ref", file);
    expect(levels["0.5"].total).toMatchObject({ real: 60, found_alone: 60, false_alone: 0, questions: 0, missed: 0 });
    expect(zones).toMatchObject({ total: 24, read: 22, unread: [] });
    expect(cost).toBeCloseTo(status.costNanoUsd / 1e9, 9);
    // The page closed and opened again: the screen knows the sheet only.
    expect((await lastRead()).data).toEqual(status);
    expect((await lastRead(2)).data).toBeNull();
    expect((await call(ask, "object-readings", { action: "preview", ...at, page: 0 })).status).toBe(400);
  });

  it("finds the reading that holds a sheet before a newer one that has ended", async () => {
    const older = (await launch()).id;
    await act(older, { action: "stop" });
    await readToTheEnd();
    const newer = (await launch()).id;
    expect((await lastRead()).data?.id).toBe(newer);
    await act(newer, { action: "stop" });
    await readToTheEnd();
    expect((await lastRead()).data?.id).toBe(newer);
    await act(older, { action: "resume", payment: null });
    expect((await lastRead()).data).toMatchObject({ id: older, state: "reading" });
    await act(older, { action: "stop" });
    await readToTheEnd();
  });

  it("sends no zone twice when the server dies half way and the person resumes", async () => {
    const { id } = await launch(), life = { dead: false, writing: 0 };
    provider.answer = () => {
      if (provider.answered < 5) return undefined;
      life.dead = true;
      return never();
    };
    void server.run(life, readToTheEnd);
    await vi.waitFor(() => expect(life).toEqual({ dead: true, writing: 0 }), { timeout: 20_000 });
    const lost = Number(psql(`select count(*) from private.takeoff_api_calls where scope_id = '${id}' and settled_at is null`));
    expect(lost).toBeGreaterThan(0);
    // Its lease protects it a few minutes: nobody reads the same sheet beside a server that may still be alive.
    expect((await act(id, { action: "resume", payment: null })).code).toBe("TAKEOFF_OBJECTS_RUNNING");
    endLease(id);
    expect(await statusOf(id)).toMatchObject({ state: "interrupted" });

    // What was on its way still counts against the ceiling: the person confirms a new one.
    provider.answer = null;
    const payment = { expectedConnectionId: connectionId, ceilingEuroCents: 1000 };
    expect((await act(id, { action: "resume", payment })).status).toBe(202);
    await readToTheEnd();
    const status = await accounted(id);
    expect(status.state).toBe("done");
    expect(new Set(sentZones()).size).toBe(sentZones().length);
    // What was on its way may have been paid: said unread, its bound held, and sent again only if the person asks.
    const unread = status.tiles.filter(({ state }) => state === "unread");
    expect([unread.length, count(status, "read")]).toEqual([lost, 22 - lost]);
    expect(unread.every(({ unreadReason, mayReread }) => unreadReason === "lost" && mayReread)).toBe(true);
    expect(status.heldNanoUsd).toBeGreaterThan(0);

    expect((await act(id, { action: "reread", tiles: unread.map(({ tile }) => tile), payment: null })).status).toBe(202);
    await readToTheEnd();
    const reread = await accounted(id);
    expect([reread.state, count(reread, "read"), reread.objects.length, reread.heldNanoUsd]).toEqual(["done", 22, 60, status.heldNanoUsd]);
  });

  it("sends no zone twice when a second server takes over, and keeps the answers that the first one still receives", async () => {
    const { id } = await launch(1000), first = afterwards.shift()!();
    const late: number[] = [];
    let answerThem = () => {};
    const answered = new Promise<void>((resolve) => { answerThem = resolve; });
    provider.answer = async ({ zone, text, input }) => {
      if (provider.answered >= 2) {
        late.push(zone);
        await answered;
      }
      return reply(text, input);
    };
    await vi.waitFor(() => expect(late).toHaveLength(OBJECT_READER.parallel), { timeout: 10_000 });
    endLease(id);
    provider.answer = null;
    expect((await act(id, { action: "resume", payment: null })).status).toBe(202);
    await readToTheEnd();
    const before = await accounted(id);
    expect(before.state).toBe("done");
    expect(before.tiles.filter(({ unreadReason }) => unreadReason === "lost").map(({ tile }) => tile)).toEqual(late.sort((a, b) => a - b));
    answerThem();
    await first;
    // Paid, they take their place, and what was held for them is given back.
    const status = await accounted(id);
    expect([status.state, count(status, "read"), status.heldNanoUsd]).toEqual(["done", 22, 0]);
    expect([sentZones().length, new Set(sentZones()).size]).toEqual([22, 22]);
  });

  it("keeps every answer paid while the database is away for a minute", async () => {
    const { id } = await launch(1000);
    provider.answer = () => { if (provider.answered === 5) awayUntil = Date.now() + 60_000 / HASTE; return undefined; };
    await readToTheEnd();
    const status = await accounted(id);
    expect([status.state, count(status, "read"), status.heldNanoUsd]).toEqual(["done", 22, 0]);
    expect([sentZones().length, new Set(sentZones()).size]).toEqual([22, 22]);
  });

  it("reads again the zone named and no other, and leaves a stopped reading stopped", async () => {
    const { id } = await launch(1000);
    provider.answer = async ({ text, input }) => {
      if (provider.answered === 0) throw new TypeError("fetch failed");
      if (provider.answered === 3) await act(id, { action: "stop" });
      return reply(text, input);
    };
    await readToTheEnd();
    const stopped = await accounted(id), [lost] = sentZones();
    expect(stopped).toMatchObject({ state: "stopped" });
    expect(stopped.tiles[lost]).toMatchObject({ unreadReason: "lost", mayReread: true });

    [asked.length, provider.answer] = [0, null];
    await act(id, { action: "reread", tiles: [lost], payment: null });
    await readToTheEnd();
    const reread = await accounted(id);
    expect(sentZones()).toEqual([lost]);
    expect([reread.state, reread.stopReason, reread.tiles[lost].state, count(reread, "waiting")]).toEqual(["stopped", "PERSON", "read", count(stopped, "waiting")]);

    await act(id, { action: "resume", payment: null });
    await readToTheEnd();
    expect(count(await accounted(id), "read")).toBe(22);
  });

  it("keeps the answers on their way when the person stops, sends nothing more, and resumes where it was", async () => {
    const { id } = await launch();
    provider.answer = async ({ text, input }) => {
      if (provider.answered === 3) expect((await act(id, { action: "stop" })).status).toBe(202);
      return reply(text, input);
    };
    await readToTheEnd();
    const status = await accounted(id), sent = sentZones().length;
    expect(status).toMatchObject({ state: "stopped", stopReason: "PERSON", heldNanoUsd: 0 });
    expect(count(status, "read")).toBe(sent);
    expect(sent).toBeLessThan(12);

    provider.answer = null;
    await act(id, { action: "resume", payment: null });
    await readToTheEnd();
    expect(await accounted(id)).toMatchObject({ state: "done" });
    expect([sentZones().length, new Set(sentZones()).size]).toEqual([22, 22]);
  });

  it("hides what was masked once the reading had started: from the pictures left, from their examples, and a zone all white is not sent", { timeout: 60_000 }, async () => {
    drawing.real = true;
    const { id } = await launch(1000), { data: book } = await call<ObjectBook>(readBook, "object-book");
    provider.answer = async ({ text, input }) => {
      if (provider.answered === 0) await act(id, { action: "stop" });
      return reply(text, input);
    };
    await readToTheEnd();
    const before = sentZones(), hidden = (await accounted(id)).tiles.findLast(({ state }) => state === "waiting")!;
    const [example] = book.kinds.flatMap(({ examples }) => examples), whites = () => [...new Set(asked.flatMap(({ masks }) => masks?.join(" ") ?? []))];
    expect(whites()).toEqual([[...Array(6).fill(0), book.masks.length].join(" ")]);
    const save = (masks: ObjectBook["masks"], revision: number) => call<ObjectBook>(writeBook, "object-book", { ...book, masks, revision }, "PUT");
    // One taken away since stays hidden: the zones already read were read without it.
    const saved = await save([...book.masks.slice(1), { sha256: sha256Hex(sheet.pdfs[FICTION_ID]), page: 1, box: hidden.frame }, { sha256: example.sha256, page: 1, box: [0.98, 0.98, 1, 1] }], book.revision);
    [asked.length, provider.answer] = [0, null];
    try {
      expect((await act(id, { action: "resume", payment: null })).status).toBe(202);
      await readToTheEnd();
    } finally {
      expect((await save(book.masks, saved.data.revision)).status).toBe(200);
    }
    const status = await accounted(id);
    expect([status.state, status.tiles[hidden.tile].state, count(status, "read")]).toEqual(["done", "blank", 21]);
    expect(whites()).toEqual([[...Array(6).fill(1), book.masks.length + 1].join(" ")]);
    expect([...before, ...sentZones()].sort((a, b) => a - b)).toEqual(status.tiles.filter(({ state }) => state === "read").map(({ tile }) => tile));
  });

  it("shows every zone the same examples, at the scale of the zones, once resumed too and with the first retained frame masked", async () => {
    const { page, truth } = sheet, [x0, y0, x1, y1] = truth.masks[0];
    const view = (bounds: { x0: number; y0: number; x1: number; y1: number }, ratio: number) => ({ bounds, ratio, include: true,
      reference: { from: { x: bounds.x0 + 5, y: bounds.y0 + 5 }, to: { x: bounds.x0 + 65, y: bounds.y0 + 5 }, metres: pointsToMetres(60, ratio) } });
    const prepared = psql(`select preparation_snapshot from public.takeoff_jobs where id = '${ids.job}'`), framed = JSON.parse(prepared);
    framed.preparation.sources.find((one: { document_id: string }) => one.document_id === ids.sheet).view_scales = { sha256: sha256Hex(sheet.pdfs[FICTION_ID]),
      sheets: [{ page: 1, width: page.width, height: page.height, zones: [view({ x0: x0 + 2, y0: y0 + 2, x1: x1 - 2, y1: y1 - 2 }, 25),
        view({ x0: 20, y0: 20, x1: page.width * 0.6, y1: page.height * 0.6 }, 50)] }] };
    const prepare = (snapshot: string) => psql(`set session_replication_role = replica; update public.takeoff_jobs set preparation_snapshot = $json$${snapshot}$json$ where id = '${ids.job}'`);
    prepare(JSON.stringify(framed));
    try {
      const { id, shown } = await launch(1000);
      expect([...new Set(shown.tiles.map(({ denominator }) => denominator))]).toEqual([50]);
      provider.answer = async ({ text, input }) => {
        if (provider.answered === 1) await act(id, { action: "stop" });
        return reply(text, input);
      };
      await readToTheEnd();
      const sent = sentZones().length;
      expect(sent).toBeGreaterThan(0);
      provider.answer = null;
      await act(id, { action: "resume", payment: null });
      await readToTheEnd();
      expect((await accounted(id)).state).toBe("done");
      expect(sentZones().length).toBeGreaterThan(sent);
      // Boxes in points: a page of one point leaves them as they are.
      const examples = sizes(truth.book.map(({ box }) => examplePicture(box, 50, { width: 1, height: 1 })));
      expect([...new Set(asked.flatMap((one) => one.examples ?? []))]).toEqual([examples]);
    } finally {
      prepare(prepared);
    }
  });

  it("waits when the provider is busy, pays nothing for it, and goes on one zone alone", async () => {
    const { id } = await launch(), flyingAfterTheWait: number[] = [];
    // Busy until the reading waits, not for a number of answers: how many zones leave before that depends on the database's pace.
    provider.answer = () => {
      if (provider.answered < 4) return undefined;
      if (waits.length === 0) return refusal(429, "rate_limit_exceeded", { "retry-after": "30" });
      flyingAfterTheWait.push(provider.flying);
      return undefined;
    };
    await readToTheEnd();
    const status = await accounted(id);
    expect([status.state, count(status, "read"), status.heldNanoUsd]).toEqual(["done", 22, 0]);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(20_000);
    expect(waits[0]).toBeLessThanOrEqual(60_000);
    expect(flyingAfterTheWait[0]).toBe(1);
  });

  it.each([
    ["busy again and again", "PROVIDER_BUSY", 4, () => refusal(429, "rate_limit_exceeded")],
    ["at the end of the account's money", "KEY_EMPTY", 1, () => refusal(429, "insufficient_quota")],
    ["refusing the key", "KEY_REFUSED", 1, () => refusal(401, "invalid_api_key")],
  ])("stops, free, on a provider %s, and may resume", async (_, reason, sent, answerOf) => {
    const { id } = await launch();
    provider.answer = answerOf;
    await readToTheEnd();
    expect(await accounted(id)).toMatchObject({ state: "stopped", stopReason: reason, costNanoUsd: 0, heldNanoUsd: 0 });
    expect(sentZones()).toHaveLength(sent);

    provider.answer = null;
    await act(id, { action: "resume", payment: null });
    await readToTheEnd();
    expect(count(await accounted(id), "read")).toBe(22);
  });

  it("leaves unread, free, the zones that the provider refuses, and reads the others", async () => {
    const { id } = await launch(1000), [refusedCall, refusedCount] = [5, 8];
    provider.answer = ({ zone }) => (zone === refusedCall ? refusal(400, "invalid_request_error") : undefined);
    provider.count = ({ zone }) => (zone === refusedCount ? refusal(400, "invalid_request_error") : undefined);
    await readToTheEnd();
    const status = await accounted(id);
    expect([status.state, count(status, "read"), sentOf(refusedCall), sentOf(refusedCount), status.heldNanoUsd]).toEqual(["done", 20, 1, 0, 0]);
    for (const zone of [refusedCall, refusedCount]) expect(status.tiles[zone]).toMatchObject({ state: "unread", unreadReason: "refused", mayReread: true });
  });

  it("stops when the provider refuses before any zone is read, and resumes with the next ones", async () => {
    const { id } = await launch();
    provider.count = () => refusal(400, "invalid_request_error");
    await readToTheEnd();
    const status = await accounted(id);
    expect(status).toMatchObject({ state: "stopped", stopReason: "REQUEST_REJECTED", costNanoUsd: 0, heldNanoUsd: 0 });
    expect([count(status, "unread"), count(status, "waiting"), sentZones().length]).toEqual([1, 21, 0]);

    provider.count = null;
    await act(id, { action: "resume", payment: null });
    await readToTheEnd();
    expect(await accounted(id)).toMatchObject({ state: "done" });
    expect(sentZones()).toHaveLength(21);
  });

  it("sends a cut answer once more by itself, and never a third time", async () => {
    const { id } = await launch(1000), [twice, once] = [3, 5];
    provider.answer = (one) => (one.zone === twice || (one.zone === once && one.nth === 1) ? cut(one) : undefined);
    await readToTheEnd();
    const status = await accounted(id);
    expect([status.state, count(status, "read"), sentOf(once), sentOf(twice)]).toEqual(["done", 21, 2, 2]);
    expect(status.tiles[twice]).toMatchObject({ state: "unread", unreadReason: "truncated", mayReread: false });
    // One alone, then six at a time when the ceiling leaves room for them.
    expect([provider.mostBeforeFirst, provider.most]).toEqual([1, OBJECT_READER.parallel]);
    // Both attempts are paid, and counted.
    expect(ledger(id).calls).toBe(24);
    expect((await act(id, { action: "reread", tiles: [twice], payment: null })).code).toBe("TAKEOFF_OBJECTS_ATTEMPTS_SPENT");
  });

  it("holds the price of a lost answer, never sends it again by itself, and reads the others", async () => {
    const { id } = await launch(), lost = 7;
    provider.answer = ({ zone, nth }) => (zone === lost && nth === 1 ? Promise.reject(new TypeError("fetch failed")) : undefined);
    await readToTheEnd();
    const status = await accounted(id);
    expect([status.state, count(status, "read"), sentOf(lost)]).toEqual(["done", 21, 1]);
    expect(status.tiles[lost]).toMatchObject({ state: "unread", unreadReason: "lost", mayReread: true });
    expect(status.heldNanoUsd).toBeGreaterThan(0);
    await act(id, { action: "reread", tiles: [lost], payment: null });
    await readToTheEnd();
    expect((await accounted(id)).tiles[lost]).toMatchObject({ state: "read" });
  });

  it("stops under the ceiling, and finishes under a new one without paying again for what was read", async () => {
    const { id, shown } = await launch(150);
    await readToTheEnd();
    const status = await accounted(id), sent = sentZones().length;
    expect(status).toMatchObject({ state: "stopped", stopReason: "BUDGET_EXHAUSTED", heldNanoUsd: 0 });
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThan(22);

    // The affaire counts nothing any more: this reading is still priced, with the book it was launched with.
    const { data: book } = await call<ObjectBook>(readBook, "object-book");
    const nothing = await call<ObjectBook>(writeBook, "object-book", { ...book, kinds: book.kinds.map((kind) => ({ ...kind, enabled: false })) }, "PUT");
    try {
      expect(await call(ask, "object-readings", { action: "preview", ...at })).toMatchObject({ status: 422, code: "TAKEOFF_OBJECTS_NO_KIND" });
      expect(await call(ask, "object-readings", { action: "preview", ...at, readingId: id })).toMatchObject({ status: 200, data: { ...shown, bookRevision: nothing.data.revision } });
    } finally {
      expect((await call(writeBook, "object-book", { ...book, revision: nothing.data.revision }, "PUT")).status).toBe(200);
    }

    const payment = (euroCents: number) => ({ expectedConnectionId: connectionId, ceilingEuroCents: euroCents });
    expect((await act(id, { action: "resume", payment: payment(100_00) })).code).toBe("TAKEOFF_OBJECTS_CEILING_TOO_HIGH");
    expect((await act(id, { action: "resume", payment: payment(1000) })).status).toBe(202);
    await readToTheEnd();
    const finished = await accounted(id);
    expect([finished.state, count(finished, "read"), sentZones().length]).toEqual(["done", 22, 22]);
    expect(finished.ceilingNanoUsd).toBe(usdCentsForEuros(1000) * 10_000_000);
  });

  it("stops before paying when the provider makes the zone's picture smaller", async () => {
    const { id } = await launch(), least = 2_048;
    provider.count = ({ input, picture }) => {
      const part = Math.min(1, least / Math.max(picture.width, picture.height));
      return input - imageTokens(picture) + imageTokens({ width: Math.round(picture.width * part), height: Math.round(picture.height * part) });
    };
    await readToTheEnd();
    expect(await accounted(id)).toMatchObject({ state: "stopped", stopReason: "PICTURE_REDUCED", costNanoUsd: 0, heldNanoUsd: 0 });
    expect(sentZones()).toEqual([]);
  });

  it("stops when the switch is removed during the reading, and keeps what was paid", async () => {
    const { id } = await launch();
    provider.answer = ({ text, input }) => {
      if (provider.answered === 3) switchOff();
      return reply(text, input);
    };
    await readToTheEnd();
    switchOn();
    const status = await accounted(id);
    expect(status).toMatchObject({ state: "stopped", stopReason: "DISABLED", heldNanoUsd: 0 });
    expect(count(status, "read")).toBe(sentZones().length);
    expect(sentZones().length).toBeLessThan(12);
  });

  it("stops when the plan is withdrawn during the reading: no more of its pictures leave", async () => {
    const { id } = await launch(), withdrawn = (value: boolean) => psql(`update public.plan_files set metadata = jsonb_build_object('intake_cleanup_pending', '${value}') where id = '${ids.sheet}'`);
    provider.answer = () => { if (provider.answered === 3) withdrawn(true); return undefined; };
    await readToTheEnd();
    withdrawn(false);
    const status = await accounted(id);
    expect(status).toMatchObject({ state: "stopped", stopReason: "PLAN_REPLACED", heldNanoUsd: 0 });
    expect(count(status, "read")).toBe(sentZones().length);
    expect(sentZones().length).toBeLessThan(12);
  });

  it.each([
    ["the switch is off", "DISABLED", switchOff, switchOn],
    ["who pays may no longer", "PAYER_NOT_ELIGIBLE", () => role("viewer"), () => role("engineer")],
    ["nothing is left to spend", "BUDGET_EXHAUSTED", () => psql(`update public.takeoff_object_readings set ceiling_nano_usd = 1 where state = 'reading'`), () => ""],
  ])("lets no picture leave when %s", async (_, reason, spoil, repair) => {
    const { id } = await launch();
    spoil();
    await readToTheEnd();
    repair();
    expect(asked.map(({ what }) => what)).toEqual(["check"]);
    expect(await statusOf(id)).toMatchObject({ state: "stopped", stopReason: reason, costNanoUsd: 0, heldNanoUsd: 0 });
  });

  it("announces no price for an example that cannot be drawn: it would teach every zone a white picture", async () => {
    const { data: book } = await call<ObjectBook>(readBook, "object-book");
    const save = (kinds: ObjectBook["kinds"], revision: number) => call<ObjectBook>(writeBook, "object-book", { ...book, kinds, revision }, "PUT");
    // Framed anew: the pictures already drawn would be used again.
    const saved = await save(book.kinds.map((kind) => ({ ...kind, examples: kind.examples.map((one) => ({ ...one, box: [0, 0, one.box[2], one.box[3]] })) })), book.revision);
    drawing.exampleImagesMissing = 1;
    try {
      expect(await call(ask, "object-readings", { action: "preview", ...at })).toMatchObject({ status: 422, code: "TAKEOFF_OBJECTS_EXAMPLE_UNDRAWN" });
    } finally {
      drawing.exampleImagesMissing = 0;
      expect((await save(book.kinds, saved.data.revision)).status).toBe(200);
    }
  });

  it("refuses what the person did not see: another book, another key, another cutting, a ceiling the company does not allow", async () => {
    const shown = await preview();
    const body = { action: "launch", ...at, bookRevision: shown.bookRevision, estimateEuroCents: shown.estimateEuroCents, expectedConnectionId: shown.connectionId,
      ceilingEuroCents: shown.ceilingEuroCents, intentKey: randomUUID() };
    const mandates = () => psql(`select count(*) from private.takeoff_api_mandates where project_id = '${ids.project}'`), before = mandates();
    expect((await call(ask, "object-readings", { ...body, bookRevision: shown.bookRevision + 1 })).code).toBe("TAKEOFF_OBJECTS_BOOK_CHANGED");
    expect((await call(ask, "object-readings", { ...body, expectedConnectionId: randomUUID() })).status).toBe(409);
    expect((await call(ask, "object-readings", { ...body, ceilingEuroCents: shown.maxCeilingEuroCents + 1 })).code).toBe("TAKEOFF_OBJECTS_CEILING_TOO_HIGH");
    // The scale corrected elsewhere since: four times as many zones as the ceiling was offered for.
    const scale = (from: number, to: number) => psql(`set session_replication_role = replica; update public.takeoff_jobs
      set preparation_snapshot = replace(preparation_snapshot::text, '"denominator": ${from}', '"denominator": ${to}')::jsonb where id = '${ids.job}'`);
    scale(50, 100);
    try {
      expect((await call(ask, "object-readings", body)).code).toBe("TAKEOFF_OBJECTS_SHEET_CHANGED");
    } finally {
      scale(100, 50);
    }
    expect([mandates(), afterwards.length]).toEqual([before, 0]);
  });

  it("gives the reading already started to a launch sent again, even when the book has changed since", async () => {
    const { id, body } = await launch();
    const { data: book } = await call<ObjectBook>(readBook, "object-book");
    const saved = await call<ObjectBook>(writeBook, "object-book", { ...book, kinds: book.kinds.map((kind, i) => (i === 0 ? { ...kind, label: "Autre nom" } : kind)) }, "PUT");
    expect(await call<ObjectReadingStatus>(ask, "object-readings", body)).toMatchObject({ status: 202, data: { id } });
    expect(afterwards).toHaveLength(1);
    expect((await call(writeBook, "object-book", { ...book, revision: saved.data.revision }, "PUT")).status).toBe(200);
    await readToTheEnd();
    expect(await accounted(id)).toMatchObject({ state: "done" });
  });

  it("does not take a launch sent again with another ceiling for the one it is paying", async () => {
    const { id, body } = await launch(1000);
    expect(await call(ask, "object-readings", { ...body, ceilingEuroCents: 100 })).toMatchObject({ status: 409, code: "TAKEOFF_OBJECTS_INTENT_CONFLICT" });
    await act(id, { action: "stop" });
  });

  it("says where to open MergeOne when it is asked to read from elsewhere, and still shows and stops a reading there", async () => {
    const { id, body } = await launch(), mine = session;
    opened.on = "mergeone.example.test";
    for (const refused of [await call(ask, "object-readings", { action: "preview", ...at }), await call(ask, "object-readings", { ...body, intentKey: randomUUID() }),
      await act(id, { action: "resume", payment: null }), await act(id, { action: "reread", tiles: [0], payment: null })]) {
      expect(refused).toMatchObject({ status: 409, code: "TAKEOFF_OBJECTS_NOT_LOCAL" });
    }
    session = await someone("admin");
    for (const refused of [await act(id, { action: "resume", payment: null }), await call(ask, "object-readings", { action: "preview", ...at, readingId: id })]) {
      expect(refused).toMatchObject({ status: 403, code: "TAKEOFF_OBJECTS_NOT_PAYER" });
    }
    session = mine;
    expect((await statusOf(id)).state).toBe("reading");
    expect(await act(id, { action: "stop" })).toMatchObject({ status: 202, data: { state: "stopped" } });
  });

  it("shows the person each example they framed, and which one is to be framed again", async () => {
    drawing.real = true;
    const { data: book } = await call<ObjectBook>(readBook, "object-book");
    const [{ box, ...place }] = book.kinds.flatMap(({ examples }) => examples), gone = { ...place, sha256: "0".repeat(64), box };
    const kinds = book.kinds.map((kind, i) => (i === 0 ? { ...kind, examples: [...kind.examples, gone] } : kind));
    const saved = await call<ObjectBook>(writeBook, "object-book", { ...book, kinds }, "PUT");
    expect(saved.status).toBe(200);
    try {
      const { data: pictures } = await call<Record<string, string | null>>(readPictures, "object-book/pictures");
      const examples = kinds.flatMap((kind) => kind.examples);
      expect(Object.keys(pictures).sort()).toEqual(examples.map(exampleKey).sort());
      expect(pictures[exampleKey(gone)]).toBeNull();
      const longest = Object.values(pictures).flatMap((data) => (data ? [Buffer.from(data, "base64")] : [])).map((png) => Math.max(png.readUInt32BE(16), png.readUInt32BE(20)));
      expect(longest).toEqual(examples.slice(1).map(() => 160));
      expect(asked).toEqual([]);
    } finally {
      await call(writeBook, "object-book", { ...book, revision: saved.data.revision }, "PUT");
    }
  });

  it("is read by who sees the affaire, written by who operates it, and paid by who launched it only", async () => {
    const { id, body } = await launch(), mine = session;
    const { data: book } = await call<ObjectBook>(readBook, "object-book");
    const reading = `object-readings/${id}`;
    const reads = () => Promise.all([call(readBook, "object-book"), call(readPictures, "object-book/pictures"), lastRead(), call(follow, reading), call(follow, `${reading}?banc=x`)]);
    const pays = () => Promise.all([call(command, reading, { action: "resume", payment: null }), call(command, reading, { action: "reread", tiles: [0], payment: null })]);
    const writes = async () => [...await Promise.all([call(writeBook, "object-book", book, "PUT"), call(ask, "object-readings", { action: "preview", ...at }),
      call(ask, "object-readings", body), call(ask, "object-readings", { ...body, intentKey: randomUUID() }), call(command, reading, { action: "stop" }),
      call(command, reading, { action: "publish", again: [] })]), ...await pays()];
    const answers = (all: Array<{ status: number; code?: string }>) => [...new Set(all.map(({ status, code }) => (code ? `${status} ${code}` : `${status}`)))];
    try {
      for (const stranger of [await someone("engineer", randomUUID()), await someone("viewer"), await someone("engineer")]) {
        session = stranger;
        expect(new Set((await Promise.all([reads(), writes()])).flat().map(({ status }) => status))).toEqual(new Set([404]));
      }
      session = await someone("director");
      expect([answers(await reads()), answers(await writes())]).toEqual([["200"], ["403 TAKEOFF_OBJECTS_FORBIDDEN"]]);
      session = await someone("admin");
      expect([answers(await reads()), answers(await pays())]).toEqual([["200"], ["403 TAKEOFF_OBJECTS_NOT_PAYER"]]);
      expect(await act(id, { action: "stop" })).toMatchObject({ status: 202, data: { state: "stopped", mine: false } });
    } finally {
      session = mine;
    }
    // One launch, one run, and nothing leaves once it is stopped.
    expect(afterwards).toHaveLength(1);
    await readToTheEnd();
    expect(asked.map(({ what }) => what)).toEqual(["check"]);
    expect(await accounted(id)).toMatchObject({ state: "stopped", stopReason: "PERSON" });
  });

  it("reads with the member's own key only: once it is removed the reading stops, and nothing is offered any more", async () => {
    const { id } = await launch(), owner = { userId: ids.user, tenantId: ids.tenant };
    provider.answer = async ({ text, input }) => {
      if (provider.answered === 3) await openAiApiKeyAccess().remove(owner);
      return reply(text, input);
    };
    await readToTheEnd();
    const status = await accounted(id);
    expect(status).toMatchObject({ state: "stopped", stopReason: "KEY_REFUSED", heldNanoUsd: 0 });
    expect(count(status, "read")).toBe(sentZones().length);
    expect(await call(ask, "object-readings", { action: "preview", ...at })).toMatchObject({ status: 422, code: "TAKEOFF_OBJECTS_KEY_REQUIRED" });
    expect((await act(id, { action: "resume", payment: null })).status).toBeGreaterThanOrEqual(400);
    expect(afterwards).toHaveLength(0);
    await saveKey();
  });

  it("answers 404 to every route when the switch is off, before reading anything of the affaire or of the plan", async () => {
    const reading = randomUUID();
    switchOff();
    try {
      requests.length = 0;
      for (const [handler, address, body, method] of [
        [readBook, "object-book"], [writeBook, "object-book", { revision: 0, kinds: [], masks: [] }, "PUT"],
        [find, "object-readings"], [ask, "object-readings", { action: "preview", ...at }], [follow, `object-readings/${reading}`], [follow, `object-readings/${reading}?banc=x`],
        [command, `object-readings/${reading}`, { action: "stop" }], [command, `object-readings/${reading}`, { action: "publish", again: [] }],
      ] as Array<[unknown, string, object?, string?]>) {
        expect(await call(handler, address, body, method), `${method ?? ""} ${address}`).toMatchObject({ status: 404, code: "TAKEOFF_OBJECTS_DISABLED" });
      }
      expect(new Set(requests.filter((one) => !one.startsWith("/auth/")))).toEqual(new Set(["/rest/v1/tenant_memberships", "/rest/v1/feature_flags", "/rest/v1/rpc/takeoff_object_reading_is_active"]));
    } finally {
      switchOn();
    }
  });

  // The postes ------------------------------------------------------------------------------------------------------

  type Poste = { item: string; answer: string; label: string };
  const poste = (label: string): Poste => ({ item: randomUUID(), answer: randomUUID(), label: `${label} (fictif)` });
  const postes = { wc: poste("WC posés"), lavabo: poste("Lavabos"), vanne: poste("Vannes"), siphon: poste("Siphons"), evier: poste("Éviers") };

  /** The poste as its review screen reads it. */
  const marksOf = async ({ answer: id }: Poste) => (await call<CountMarksView>(readMarks, `count-marks?reponse=${id}&page=1`)).data;
  const summaryOf = async (of: Poste) => {
    const { summary: { proposed, toAttribute, retained, removed, quantity } } = await marksOf(of);
    return { proposed, toAttribute, retained, removed, quantity };
  };
  /** The last reading that went to the end of the sheet. */
  let whole = "";
  const nothingYet = { proposed: 0, toAttribute: 0, retained: 0, removed: 0, quantity: null };
  /** The gestures of the review screen. */
  const check = async (of: Poste, gestures: CountMarksEditRequest["gestures"]) => expect(await call(editMarks, "count-marks",
    { intentKey: randomUUID(), revisions: { [of.answer]: (await marksOf(of)).revision }, gestures })).toMatchObject({ status: 200 });
  const kindOf = ({ kinds }: ObjectReadingStatus, key: string) => kinds.find((kind) => kind.key === key)!;
  const linkKinds = async (links: Record<string, string>) => {
    const { data: book } = await call<ObjectBook>(readBook, "object-book");
    return call<ObjectBook>(writeBook, "object-book", { ...book, kinds: book.kinds.map((kind) => ({ ...kind, itemId: links[kind.key] ?? kind.itemId })) }, "PUT");
  };

  it("proposes what an interrupted reading had found once the person stops it", async () => {
    // Five postes of the affaire, that the plan's analysis found nothing for; the readings above are out of the way.
    const list = Object.values(postes), revision = randomUUID(), sha256 = sha256Hex(sheet.pdfs[FICTION_ID]);
    psql(`delete from public.takeoff_object_readings where project_id = '${ids.project}';
begin;
set local session_replication_role = replica;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256, gesture_sha256, intent_key, created_by)
  values ('${revision}', '${ids.tenant}', '${ids.project}', 1, 'item_added', '{}', ${list.length}, repeat('1', 64), repeat('a', 64), '${randomUUID()}', '${ids.user}');
insert into public.takeoff_item_answer_publications (job_id, tenant_id, project_id, launch_request_id, launch_unit_key, list_revision_id, result_id, exchange_version, prompt_version, pages,
    answer_count, unlisted_findings, content_sha256, attempt_sha256)
  values ('${ids.job}', '${ids.tenant}', '${ids.project}', '${randomUUID()}', 'fictif', '${revision}', '${randomUUID()}', '1', 'fictif', '{1}', ${list.length}, '[]', repeat('d', 64), repeat('e', 64));
${list.map(({ item, answer: id, label }, i) => `insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
  values ('${item}', '${ids.tenant}', '${ids.project}', 'manual', 1, '${ids.user}');
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label, expected_unit, origin_kind, origin)
  values ('${revision}', '${ids.tenant}', '${ids.project}', '${item}', ${i + 1}, 'manual:${item}', '${label}', 'u', 'manual', '{"kind":"manual"}');
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id, plan_logical_id, plan_generation,
    plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code, observation_count, contribution_count, reading_revision, content_sha256)
  values ('${id}', '${ids.tenant}', '${ids.project}', '${ids.job}', '${revision}', '${item}', '${ids.sheet}', '${ids.sheet}', '1', '${sha256}', 'not_found', '{1}', '{}',
    '[{"code":"NOT_FOUND","by":"model","text":"Fictif","chunk_id":null}]', 'NOT_FOUND', 0, 0, 1, repeat('c', 64));`).join("\n")}
commit;`);
    expect((await linkKinds({ wc: postes.wc.item, lavabo: postes.lavabo.item })).status).toBe(200);

    const { id } = await launch(), life = { dead: false, writing: 0 };
    provider.answer = () => {
      if (provider.answered < 8) return undefined;
      life.dead = true;
      return never();
    };
    void server.run(life, readToTheEnd);
    await vi.waitFor(() => expect(life).toEqual({ dead: true, writing: 0 }), { timeout: 20_000 });
    endLease(id);
    const cut = await statusOf(id), found = kindOf(cut, "wc").objects;
    expect(found).toBeGreaterThan(0);
    expect([cut.state, kindOf(cut, "wc").toPropose, await summaryOf(postes.wc)]).toEqual(["interrupted", found, nothingYet]);
    expect(kindOf((await act(id, { action: "stop" })).data, "wc")).toMatchObject({ objects: found, toPropose: 0, held: null });
    expect(await summaryOf(postes.wc)).toEqual({ ...nothingYet, proposed: found });
  });

  it("proposes each kind on its poste, the doubtful finds as questions, adds only what is missing, and counts nothing", async () => {
    const { id } = await launch();
    for (const said of provider.answers.values()) said.text = said.text.replace(/("sorte":"lavabo"[^}]*"confiance":)0\.9/g, (_, before) => `${before}0.2`);
    await readToTheEnd();
    const status = await accounted(id);
    expect(status.state).toBe("done");
    expect(kindOf(status, "wc")).toEqual({ key: "wc", label: "WC", objects: 10, questions: 0, itemId: postes.wc.item, poste: postes.wc.label, toPropose: 0, held: null, toCheck: 10, checked: false });
    expect(kindOf(status, "lavabo")).toMatchObject({ objects: 10, questions: 10, toPropose: 0, held: null });
    // Without a poste, its finds are kept and said.
    expect(kindOf(status, "vanne")).toMatchObject({ objects: 15, questions: 0, itemId: null, poste: null, toPropose: 15, held: "no_poste" });
    expect(await summaryOf(postes.wc)).toEqual({ ...nothingYet, proposed: 10 });
    const { summary, marks, edit } = await marksOf(postes.lavabo);
    expect([summary.proposed + summary.toAttribute, summary.toAttribute > 0, summary.quantity, edit.allowed]).toEqual([10, true, null, true]);
    expect(new Set(marks.flatMap(({ proposals }) => proposals.map(({ method }) => method)))).toEqual(new Set(["sheet_object"]));
  });

  it("adds no double when the sheet is read again, and does not bring back what a person took away", async () => {
    const [gone, kept, moved] = (await marksOf(postes.wc)).marks;
    await check(postes.wc, [{ op: "remove", answer_id: postes.wc.answer, mark_id: gone.markId, reason: "not_this_item" }, { op: "retain", answer_id: postes.wc.answer, mark_id: kept.markId },
      { op: "move", mark_id: moved.markId, x: moved.x, y: moved.y + 0.02 }]);
    const before = await summaryOf(postes.wc), { id } = await launch();
    expect(before).toMatchObject({ removed: 1, quantity: null });
    await readToTheEnd();
    expect(kindOf(await accounted(id), "wc")).toMatchObject({ objects: 10, toPropose: 0, held: null });
    expect(await summaryOf(postes.wc)).toEqual(before);
    whole = id;
  });

  it("proposes what was already read once a kind has a poste, and moves it when the poste changes, without paying again", async () => {
    // Stopped before anything was read, a newer one does not hide what the sheet gave.
    const { id: stopped } = await launch();
    await act(stopped, { action: "stop" });
    await readToTheEnd();
    const paid = ledger(whole);
    expect((await linkKinds({ vanne: postes.siphon.item })).status).toBe(200);
    expect(await summaryOf(postes.siphon)).toEqual({ ...nothingYet, proposed: 15 });
    expect((await linkKinds({ vanne: postes.vanne.item })).status).toBe(200);
    expect([await summaryOf(postes.siphon), await summaryOf(postes.vanne)]).toEqual([nothingYet, { ...nothingYet, proposed: 15 }]);
    expect(kindOf(await statusOf(whole), "vanne")).toMatchObject({ poste: postes.vanne.label, toPropose: 0, held: null });
    expect([sentZones(), afterwards.length, ledger(whole)]).toEqual([[], 0, paid]);
  });

  it("leaves a poste the person verified alone, says so, and proposes on it when they ask", async () => {
    await check(postes.siphon, [{ op: "verify", answer_id: postes.siphon.answer, pages: [1] }]);
    const before = await summaryOf(postes.siphon);
    await linkKinds({ "siphon-de-sol": postes.siphon.item });
    for (const again of [[], ["vanne"]]) {
      expect(kindOf((await act(whole, { action: "publish", again })).data, "siphon-de-sol")).toMatchObject({ objects: 13, toPropose: 13, held: "verified" });
    }
    expect(await summaryOf(postes.siphon)).toEqual(before);
    expect(kindOf((await act(whole, { action: "publish", again: ["siphon-de-sol"] })).data, "siphon-de-sol")).toMatchObject({ toPropose: 0, held: null });
    expect(await summaryOf(postes.siphon)).toEqual({ ...before, proposed: 13, quantity: null });
  });

  it("says what could not be proposed, and proposes it once when two people ask together, from anywhere", async () => {
    const mine = session;
    marksAway = true;
    expect((await linkKinds({ evier: postes.evier.item })).status).toBe(200);
    expect(kindOf(await statusOf(whole), "evier")).toMatchObject({ poste: postes.evier.label, toPropose: 5, held: null });
    expect((await act(whole, { action: "publish", again: [] })).status).toBeGreaterThanOrEqual(400);
    marksAway = false;
    opened.on = "mergeone.example.test";
    session = await someone("admin");
    try {
      const both = await Promise.all([1, 2, 3].map(() => act(whole, { action: "publish", again: [] })));
      expect(both.map(({ status, data }) => [status, kindOf(data, "evier").toPropose])).toEqual([[202, 0], [202, 0], [202, 0]]);
    } finally {
      session = mine;
    }
    expect(await summaryOf(postes.evier)).toEqual({ ...nothingYet, proposed: 5 });
  });

  it("loses nothing that an earlier reading alone had seen when the kind goes to another poste", async () => {
    expect(await summaryOf(postes.vanne)).toEqual({ ...nothingYet, proposed: 15 });
    const { id } = await launch(), said = [...provider.answers.values()].find(({ text }) => text.includes('"sorte":"vanne"'))!;
    const answer = JSON.parse(said.text) as { objets: Array<{ sorte: string }>; nombres: Record<string, number> };
    answer.objets.splice(answer.objets.findIndex(({ sorte }) => sorte === "vanne"), 1);
    answer.nombres.vanne -= 1;
    said.text = JSON.stringify(answer);
    await readToTheEnd();
    expect(kindOf(await accounted(id), "vanne")).toMatchObject({ objects: 14, toPropose: 0, toCheck: 15 });
    expect((await linkKinds({ vanne: postes.evier.item })).status).toBe(200);
    expect([await summaryOf(postes.vanne), await summaryOf(postes.evier)]).toEqual([nothingYet, { ...nothingYet, proposed: 5 + 15 }]);
  });

  it("links a kind to a poste of the affaire's present list only, and saves the rest of a book whose poste left it", async () => {
    const { data: before } = await call<ObjectBook>(readBook, "object-book");
    const refused = { status: 422, code: "TAKEOFF_OBJECTS_POSTE_UNKNOWN" };
    expect(await linkKinds({ evier: randomUUID() })).toMatchObject(refused);
    // An updated DPGF without the sinks nor the basins: the kind of the first is linked, not that of the second.
    const updated = randomUUID(), gone = [postes.evier.item, postes.lavabo.item];
    await linkKinds({ lavabo: postes.wc.item });
    psql(`begin;
set local session_replication_role = replica;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256, gesture_sha256, intent_key, created_by)
  select '${updated}', tenant_id, project_id, 2, 'proposal', '{}', 3, repeat('2', 64), repeat('b', 64), '${randomUUID()}', created_by from public.takeoff_list_revisions where project_id = '${ids.project}';
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label, expected_unit, origin_kind, origin)
  select '${updated}', tenant_id, project_id, item_id, position, source_key, label, expected_unit, origin_kind, origin from public.takeoff_list_revision_entries
  where project_id = '${ids.project}' and item_id not in ('${gone.join("', '")}');
commit;`);
    expect(await linkKinds({ lavabo: postes.lavabo.item })).toMatchObject(refused);
    expect((await linkKinds({ wc: postes.vanne.item })).status).toBe(200);
    expect((await call<ObjectBook>(readBook, "object-book")).data.kinds.find(({ key }) => key === "evier")).toEqual(before.kinds.find(({ key }) => key === "evier"));
  });

  it("reads nothing more once the affaire is deleted, and leaves nothing behind", async () => {
    const { id } = await launch(1000);
    let reserved: number[] = [];
    provider.answer = () => {
      if (provider.answered === 3) {
        psql(`delete from public.estimate_projects where id = '${ids.project}'`);
        reserved = asked.filter(({ what }) => what === "reserve").map(({ zone }) => zone);
      }
      return undefined;
    };
    await readToTheEnd();
    // Several zones are read at once: one whose place was asked before may still leave, no other.
    expect(sentZones().filter((zone) => !reserved.includes(zone))).toEqual([]);
    expect(reserved.length).toBeLessThan(provider.answers.size);
    // The database's answer is final: it is not asked again for three minutes.
    expect(waits).toEqual([]);
    expect(psql(`select (select count(*) from public.takeoff_object_readings where id = '${id}') + (select count(*) from public.takeoff_object_reading_tiles where reading_id = '${id}')`)).toBe("0");
  });
});
