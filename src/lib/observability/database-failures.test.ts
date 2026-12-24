import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";

import { signalFromNodeResponse } from "next/dist/server/web/spec-extension/adapters/next-request";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => undefined }) }));

import { createSourceReferenceDeadline } from "@/lib/estimates/source-reference-http";
import { answerRefusal } from "@/lib/http/action-refusal";
import { mapSupabaseError, toErrorResponse } from "@/lib/http/api-response";
import { getAccessiblePurchaseOrderOrNull } from "@/lib/purchase-orders/access";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

import { isDatabaseFailure } from "./database-failures";
import { ERROR_REPORTER_LOG_PREFIX, reportErrorAndWait } from "./error-reporter";

const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };
const SENTENCE = "Impossible de confirmer le brief affaire.";
const SECRET = "jean.martin@example.test";

const realFetch = globalThis.fetch;
const log = vi.spyOn(console, "error");
/** What the reporter would deliver: without a collector, it logs the event. */
const reports = () => log.mock.calls.filter(([prefix]) => prefix === ERROR_REPORTER_LOG_PREFIX).map(([, event]) => event);
const database = vi.fn<typeof fetch>();
/** What the hosting platform is asked to wait for: once done, everything to report is reported. */
const waitUntil = vi.fn<(task: Promise<unknown>) => void>();
const settled = () => Promise.all(waitUntil.mock.calls.map(([task]) => task));
const answers = (error: object, status = 400) => database.mockImplementation(async () => Response.json(error, { status }));

