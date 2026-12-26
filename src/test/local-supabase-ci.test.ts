import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import {
  applicationStackConfig,
  describeSafeFailure,
  parseLocalSupabaseStatus,
  prepareProjectInputs,
  runLocalSupabaseCi,
  withBareLocalStack,
  SafeDiagnosticError,
  validateDatabaseIntegrationReport,
  validatePgTapReport,
  validateRlsMatrixReport,
} from "@/test/local-supabase-ci";
import { pgTapGroups, reservedSiblingPorts } from "./pg-tap-groups";
import { isSupabaseSeedEnabled } from "@/test/supabase-migrations";
import {
  assertLocalOnlySupabaseArgs,
  assertNoRemoteSupabaseEnvironment,
  createLocalCiEnvironment,
  PINNED_SUPABASE_CLI_VERSION,
  SupabaseCliCommandError,
} from "@/test/supabase-cli";

function localJwt(role: "anon" | "service_role") {
  return [
    Buffer.from('{"alg":"none"}').toString("base64url"),
    Buffer.from(JSON.stringify({ role })).toString("base64url"),
    "signature",
  ].join(".");
}

function createDependencies(options: {
  cliVersionOutput?: string;
  failDestroy?: boolean;
  failReset?: boolean;
  failStop?: boolean;
  migrationOutput?: string;
  pgTapOutput?: string;
} = {}) {
  const calls: string[] = [];
  const log = vi.fn();
  const supabase = vi.fn((args: string[], capture = false) => {
    const command = args.join(" ");
    calls.push(command);
    if (command === "--version") {
      return options.cliVersionOutput ?? PINNED_SUPABASE_CLI_VERSION;
    }
    if (options.failReset && command.startsWith("db reset --local")) {
      throw new Error("reset failed");
    }
    if (options.failStop && command.startsWith("stop ")) {
      throw new Error("stop failed");
    }
    if (options.failDestroy && command.startsWith("stack destroy ")) {
      throw new Error("destroy failed");
    }
    if (command.startsWith("migration list --local")) {
      return options.migrationOutput ?? "migration-output";
    }
    if (command.startsWith("test db --local")) {
      const selected = args.filter((arg) => arg.endsWith(".sql")).length;
      // A whole pgTAP pass names its directory (database, ceiling or budget).
      const directory = path.basename(args.find((arg) => /[\\/]supabase[\\/]tests[\\/]\w+$/.test(arg)) ?? "database");
      const fileCount = selected || fs.readdirSync(path.join(process.cwd(), "supabase", "tests", directory))
        .filter((file) => file.endsWith(".sql")).length;
      return options.pgTapOutput ?? `Files=${fileCount}, Tests=205,  1 wallclock secs\nResult: PASS\n`;
    }
    if (command.startsWith("status ") && capture) {
      return [
        'API_URL="http://127.0.0.1:54321"',
        'DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"',
        `ANON_KEY="${localJwt("anon")}"`,
        `SERVICE_ROLE_KEY="${localJwt("service_role")}"`,
      ].join("\r\n");
    }
    return "";
  });

  const release = vi.fn();
  return {
    calls,
    release,
    dependencies: {
      acquireStackSlot: vi.fn(async () => ({ recordStack: vi.fn(), release })),
      ensureRuntime: vi.fn(),
      environment: {},
      log,
      prepareProject: vi.fn(async () => ({
        canUseStartupMigrations: false,
        projectId: "miaouffrage-ci-test",
        rootDirectory: "C:/temp/miaouffrage-supabase-ci-test",
      })),
      provisionUsers: vi.fn(async () => ({
        environment: {
          RLS_E2E_ADMIN_EMAIL: "admin@example.test",
          RLS_E2E_ADMIN_PASSWORD: "admin-password",
          RLS_E2E_ENGINEER_EMAIL: "engineer@example.test",
          RLS_E2E_ENGINEER_PASSWORD: "engineer-password",
          RLS_E2E_VIEWER_EMAIL: "viewer@example.test",
          RLS_E2E_VIEWER_PASSWORD: "viewer-password",
        },
        userIds: ["admin-id", "engineer-id", "viewer-id"],
      })),
      runRls: vi.fn(),
      runDatabaseIntegration: vi.fn(),
      resolvePsql: vi.fn(() => "/native/postgres/bin/psql"),
      removeProject: vi.fn(),
      supabase,
      validateProject: vi.fn(() => []),
      verifyMigrations: vi.fn((): string[] => []),
      verifyDatabaseTypes: vi.fn(),
    },
  };
}

