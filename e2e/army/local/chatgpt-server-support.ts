import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { pathToFileURL } from "node:url";
import { createServerClient } from "@supabase/ssr";

/** Each realm owns its account; parallel fixtures must never share its private profile. */
export async function createLocalChatGptOwner() {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const database = new URL(process.env.E2E_ARMY_LOCAL_DB_URL!);
  if (!["localhost", "127.0.0.1"].includes(backend.hostname) || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST ||
      !["localhost", "127.0.0.1"].includes(database.hostname)) throw new Error("Owned local ChatGPT backend required.");
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const client = createClient(backend.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, options);
  const email = `army-chatgpt-${randomUUID()}@example.test`;
  // Reuse the campaign password so the SDK's registered secret redactor covers it.
  const { data, error } = await client.auth.signUp({ email, password: process.env.E2E_LOGIN_PASSWORD! });
  if (error || !data.session || !data.user) throw new Error("Could not create the owned ChatGPT fixture account.");
  const member = await client.from("tenant_memberships").select("tenant_id,role").eq("user_id", data.user.id).single();
  if (member.error || !member.data || member.data.role !== "admin") throw new Error("The ChatGPT fixture must own exactly one tenant.");
  const service = createClient(backend.origin, process.env.SUPABASE_SERVICE_ROLE_KEY!, options);
  const tenant = await service.from("tenants").update({ name: `ARMY ChatGPT ${data.user.id}` })
    .eq("id", member.data.tenant_id).eq("created_by", data.user.id).select("id").single();
  if (tenant.error || !tenant.data) throw new Error("Could not name the owned ARMY ChatGPT tenant.");
  return { client, email, userId: data.user.id };
}

/**
 * One second of the runner and of a development server's processes, from Linux /proc. Memory in MB; the stall
 * fields are the milliseconds, since the previous sample, during which tasks waited for memory, the processor or
 * the disk (pressure stall information: "some" for at least one task, "full" for all of them at once), null on the
 * first sample or where the kernel publishes no pressure.
 */
type ResourceSample = {
  at: string; availableMb: number; swapUsedMb: number;
  memorySomeMs: number | null; memoryFullMs: number | null; cpuSomeMs: number | null; ioFullMs: number | null;
  /** The server is the largest process of the tree; the workers are Next's jest-worker children. */
  serverRssMb: number; workers: number; workersRssMb: number; otherRssMb: number;
};

const readProc = (file: string) => readFile(file, "utf8").catch(() => "");
const procKb = (status: string, key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(status)?.[1] ?? 0);
const stallUs = (pressure: string, kind: "some" | "full") => {
  const total = new RegExp(`^${kind} .*total=(\\d+)`, "m").exec(pressure)?.[1];
  return total === undefined ? null : Number(total);
};

