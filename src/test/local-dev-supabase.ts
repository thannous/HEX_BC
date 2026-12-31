import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, parseEnv } from "node:util";

import { createClient } from "@supabase/supabase-js";

import { reserveAppPort, type AppPortLease } from "../../scripts/tester-army/app-port";
import { TAKEOFF_HAND_ANALYSIS_ENABLED_FLAG_KEY } from "@/lib/takeoff/constants";
import type { Database } from "@/types/database";
import {
  devRoles, entry, inspectRegistryShell, localDevStackDirectory, localDevStackRegistryId, privateDirectory, readDevLogins, readFile,
  readOwner, registryIdPattern, sha256, type DevRole, type Login, type OwnerRecord,
} from "./local-dev-supabase-owner";
import {
  assertNativeRuntimeHost, currentNativeRuntimeHost, describeSafeFailure, prepareNativeStackConfig,
} from "./local-supabase-ci";
import { parseLocalSupabaseStatus, type LocalSupabaseStatus } from "./local-supabase-status";
import { acquireNativeStackSlot } from "./native-stack-guard";
import { localTakeoffAdmissionSql } from "./local-dev-takeoff";
import { assertNoRemoteSupabaseEnvironment, createLocalCiEnvironment, resolveSupabaseCli, type SupabaseEnvironment } from "./supabase-cli";
import { hashSupabaseMigrationContents, validateAppliedMigrationRows } from "./supabase-migrations";

const envFile = ".env.supabase.local";
const usage = "Usage: npm run supabase:local -- start [--checkout PATH] | status | stop | destroy --yes";
const rebuild = "Back up any data you need before rebuilding with `npm run supabase:local -- destroy --yes` and then `npm run supabase:local -- start`.";
const migrationNamePattern = /^(?:\d{3}|\d{8}|\d{14})_[a-z0-9_]+\.sql$/;

const newLogin = (prefix: string): Login => ({
  email: `mergeone-dev-${prefix}${randomUUID()}@example.test`,
  password: `Dev-${randomUUID()}-A1!`,
});

interface Dependencies {
  checkout: string;
  homeDirectory: string;
  environment: SupabaseEnvironment;
  log: (message: string) => void;
  assertIgnored: (directory: string) => void;
  prepareConfig: (checkout: string, projectId: string) => ReturnType<typeof prepareNativeStackConfig>;
  acquireStart: (ports: number[]) => Promise<() => void>;
  ensureAccounts: (status: LocalSupabaseStatus, admin: Login, profiles: Record<DevRole, Login>) => Promise<void>;
  cli: (command: string[], workdir: string) => string | null;
}

