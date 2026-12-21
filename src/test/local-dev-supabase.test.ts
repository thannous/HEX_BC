import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runLocalDevSupabase } from "./local-dev-supabase";
import { localTakeoffAdmissionSql } from "./local-dev-takeoff";
import { hashSupabaseMigrationContents } from "./supabase-migrations";

const stackId = "a".repeat(64);
const apiPort = 43211;
const firstMigration = "20260101120000_first.sql";
const secondMigration = "20260102120000_second.sql";
const migrationVersion = (file: string) => file.split("_", 1)[0];
const statusOutput = [
  `API_URL="http://127.0.0.1:${apiPort}"`,
  "ANON_KEY=sb_publishable_fixture",
  "SERVICE_ROLE_KEY=sb_secret_fixture",
].join("\n");

type Flag = { tenant_id: string; flag_key: string; enabled: boolean; value: string | null };

describe("persistent local development Supabase", () => {
  let directory: string;
  let checkout: string;
  let home: string;
  let commands: string[][];
  let keepDestroyedRegistryDirectory: boolean;
  let registryFile: string;
  let ownerFile: string;
  let workdirMigrations: string;
  let databaseMigrations: Map<string, string>;
  let interrupt: "before-apply" | "after-apply" | undefined;
  let ownerAtMigrationUp: Record<string, unknown> | undefined;
  let account: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let fetchLocal: ReturnType<typeof vi.fn<typeof fetch>>;
  let tenants: string[];
  let flags: Map<string, Flag>;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "mergeone-dev-stack-test-"));
    checkout = path.join(directory, "checkout");
    home = path.join(directory, "home");
    fs.mkdirSync(path.join(checkout, "supabase", "migrations"), { recursive: true });
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(checkout, "supabase", "config.toml"), 'project_id = "test"\n[api]\nport = 54321\n');
    fs.writeFileSync(path.join(checkout, "supabase", "migrations", firstMigration), "select 1;");
    registryFile = path.join(home, ".supabase", "stacks", stackId, "state.json");
    ownerFile = path.join(home, ".supabase", "mergeone-dev", "active", "owner.json");
    databaseMigrations = new Map();
    interrupt = undefined;
    ownerAtMigrationUp = undefined;
    commands = [];
    keepDestroyedRegistryDirectory = false;
    account = vi.fn(async () => {});
    tenants = [];
    flags = new Map();
    fetchLocal = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.origin).toBe(`http://127.0.0.1:${apiPort}`);
      expect(init?.redirect).toBe("error");
      if (url.pathname === "/rest/v1/tenants" && init?.method === "GET") {
        expect(url.searchParams.get("order")).toBe("id.asc");
        const after = url.searchParams.get("id")?.replace(/^gt\./, "") ?? "";
        // Simulate an API cap below the requested page size.
        return Response.json(tenants.filter((id) => id > after).sort().slice(0, 1).map((id) => ({ id })));
      }
      if (url.pathname === "/rest/v1/feature_flags" && init?.method === "POST") {
        expect(url.searchParams.get("on_conflict")).toBe("tenant_id,flag_key");
        expect(new Headers(init.headers).get("prefer")).toMatch(/\bresolution=ignore-duplicates\b/);
        for (const row of JSON.parse(String(init.body)) as Flag[]) {
          const key = `${row.tenant_id}:${row.flag_key}`;
          if (!flags.has(key)) flags.set(key, row);
        }
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected local Supabase test request: ${init?.method} ${url.pathname}`);
    });
    vi.stubGlobal("fetch", fetchLocal);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function run(args: string[], environment: Record<string, string> = {}, output = statusOutput) {
    return runLocalDevSupabase(args, {
      checkout, homeDirectory: home, environment,
      log: () => {},
      assertIgnored: () => {},
      prepareConfig: async (_checkout, projectId) => ({
        config: `project_id = "${projectId}"\n[experimental]\nstack = true\n[api]\nport = ${apiPort}\n`,
        ports: { 54321: apiPort },
      }),
      acquireStart: async () => () => {},
      ensureAccounts: account,
      cli: (command, workdir) => {
        commands.push(command);
        if (command[0] === "start") {
          workdirMigrations = path.join(workdir, "supabase", "migrations");
          fs.mkdirSync(path.dirname(registryFile), { recursive: true });
          fs.writeFileSync(registryFile, JSON.stringify({
            id: stackId, identity: { projectRoot: workdir, stackName: "default", branchContext: "ordinary-workspace" },
          }));
        }
        if (command[0] === "status" && !fs.existsSync(registryFile)) return null;
        if (command[0] === "status") return output;
        if (command[0] === "migration" && command[1] === "up") {
          ownerAtMigrationUp = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
          if (interrupt === "before-apply") {
            interrupt = undefined;
            throw new Error("test interruption before migration commit");
          }
          for (const file of fs.readdirSync(workdirMigrations)) {
            const version = migrationVersion(file);
            if (!databaseMigrations.has(version)) {
              databaseMigrations.set(version, fs.readFileSync(path.join(workdirMigrations, file), "utf8"));
            }
          }
        }
        if (command[0] === "migration" && command[1] === "list") {
          if (interrupt === "after-apply") {
            interrupt = undefined;
            throw new Error("test interruption after migration commit");
          }
          const local = new Set(fs.readdirSync(workdirMigrations).map(migrationVersion));
          const versions = new Set([...local, ...databaseMigrations.keys()]);
          const migrations = [...versions].map((version) => ({
            local: local.has(version) ? version : "",
            remote: databaseMigrations.has(version) ? version : "",
          }));
          return JSON.stringify({ migrations });
        }
        if (command[0] === "stack") {
          if (keepDestroyedRegistryDirectory) {
            fs.unlinkSync(registryFile);
            fs.mkdirSync(path.join(path.dirname(registryFile), "data"));
          } else {
            fs.rmSync(path.dirname(registryFile), { recursive: true });
          }
        }
        return "";
      },
    });
  }

  it.each(["start", "status", "stop", "destroy"])("refuses inherited credentials on %s", async (action) => {
    await expect(run([action], { DATABASE_URL: "postgresql://remote.example/postgres" })).rejects.toThrow(/refuses.*DATABASE_URL/);
    expect(commands).toEqual([]);
    expect(fetchLocal).not.toHaveBeenCalled();
  });

  it("refuses a remote URL in CLI status before passing any credential to the backend or checkout", async () => {
    const remote = statusOutput.replace(`http://127.0.0.1:${apiPort}`, "https://remote.example");
    await expect(run(["start"], {}, remote)).rejects.toThrow(/loopback/);
    expect(commands.some(([command]) => command === "db")).toBe(false);
    expect(account).not.toHaveBeenCalled();
    expect(fetchLocal).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(checkout, ".env.supabase.local"))).toBe(false);
  });

  it("only configures takeoff volumes on a verified development start, after checking the applied migrations", async () => {
    expect(() => localTakeoffAdmissionSql("unknown")).toThrow(/identity/);
    await run(["start"]);
    const query = ["db", "query", localTakeoffAdmissionSql(stackId)];
    expect(commands.at(-2)?.slice(0, 3)).toEqual(["migration", "list", "--local"]);
    expect(commands.at(-1)).toEqual(query);
    commands.length = 0;
    await run(["status"]);
    expect(commands).toEqual([["status", "--env", "--stack-id", stackId]]);
  });

  it("enables hand measurement for missing companies on each start and preserves an existing false flag", async () => {
    const first = "10000000-0000-4000-8000-000000000001";
    const disabled = "10000000-0000-4000-8000-000000000002";
    const addedLater = "10000000-0000-4000-8000-000000000003";
    const flagKey = "TAKEOFF_HAND_ANALYSIS_ENABLED";
    const key = (tenantId: string) => `${tenantId}:${flagKey}`;
    const existing = { tenant_id: disabled, flag_key: flagKey, enabled: false, value: "fixture" };
    tenants.push(first, disabled);
    flags.set(key(disabled), existing);

    await run(["start"]);

    expect(flags.get(key(first))).toEqual({ tenant_id: first, flag_key: flagKey, enabled: true, value: null });
    expect(flags.get(key(disabled))).toEqual(existing);

    tenants.push(addedLater);
    await run(["start"]);

    expect(flags.get(key(addedLater))).toEqual({ tenant_id: addedLater, flag_key: flagKey, enabled: true, value: null });
    expect(flags.get(key(disabled))).toEqual(existing);
    expect(account).toHaveBeenCalledTimes(1);
  });

  it("refuses a remote dedicated dotenv without reading or replacing the regular .env.local", async () => {
    const envPath = path.join(checkout, ".env.supabase.local");
    const remote = "NEXT_PUBLIC_SUPABASE_URL=https://remote.example\n";
    fs.writeFileSync(envPath, remote);
    fs.symlinkSync("missing", path.join(checkout, ".env.local"));
    await expect(run(["start"])).rejects.toThrow(/loopback/);
    expect(commands).toEqual([]);
    expect(fs.readFileSync(envPath, "utf8")).toBe(remote);
    expect(fs.readlinkSync(path.join(checkout, ".env.local"))).toBe("missing");
  });

  it("requires confirmation and refuses a foreign registry identity without issuing a stop or destroy", async () => {
    await run(["start"]);
    commands.length = 0;
    await expect(run(["destroy"])).rejects.toThrow(/--yes/);
    const original = fs.readFileSync(registryFile, "utf8");
    const foreign = JSON.parse(original);
    foreign.identity.projectRoot = checkout;
    fs.writeFileSync(registryFile, JSON.stringify(foreign));
    await expect(run(["destroy", "--yes"])).rejects.toThrow(/identity/);
    expect(commands).toEqual([]);
    expect(fs.existsSync(registryFile)).toBe(true);
    fs.writeFileSync(registryFile, original);
    await run(["destroy", "--yes"]);
    expect(commands).toEqual([
      ["stop", "--stack-id", stackId],
      ["stack", "destroy", "--yes", "--stack-id", stackId],
    ]);
    expect(fs.existsSync(registryFile)).toBe(false);
  });

  it("destroys a stopped stack when the CLI retains its empty registry directories", async () => {
    keepDestroyedRegistryDirectory = true;
    await run(["start"]);
    await run(["stop"]);
    await run(["destroy", "--yes"]);

    expect(commands.slice(-3)).toEqual([
      ["stop", "--stack-id", stackId],
      ["stop", "--stack-id", stackId],
      ["stack", "destroy", "--yes", "--stack-id", stackId],
    ]);
    expect(fs.existsSync(path.dirname(ownerFile))).toBe(false);
    expect(fs.readdirSync(path.dirname(registryFile))).toEqual(["data"]);
    expect(fs.readdirSync(path.join(path.dirname(registryFile), "data"))).toEqual([]);
  });

  it("cleans up the private project after an earlier destroy left only empty registry directories", async () => {
    await run(["start"]);
    fs.unlinkSync(registryFile);
    fs.mkdirSync(path.join(path.dirname(registryFile), "data"));
    commands.length = 0;

    await run(["destroy", "--yes"]);

    expect(commands).toEqual([]);
    expect(fs.existsSync(path.dirname(ownerFile))).toBe(false);
  });

  it.each([
    ["an empty entry", []],
    ["nested empty directories", ["data/base/pg_wal"]],
    ["logs/ beside data/", ["data", "logs"]],
  ])("counts its own entry holding %s, no file, as destroyed, and leaves it in place", async (_shape, directories) => {
    await run(["start"]);
    const entryDirectory = path.dirname(registryFile);
    fs.unlinkSync(registryFile);
    for (const nested of directories) fs.mkdirSync(path.join(entryDirectory, nested), { recursive: true });
    const before = fs.readdirSync(entryDirectory, { recursive: true }).map(String).sort();
    commands.length = 0;

    await run(["destroy", "--yes"]);

    expect(commands).toEqual([]);
    expect(fs.existsSync(path.dirname(ownerFile))).toBe(false);
    // The CLI's own sweep prunes the shell; this path deletes nothing of it.
    expect(fs.readdirSync(entryDirectory, { recursive: true }).map(String).sort()).toEqual(before);
  });

  it.each([
    ["a symbolic link", (entryDirectory: string) => fs.symlinkSync("elsewhere", path.join(entryDirectory, "data"))],
    ["a file", (entryDirectory: string) => {
      fs.mkdirSync(path.join(entryDirectory, "data"));
      fs.writeFileSync(path.join(entryDirectory, "data", "PG_VERSION"), "17\n");
    }],
    ["owner.lock", (entryDirectory: string) => fs.writeFileSync(path.join(entryDirectory, "owner.lock"), "")],
  ])("refuses its own entry without state.json that holds %s", async (_shape, add) => {
    await run(["start"]);
    const entryDirectory = path.dirname(registryFile);
    fs.unlinkSync(registryFile);
    add(entryDirectory);
    const before = fs.readdirSync(entryDirectory, { recursive: true }).map(String).sort();
    commands.length = 0;

    await expect(run(["destroy", "--yes"])).rejects.toThrow(/identity/);

    expect(commands).toEqual([]);
    expect(fs.existsSync(ownerFile)).toBe(true);
    expect(fs.readdirSync(entryDirectory, { recursive: true }).map(String).sort()).toEqual(before);
  });

  it("preserves the project and registry data when state is missing from a nonempty stack", async () => {
    await run(["start"]);
    fs.unlinkSync(registryFile);
    const data = path.join(path.dirname(registryFile), "data");
    fs.mkdirSync(data);
    const saved = path.join(data, "saved");
    fs.writeFileSync(saved, "fixture data");
    commands.length = 0;

    await expect(run(["destroy", "--yes"])).rejects.toThrow(/identity/);

    expect(commands).toEqual([]);
    expect(fs.existsSync(ownerFile)).toBe(true);
    expect(fs.readFileSync(saved, "utf8")).toBe("fixture data");
  });

  it("keeps credentials private and exports identical mode-0600 files into both checkouts", async () => {
    const other = path.join(directory, "other");
    fs.mkdirSync(other);
    const env = path.join(checkout, ".env.supabase.local");
    fs.writeFileSync(env, "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:8765\n", { mode: 0o644 });
    await run(["start", "--checkout", other]);
    const otherEnv = path.join(other, ".env.supabase.local");
    expect(fs.readFileSync(otherEnv, "utf8")).toBe(fs.readFileSync(env, "utf8"));
    expect(fs.statSync(otherEnv).mode & 0o777).toBe(0o600);
    expect(fs.statSync(env).mode & 0o777).toBe(0o600);
    const login = path.join(home, ".supabase", "mergeone-dev", "active", "login.json");
    expect(fs.statSync(login).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(login)).mode & 0o777).toBe(0o700);
  });

  it("reuses the existing stack and applies new migrations without resetting or reprovisioning", async () => {
    await run(["start"]);
    commands.length = 0;
    fs.writeFileSync(path.join(checkout, "supabase", "migrations", "20260102120000_second.sql"), "select 2;");
    await run(["start"]);
    expect(commands).toEqual(expect.arrayContaining([["migration", "up"]]));
    expect(commands.some(([command]) => ["start", "stop", "stack"].includes(command))).toBe(false);
    expect(commands.filter(([command]) => command === "db")).toEqual([
      ["db", "query", expect.stringContaining(`/.supabase/stacks/${stackId}/`)],
    ]);
    expect(account).toHaveBeenCalledTimes(1);
  });

  it("keeps the database and declines to migrate from a checkout with divergent applied SQL", async () => {
    await run(["start"]);
    commands.length = 0;
    fs.writeFileSync(path.join(checkout, "supabase", "migrations", "20260101120000_first.sql"), "select 2;");
    await expect(run(["start"])).rejects.toThrow(/changed applied migration.*destroy --yes/);
    expect(commands).toEqual([["status", "--env", "--stack-id", stackId]]);
    expect(fs.existsSync(registryFile)).toBe(true);
    expect(account).toHaveBeenCalledTimes(1);
  });

  it("refuses edited SQL after an interrupted start committed a new migration", async () => {
    await run(["start"]);
    const source = path.join(checkout, "supabase", "migrations", secondMigration);
    fs.writeFileSync(source, "select 2;");
    interrupt = "after-apply";
    await expect(run(["start"])).rejects.toThrow("test interruption after migration commit");
    expect(databaseMigrations.get(migrationVersion(secondMigration))).toBe("select 2;");

    fs.writeFileSync(source, "select 3;");
    commands.length = 0;
    await expect(run(["start"])).rejects.toThrow(`changed applied migration ${secondMigration}`);
    expect(commands).not.toContainEqual(["migration", "up"]);
    expect(fs.readFileSync(path.join(workdirMigrations, secondMigration), "utf8")).toBe("select 2;");
    expect(databaseMigrations.get(migrationVersion(secondMigration))).toBe("select 2;");
  });

  it("allows an edit when an interrupted start never applied the migration", async () => {
    interrupt = "before-apply";
    await expect(run(["start"])).rejects.toThrow("test interruption before migration commit");
    expect(databaseMigrations.size).toBe(0);
    expect(ownerAtMigrationUp).toHaveProperty("attempted", {
      [firstMigration]: hashSupabaseMigrationContents("select 1;"),
    });

    fs.writeFileSync(path.join(checkout, "supabase", "migrations", firstMigration), "select 3;");
    await run(["start"]);
    expect(databaseMigrations.get(migrationVersion(firstMigration))).toBe("select 3;");
    expect(account).toHaveBeenCalledTimes(1);
  });

  it("records attempted fingerprints before applying SQL and confirms them on a clean start", async () => {
    const fingerprints = { [firstMigration]: hashSupabaseMigrationContents("select 1;") };
    await run(["start"]);
    expect(ownerAtMigrationUp).toHaveProperty("attempted", fingerprints);
    const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    expect(owner.applied).toEqual(fingerprints);
    expect(owner).not.toHaveProperty("attempted");
    expect(databaseMigrations.get(migrationVersion(firstMigration))).toBe("select 1;");
    expect(account).toHaveBeenCalledTimes(1);
  });
});
