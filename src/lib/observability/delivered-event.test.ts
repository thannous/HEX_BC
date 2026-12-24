import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/http/api-error";

import { reportErrorAndWait, type ReportErrorInput } from "./error-reporter";

const PRIVATE = /Jean|Martin|12.345|Dupont/;
const log = vi.spyOn(console, "error");
const collector = vi.fn<typeof fetch>(async () => new Response());
beforeEach(() => {
  log.mockReset().mockImplementation(() => undefined);
  collector.mockClear();
  vi.stubGlobal("fetch", collector);
  vi.stubEnv("ERROR_REPORTING_DSN", "http://collector.test/events");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function delivered(input: Partial<ReportErrorInput>) {
  await reportErrorAndWait({ error: new Error(), source: "fixture", ...input });
  return JSON.parse(String(collector.mock.lastCall?.[1]?.body)) as Record<string, unknown>;
}

it.each([
  ["a sentence of ours", new Error("Le client Jean Martin doit 12 345,67 €"), "Message withheld", undefined],
  ["our own error, by its code", new ApiError({ status: 409, code: "VERSION_CONFLICT", message: "Le devis Dupont a changé." }), "Message withheld", "VERSION_CONFLICT"],
  ["a failure of ours named in capitals", new Error("ESTIMATE_V3_ENGINE_INVARIANT_BROKEN: Dupont"), "ESTIMATE_V3_ENGINE_INVARIANT_BROKEN", undefined],
  ["a key read in nothing", new TypeError("Cannot read properties of undefined (reading 'Martin')"), "Cannot read properties of undefined", undefined],
  ["a missing file", Object.assign(new Error("ENOENT: no such file or directory, open '/tmp/Jean Martin.pdf'"), { code: "ENOENT" }), "ENOENT: no such file or directory, open", "ENOENT"],
  ["the network", new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) }), "fetch failed", "ECONNREFUSED"],
  ["a cause whose name is no class", new Error("Lecture", { cause: Object.assign(new Error("x"), { name: "Martin" }) }), "Message withheld", undefined],
  // A page that throws a database error as it came: Next makes it an Error of that object.
  ["a database error thrown by a page", new Error(JSON.stringify({ code: "22P02", message: 'invalid input syntax for type uuid: "Jean"', details: "Martin", hint: null })), "Database error (22P02)", undefined],
  ["a refused value", Object.assign(new Error("[]"), { name: "ZodError", issues: [{ code: "invalid_type", path: ["Martin"] }] }), "Validation failed (invalid_type)", undefined],
])("sends the fixed words and the code of %s", async (_name, error, message, cause) => {
  const event = await delivered({ error });
  expect(event.message).toBe(message);
  expect(event.cause?.toString().split(" > ").at(-1)).toBe(cause);
  expect(event.stack).toContain("delivered-event.test.ts");
  expect(JSON.stringify(event)).not.toMatch(PRIVATE);
});

it("leaves the message whole in the server's log, under the same time", async () => {
  const event = await delivered({ error: new Error("Jean Martin") });
  expect(log).toHaveBeenCalledExactlyOnceWith("[error-reporter]", "message withheld from the report",
    expect.objectContaining({ message: "Jean Martin", timestamp: event.timestamp }));
});

it("sends the fields of a context it knows, in the form they have", async () => {
  const context = {
    routePath: "/portal/[token]", call: "POST rpc/confirm_brief", sqlstate: "57014", status: 500,
    missing: 'relation "public.sites" does not exist', job_id: "6f1f0c0e-9b1c-4c55-8d3e-2f6b0a1c9d10",
  };
  expect((await delivered({ context })).context).toEqual(context);
  const event = await delivered({
    context: { set_id: "Plan Dupont", client: "Jean Martin" } as never, error: Object.assign(new Error("Jean"), { status: 429 }) });
  expect(event.context).toEqual({ set_id: "withheld", error_status: 429 });
  expect(JSON.stringify(event)).not.toMatch(PRIVATE);
});

it("sends the frames of code only, from the application's folder", async () => {
  const error = new Error("Jean");
  error.stack = `Error: Dupont\n    at Martin (https://app.test/portal/TOKEN:1:2)\n    at async read (${process.cwd()}/.next/server/a.js:1:2)\n    at /home/dupont/app/node_modules/next/b.js:3:4\n    at node:internal/c:5:6`;
  expect((await delivered({ error })).stack).toBe(
    "Error: Message withheld\n    at async read (.next/server/a.js:1:2)\n    at node_modules/next/b.js:3:4\n    at node:internal/c:5:6");
});