beforeEach(() => {
  log.mockReset().mockImplementation(() => undefined);
  database.mockReset();
  waitUntil.mockReset();
  vi.stubGlobal("fetch", database);
  vi.stubGlobal(Symbol.for("mergeone.repeated-reports") as never, undefined);
  vi.stubGlobal(Symbol.for("@next/request-context") as never, { get: () => ({ waitUntil }) });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://database.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const clients = [
  ["the member's client", () => createSupabaseServerClient()],
  ["the service client", async () => createServiceRoleClient()],
] as const;
/** A command, as an action sends it; the error is what the caller receives. */
const confirm = async (client: (typeof clients)[number][1] = clients[1][1]) =>
  (await (await client()).rpc("confirm_brief" as never, { p_email: SECRET } as never)).error!;

describe.each(clients)("a failure of the database, through %s", (_name, client) => {
  it("is reported once, and the member still reads the sentence of the action", async () => {
    answers(TIMEOUT, 500);
    const answer = await answerRefusal(async () => { throw mapSupabaseError(await confirm(client), SENTENCE); });
    expect(answer).toEqual({ ok: false, message: SENTENCE });
    await settled();
    expect(reports()).toEqual([expect.objectContaining({
      source: "database", name: "DatabaseFailure", message: "Database failure: POST rpc/confirm_brief",
      context: { call: "POST rpc/confirm_brief", sqlstate: "57014", status: 500 },
    })]);
  });

  it("does not report a refusal of ours", async () => {
    answers({ code: "P0001", message: "INTAKE_ANALYSIS_REQUIRED" });
    expect(await confirm(client)).toMatchObject({ code: "P0001", message: "INTAKE_ANALYSIS_REQUIRED" });
    await settled();
    expect(reports()).toEqual([]);
  });
});

describe("a failure of the database", () => {
  it("is reported when the caller drops the error, and a route's answer does not change", async () => {
    answers(TIMEOUT, 500);
    const response = toErrorResponse(mapSupabaseError(await confirm(), SENTENCE));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: { code: "BAD_REQUEST", message: SENTENCE, details: { code: "57014" } } });
    await createServiceRoleClient().from("estimate_projects").select("id");
    await settled();
    expect(reports()).toHaveLength(2);
  });

  it("names the function that is missing", async () => {
    const message = "Could not find the function public.confirm_brief(p_email) in the schema cache";
    answers({ code: "PGRST202", message }, 404);
    await confirm();
    await settled();
    expect(reports()[0].context).toMatchObject({ sqlstate: "PGRST202", missing: message });
  });

  it("is reported once when the connection is lost, though a read is tried again", async () => {
    vi.useFakeTimers();
    database.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    const read = createServiceRoleClient().from("estimate_projects").select("id").eq("name", SECRET).then((result) => result);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect((await read).error?.message).toBe("TypeError: fetch failed");
    expect(database.mock.calls.length).toBeGreaterThan(1);
    expect(reports().map((report) => report.context)).toEqual([{ call: "GET estimate_projects", cause: "ECONNREFUSED" }]);
  });

  it("is reported when a gateway answers in its place, or to a count that has no body", async () => {
    database.mockImplementation(async () => new Response("<html>", { status: 502 }));
    await confirm();
    database.mockImplementation(async () => new Response(null, { status: 500 }));
    await createServiceRoleClient().from("estimate_projects").select("id", { head: true, count: "exact" });
    await settled();
    expect(reports().map((report) => report.context.call)).toEqual(["POST rpc/confirm_brief", "HEAD estimate_projects"]);
  });

  it("never carries a value of a row, a filter or an argument", async () => {
    const quoting = { code: "22P02", message: `invalid input syntax for type uuid: "${SECRET}"`, details: `Failing row contains (${SECRET})`, hint: SECRET };
    answers(quoting);
    const error = await confirm();
    await createServiceRoleClient().from("estimate_projects").select("id").eq("name", SECRET);
    // The same error, thrown as it came up to Next.
    await reportErrorAndWait({ error, source: "fixture" });
    await reportErrorAndWait({ error: Object.assign(new Error(quoting.message), quoting), source: "fixture" });
    await settled();
    expect(reports()).toHaveLength(4);
    expect(JSON.stringify(reports())).not.toContain(SECRET);
    expect(reports().filter((report) => report.source === "fixture").map((report) => report.message))
      .toEqual(["Database error (22P02)", "Database error (22P02)"]);
  });

  it("goes out once a minute while screens read again, and says how many were held back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const during = async (calls: number) => { for (let call = 0; call < calls; call += 1) await confirm(); await settled(); };
    answers(TIMEOUT, 500);
    await during(4);
    expect(reports()).toHaveLength(1);
    // Another failure of the same call, then the same failure of another call: neither waits.
    answers({ code: "42883", message: "function public.confirm_brief(text) does not exist" }, 404);
    await during(1);
    answers(TIMEOUT, 500);
    await createServiceRoleClient().rpc("other_call" as never);
    await settled();
    expect(reports()).toHaveLength(3);
    vi.advanceTimersByTime(60_000);
    await during(2);
    vi.useRealTimers();
    expect(reports()).toHaveLength(4);
    expect(reports()[0].context).not.toHaveProperty("held_back");
    expect(reports()[3].context).toMatchObject({ call: "POST rpc/confirm_brief", sqlstate: "57014", held_back: 3 });
  });

  it("keeps the hosted function alive until the report is sent", async () => {
    answers(TIMEOUT, 500);
    await confirm();
    expect(waitUntil).toHaveBeenCalledExactlyOnceWith(expect.any(Promise));
    await settled();
    expect(reports()).toHaveLength(1);
  });

  it("is not a person who leaves while a route reads, unlike a deadline", async () => {
    // A database that never answers, and the signal Next gives a route: it aborts when the client closes the answer.
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    database.mockImplementation((_input, init) => realFetch(`http://127.0.0.1:${(silent.address() as AddressInfo).port}`, init));
    const read = async (signal: AbortSignal) => await createServiceRoleClient().from("estimate_projects").select("id").abortSignal(signal);
    const response = new PassThrough();
    const signal = signalFromNodeResponse(response as never);
    const reading = read(signal);
    await vi.waitFor(() => expect(database).toHaveBeenCalled());
    response.destroy();
    expect((await reading).error).not.toBeNull();
    // What the route does next: it stops, and answers nobody.
    try { signal.throwIfAborted(); } catch (error) { toErrorResponse(error); }
    expect(signal.aborted).toBe(true);
    await settled();
    expect(reports()).toEqual([]);
    // Nor a review that ended before its time, and stops what it was still reading.
    const review = createSourceReferenceDeadline(new Request("http://app.test"), 60_000);
    const left = read(review.signal);
    review.dispose();
    await left;
    await settled();
    expect(reports()).toEqual([]);

    for (const deadline of [AbortSignal.timeout(1), createSourceReferenceDeadline(new Request("http://app.test"), 1).signal]) {
      vi.stubGlobal(Symbol.for("mergeone.repeated-reports") as never, undefined);
      log.mockClear();
      await read(deadline);
      await settled();
      expect(reports().map((report) => report.context)).toEqual([{ call: "GET estimate_projects", cause: "TimeoutError" }]);
    }
    silent.closeAllConnections();
    silent.close();
  });

  it("is a missing grant for a member, not a request that is signed out", async () => {
    const message = "permission denied for table estimate_projects";
    answers({ code: "42501", message }, 401);
    await confirm();
    await settled();
    expect(reports()).toEqual([]);
    answers({ code: "42501", message }, 403);
    await confirm();
    await settled();
    expect(reports().map((report) => report.context)).toEqual([{ call: "POST rpc/confirm_brief", sqlstate: "42501", status: 403 }]);
  });

  it("is not an address that names no order: nothing is asked of the database", async () => {
    expect(await getAccessiblePurchaseOrderOrNull(createServiceRoleClient(), "not-an-order", "id")).toBeNull();
    expect(database).not.toHaveBeenCalled();
  });

  it("is not a rendering Next stopped, nor a request aborted by its caller", async () => {
    database.mockRejectedValueOnce(new DOMException("This operation was aborted", "AbortError"));
    await confirm();
    database.mockRejectedValueOnce(Object.assign(new Error("Dynamic server usage"), { digest: "DYNAMIC_SERVER_USAGE" }));
    await confirm();
    await settled();
    expect(reports()).toEqual([]);
  });
});