function writePrivateFile(file: string, text: string) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const durable = path.basename(file) === "owner.json";
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, text);
      if (durable) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
    if (durable) {
      // Persist the directory entry as well as the record contents.
      const directory = fs.openSync(path.dirname(file), "r");
      try {
        fs.fsyncSync(directory);
      } finally {
        fs.closeSync(directory);
      }
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

const writeJson = (file: string, value: unknown) => writePrivateFile(file, `${JSON.stringify(value, null, 2)}\n`);

function checkoutDestination(checkout: string, assertIgnored: Dependencies["assertIgnored"]) {
  assertIgnored(checkout);
  const file = path.join(checkout, envFile);
  if (entry(file)) {
    const url = parseEnv(readFile(file)).NEXT_PUBLIC_SUPABASE_URL;
    if (url && !["127.0.0.1", "localhost", "[::1]"].includes(URL.parse(url)?.hostname ?? "")) {
      throw new Error(`${file} must use a loopback Supabase URL.`);
    }
  }
  return file;
}

function nativeRegistryId(registry: string, project: string, expectedId?: string) {
  if (entry(registry) && !entry(registry)?.isDirectory()) {
    throw new Error("The native Supabase registry identity cannot be verified.");
  }
  if (!entry(registry)) return undefined;
  const results = fs.readdirSync(registry).filter((name) => registryIdPattern.test(name)).filter((id) => {
    const dir = path.join(registry, id);
    const file = path.join(dir, "state.json");
    try {
      if (!entry(dir)?.isDirectory()) throw new Error("Invalid registry directory");
      // Supabase CLI v3 retains the entry's empty directories after removing the stack state.
      if (id === expectedId && !entry(file) && inspectRegistryShell(dir).shell) return false;
      const state = JSON.parse(readFile(file)) as {
        id?: string; identity?: { projectRoot?: string; stackName?: string; branchContext?: string };
      };
      if (state.identity?.projectRoot !== project && id !== expectedId) return false;
      if (state.id === id && state.identity?.projectRoot === project &&
        state.identity.stackName === "default" && state.identity.branchContext === "ordinary-workspace") return true;
    } catch {
      if (id !== expectedId) return false;
    }
    throw new Error("The native Supabase registry identity does not match the owned project.");
  });
  if (results.length > 1 || (results.length === 1 && expectedId && expectedId !== results[0])) {
    throw new Error("The native Supabase registry identity is ambiguous for the owned project.");
  }
  return results[0];
}

async function prepareProject(base: string, active: string, dependencies: Dependencies) {
  const projectId = `mergeone-dev-${randomUUID()}`;
  const { config, ports } = await dependencies.prepareConfig(dependencies.checkout, projectId);
  const staged = fs.mkdtempSync(path.join(base, ".prepare-"));
  try {
    const supabase = path.join(staged, projectId, "supabase");
    fs.mkdirSync(path.join(supabase, "migrations"), { recursive: true, mode: 0o700 });
    writePrivateFile(path.join(supabase, "config.toml"), config);
    writeJson(path.join(staged, "owner.json"), { projectId, ports, configHash: sha256(config) });
    writeJson(path.join(staged, "login.json"), newLogin(""));
    fs.renameSync(staged, active);
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

type MigrationOwner = OwnerRecord & { attempted?: Record<string, string> };

const migrationVersion = (file: string) => file.split("_", 1)[0];

function readMigrationList(workdir: string, cli: Dependencies["cli"]) {
  const output = cli(["migration", "list", "--local", "--output-format", "json"], workdir);
  const version = /^(?:\d{3}|\d{8}|\d{14})$/;
  try {
    const { migrations } = JSON.parse(output ?? "") as { migrations?: Array<{ local: string; remote: string }> };
    if (Array.isArray(migrations) && migrations.every((row) =>
      row && typeof row.local === "string" && typeof row.remote === "string" &&
      version.test(row.remote || row.local) &&
      (!row.remote || !row.local || row.remote === row.local))) {
      return migrations;
    }
  } catch {
    // The CLI output can contain private data. Do not include it in the error.
  }
  throw new Error("Supabase did not return a valid local migration inventory.");
}

function reconcileMigrations(workdir: string, owner: MigrationOwner, cli: Dependencies["cli"]) {
  const { applied, attempted } = owner;
  if (attempted === undefined) return applied;
  if (!attempted || typeof attempted !== "object" || Array.isArray(attempted)) {
    throw new Error("Invalid attempted local migration fingerprints.");
  }
  const entries = Object.entries(attempted);
  if (!entries.length || entries.some(([file, digest]) =>
    !migrationNamePattern.test(file) || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))) {
    throw new Error("Invalid attempted local migration fingerprints.");
  }
  const versions = new Set(readMigrationList(workdir, cli).map(({ remote }) => remote).filter(Boolean));
  const reconciled = { ...applied };
  for (const [file, digest] of entries) {
    if (versions.delete(migrationVersion(file))) reconciled[file] ??= digest;
  }
  if (versions.size) throw new Error("Local database history contains migrations outside the recorded attempt.");
  return reconciled;
}

function applyMigrations(
  workdir: string,
  migrations: Map<string, string>,
  ownerFile: string,
  owner: MigrationOwner,
  cli: Dependencies["cli"],
) {
  const previous = reconcileMigrations(workdir, owner, cli);
  for (const [file, digest] of Object.entries(previous ?? {})) {
    const content = migrations.get(file);
    if (content === undefined || (hashSupabaseMigrationContents(content) !== digest && sha256(content) !== digest)) {
      throw new Error(`The checkout is missing or changed applied migration ${file}. Use a checkout with the applied history. ${rebuild}`);
    }
  }
  const versions = [...migrations.keys()].map(migrationVersion);
  if (new Set(versions).size !== versions.length) throw new Error("Duplicate migration versions in checkout.");
  const destination = path.join(workdir, "supabase", "migrations");
  privateDirectory(destination);
  for (const file of fs.readdirSync(destination)) {
    if (!migrations.has(file) && migrationNamePattern.test(file)) fs.unlinkSync(path.join(destination, file));
  }
  for (const [file, content] of migrations) writePrivateFile(path.join(destination, file), content);
  const attempted = Object.fromEntries([...migrations].map(([file, content]) => [file, hashSupabaseMigrationContents(content)]));
  // A migration may commit even if the command never reaches the final owner write.
  owner.attempted = attempted;
  writeJson(ownerFile, owner);
  try {
    cli(["migration", "up"], workdir);
    const errors = validateAppliedMigrationRows(versions, readMigrationList(workdir, cli));
    if (errors.length) throw new Error(errors[0]);
  } catch (error) {
    throw new Error(`Could not bring the local database to the checkout's migrations. ${(error as Error).message} ${rebuild}`);
  }
  owner.applied = attempted;
  delete owner.attempted;
  writeJson(ownerFile, owner);
}

function fail(operation: string, failure: { error: unknown; status?: number }): never {
  throw new Error(`Could not ${operation} (${describeSafeFailure(failure.error, failure.status)}).`);
}

const localClientOptions = {
  auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
  global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, redirect: "error" }) },
};

