import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { forbidden, internalError, toErrorResponse } from "@/lib/http/api-response";
import { toErrorResponse as toMembershipsErrorResponse } from "@/lib/memberships/errors";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";

import { ERROR_REPORTER_LOG_PREFIX, reportError } from "./error-reporter";
import { reportRepeatedError } from "./repeated-reports";

const log = vi.spyOn(console, "error");
const reports = () => log.mock.calls.filter(([prefix]) => prefix === ERROR_REPORTER_LOG_PREFIX).map(([, event]) => event);
beforeEach(() => {
  log.mockReset().mockImplementation(() => undefined);
  vi.stubEnv("ERROR_REPORTING_DSN", "");
  vi.stubEnv("SENTRY_DSN", "");
  vi.stubGlobal(Symbol.for("mergeone.repeated-reports") as never, undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** Each way a request answers an error itself; none throws it up to Next. */
const boundaries = [
  ["a route", async (error: unknown) => { expect(toErrorResponse(error).status).toBe(500); }],
  ["a takeoff action", async (error: unknown) => {
    expect(await runSafeTakeoffAction(async () => { throw error; }, "Impossible de lire le métré.")).toMatchObject({
      ok: false, error: { status: 503, message: "Impossible de lire le métré." } });
  }],
] as const;

it.each(boundaries)("reports once an error nobody foresaw, answered by %s", async (_name, answer) => {
  await answer(new TypeError("x is undefined"));
  expect(reports()).toEqual([expect.objectContaining({ source: "unexpected", name: "TypeError", message: "x is undefined" })]);
  // The former line of the console would say it a second time.
  expect(log).toHaveBeenCalledOnce();
});

it.each(boundaries)("leaves to the server's log what is already reported or is no failure, answered by %s", async (_name, answer) => {
  const refused = { code: "57014", message: "canceling statement", details: null, hint: null };
  const errors = [refused, new Error("Lecture impossible.", { cause: refused }), internalError("Lecture impossible."),
    new DOMException("This operation was aborted", "AbortError")];
  for (const error of errors) await answer(error);
  expect(reports()).toEqual([]);
});

it("does not report a refusal that crosses a route which knows other errors", () => {
  toMembershipsErrorResponse(forbidden("Accès refusé."));
  expect(reports()).toEqual([]);
  expect(log).toHaveBeenCalledOnce();
});

it("never holds back a report made on purpose", () => {
  for (let call = 0; call < 3; call += 1) reportError({ error: new Error("same"), source: "takeoff.async-worker" });
  expect(reports()).toHaveLength(3);
});

it("forgets the oldest failure rather than grow", () => {
  const send = (key: string) => void reportRepeatedError(key, { error: new Error(key), source: "fixture" });
  for (let index = 0; index <= 200; index += 1) send(`failure ${index}`);
  expect(reports()).toHaveLength(201);
  send("failure 200");
  expect(reports()).toHaveLength(201);
  send("failure 0");
  expect(reports()).toHaveLength(202);
});