describe("the difference between a refusal and a failure", () => {
  it.each([
    ["an invalid argument", "22023", "Liste de lots invalide."],
    ["a state that does not allow it", "55000", "PURCHASE_ORDER_NOT_SENT"],
    ["a constraint", "23514", 'new row for relation "x" violates check constraint "y"'],
    ["a duplicate", "23505", "duplicate key value violates unique constraint"],
    ["a right", "42501", "new row violates row-level security policy"],
    ["a right of ours", "42501", "TAKEOFF_JOB_ADMISSION_RPC_REQUIRED"],
    ["a page past the end of a list", "PGRST103", "Requested range not satisfiable"],
    ["a missing row", "PGRST116", "JSON object requested, multiple (or no) rows returned"],
    ["two writes that crossed", "40P01", "deadlock detected"],
    ["a refusal named by its function", "ESTIMATE_DRAFT_BUSY", "Ce brouillon est utilisé."],
    ["a conflict answered through PostgREST", "PT409", "ESTIMATE_BATCH_STALE"],
    ["an ended session", "PGRST303", "JWT expired"],
  ])("refusal: %s", (_name, code, message) => { expect(isDatabaseFailure({ code, message })).toBe(false); });

  it.each([
    ["a missing function", "42883", "function public.confirm(uuid) does not exist"],
    ["a database switched to read-only", "25006", "cannot execute UPDATE in a read-only transaction"],
    ["a cached plan after a migration", "0A000", "cached plan must not change result type"],
    ["a value the code forgot", "23502", 'null value in column "x" violates not-null constraint'],
    ["a missing grant", "42501", "permission denied for function commit_estimate_batch"],
    ["an audit that could not be written", "P0001", "TAKEOFF_JOB_CREATION_AUDIT_FAILED"],
    ["a refused key", "", "Invalid API key"],
    ["a code nobody foresaw", "99999", "?"],
  ])("failure: %s", (_name, code, message) => { expect(isDatabaseFailure({ code, message })).toBe(true); });

  // A new code raised by a function is classified here, or the reporter would fill with refusals.
  it("covers every error our SQL functions raise", () => {
    const root = path.resolve("supabase/current/functions");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".sql"));
    const reported = new Set<string>();
    let raised = 0;
    for (const file of files) {
      const sql = readFileSync(path.join(root, file), "utf8").replace(/--.*$/gm, "");
      for (const [, kind, body] of sql.matchAll(/\braise\s+(exception|sqlstate)\b([^;]*);/gi)) {
        const code = /errcode\s*=\s*'([^']+)'/i.exec(body)?.[1]
          ?? (kind.toLowerCase() === "sqlstate" ? /^\s*'([^']+)'/.exec(body)?.[1] : /errcode/i.test(body) ? undefined : "P0001");
        // A few codes and messages are computed: read by hand, they are refusals of the kinds above.
        if (!code || code === "PGRST") continue;
        const message = /message\s*=\s*'((?:[^']|'')*)'/i.exec(body)?.[1] ?? /^\s*'((?:[^']|'')*)'/.exec(body)?.[1];
        if (!message || message.startsWith("%")) continue;
        raised += 1;
        if (isDatabaseFailure({ code, message })) reported.add(`${code} ${message}`);
      }
    }
    expect(raised).toBeGreaterThan(1_000);
    expect([...reported].sort()).toEqual([
      // Defects, not refusals a member can meet.
      "22023 invalid portal decision",
      "P0001 TAKEOFF_JOB_CREATION_AUDIT_FAILED",
      "XX000 ESTIMATE_ITEM_ORDER_WRITES_INCONSISTENT",
    ]);
  });
});