async function ensureAccounts(status: LocalSupabaseStatus, login: Login, profiles: Record<DevRole, Login>) {
  const admin = createClient<Database>(status.url, status.serviceRoleKey, localClientOptions);
  const accounts = [["admin", login], ...devRoles.map((role) => [role, profiles[role]] as const)] as const;
  let sharedTenantId: string | undefined;
  for (const [role, { email, password }] of accounts) {
    const credentials = { email, password };
    const created = await admin.auth.admin.createUser({ ...credentials, email_confirm: true });
    let user = created.data.user;
    if (created.error?.code === "email_exists") {
      // The private credentials are persisted before provisioning so retries can recover the same user.
      const client = createClient(status.url, status.anonKey, localClientOptions);
      const signedIn = await client.auth.signInWithPassword(credentials);
      if (signedIn.error) fail(`recover the local ${role} account`, signedIn);
      user = signedIn.data.user;
      await client.auth.signOut({ scope: "local" });
    }
    if (!user) return fail(`create the local ${role} account`, created);

    if (role === "admin") {
      const tenant = await admin.from("tenants").select("id")
        .eq("created_by", user.id).eq("slug", `signup-${user.id}`).eq("is_active", true).single();
      if (!tenant.data) return fail("find the local admin's signup company", tenant);
      const membership = await admin.from("tenant_memberships").select("id")
        .eq("user_id", user.id).eq("tenant_id", tenant.data.id).eq("role", "admin").single();
      if (!membership.data) return fail("verify the local admin's signup membership", membership);
      sharedTenantId = tenant.data.id;
      continue;
    }

    const membership = await admin.from("tenant_memberships").select("id, tenant_id, role")
      .eq("user_id", user.id).eq("is_default", true).single();
    const current = membership.data;
    if (!current) return fail(`read the default membership for the local ${role} account`, membership);
    if (current.tenant_id === sharedTenantId && current.role === role) continue;

    // Only the account's own signup membership can be moved to the local admin's company.
    const tenant = await admin.from("tenants").select("id").eq("id", current.tenant_id)
      .eq("created_by", user.id).eq("slug", `signup-${user.id}`).eq("is_active", true).single();
    if (!tenant.data || current.role !== "admin") return fail(`verify the signup company for the local ${role} account`, tenant);
    if (!sharedTenantId) throw new Error("Missing the local admin company.");
    const moved = await admin.from("tenant_memberships").update({ tenant_id: sharedTenantId, role })
      .eq("id", current.id).eq("user_id", user.id).eq("tenant_id", current.tenant_id).eq("role", "admin").eq("is_default", true)
      .select("tenant_id, role, is_default").single();
    if (moved.data?.tenant_id !== sharedTenantId || moved.data.role !== role || !moved.data.is_default) {
      return fail(`set the default membership for the local ${role} account`, moved);
    }
  }
}