/** Samples the runner and the process tree under `rootPid` once a second, where `proc` exists (Linux); elsewhere none. */
export function watchResources(rootPid: number, proc = "/proc") {
  const samples: ResourceSample[] = [];
  let previous: Array<number | null> | null = null;
  let reading = false;
  const sample = async () => {
    if (reading) return;
    reading = true;
    try {
      const [meminfo, memory, cpu, io, names] = await Promise.all([readProc(`${proc}/meminfo`), readProc(`${proc}/pressure/memory`),
        readProc(`${proc}/pressure/cpu`), readProc(`${proc}/pressure/io`), readdir(proc).catch(() => [] as string[])]);
      if (!meminfo) return;
      const children = new Map<number, number[]>();
      await Promise.all(names.filter(name => /^\d+$/.test(name)).map(async name => {
        const stat = await readProc(`${proc}/${name}/stat`);
        // The command name may hold spaces and parentheses; the fields after the last ")" are fixed: state, ppid.
        const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        if (Number.isInteger(ppid)) children.set(ppid, [...children.get(ppid) ?? [], Number(name)]);
      }));
      const tree: number[] = [];
      for (const queue = [rootPid]; queue.length;) {
        const pid = queue.shift()!;
        tree.push(pid);
        queue.push(...children.get(pid) ?? []);
      }
      const processes = await Promise.all(tree.map(async pid => {
        const [status, command] = await Promise.all([readProc(`${proc}/${pid}/status`), readProc(`${proc}/${pid}/cmdline`)]);
        return { rssMb: procKb(status, "VmRSS") / 1024, worker: command.includes("jest-worker/processChild") };
      }));
      const totals = [stallUs(memory, "some"), stallUs(memory, "full"), stallUs(cpu, "some"), stallUs(io, "full")];
      const stalled = totals.map((total, index) => {
        const before = previous?.[index];
        return total === null || before === null || before === undefined ? null : Math.round((total - before) / 1000);
      });
      previous = totals;
      const workers = processes.filter(entry => entry.worker);
      const server = Math.max(0, ...processes.filter(entry => !entry.worker).map(entry => entry.rssMb));
      const sum = (entries: typeof processes) => entries.reduce((total, entry) => total + entry.rssMb, 0);
      samples.push({ at: new Date().toISOString(), availableMb: Math.round(procKb(meminfo, "MemAvailable") / 1024),
        swapUsedMb: Math.round((procKb(meminfo, "SwapTotal") - procKb(meminfo, "SwapFree")) / 1024),
        memorySomeMs: stalled[0], memoryFullMs: stalled[1], cpuSomeMs: stalled[2], ioFullMs: stalled[3],
        serverRssMb: Math.round(server), workers: workers.length, workersRssMb: Math.round(sum(workers)),
        otherRssMb: Math.round(sum(processes.filter(entry => !entry.worker)) - server) });
    } finally {
      reading = false;
    }
  };
  const timer = setInterval(() => void sample(), 1000);
  timer.unref();
  return { samples, stop: () => clearInterval(timer) };
}

/** Next development servers also need separate output and TypeScript files. */
export async function prepareChatGptServerWorkspace() {
  const id = `chatgpt-${randomUUID()}`;
  const distDir = path.resolve(`.build/tester-army/next-${id}`);
  const tsconfig = path.resolve(`.build/tester-army/tsconfig-${id}.json`);
  await mkdir(path.dirname(tsconfig), { recursive: true });
  await writeFile(tsconfig, JSON.stringify({ extends: "../../tsconfig.json", compilerOptions: { paths: { "@/*": ["../../src/*"] } },
    include: ["../../next-env.d.ts", "../../src/**/*.ts", "../../src/**/*.tsx", `next-${id}/types/**/*.ts`, `next-${id}/dev/types/**/*.ts`],
    exclude: ["../../node_modules", "../../src/**/*.test.ts", "../../src/**/*.test.tsx"] }), { flag: "wx" });
  let watcher: ReturnType<typeof watchResources> | undefined;
  const memoryLog = path.resolve(`.build/tester-army/memory-${id}.jsonl`);
  return { id, environment: { E2E_ARMY: "1", E2E_ARMY_DEV_SERVER_ID: id, ARMY_DEV_SERVER_MEMORY_LOG: memoryLog },
    /** For the server's NODE_OPTIONS: the sampler of its heap and of the memory outside it (`heap` of the resources). */
    memoryImport: `--import=${pathToFileURL(path.resolve("e2e/army/local/dev-server-memory-fixture.mjs")).href}`,
    assertReady: () => access(distDir),
    /** Samples the machine and the server's processes until cleanup (`resources` of `${id}-resources.json`). */
    watch: (serverPid: number) => { watcher ??= watchResources(serverPid); },
    cleanup: async () => {
      watcher?.stop();
      // Preserve only numeric resource metadata, never traced URLs or OAuth parameters.
      const memory: Array<{ event: string; values: Record<string, string> }> = [];
      // Next's own sample at each request it answers: [epoch ms, rss MB, heap used MB].
      const requests: Array<[number, number, number]> = [];
      for (const file of [path.join(distDir, "dev/trace"), path.join(distDir, "trace")]) {
        const content = await readFile(file, "utf8").catch(() => "");
        for (const line of content.split("\n")) {
          let events;
          try { events = JSON.parse(line); } catch { continue; }
          if (!Array.isArray(events)) continue;
          for (const event of events) {
            if (event.name === "memory-usage" && Number.isFinite(event.startTime)) {
              const megabytes = (key: string) => Math.round(Number(event.tags?.[key]) / 1048576);
              requests.push([event.startTime, megabytes("memory.rss"), megabytes("memory.heapUsed")]);
            }
            if (!["start-dev-server", "server-restart-close-to-memory-threshold"].includes(event.name)) continue;
            const values = Object.fromEntries(Object.entries(event.tags ?? {}).filter(([key, value]) =>
              key.startsWith("memory.") && /^\d+$/.test(String(value))).map(([key, value]) => [key, String(value)]));
            memory.push({ event: event.name, values });
          }
        }
      }
      // The server's own samples every 2 s (dev-server-memory-fixture.mjs): [epoch ms, rss, heap total, heap used,
      // external, array buffers], MiB.
      const heap = (await readFile(memoryLog, "utf8").catch(() => "")).split("\n").flatMap(line => {
        try {
          const { at, rss, heapTotal, heapUsed, external, arrayBuffers } = JSON.parse(line);
          return [[at, rss, heapTotal, heapUsed, external, arrayBuffers].map(Number)];
        } catch {
          return [];
        }
      });
      const artifacts = path.resolve(".e2e/army/critical/artifacts");
      await mkdir(artifacts, { recursive: true });
      await writeFile(path.join(artifacts, `${id}-resources.json`), JSON.stringify({ events: memory,
        requests: requests.sort((left, right) => left[0] - right[0]), heap, resources: watcher?.samples ?? [] }));
      await rm(distDir, { recursive: true, force: true });
      await rm(tsconfig, { force: true });
      await rm(memoryLog, { force: true });
    } };
}

