// The MergeOne local production build of the ChatGPT journeys (scripts/tester-army/local-runtime-build.mjs).
import { afterEach, describe, expect, it, vi } from "vitest";

import { LOCAL_RUNTIME_DIST, localRuntimeEnvironment, needsLocalRuntime } from "../../scripts/tester-army/local-runtime-build.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("MergeOne local build of the journeys", () => {
  it("is a local runtime on the owned stack, in a directory no developer serves", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const env = localRuntimeEnvironment({ NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54399", CI: "1", E2E_ARMY: "1", VERCEL: "1", NODE_ENV: "production" });
    for (const name of ["CI", "E2E_ARMY", "VERCEL", "NEXT_PUBLIC_VERCEL_ENV"]) {
      expect(env).not.toHaveProperty(name);
      vi.stubEnv(name, "");
    }
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, String(value));
    const { isLocalRuntime } = await import("../lib/local-runtime");
    expect(isLocalRuntime()).toBe(true);
    const { default: config } = await import("../../next.config");
    expect(config.distDir).toBe(LOCAL_RUNTIME_DIST);
    vi.stubEnv("MERGEONE_LOCAL_BUILD_OWNER", "");
    vi.resetModules();
    expect((await import("../../next.config")).default.distDir).toBe(".build/local/next");
  });

  it.each(["https://project.supabase.co", "http://192.168.1.4:54321", "http://127.0.0.1", ""])("refuses the backend %s", (url) => {
    expect(() => localRuntimeEnvironment({ NEXT_PUBLIC_SUPABASE_URL: url })).toThrow("loopback");
  });

  it("is built only for a selection with a ChatGPT journey", () => {
    expect(needsLocalRuntime(["e2e/army/critical/auth.setup.e2e.ts", "e2e/army/local/profile-polish.e2e.ts"])).toBe(false);
    expect(needsLocalRuntime(["e2e/army/critical/auth.setup.e2e.ts", "e2e/army/local/chatgpt-local-assistant.e2e.ts"])).toBe(true);
    expect(needsLocalRuntime(["e2e/army/takeoff/takeoff-payment-settings.e2e.ts"])).toBe(true);
    expect(needsLocalRuntime()).toBe(true);
  });
});
