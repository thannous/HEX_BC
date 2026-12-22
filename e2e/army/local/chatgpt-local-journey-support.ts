import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { expect, type Screen } from "e2e";

import { LAB_DATASET_LAYOUT } from "@/lib/takeoff/lab/contracts";
import { liveProbePath, readChatGptLiveProbe, type ChatGptLiveProbe } from "./chatgpt-live-probe.mts";
import { createLocalChatGptOwner } from "./chatgpt-server-support";
import { buildLabVectorPlanPdf } from "./lab-vector-plan-fixture";
import { labFictionalApiKey } from "./lab-fictional-key";
import { localRuntimeEnvironment } from "../../../scripts/tester-army/local-runtime-build.mjs";
import { showLeftColumns } from "../shell-columns-support";

// Each ChatGPT journey file owns a server, account, ephemeral port and artifacts directory. The server runs the MergeOne
// local production build of scripts/tester-army/local-runtime-build.mjs.
// The neverTogether group in scripts/tester-army/army-shards.json keeps these files on separate runners: every server
// runs MergeOne local's workers, which would claim another file's queued analyses from the same database.

export { liveProbePath, type ChatGptLiveProbe };

/** The fictional layered plan of the takeoff lab dataset each server reads (VEC01). */
export const LAB_VECTOR_DOCUMENT = "fictif-plan-calques";

/** The fixture also logs a client that left a proxied request; the server absorbs it and keeps serving (TI-667). */
export const isAbsorbedClientAbort = (entry: Record<string, unknown>) => entry.provider === "process-diagnostic"
  && entry.kind === "uncaught" && entry.nodeCode === "ECONNRESET" && entry.messageKind === "aborted";

/** Opens the chatbox on its one conversation: inside an affaire, the affaire's, read from what is saved. */
export async function openProjectAssistant(screen: Screen) {
  const options = { timeout: 60_000 };
  // The rail holds the toggle: a work screen (the editor, the métrés page) starts with it folded from 64rem.
  await showLeftColumns(screen);
  await screen.getByTestId("assistant-toggle").click(options);
  const panel = screen.getByRole("region", "Assistant MergeOne", { exact: true });
  await expect(panel.getByTestId("assistant-input")).toBeVisible(options);
  return panel;
}

export type ChatGptLocalServer = {
  origin: string;
  recoverySecret: string;
  /** The owner account created for this server; its tenant belongs to this journey file alone. */
  email: string;
  liveProbe: ChatGptLiveProbe | null;
  transportLog: string;
  decisionsControl: string;
  labOutputDir: string;
  workspace: { id: string };
  /** The last 100 chunks the server wrote, OAuth codes redacted; the same array for the server's whole life. */
  diagnostics: readonly string[];
};

export async function localChatGptClient(email: string) {
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const login = await client.auth.signInWithPassword({ email, password: process.env.E2E_LOGIN_PASSWORD! });
  if (login.error) throw new Error("ChatGPT fixture login failed.");
  return { client, userId: login.data.user!.id };
}

/** The fixture can list extra models for intake transcription (INTOCR01) or material request photos (MRIA01). */
export async function writeDecisionsControl(decisionsControl: string,
  input: { triage?: Record<number, { status: number; code?: string }>;
    hold?: boolean; timeoutWriting?: boolean; holdPlanReading?: boolean; transcriptionModel?: boolean; holdTranscription?: boolean; holdClassification?: boolean; holdIntakeBrief?: boolean; holdIntakeLaunchClosure?: string; materialPhotoModels?: boolean }) {
  const temporary = `${decisionsControl}.tmp`;
  await writeFile(temporary, JSON.stringify({ hold: false, timeoutWriting: false, transcriptionModel: false, holdTranscription: false,
    holdClassification: false, ...input }));
  await rename(temporary, decisionsControl);
}