/**
 * The compile waves of a ChatGPT development server. "profile" and "journeys" are the readiness of a server: the real
 * protected pages and the callback's missing-state rejection, before UI assertions. The "takeoff" waves are every
 * other page and API route the ChatGPT local journeys use, so that no test waits for a compile.
 * "intake" warms the affaire's intake desk in each of the three chatgpt-local-intake-* journey files.
 * "intake-dpgf" is only needed by the dossier spreadsheet import journey.
 * "takeoff-activity" warms the browser reads that start when the decisions journeys and LOCAL07 open the activity center.
 * "takeoff-launch-panel" warms the dashboard's deferred poll and the dev error bundle before LOCAL01.
 * "takeoff-item-detail" warms the reads of an item's detail opened from the takeoff page (ASSIST09).
 */
export type ChatGptCompileWave = "profile" | "journeys" | "intake" | "intake-dpgf" | "takeoff-activity" | "takeoff-launch-panel"
  | "takeoff-item-detail" | "material-request-original" | (typeof TAKEOFF_JOURNEY_WAVES)[number];

/**
 * In the order Next compiles them when they are asked together (run 43073132489): the pages with the estimate
 * routes, then the job routes, then the review page with the reads it makes on load. One wave a hook: see
 * compileChatGptRoutes.
 */
export const TAKEOFF_JOURNEY_WAVES = ["takeoff-editor", "takeoff-jobs", "takeoff-review"] as const;

type CompileRequest = { path: string; method?: "OPTIONS"; anonymous?: boolean; expected: number[] };

/**
 * Whether a compile-wave request needs a signed-in Supabase session cookie.
 * Anonymous requests and OPTIONS probes on `/api/...` routes bypass session cookies:
 * `src/proxy.ts` skips Auth claims verification when no cookies are sent and only redirects
 * `/dashboard...`, while Next answers `/api/...` OPTIONS from compiled exports (204 Allow)
 * without running any handler.
 */
export function compileRequestNeedsAuth(request: CompileRequest): boolean {
  return !request.anonymous && !(request.method === "OPTIONS" && request.path.startsWith("/api/"));
}

/** Readiness requests already verified on this server. Each origin has its own compiler and fixtures. */
const warmedCompileRoutes = new Map<string, Set<string>>();

/** Clears tracked warmed routes (all origins, or a specific origin). */
export function clearWarmedChatGptRoutes(origin?: string) {
  if (origin === undefined) {
    warmedCompileRoutes.clear();
    return;
  }
  warmedCompileRoutes.delete(new URL(origin).origin);
}

