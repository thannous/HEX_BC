import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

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
});

it.each(boundaries)("leaves to the server's log what is already reported or is no failure, answered by %s", async (_name, answer) => {
  const refused = { code: "57014", message: "canceling statement", details: null, hint: null };
  const errors = [refused, new Error("Lecture impossible.", { cause: refused }), internalError("Lecture impossible."),
    new DOMException("This operation was aborted", "AbortError")];
  for (const error of errors) await answer(error);
  expect(reports()).toEqual([]);
});

it("names the cause of an error, and keeps its full detail in the server's log, with or without a collector", async () => {
  const unreachable = () => Object.assign(new Error("download failed"), { name: "StorageUnknownError",
    originalError: new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND files.invalid"),
      { code: "ENOTFOUND", hostname: "files.invalid", request: { headers: { authorization: "secret" } } }) }) });
  toErrorResponse(unreachable());
  expect(reports()).toEqual([expect.objectContaining({ message: "download failed", cause: "TypeError > ENOTFOUND" })]);
  expect(JSON.stringify(reports())).not.toContain("files.invalid");

  log.mockClear();
  vi.stubGlobal(Symbol.for("mergeone.repeated-reports") as never, undefined);
  const collector = vi.fn<typeof fetch>(async () => new Response());
  vi.stubGlobal("fetch", collector);
  vi.stubEnv("ERROR_REPORTING_DSN", "http://collector.test/events");
  toErrorResponse(unreachable());
  await vi.waitFor(() => expect(collector).toHaveBeenCalledOnce());
  expect(JSON.parse(String(collector.mock.calls[0][1]?.body))).toMatchObject({ name: "StorageUnknownError", message: "Message withheld", cause: "TypeError > ENOTFOUND" });
  expect(JSON.stringify(log.mock.calls)).toContain('"hostname":"files.invalid"');
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
});

it("tells apart two failures that share a message by where they were thrown", () => {
  const thrownBy = (read: () => never) => { try { read(); } catch (error) { toErrorResponse(error); } };
  const quote = () => { throw new Error("Unexpected answer"); };
  const order = () => { throw new Error("Unexpected answer"); };
  for (const read of [quote, order, quote]) thrownBy(read);
  expect(reports()).toHaveLength(2);
});

it("tells apart two network failures by their reason or their route's kind, but not by their caller", async () => {
  // A service that hangs up, then one that is stopped.
  const service = createServer((request) => request.socket.destroy());
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  const failure = () => fetch(address).then(() => { throw new Error("The service answered"); }, (error: unknown) => error);
  const quote = async () => await failure();
  const order = async () => await failure();
  toErrorResponse(await quote());
  await new Promise((resolve) => service.close(resolve));
  toErrorResponse(await quote());
  toMembershipsErrorResponse(await quote());
  expect(reports().map((report) => [report.message, report.cause])).toEqual([
    ["fetch failed", "UND_ERR_SOCKET"], ["fetch failed", "ECONNREFUSED"], ["fetch failed", "ECONNREFUSED"]]);
  // Its stack has no frame, so nothing says that another function failed.
  toErrorResponse(await order());
  expect(reports()).toHaveLength(3);
});

it("never repeats what a request's body holds when it is not JSON", async () => {
  const bodies = ['{"tel":+33612345678}', 'jean.martin@example.test', '{"nom":"Jean\n    at Martin (x:1:1)"}', '{"a":'];
  for (const body of bodies) {
    const error = await new Request("http://app.test", { method: "POST", body }).json().catch((reason: unknown) => reason);
    toErrorResponse(error);
    reportError({ error, source: "fixture" });
  }
  expect(reports().filter((report) => report.source === "fixture").map((report) => report.message)).toEqual(bodies.map(() => "Invalid JSON"));
  expect(JSON.stringify(reports())).not.toMatch(/336|jean|martin/i);
  // One failure, whatever the bodies say.
  expect(reports().filter((report) => report.source === "unexpected")).toHaveLength(1);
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
