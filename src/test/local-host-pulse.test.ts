import { isDeepStrictEqual } from "node:util";

import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Database } from "@/types/database";

// A worker Mac's three loops against a recording PostgREST: what an idle Mac sends, how soon it sees new work, what it
// does without the pulse (a database before the migration) and how it keeps its activity signal during a long pass.
const HOST = "urn:uuid:5e0f0000-0000-4000-8000-000000000001";
const PAYMENT_HOST = "urn:uuid:5e0f0000-0000-8000-8000-000000000001";
const MINUTE = 60_000;

vi.mock("@/lib/ai/chatgpt-local-auth", () => ({ isLocalChatGptEnabled: () => true }));
vi.mock("@/lib/ai/chatgpt-local-store", () => ({ getChatGptHostId: async () => "urn:uuid:5e0f0000-0000-4000-8000-000000000001" }));
vi.mock("@/lib/supabase/service-role", () => ({ createOptionalServiceRoleClient: vi.fn(), createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/async-worker", () => ({ processTakeoffJobAttempt: vi.fn() }));

type Flags = { takeoff: boolean; launch: boolean; intake: boolean };
type Call = { at: number; name: string; args: Record<string, unknown>; ok: boolean };
type Answer = (name: string, args: Record<string, unknown>) => Response | Promise<Response>;

const MISSING = () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: null },
  { status: 404 });

/** A database with no work for this Mac, whose pulse answers `flags` (read at each call), or `pulse` when given. */
function database(flags: Flags, pulse?: () => Response | Promise<Response> | undefined): Answer {
  return (name) => {
    if (name === "local_takeoff_host_pulse") {
      return pulse?.() ?? Response.json([{ takeoff_due: flags.takeoff, launch_due: flags.launch, intake_due: flags.intake }]);
    }
    if (name === "takeoff_plan_dispatch_is_active") return Response.json(false);
    if (name === "takeoff_local_retry_floor" || name === "record_local_takeoff_host_activity"
      || name === "recover_takeoff_payment_jobs") return Response.json(null);
    return Response.json([]);
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const now = () => new Date(Date.now()).toISOString();

/**
 * What the worker may send this database, each with the arguments or the filters it must carry, read on the virtual
 * clock at the moment of the request: the RPCs by their body, the two table reads by their PostgREST query string
 * (table, host ids, statuses, outcome, due time, tenant activity, order and page size). Anything else is a defect of
 * the worker, not a request to answer.
 */
function expectedRequest(method: string, name: string, args: Record<string, unknown>): Record<string, unknown> | null {
  const moduleDefault = { p_module_default: false };
  if (method === "POST") {
    switch (name) {
      case "local_takeoff_host_pulse": return { p_host_id: HOST, p_payment_host_id: PAYMENT_HOST };
      case "record_local_takeoff_host_activity": return { p_host_id: HOST };
      case "recover_takeoff_payment_jobs": return { p_now: now(), p_host_id: PAYMENT_HOST };
      case "takeoff_plan_dispatch_is_active": case "takeoff_local_retry_floor": return {};
      case "dispatch_next_takeoff_host_job": return { p_host_id: HOST, ...moduleDefault };
      case "dispatch_next_takeoff_payment_job": return { p_host_id: PAYMENT_HOST, ...moduleDefault };
      case "claim_takeoff_launch_evaluations":
        // Both queues of this Mac, each with a fresh lease token.
        return [HOST, PAYMENT_HOST].includes(String(args.p_host_id)) && UUID.test(String(args.p_token))
          ? { p_host_id: args.p_host_id, p_token: args.p_token, p_limit: 5, ...moduleDefault } : { p_host_id: [HOST, PAYMENT_HOST] };
      default: return null;
    }
  }
  if (method !== "GET") return null;
  const cursor = typeof args.id === "string" && /^gt\./.test(args.id) ? { id: args.id } : {};
  switch (name) {
    // The former page of the retry loop, with no retry floor: this Mac's two queues, its open pending jobs and its due
    // retries under three attempts, of active tenants, five at a time in identifier order.
    case "takeoff_jobs": return {
      select: "id,tenant_id,status,created_at,launch_unit_key,tenants!inner(is_active)", "tenants.is_active": "eq.true",
      execution_provider: "eq.chatgpt_local", execution_host_id: `in.(${HOST},${PAYMENT_HOST})`, analysis_outcome: "is.null",
      or: `(status.eq.pending,and(status.eq.failed,retry_count.lt.3,next_retry_at.lte.${now()}))`,
      order: "id.asc", limit: "5", ...cursor,
    };
    // The paid lane of the intake loop: launches queued and due, or processing past their lease, twenty at a time.
    case "affaire_intake_uploads": return {
      select: "id,project_id,tenant_id,created_by", status: "in.(launch_queued,launch_processing)",
      or: `(and(status.eq.launch_queued,or(next_retry_at.is.null,next_retry_at.lte.${now()})),`
        + `and(status.eq.launch_processing,processing_lease_expires_at.lte.${now()}))`,
      order: "id.asc", limit: "20", launch_read_scans: "eq.true", created_by: "not.is.null", ...cursor,
    };
    default: return null;
  }
}

let startedAt = 0;
let unexpected: string[] = [];

async function boot(answer: Answer) {
  vi.resetModules();
  startedAt = Date.now();
  const calls: Call[] = [];
  const client = createClient<Database>("http://127.0.0.1:54321", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      const name = url.pathname.split("/").at(-1)!;
      const method = init?.method ?? "GET";
      const args = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : Object.fromEntries(url.searchParams);
      const call: Call = { at: Date.now() - startedAt, name, args, ok: false };
      calls.push(call);
      const wanted = expectedRequest(method, name, args);
      if (!wanted || !isDeepStrictEqual(args, wanted)) {
        unexpected.push(`${method} ${name} ${JSON.stringify(args)} (expected ${JSON.stringify(wanted)})`);
        return Response.json({ code: "PGRST100", message: "unexpected request", details: null, hint: null }, { status: 400 });
      }
      const response = await answer(name, args);
      call.ok = response.ok;
      return response;
    } },
  });
  const serviceRole = await import("@/lib/supabase/service-role");
  vi.mocked(serviceRole.createOptionalServiceRoleClient).mockReturnValue(client);
  vi.mocked(serviceRole.createServiceRoleClient).mockReturnValue(client);
  // Preload the dynamically imported launch worker before advancing the virtual clock.
  await import("@/lib/takeoff/launch-request-server");
  (await import("@/lib/workflows/intake-launch-recovery")).startLocalIntakeRecovery();
  (await import("@/lib/takeoff/local-retry-recovery")).startLocalTakeoffRetryRecovery();
  (await import("@/lib/takeoff/launch-request-consumer")).startLocalTakeoffLaunchConsumer();
  const between = (from: number, to: number) => calls.filter((call) => call.at >= from && call.at < to);
  const counts = (from: number, to: number) => between(from, to)
    .reduce<Record<string, number>>((all, call) => ({ ...all, [call.name]: (all[call.name] ?? 0) + 1 }), {});
  return { calls, between, counts };
}