export function chatGptCompileRequests(wave: ChatGptCompileWave): CompileRequest[] {
  const absent = "00000000-0000-4000-8000-000000000001";
  // GETs refuse through absent IDs and missing OAuth state. Next may start streaming a page before its missing
  // project, version or job calls notFound(): 200 or 404.
  const page = (path: string): CompileRequest => ({ path, expected: [200, 404] });
  // Next answers OPTIONS from the compiled module's exports (204, Allow), without running a handler.
  const route = (path: string): CompileRequest => ({ path, method: "OPTIONS", expected: [204] });
  const callback: CompileRequest = { path: "/auth/chatgpt/callback", expected: [302, 303, 307] };
  if (wave === "material-request-original") {
    const request = `/api/affaires/${absent}/material-requests/${absent}`;
    return [
      page(`/dashboard/affaires/${absent}/demandes-materiel/${absent}`),
      route("/api/material-request-technicians"), route("/api/consultation-message-templates"),
      ...["candidates", "supplier-proposals", "orders", "quotes", "files", "files/complete", `files/${absent}`]
        .map(suffix => route(`${request}/${suffix}`)),
    ];
  }
  if (wave === "profile") {
    return [{ path: "/dashboard", expected: [200] }, { path: "/dashboard/profile", expected: [200] }, callback];
  }
  if (wave === "takeoff-launch-panel") {
    // The launch dialog starts on the recap. An aborted page-contributions read made Next compile
    // /_error and refresh the page between saving the draft and dispatching the cadrage action (#636).
    // In webpack dev, requesting the Pages Router error bundle compiles both sides of /_error.
    return [
      route("/api/affaires/analysis-progress"),
      { path: "/_next/static/chunks/pages/_error.js", anonymous: true, expected: [200] },
    ];
  }
  if (wave === "journeys") {
    return [
      ...["/dashboard", "/dashboard/profile", "/dashboard/estimates/new", `/dashboard/estimates/${absent}/edit`]
        .map(path => ({ path, expected: [200] })),
      { path: `/api/estimates/${absent}`, expected: [404] },
      { path: `/api/estimates/${absent}/suggestion-learning`, expected: [200, 404] },
      route("/api/assistant/session/messages"),
      page(`/dashboard/affaires/${absent}/plans`), page(`/dashboard/affaires/${absent}/takeoff`), callback,
      ...[`/api/takeoff/plan-sets/${absent}/files`, `/api/takeoff/plan-sets/${absent}/files/reconcile`]
        .map(path => ({ path, expected: [400, 403, 404, 405] })),
    ];
  }
  // The entries the tests of chatgpt-local-takeoff.e2e.ts compiled in their own bodies (the compile-path spans of
  // this server's Next trace, the same 23 in two runs). There, a first use waited for its compile, and for any
  // compile already running, inside one 30 s action: in CI, V3C08's first item write took 17 to 22 s in green runs
  // and timed out at 30 s.
  if (wave === "takeoff-editor") {
    return [
      // A session would be redirected to the dashboard before the login page compiles.
      { path: "/login", anonymous: true, expected: [200] },
      ...[`/dashboard/affaires/${absent}`, `/dashboard/affaires/${absent}/takeoff`,
        `/dashboard/affaires/${absent}/plans`].map(page),
      ...["/api/feature-flags", "/api/estimates", "/api/estimates/templates",
        ...["draft-versions", "outliers", "gating", "lock", "items", "batch"].map(name => `/api/estimates/${absent}/${name}`),
      ].map(route),
    ];
  }
  if (wave === "intake") {
    // The routes a cold intake desk compiled in INTRETRY01's body, one after the other (local Next trace): the upload,
    // the dossier read, the plan reconciliation, then the preview and the transcription of the opened document. While
    // Next compiles, every request waits for it: in CI the first reclassification's server action had not reached the
    // database 15 s after its click (runs 45477586566 and 45480694457, among others).
    return [
      `/api/affaires/${absent}/intake`,
      `/api/affaires/${absent}/intake/files`,
      `/api/affaires/${absent}/intake/reconcile-plans`,
      `/api/affaires/${absent}/intake/files/${absent}/preview`,
      `/api/affaires/${absent}/intake/files/${absent}/transcription`,
    ].map(route);
  }
  if (wave === "intake-dpgf") {
    // Opening the import wizard fetches both routes before it can offer the launch button.
    // On a cold dev server their compiles hold the dossier download past the assertion budget.
    return [route("/api/imports"), route(`/api/affaires/${absent}/intake/files/${absent}`)];
  }
  if (wave === "takeoff-review") {
    // The review page of a job. Cold, it compiled in ASSIST02's body for 26.7 s (next.js 23.3 s), then the page's
    // first job read, behind the compile of its page-contributions route, passed the client's 10 s read limit
    // (TAKEOFF_REQUEST_TIMEOUT, « Le chargement prend trop de temps ») and the assistant toggle never appeared
    // (run 43413882933). Its versionId keeps the page past notFound(); the reads below are the ones it makes on load.
    return [page(`/dashboard/affaires/${absent}/takeoff/${absent}/review?versionId=${absent}`),
      ...["compare", "dpgf-compare", "review-context"].map(name => route(`/api/takeoff/jobs/${absent}/${name}`))];
  }
  if (wave === "takeoff-item-detail") {
    // The takeoff page and the item's detail ASSIST09 opens from the chatbox (local Next trace). The detail sends its
    // history, count marks, measure and plan reads together, and every one of them waits for any compile still running:
    // locally, the history route alone compiled for 1.8 s while the plan answered in 127 ms. In CI, where each compile
    // took 2.5 to 5.8 s, the compiles after the detail opened ended 10.4 and 10.6 s later, past the reads' 10 s limits
    // (READ_TIMEOUT_MS, item-detail-client.ts, for the plan; TAKEOFF_READ_REQUEST_TIMEOUT_MS, client-http.ts, for the
    // others), and the plan never appeared at 390 px (PR 887, both attempts). The detail
    // now reads its plan once more after such a failure, but that second read would still come 11 s or more into the
    // journey, and the marks and the measure are not read again on their own: compiled before the page opens, none waits.
    return [
      "/api/takeoff/activity-center/marker", "/api/takeoff/activity-center/analysis-settings",
      `/api/affaires/${absent}/takeoff/items/finds`,
      `/api/affaires/${absent}/takeoff/items/${absent}`,
      `/api/affaires/${absent}/takeoff/items/${absent}/history`,
      `/api/affaires/${absent}/takeoff/item-detail/plan`,
      `/api/affaires/${absent}/takeoff/count-marks`,
      `/api/affaires/${absent}/takeoff/items/measures/${absent}`,
      `/api/affaires/${absent}/takeoff/items/remeasure`,
      `/api/takeoff/jobs/${absent}/vector-plans/${absent}`,
      `/api/affaires/${absent}/takeoff/items/review`,
      "/api/assistant/session/messages",
    ].map(route);
  }
  if (wave === "takeoff-activity") {
    // ASSIST02 opens the preparation dialog over the activity center. Compiling its background reads can
    // queue the preparation action behind webpack before it can populate the dialog (run 45689030934; LOCAL07, #723).
    return ["/api/takeoff/activity-center/requests", `/api/affaires/${absent}/takeoff/items`].map(route);
  }
  return [`/api/affaires/${absent}/dpgf-source`, "/api/takeoff/plan-sets", "/api/takeoff/activity-center",
    "/api/takeoff/jobs", `/api/takeoff/jobs/${absent}`, `/api/takeoff/jobs/${absent}/resubmit`,
    // TI-682 lot D: the launch notice (« Vérifier et lancer ») and the review banner read the pages already in the
    // estimate. V3C08 opens the first just before its first item write: both compiles in one action timed out.
    "/api/takeoff/page-contributions", `/api/takeoff/jobs/${absent}/page-contributions`,
    "/api/internal/takeoff/process-job", "/api/google-drive/connection"].map(route);
}

