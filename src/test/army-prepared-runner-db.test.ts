import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runLocalSupabaseCi } from "./local-supabase-ci";
import { cleanupRunnerDatabase, prepareRunnerDatabase, withPreparedRunnerDatabase } from "../../scripts/tester-army/prepared-runner-db";

vi.mock("./local-supabase-ci", async (load) => ({
  ...await load<typeof import("./local-supabase-ci")>(), runLocalSupabaseCi: vi.fn(),
}));

describe("single-use runner database", () => {
  let temp: string;
  let dir: string;
  const application = vi.fn(async () => {});
  const record = vi.fn();
  const options = { delegatedDatabaseChecks: "rls-matrix", runApplication: application };
  const status = { url: "http://127.0.0.1:8431", anonKey: "local-key", serviceRoleKey: "local-role" };

  beforeEach(() => {
    vi.resetAllMocks();
    // Quality CI sets public build inputs; this fixture models an unconfigured Army runner.
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "army-runner-test-"));
    dir = path.join(temp, "army-prepared-db");
    fs.mkdirSync(dir, { mode: 0o700 });
    for (const [name, value] of Object.entries({ GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request",
      GITHUB_RUN_ID: "28", GITHUB_RUN_ATTEMPT: "1", GITHUB_JOB: "critical", RUNNER_TRACKING_ID: "runner-a",
      RUNNER_TEMP: temp, ARMY_PREPARED_DB_DIR: dir, ARMY_DATABASE_CHECKS_DELEGATED_TO: "rls-matrix" })) vi.stubEnv(name, value);
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

  it.each([true, false])("permits a fresh reset only after a failed producer confirmed cleanup (%s)", async (destroyed) => {
    vi.mocked(runLocalSupabaseCi).mockImplementationOnce(async (input) => {
      input?.onCleanupCompleted?.(destroyed);
      throw new Error("Phase failed: reset local database");
    }).mockResolvedValueOnce();
    await expect(prepareRunnerDatabase()).rejects.toThrow("Phase failed");
    const result = withPreparedRunnerDatabase(options, record);
    if (destroyed) {
      await result;
      expect(runLocalSupabaseCi).toHaveBeenLastCalledWith(options);
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ mode: "fresh-reset", migrationSource: "native-reset", phase: "reset local database" }));
      await cleanupRunnerDatabase();
      await cleanupRunnerDatabase();
      expect(fs.existsSync(dir)).toBe(false);
    } else {
      await expect(result).rejects.toThrow("safely destroyed");
      expect(runLocalSupabaseCi).toHaveBeenCalledTimes(1);
      await expect(cleanupRunnerDatabase()).rejects.toThrow("destruction was not confirmed");
    }
  });

  it("rejects another attempt, and runs an application failure only once with the normal redaction", async () => {
    vi.mocked(runLocalSupabaseCi).mockImplementationOnce(async (input) => {
      input?.onStackStarted?.(status);
      input?.useVerifiedStartupMigrations?.("native-start");
      await input?.runApplication?.({ RLS_E2E: "1" });
      input?.onCleanupCompleted?.(true);
    });
    const producer = prepareRunnerDatabase();
    vi.stubEnv("GITHUB_RUN_ATTEMPT", "2");
    await expect(withPreparedRunnerDatabase(options, record)).rejects.toThrow("another job or revision");
    vi.stubEnv("GITHUB_RUN_ATTEMPT", "1");
    application.mockRejectedValueOnce(new Error("password-private-value"));
    await expect(withPreparedRunnerDatabase(options, record)).rejects.toThrow(/^Phase failed: run application validation$/);
    expect(application).toHaveBeenCalledOnce();
    expect(runLocalSupabaseCi).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ mode: "runner-preinitialized", migrationSource: "native-start" }));
    await producer;
    expect(fs.existsSync(path.join(dir, "ready"))).toBe(false);
    await cleanupRunnerDatabase();
  });
});
