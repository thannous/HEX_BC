import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import GlobalError from "@/app/global-error";
import PortalError from "@/app/portal/[token]/error";
import { RouteError } from "@/components/layout/error-state";
import { getErrorReportingDsn } from "@/lib/observability/error-reporter";
import { screenErrorEvent } from "@/lib/observability/screen-errors";

// next build is what puts the DSN in the browser's code: these tests cannot see a name that is no longer written out.
const collector = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>();

const PRIVATE = /JETON|SESSION|Jean|Martin|12.345|exemple\.fr/;
const PAGE = "https://app.test/portal/JETON?q=Jean%20Martin";
const SCRIPT = "https://app.test/_next/static/chunks/0a~b-1.js";

/** An error whose message and stack quote all a report must not carry; `at` tells two failures apart. */
function privateError(at: number) {
  const message = `Jean Martin (jean.martin@exemple.fr) doit 12 345,67 € sur ${PAGE}, session=SESSION\n    at Jean (${PAGE}:1:2)`;
  return Object.assign(new Error(message), {
    stack: `Error: ${message}\n    at Martin (${SCRIPT}?dpl=dpl_1:1:${at})\n    at ${PAGE}:4:5\n    at f (${SCRIPT}:31:6)`,
  });
}

beforeEach(() => {
  for (const name of ["ERROR_REPORTING_DSN", "SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) vi.stubEnv(name, "");
  vi.stubEnv("NEXT_PUBLIC_ERROR_REPORTING_DSN", "https://collector.test/events");
  collector.mockReset().mockResolvedValue(new Response("ok"));
  vi.stubGlobal("fetch", collector);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ["a dashboard screen", "route.fixture", (error: Error) => <RouteError error={error} title="Panne" source="route.fixture" />],
  ["the customer portal", "route.portal", (error: Error) => <PortalError error={error} retry={() => {}} />],
  ["the last resort", "app.global-error", (error: Error) => <GlobalError error={error} />],
])("sends an error of %s once, without anything private", (_name, source, show) => {
  // The last one renders <html> in the test's <div>, which React only warns about.
  const view = render(show(privateError(11)));
  view.rerender(show(privateError(11)));
  view.unmount();
  render(show(privateError(11)));

  expect(collector).toHaveBeenCalledOnce();
  const [url, init] = collector.mock.calls[0]!;
  expect(String(url)).toBe("https://collector.test/events");
  expect(init).toMatchObject({ referrerPolicy: "no-referrer", credentials: "omit", keepalive: true });
  expect(init.body).not.toMatch(PRIVATE);
  expect(JSON.parse(String(init.body))).toMatchObject({
    source, name: "Error", message: "Message withheld",
    stack: "at /_next/static/chunks/0a~b-1.js:1:11\nat /_next/static/chunks/0a~b-1.js:31:6",
  });

  render(show(privateError(12)));
  expect(collector).toHaveBeenCalledTimes(2);
});

it("gives a Sentry collector its key in the address, so that the browser asks for no permission first", () => {
  vi.stubEnv("NEXT_PUBLIC_ERROR_REPORTING_DSN", "");
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://cle@sentry.test/42");
  render(<RouteError error={privateError(20)} title="Panne" source="route.sentry" />);
  const [url, init] = collector.mock.calls[0]!;
  expect(url.origin + url.pathname).toBe("https://sentry.test/api/42/store/");
  expect(url.searchParams.get("sentry_key")).toBe("cle");
  expect(init.headers).toEqual({ "Content-Type": "text/plain;charset=UTF-8" });
  expect(init.body).not.toMatch(PRIVATE);
});

it("leaves an error of the server to the server, which reports to the same collector", () => {
  render(<RouteError error={Object.assign(new Error("Minified React error #441"), { digest: "310287844" })} title="Panne" source="route.server" />);
  expect(collector).not.toHaveBeenCalled();
  expect(getErrorReportingDsn()).toBe("https://collector.test/events");
});

it("sends nothing without a public collector, and writes its one line in the console", () => {
  vi.stubEnv("NEXT_PUBLIC_ERROR_REPORTING_DSN", "");
  render(<RouteError error={privateError(30)} title="Panne" source="route.none" />);
  expect(collector).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledOnce();
  expect(console.error).toHaveBeenCalledWith("[error-reporter]", expect.objectContaining({ source: "route.none" }));
});

it.each([
  ["a collector that cannot be reached", () => { collector.mockRejectedValue(new TypeError("Failed to fetch")); return privateError(40); }],
  ["a browser that refuses the request", () => { collector.mockImplementation(() => { throw new Error("refused"); }); return privateError(41); }],
  ["an address that is not one", () => { vi.stubEnv("NEXT_PUBLIC_ERROR_REPORTING_DSN", "collector"); return privateError(42); }],
  ["an error that cannot be read", () => Object.defineProperty(new Error("x"), "stack", { get() { throw new Error("unreadable"); } })],
])("shows the same screen with %s", async (_name, prepare) => {
  render(<RouteError error={prepare()} title="Panne" source="route.broken" />);
  await Promise.resolve();
  expect(screen.getByRole("alert")).toHaveTextContent("Panne");
  expect(console.error).not.toHaveBeenCalled();
});

it.each([
  ["Cannot read properties of undefined (reading 'Martin')", "Cannot read properties of undefined"],
  ["undefined is not an object (evaluating 'prix.Martin')", "undefined is not an object"],
  ["can't access property \"Martin\", prix is undefined", "can't access property"],
  ["Failed to load chunk /_next/static/chunks/a.js from module 12", "Failed to load chunk"],
  ["Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.", "Failed to execute 'removeChild' on 'Node'"],
  ["Minified React error #31; visit https://react.dev/errors/31?args[]=Jean%20Martin", "Minified React error #31"],
])("repeats only the browser's own words of « %s »", (message, kept) => {
  expect(screenErrorEvent(new TypeError(message), "route").message).toBe(kept);
});

it("reads the stack of Safari and Firefox, and a value that is not an error", () => {
  expect(screenErrorEvent({ name: "Jean", message: "x", stack: `Martin@${SCRIPT}:3:4\n@${PAGE}:1:2` }, "route"))
    .toMatchObject({ name: "Error", stack: "at /_next/static/chunks/0a~b-1.js:3:4" });
  for (const thrown of ["Jean Martin", null, undefined]) {
    expect(screenErrorEvent(thrown, "route")).toEqual({
      source: "route", name: "Error", message: "Message withheld", timestamp: expect.any(String) });
  }
});