/**
 * Compiles one wave of a ChatGPT development server and fails on any unexpected answer.
 *
 * Call each wave from a hook of its own. The runner gives every beforeAll the default test limit (90 s, e2e.config.ts)
 * and has no limit per hook: on a CI shard running its two workers, the "journeys" wave alone takes 50 to 60 s, and
 * the server start, that wave and the takeoff waves in one hook passed 90 s before any test ran (run 43075417216).
 */
export async function compileChatGptRoutes(origin: string, email: string, wave: ChatGptCompileWave) {
  const app = new URL(origin);
  if (app.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(app.hostname)) throw new Error("Local ChatGPT server required.");
  const warmed = warmedCompileRoutes.get(app.origin) ?? new Set<string>();
  const pending = chatGptCompileRequests(wave).filter(request => !warmed.has(`${request.method ?? "GET"} ${request.path}`));
  const needsAuth = pending.some(compileRequestNeedsAuth);
  const cookies = new Map<string, string>();
  const started = Date.now();
  const requests: Array<{ method: string; path: string; status: number | null; elapsedMs: number }> = [];
  const client = needsAuth
    ? createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        cookies: { getAll: () => [...cookies].map(([name, value]) => ({ name, value })),
          setAll: values => { for (const { name, value } of values) cookies.set(name, value); } },
      })
    : null;
  let signedIn = false;
  try {
    if (client) {
      const login = await client.auth.signInWithPassword({ email, password: process.env.E2E_LOGIN_PASSWORD! });
      if (login.error) throw new Error("ChatGPT readiness login failed.");
      signedIn = true;
    }
    // Under the 90 s of the hook, so that a slow compile fails here, by name and with its timings kept.
    const boundMs = 80_000;
    const signal = AbortSignal.timeout(boundMs);
    const compile = async (request: CompileRequest) => {
      const requestStarted = Date.now();
      const method = request.method ?? "GET";
      const key = `${method} ${request.path}`;
      let status: number | null = null;
      try {
        const response = await fetch(new URL(request.path, origin), { method, redirect: "manual", signal,
          headers: compileRequestNeedsAuth(request)
            ? { cookie: [...cookies].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("; ") }
            : {} });
        status = response.status;
        if (!request.expected.includes(response.status)) {
          throw new Error(`ChatGPT readiness failed for ${method} ${request.path}: ${response.status}.`);
        }
        if (request.path.endsWith("/suggestion-learning") && response.status === 200) {
          // Disabled learning returns its empty state before checking the version.
          const body = await response.json();
          if (body?.ok !== true || body.data?.config?.enabled !== false ||
              !Array.isArray(body.data?.proposals) || body.data.proposals.length !== 0) {
            throw new Error("ChatGPT readiness expected disabled suggestion learning.");
          }
        } else {
          await response.text();
        }
        if (!warmedCompileRoutes.has(app.origin)) {
          if (warmedCompileRoutes.size >= 64) warmedCompileRoutes.clear();
          warmedCompileRoutes.set(app.origin, warmed);
        }
        warmed.add(key);
      } catch (error) {
        // The bound rejects with a bare "The operation was aborted due to timeout": name the wave and the entry.
        if (signal.aborted && error === signal.reason) {
          throw new Error(`ChatGPT readiness wave ${wave} had no ${status === null ? "answer" : "complete answer"} for ${method} ${
            request.path} within ${boundMs / 1000} s.`, { cause: error });
        }
        throw error;
      } finally {
        requests.push({ method, path: request.path, status, elapsedMs: Date.now() - requestStarted });
      }
    };
    // Submit the wave's entries together: Next coalesces pending entries and serializes its Webpack compiler.
    // Barriers inside a wave create extra cold builds.
    for (const result of await Promise.allSettled(pending.map(compile))) {
      if (result.status === "rejected") throw result.reason;
    }
  } finally {
    try {
      const artifacts = path.resolve(".e2e/army/critical/artifacts");
      await mkdir(artifacts, { recursive: true });
      // Only constant refusal paths, response statuses and timings; no cookies or bodies.
      await writeFile(path.join(artifacts, `chatgpt-readiness-${app.port}-${wave}.json`),
        JSON.stringify({ wave, elapsedMs: Date.now() - started, requests }));
    } finally {
      if (client && signedIn) await client.auth.signOut({ scope: "local" });
    }
  }
}