async function ensureHandAnalysisFlags(status: LocalSupabaseStatus) {
  const admin = createClient<Database>(status.url, status.serviceRoleKey, localClientOptions);
  let after: string | undefined;
  while (true) {
    const page = admin.from("tenants").select("id").order("id").limit(500);
    const tenants = await (after === undefined ? page : page.gt("id", after));
    if (tenants.error) fail("list local companies", tenants);
    const lastTenant = tenants.data.at(-1);
    if (!lastTenant) return;

    const flags = await admin.from("feature_flags").upsert(tenants.data.map(({ id }) => ({
      tenant_id: id,
      flag_key: TAKEOFF_HAND_ANALYSIS_ENABLED_FLAG_KEY,
      enabled: true,
      value: null,
    })), { onConflict: "tenant_id,flag_key", ignoreDuplicates: true });
    if (flags.error) fail("enable hand measurement for local companies", flags);
    after = lastTenant.id;
  }
}

function defaultDependencies(): Dependencies {
  const checkout = process.cwd();
  return {
    checkout, homeDirectory: os.homedir(), environment: process.env, log: console.log,
    assertIgnored: (directory) => {
      const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: directory, encoding: "utf8" });
      const ignored = spawnSync("git", ["check-ignore", "-q", "--", envFile], { cwd: directory });
      if (top.status !== 0 || fs.realpathSync(top.stdout.trim()) !== directory || ignored.status !== 0) {
        throw new Error(`Expected a Git checkout with ${envFile} ignored at ${directory}.`);
      }
    },
    prepareConfig: (root, id) => prepareNativeStackConfig(path.join(root, "supabase"), id, new Set([3000, 3001, 3107])),
    acquireStart: async (ports) => {
      assertNativeRuntimeHost(currentNativeRuntimeHost());
      const leases: AppPortLease[] = [];
      const release = () => {
        for (const lease of leases) lease.release();
      };
      try {
        for (const port of ports) leases.push(reserveAppPort({ port, label: "persistent local Supabase startup" }));
        return release;
      } catch (error) {
        release();
        throw error;
      }
    },
    ensureAccounts,
    cli: (command, workdir) => {
      // The closed set of calls below contains only native/local commands.
      // Do not use the checkout as cwd: the CLI loads dotenv files.
      const result = spawnSync(resolveSupabaseCli(checkout), [...command, "--workdir", workdir], {
        cwd: workdir,
        env: { ...createLocalCiEnvironment(process.env), DO_NOT_TRACK: "1", SUPABASE_TELEMETRY_DISABLED: "1" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 32 * 1024 * 1024,
      });
      if (result.status === 0) return result.stdout;
      // CLI 3.0 keeps the registry after stop, but refuses the environment export.
      if (command[0] === "status" && /^The stack owner or primary database is unavailable for environment export\.$/m.test(result.stderr)) {
        return null;
      }
      // Start, status and migration failure streams can contain credentials or SQL.
      const reason = (result.error as NodeJS.ErrnoException | undefined)?.code ?? result.signal ?? result.status;
      throw new Error(`Supabase CLI ${command.slice(0, 2).join(" ")} failed (${reason}).`);
    },
  };
}

