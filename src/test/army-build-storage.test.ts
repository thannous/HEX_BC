import { afterEach, describe, expect, it, vi } from "vitest";

// The CLI checks the dependency tree before starting the suite. Re-reading it on every
// config import measures that preflight instead of the server selection.
vi.mock("../../scripts/tester-army/installed-dependencies.mjs", () => ({ assertInstalledDependencies: vi.fn() }));

// Exercise the actual Next configuration, including each journey-owned dev server.
// A build in .e2e is otherwise silently copied when the evidence is archived.
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Army build storage", () => {
  it.each([
    ["production", "", ".build/tester-army/next", ".build/tester-army/tsconfig.json"],
    ["development", "chatgpt-unit", ".build/tester-army/next-chatgpt-unit", ".build/tester-army/tsconfig-chatgpt-unit.json"],
  ])("keeps %s compiler output outside evidence", async (mode, id, distDir, tsconfigPath) => {
    vi.stubEnv("E2E_ARMY", "1");
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("E2E_ARMY_DEV_SERVER_ID", id);
    vi.resetModules();
    const { default: config } = await import("../../next.config");
    expect(config.distDir).toBe(distDir);
    expect(config.typescript?.tsconfigPath).toBe(tsconfigPath);
  });

  it.each([
    ["development", "development", "http://127.0.0.1:54321", ["dev", "--turbopack"]],
    ["development", "development", "https://example.invalid", ["dev", "--webpack"]],
    ["full", "development", "http://127.0.0.1:54321", ["dev", "--webpack"]],
    ["full", "production", "http://127.0.0.1:54321", ["start"]],
    ["development", "production", "http://127.0.0.1:54321", ["start"]],
  ] as const)("selects the Army server for %s in %s on %s", async (selection, mode, backend, expected) => {
    vi.stubEnv("E2E_ARMY_SUITE", "critical");
    vi.stubEnv("E2E_ARMY_WORKERS", "1");
    vi.stubEnv("E2E_ARMY_BASE_URL", "http://localhost:3107");
    vi.stubEnv("E2E_ARMY_CRITICAL_SELECTION", selection);
    vi.stubEnv("E2E_ARMY_SERVER_MODE", mode);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", backend);
    const { targets } = (await import("../../e2e.config")).default;
    expect(targets.length).toBeGreaterThan(0);
    for (const { app } of targets) {
      expect(app.command?.args.slice(1, 1 + expected.length)).toEqual(expected);
    }
  });

  it("lets a disposable Turbopack server evict compiled routes to its own dist directory", async () => {
    vi.stubEnv("E2E_ARMY", "1");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_ARMY_DEV_SERVER_ID", "chatgpt-unit");
    const { default: config } = await import("../../next.config");
    expect(config.experimental?.turbopackFileSystemCacheForDev).toBe(true);
    expect(config.experimental?.turbopackMemoryEviction).toBe("auto");
    expect(config.distDir).toBe(".build/tester-army/next-chatgpt-unit");
  });

  it("keeps the routes a development journey compiled for the whole campaign, and only there", async () => {
    const keptFor = async (army: string, mode: string) => {
      vi.stubEnv("E2E_ARMY", army);
      vi.stubEnv("NODE_ENV", mode);
      vi.resetModules();
      const { default: config } = await import("../../next.config");
      return config.onDemandEntries?.maxInactiveAge;
    };
    // The longest campaign (the full suite) stops at one hour: no route it compiled is compiled again meanwhile.
    expect(await keptFor("1", "development")).toBeGreaterThanOrEqual(60 * 60 * 1000);
    expect(await keptFor("1", "production")).toBeUndefined();
    expect(await keptFor("", "development")).toBeUndefined();
  });

  it("leaves ordinary Next builds on their default output", async () => {
    vi.stubEnv("E2E_ARMY", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { default: config } = await import("../../next.config");
    expect(config.distDir).toBeUndefined();
  });
});