/** Advance the virtual clock to `at` milliseconds after the boot. */
const advanceTo = (at: number) => vi.advanceTimersByTimeAsync(at - (Date.now() - startedAt));

beforeEach(() => {
  unexpected = [];
  vi.useFakeTimers();
  vi.stubEnv("E2E_ARMY_BLOCK_WORKERS", "0");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  // Every request the worker sent was one it should send, with the filters and arguments it should carry.
  expect(unexpected).toEqual([]);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("polls an idle Mac with its pulse and one safety pass of each loop every ten minutes", async () => {
  const backend = await boot(database({ takeoff: false, launch: false, intake: false }));
  await advanceTo(20 * MINUTE);
  const steady = {
    local_takeoff_host_pulse: 20,
    recover_takeoff_payment_jobs: 1, takeoff_plan_dispatch_is_active: 1, dispatch_next_takeoff_host_job: 1,
    dispatch_next_takeoff_payment_job: 1, takeoff_local_retry_floor: 1, takeoff_jobs: 1,
    claim_takeoff_launch_evaluations: 2, affaire_intake_uploads: 1,
  };
  // The first ten minutes include the sweep at start-up, the next ten are the steady state: 29 calls, under 3 a minute.
  expect(backend.counts(0, 10 * MINUTE)).toEqual(steady);
  expect(backend.counts(10 * MINUTE, 20 * MINUTE)).toEqual(steady);
  expect(backend.between(10 * MINUTE, 20 * MINUTE).length / 10).toBeLessThanOrEqual(3);
  const pulses = backend.calls.filter((call) => call.name === "local_takeoff_host_pulse");
  expect(new Set(pulses.map((call) => JSON.stringify(call.args)))).toEqual(
    new Set([JSON.stringify({ p_host_id: HOST, p_payment_host_id: PAYMENT_HOST })]));
  expect(backend.calls.filter((call) => call.name === "claim_takeoff_launch_evaluations").map((call) => call.args.p_host_id))
    .toEqual([HOST, PAYMENT_HOST, HOST, PAYMENT_HOST]);
});

it.each([
  { lane: "takeoff" as const, pass: "recover_takeoff_payment_jobs", callsPerPass: 1, cadence: 15_000 },
  { lane: "launch" as const, pass: "claim_takeoff_launch_evaluations", callsPerPass: 2, cadence: 60_000 },
  { lane: "intake" as const, pass: "affaire_intake_uploads", callsPerPass: 1, cadence: 60_000 },
])("wakes the $lane loop within 30 seconds of work appearing, then keeps its cadence", async ({ lane, pass, callsPerPass, cadence }) => {
  const flags = { takeoff: false, launch: false, intake: false };
  const backend = await boot(database(flags));
  // Just after a pulse, the worst moment for new work: the next pulse sees it 30 seconds later.
  await advanceTo(3 * MINUTE + 1);
  flags[lane] = true;
  const appearedAt = 3 * MINUTE + 1;
  await advanceTo(appearedAt + 30_000);
  const first = backend.calls.find((call) => call.name === pass && call.at >= appearedAt);
  expect(first?.at).toBeDefined();
  expect(first!.at - appearedAt).toBeLessThanOrEqual(30_000);
  await advanceTo(first!.at + 4 * MINUTE);
  expect(backend.counts(first!.at, first!.at + 4 * MINUTE)[pass]).toBe((4 * MINUTE / cadence) * callsPerPass);
});

it("keeps today's cadence and its own activity signal on a database without the pulse", async () => {
  const backend = await boot(database({ takeoff: false, launch: false, intake: false }, MISSING));
  await advanceTo(20 * MINUTE);
  // 40 passes of the retry loop (6 calls each), 10 of the consumer (2 claims each) and of the paid lane, the activity
  // signal about once a minute and one more look for the pulse: 282 calls, 28 a minute, as before the pulse.
  expect(backend.counts(10 * MINUTE, 20 * MINUTE)).toEqual({
    local_takeoff_host_pulse: 1, record_local_takeoff_host_activity: 11,
    recover_takeoff_payment_jobs: 40, takeoff_plan_dispatch_is_active: 40, dispatch_next_takeoff_host_job: 40,
    dispatch_next_takeoff_payment_job: 40, takeoff_local_retry_floor: 40, takeoff_jobs: 40,
    claim_takeoff_launch_evaluations: 20, affaire_intake_uploads: 10,
  });
  const signals = backend.calls.filter((call) => call.name === "record_local_takeoff_host_activity").map((call) => call.at);
  expect(signals[0]).toBeLessThanOrEqual(MINUTE);
  expect(Math.max(...signals.slice(1).map((at, index) => at - signals[index]))).toBeLessThanOrEqual(MINUTE);
});

it("records the Mac's activity at least once a minute while one analysis runs for twenty minutes", async () => {
  let pulseAvailable = true;
  const flags = { takeoff: true, launch: false, intake: false };
  const answer = database(flags, () => pulseAvailable ? undefined : MISSING());
  const backend = await boot((name, args) => name === "takeoff_jobs"
    ? Response.json([{ id: "5e0f0000-0000-4000-8000-000000000010", tenant_id: "5e0f0000-0000-4000-8000-000000000011",
      status: "failed", created_at: "2026-11-30T08:00:00Z", launch_unit_key: null }])
    : answer(name, args));
  const { processTakeoffJobAttempt } = await import("@/lib/takeoff/async-worker");
  vi.mocked(processTakeoffJobAttempt).mockImplementation(() => new Promise(() => {}));
  // Ten minutes with the pulse, then ten on a database without it, the analysis still running.
  await advanceTo(10 * MINUTE);
  pulseAvailable = false;
  await advanceTo(20 * MINUTE);
  expect(processTakeoffJobAttempt).toHaveBeenCalledTimes(1);
  expect(backend.calls.filter((call) => call.name === "recover_takeoff_payment_jobs")).toHaveLength(1);
  const signals = backend.calls.filter((call) => call.ok
    && (call.name === "local_takeoff_host_pulse" || call.name === "record_local_takeoff_host_activity"))
    .map((call) => call.at);
  expect(signals[0]).toBe(0);
  expect(signals.at(-1)).toBeGreaterThan(19 * MINUTE);
  expect(Math.max(...signals.slice(1).map((at, index) => at - signals[index]))).toBeLessThanOrEqual(MINUTE);
  // The hosted recovery reads the installation's own id: a sign under the payment alias leaves this Mac looking dead.
  const signed = backend.calls.filter((call) => call.name === "local_takeoff_host_pulse"
    || call.name === "record_local_takeoff_host_activity").map((call) => call.args.p_host_id);
  expect(new Set(signed)).toEqual(new Set([HOST]));
  expect(backend.calls.filter((call) => call.name === "record_local_takeoff_host_activity").length).toBeGreaterThan(5);
});

it("leaves a process whose workers are blocked with the launch consumer alone, and no sign of life", async () => {
  vi.stubEnv("E2E_ARMY_BLOCK_WORKERS", "1");
  const backend = await boot(database({ takeoff: true, launch: true, intake: true }));
  await advanceTo(10 * MINUTE);
  // As before the pulse: the consumer at its own cadence (first pass at 15 s, then every minute), nothing else.
  expect(backend.counts(0, 10 * MINUTE)).toEqual({ claim_takeoff_launch_evaluations: 20 });
});

it("falls back to each loop's cadence while the pulse hangs, keeps pulsing and signing", async () => {
  let hanging = false;
  // A database that stops answering the pulse (an unanswered call, deaf to its abort) and answers everything else.
  const backend = await boot(database({ takeoff: false, launch: false, intake: false },
    () => hanging ? new Promise<Response>(() => {}) : undefined));
  await advanceTo(3 * MINUTE + 1);
  hanging = true;
  await advanceTo(13 * MINUTE);
  const hungAt = 3.5 * MINUTE;
  // The pulse at 3 min 30 s hangs; 15 s later the loops are back at their own cadence (the takeoff loop's next tick).
  const fallback = backend.calls.find((call) => call.name === "recover_takeoff_payment_jobs" && call.at > hungAt);
  expect(fallback!.at - hungAt).toBeLessThanOrEqual(30_000);
  expect(backend.counts(4 * MINUTE, 13 * MINUTE).recover_takeoff_payment_jobs).toBe(36);
  // Later pulses still leave, backing off (60 s, then 120 s).
  expect(backend.calls.filter((call) => call.name === "local_takeoff_host_pulse" && call.at > hungAt).map((call) => call.at))
    .toEqual([4.75 * MINUTE, 7 * MINUTE, 9.25 * MINUTE, 11.5 * MINUTE].map((at) => at));
  // The sign of life goes on through the fallback, under this Mac's own id.
  const signals = backend.calls.filter((call) => call.ok
    && (call.name === "local_takeoff_host_pulse" || call.name === "record_local_takeoff_host_activity")).map((call) => call.at);
  expect(signals.at(-1)).toBeGreaterThan(12 * MINUTE);
  expect(Math.max(...signals.slice(1).map((at, index) => at - signals[index]))).toBeLessThanOrEqual(MINUTE);
});
