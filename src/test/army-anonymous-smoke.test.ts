import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withAnonymousSmokeApp } from "../../scripts/tester-army/anonymous-smoke-app.mjs";

const server = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  unexpectedExit: undefined as ((cause: Error) => void) | undefined,
}));
vi.mock("@e2e-dev/core/lib/run/managed-process", () => ({
  ManagedProcess: class {
    constructor(_label: unknown, _command: unknown, _root: unknown, _readiness: unknown, hooks: { unexpectedExit: (cause: Error) => void }) {
      server.unexpectedExit = hooks.unexpectedExit;
    }
    start = server.start;
    stop = server.stop;
  },
}));
vi.mock("../../scripts/tester-army/app-port.ts", () => ({ assertLocalAppPortAvailable: vi.fn() }));

describe("the anonymous app shared by the SDK and MCP smoke clients", () => {
  const origin = new URL("http://localhost:3107");
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { server.unexpectedExit = undefined; });

  it("fails if the server exits unexpectedly even when the clients return successfully", async () => {
    const interrupted = vi.fn();
    await expect(withAnonymousSmokeApp(".", origin, async (signal: AbortSignal) => {
      signal.addEventListener("abort", interrupted);
      server.unexpectedExit!(new Error("owned app exited"));
    })).rejects.toThrow("owned app exited");
    expect(interrupted).toHaveBeenCalledOnce();
    expect(server.stop).toHaveBeenCalledOnce();
  });

  it("reports a client failure and still shuts down the owned app", async () => {
    await expect(withAnonymousSmokeApp(".", origin, async () => {
      throw new Error("failed MCP observation");
    })).rejects.toThrow("failed MCP observation");
    expect(server.stop).toHaveBeenCalledOnce();
  });

  it("refuses an external origin before starting the server or clients", async () => {
    const clients = vi.fn();
    await expect(withAnonymousSmokeApp(".", new URL("https://example.test:3107"), clients)).rejects.toThrow("fixed localhost");
    expect(server.start).not.toHaveBeenCalled();
    expect(clients).not.toHaveBeenCalled();
  });
});
