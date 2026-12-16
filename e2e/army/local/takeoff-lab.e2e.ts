import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServerClient } from "@supabase/ssr";
import { afterAll, beforeAll, type Browser } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect, secrets } from "e2e";

import { LAB_DATASET_LAYOUT } from "@/lib/takeoff/lab/contracts";
import { apiRequest } from "../critical/fixtures";
import { signIn } from "../critical/hydration-support";
import { querySql } from "./calculation-gate-support";
import { isAbsorbedClientAbort } from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner, prepareChatGptServerWorkspace } from "./chatgpt-server-support";
import { labFictionalApiKey } from "./lab-fictional-key";
import { holdLabHistoryUntilLaunch, labSessionCookies, launchLabRun, rawLabRequest, type LabRawRequest } from "./takeoff-lab-support";

// Takeoff lab (TI-661), on the owned local stack and the local ChatGPT server
// (scripts/dev-chatgpt-local.mjs on 127.0.0.1) with the ARMY provider fixture:
// no real ChatGPT or Decisions call. TAKEOFF_LAB_DATASET_DIR is a fictional
// dataset built here from e2e/fixtures/takeoff/army-chatgpt-plan.pdf, never the
// private one; TAKEOFF_LAB_OUTPUT_DIR starts empty. Both live under
// .e2e/army/critical/artifacts/<id>/. The journeys assert the stored files, not
// only the screen: runs, verdicts and stats are read back from the output.

let server: ChildProcess;
let origin: string;
let port: number;
let owner: { email: string; userId: string; tenantId: string };
let store: string | undefined;
let artifacts: string;
let datasetDir: string;
let outputDir: string;
let transportLog: string;
let apiKeyControl: string;
let workspace: Awaited<ReturnType<typeof prepareChatGptServerWorkspace>> | undefined;
const diagnostics: string[] = [];
/** Everything the server wrote, kept whole for LAB05's sentinel (diagnostics keeps the last 100 chunks only). */
const serverOutput: string[] = [];
const DOCUMENT = "army-chatgpt-plan";
const MAIN_CAMPAIGN = `${DOCUMENT}-e2e`;
const CHOICE_CAMPAIGN = "lot-technique-e2e";
const LAB = "/dashboard/admin/takeoff/lab";

async function tenantOf(email: string) {
  const cookies = await sessionCookies(email);
  const client = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => [...cookies.jar].map(([name, value]) => ({ name, value })), setAll: () => undefined },
  });
  const user = (await client.auth.getUser()).data.user!;
  const membership = await client.from("tenant_memberships").select("tenant_id").eq("user_id", user.id).eq("is_default", true).single();
  if (membership.error) throw new Error("The lab fixture owner has no default tenant.");
  return membership.data.tenant_id as string;
}

const sessionCookies = labSessionCookies;

/** A request with an explicit Host header (fetch cannot set one), to prove the host check. */
function rawRequest(input: LabRawRequest) {
  return rawLabRequest(port, input);
}

async function readTransport() {
  return (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => !isAbsorbedClientAbort(entry));
}

async function storedRuns() {
  const directory = path.join(outputDir, "runs");
  const files = (await readdir(directory).catch(() => [])).filter((name) => name.endsWith(".json")).sort();
  return Promise.all(files.map(async (name) => ({ name, mode: (await stat(path.join(directory, name))).mode & 0o777,
    run: JSON.parse(await readFile(path.join(directory, name), "utf8")) })));
}

async function storedVerdicts(campaign: string) {
  const directory = path.join(outputDir, "verdicts", campaign);
  const files = (await readdir(directory).catch(() => [])).filter((name) => name.endsWith(".json"));
  return Promise.all(files.map(async (name) => ({ name, mode: (await stat(path.join(directory, name))).mode & 0o777,
    verdict: JSON.parse(await readFile(path.join(directory, name), "utf8")) })));
}

async function noPageScroll(browser: Browser) {
  const [scrollHeight, innerHeight] = await browser.evaluate(() => [document.scrollingElement!.scrollHeight, window.innerHeight]);
  expect(scrollHeight).toBeLessThanOrEqual(innerHeight);
}