describe("local Supabase CI", () => {
  it("copies every migration but prepares SQL test data only for database jobs", () => {
    const source = path.join(process.cwd(), "supabase");
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-project-inputs-"));
    try {
      for (const applicationOnly of [true, false]) {
        const root = path.join(directory, applicationOnly ? "application" : "database");
        const target = path.join(root, "supabase");
        fs.mkdirSync(target, { recursive: true });
        prepareProjectInputs(source, target, root, {}, applicationOnly);
        const names = fs.readdirSync(path.join(source, "migrations")).sort();
        expect(fs.readdirSync(path.join(target, "migrations")).sort()).toEqual(names);
        expect(fs.existsSync(path.join(target, "tests"))).toBe(!applicationOnly);
        if (!applicationOnly) {
          expect(fs.readFileSync(path.join(target, "tests/fixtures/large-v3-workbook.sql"), "utf8"))
            .toContain("workbook fixture:");
          expect(fs.existsSync(path.join(target, "tests/database/.proverc"))).toBe(true);
        }
      }
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

  it("only switches off Studio and its log viewer in the temporary application config", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "supabase/config.toml"), "utf8");
    const expected = source.replace("[studio]\nenabled = true", "[studio]\nenabled = false")
      .replace("[analytics]\nenabled = true", "[analytics]\nenabled = false");
    expect(expected).toContain("[studio]\nenabled = false");
    expect(expected).toContain("[analytics]\nenabled = false");
    expect(applicationStackConfig(source)).toBe(expected);
    expect(applicationStackConfig(source.replaceAll("\n", "\r\n"))).toBe(expected.replaceAll("\n", "\r\n"));
  });

  it("omits extra services only for the empty PR producer and preserves API, Auth and database inputs", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "supabase/config.toml"), "utf8");
    const app = applicationStackConfig(source);
    expect(applicationStackConfig(source, false)).toBe(app);
    let expected = app;
    for (const service of ["local_smtp", "storage", "realtime", "edge_runtime"]) {
      const section = `[${service}]\nenabled = `;
      expect(app).toContain(section + "true");
      expected = expected.replace(section + "true", section + "false");
    }
    expect(applicationStackConfig(source, true)).toBe(expected);
    expect(applicationStackConfig(source.replaceAll("\n", "\r\n"), true)).toBe(expected.replaceAll("\n", "\r\n"));
    expect(applicationStackConfig(expected, true)).toBe(expected);
  });

  it("keeps the normal stack on the RLS path and uses the compact profile for the PR build and private runner", async () => {
    const bare = createDependencies();
    await withBareLocalStack(async () => {}, { ...bare.dependencies, applicationOnly: true });
    expect(bare.dependencies.prepareProject).toHaveBeenCalledWith(expect.anything(), expect.anything(), { bare: true, applicationOnly: true });
    for (const delegated of [true, false]) {
      const { dependencies } = createDependencies();
      await runLocalSupabaseCi({ ...dependencies, runApplication: vi.fn(), applicationOnly: true,
        ...(delegated ? { delegatedDatabaseChecks: "rls-matrix" as const, useVerifiedStartupMigrations: vi.fn() } : {}) });
      const args = dependencies.prepareProject.mock.calls[0] as unknown[];
      expect(args[2]).toEqual(delegated ? { applicationOnly: true } : undefined);
    }
  });

  it("refuses generated-type drift before database/application qualification and destroys its owned stack", async () => {
    const { dependencies, calls, release } = createDependencies();
    dependencies.verifyDatabaseTypes.mockImplementation(() => { throw new Error("Generated database types differ"); });
    const runApplication = vi.fn();
    await expect(runLocalSupabaseCi({ ...dependencies, runApplication })).rejects.toThrow("Phase failed: verify generated database types");
    expect(calls.some((command) => command.startsWith("test db"))).toBe(false);
    expect(dependencies.provisionUsers).not.toHaveBeenCalled();
    expect(runApplication).not.toHaveBeenCalled();
    expect(calls.slice(-2)).toEqual([
      "stop --workdir C:/temp/miaouffrage-supabase-ci-test",
      "stack destroy --yes --workdir C:/temp/miaouffrage-supabase-ci-test",
    ]);
    expect(release).toHaveBeenCalledOnce();
  });

  it("permits type generation only from its owned local public schema, never a URL or linked project", () => {
    const args = ["gen", "types", "--local", "--lang", "typescript", "--schema", "public", "--workdir", path.join(os.tmpdir(), "miaouffrage-supabase-ci-types")];
    expect(() => assertLocalOnlySupabaseArgs(args)).not.toThrow();
    for (const bad of [
      args.map((value) => value === "--local" ? "--linked" : value),
      [...args, "--db-url", "postgresql://remote.test/postgres"],
      args.map((value) => value === "public" ? "private" : value),
      [...args.slice(0, -1), process.cwd()],
    ]) expect(() => assertLocalOnlySupabaseArgs(bad)).toThrow("not allowlisted");
  });

  // TI-672: pg_prove names the failing file and test at the end of its stdout,
  // while psql writes one NOTICE per file to stderr, captured after it. The
  // phase message kept the last 6,000 characters: NOTICE lines only.
  it("names the failing pgTAP file and test, not the psql NOTICE lines captured after them", async () => {
    const { dependencies } = createDependencies();
    const file = (name: string) => `/tmp/miaouffrage-supabase-ci-x/supabase/tests/database/${name}.test.sql`;
    const stdout = [
      ...Array.from({ length: 49 }, (_, index) => `${file(`passing-${index}`)} ${".".repeat(40)} ok`),
      `${file("retire-empty-accepted-legacy-race")} ..... `,
      "# Failed test 7: \"the concurrent writer waits for the retirement\"",
      "Failed 1/9 subtests",
      "Test Summary Report",
      "-------------------",
      `${file("retire-empty-accepted-legacy-race")} (Wstat: 0 Tests: 9 Failed: 1)`,
      "  Failed test:  7",
      "Files=50, Tests=2853, 28 wallclock secs",
      "Result: FAIL",
    ].join("\n");
    const stderr = [
      ...Array.from({ length: 200 }, (_, index) => `.psql-wrapped:${file(`passing-${index % 49}`)}:3: NOTICE:  extension "pgtap" already exists, skipping`),
      "error running pg_prove: exit 1",
    ].join("\n");
    const supabase = dependencies.supabase.getMockImplementation()!;
    dependencies.supabase.mockImplementation((args: string[], capture = false) => {
      if (args.join(" ").startsWith("test db --local")) {
        throw new SupabaseCliCommandError("test db", 1, [stdout, stderr].join("\n"), { stdout, stderr });
      }
      return supabase(args, capture);
    });
    const failure = await runLocalSupabaseCi(dependencies).then(
      () => { throw new Error("The pgTAP phase must fail."); },
      (error: unknown) => error as Error,
    );
    expect(failure.message).toMatch(/^Phase failed: run pgTAP: Supabase CLI command failed with exit code 1: test db\n/);
    expect(failure.message).toContain("# Failed test 7: \"the concurrent writer waits for the retirement\"");
    expect(failure.message).toContain(`${file("retire-empty-accepted-legacy-race")} (Wstat: 0 Tests: 9 Failed: 1)\n  Failed test:  7`);
    expect(failure.message).toContain("Result: FAIL\nerror running pg_prove: exit 1");
    expect(failure.message).not.toContain("NOTICE");
    expect(failure.message.length).toBeLessThan(6_200);
  });

  it("rejects a zero-exit NOTESTS report before provisioning users and still cleans up", async () => {
    const { dependencies } = createDependencies({
      pgTapOutput: "Files=0, Tests=0,  0 wallclock secs\nResult: NOTESTS\n",
    });
    await expect(runLocalSupabaseCi(dependencies)).rejects.toThrow("Phase failed: run pgTAP");
    expect(dependencies.provisionUsers).not.toHaveBeenCalled();
    expect(dependencies.runRls).not.toHaveBeenCalled();
    expect(dependencies.removeProject).toHaveBeenCalledOnce();
    expect(dependencies.supabase).toHaveBeenLastCalledWith(
      ["stack", "destroy", "--yes", "--workdir", "C:/temp/miaouffrage-supabase-ci-test"], true
    );
  });

  it("requires a complete passing pgTAP report with executed assertions", () => {
    expect(() => validatePgTapReport("Files=13, Tests=205,  1 wallclock secs\nResult: PASS\n", 13)).not.toThrow();
    for (const output of [
      "Files=0, Tests=0,  0 wallclock secs\nResult: NOTESTS\n",
      "Files=12, Tests=205,  1 wallclock secs\nResult: PASS\n",
      "Files=13, Tests=0,  1 wallclock secs\nResult: PASS\n",
      "Files=13, Tests=205,  1 wallclock secs\nResult: FAIL\n",
      "Files=13, Tests=205,  1 wallclock secs\n",
      "Result: PASS\n",
      "",
    ]) {
      expect(() => validatePgTapReport(output, 13)).toThrow("pgTAP");
    }
    expect(() => validatePgTapReport("Files=0, Tests=1,  1 wallclock secs\nResult: PASS\n", 0)).toThrow("pgTAP");
  });
  it("runs the database integration tests after the RLS matrix, with the database tools, in db:ci:local only", async () => {
    const { dependencies } = createDependencies();
    dependencies.runDatabaseIntegration.mockImplementation(async () => {
      expect(dependencies.runRls).toHaveBeenCalledOnce();
      expect(dependencies.removeProject).not.toHaveBeenCalled();
    });
    await runLocalSupabaseCi(dependencies);
    expect(dependencies.runDatabaseIntegration).toHaveBeenCalledOnce();
    expect(dependencies.runDatabaseIntegration).toHaveBeenCalledWith(expect.objectContaining({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      RLS_E2E_EPHEMERAL: "1",
      E2E_ARMY_LOCAL_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      E2E_ARMY_LOCAL_PSQL: "/native/postgres/bin/psql",
    }));
    expect(dependencies.log.mock.calls.flat().join("\n")).toMatch(/Database integration tests passed in \d+ s\./);

    const failing = createDependencies();
    failing.dependencies.runDatabaseIntegration.mockRejectedValue(new Error("Database integration tests failed (exit 1)"));
    await expect(runLocalSupabaseCi(failing.dependencies)).rejects.toThrow("Phase failed: run database integration tests");
    expect(failing.dependencies.removeProject).toHaveBeenCalledOnce();

    // An application validation runs its own tests on the stack.
    const application = createDependencies();
    await runLocalSupabaseCi({ ...application.dependencies, runApplication: vi.fn() });
    expect(application.dependencies.runDatabaseIntegration).not.toHaveBeenCalled();
  });

  it("accepts the database integration report only when every test of every file ran and passed", () => {
    const files = ["src/test/a.integration.test.ts", "src/test/b.integration.test.ts"];
    const report = (statuses: string[][], extra: Record<string, unknown> = {}) => {
      const all = statuses.flat();
      return JSON.stringify({
        success: !all.includes("failed"), numTotalTests: all.length,
        numPassedTests: all.filter((status) => status === "passed").length,
        numFailedTests: all.filter((status) => status === "failed").length,
        numPendingTests: all.filter((status) => status === "skipped").length, numTodoTests: 0,
        testResults: statuses.map((file, index) => ({ name: `/work/${files[index]}`, assertionResults: file.map((status) => ({ status })) })),
        ...extra,
      });
    };
    expect(() => validateDatabaseIntegrationReport(report([["passed", "passed"], ["passed"]]), files)).not.toThrow();
    // The gate of the files lost: vitest exits 0 with every test skipped.
    expect(() => validateDatabaseIntegrationReport(report([["skipped", "skipped"], ["skipped"]]), files))
      .toThrow("0 passed, 3 skipped");
    expect(() => validateDatabaseIntegrationReport(report([["passed"], ["skipped"]]), files)).toThrow("did not all run");
    expect(() => validateDatabaseIntegrationReport(report([["passed"]]), files)).toThrow("did not all run");
    expect(() => validateDatabaseIntegrationReport("", files)).toThrow("no JSON report");
  });

  it("runs every local phase in order and never logs captured keys", async () => {
    const { calls, dependencies } = createDependencies({
      cliVersionOutput: `${PINNED_SUPABASE_CLI_VERSION}\n\nA new version of Supabase CLI is available: v2.121.0`,
    });
    const runApplication = vi.fn(async () => {
      expect(dependencies.runRls).toHaveBeenCalledOnce();
      expect(dependencies.removeProject).not.toHaveBeenCalled();
      await Promise.resolve();
      calls.push("run application");
    });
    await expect(runLocalSupabaseCi({ ...dependencies, runApplication })).resolves.toBeUndefined();
    const projectRoot = "C:/temp/miaouffrage-supabase-ci-test";
    const databaseTests = path.join(
      projectRoot,
      "supabase",
      "tests",
      "database"
    );

    expect(calls).toEqual([
      "--version",
      `start --runtime native --workdir ${projectRoot}`,
      `db reset --local --workdir ${projectRoot}`,
      `migration list --local --output-format json --workdir ${projectRoot}`,
      `test db --local ${databaseTests} --workdir ${projectRoot}`,
      `test db --local ${path.join(projectRoot, "supabase", "tests", "ceiling")} --workdir ${projectRoot}`,
      `status --env --workdir ${projectRoot}`,
      "run application",
      `stop --workdir ${projectRoot}`,
      `stack destroy --yes --workdir ${projectRoot}`,
    ]);
    expect(dependencies.ensureRuntime).toHaveBeenCalledOnce();
    const logs = dependencies.log.mock.calls.flat().join("\n");
    expect(logs).not.toContain(localJwt("anon"));
    expect(logs).not.toContain(localJwt("service_role"));
    expect(dependencies.runRls).toHaveBeenCalledOnce();
    expect(dependencies.runRls).toHaveBeenCalledWith(
      expect.objectContaining({
        RLS_E2E: "1",
        RLS_E2E_EPHEMERAL: "1",
        RLS_E2E_LOCAL: "1",
        E2E_ARMY_LOCAL_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
        E2E_ARMY_LOCAL_PSQL: "/native/postgres/bin/psql",
      })
    );
    expect(dependencies.removeProject).toHaveBeenCalledOnce();
    expect(runApplication).toHaveBeenCalledWith(expect.objectContaining({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: localJwt("anon"),
      SUPABASE_SERVICE_ROLE_KEY: localJwt("service_role"),
      E2E_ARMY_LOCAL_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      E2E_ARMY_LOCAL_PSQL: "/native/postgres/bin/psql",
    }));
    expect(logs).not.toContain("postgresql://");
  });

  // The Army build job builds against a stack it starts only to read its URL and keys (scripts/tester-army/army-build.ts).
  it("serves a bare stack for one use and destroys it, after a failure too", async () => {
    const { dependencies, calls, release } = createDependencies();
    const status = await withBareLocalStack(async (value) => value, dependencies);
    expect(status.url).toBe("http://127.0.0.1:54321");
    expect(dependencies.prepareProject).toHaveBeenCalledWith(expect.anything(), expect.anything(), { bare: true });
    expect(calls.some((command) => command.startsWith("migration") || command.startsWith("db ") || command.startsWith("test db"))).toBe(false);
    expect(calls.slice(-2)).toEqual([
      "stop --workdir C:/temp/miaouffrage-supabase-ci-test",
      "stack destroy --yes --workdir C:/temp/miaouffrage-supabase-ci-test",
    ]);
    expect(dependencies.removeProject).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();

    const failed = createDependencies();
    await expect(withBareLocalStack(async () => { throw new Error("build failed"); }, failed.dependencies)).rejects.toThrow("build failed");
    expect(failed.calls.slice(-2)).toEqual([
      "stop --workdir C:/temp/miaouffrage-supabase-ci-test",
      "stack destroy --yes --workdir C:/temp/miaouffrage-supabase-ci-test",
    ]);
    expect(failed.release).toHaveBeenCalledOnce();
  });

  it("asks for the API port of a prebuilt build only when one is offered", async () => {
    const plain = createDependencies();
    await runLocalSupabaseCi({ ...plain.dependencies, runApplication: vi.fn() });
    expect(plain.dependencies.prepareProject.mock.calls[0]).toHaveLength(2);
    const offered = createDependencies();
    await runLocalSupabaseCi({ ...offered.dependencies, runApplication: vi.fn(), preferredApiPort: 64000 });
    expect((offered.dependencies.prepareProject.mock.calls[0] as unknown[])[2]).toEqual({ preferredApiPort: 64000 });
  });

  it("spawns the Critical PR build before database reset and retains its exit code even if the reset fails", async () => {
    const { calls, dependencies } = createDependencies({ failReset: true });
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-pr-build-order-"));
    const argv = process.argv;
    const environment = process.env;
    const exitCode = process.exitCode;
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(directory);
    const finished = Promise.withResolvers<void>();
    const log = vi.spyOn(console, "log").mockImplementation((message: unknown) => {
      if (typeof message === "string" && /^TesterArmy CI \w+; evidence:/u.test(message)) finished.resolve();
    });
    vi.doMock("./local-supabase-ci", async (original) => ({
      ...await original<object>(),
      runLocalSupabaseCi: (overrides: Parameters<typeof runLocalSupabaseCi>[0]) =>
        runLocalSupabaseCi({ ...overrides, ...dependencies }),
    }));
    vi.doMock("../../scripts/tester-army/app-port", async (original) => ({
      ...await original<object>(), reserveAppPort: vi.fn(), assertLocalAppPortAvailable: vi.fn(),
    }));
    vi.doMock("../../scripts/tester-army/installed-dependencies.mjs", () => ({ assertInstalledDependencies: vi.fn() }));
    vi.doMock("../../scripts/tester-army/journey-preflight.mjs", () => ({ localJourneyCoverageProblems: () => [] }));
    const build = "scripts/tester-army/build-local.mjs";
    const spawn = vi.fn((_command: string, args: string[]) => {
      calls.push(args[0]);
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      queueMicrotask(() => child.emit("close", 3, null));
      return child;
    });
    vi.doMock("node:child_process", async (original) => ({ ...await original<object>(), spawn }));
    try {
      fs.mkdirSync(path.join(directory, "supabase/migrations"), { recursive: true });
      fs.mkdirSync(path.join(directory, "supabase/tests/database"), { recursive: true });
      process.argv = [process.execPath, "run-tester-army-ci.ts", "critical"];
      // The launcher requires a clean environment on the Critical workflow.
      // The unit-test job injects Supabase defaults and an Actions output file.
      process.env = {
        PATH: environment.PATH,
        SystemRoot: environment.SystemRoot,
        NODE_ENV: "test",
        CI: "1",
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "pull_request",
      };
      await import("../../scripts/run-tester-army-ci");
      await finished.promise;
      const evidence = path.join(directory, ".e2e/army/ci");
      const manifest = JSON.parse(fs.readFileSync(path.join(evidence, fs.readdirSync(evidence)[0], "manifest.json"), "utf8"));
      expect(spawn, manifest.error).toHaveBeenCalledExactlyOnceWith(process.execPath, [build, "--execute"], expect.any(Object));
      expect(calls.slice(0, 5)).toEqual([
        "--version", expect.stringMatching(/^start /u), expect.stringMatching(/^status /u), build,
        expect.stringMatching(/^db reset --local /u),
      ]);
      expect(manifest).toMatchObject({ status: "failed", error: expect.stringContaining("reset local database"),
        steps: [{ name: "build", exitCode: 3 }] });
      expect(process.exitCode).toBe(1);
    } finally {
      for (const specifier of ["./local-supabase-ci", "../../scripts/tester-army/app-port", "../../scripts/tester-army/installed-dependencies.mjs",
        "../../scripts/tester-army/journey-preflight.mjs", "node:child_process"]) vi.doUnmock(specifier);
      process.argv = argv;
      process.env = environment;
      process.exitCode = exitCode;
      cwd.mockRestore();
      log.mockRestore();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  // Lot 3.1: a single-run wall-clock ceiling measured beside the Army production build failed correct code (the copy
  // probe reached 5,6 s there against 2,3 s where the database checks ran alone): the pass runs only alone.
  it("asserts the CI statement ceilings only where the database checks run alone, and fails the run on them", async () => {
    const projectRoot = "C:/temp/miaouffrage-supabase-ci-test";
    const ceiling = `test db --local ${path.join(projectRoot, "supabase", "tests", "ceiling")} --workdir ${projectRoot}`;
    const alongside = createDependencies();
    const onStackStarted = vi.fn();
    await runLocalSupabaseCi({ ...alongside.dependencies, onStackStarted });
    expect(onStackStarted).toHaveBeenCalledOnce();
    expect(alongside.calls).not.toContain(ceiling);
    expect(alongside.dependencies.log.mock.calls.flat().join("\n")).toContain("CI statement ceilings skipped");

    const over = createDependencies();
    await expect(runLocalSupabaseCi({
      ...over.dependencies,
      supabase: vi.fn((args: string[], capture?: boolean) => {
        if (args.join(" ") === ceiling) throw new Error("ceiling failed");
        return over.dependencies.supabase(args, capture);
      }),
    })).rejects.toThrow("Phase failed: run CI statement ceilings");
    expect(over.dependencies.runRls).not.toHaveBeenCalled();
  });

  it.each([
    ["Stack registry is locked by another operation; retry shortly", 1, 2],
    ["The schema-writers record is locked by another operation; retry shortly", 1, 2],
    ["Stack registry is locked by another operation; retry shortly", 2, 2],
    ["Database is locked by another operation; retry shortly", 1, 1],
  ] as const)("bounds retries for native start: %s (%i failures)", async (message, failures, attempts) => {
    const { dependencies, release } = createDependencies();
    const run = dependencies.supabase.getMockImplementation()!;
    let starts = 0;
    dependencies.supabase.mockImplementation((args, capture) => {
      if (args[0] === "start" && ++starts <= failures) {
        throw new SupabaseCliCommandError("start --runtime native", 1, "■  " + message);
      }
      return run(args, capture);
    });
    const result = runLocalSupabaseCi(dependencies);
    if (attempts > failures) await result;
    else await expect(result).rejects.toThrow("Phase failed: start local stack");
    expect(starts).toBe(attempts);
    expect(release).toHaveBeenCalledOnce();
  });

  it("honours caller cancellation before retrying the native registry lock", async () => {
    const { dependencies, release } = createDependencies();
    const owner = () => undefined;
    process.on("SIGTERM", owner);
    const previous = new Set(process.listeners("SIGTERM"));
    try {
      const run = dependencies.supabase.getMockImplementation()!;
      dependencies.supabase.mockImplementation((args, capture) => {
        if (args[0] !== "start") return run(args, capture);
        process.listeners("SIGTERM").find(listener => !previous.has(listener))!("SIGTERM");
        throw new SupabaseCliCommandError("start", 1, "Stack registry is locked by another operation; retry shortly");
      });
      await expect(runLocalSupabaseCi(dependencies)).rejects.toThrow("Interrupted by SIGTERM");
      expect(dependencies.supabase.mock.calls.filter(([args]) => args[0] === "start")).toHaveLength(1);
      expect(release).toHaveBeenCalledOnce();
    } finally {
      process.off("SIGTERM", owner);
    }
  });

  it("partitions every SQL file once, including newly added files, and separates the longest tests", () => {
    const files = [...fs.readdirSync("supabase/tests/database").filter(file => file.endsWith(".sql")), "new.test.sql"];
    const reserved = [0, 1, 2].map(reservedSiblingPorts);
    for (const port of [1024, 1025, 1026, 54321, 65535]) {
      expect(reserved.filter(ports => !ports.has(port))).toHaveLength(1);
    }
    const groups = pgTapGroups(files);
    expect(groups).toHaveLength(3);
    expect(groups.flat().sort()).toEqual([...files].sort());
    expect(pgTapGroups(files.reverse())).toEqual(groups);
    expect(groups.findIndex(group => group.includes("takeoff-item-send-race.test.sql")))
      .not.toBe(groups.findIndex(group => group.includes("takeoff-vertical-registers.test.sql")));
    expect(() => pgTapGroups([...files, files[0]])).toThrow("inventory");
  });

  it("keeps the ceilings, RLS and integration tests on the primary after every helper passes", async () => {
    const pgTapFiles = ["example.test.sql"];
    const first = createDependencies();
    await runLocalSupabaseCi({ ...first.dependencies, pgTapFiles, skipRlsMatrix: true, pgTapGroup: "helper" });
    expect(first.calls.filter(call => call.startsWith("test db"))).toHaveLength(1);
    expect(first.dependencies.runRls).not.toHaveBeenCalled();
    expect(first.dependencies.runDatabaseIntegration).not.toHaveBeenCalled();
    expect(first.release).toHaveBeenCalledOnce();

    const primary = createDependencies();
    const join = vi.fn(async () => {
      expect(primary.calls.filter(call => call.startsWith("test db"))).toHaveLength(1);
      expect(primary.dependencies.runRls).not.toHaveBeenCalled();
    });
    await runLocalSupabaseCi({ ...primary.dependencies, pgTapFiles, pgTapGroup: join });
    expect(join).toHaveBeenCalledOnce();
    expect(primary.calls.filter(call => call.includes("ceiling"))).toHaveLength(1);
    expect(primary.dependencies.runRls).toHaveBeenCalledOnce();
    expect(primary.dependencies.runDatabaseIntegration).toHaveBeenCalledOnce();
  });

  it("refuses a missing helper result or an incomplete primary, even if its own SQL passed", async () => {
    const { dependencies, release } = createDependencies();
    const pgTapFiles = ["example.test.sql"];
    const join = async () => { throw new Error("Missing helper"); };
    await expect(runLocalSupabaseCi({ ...dependencies, pgTapFiles, pgTapGroup: join })).rejects.toThrow("Missing helper");
    expect(release).toHaveBeenCalledOnce();
    expect(dependencies.runRls).not.toHaveBeenCalled();
    await expect(runLocalSupabaseCi({ ...dependencies, pgTapGroup: "helper" })).rejects.toThrow("Invalid isolated");
    await expect(runLocalSupabaseCi({ ...dependencies, pgTapFiles, skipRlsMatrix: true, pgTapGroup: join })).rejects.toThrow("Invalid isolated");
  });

  it("runs only the selected pgTAP files, counts them, keeps RLS unless skipped and says the run is partial", async () => {
    const projectRoot = "C:/temp/miaouffrage-supabase-ci-test";
    const databaseTests = path.join(projectRoot, "supabase", "tests", "database");
    const filtered = createDependencies();
    await runLocalSupabaseCi({ ...filtered.dependencies, pgTapFiles: ["a.test.sql", "b.test.sql"] });
    expect(filtered.calls).toContain(
      `test db --local ${path.join(databaseTests, "a.test.sql")} ${path.join(databaseTests, "b.test.sql")} --workdir ${projectRoot}`
    );
    expect(filtered.dependencies.runRls).toHaveBeenCalledOnce();
    expect(filtered.dependencies.log.mock.calls.flat().join("\n")).toContain("Partial run");

    const skipped = createDependencies();
    await runLocalSupabaseCi({ ...skipped.dependencies, pgTapFiles: ["a.test.sql"], skipRlsMatrix: true });
    expect(skipped.dependencies.provisionUsers).not.toHaveBeenCalled();
    expect(skipped.dependencies.runRls).not.toHaveBeenCalled();
    expect(skipped.calls.slice(-2)).toEqual([`stop --workdir ${projectRoot}`, `stack destroy --yes --workdir ${projectRoot}`]);

    const miscounted = createDependencies({ pgTapOutput: "Files=22, Tests=205,  1 wallclock secs\nResult: PASS\n" });
    await expect(runLocalSupabaseCi({ ...miscounted.dependencies, pgTapFiles: ["a.test.sql"] }))
      .rejects.toThrow("did not execute all 1 SQL files");
  });

  it("only accepts an explicit disabled seed in the seed section for a fresh native database", () => {
    expect(isSupabaseSeedEnabled("[db.seed] # private stack\nenabled = false")).toBe(false);
    expect(isSupabaseSeedEnabled("[db.seed]\nenabled = true")).toBe(true);
    for (const header of ["[api] # unrelated", "[[other.services]]"]) {
      expect(isSupabaseSeedEnabled(`[db.seed]\n${header}\nenabled = false`)).toBeUndefined();
    }
  });

  it.each([
    { eligible: true, partial: false, mode: "native-start", checks: 1 },
    { eligible: true, partial: true, mode: "native-reset", checks: 2 },
    { eligible: false, partial: false, mode: "native-reset", checks: 1 },
  ])("verifies the fresh native schema or resets it ($mode, partial=$partial)", async ({ eligible, partial, mode, checks }) => {
    const { dependencies, calls } = createDependencies();
    dependencies.prepareProject.mockResolvedValue({
      projectId: "miaouffrage-ci-test", rootDirectory: "C:/temp/miaouffrage-supabase-ci-test",
      canUseStartupMigrations: eligible,
    });
    if (partial) dependencies.verifyMigrations.mockReturnValueOnce(["missing migration"]);
    const migrationSource = vi.fn();
    const runApplication = vi.fn();
    await runLocalSupabaseCi({ ...dependencies, runApplication, delegatedDatabaseChecks: "rls-matrix",
      useVerifiedStartupMigrations: migrationSource });
    expect(migrationSource).toHaveBeenCalledWith(mode);
    expect(dependencies.verifyMigrations).toHaveBeenCalledTimes(checks);
    expect(dependencies.verifyDatabaseTypes).toHaveBeenCalledOnce();
    expect(calls.filter(command => command.startsWith("db reset"))).toHaveLength(Number(mode === "native-reset"));
    expect(runApplication).toHaveBeenCalledOnce();
  });

  it("fails closed when the generated types still diverge after the startup schema falls back to reset", async () => {
    const { dependencies, calls } = createDependencies();
    dependencies.prepareProject.mockResolvedValue({
      projectId: "miaouffrage-ci-test", rootDirectory: "C:/temp/miaouffrage-supabase-ci-test",
      canUseStartupMigrations: true,
    });
    dependencies.verifyDatabaseTypes.mockImplementation(() => { throw Error("type drift"); });
    const runApplication = vi.fn();
    await expect(runLocalSupabaseCi({ ...dependencies, runApplication, delegatedDatabaseChecks: "rls-matrix",
      useVerifiedStartupMigrations: vi.fn() })).rejects.toThrow("verify generated database types");
    expect(dependencies.verifyDatabaseTypes).toHaveBeenCalledTimes(2);
    expect(calls.filter(command => command.startsWith("db reset"))).toHaveLength(1);
    expect(runApplication).not.toHaveBeenCalled();
    expect(calls.at(-1)).toMatch(/^stack destroy/);
  });

  // On a pull request the required check `rls-matrix` runs pgTAP and the behavioral RLS matrix once; the Army
  // jobs of that pull request delegate them to it instead of repeating them in each of their stacks
  // (docs/testing/tester-army-ci.md). Everything the application needs from this stack still happens here.
  it("delegates pgTAP and the RLS matrix to a named check, for an application validation only", async () => {
    const projectRoot = "C:/temp/miaouffrage-supabase-ci-test";
    const { calls, dependencies } = createDependencies();
    const runApplication = vi.fn(async () => { calls.push("run application"); });
    await expect(runLocalSupabaseCi({ ...dependencies, runApplication, delegatedDatabaseChecks: "rls-matrix" })).resolves.toBeUndefined();
    expect(calls).toEqual([
      "--version",
      `start --runtime native --workdir ${projectRoot}`,
      `db reset --local --workdir ${projectRoot}`,
      `migration list --local --output-format json --workdir ${projectRoot}`,
      `status --env --workdir ${projectRoot}`,
      "run application",
      `stop --workdir ${projectRoot}`,
      `stack destroy --yes --workdir ${projectRoot}`,
    ]);
    expect(dependencies.verifyMigrations).toHaveBeenCalledOnce();
    expect(dependencies.verifyDatabaseTypes).toHaveBeenCalledOnce();
    expect(dependencies.provisionUsers).toHaveBeenCalledOnce();
    expect(dependencies.runRls).not.toHaveBeenCalled();
    expect(runApplication).toHaveBeenCalledWith(expect.objectContaining({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      RLS_E2E_EPHEMERAL: "1",
      RLS_E2E_LOCAL: "1",
      RLS_E2E_ADMIN_EMAIL: "admin@example.test",
      E2E_ARMY_LOCAL_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      E2E_ARMY_LOCAL_PSQL: "/native/postgres/bin/psql",
    }));
    const logs = dependencies.log.mock.calls.flat().join("\n");
    expect(logs).toContain("Database pgTAP tests and behavioral RLS matrix delegated to rls-matrix: not run on this stack.");
    expect(logs).not.toContain("Database pgTAP tests passed.");
    expect(logs).not.toContain("Behavioral RLS matrix passed.");
    expect(logs).toContain("Application validation passed.");

    // A database-only run has nothing to delegate to, and a partial run is not what the named check proves.
    for (const refused of [
      { delegatedDatabaseChecks: "rls-matrix" },
      { delegatedDatabaseChecks: "rls-matrix", runApplication, pgTapFiles: ["a.test.sql"] },
      { delegatedDatabaseChecks: "", runApplication },
    ]) {
      const attempt = createDependencies();
      await expect(runLocalSupabaseCi({ ...attempt.dependencies, ...refused })).rejects.toThrow("delegate");
      expect(attempt.calls).toEqual([]);
    }
  });

  it("stops after a reset failure and treats cleanup failure as fatal", async () => {
    const versionFailure = createDependencies({ cliVersionOutput: "2.120.0\nupdate notification" });
    await expect(runLocalSupabaseCi(versionFailure.dependencies)).rejects.toThrow(`must be exactly ${PINNED_SUPABASE_CLI_VERSION}`);
    expect(versionFailure.dependencies.prepareProject).not.toHaveBeenCalled();

    const resetFailure = createDependencies({ failReset: true });
    await expect(runLocalSupabaseCi(resetFailure.dependencies)).rejects.toThrow(
      "Phase failed: reset local database"
    );
    expect(resetFailure.calls.slice(-2)).toEqual([
      "stop --workdir C:/temp/miaouffrage-supabase-ci-test",
      "stack destroy --yes --workdir C:/temp/miaouffrage-supabase-ci-test",
    ]);

    // `stop` alone keeps the stack data: a failed stop must still attempt the
    // destroy, and either failure fails the run.
    const stopFailure = createDependencies({ failStop: true });
    await expect(runLocalSupabaseCi(stopFailure.dependencies)).rejects.toThrow(
      "Local Supabase CI cleanup failed"
    );
    expect(stopFailure.calls.at(-1)).toBe(
      "stack destroy --yes --workdir C:/temp/miaouffrage-supabase-ci-test"
    );
    expect(stopFailure.dependencies.removeProject).toHaveBeenCalledOnce();

    const destroyFailure = createDependencies({ failDestroy: true });
    await expect(runLocalSupabaseCi(destroyFailure.dependencies)).rejects.toThrow(
      "Local Supabase CI cleanup failed"
    );

    // An arbitrary application error can quote fixture identities: it stays
    // hidden. Only a SafeDiagnosticError reaches the phase message.
    const applicationFailure = createDependencies();
    const runApplication = vi.fn().mockRejectedValue(new Error("application failed for army-ci@example.test"));
    await expect(runLocalSupabaseCi({
      ...applicationFailure.dependencies,
      runApplication,
    })).rejects.toThrow(/^Phase failed: run application validation$/);
    expect(applicationFailure.calls.slice(-2)).toEqual([
      "stop --workdir C:/temp/miaouffrage-supabase-ci-test",
      "stack destroy --yes --workdir C:/temp/miaouffrage-supabase-ci-test",
    ]);
    expect(applicationFailure.dependencies.removeProject).toHaveBeenCalledOnce();

    const diagnosedFailure = createDependencies();
    await expect(runLocalSupabaseCi({
      ...diagnosedFailure.dependencies,
      runApplication: vi.fn().mockRejectedValue(
        new SafeDiagnosticError("Could not create the local ARMY account [step create account: AuthRetryableFetchError status=0]")
      ),
    })).rejects.toThrow(
      /^Phase failed: run application validation: Could not create the local ARMY account \[step create account: AuthRetryableFetchError status=0\]$/
    );
    expect(diagnosedFailure.dependencies.removeProject).toHaveBeenCalledOnce();
  });

  it("describes Supabase and network failures by allowlisted identifiers only", () => {
    const email = "army-ci-0f3a@example.test";
    const authError = Object.assign(new Error(`Email address "${email}" is invalid`), {
      name: "AuthApiError", status: 400, code: "email_address_invalid",
    });
    expect(describeSafeFailure(authError)).toBe("AuthApiError status=400 code=email_address_invalid");
    // auth-js reports a dropped connection without HTTP status or cause.
    expect(describeSafeFailure(Object.assign(new Error("fetch failed"), { name: "AuthRetryableFetchError", status: 0 })))
      .toBe("AuthRetryableFetchError status=0");
    const network = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error(`other side closed - local: 127.0.0.1:41000, remote: 127.0.0.1:54321 ${email}`), {
        name: "SocketError", code: "UND_ERR_SOCKET",
      }),
    });
    expect(describeSafeFailure(network)).toBe("TypeError cause=SocketError:UND_ERR_SOCKET");
    // A PostgREST error carries row values in message/details; its HTTP
    // status comes from the response.
    const rowError = { message: `duplicate ${email}`, details: `Key (work_email)=(${email}) exists.`, hint: "", code: "23505" };
    expect(describeSafeFailure(rowError, 409)).toBe("status=409 code=23505");
    const hostile = {
      name: "postgresql://postgres:secret@127.0.0.1:54322/postgres",
      code: `Bearer ${localJwt("service_role")}`,
      status: "500",
      cause: { name: email, code: "sb_secret_0123456789" },
    };
    expect(describeSafeFailure(hostile, 1.5)).toBe("unidentified failure");
    expect(describeSafeFailure(undefined)).toBe("unidentified failure");
  });

  it("rejects remote configuration, unsafe flags and non-loopback status", () => {
    expect(() =>
      assertNoRemoteSupabaseEnvironment({ SUPABASE_ACCESS_TOKEN: "configured" })
    ).toThrow("SUPABASE_ACCESS_TOKEN");
    expect(() =>
      assertNoRemoteSupabaseEnvironment({ supabase_url: "https://remote.test" })
    ).toThrow("supabase_url");
    expect(() =>
      assertNoRemoteSupabaseEnvironment({ Supabase_Go_Binary: "substitute" })
    ).toThrow("Supabase_Go_Binary");
    expect(() =>
      assertNoRemoteSupabaseEnvironment({
        SUPABASE_INTERNAL_IMAGE_REGISTRY: "remote.registry.test",
      })
    ).toThrow("SUPABASE_INTERNAL_IMAGE_REGISTRY");
    // Destroying a stack deletes its data: only the disposable CI workdir may be targeted.
    expect(() =>
      assertLocalOnlySupabaseArgs(["stack", "destroy", "--yes", "--workdir", "C:/projects/miaouffrage"])
    ).toThrow("not allowlisted");
    expect(() => assertLocalOnlySupabaseArgs(["stack", "destroy", "--all", "--yes"])).toThrow(
      "not allowlisted"
    );
    expect(() =>
      assertLocalOnlySupabaseArgs(["start", "--runtime", "docker", "--workdir", "C:/temp/miaouffrage-supabase-ci-test"])
    ).toThrow("not allowlisted");
    expect(() =>
      assertLocalOnlySupabaseArgs(["stack", "destroy", "--yes", "--workdir", "C:/temp/miaouffrage-supabase-ci-test"])
    ).not.toThrow();
    expect(
      createLocalCiEnvironment({
        OPENAI_API_KEY: "must-not-reach-child",
        PATH: "system-path",
        S3_SECRET_KEY: "must-not-reach-child",
        SUPABASE_TELEMETRY_DISABLED: "1",
      })
    ).toEqual({ PATH: "system-path", SUPABASE_TELEMETRY_DISABLED: "1" });
    expect(() => assertLocalOnlySupabaseArgs(["db", "reset", "--linked"])).toThrow(
      "not allowlisted"
    );
    expect(() => assertLocalOnlySupabaseArgs(["migration", "list"])).toThrow(
      "not allowlisted"
    );
    expect(() =>
      assertLocalOnlySupabaseArgs(["functions", "deploy", "unsafe"])
    ).toThrow("not allowlisted");
    expect(() =>
      assertLocalOnlySupabaseArgs([
        "db",
        "reset",
        "--local",
        "--workdir",
        "C:/projects/production",
      ])
    ).toThrow("not allowlisted");
    expect(() =>
      assertLocalOnlySupabaseArgs([
        "test",
        "db",
        "--local",
        "C:/outside/tests",
        "--workdir",
        "C:/temp/miaouffrage-supabase-ci-test",
      ])
    ).toThrow("not allowlisted");
    // --files: several pgTAP paths, every one inside the isolated workdir.
    const tests = path.join(os.tmpdir(), "miaouffrage-supabase-ci-test", "supabase", "tests", "database");
    const workdir = path.join(os.tmpdir(), "miaouffrage-supabase-ci-test");
    expect(() => assertLocalOnlySupabaseArgs([
      "test", "db", "--local", path.join(tests, "a.test.sql"), path.join(tests, "b.test.sql"), "--workdir", workdir,
    ])).not.toThrow();
    for (const outside of ["/outside/b.test.sql", "--linked", ""]) {
      expect(() => assertLocalOnlySupabaseArgs([
        "test", "db", "--local", path.join(tests, "a.test.sql"), outside, "--workdir", workdir,
      ])).toThrow("not allowlisted");
    }
    expect(() =>
      parseLocalSupabaseStatus(
        [
          'API_URL="https://remote.supabase.co"',
          'ANON_KEY="anon"',
          'SERVICE_ROLE_KEY="service"',
        ].join("\n")
      )
    ).toThrow("non-loopback");
    expect(() =>
      parseLocalSupabaseStatus(
        [
          'API_URL="http://127.0.0.1:54321"',
          `ANON_KEY="${localJwt("service_role")}"`,
          `SERVICE_ROLE_KEY="${localJwt("anon")}"`,
        ].join("\n")
      )
    ).toThrow("role anon");
    expect(() => parseLocalSupabaseStatus('API_URL="http://127.0.0.1:54321"')).toThrow(
      "all required values"
    );
    for (const databaseUrl of [
      "postgresql://postgres:secret@remote.test:54322/postgres",
      "postgresql://postgres:secret@localhost:54322/postgres",
      "postgresql://postgres:secret@127.0.0.1:54322/postgres?host=remote.test",
      "postgresql://postgres:secret@127.0.0.1:54322/other",
      "not-a-url-secret",
    ]) {
      expect(() => parseLocalSupabaseStatus([
        'API_URL="http://127.0.0.1:54321"',
        `ANON_KEY="${localJwt("anon")}"`,
        `SERVICE_ROLE_KEY="${localJwt("service_role")}"`,
        `DB_URL="${databaseUrl}"`,
      ].join("\n"))).toThrow("Local PostgreSQL status");
    }
  });

  it("keeps the RLS workflow local-only and fail-closed", () => {
    const workflow = fs.readFileSync(
      path.join(process.cwd(), ".github", "workflows", "e2e-rls-matrix.yml"),
      "utf8"
    );

    // Whole lines: an argument added to either command (`-- --skip-rls`) is a different check.
    expect(workflow.match(/^ +run: npm run db:ci:local$/gmu)).toHaveLength(1);
    expect(workflow.match(/^ +run: npm run supabase:migrations:git-guard$/gmu)).toHaveLength(1);
    expect(workflow).toContain("fetch-depth: 0");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("github.event.pull_request.base.sha");
    // Hors pull request (passe nocturne), aucune base de diff n'est imposee :
    // le garde resout lui-meme origin/main en mode local.
    expect(workflow).toContain("github.event.pull_request.base.sha || ''");
    expect(workflow).toContain(
      "github.event_name == 'pull_request' && 'pull_request' || 'local'"
    );
    expect(workflow).not.toContain("github.event.before");
    // Chaque push de main hors documentation lance la matrice : les jobs Army
    // de ce push lui delegent pgTAP et la matrice RLS.
    expect(workflow).toMatch(/\n  push:\n    branches: \[main\]\n    paths-ignore:\n      - "docs\/\*\*"\n      - "\*\*\/\*\.md"\n  schedule:\n/u);
    expect(workflow).toContain("github.ref || github.run_id");
    expect(workflow).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    );
    expect(workflow).not.toContain("cancel-in-progress: true");
    expect(workflow.indexOf("supabase:migrations:git-guard")).toBeLessThan(
      workflow.indexOf("db:ci:local")
    );
    expect(workflow).not.toContain("secrets.");
    expect(workflow).not.toContain("continue-on-error");
    expect(workflow).not.toContain("exit 0");

    const rlsMatrix = fs.readFileSync(
      path.join(process.cwd(), "src", "lib", "estimates", "rls.e2e.test.ts"),
      "utf8"
    );
    expect(rlsMatrix).not.toContain("E2E_LOGIN_");
    for (const variableName of [
      "RLS_E2E_ADMIN_EMAIL",
      "RLS_E2E_ADMIN_PASSWORD",
      "RLS_E2E_ENGINEER_EMAIL",
      "RLS_E2E_ENGINEER_PASSWORD",
      "RLS_E2E_VIEWER_EMAIL",
      "RLS_E2E_VIEWER_PASSWORD",
    ]) {
      expect(rlsMatrix).toContain(`envValueOrThrow(\"${variableName}\")`);
    }
  });

  it("requires exactly two completed RLS tests", () => {
    expect(() =>
      validateRlsMatrixReport(
        JSON.stringify({
          numFailedTests: 0,
          numPassedTests: 2,
          numPendingTests: 0,
          numTodoTests: 0,
          numTotalTests: 2,
          success: true,
        })
      )
    ).not.toThrow();
    expect(() => validateRlsMatrixReport("not-json")).toThrow("invalid JSON");
    expect(() =>
      validateRlsMatrixReport(
        JSON.stringify({
          numFailedTests: 0,
          numPassedTests: 1,
          numPendingTests: 1,
          numTodoTests: 0,
          numTotalTests: 2,
          success: false,
        })
      )
    ).toThrow("exactly two");
    expect(() =>
      validateRlsMatrixReport(
        JSON.stringify({
          numFailedTests: 0,
          numPassedTests: 2,
          numPendingTests: 0,
          numTodoTests: 1,
          numTotalTests: 3,
          success: false,
        })
      )
    ).toThrow("exactly two");
  });
});