/** Writes the owner's temporary ChatGPT profile, which must not exist yet, and returns its private path. */
export async function writePlanFixture(email: string, liveProbe: ChatGptLiveProbe | null, unsetPreferences: boolean,
  connection?: { profileId: string; authorizationId: string }) {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  if (backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST) throw new Error("Owned local backend required.");
  const client = createClient(backend.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email, password: process.env.E2E_LOGIN_PASSWORD! });
  expect(login.error).toBeNull();
  const userId = login.data.user!.id;
  const membership = await client.from("tenant_memberships").select("tenant_id, tenants!inner(is_active)").eq("user_id", userId)
    .eq("tenants.is_active", true).order("is_default", { ascending: false }).order("created_at").limit(1).single();
  expect(membership.error).toBeNull();
  const tenantId = membership.data!.tenant_id;
  const key = createHash("sha256").update(JSON.stringify([userId, tenantId])).digest("hex");
  const directory = path.resolve(".private/chatgpt-local");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, `${key}.json`);
  const id = connection?.profileId ?? randomUUID();
  const model = unsetPreferences ? null : liveProbe?.model ?? "army-plan-model";
  await writeFile(file, JSON.stringify({ selectedId: id, profiles: [{ id, clientId: "army-fixture", issuer: "https://auth.openai.com",
    ...(connection ? { authorizationId: connection.authorizationId } : {}),
    subject: "army-fixture", email: "fixture@example.test", model,
    reasoningEffort: unsetPreferences ? null : liveProbe?.reasoningEffort ?? null, accessToken: liveProbe?.accessToken ?? "army-chatgpt-fixture",
    expiresAt: liveProbe?.expiresAt ?? Date.now() + 3_600_000, scopes: ["chatgpt.tokens.use.direct"] }] }), { mode: 0o600, flag: "wx" });
  return file;
}

/**
 * One journey file's server: `start` in its beforeAll, `stop` in its afterAll. Call it once per journey module: the
 * state lives in the returned object, so a module the runner imports again starts from nothing.
 */
