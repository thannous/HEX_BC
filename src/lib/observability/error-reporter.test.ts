import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { onRequestError } from "@/instrumentation";
import { installProcessErrorHooks, reportErrorAndWait } from "@/lib/observability/error-reporter";
import { redactText } from "@/lib/observability/redaction";

async function withCollector(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
  exercise: (origin: string) => Promise<void>
) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Collector did not bind loopback.");
  try {
    await exercise(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function within<T>(task: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Collector connection was not released within its deadline.")), milliseconds);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

describe("error reporting network boundary", () => {
  beforeEach(() => {
    for (const name of ["ERROR_REPORTING_DSN", "SENTRY_DSN", "NEXT_PUBLIC_ERROR_REPORTING_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) {
      vi.stubEnv(name, "");
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each(["generic", "sentry"])("cancels a %s collector that never returns headers, and settles the reporting hook", async (kind) => {
    let closed: Promise<void> = Promise.resolve();
    await withCollector((request, response) => {
      request.resume();
      closed = new Promise<void>((resolve) => response.on("close", resolve));
    }, async (origin) => {
      vi.stubEnv("ERROR_REPORTING_DSN", kind === "sentry" ? origin.replace("://", "://public@") + "/42" : origin);
      await within(reportErrorAndWait({ error: new Error("original application failure"), source: "fixture" }), 10_000);
      await within(closed, 5_000);
      expect(console.error).toHaveBeenCalledWith("[error-reporter]", "delivery failed", expect.anything(),
        expect.objectContaining({ message: "original application failure" }));
    });
  });

  it.each([200, 503])("releases an unfinished HTTP %i response body", async (status) => {
    let closed: Promise<void> = Promise.resolve();
    let requested = "";
    await withCollector((request, response) => {
      requested = `${request.method} ${request.url}`;
      request.resume();
      closed = new Promise<void>((resolve) => response.on("close", resolve));
      response.writeHead(status, { "Content-Type": "application/json" });
      response.write("{");
    }, async (origin) => {
      vi.stubEnv("ERROR_REPORTING_DSN", origin + "/events");
      await within(reportErrorAndWait({ error: new Error("fetch failed"), source: "fixture" }), 10_000);
      await within(closed, 5_000);
      expect(requested).toBe("POST /events");
      expect(console.error).toHaveBeenCalledTimes(status === 200 ? 0 : 1);
    });
  });

  // Personal API keys (lot « Accès IA »): a provider error or a stack that quotes a key or an Authorization header
  // must not carry it to the collector or the log, whatever code raised it.
  it("keeps API keys and bearer credentials out of the report, and masks them in the log", async () => {
    const key = `sk-proj-${"Ab3_".repeat(10)}7K2F`;
    let delivered = "";
    await withCollector((request, response) => {
      request.on("data", (chunk) => { delivered += chunk.toString(); });
      request.on("end", () => response.end("ok"));
    }, async (origin) => {
      vi.stubEnv("ERROR_REPORTING_DSN", origin);
      const error = new Error(`Incorrect API key provided: ${key}`);
      error.stack = `Error: request failed with authorization: Bearer ${key}\n    at send (openai.ts:1:1)`;
      await reportErrorAndWait({ error, source: "fixture", context: { where: `Bearer opaque-token-123` } });
      expect(delivered).not.toContain(key);
      expect(delivered).not.toContain("opaque-token-123");
      expect(JSON.parse(delivered)).toMatchObject({ message: "Message withheld", context: { where: "withheld" } });
      expect(console.error).toHaveBeenCalledExactlyOnceWith("[error-reporter]", "message withheld from the report",
        expect.objectContaining({ message: "Incorrect API key provided: [clé masquée]", context: { where: "Bearer [clé masquée]" } }));
    });
    vi.stubEnv("ERROR_REPORTING_DSN", "");
    await reportErrorAndWait({ error: new Error(`fetch failed for ${key}`), source: "fixture" });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(key);
  });

  // The portal's address opens a customer's quote; a search names a person.
  it.each([
    ["a message", new Error("Failed to parse URL from /portal/eyJhbGciOi.TOKEN.sig/expired?q=Jean%20Martin")],
    ["the stack of a script in the page", Object.assign(new Error("x"), {
      stack: "Error: x\n    at f (https://app.test/portal/TOKEN:1:234)\n    at g (/src/app/portal/[token]/page.tsx:3:1)\n    at h (/src/components/portal/Quote.tsx:9:2)" })],
    ["a stack of Firefox", Object.assign(new Error("x"), { stack: "f@https://app.test/dashboard/catalogue?q=Jean%20Martin:1:2" })],
    // Legal in an address, and left as they are by encodeURIComponent.
    ["a search with a parenthesis", new Error("Cannot read /dashboard/catalogue?q=Martin%20(Jean)")],
    ["a search with an apostrophe", new Error("Cannot read '/dashboard/catalogue?q=d'Jean'")],
    ["a signed link to « Plan (1).pdf »", new Error("Cannot read https://db.test/storage/v1/object/sign/devis/a/Plan%20(1).pdf?token=eyJhbGciOi.TOKEN.sig&q=Jean")],
    ["a signed link to « l'offre.pdf »", new Error("Cannot read (https://db.test/storage/v1/object/sign/devis/a/l'offre.pdf?token=TOKEN)")],
  ])("never sends the address of the page, found in %s", async (_name, error) => {
    vi.stubEnv("ERROR_REPORTING_DSN", "");
    await reportErrorAndWait({ error, source: "app.global-error", context: { where: "https://app.test/portal/TOKEN?q=Jean" } });
    const event = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(event).not.toMatch(/TOKEN|Jean/);
    if (_name.includes("script")) expect(event).toContain("Quote.tsx:9:2");
  });

  it("keeps the position of a frame whose script's address has a query", async () => {
    vi.stubEnv("ERROR_REPORTING_DSN", "");
    const stack = "Error: x\n    at s (https://app.test/_next/static/page-7adf.js?dpl=dpl_test:1:247)\n    at webpack-internal:///./src/lib/a.ts?abcd:12:3";
    await reportErrorAndWait({ error: Object.assign(new Error("x"), { stack }), source: "app.global-error" });
    expect(vi.mocked(console.error).mock.calls[0][1]).toMatchObject({
      stack: "Error: x\n    at s (https://app.test/_next/static/page-7adf.js:1:247)\n    at webpack-internal:///./src/lib/a.ts:12:3" });
  });

  it("masks a session token and the database's service key wherever a text quotes them", () => {
    const [token, key] = [["eyJhbGciOi", "eyJzdWIiOi", "c2ln_-"].join("."), ["sb", "secret", "Ab3-7K2F_x"].join("_")];
    expect(redactText(`cookie=${token}; apikey ${key}, /files/${token}/a.pdf`))
      .toBe("cookie=[clé masquée]; apikey [clé masquée], /files/[clé masquée]/a.pdf");
  });

  it("names the page Next failed to render, never its address", async () => {
    vi.stubEnv("ERROR_REPORTING_DSN", "");
    await onRequestError(new Error("boom"), { path: "/portal/TOKEN?q=Jean", method: "GET", headers: {} },
      { routerKind: "App Router", routePath: "/portal/[token]", routeType: "render", renderSource: "react-server-components", revalidateReason: undefined });
    const event = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(event).toContain("/portal/[token]");
    expect(event).not.toMatch(/TOKEN|Jean/);
  });

  it("delivers the original event to a healthy collector", async () => {
    let event: unknown;
    await withCollector((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => { event = JSON.parse(body); response.end("ok"); });
    }, async (origin) => {
      vi.stubEnv("ERROR_REPORTING_DSN", origin);
      await reportErrorAndWait({ error: new Error("fetch failed"), source: "fixture", context: { routePath: "/fixture" } });
      expect(event).toMatchObject({ name: "Error", message: "fetch failed", source: "fixture", context: { routePath: "/fixture" } });
      expect(console.error).not.toHaveBeenCalled();
    });
  });
});

describe("installProcessErrorHooks", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  // Fix round, review item 6a: the hook printed the raw Error before the redacted event.
  it("logs an uncaught exception in its redacted form, keeping its name, code and frames", async () => {
    const target = new EventEmitter();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ERROR_REPORTING_DSN", "");
    const key = `sk-proj-${"Zq9-".repeat(10)}AB12`;
    const error = Object.assign(new Error(`socket closed for Bearer ${key}`), { code: "ECONNRESET" });
    const exit = vi.fn();
    installProcessErrorHooks({ target: target as unknown as NodeJS.Process, exit });
    target.emit("uncaughtException", error);
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    const calls = vi.mocked(console.error).mock.calls;
    expect(JSON.stringify(calls.map((call) => call.map((argument) => (argument instanceof Error ? { message: argument.message, stack: argument.stack } : argument)))))
      .not.toContain(key);
    const logged = calls.find((call) => call[1] === "uncaughtException")?.[2] as { name?: string; code?: string; stack?: string };
    expect(logged).toMatchObject({ name: "Error", code: "ECONNRESET" });
    expect(logged.stack).toContain("error-reporter.test.ts");
  });

  // Review round 2, item I: the name and the digest are sanitised like the message and the stack.
  it("sanitises the name and the digest of an uncaught exception", async () => {
    const target = new EventEmitter();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ERROR_REPORTING_DSN", "");
    const key = `sk-proj-${"Qw7_".repeat(10)}CD34`;
    const error = Object.assign(new Error("failure"), { name: `ProviderError ${key}`, digest: `NEXT_ERROR;${key}` });
    const exit = vi.fn();
    installProcessErrorHooks({ target: target as unknown as NodeJS.Process, exit });
    target.emit("uncaughtException", error);
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls.map((call) => call.map((argument) => (argument instanceof Error ? "[raw error]" : argument))));
    expect(logged).not.toContain(key);
    expect(logged).not.toContain("[raw error]");
    expect(vi.mocked(console.error).mock.calls.find((call) => call[1] === "uncaughtException")?.[2]).toMatchObject({ name: "Error" });
  });

  it("reports then exits the process on uncaughtException instead of swallowing it", async () => {
    const target = new EventEmitter();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ERROR_REPORTING_DSN", "");
    const exit = vi.fn();

    installProcessErrorHooks({ target: target as unknown as NodeJS.Process, exit });
    target.emit("uncaughtException", new Error("boom"));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });

  it("does not register its hooks twice on the same target", () => {
    const target = new EventEmitter();

    installProcessErrorHooks({ target: target as unknown as NodeJS.Process, exit: vi.fn() });
    installProcessErrorHooks({ target: target as unknown as NodeJS.Process, exit: vi.fn() });

    expect(target.listenerCount("uncaughtException")).toBe(1);
    expect(target.listenerCount("unhandledRejection")).toBe(1);
  });
});

// Runs in its own Node process: Vitest fails the suite on an uncaught error in
// its worker, and only a real process shows whether the hook ends the server.
// The installed hook is the real one, with an exit that also records its code.
const HOOKED_PROCESS = `
import { writeSync } from "node:fs";
import http from "node:http";

const [reporterUrl, scenario] = process.argv.slice(1);
// Synchronous: the hook may end the process right after a record.
const record = (value) => writeSync(1, JSON.stringify(value) + "\\n");
const { installProcessErrorHooks } = await import(reporterUrl);
const { getCloneableBody } = await import("next/dist/server/body-streams.js");

process.on("uncaughtExceptionMonitor", (error) => record({ uncaught: { code: error?.code, message: error?.message } }));
installProcessErrorHooks({ exit: (code) => { record({ exit: code }); process.exit(code); } });
// Never outlive the test: a stopped or killed Vitest worker closes this pipe.
process.stdin.on("end", () => process.exit(0)).resume();

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

if (scenario === "client-left") {
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") { res.end("alive"); return; }
    // Next's router server attaches this listener to every request.
    req.on("error", () => {});
    // Next's in-process proxy reads a clone of a non-GET body, then finalize()
    // hands the route its buffered copy through replaceRequestBody.
    const body = getCloneableBody(req);
    for await (const _chunk of body.cloneBodyStream()) {}
    await body.finalize();
    record({ bodyReplaced: true });
    // The route is still compiling or working: the response stays pending.
  });
  record({ port: await listen(server) });
} else if (scenario === "server-fault") {
  // An application bug raised by Node's HTTP server code itself.
  const server = http.createServer((req, res) => {
    res.end("done");
    setTimeout(() => res.writeHead(200), 10);
  });
  http.get({ host: "127.0.0.1", port: await listen(server) }, (response) => response.resume());
} else {
  // An upstream server that cuts its response in the middle of the body.
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "content-length": "100" });
    res.write("partial", () => setTimeout(() => res.socket.destroy(), 20));
  });
  const port = await listen(upstream);
  const collect = (stream, callback) => {
    stream.on("data", () => {});
    stream.on("error", callback);
    stream.on("end", () => callback(null));
  };
  http.get({ host: "127.0.0.1", port }, (response) => {
    // The classic callback idiom leaves the upstream failure unhandled.
    collect(response, (error) => { if (error) throw error; });
  });
}
`;

type HookedRecord = {
  port?: number;
  bodyReplaced?: boolean;
  uncaught?: { code: unknown; message: unknown };
  exit?: number;
};

function startHookedProcess(scenario: "client-left" | "server-fault" | "upstream-cut") {
  const reporter = new URL("./error-reporter.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", HOOKED_PROCESS, "--", reporter, scenario], {
    // No reporting DSN: the hook logs its report and never reaches the network.
    env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", NODE_ENV: "test" },
    shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const records: HookedRecord[] = [];
  const changes = new EventEmitter();
  let partial = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) records.push(JSON.parse(line) as HookedRecord);
    changes.emit("change");
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  // "close" follows the drained output; "exit" may precede the last records.
  let isClosed = false;
  const closed = new Promise<number | null>((resolve) => child.once("close", (code) => {
    isClosed = true;
    changes.emit("change");
    resolve(code);
  }));

  function waitFor<K extends keyof HookedRecord>(key: K): Promise<NonNullable<HookedRecord[K]>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(new Error(`No "${key}" record within its deadline.\n${stderr}`)), 10_000);
      const check = () => {
        const found = records.find((entry) => entry[key] !== undefined)?.[key];
        if (found !== undefined) settle(undefined, found);
        else if (isClosed) settle(new Error(`Process ended before "${key}".\n${stderr}`));
      };
      function settle(error?: Error, value?: NonNullable<HookedRecord[K]>) {
        clearTimeout(timer);
        changes.off("change", check);
        if (error) reject(error);
        else resolve(value!);
      }
      changes.on("change", check);
      check();
    });
  }

  return {
    waitFor,
    /** The exit code, or "still running" when the process outlives the deadline. */
    async ended(milliseconds = 5_000): Promise<number | null | "still running"> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([closed, new Promise<"still running">((resolve) => {
          timer = setTimeout(() => resolve("still running"), milliseconds);
        })]);
      } finally {
        clearTimeout(timer);
      }
    },
    exits: () => records.filter((entry) => entry.exit !== undefined),
    async stop() {
      if (!isClosed) child.kill();
      await closed;
    },
  };
}