beforeAll(async () => {
  // The campaign's disposable local backend only, never ambient .env credentials.
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  if (!["localhost", "127.0.0.1"].includes(backend.hostname)) throw new Error("Local backend required.");
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.listen(0, "127.0.0.1", resolve); });
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("Port reservation failed.");
  port = address.port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  origin = `http://127.0.0.1:${port}`;
  const created = await createLocalChatGptOwner();
  owner = { email: created.email, userId: created.userId, tenantId: await tenantOf(created.email) };
  workspace = await prepareChatGptServerWorkspace();
  artifacts = path.resolve(".e2e/army/critical/artifacts", workspace.id);
  datasetDir = path.join(artifacts, "dataset");
  outputDir = path.join(artifacts, "output");
  transportLog = path.join(artifacts, "chatgpt-transport.jsonl");
  const decisionsControl = path.join(artifacts, "decisions-control.json");
  apiKeyControl = path.join(artifacts, "api-key-control.json");
  const pdf = path.join(datasetDir, LAB_DATASET_LAYOUT.raw(DOCUMENT));
  const truth = path.join(datasetDir, LAB_DATASET_LAYOUT.lineTruth(DOCUMENT));
  await mkdir(path.dirname(pdf), { recursive: true });
  await mkdir(path.dirname(truth), { recursive: true });
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  await copyFile(path.resolve("e2e/fixtures/takeoff/army-chatgpt-plan.pdf"), pdf);
  const bytes = await readFile(pdf);
  await writeFile(path.join(datasetDir, LAB_DATASET_LAYOUT.manifest), JSON.stringify({ schema_version: 1, documents: [{
    id: DOCUMENT, file_type: "pdf", raw_status: "binary", raw_path: LAB_DATASET_LAYOUT.raw(DOCUMENT), file_size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"), pages: 1, kind: "plan", role: "truth",
  }] }));
  // Whole designations: « cuivre » alone would match « Tuyauterie cuivre DN20 » at 0.5 < 0.8.
  await writeFile(truth, JSON.stringify({ schema_version: 1, document: DOCUMENT, items: [
    { designation: "Tuyauterie cuivre DN20", quantity: 12.5, unit: "m" },
    { designation: "Vanne isolement DN20", quantity: 4, unit: "u" },
  ] }));
  await writeFile(transportLog, "");
  const temporary = `${decisionsControl}.tmp`;
  await writeFile(temporary, JSON.stringify({ hold: false, timeoutWriting: false }));
  await rename(temporary, decisionsControl);
  // LAB05's fictional key is the runner's secret « lab-api-key »; the fixture only ever gets its SHA-256.
  await writeFile(apiKeyControl, JSON.stringify({ keySha256: "0".repeat(64), mode: "normal" }));
  // The owner's own ChatGPT profile, with a model and no effort (the lab never writes it).
  const key = createHash("sha256").update(JSON.stringify([owner.userId, owner.tenantId])).digest("hex");
  await mkdir(path.resolve(".private/chatgpt-local"), { recursive: true, mode: 0o700 });
  store = path.resolve(".private/chatgpt-local", `${key}.json`);
  const profileId = randomUUID();
  await writeFile(store, JSON.stringify({ selectedId: profileId, profiles: [{ id: profileId, clientId: "army-fixture", issuer: "https://auth.openai.com",
    subject: "army-fixture", email: "fixture@example.test", model: "army-plan-model", reasoningEffort: null, accessToken: "army-chatgpt-fixture",
    expiresAt: Date.now() + 3_600_000, scopes: ["chatgpt.tokens.use.direct"] }] }), { mode: 0o600, flag: "wx" });
  server = spawn(process.execPath, ["scripts/dev-chatgpt-local.mjs", "--port", String(port), "--turbopack"], {
    cwd: process.cwd(), env: { ...process.env, CI: "", VERCEL: "", NODE_ENV: "development", E2E_ARMY_SERVER_MODE: "development", ...workspace.environment,
      // The API key fixture wraps the subscription's: it answers only requests that carry a key (LAB05).
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${workspace.memoryImport} --import=${pathToFileURL(path.resolve("e2e/army/local/chatgpt-provider-fixture.mjs")).href}`
        + ` --import=${pathToFileURL(path.resolve("e2e/army/local/api-key-provider-fixture.mjs")).href}`,
      MERGEONE_ASSISTANT: "1", ARMY_CHATGPT_TRANSPORT_LOG: transportLog, ARMY_API_KEY_CONTROL: apiKeyControl, GEMINI_API_KEY: "army-disabled-provider-fixture", TAKEOFF_WORKER_SECRET: "army-worker-fixture",
      MERGEONE_OPENAI_DECISIONS: "1", OPENAI_DECISIONS_API_KEY: "army-decisions-fixture", ARMY_DECISIONS_CONTROL: decisionsControl,
      TAKEOFF_LAB_DATASET_DIR: datasetDir, TAKEOFF_LAB_OUTPUT_DIR: outputDir, TAKEOFF_LAB_DECISIONS_MAX_TOKENS: "",
      TAKEOFF_LAB_BENCH_REPORTS_DIR: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [server.stdout, server.stderr]) stream?.on("data", (chunk) => {
    serverOutput.push(String(chunk));
    diagnostics.push(String(chunk).replace(/code=[^&\s]+/g, "code=[redacted]"));
    if (diagnostics.length > 100) diagnostics.shift();
  });
  await expect.poll(async () => {
    if (server.exitCode !== null) throw new Error("Lab server exited before readiness.");
    return fetch(`${origin}/favicon.ico`).then((response) => response.ok).catch(() => false);
  }, { timeout: 90_000 }).toBe(true);
  await workspace.assertReady();
  // Compile the lab's pages and routes before the journeys, in one batch.
  const { header } = await sessionCookies(owner.email);
  const warm = await Promise.all([`${LAB}`, `${LAB}/verdicts`, `${LAB}/stats`, "/api/admin/takeoff/lab", "/api/admin/takeoff/lab/models",
    `/api/admin/takeoff/lab/documents/${DOCUMENT}`, "/api/admin/takeoff/lab/runs", "/api/admin/takeoff/lab/stats", "/api/admin/takeoff/lab/bench-reports",
    `/api/admin/takeoff/lab/campaigns/${MAIN_CAMPAIGN}`, "/dashboard", "/dashboard/profile", "/api/ai-access/api-key", "/login"]
    // The login page is compiled anonymously: a signed-in session is redirected from it.
    .map((pathname) => fetch(new URL(pathname, origin), { headers: pathname === "/login" ? {} : { cookie: header }, redirect: "manual",
      signal: AbortSignal.timeout(120_000) }).then(async (response) => { await response.arrayBuffer(); return [pathname, response.status] as const; })));
  expect(warm.filter(([, status]) => status !== 200)).toEqual([]);
});

afterAll(async () => {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise<void>((resolve) => server.once("exit", () => resolve()));
  }
  if (store) await rm(store, { force: true });
  if (artifacts) {
    const timings = diagnostics.join("").split("\n").filter((line) =>
      /(?:Compiling|Ready in|exited|FATAL ERROR|heap limit|out of memory|(?:GET|POST|PUT) \/(?:dashboard|api\/admin\/takeoff\/lab)(?:[/? ]))/.test(line));
    await writeFile(path.join(artifacts, `takeoff-lab-server-${port}.log`), timings.join("\n")).catch(() => undefined);
  }
  await workspace?.cleanup();
});


test("LAB01 lab compares two efforts, records keyboard verdicts and reads its stats back", {
  tags: ["critical", "local", "chatgpt", "takeoff-lab"], session: "army", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await signIn({ app, screen, browser }, origin, owner.email);
  const transportStart = (await readTransport()).length;

  await app.open(`${origin}${LAB}`);
  await expect(screen.getByRole("heading", "Labo métré")).toBeVisible();
  await expect(screen.getByRole("group", "Labo métré", { exact: true }).getByText("Dataset configuré", { exact: true })).toBeVisible();
  await noPageScroll(browser);
  await screen.getByRole("combobox", "Document", { exact: true }).selectOption({ value: DOCUMENT });
  await screen.getByRole("textbox", "Campagne", { exact: true }).fill(MAIN_CAMPAIGN);
  await expect(screen.getByRole("radio", "Extraction des quantités (niveau C)", { exact: false })).toBeChecked();
  // The efforts come from the account's model list (fixture: low and high), never from the profile.
  await expect.poll(() => browser.evaluate(() => [...document.querySelectorAll("select")].some((select) =>
    [...select.options].some((option) => option.value === "high"))), { timeout: 30_000 }).toBe(true);
  await screen.getByRole("group", "Configuration A").getByLabel("Effort").selectOption({ value: "low" });
  await screen.getByRole("button", "Ajouter une configuration").click();
  await screen.getByRole("group", "Configuration B").getByLabel("Effort").selectOption({ value: "high" });
  const launched = await launchLabRun(browser, () => screen.getByRole("button", "Lancer · 2 configurations").click());
  expect(launched.status).toBe(201);

  // The screens name efforts in French (API values stay internal).
  for (const [id, effort] of [["A", "Faible"], ["B", "Élevé"]] as const) {
    const column = screen.getByRole("region", `Configuration ${id} · army-plan-model · ${effort}`);
    await expect(column).toContainText("Terminé");
    await expect(column).toContainText("Précision 1,00 · Rappel 1,00 · Quantités 1,00");
    await expect(column.getByRole("list", `Éléments ${id}`).getByRole("listitem")).toHaveCount(2);
    await expect(column).toContainText("Tuyauterie cuivre DN20");
  }
  // Both efforts reached the provider, each with the whole PDF; the profile (no effort) was not used.
  const sent = (await readTransport()).slice(transportStart).filter((entry) => entry.provider === "chatgpt-fixture");
  expect(sent.map((entry) => [entry.model, entry.reasoningEffort, entry.inputKind])).toEqual([
    ["army-plan-model", "low", "pdf"], ["army-plan-model", "high", "pdf"],
  ]);
  const profile = JSON.parse(await readFile(store!, "utf8"));
  expect(profile.profiles[0]).toMatchObject({ model: "army-plan-model", reasoningEffort: null });

  const runs = await storedRuns();
  expect(runs).toHaveLength(1);
  expect(runs[0].mode).toBe(0o600);
  expect((await stat(path.join(outputDir, "runs"))).mode & 0o777).toBe(0o700);
  const run = runs[0].run;
  expect(run).toMatchObject({ campaign: MAIN_CAMPAIGN, status: "complete", crop: null,
    task: { id: "extraction-niveau-c", kind: "extraction" }, document: { id: DOCUMENT, source: "dataset", pages: 1 },
    author: { user_id: owner.userId }, prompt: { base: "takeoff-c-v3" } });
  expect(run.prompt.version).toBe(`takeoff-c-v3+${createHash("sha256").update(run.prompt.text).digest("hex")}`);
  expect(run.configs.map((config: { id: string; reasoning_effort: string; status: string; elements: unknown[]; usage: { total: number };
    score: { precision: number; recall: number; matched: number } }) => [config.id, config.reasoning_effort, config.status, config.elements.length,
    config.usage.total, config.score.precision, config.score.recall, config.score.matched]))
    .toEqual([["A", "low", "ok", 2, 42, 1, 1, 2], ["B", "high", "ok", 2, 42, 1, 1, 2]]);
  const elementId = (configId: string, index: number) => createHash("sha256").update(JSON.stringify([run.id, configId, "item", index])).digest("hex");
  expect(run.configs[0].elements.map((element: { id: string }) => element.id)).toEqual([elementId("A", 0), elementId("A", 1)]);
  await expect(screen.getByRole("status", "Chargement du plan")).toBeHidden();
  const essaiScreenshot = await app.screenshot("takeoff-lab-essai-1440");

  // Verdicts at the keyboard: G, G, B on the first three of the four elements.
  await screen.getByRole("link", "Verdicts").click();
  await expect(browser).toHaveURL(/\/dashboard\/admin\/takeoff\/lab\/verdicts$/);
  const progress = (text: string) => expect(screen.getByRole("status").filter({ hasText: "évalués" })).toHaveText(text);
  await progress("0 / 4 évalués · 0 bon · 0 pas bon · 4 à parcourir");
  await noPageScroll(browser);
  await browser.keyboard.press("g");
  await progress("1 / 4 évalués · 1 bon · 0 pas bon · 3 à parcourir");
  await browser.keyboard.press("g");
  await progress("2 / 4 évalués · 2 bons · 0 pas bon · 2 à parcourir");
  await browser.keyboard.press("b");
  await progress("3 / 4 évalués · 2 bons · 1 pas bon · 1 à parcourir");
  const verdicts = await storedVerdicts(MAIN_CAMPAIGN);
  expect(verdicts.map(({ name, mode, verdict }) => [name, mode, verdict.verdict, verdict.reasoning_effort]).sort()).toEqual([
    [`${elementId("A", 0)}.json`, 0o600, "good", "low"], [`${elementId("A", 1)}.json`, 0o600, "good", "low"],
    [`${elementId("B", 0)}.json`, 0o600, "bad", "high"],
  ].sort());
  for (const { verdict } of verdicts) {
    expect(verdict).toMatchObject({ campaign: MAIN_CAMPAIGN, task: "extraction-niveau-c", model: "army-plan-model", provider: "chatgpt",
      author: { user_id: owner.userId }, prompt_version: run.prompt.version, document_id: DOCUMENT, document_sha256: run.document.sha256, run_id: run.id });
    expect(Number.isFinite(Date.parse(verdict.at))).toBe(true);
  }
  await browser.reload();
  await progress("3 / 4 évalués · 2 bons · 1 pas bon · 1 à parcourir");
  await expect(screen.getByRole("article", "Élément à juger")).toContainText("Vanne isolement DN20");
  await expect(screen.getByRole("status", "Chargement du plan")).toBeHidden();
  const verdictsScreenshot = await app.screenshot("takeoff-lab-verdicts-1440");

  // Stats read back from the output: low 2 good of 2, high 0 good of 1.
  await screen.getByRole("link", "Stats").click();
  const bars = screen.getByRole("list", "Part jugée bonne par configuration");
  await expect(bars.getByRole("listitem")).toHaveCount(2);
  // Row by row: « 100 % » must not satisfy the « 0 % » of the other configuration.
  await expect(bars.getByRole("listitem").filter({ hasText: "army-plan-model · Faible" }).getByText(/^100\s%\s·\sn = 2$/)).toBeVisible();
  await expect(bars.getByRole("listitem").filter({ hasText: "army-plan-model · Élevé" }).getByText(/^0\s%\s·\sn = 1$/)).toBeVisible();
  const stats = await apiRequest<{ data: { groups: Array<{ label: string; good: number; bad: number; judged: number; rate: number }> } }>(
    browser, "GET", `/api/admin/takeoff/lab/stats?campaign=${MAIN_CAMPAIGN}`);
  expect(stats.body.data.groups.map((group) => [group.label, group.good, group.bad, group.judged, group.rate])).toEqual([
    ["army-plan-model · Faible", 2, 0, 2, 1], ["army-plan-model · Élevé", 0, 1, 1, 0],
  ]);
  await noPageScroll(browser);
  await screen.getByRole("button", /army-plan-model · Faible.*100\s%/).hover();
  await expect(screen.getByText("Sur la frontière de Pareto", { exact: true })).toBeVisible();
  // The capture waits for the end of the tooltip's fade-in.
  await expect.poll(() => browser.evaluate(() => getComputedStyle(document.querySelector("[data-slot=tooltip-content]")!).opacity)).toBe("1");
  const statsScreenshot = await app.screenshot("takeoff-lab-stats-tooltip-1440");

  await browser.setViewport({ width: 1920, height: 1080 });
  await noPageScroll(browser);
  const wideStats = await app.screenshot("takeoff-lab-stats-1920");
  await screen.getByRole("link", "Essai").click();
  await expect(screen.getByRole("button", /Lancer/)).toBeVisible();
  await noPageScroll(browser);
  // The report count describes the panel's button without renaming it.
  await screen.getByRole("button", "Historique et comparaison", { exact: true }).click();
  await expect(screen.getByRole("region", "Historique et comparaison")).toContainText(MAIN_CAMPAIGN);
  await expect(screen.getByRole("status", "Chargement du plan")).toBeHidden();
  await noPageScroll(browser);
  const wideEssai = await app.screenshot("takeoff-lab-essai-history-1920");
  await writeFile(path.join(artifacts, "lab01-evidence.json"), JSON.stringify({ runId: run.id, runFile: runs[0].name, verdicts: verdicts.length,
    screenshots: { essaiScreenshot, verdictsScreenshot, statsScreenshot, wideStats, wideEssai } }, null, 2));
});

test("LAB02 a Decisions choice shows its probabilities and a ChatGPT schema error stays judgeable", {
  tags: ["critical", "local", "chatgpt", "takeoff-lab"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await signIn({ app, screen, browser }, origin, owner.email);
  const transportStart = (await readTransport()).length;
  const runsBefore = (await storedRuns()).length;

  await app.open(`${origin}${LAB}`);
  await screen.getByRole("combobox", "Document", { exact: true }).selectOption({ value: DOCUMENT });
  await screen.getByRole("textbox", "Campagne", { exact: true }).fill(CHOICE_CAMPAIGN);
  await screen.getByRole("radio", "Lot technique du plan (question choice)", { exact: false }).check();
  await expect(screen.getByRole("group", "Configuration A").getByLabel("Fournisseur")).toHaveValue("decisions");
  await screen.getByRole("button", "Ajouter une configuration").click();
  const configB = screen.getByRole("group", "Configuration B");
  await configB.getByLabel("Fournisseur").selectOption({ value: "chatgpt" });
  await configB.getByLabel("Modèle").selectOption({ value: "army-plan-model" });
  // Decisions reads a rendered page: « Lancer » stays disabled until the canvas has loaded the plan (TI-673).
  await expect(screen.getByRole("button", "Lancer · 2 configurations")).toBeEnabled({ timeout: 30_000 });
  const launched = await launchLabRun(browser, () => screen.getByRole("button", "Lancer · 2 configurations").click());
  expect(launched.status).toBe(201);

  const decisions = screen.getByRole("region", "Configuration A · Decisions · gpt-6-luna");
  await expect(decisions).toContainText("Terminé");
  const bars = decisions.getByRole("list", "Probabilités · Lot technique");
  await expect(bars.getByRole("listitem")).toHaveCount(6);
  await expect(bars.getByRole("listitem").first()).toContainText(/Plomberie.*100\s%/);
  const chatgpt = screen.getByRole("region", "Configuration B · army-plan-model · Automatique");
  await expect(chatgpt).toContainText("Erreur de schéma");
  // The raw answer stays readable even though it failed the choice schema.
  await expect(chatgpt).toContainText("Tuyauterie cuivre DN20");
  await expect(screen.getByRole("group", "Labo métré", { exact: true }).getByText(/Decisions 1 \/ 2\s000\s000 jetons/)).toBeVisible();

  const sent = (await readTransport()).slice(transportStart);
  expect(sent.filter((entry) => entry.provider === "decisions-fixture")).toEqual([{ provider: "decisions-fixture", questions: 1 }]);
  expect(sent.filter((entry) => entry.provider === "chatgpt-fixture").map((entry) => [entry.model, entry.reasoningEffort ?? null, entry.inputKind]))
    .toEqual([["army-plan-model", null, "pdf"]]);
  const runs = await storedRuns();
  expect(runs).toHaveLength(runsBefore + 1);
  const run = runs.map((entry) => entry.run).find((entry) => entry.campaign === CHOICE_CAMPAIGN);
  expect(run.prompt.base).toBeNull();
  const [decisionsConfig, chatgptConfig] = run.configs;
  expect(decisionsConfig).toMatchObject({ provider: "decisions", model: "gpt-6-luna", reasoning_effort: null, status: "ok",
    usage: { total: 1 }, answers: [{ name: "lot_technique", status: "answered", value: "plomberie", confidence: 0.8 }] });
  expect(decisionsConfig.answers[0].probabilities).toHaveLength(6);
  expect(decisionsConfig.answers[0].probabilities[0]).toEqual({ value: "plomberie", label: "Plomberie", probability: 1 });
  expect(chatgptConfig).toMatchObject({ provider: "chatgpt", status: "schema_error", usage: { total: 42 }, schema_error: { name: "ZodError" } });
  expect(chatgptConfig.raw).toContain("Tuyauterie cuivre DN20");
  expect(chatgptConfig.elements).toHaveLength(1);
  expect(chatgptConfig.elements[0]).toMatchObject({ kind: "question", key: "lot_technique", schema_error: true });
  const state = await apiRequest<{ data: { decisions: { budget: { used: number; calls_without_usage: number } } } }>(browser, "GET", "/api/admin/takeoff/lab");
  expect(state.body.data.decisions.budget).toMatchObject({ used: 1, calls_without_usage: 0 });

  // Both answers are elements of the campaign: the schema error is judged like any answer.
  await screen.getByRole("link", "Verdicts").click();
  await expect(browser).toHaveURL(/\/dashboard\/admin\/takeoff\/lab\/verdicts$/);
  const heading = screen.getByRole("heading", "Un résultat. Votre verdict.");
  await expect(heading).toBeVisible();
  await screen.getByRole("combobox", "Campagne", { exact: true }).selectOption({ value: CHOICE_CAMPAIGN });
  // Leave the select: the shortcuts are ignored while a field has the focus.
  await heading.click();
  await expect(screen.getByRole("status").filter({ hasText: "évalués" })).toHaveText("0 / 2 évalués · 0 bon · 0 pas bon · 2 à parcourir");
  await browser.keyboard.press("s");
  await expect(screen.getByRole("status").filter({ hasText: "évalués" })).toHaveText("0 / 2 évalués · 0 bon · 0 pas bon · 1 à parcourir");
  await expect(screen.getByRole("article", "Élément à juger")).toContainText("Erreur de schéma");
  await browser.keyboard.press("b");
  await expect(screen.getByRole("status").filter({ hasText: "évalués" })).toHaveText("1 / 2 évalués · 0 bon · 1 pas bon · 0 à parcourir");
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("status").filter({ hasText: "évalués" })).toHaveText("0 / 2 évalués · 0 bon · 0 pas bon · 1 à parcourir");
  expect(await storedVerdicts(CHOICE_CAMPAIGN)).toEqual([]);
  const screenshot = await app.screenshot("takeoff-lab-decisions-1440");
  await writeFile(path.join(artifacts, "lab02-evidence.json"), JSON.stringify({ runId: run.id, screenshot }, null, 2));
});

test("LAB03 loopback works, an unlisted host is refused, and writes require their origin and membership", {
  tags: ["critical", "local", "chatgpt", "takeoff-lab"], timeout: 120_000,
}, async () => {
  const runsBefore = (await storedRuns()).length;
  const admin = await sessionCookies(owner.email);
  const routes = [
    { method: "GET", path: "/api/admin/takeoff/lab" },
    { method: "GET", path: `/api/admin/takeoff/lab/documents/${DOCUMENT}` },
    { method: "GET", path: `/api/admin/takeoff/lab/vectors/${DOCUMENT}?page=1` },
    { method: "POST", path: "/api/admin/takeoff/lab/runs", body: { documentId: DOCUMENT, campaign: "refused", taskId: "extraction-niveau-c", crop: null,
      prompt: "x", configs: [{ provider: "chatgpt", model: "army-plan-model", reasoningEffort: null }], image: null } },
    { method: "PUT", path: `/api/admin/takeoff/lab/campaigns/${MAIN_CAMPAIGN}/verdicts/${"0".repeat(64)}`, body: { verdict: "good" } },
    { method: "POST", path: `/api/admin/takeoff/lab/campaigns/${MAIN_CAMPAIGN}/undo` },
  ];
  // Loopback stays available. An unlisted host is refused before any read or write.
  for (const route of routes) {
    const response = await rawRequest({ ...route, host: `localhost:${port}`, cookie: admin.header });
    const errorCode = response.status >= 400 ? JSON.parse(response.body).error?.code ?? null : null;
    expect([route.path, response.status, errorCode])
      .toEqual([route.path, route.method === "GET" ? 200 : 403, route.method === "GET" ? null : "TAKEOFF_LAB_ORIGIN"]);
  }
  for (const host of [`192.168.1.20:${port}`, `192.168.1.42:${port}`]) {
    for (const route of routes) {
      const response = await rawRequest({ ...route, host, cookie: admin.header });
      expect([route.path, host, response.status, JSON.parse(response.body).error?.code])
        .toEqual([route.path, host, 403, "TAKEOFF_LAB_LOCAL_ONLY"]);
    }
  }
  const page = await rawRequest({ method: "GET", path: LAB, host: `localhost:${port}`, cookie: admin.header });
  expect(page.body).not.toContain("Labo métré indisponible");
  expect(page.body).toContain("Labo métré");
  // A member of their tenant who is not its admin.
  const member = await createLocalChatGptOwner();
  await querySql(`update public.tenant_memberships set role='engineer' where user_id='${member.userId}';`);
  const engineer = await sessionCookies(member.email);
  for (const route of routes) {
    const response = await rawRequest({ ...route, host: `127.0.0.1:${port}`, cookie: engineer.header });
    expect([route.path, response.status, JSON.parse(response.body).error?.code]).toEqual([route.path, 403, "TAKEOFF_LAB_ADMIN_ONLY"]);
    const anonymous = await rawRequest({ ...route, host: `127.0.0.1:${port}` });
    expect([route.path, anonymous.status]).toEqual([route.path, 403]);
  }
  const memberPage = await rawRequest({ method: "GET", path: LAB, host: `127.0.0.1:${port}`, cookie: engineer.header });
  expect(memberPage.body).toContain("réservé aux administrateurs");
  // The admin's own session, from another page of 127.0.0.1 (same-site cookies): writes need the lab's origin.
  const writes = routes.filter((route) => route.method !== "GET");
  for (const foreign of [undefined, `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`]) {
    for (const route of writes) {
      const response = await rawRequest({ ...route, host: `127.0.0.1:${port}`, cookie: admin.header, origin: foreign });
      expect([route.path, foreign ?? null, response.status, JSON.parse(response.body).error?.code])
        .toEqual([route.path, foreign ?? null, 403, "TAKEOFF_LAB_ORIGIN"]);
    }
  }
  // The lab's own origin with a non-JSON body (a « simple » cross-site form or fetch would send text/plain).
  const textPlain = await rawRequest({ ...writes[0], host: `127.0.0.1:${port}`, cookie: admin.header, origin, contentType: "text/plain" });
  expect([textPlain.status, JSON.parse(textPlain.body).error?.message]).toEqual([400, "Corps JSON requis (application/json)."]);
  // Refused requests wrote nothing.
  expect((await storedRuns()).length).toBe(runsBefore);
  expect(await storedVerdicts("refused")).toEqual([]);
});

test("LAB04 page triage records the Decisions type and confidence", {
  tags: ["critical", "local", "chatgpt", "takeoff-lab"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await signIn({ app, screen, browser }, origin, owner.email);
  await app.open(`${origin}${LAB}`);
  await screen.getByRole("combobox", "Document", { exact: true }).selectOption({ value: DOCUMENT });
  const campaign = "tri-de-page-e2e";
  await screen.getByRole("textbox", "Campagne", { exact: true }).fill(campaign);
  await screen.getByRole("radio", "Tri de page", { exact: false }).check();
  const launch = screen.getByRole("button", "Lancer · 1 configuration", { exact: true });
  await expect(launch).toBeEnabled({ timeout: 30_000 });

  await launch.click();
  const result = screen.getByRole("region", "Configuration A · Decisions · gpt-6-luna");
  await expect(result).toContainText("Terminé");

  await expect(result).toContainText("Plan de réseau");
  const run = (await storedRuns()).map((entry) => entry.run).find((entry) => entry.campaign === campaign);
  expect(run?.configs[0]).toMatchObject({
    provider: "decisions", status: "ok",
    answers: [{ name: "page_type", status: "answered", value: "reseau", confidence: 0.8 }],
  });
  expect(run?.configs[0].answers[0].probabilities).toHaveLength(10);
  await app.screenshot("lab04-tri-de-page");
});

/** Every text file the journey's campaign wrote, and the server's own output, as one string per source. */
async function campaignTexts(directory: string): Promise<Array<{ file: string; text: string }>> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const texts: Array<{ file: string; text: string }> = [];
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) texts.push(...await campaignTexts(file));
    else if (/\.(?:json|jsonl|log|txt|md)$/.test(entry.name)) texts.push({ file, text: await readFile(file, "utf8") });
  }
  return texts;
}

test("LAB05 an OpenAI key saved in « Mon profil » runs a level-C extraction with ChatGPT disconnected, then is removed", {
  tags: ["critical", "local", "chatgpt", "takeoff-lab"], session: "army", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 1440, height: 900 });
  // A fresh admin of their own tenant: no ChatGPT subscription was ever connected for them.
  const member = await createLocalChatGptOwner();
  const memberOwner = { userId: member.userId, tenantId: await tenantOf(member.email) };
  // The runner's secret « lab-api-key » (e2e.config.ts): typed through its handle, so the runner's own reports redact
  // it; recomputed here to give the fixture its SHA-256 and to look for it where it must not be.
  const key = labFictionalApiKey(process.env.E2E_LOGIN_PASSWORD!);
  const suffix = key.slice(-4);
  const control = (mode: "normal" | "echo" | "catalog-updated" | "assistant") => writeFile(apiKeyControl, JSON.stringify({ keySha256: createHash("sha256").update(key).digest("hex"), mode }));
  await control("normal");
  const metadata = path.resolve(".private/ai-access", `${createHash("sha256").update(JSON.stringify([memberOwner.userId, memberOwner.tenantId])).digest("hex")}.profile.json`);
  const transportStart = (await readTransport()).length;
  let heldHistory: Awaited<ReturnType<typeof holdLabHistoryUntilLaunch>> | undefined;
  try {
    await signIn({ app, screen, browser }, origin, member.email);
    await app.open(`${origin}/dashboard/profile`);
    const accessCard = screen.getByRole("region", "Accès IA");
    await expect(accessCard.getByRole("heading", "Abonnement ChatGPT", { exact: true })).toBeVisible();
    await expect(accessCard.getByRole("button", "Continue with ChatGPT", { exact: true })).toBeVisible();
    const keyEntry = accessCard.getByRole("region", "Clé API");
    await expect(keyEntry.getByText("La clé API peut servir à toute demande IA de MergeOne, dès qu’elle est la source choisie.", { exact: true })).toBeVisible();
    const field = keyEntry.getByLabel("Clé API OpenAI", { exact: true });
    // The SDK refuses any locator read of a secure field (value, text, attribute): the page answers for its type.
    expect(await browser.evaluate(() => document.querySelector<HTMLInputElement>("input[name=openai-api-key]")?.type ?? null)).toBe("password");
    await field.fill(secrets.get("lab-api-key"));
    await keyEntry.getByRole("button", "Vérifier et enregistrer", { exact: true }).click();
    const masked = `OpenAI · •••• ${suffix} · Trousseau de test`;
    await expect(keyEntry.getByText(masked, { exact: true })).toBeVisible();
    await expect(keyEntry.getByText("Clé reconnue", { exact: true })).toBeVisible();
    await expect(keyEntry.getByLabel("Clé API OpenAI", { exact: true })).toHaveCount(0);

    await browser.reload();
    await expect(keyEntry.getByText(masked, { exact: true })).toBeVisible();
    await expect(keyEntry.getByText("Jamais", { exact: true })).toBeVisible();
    const testModel = keyEntry.getByRole("combobox", "Modèle à tester", { exact: true });
    await expect(testModel).toHaveValue("gpt-6.1-terra");
    await expect(testModel.getByRole("option", "GPT-6.1 Sol", { exact: true })).toHaveCount(0);
    await expect(testModel.getByRole("option", "GPT-6.2 Astra", { exact: true })).toHaveCount(0);
    await expect(testModel.getByRole("option", "GPT-6.3 Astra", { exact: true })).toHaveCount(0);
    await control("catalog-updated");
    await keyEntry.getByRole("button", "Actualiser les modèles", { exact: true }).click();
    await expect(keyEntry.getByText("Liste des modèles actualisée.", { exact: true })).toBeVisible();
    await expect(testModel.getByRole("option", "GPT-6.2 Astra", { exact: true })).toHaveCount(1);
    await expect(testModel.getByRole("option", "GPT-6.3 Astra", { exact: true })).toHaveCount(1);
    await expect(testModel.getByRole("option", "GPT-6.2 Sol", { exact: true })).toHaveCount(1);
    await expect(keyEntry.getByText(/petit appel facturable sur votre compte API OpenAI, au plus 0,02 \$ US, sans aucun document client/)).toBeVisible();
    await keyEntry.getByRole("button", "Tester le modèle", { exact: true }).click();
    await expect(keyEntry.getByText(/^Modèle testé le .* : gpt-6\.1-terra a répondu\. Coût estimé : moins de 0,01 \$ US\.$/)).toBeVisible();
    const state = await apiRequest<{ data: { connection: { offerId: string } } }>(browser, "GET", "/api/ai-access/api-key");
    expect(state.body.data).toMatchObject({ status: "saved", connection: { provider: "openai", suffix, verification: "models_listed", version: 1,
      lastTest: { model: "gpt-6.1-terra" }, lastUsedAt: null } });
    for (const [model, price] of [["gpt-6.3-astra", "0,09"], ["gpt-6.2-astra", "0,09"], ["gpt-6.2-sol", "0,03"]]) {
      await testModel.selectOption({ value: model });
      await expect(keyEntry.getByText(`Le test envoie un petit appel facturable sur votre compte API OpenAI, au plus ${price} $ US, sans aucun document client. Plafond de question courte de 5,00 € (5,41 $ US).`, { exact: true })).toBeVisible();
      await keyEntry.getByRole("button", "Tester le modèle", { exact: true }).click();
      await expect(keyEntry.getByText(`: ${model} a répondu.`, { exact: false })).toBeVisible();
    }
    const labLimit = screen.getByLabel("Essai du laboratoire", { exact: true });
    const saveLimits = screen.getByRole("button", "Enregistrer les plafonds", { exact: true });
    await expect(labLimit).toHaveValue("5,00");
    await expect(screen.getByLabel("Lot de pièces", { exact: true })).toHaveValue("5,00");
    await labLimit.fill("0");
    await expect(saveLimits).toBeDisabled();
    await labLimit.fill("2,50");
    await expect(screen.getByText("Soit 2,70 $ US", { exact: true })).toBeVisible();
    await saveLimits.click();
    await expect(screen.getByText("Plafonds enregistrés.", { exact: true })).toBeVisible();
    await browser.reload();
    await expect(labLimit).toHaveValue("2,50");
    await expect(screen.getByLabel("Message de l’assistant", { exact: true })).toHaveValue("5,00");
    await labLimit.scrollIntoView();
    const profileScreenshot = await app.screenshot("lab05-profile-key-saved-1440");

    // The lab, ChatGPT disconnected: drawing it reaches neither the Keychain nor OpenAI; the source is picked explicitly.
    const beforeLab = (await readTransport()).length;
    // #398: the page's history loads answer only after the launch was clicked, before the launch is sent.
    heldHistory = await holdLabHistoryUntilLaunch(browser);
    await app.open(`${origin}${LAB}`);
    const labStatus = screen.getByRole("group", "Labo métré", { exact: true });
    await expect(labStatus.getByText("ChatGPT non prêt", { exact: true })).toBeVisible();
    await expect(labStatus.getByText(`Clé API OpenAI · •••• ${suffix}`, { exact: true })).toBeVisible();
    await screen.getByRole("combobox", "Document", { exact: true }).selectOption({ value: DOCUMENT });
    const campaign = "cle-api-e2e";
    await screen.getByRole("textbox", "Campagne", { exact: true }).fill(campaign);
    const config = screen.getByRole("group", "Configuration A");
    await expect(config.getByLabel("Fournisseur")).toHaveValue("chatgpt");
    expect((await readTransport()).slice(beforeLab)).toEqual([]);
    await config.getByLabel("Fournisseur").selectOption({ value: "api_key" });
    await expect(config.getByLabel("Modèle")).toHaveValue("gpt-6.3-astra");
    await expect(config.getByLabel("Effort")).toHaveValue("high");
    // Keep the historical Terra billing and redaction checks on an explicit selection.
    await config.getByLabel("Modèle").selectOption({ value: "gpt-6.1-terra" });
    await config.getByLabel("Effort").selectOption({ value: "medium" });
    await expect(screen.getByRole("status", "Plafond de la clé API")).toHaveText("Clé API OpenAI · Plafond de l’essai 2,50 € (2,70 $ US)");
    const offerScreenshot = await app.screenshot("lab05-plafond-avant-envoi-1440");
    const launched = await launchLabRun(browser, () => screen.getByRole("button", "Lancer · 1 configuration").click());
    expect(launched.status).toBe(201);
    expect(heldHistory.reproduced()).toBe(true);
    const column = screen.getByRole("region", "Configuration A · Clé API OpenAI · gpt-6.1-terra · Moyen");
    await expect(column).toContainText("Terminé");
    await expect(column).toContainText("Précision 1,00 · Rappel 1,00 · Quantités 1,00");
    const items = column.getByRole("list", "Éléments A").getByRole("listitem");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText(/Tuyauterie cuivre DN20\s*12\.5 m · p\.1/);
    await expect(items.nth(1)).toContainText(/Vanne isolement DN20\s*4 u · p\.1/);
    const spend = column.getByRole("group", "Dépense de la clé API");
    await expect(spend).toContainText(/Coût estimé\s*moins de 0,01 \$ US/);
    await expect(spend).toContainText("gpt-6.1-terra-2026-10-01");
    await expect(spend).toContainText(/Consommation annoncée\s*2\s400 jetons d’entrée \(dont 400 en cache\) · 300 jetons de sortie \(dont 120 de raisonnement\)/);
    await expect(spend).toContainText(/entrée comptée : 40\s000 jetons, sortie limitée à 32\s000 jetons/);
    const labScreenshot = await app.screenshot("lab05-essai-api-key-1440");

    const run = (await storedRuns()).map((entry) => entry.run).find((entry) => entry.campaign === campaign);
    expect(run.author).toEqual({ user_id: memberOwner.userId, tenant_id: memberOwner.tenantId, email: member.email });
    expect(run.configs[0]).toMatchObject({ provider: "api_key", api_provider: "openai", model: "gpt-6.1-terra", reasoning_effort: "medium", status: "ok",
      error_code: null, usage: { input: 2_400, output: 180, reasoning: 120, total: 2_700 },
      billing: { source: "personal_api_key", provider: "openai", place: "local", currency: "USD", model_used: "gpt-6.1-terra-2026-10-01",
        service_tier: "default", cost_nano_usd: 2_000 * 1_000 + 400 * 50 + 300 * 5_000, ceiling_nano_usd: 2_700_000_000, allotment_nano_usd: 2_700_000_000,
        input_tokens_counted: 40_000, max_output_tokens: 32_000, bound_nano_usd: 40_000 * 2_500 + 32_000 * 5_000, connection_version: 1,
        usage: { input: 2_400, cached_input: 400, cache_write: 0, output: 300, reasoning: 120, total: 2_700 } },
      score: { precision: 1, recall: 1, matched: 2 } });

    // The previous ceiling on this same key is refused before the Keychain or OpenAI is reached.
    const session = await sessionCookies(member.email);
    const beforeStale = (await readTransport()).length;
    const stale = await rawRequest({ method: "POST", path: "/api/admin/takeoff/lab/runs", host: `127.0.0.1:${port}`, cookie: session.header, origin,
      body: { documentId: DOCUMENT, campaign: "cle-api-perimee", taskId: "extraction-niveau-c", crop: null, prompt: run.prompt.text, image: null,
        configs: [{ provider: "api_key", apiProvider: "openai", model: "gpt-6.1-terra", reasoningEffort: "medium", connectionId: state.body.data.connection.offerId }] } });
    expect([stale.status, JSON.parse(stale.body).error?.code]).toEqual([409, "AI_KEY_PAGE_STALE"]);
    expect((await readTransport()).slice(beforeStale)).toEqual([]);

    // A provider that echoes the key (answer, model id, request id): nothing of it is stored or shown.
    await control("echo");
    await screen.getByRole("textbox", "Campagne", { exact: true }).fill("cle-api-echo");
    const echoed = await launchLabRun(browser, () => screen.getByRole("button", "Lancer · 1 configuration").click());
    expect(echoed.status).toBe(201);
    await expect(screen.getByRole("region", "Configuration A · Clé API OpenAI · gpt-6.1-terra · Moyen")).toContainText("Tuyauterie cuivre DN20 [clé masquée]");
    await control("normal");
    const echoRun = (await storedRuns()).map((entry) => entry.run).find((entry) => entry.campaign === "cle-api-echo");
    expect(echoRun.configs[0].billing).toMatchObject({ model_used: "gpt-6.1-terra", request_id: null });
    expect(JSON.stringify(echoRun)).not.toContain(key);

    // The key's requests only, nothing on the subscription: model lists at saving, a count before each extraction,
    // and the billed calls, the model test without document and the two plans.
    const sent = (await readTransport()).slice(transportStart);
    expect(sent.filter((entry) => entry.provider !== "api-key-fixture" || !["models", "count", "responses"].includes(String(entry.operation)))).toEqual([]);
    expect(sent.filter((entry) => entry.operation === "models")).toHaveLength(2);
    expect(sent.filter((entry) => entry.operation === "count").map((entry) => [entry.model, entry.inputKind])).toEqual([
      ["gpt-6.1-terra", "pdf"], ["gpt-6.1-terra", "pdf"]]);
    expect(sent.filter((entry) => entry.operation === "responses").map((entry) => [entry.model, entry.reasoningEffort, entry.inputKind, entry.format,
      entry.store, entry.maxOutputTokens, entry.serviceTier])).toEqual([
      ["gpt-6.1-terra", "none", "none", "json_schema", false, 1_024, "default"],
      ["gpt-6.3-astra", "low", "none", "json_schema", false, 1_024, "default"],
      ["gpt-6.2-astra", "low", "none", "json_schema", false, 1_024, "default"],
      ["gpt-6.2-sol", "low", "none", "json_schema", false, 1_024, "default"],
      ["gpt-6.1-terra", "medium", "pdf", "json_object", false, 32_000, "default"],
      ["gpt-6.1-terra", "medium", "pdf", "json_object", false, 32_000, "default"],
    ]);

    // Back to the profile: the use is dated; the key is removed, with the reminder to revoke it at OpenAI.
    await app.open(`${origin}/dashboard/profile`);
    await expect(keyEntry.getByText(masked, { exact: true })).toBeVisible();
    await expect(keyEntry.getByText("Jamais", { exact: true })).toHaveCount(0);
    await expect(labLimit).toHaveValue("2,50");
    await screen.getByRole("button", "Rétablir 5 € partout").click();
    await expect(labLimit).toHaveValue("5,00");
    await saveLimits.click();
    await expect(screen.getByText("Plafonds enregistrés.", { exact: true })).toBeVisible();
    // Explicitly choosing this key in the profile starts a new preference at Astra 6.3 / high.
    // The test-model selector above must not have changed the default or started a generation.
    const defaults = accessCard.getByRole("region", "Réglages IA par défaut", { exact: true });
    const source = defaults.getByRole("combobox", "Source", { exact: true });
    const model = defaults.getByRole("combobox", "Modèle OpenAI", { exact: true });
    const effort = defaults.getByRole("combobox", "Effort de raisonnement", { exact: true });
    await expect(source).toHaveValue("chatgpt_plan");
    await source.selectOption({ value: "personal_api_key" });
    await expect(model).toHaveValue("gpt-6.3-astra");
    await expect(effort).toHaveValue("high");
    await browser.reload();
    await expect(source).toHaveValue("personal_api_key");
    await expect(model).toHaveValue("gpt-6.3-astra");
    await expect(effort).toHaveValue("high");
    await model.selectOption({ value: "gpt-6.1-terra" });
    await expect(model).toHaveValue("gpt-6.1-terra");
    await source.selectOption({ value: "chatgpt_plan" });
    await expect(source).toHaveValue("chatgpt_plan");
    await source.selectOption({ value: "personal_api_key" });
    await expect(model).toHaveValue("gpt-6.1-terra");
    await defaults.getByRole("button", "Rétablir les réglages par défaut", { exact: true }).click();
    await expect(model).toHaveValue("gpt-6.3-astra");
    await expect(effort).toHaveValue("high");
    expect((await readTransport()).slice(transportStart)).toEqual(sent);

    // From another page, without touching the chat's source selector. The HTTP fixture verifies
    // both requests against the very key saved above and accepts this one fictional question only.
    await control("assistant");
    await app.open(`${origin}/dashboard`);
    await screen.getByTestId("assistant-toggle").click();
    const panel = screen.getByRole("region", "Assistant MergeOne", { exact: true });
    await panel.getByTestId("assistant-input").fill("LAB05 Quelle page est ouverte ?");
    await expect(panel.getByTestId("assistant-send")).toBeEnabled();
    await expect(panel.getByText("Clé API · 5,00 € (5,41 $ US) au plus par message", { exact: true })).toBeVisible();
    await panel.getByTestId("assistant-send").click();
    await expect(panel.getByTestId("assistant-message-assistant").last()).toContainText("Vous êtes sur l’accueil de MergeOne.", { timeout: 60_000 });
    expect((await readTransport()).slice(transportStart + sent.length)).toEqual([
      { provider: "api-key-fixture", operation: "count", model: "gpt-6.3-astra", inputKind: "none" },
      { provider: "api-key-fixture", operation: "assistant", model: "gpt-6.3-astra", reasoningEffort: "high", maxOutputTokens: 4096 },
    ]);
    await app.open(`${origin}/dashboard/profile`);
    await keyEntry.getByRole("button", "Retirer", { exact: true }).click();
    await keyEntry.getByRole("button", "Retirer la clé", { exact: true }).click();
    await expect(keyEntry.getByText(/^Clé retirée de MergeOne\. Révoquez-la aussi dans votre compte OpenAI/)).toBeVisible();
    await expect(keyEntry.getByRole("link", "Révoquer la clé chez OpenAI", { exact: true })).toHaveAttribute("href", "https://platform.openai.com/api-keys");
    await browser.reload();
    await expect(keyEntry.getByLabel("Clé API OpenAI", { exact: true })).toBeVisible();
    await expect(keyEntry.getByText("Aucune clé", { exact: true })).toBeVisible();
    expect(JSON.parse(await readFile(metadata, "utf8"))).toMatchObject({ connections: {}, pending: [], retired: [] });

    // The routes keep their own boundary: another host, another origin, no session.
    const refused = await rawRequest({ method: "GET", path: "/api/ai-access/api-key", host: `192.168.1.20:${port}`, cookie: session.header });
    expect([refused.status, JSON.parse(refused.body).error?.code]).toEqual([403, "AI_KEY_LOCAL_ONLY"]);
    const foreign = await rawRequest({ method: "PUT", path: "/api/ai-access/api-key", host: `127.0.0.1:${port}`, cookie: session.header,
      origin: `http://127.0.0.1:${port + 1}`, body: { provider: "openai", key: `${key.slice(0, 12)}${"0".repeat(32)}` } });
    expect([foreign.status, JSON.parse(foreign.body).error?.code]).toEqual([403, "AI_KEY_ORIGIN"]);
    const anonymous = await rawRequest({ method: "GET", path: "/api/ai-access/api-key", host: `127.0.0.1:${port}` });
    expect(anonymous.status).toBe(401);
    await writeFile(path.join(artifacts, "lab05-evidence.json"), JSON.stringify({ runId: run.id, echoRunId: echoRun.id, suffix,
      keySha256: createHash("sha256").update(key).digest("hex"), transport: sent.length, screenshots: { profileScreenshot, offerScreenshot, labScreenshot } }, null, 2));
  } finally {
    heldHistory?.release();
    // The sentinel: the key is in no stored file, transport entry, evidence, result file of this journey written so far,
    // nor anywhere in the server's whole output, including on the refusals above. The runner's own reports redact its
    // registered secret; a scan of the finished campaign by the key's SHA-256 is the check after the run.
    const results = path.resolve(".e2e/army/critical/results");
    const ownResults = (await readdir(results).catch(() => [])).filter((name) => name.startsWith("takeoff-lab-lab05"));
    const leaks = [...await campaignTexts(artifacts), ...(await Promise.all(ownResults.map((name) => campaignTexts(path.join(results, name))))).flat(),
      { file: "server output", text: serverOutput.join("") },
      { file: metadata, text: await readFile(metadata, "utf8").catch(() => "") }].filter((entry) => entry.text.includes(key)).map((entry) => entry.file);
    await rm(metadata, { force: true });
    expect(leaks).toEqual([]);
  }
});