// A database restored with pg_restore behaved unlike one from `db reset`: 22 red Critical runs on main failed
// pgTAP on a restored database only (pg_restore renumbers the RI trigger OIDs, and with them the order in which
// cascades fire), while the same tests passed after `db reset` (docs/testing/tester-army-ci.md, "Pile,
// confidentialité et diagnostic"). Every owned stack now migrates with `db reset`, whatever its environment says.
describe("local Supabase CI database preparation", () => {
  const projectRoot = "C:/temp/miaouffrage-supabase-ci-test";

  it("always migrates with db reset, even with the former snapshot directory set", async () => {
    const run = createDependencies();
    const environment = { ...run.dependencies.environment, ARMY_DB_SNAPSHOT_DIR: path.join(os.tmpdir(), "army-db-snapshot-unit") };
    await expect(runLocalSupabaseCi({ ...run.dependencies, environment })).resolves.toBeUndefined();
    expect(run.calls.slice(0, 4)).toEqual([
      "--version",
      `start --runtime native --workdir ${projectRoot}`,
      `db reset --local --workdir ${projectRoot}`,
      `migration list --local --output-format json --workdir ${projectRoot}`,
    ]);
    expect(run.dependencies.log.mock.calls.flat().join("\n")).not.toMatch(/snapshot/iu);
    expect(fs.existsSync(path.join(os.tmpdir(), "army-db-snapshot-unit"))).toBe(false);
  });

  it("restores no database snapshot in any workflow", () => {
    const directory = path.join(process.cwd(), ".github", "workflows");
    for (const file of fs.readdirSync(directory)) {
      const workflow = fs.readFileSync(path.join(directory, file), "utf8");
      expect(workflow, file).not.toContain("ARMY_DB_SNAPSHOT_DIR");
      expect(workflow, file).not.toContain("army-db-snapshot");
    }
  });
});
