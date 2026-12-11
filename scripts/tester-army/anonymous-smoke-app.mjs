import assert from "node:assert/strict";
import path from "node:path";
import { ManagedProcess } from "@e2e-dev/core/lib/run/managed-process";
import { assertLocalAppPortAvailable } from "./app-port.ts";

/** One fresh app for both isolated SDK shards and the anonymous MCP client. */
export async function withAnonymousSmokeApp(root, origin, runClients) {
  assert(origin.port && origin.port !== "0" && origin.href === `http://localhost:${origin.port}/`,
    "The anonymous smoke requires a fixed localhost HTTP origin.");
  await assertLocalAppPortAvailable(Number(origin.port));
  const stop = new AbortController();
  const interrupt = () => stop.abort(new Error("Anonymous smoke interrupted."));
  const server = new ManagedProcess("anonymous smoke app", {
    executable: process.execPath,
    args: [path.join(root, "node_modules/next/dist/bin/next"), "dev", "--turbopack", "--hostname", "localhost", "--port", origin.port],
    cwd: root,
    env: {
      E2E_ARMY: "1",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "army-anonymous-smoke-no-auth",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    startupTimeout: 180_000,
    shutdownTimeout: 15_000,
    log: ".e2e/army/logs/app.log",
    reuseExisting: false,
  }, root, { readyUrl: `${origin.origin}/login` }, {
    ci: true,
    unexpectedExit: (cause) => stop.abort(cause),
  });
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    await server.start(stop.signal);
    stop.signal.throwIfAborted();
    await runClients(stop.signal);
    stop.signal.throwIfAborted();
  } finally {
    try {
      await server.stop();
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  }
}