export async function runLocalDevSupabase(args: string[], dependencies = defaultDependencies()) {
  const { positionals: [action, ...extra], values } = parseArgs({
    args, allowPositionals: true,
    options: { checkout: { type: "string" }, yes: { type: "boolean" }, help: { type: "boolean" } },
  });
  assertNoRemoteSupabaseEnvironment(dependencies.environment);
  if (values.help) return dependencies.log(usage);
  if (extra.length || !["start", "status", "stop", "destroy"].includes(action) ||
    (values.checkout !== undefined && (action !== "start" || !values.checkout)) || (values.yes && action !== "destroy")) {
    throw new Error(usage);
  }
  if (action === "destroy" && !values.yes) throw new Error("Destroy requires --yes. It removes the local stack and its data.");

  const { cli, log } = dependencies;
  const checkout = fs.realpathSync(dependencies.checkout);
  const home = fs.realpathSync(dependencies.homeDirectory);
  const base = localDevStackDirectory(home);
  const active = path.join(base, "active");
  const registry = path.join(home, ".supabase", "stacks");
  const loginFile = path.join(active, "login.json");
  const ownerFile = path.join(active, "owner.json");
  const destinations = action === "start" ? [...new Set([
    checkout, ...(values.checkout ? [fs.realpathSync(values.checkout)] : []),
  ])].map((directory) => checkoutDestination(directory, dependencies.assertIgnored)) : [];
  if (action !== "start" && !entry(base)) return log("No persistent local Supabase stack.");
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(base) !== base) throw new Error("The persistent Supabase path must not traverse symlinks.");
  privateDirectory(base);
  const operations = path.join(base, "operations");
  fs.mkdirSync(operations, { recursive: true, mode: 0o700 });
  privateDirectory(operations);
  const operation = await acquireNativeStackSlot({
    directory: operations, label: `supabase:local ${action}`, limit: 1, listProcesses: () => [],
  });
  try {
    if (!entry(active)) {
      if (action !== "start") return log("No persistent local Supabase stack.");
      await prepareProject(base, active, dependencies);
    }
    privateDirectory(active);
    const owner: MigrationOwner = readOwner(ownerFile);
    const project = path.join(active, owner.projectId);
    const supabase = path.join(project, "supabase");
    privateDirectory(project);
    privateDirectory(supabase);
    if (sha256(readFile(path.join(supabase, "config.toml"), true)) !== owner.configHash) {
      throw new Error("The persistent Supabase config does not match the owned project identity.");
    }
    for (const folder of [project, supabase]) {
      if (fs.readdirSync(folder).some((file) => /^\.env(?:\.|$)/.test(file) || file === ".branches") ||
        entry(path.join(folder, ".temp", "project-ref"))) {
        throw new Error("The persistent Supabase workdir refuses dotenv files and linked project configuration.");
      }
    }

    let registered = nativeRegistryId(registry, project, owner.registryId);
    if (!registered && owner.registryId && action !== "destroy") {
      throw new Error(`The owned native registry entry is missing. ${rebuild}`);
    }
    if (action === "stop" || action === "destroy") {
      if (registered && !owner.registryId) throw new Error("Run start to finish recording the native stack identity before stopping or destroying it.");
      if (registered) cli(["stop", "--stack-id", registered], project);
      if (action === "stop") return log("Local Supabase stopped. Data and login kept.");
      if (registered) cli(["stack", "destroy", "--yes", "--stack-id", registered], project);
      if (nativeRegistryId(registry, project, owner.registryId)) throw new Error("The owned native registry entry still exists after destroy.");
      fs.rmSync(active, { recursive: true });
      return log("Destroyed the owned local Supabase stack and its login.");
    }

    let output = registered ? cli(["status", "--env", "--stack-id", registered], project) : null;
    if (action === "status") {
      if (output) checkedStatus(output, owner);
      log(`${output ? "Running" : "Stopped or unavailable"}: ${project}\nPrivate login file: ${loginFile}`);
      return;
    }
    const source = path.join(checkout, "supabase", "migrations");
    const migrations = new Map(fs.readdirSync(source).filter((file) => file.endsWith(".sql")).map((file) => {
      if (!migrationNamePattern.test(file)) throw new Error("Invalid migration filename in checkout.");
      return [file, readFile(path.join(source, file))];
    }));
    if (!migrations.size) throw new Error("No Supabase migrations found in the checkout.");

    const login = readDevLogins(loginFile);
    if (!output) {
      const release = await dependencies.acquireStart(Object.values(owner.ports));
      try {
        if (!owner.registryId) {
          // The host can appear before start returns its confirmed registry ID.
          owner.pendingRegistryId = localDevStackRegistryId(project);
          writeJson(ownerFile, owner);
        }
        cli(["start", "--runtime", "native"], project);
      } finally {
        try {
          registered = nativeRegistryId(registry, project, owner.registryId);
          if (registered && !owner.registryId) {
            owner.registryId = registered;
            delete owner.pendingRegistryId;
            writeJson(ownerFile, owner);
          }
        } finally {
          release();
        }
      }
      if (registered) output = cli(["status", "--env", "--stack-id", registered], project);
    }
    if (!output || !registered) throw new Error("Supabase did not report an active owned native stack.");
    owner.registryId = registered;
    delete owner.pendingRegistryId;
    writeJson(ownerFile, owner);
    const status = checkedStatus(output, owner);
    const profilesReady = path.join(active, "profiles-ready");
    applyMigrations(project, migrations, ownerFile, owner, cli);
    cli(["db", "query", localTakeoffAdmissionSql(registered)], project);
    if (!entry(profilesReady)) {
      const profiles = login.profiles ?? {
        engineer: newLogin("engineer-"),
        director: newLogin("director-"),
        viewer: newLogin("viewer-"),
      };
      if (!login.profiles) writeJson(loginFile, { ...login, profiles });
      await dependencies.ensureAccounts(status, login, profiles);
      if (!entry(path.join(active, "account-ready"))) writePrivateFile(path.join(active, "account-ready"), "ready\n");
      writePrivateFile(profilesReady, "ready\n");
    }
    await ensureHandAnalysisFlags(status);

    const dotenv = `NEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT=50\nNEXT_PUBLIC_SUPABASE_URL=${status.url}\nNEXT_PUBLIC_SUPABASE_ANON_KEY=${status.anonKey}\nSUPABASE_SERVICE_ROLE_KEY=${status.serviceRoleKey}\n`;
    for (const file of destinations) writePrivateFile(file, dotenv);
    log(`Local Supabase ready at ${status.url} (${migrations.size} migrations).\nPrivate login file: ${loginFile}\nWrote ${destinations.join(", ")}.`);
  } finally {
    operation.release();
  }
}

function checkedStatus(output: string, owner: OwnerRecord) {
  let status: LocalSupabaseStatus;
  try {
    status = parseLocalSupabaseStatus(output);
  } catch {
    throw new Error("Supabase status did not return valid credentials for a loopback API and database.");
  }
  const url = new URL(status.url);
  const loopback = ["127.0.0.1", "localhost", "[::1]"];
  if (url.protocol !== "http:" || !loopback.includes(url.hostname) || Number(url.port) !== owner.ports[54321] ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    ![status.anonKey, status.serviceRoleKey].every((key) => /^[a-zA-Z0-9_.-]+$/.test(key))) {
    throw new Error("Supabase status does not match the owned loopback API.");
  }
  if (status.databaseUrl && Number(new URL(status.databaseUrl).port) !== owner.ports[54322]) {
    throw new Error("Supabase status does not match the owned loopback database.");
  }
  return { ...status, url: url.origin };
}