describe("installProcessErrorHooks in a Node HTTP server process", () => {
  it("keeps serving when a client leaves before the route reads its proxied request body", async () => {
    const hooked = startHookedProcess("client-left");
    try {
      const port = await hooked.waitFor("port");
      const post = request({ host: "127.0.0.1", port, method: "POST", path: "/api/takeoff/jobs",
        headers: { "content-type": "application/json", "content-length": "2" } });
      post.on("error", () => {});
      post.end("{}");
      await hooked.waitFor("bodyReplaced");
      // The browser commits another page while this request is still pending.
      post.destroy();

      // The disconnect reaches the process hook as Node's ConnResetException.
      expect(await hooked.waitFor("uncaught")).toEqual({ code: "ECONNRESET", message: "aborted" });
      const second = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5_000) })
        .then((response) => response.text(), (error: Error & { cause?: { code?: string } }) =>
          `unreachable (${error.cause?.code ?? error.message})`);
      expect({ second, exits: hooked.exits() }).toEqual({ second: "alive", exits: [] });
    } finally {
      await hooked.stop();
    }
  });

  it("still exits when an upstream server cuts a response the application left unhandled", async () => {
    const hooked = startHookedProcess("upstream-cut");
    try {
      // Same code and message as a client disconnect, but a failure of this server's own call.
      expect(await hooked.waitFor("uncaught")).toEqual({ code: "ECONNRESET", message: "aborted" });
      expect(await hooked.ended()).toBe(1);
      expect(hooked.exits()).toEqual([{ exit: 1 }]);
    } finally {
      await hooked.stop();
    }
  });

  it("still exits on an application fault raised inside Node's HTTP server code", async () => {
    const hooked = startHookedProcess("server-fault");
    try {
      // Its first stack frame is in node:_http_server too: only its code and message differ.
      expect(await hooked.waitFor("uncaught")).toEqual({
        code: "ERR_HTTP_HEADERS_SENT", message: "Cannot write headers after they are sent to the client" });
      expect(await hooked.ended()).toBe(1);
      expect(hooked.exits()).toEqual([{ exit: 1 }]);
    } finally {
      await hooked.stop();
    }
  });
});