export function chatGptLocalServer({ apiKeyFixture = false }: { apiKeyFixture?: boolean } = {}) {
  let localServer: ChildProcess | undefined;
  let localOrigin: string | undefined;
  let transportLog: string | undefined;
  const diagnostics: string[] = [];

  async function start(): Promise<ChatGptLocalServer> {
    // Use the campaign's disposable local backend, never ambient .env credentials.
    const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
    if (!["localhost", "127.0.0.1"].includes(backend.hostname)) throw new Error("Local backend required.");
    const liveProbe = await readChatGptLiveProbe(liveProbePath, 300_000);
    if (apiKeyFixture && liveProbe) throw new Error("The paid-request screens journey requires fictional transports only.");
    const reservation = createServer();
    await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.listen(0, "127.0.0.1", resolve); });
    const address = reservation.address();
    if (!address || typeof address === "string") throw new Error("Port reservation failed.");
    const port = address.port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    const origin = localOrigin = `http://127.0.0.1:${port}`;
    const recoverySecret = randomUUID();
    const email = (await createLocalChatGptOwner()).email;
    const workspace = { id: `chatgpt-${randomUUID()}` };
    const artifacts = path.resolve(".e2e/army/critical/artifacts", workspace.id);
    const log = transportLog = path.join(artifacts, "chatgpt-transport.jsonl");
    const decisionsControl = path.join(artifacts, "decisions-control.json");
    await mkdir(path.dirname(log), { recursive: true });
    await writeFile(log, "");
    await writeDecisionsControl(decisionsControl, {});
    const apiKeyControl = path.join(artifacts, "api-key-control.json");
    if (apiKeyFixture) {
      const key = labFictionalApiKey(process.env.E2E_LOGIN_PASSWORD!);
      await writeFile(apiKeyControl, JSON.stringify({ keySha256: createHash("sha256").update(key).digest("hex"), mode: "catalog-updated" }));
    }
    // The takeoff lab of VEC01: a fictional dataset of one layered plan, and an empty output, under this run's artifacts.
    const labDatasetDir = path.join(artifacts, "lab-dataset");
    const labOutputDir = path.join(artifacts, "lab-output");
    const labPdf = path.join(labDatasetDir, LAB_DATASET_LAYOUT.raw(LAB_VECTOR_DOCUMENT));
    await mkdir(path.dirname(labPdf), { recursive: true });
    await mkdir(labOutputDir, { recursive: true, mode: 0o700 });
    const labBytes = await buildLabVectorPlanPdf();
    await writeFile(labPdf, labBytes);
    await writeFile(path.join(labDatasetDir, LAB_DATASET_LAYOUT.manifest), JSON.stringify({ schema_version: 1, documents: [{
      id: LAB_VECTOR_DOCUMENT, file_type: "pdf", raw_status: "binary", raw_path: LAB_DATASET_LAYOUT.raw(LAB_VECTOR_DOCUMENT), file_size: labBytes.length,
      sha256: createHash("sha256").update(labBytes).digest("hex"), pages: 1, kind: "plan", role: "truth",
    }] }));
    const child = localServer = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: process.cwd(), env: { ...localRuntimeEnvironment(process.env),
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(path.resolve("e2e/army/local/chatgpt-provider-fixture.mjs")).href}${apiKeyFixture
          ? ` --import=${pathToFileURL(path.resolve("e2e/army/local/api-key-provider-fixture.mjs")).href}` : ""}`,
        ...(apiKeyFixture && { ARMY_API_KEY_CONTROL: apiKeyControl, MERGEONE_AI_PROFILE_ENCRYPTION_KEY: randomBytes(32).toString("base64") }),
        CRON_SECRET: recoverySecret, ARMY_CHATGPT_TRANSPORT_LOG: log, GEMINI_API_KEY: "army-disabled-provider-fixture", TAKEOFF_WORKER_SECRET: "army-worker-fixture",
        TAKEOFF_LAB_DATASET_DIR: labDatasetDir, TAKEOFF_LAB_OUTPUT_DIR: labOutputDir,
        // The assistant (ASSIST01) exists only where it is switched on, beside the linked ChatGPT plan.
        MERGEONE_ASSISTANT: "1",
        // The takeoff page's WebMCP tools (ASSIST09), beside the assistant's guided review of the gaps. On this server it
        // changes the takeoff page only: its tools are declared to a browser that offers WebMCP (none of the other journeys
        // installs it there). The assistant without WebMCP is checked by the takeoff layout's and TakeoffPageTools' tests.
        MERGEONE_WEBMCP: "1",
        // The CCTP card's suggestion (ASSIST08) and the page triage (TRI01) reach the same fictional Decisions provider,
        // never a real one; a takeoff's vector groups are classified by the fixture plan (MERGEONE_TAKEOFF_VECTOR_GROUPS_AI).
        ...(!liveProbe ? { MERGEONE_OPENAI_DECISIONS: "1", MERGEONE_TAKEOFF_DECISIONS: "1", MERGEONE_TAKEOFF_VECTOR_GROUPS_AI: "1",
          MERGEONE_ASSISTANT_CCTP_DECISIONS: "1",
          OPENAI_DECISIONS_API_KEY: "army-decisions-fixture", ARMY_DECISIONS_CONTROL: decisionsControl } : {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk) => {
      diagnostics.push(String(chunk).replace(/code=[^&\s]+/g, "code=[redacted]"));
      if (diagnostics.length > 100) diagnostics.shift();
    });
    await expect.poll(async () => {
      if (child.exitCode !== null) throw new Error("ChatGPT local server exited before readiness.");
      return fetch(`${origin}/favicon.ico`).then((response) => response.ok).catch(() => false);
    }, { timeout: 90_000 }).toBe(true);
    return { origin, recoverySecret, email, liveProbe, transportLog: log, decisionsControl, labOutputDir, workspace, diagnostics };
  }

  /** Stops the server, then removes the temporary ChatGPT profile a test left, if any, and keeps the server's timings. */
  async function stop(planFixture?: string) {
    const child = localServer;
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }
    if (planFixture) await rm(planFixture, { force: true });
    if (localOrigin && transportLog) {
      // Keep only readiness, crashes and non-sensitive dashboard/login timings.
      const timings = diagnostics.join("").split("\n").filter(line =>
        /(?:Ready in|FATAL ERROR|heap limit|allocation failed|SIGKILL|ENOMEM|out of memory|(?:GET|POST) \/(?:dashboard|login)(?:[/? ]))/.test(line))
        .map(line => line.replace(/(\/(?:dashboard|login)[^?\s]*)\?[^\s]*/g, "$1?[redacted]"));
      await mkdir(path.dirname(transportLog), { recursive: true });
      await writeFile(path.join(path.dirname(transportLog), `chatgpt-local-server-${new URL(localOrigin).port}.log`), timings.join("\n"));
    }
  }

  return { start, stop };
}
