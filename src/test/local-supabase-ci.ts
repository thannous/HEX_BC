import { spawn, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";

import {
  acquireNativeStackSlot,
  cleanUpOnTerminationSignals,
  type NativeStackSlot,
  nativeStackWaitMs,
} from "@/test/native-stack-guard";
import { resolveNativePostgresTools } from "@/test/native-database-tools";
import {
  assertNoRemoteSupabaseEnvironment,
  createLocalCiEnvironment,
  PINNED_SUPABASE_CLI_VERSION,
  runSupabaseCli,
  SupabaseCliCommandError,
  type SupabaseEnvironment,
} from "@/test/supabase-cli";
import {
  inspectSupabaseMigrations,
  parseSupabaseMigrationList,
  isSupabaseSeedEnabled,
  validateAppliedMigrationRows,
} from "@/test/supabase-migrations";
import { verifyLocalDatabaseTypes } from "@/test/database-types";

import databaseIntegrationTests from "../../config/database-integration-tests.json";
import { leasedAppPorts } from "../../scripts/tester-army/app-port";

type RoleKey = "admin" | "engineer" | "viewer";

// Chromium's restricted HTTP ports above 1023; lower ports are never candidates.
// https://chromium.googlesource.com/chromium/src/+/refs/heads/main/net/base/port_util.cc
export const BROWSER_RESTRICTED_LOCAL_PORTS: ReadonlySet<number> = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6697, 10080,
]);

export interface NativeRuntimeHost {
  arch: string;
  glibcVersion?: string;
  platform: NodeJS.Platform;
  release: string;
  uid?: number;
}

function isAtLeast(version: string, minimum: [number, number]) {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > minimum[0] || (major === minimum[0] && minor >= minimum[1]);
}

/**
 * The Supabase native runtime runs each service as a local process, without a
 * container engine. Supabase supports it on Linux with glibc 2.35+ and on
 * macOS 14+ on Apple silicon, never as root. Fail before starting anything.
 */
export function assertNativeRuntimeHost(host: NativeRuntimeHost) {
  if (host.platform === "win32") {
    throw new Error(
      "The Supabase native runtime does not run on Windows: run `npm run db:ci:local` inside WSL (Ubuntu 22.04 or later) from a Linux checkout."
    );
  }
  if (host.platform === "linux") {
    if (!host.glibcVersion || !isAtLeast(host.glibcVersion, [2, 35])) {
      throw new Error(
        `The Supabase native runtime requires glibc 2.35 or later; this host has ${host.glibcVersion ?? "no glibc"}.`
      );
    }
  } else if (host.platform === "darwin") {
    if (host.arch !== "arm64") {
      throw new Error("The Supabase native runtime requires Apple silicon on macOS.");
    }
    // Darwin 23 is macOS 14.
    if (!isAtLeast(host.release, [23, 0])) {
      throw new Error("The Supabase native runtime requires macOS 14 or later.");
    }
  } else {
    throw new Error(`The Supabase native runtime does not support ${host.platform}.`);
  }
  if (host.uid === 0) {
    throw new Error("The Supabase native runtime refuses to run as root; use an ordinary account.");
  }
}

export function currentNativeRuntimeHost(): NativeRuntimeHost {
  const report = process.report?.getReport() as
    | { header?: { glibcVersionRuntime?: string } }
    | undefined;
  return {
    arch: process.arch,
    glibcVersion: report?.header?.glibcVersionRuntime,
    platform: process.platform,
    release: os.release(),
    uid: process.getuid?.(),
  };
}

/**
 * The runtime choice exists only once `[experimental] stack` is on. Insert it
 * into the existing table: a second `[experimental]` table makes config.toml
 * invalid. Line endings of the checkout are preserved.
 */
export function enableNativeStack(config: string) {
  const headers = config.match(/^\[experimental\]\r?$/gm) ?? [];
  if (headers.length > 1) {
    throw new Error("config.toml declares [experimental] more than once");
  }
  if (headers.length === 0) {
    const separator = config.endsWith("\n") ? "" : "\n";
    return `${config}${separator}\n[experimental]\nstack = true\n`;
  }
  return config.replace(
    /^\[experimental\](\r?)$/m,
    (_header, carriageReturn: string) =>
      `[experimental]${carriageReturn}\nstack = true${carriageReturn}`
  );
}

export interface LocalSupabaseStatus {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  databaseUrl?: string;
}

interface ProvisionedUsers {
  environment: SupabaseEnvironment;
  userIds: string[];
}

export type NativeMigrationSource = "native-start" | "native-reset";

interface IsolatedSupabaseProject {
  /** A newly created project with native migrations and no configured seed. */
  canUseStartupMigrations?: boolean;
  projectId: string;
  rootDirectory: string;
  /** The isolated ports written into its config.toml. */
  ports?: number[];
}

interface LocalSupabaseCiDependencies {
  /** Reserves one of the user's native-run slots before the project exists. */
  acquireStackSlot: () => Promise<NativeStackSlot>;
  ensureRuntime: () => void;
  environment: SupabaseEnvironment;
  reservedPorts: ReadonlySet<number>;
  log: (message: string) => void;
  /** Omit the administration UI and log viewer in a PR's private application stack only. */
  applicationOnly?: boolean;
  /** A PR runner may use the migrations applied by native start on its own newly created database. */
  useVerifiedStartupMigrations?: (source: NativeMigrationSource) => void;
  /** Lets a preinitializing runner offer a normal reset only after its resources were actually released. */
  onCleanupCompleted?: (destroyed: boolean) => void;
  /** Records the project before startup so a supervisor can stop and destroy that exact stack. */
  onProjectPrepared?: (project: Readonly<IsolatedSupabaseProject>) => void;
  /**
   * Called with the started stack's status, before its database is reset: work that needs only its URL and keys (the Army production
   * build) can run while the database checks run. The application itself
   * still starts only after pgTAP and the RLS matrix pass.
   */
  onStackStarted?: (status: Readonly<LocalSupabaseStatus>) => void;
  prepareProject: (reservedPorts: ReadonlySet<number>, environment: SupabaseEnvironment,
    options?: IsolatedProjectOptions) => Promise<IsolatedSupabaseProject>;
  /** The API port to take when it is free: the origin of a prebuilt Army build (scripts/tester-army/prebuilt-build.ts). */
  preferredApiPort?: number;
  provisionUsers: (
    status: LocalSupabaseStatus
  ) => Promise<ProvisionedUsers>;
  runRls: (environment: SupabaseEnvironment) => Promise<void>;
  /**
   * The integration tests that need the database itself (SQL fixtures through psql) besides PostgREST and Auth,
   * run by `db:ci:local` after the RLS matrix, never by an application validation.
   */
  runDatabaseIntegration: (environment: SupabaseEnvironment) => Promise<void>;
  runApplication?: (environment: SupabaseEnvironment) => Promise<void>;
  resolvePsql: () => string;
  removeProject: (project: IsolatedSupabaseProject) => void;
  supabase: (args: string[], capture?: boolean) => string;
  validateProject: () => string[];
  verifyMigrations: (output: string) => string[];
  verifyDatabaseTypes: (workdir: string) => void;
  /** File names under supabase/tests/database; the whole folder when absent. */
  pgTapFiles?: readonly string[];
  /** Join the isolated helpers before measuring ceilings on the primary stack. */
  pgTapGroup?: "helper" | (() => Promise<void>);
  skipRlsMatrix?: boolean;
  /**
   * The required check that runs pgTAP and the behavioral RLS matrix for this revision, when the caller is a job of
   * the same pull request (scripts/tester-army/database-checks.ts): this stack then skips both and still verifies
   * its migrations and generated types before the application starts.
   */
  delegatedDatabaseChecks?: string;
}

const PGTAP_DIRECTORY = path.join("supabase", "tests", "database");

/**
 * `db:ci:local [--files a.test.sql,b.test.sql] [--skip-rls]`. Each file is
 * named directly in supabase/tests/database (bare or with that prefix) and
 * must exist there: nothing else reaches `supabase test db`.
 */
export function parseLocalSupabaseCiArguments(argv: readonly string[], rootDirectory = process.cwd()) {
  const options: { pgTapFiles?: string[]; skipRlsMatrix?: boolean } = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--skip-rls") {
      options.skipRlsMatrix = true;
      continue;
    }
    if (argument !== "--files" && !argument.startsWith("--files=")) {
      throw new Error(`Unknown argument ${argument}: use --files a.test.sql,b.test.sql and --skip-rls`);
    }
    if (options.pgTapFiles) throw new Error("--files may be given only once");
    const value = argument === "--files" ? argv[++index] : argument.slice("--files=".length);
    const names = (value ?? "").split(",").map((name) => name.trim()).filter(Boolean);
    if (names.length === 0) throw new Error("--files requires a comma-separated list of pgTAP files");
    options.pgTapFiles = names.map((name) => {
      const file = name.startsWith("supabase/tests/database/") ? name.slice("supabase/tests/database/".length) : name;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.sql$/.test(file)) {
        throw new Error(`${name} is not a pgTAP file directly under supabase/tests/database`);
      }
      // lstat: a symlink could point outside the folder; the copied tree keeps it.
      const entry = fs.lstatSync(path.join(rootDirectory, PGTAP_DIRECTORY, file), { throwIfNoEntry: false });
      if (entry?.isSymbolicLink()) throw new Error(`${name} is a symbolic link, not a pgTAP file`);
      if (!entry?.isFile()) throw new Error(`${name} does not exist under supabase/tests/database`);
      return { file, identity: `${entry.dev}:${entry.ino}` };
    }).map(({ file, identity }, index, selected) => {
      // By file identity: FOO.test.sql and foo.test.sql are one file on a
      // case-insensitive filesystem (macOS default).
      if (selected.findIndex((other) => other.identity === identity) !== index) {
        throw new Error("A pgTAP file is listed twice in --files");
      }
      return file;
    });
  }
  return options;
}

function hostEphemeralPortRanges(): number[][] {
  if (process.platform === "linux") {
    const value = fs.readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").trim();
    if (!/^\d+\s+\d+$/.test(value)) throw new Error("Invalid host ephemeral port range");
    return [value.split(/\s+/).map(Number)];
  }
  if (process.platform === "darwin") {
    const result = spawnSync("/usr/sbin/sysctl", ["-n",
      "net.inet.ip.portrange.first", "net.inet.ip.portrange.last",
      "net.inet.ip.portrange.hifirst", "net.inet.ip.portrange.hilast",
      "net.inet.ip.portrange.lowfirst", "net.inet.ip.portrange.lowlast",
    ], { encoding: "utf8", timeout: 5_000, maxBuffer: 4096 });
    const values = result.stdout?.trim().split(/\s+/) ?? [];
    if (result.error || result.status !== 0 || values.length !== 6 || values.some((value) => !/^\d+$/.test(value))) {
      throw new Error("Could not read host ephemeral port ranges");
    }
    // Darwin permits descending ranges, including the default low-port range.
    return [0, 2, 4].map((index) => values.slice(index, index + 2).map(Number).sort((left, right) => left - right));
  }
  throw new Error("Host ephemeral port ranges require the supported native runtime host");
}

export async function findAvailablePort(
  reserved: ReadonlySet<number>,
  ephemeralRanges: ReadonlyArray<ReadonlyArray<number>>,
  /** Tried first when it is a candidate (the API port of a prebuilt Army build); otherwise the random search runs. */
  preferred?: number
) {
  if (ephemeralRanges.length === 0 || ephemeralRanges.some((range) => range.length !== 2 ||
    range.some((port) => !Number.isInteger(port) || port < 1 || port > 65535) || range[0] > range[1])) {
    throw new Error("Invalid host ephemeral port range");
  }
  const candidates = Array.from({ length: 65536 - 1024 }, (_, index) => index + 1024)
    .filter((port) => !reserved.has(port) && !BROWSER_RESTRICTED_LOCAL_PORTS.has(port) &&
      // CLI3 reserves backend ports 10000-19999 and automatic public listeners 20000-32767.
      // An automatic listener can start before our pinned inspector is registered.
      (port < 10000 || port > 32767) &&
      !ephemeralRanges.some(([first, last]) => port >= first && port <= last));
  const offset = candidates.length ? randomInt(candidates.length) : 0;
  const order = preferred !== undefined && candidates.includes(preferred) ? [preferred] : [];
  for (let index = 0; index < candidates.length; index += 1) order.push(candidates[(offset + index) % candidates.length]);
  for (const port of order) {
    const available = await new Promise<boolean>((resolve, reject) => {
      const server = net.createServer();
      server.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "EADDRINUSE") resolve(false);
        else reject(error);
      });
      server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
        server.close((error) => error ? reject(error) : resolve(true));
      });
    });
    if (available) return port;
  }
  throw new Error("No non-ephemeral Supabase port is available");
}

/** Full database jobs own pgTAP and its workbook. A prepared PR stack
 * delegates both to rls-matrix but always migrates and verifies its schema. */
export function prepareProjectInputs(sourceDirectory: string, targetDirectory: string, rootDirectory: string,
  environment: SupabaseEnvironment, applicationOnly = false) {
  fs.cpSync(
    path.join(sourceDirectory, "migrations"),
    path.join(targetDirectory, "migrations"),
    { recursive: true }
  );
  if (applicationOnly) return;
  // pg_prove reads its options in the database test directory of this private copy.
  const testsDirectory = path.join(targetDirectory, "tests");
  const databaseDirectory = path.join(testsDirectory, "database");
  fs.mkdirSync(databaseDirectory, { recursive: true });
  const proveConfig = path.join(databaseDirectory, ".proverc");
  fs.writeFileSync(proveConfig, "--timer\n--nocolor\n", { flag: "wx" });
  fs.cpSync(path.join(sourceDirectory, "tests"), testsDirectory, {
    recursive: true,
    filter: (_source, destination) => destination !== proveConfig,
  });
  // Parsing application inputs is a one-shot preparation step. Keep its
  // application imports out of the long-lived dev-loop supervisor's modules.
  const workbook = spawnSync(process.execPath, ["--import", "tsx", "src/test/large-estimate-workbook.ts", rootDirectory], {
    env: createLocalCiEnvironment(environment), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  if (workbook.error) throw workbook.error;
  if (workbook.status !== 0) throw new Error(`Large estimate fixture preparation failed: ${workbook.stderr.trim() || workbook.status}`);
}

interface IsolatedProjectOptions {
  /** The API port to take when it is free (the origin a prebuilt Army build was made for). */
  preferredApiPort?: number;
  /** No migrations, tests nor fixtures: a stack whose URL and keys alone are read (scripts/tester-army/army-build.ts). */
  bare?: boolean;
  applicationOnly?: boolean;
}

// Only the empty PR build stack can omit the mail, storage, realtime and
// edge services. All journey stacks keep them and the RLS stack uses the
// project's unmodified service selection.
export function applicationStackConfig(config: string, bare = false) {
  const app = config.replace(/^(\[(?:studio|analytics)\]\r?\nenabled = )true(\r?)$/gmu, "$1false$2");
  return bare ? app.replace(/^(\[(?:realtime|local_smtp|storage|edge_runtime)\]\r?\nenabled = )true(\r?)$/gmu, "$1false$2") : app;
}

/** A copy of the project configuration with ports reserved for a native stack. */
export async function prepareNativeStackConfig(
  sourceDirectory: string, projectId: string, additionalReservedPorts: ReadonlySet<number>, preferredApiPort?: number
) {
  const configuredPorts = [54320, 54321, 54322, 54323, 54324, 54327, 54329, 8083];
  // An Army application's port is reserved even before its journeys bind it.
  const reservedPorts = new Set([...configuredPorts, ...additionalReservedPorts, ...leasedAppPorts()]);
  const ephemeralRanges = hostEphemeralPortRanges();
  const ports: Record<number, number> = {};
  for (const configuredPort of configuredPorts) {
    const isolatedPort = await findAvailablePort(reservedPorts, ephemeralRanges,
      configuredPort === 54321 ? preferredApiPort : undefined);
    reservedPorts.add(isolatedPort);
    ports[configuredPort] = isolatedPort;
  }

  let config = fs.readFileSync(path.join(sourceDirectory, "config.toml"), "utf8");
  config = config.replace(/^project_id\s*=.*$/m, `project_id = "${projectId}"`);
  for (const configuredPort of configuredPorts) {
    config = config.replace(new RegExp(`\\b${configuredPort}\\b`, "g"), String(ports[configuredPort]));
  }
  config = enableNativeStack(config);
  if (!config.split(/\r?\n/).includes(`project_id = "${projectId}"`)) {
    throw new Error("Could not isolate the Supabase project ID");
  }
  for (const configuredPort of configuredPorts) {
    if (new RegExp(`\\b${configuredPort}\\b`).test(config) ||
      !new RegExp(`\\b${ports[configuredPort]}\\b`).test(config)) {
      throw new Error(`Could not isolate Supabase port configured at ${configuredPort}`);
    }
  }
  return { config, ports };
}

async function prepareIsolatedProject(additionalReservedPorts: ReadonlySet<number>, environment: SupabaseEnvironment,
  options: IsolatedProjectOptions = {}): Promise<IsolatedSupabaseProject> {
  const rootDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "miaouffrage-supabase-ci-")
  );
  const projectId = `miaouffrage-ci-${process.pid}-${crypto.randomUUID()}`;

  try {
    const sourceDirectory = path.join(process.cwd(), "supabase");
    const targetDirectory = path.join(rootDirectory, "supabase");
    fs.mkdirSync(targetDirectory, { recursive: true });
    if (options.bare) fs.mkdirSync(path.join(targetDirectory, "migrations"));
    else prepareProjectInputs(sourceDirectory, targetDirectory, rootDirectory, environment, options.applicationOnly);

    const { config, ports } = await prepareNativeStackConfig(sourceDirectory, projectId, additionalReservedPorts, options.preferredApiPort);
    fs.writeFileSync(path.join(targetDirectory, "config.toml"), options.applicationOnly ? applicationStackConfig(config, options.bare) : config, "utf8");
    return { projectId, rootDirectory, ports: Object.values(ports), canUseStartupMigrations: !options.bare && isSupabaseSeedEnabled(config) === false };
  } catch (error) {
    removeIsolatedProject({ projectId, rootDirectory });
    throw error;
  }
}

function removeIsolatedProject(project: IsolatedSupabaseProject) {
  const resolvedRoot = path.resolve(project.rootDirectory);
  const resolvedTemp = path.resolve(os.tmpdir());
  if (
    !resolvedRoot.startsWith(`${resolvedTemp}${path.sep}`) ||
    !path.basename(resolvedRoot).startsWith("miaouffrage-supabase-ci-")
  ) {
    throw new Error("Refusing to remove a non-isolated Supabase workdir");
  }
  fs.rmSync(resolvedRoot, { force: true, recursive: true });
}

function unquoteEnvironmentValue(value: string) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return JSON.parse(trimmed) as string;
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseLocalSupabaseStatus(output: string): LocalSupabaseStatus {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) {
      values.set(match[1], unquoteEnvironmentValue(match[2]));
    }
  }

  // `supabase status --env` names of the native runtime stack.
  const url = values.get("API_URL")?.trim();
  const anonKey = values.get("ANON_KEY")?.trim();
  const serviceRoleKey = values.get("SERVICE_ROLE_KEY")?.trim();
  if (!url || !anonKey || !serviceRoleKey) {
    throw new Error("Local Supabase status did not return all required values");
  }

  assertLoopbackSupabaseUrl(url);
  assertLocalApiKeyRole(anonKey, "anon", "sb_publishable_");
  assertLocalApiKeyRole(serviceRoleKey, "service_role", "sb_secret_");
  const databaseUrl = values.get("DB_URL")?.trim();
  if (databaseUrl) {
    try {
      const database = new URL(databaseUrl);
      if (!["postgres:", "postgresql:"].includes(database.protocol) ||
        database.hostname !== new URL(url).hostname || !database.port ||
        database.username !== "postgres" || !database.password ||
        database.pathname !== "/postgres" || database.search || database.hash) {
        throw new Error("invalid database route");
      }
    } catch {
      throw new Error("Local PostgreSQL status must target the owned loopback backend without routing parameters");
    }
  }
  return { url, anonKey, serviceRoleKey, ...(databaseUrl ? { databaseUrl } : {}) };
}

function resolveNativePsql() {
  return resolveNativePostgresTools().psql;
}

function assertLocalApiKeyRole(
  apiKey: string,
  expectedRole: "anon" | "service_role",
  opaquePrefix: string
) {
  if (apiKey.startsWith(opaquePrefix)) {
    return;
  }

  const parts = apiKey.split(".");
  if (parts.length !== 3) {
    throw new Error(`Local Supabase ${expectedRole} key has an unknown format`);
  }
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { role?: string };
    if (payload.role !== expectedRole) {
      throw new Error("role mismatch");
    }
  } catch {
    throw new Error(`Local Supabase key does not carry role ${expectedRole}`);
  }
}

export function assertLoopbackSupabaseUrl(value: string) {
  const url = new URL(value);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Local RLS tests refuse a non-loopback Supabase URL");
  }
}

function createAdminClient(status: LocalSupabaseStatus) {
  return createClient(status.url, status.serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

async function deleteLocalUsers(
  status: LocalSupabaseStatus,
  userIds: string[]
) {
  const client = createAdminClient(status);
  const failures: string[] = [];
  for (const userId of userIds) {
    const { error } = await client.auth.admin.deleteUser(userId);
    if (error) {
      failures.push(userId);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Could not delete ${failures.length} local Auth users`);
  }
}

async function provisionLocalUsers(
  status: LocalSupabaseStatus
): Promise<ProvisionedUsers> {
  const client = createAdminClient(status);
  const userIds: string[] = [];
  const environment: Record<string, string | undefined> = {};
  const roles: RoleKey[] = ["admin", "engineer", "viewer"];

  try {
    for (const role of roles) {
      const suffix = crypto.randomUUID();
      const email = `rls-${role}-${suffix}@example.test`;
      const password = `Rls-${crypto.randomUUID()}-A1!`;
      const { data, error } = await client.auth.admin.createUser({
        email,
        email_confirm: true,
        password,
      });
      if (error || !data.user?.id) {
        throw new Error(`Could not create local ${role} Auth user`);
      }
      userIds.push(data.user.id);
      const prefix = `RLS_E2E_${role.toUpperCase()}`;
      environment[`${prefix}_EMAIL`] = email;
      environment[`${prefix}_PASSWORD`] = password;
    }
  } catch (error) {
    await deleteLocalUsers(status, userIds);
    throw error;
  }

  return { environment, userIds };
}

function resolveVitestEntry(rootDirectory = process.cwd()) {
  const manifestPath = path.join(rootDirectory, "node_modules", "vitest", "package.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    bin?: { vitest?: string };
  };
  if (!manifest.bin?.vitest) {
    throw new Error("Installed Vitest package does not expose its CLI binary");
  }
  return path.resolve(path.dirname(manifestPath), manifest.bin.vitest);
}

interface RlsMatrixReport {
  numFailedTests?: number;
  numPassedTests?: number;
  numPendingTests?: number;
  numTodoTests?: number;
  numTotalTests?: number;
  success?: boolean;
  testResults?: Array<{
    assertionResults?: Array<{
      failureMessages?: string[];
      fullName?: string;
      status?: string;
      title?: string;
    }>;
    message?: string;
  }>;
}

function parseRlsMatrixReport(output: string) {
  for (const line of output.split(/\r?\n/).reverse()) {
    const trimmedLine = line.trim();
    if (!trimmedLine.startsWith("{")) {
      continue;
    }
    try {
      return JSON.parse(trimmedLine) as RlsMatrixReport;
    } catch {
    }
  }
  throw new Error("Local RLS matrix returned invalid JSON");
}

export function validateRlsMatrixReport(output: string) {
  const report = parseRlsMatrixReport(output);

  if (
    report.success !== true ||
    report.numTotalTests !== 2 ||
    report.numPassedTests !== 2 ||
    (report.numFailedTests ?? 0) !== 0 ||
    (report.numPendingTests ?? 0) !== 0 ||
    (report.numTodoTests ?? 0) !== 0
  ) {
    throw new Error("Local RLS matrix did not execute exactly two passing tests");
  }
}

export function validatePgTapReport(output: string, expectedFiles: number) {
  const counts = output.match(/^Files=(\d+), Tests=(\d+),/m);
  if (
    !Number.isSafeInteger(expectedFiles) ||
    expectedFiles <= 0 ||
    !counts ||
    Number(counts[1]) !== expectedFiles ||
    Number(counts[2]) <= 0 ||
    !/^Result: PASS\s*$/m.test(output)
  ) {
    throw new Error(
      `Local pgTAP did not execute all ${expectedFiles} SQL files with passing assertions`
    );
  }
}

export interface ChildProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/**
 * Runs a child without blocking this event loop. While a synchronous child
 * runs, pooled keep-alive sockets outlive the server's idle timeout unseen:
 * the next request goes out on a closed connection (UND_ERR_SOCKET).
 */
export function runChildProcess(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; maxBuffer: number }
) {
  return new Promise<ChildProcessResult>((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
    const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    let bytes = 0;
    let error: Error | undefined;
    for (const stream of ["stdout", "stderr"] as const) {
      child[stream].on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes <= options.maxBuffer) {
          output[stream].push(chunk);
        } else if (!error) {
          error = new Error(`Child output exceeded ${options.maxBuffer} bytes`);
          child.kill("SIGTERM");
        }
      });
    }
    const settle = (status: number | null) => resolve({
      status,
      stdout: Buffer.concat(output.stdout).toString("utf8"),
      stderr: Buffer.concat(output.stderr).toString("utf8"),
      ...(error ? { error } : {}),
    });
    child.once("error", (spawnError) => {
      error ??= spawnError;
      if (child.pid === undefined) settle(null);
    });
    child.once("close", settle);
  });
}

/**
 * On a real PostgREST under RLS: the analysis progress poll's job lanes (PR #694) and change marker, the statement
 * timeouts of the Data API roles and of PostgREST's own connections, the PostgREST cost of an affaire page with its
 * panels read on demand, and the takeoff activity marker of an affaire.
 */
export const DATABASE_INTEGRATION_TEST_FILES: readonly string[] = databaseIntegrationTests;

/**
 * Every integration test ran and passed: a test skipped by a lost gate, or a file that ran nothing, fails the step
 * instead of passing it with nothing proven.
 */
export function validateDatabaseIntegrationReport(output: string, files: readonly string[] = DATABASE_INTEGRATION_TEST_FILES) {
  if (!files.length) throw new Error("Empty database integration test inventory");
  let report: Omit<RlsMatrixReport, "testResults"> & { testResults?: Array<{ name?: string; assertionResults?: Array<{ status?: string }> }> };
  try {
    report = JSON.parse(output) as typeof report;
  } catch {
    throw new Error("Database integration tests returned no JSON report");
  }
  const ranEveryFile = files.every((file) => report.testResults?.some(({ name, assertionResults }) =>
    name?.endsWith(file) && (assertionResults?.length ?? 0) > 0 && assertionResults!.every(({ status }) => status === "passed")));
  if (report.success !== true || (report.numPassedTests ?? 0) === 0 || report.numPassedTests !== report.numTotalTests ||
    (report.numFailedTests ?? 0) !== 0 || (report.numPendingTests ?? 0) !== 0 || (report.numTodoTests ?? 0) !== 0 || !ranEveryFile) {
    throw new Error(`Database integration tests did not all run and pass: ${report.numPassedTests ?? 0} passed, `
      + `${report.numPendingTests ?? 0} skipped, ${report.numFailedTests ?? 0} failed of ${report.numTotalTests ?? 0}`);
  }
}

async function runDatabaseIntegrationTests(environment: SupabaseEnvironment) {
  if (!DATABASE_INTEGRATION_TEST_FILES.length) throw new Error("Empty database integration test inventory");
  const reportDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "miaouffrage-db-integration-"));
  const reportFile = path.join(reportDirectory, "report.json");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [resolveVitestEntry(), "run", "--project=node", ...DATABASE_INTEGRATION_TEST_FILES,
        "--reporter=default", "--reporter=json", `--outputFile.json=${reportFile}`], {
        cwd: process.cwd(),
        env: { ...environment, NODE_ENV: "test", MERGEONE_TEST_ANALYSIS_PROGRESS_PARITY: "1", MERGEONE_DATABASE_INTEGRATION: "1",
          MERGEONE_TEST_PLAN_PRESENCE_PARITY: "1" } as NodeJS.ProcessEnv,
        stdio: "inherit",
      });
      child.once("error", () => reject(new Error("Could not start the database integration tests")));
      child.once("close", (status) => status === 0 ? resolve() : reject(new Error(`Database integration tests failed (exit ${status})`)));
    });
    validateDatabaseIntegrationReport(fs.existsSync(reportFile) ? fs.readFileSync(reportFile, "utf8") : "");
  } finally {
    fs.rmSync(reportDirectory, { recursive: true, force: true });
  }
}

async function runRlsMatrix(environment: SupabaseEnvironment) {
  // Vitest 5 writes the JSON reporter to a file, not to stdout: name one per
  // run so the report read is this run's, never a stale `.vitest/` file.
  const reportDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "miaouffrage-rls-matrix-")
  );
  const reportFile = path.join(reportDirectory, "report.json");
  try {
    const result = await runChildProcess(
      process.execPath,
      [
        resolveVitestEntry(),
        "run",
        "--project=node",
        "src/lib/estimates/rls.e2e.test.ts",
        "--reporter=verbose",
        "--reporter=json",
        `--outputFile.json=${reportFile}`,
      ],
      {
        cwd: process.cwd(),
        env: environment as NodeJS.ProcessEnv,
        maxBuffer: 10 * 1024 * 1024,
      }
    );
    if (result.error) {
      throw new Error("Could not start the local RLS test process");
    }

    const report = fs.existsSync(reportFile)
      ? fs.readFileSync(reportFile, "utf8")
      : "";
    if (result.status !== 0) {
      throw new Error(formatSafeRlsFailure(report, result.stderr, environment));
    }
    validateRlsMatrixReport(report);
  } finally {
    fs.rmSync(reportDirectory, { recursive: true, force: true });
  }
}

function redactRlsEnvironmentValues(
  value: string,
  environment: SupabaseEnvironment
) {
  let redacted = value;
  for (const [name, secret] of Object.entries(environment)) {
    if (
      secret &&
      /(EMAIL|KEY|PASSWORD|SECRET|TOKEN|URL)/i.test(name)
    ) {
      redacted = redacted.replaceAll(secret, `[redacted:${name}]`);
    }
  }
  return redacted
    .replace(/eyJ[A-Za-z0-9._-]+/g, "[redacted:jwt]")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
}

function formatSafeRlsFailure(
  output: string,
  stderr: string,
  environment: SupabaseEnvironment
) {
  const details: string[] = [];
  try {
    const report = parseRlsMatrixReport(output);
    details.push(
      `total=${report.numTotalTests ?? 0} passed=${report.numPassedTests ?? 0} failed=${report.numFailedTests ?? 0} pending=${report.numPendingTests ?? 0} todo=${report.numTodoTests ?? 0}`
    );
    for (const testFile of report.testResults ?? []) {
      if (testFile.message) {
        details.push(testFile.message);
      }
      for (const assertion of testFile.assertionResults ?? []) {
        if (assertion.status !== "failed") {
          continue;
        }
        details.push(assertion.fullName ?? assertion.title ?? "failed assertion");
        details.push(...(assertion.failureMessages ?? []));
      }
    }
    if (stderr.trim()) {
      details.push(stderr);
    }
  } catch {
    details.push("Vitest JSON report was unavailable");
    if (stderr.trim()) {
      details.push(stderr);
    }
  }

  return redactRlsEnvironmentValues(details.join("\n"), environment).slice(
    0,
    4_000
  );
}

function defaultDependencies(): LocalSupabaseCiDependencies {
  return {
    acquireStackSlot: () => acquireNativeStackSlot({
      label: `local Supabase CI (${path.basename(process.argv[1] ?? "node")})`,
      waitMs: nativeStackWaitMs(),
    }),
    ensureRuntime: () => assertNativeRuntimeHost(currentNativeRuntimeHost()),
    environment: process.env,
    reservedPorts: new Set(),
    log: console.log,
    prepareProject: prepareIsolatedProject,
    provisionUsers: provisionLocalUsers,
    removeProject: removeIsolatedProject,
    runRls: runRlsMatrix,
    runDatabaseIntegration: runDatabaseIntegrationTests,
    resolvePsql: resolveNativePsql,
    supabase: (args, capture = false) =>
      runSupabaseCli(args, { capture, environment: process.env }),
    validateProject: () => inspectSupabaseMigrations().errors,
    verifyDatabaseTypes: verifyLocalDatabaseTypes,
    verifyMigrations: (output) => {
      const inventory = inspectSupabaseMigrations();
      const rows = parseSupabaseMigrationList(output);
      return [
        ...inventory.errors,
        ...(rows.length === 0
          ? ["migration list output was not recognized"]
          : []),
        ...validateAppliedMigrationRows(inventory.versions, rows),
      ];
    },
  };
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error));
}

const SAFE_DIAGNOSTIC_PHASES = new Set([
  "reserve native stack slot",
  "prepare isolated project",
  "start local stack",
  "reset local database",
  "verify migration inventory",
  "run statement budgets",
  "run pgTAP",
  "run behavioral RLS matrix",
]);

function elapsedSeconds(startedAt: number) {
  return ((Date.now() - startedAt) / 1000).toFixed(1);
}

/**
 * An error whose author guarantees a message free of credentials, account
 * identities and URLs. It is the only message a phase outside
 * SAFE_DIAGNOSTIC_PHASES surfaces; any other cause stays hidden.
 */
export class SafeDiagnosticError extends Error {
  override name = "SafeDiagnosticError";
}

// Error class names; machine codes in one case (Auth `email_exists`, undici
// `UND_ERR_SOCKET`, PostgREST `PGRST116`) or a SQLSTATE such as `22P02`.
// Supabase API keys (`sb_…`), JWTs, emails and URLs never match.
const SAFE_FAILURE_NAME = /^[A-Za-z][A-Za-z0-9]{0,47}$/;
const SAFE_FAILURE_CODE = /^(?!sb_)(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*|[0-9][0-9A-Z]{4})$/;

function safeFailureField(source: unknown, key: "name" | "code", pattern: RegExp) {
  const value = source && typeof source === "object" ? (source as Record<string, unknown>)[key] : undefined;
  return typeof value === "string" && value.length <= 48 && pattern.test(value) ? value : undefined;
}

/**
 * Identifies a Supabase client or fetch failure by its error name, HTTP
 * status, machine code and network cause. Messages, details and hints can
 * quote emails, row values or URLs, so they are never read.
 */
export function describeSafeFailure(error: unknown, status?: number) {
  const name = safeFailureField(error, "name", SAFE_FAILURE_NAME);
  const ownStatus = error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
  const httpStatus = [status, ownStatus].find((value): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 599);
  const code = safeFailureField(error, "code", SAFE_FAILURE_CODE);
  const cause = error && typeof error === "object" ? (error as { cause?: unknown }).cause : undefined;
  const causeName = safeFailureField(cause, "name", SAFE_FAILURE_NAME);
  const causeCode = safeFailureField(cause, "code", SAFE_FAILURE_CODE);
  const parts = [
    name,
    httpStatus === undefined ? undefined : `status=${httpStatus}`,
    code && `code=${code}`,
    causeName || causeCode ? `cause=${[causeName, causeCode].filter(Boolean).join(":")}` : undefined,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "unidentified failure";
}

/**
 * The end of a failed CLI command's stdout, then its stderr without the psql
 * NOTICE/INFO/DEBUG/LOG lines: 6,000 characters at most. pg_prove names the
 * failing file and test at the end of stdout, while psql writes one NOTICE
 * per pgTAP file to stderr, which alone filled the end of the joined output.
 */
function cliFailureExcerpt({ streams }: SupabaseCliCommandError) {
  // Redacted whole, then sliced: a slice could cut a secret the redaction then misses.
  const stderr = redactRlsEnvironmentValues(streams.stderr, {}).split(/\r?\n/)
    .filter((line) => !/\b(?:NOTICE|INFO|DEBUG\d?|LOG):\s/.test(line)).join("\n").trim().slice(-3_000);
  return [redactRlsEnvironmentValues(streams.stdout, {}).trim().slice(-(6_000 - stderr.length)), stderr].filter(Boolean).join("\n");
}

export function createPhaseError(phase: string, error: unknown) {
  const cause = asError(error);
  let detail = SAFE_DIAGNOSTIC_PHASES.has(phase) || cause instanceof SafeDiagnosticError ? `: ${cause.message}` : "";
  if (
    SAFE_DIAGNOSTIC_PHASES.has(phase) &&
    error instanceof SupabaseCliCommandError
  ) {
    detail += `\n${cliFailureExcerpt(error)}`;
  }
  return new Error(`Phase failed: ${phase}${detail}`, { cause });
}

/**
 * A native stack with no migrations, kept up while `work` runs, then destroyed (after a failure too): the Army build job
 * reads its URL and keys and builds the production application for them (scripts/tester-army/army-build.ts). It never
 * holds data, users or the application.
 */
export async function withBareLocalStack<T>(
  work: (status: Readonly<LocalSupabaseStatus>) => Promise<T>,
  overrides: Partial<Pick<LocalSupabaseCiDependencies, "acquireStackSlot" | "ensureRuntime" | "environment" | "log" |
    "prepareProject" | "removeProject" | "reservedPorts" | "supabase" | "preferredApiPort" | "applicationOnly">> = {}
): Promise<T> {
  const dependencies = { ...defaultDependencies(), ...overrides };
  assertNoRemoteSupabaseEnvironment(dependencies.environment);
  dependencies.ensureRuntime();
  const cliVersion = dependencies.supabase(["--version"], true).trim().split(/\r?\n/, 1)[0];
  if (cliVersion !== PINNED_SUPABASE_CLI_VERSION) {
    throw new Error(`Supabase CLI must be exactly ${PINNED_SUPABASE_CLI_VERSION}; received ${cliVersion}`);
  }
  const slot = await dependencies.acquireStackSlot();
  let project: IsolatedSupabaseProject | undefined;
  let started = false;
  let cleaned = false;
  const withWorkdir = (args: string[]) => [...args, "--workdir", project?.rootDirectory ?? ""];
  const destroy = () => {
    if (cleaned) return [];
    cleaned = true;
    const errors: Error[] = [];
    if (started && project) {
      for (const cleanupArgs of [["stop"], ["stack", "destroy", "--yes"]]) {
        try { dependencies.supabase(withWorkdir(cleanupArgs), true); } catch (error) { errors.push(asError(error)); }
      }
    }
    if (project) {
      try { dependencies.removeProject(project); } catch (error) { errors.push(asError(error)); }
    }
    slot.release();
    return errors;
  };
  const removeSignalHandlers = cleanUpOnTerminationSignals(() => { destroy(); });
  try {
    project = await dependencies.prepareProject(dependencies.reservedPorts, dependencies.environment, {
      bare: true, ...(dependencies.applicationOnly ? { applicationOnly: true } : {}),
      ...(dependencies.preferredApiPort ? { preferredApiPort: dependencies.preferredApiPort } : {}),
    });
    slot.recordStack(project.rootDirectory);
    started = true;
    dependencies.supabase(withWorkdir(["start", "--runtime", "native"]), true);
    return await work(parseLocalSupabaseStatus(dependencies.supabase(withWorkdir(["status", "--env"]), true)));
  } finally {
    removeSignalHandlers();
    for (const error of destroy()) dependencies.log(`Cleanup of the bare local stack failed: ${error.message}`);
  }
}

export async function runLocalSupabaseCi(
  overrides: Partial<LocalSupabaseCiDependencies> = {}
): Promise<void> {
  const dependencies = { ...defaultDependencies(), ...overrides };
  assertNoRemoteSupabaseEnvironment(dependencies.environment);
  if (dependencies.pgTapGroup && (!dependencies.pgTapFiles?.length || dependencies.runApplication || dependencies.onStackStarted ||
    Boolean(dependencies.skipRlsMatrix) !== (dependencies.pgTapGroup === "helper"))) {
    throw new Error("Invalid isolated pgTAP group");
  }
  if (dependencies.skipRlsMatrix && dependencies.runApplication) {
    throw new Error("--skip-rls applies to db:ci:local only, never to an application validation");
  }
  if (dependencies.delegatedDatabaseChecks !== undefined && (!dependencies.delegatedDatabaseChecks.trim() ||
    !dependencies.runApplication || dependencies.pgTapFiles || dependencies.skipRlsMatrix)) {
    throw new Error("Only a complete application validation can delegate pgTAP and the RLS matrix, to a named check");
  }

  const projectErrors = dependencies.validateProject();
  if (projectErrors.length > 0) {
    throw new Error(projectErrors.join("\n"));
  }
  dependencies.ensureRuntime();

  // The captured CLI output appends stderr update notices after stdout.
  const cliVersion = dependencies.supabase(["--version"], true).trim().split(/\r?\n/, 1)[0];
  if (cliVersion !== PINNED_SUPABASE_CLI_VERSION) {
    throw new Error(
      `Supabase CLI must be exactly ${PINNED_SUPABASE_CLI_VERSION}; received ${cliVersion}`
    );
  }

  let primaryError: Error | undefined;
  let slot: NativeStackSlot | undefined;
  let interrupted: NodeJS.Signals | undefined;
  let cleanedUp = false;
  let startAttempted = false;
  let project: IsolatedSupabaseProject | undefined;
  let status: LocalSupabaseStatus | undefined;
  let provisioned: ProvisionedUsers | undefined;
  const cleanupErrors: Error[] = [];
  let activePhase = "preflight";
  // A signal the caller owns (Army dev modes) stops the run at the next phase.
  let cancelRequested: NodeJS.Signals | undefined;
  const checkpoint = (phase: string) => {
    if (cancelRequested) throw new SafeDiagnosticError(`Interrupted by ${cancelRequested} before ${phase}`);
    activePhase = phase;
  };
  const withWorkdir = (args: string[]) => [
    ...args,
    "--workdir",
    project?.rootDirectory ?? "",
  ];
  const resetDatabase = () => {
    checkpoint("reset local database");
    const startedAt = Date.now();
    dependencies.supabase(withWorkdir(["db", "reset", "--local"]), true);
    dependencies.log(`Local database reset completed in ${elapsedSeconds(startedAt)} s.`);
  };
  const verifyMigrationInventory = () => {
    activePhase = "verify migration inventory";
    const migrationOutput = dependencies.supabase(
      withWorkdir([
        "migration",
        "list",
        "--local",
        "--output-format",
        "json",
      ]),
      true
    );
    const migrationErrors = dependencies.verifyMigrations(migrationOutput);
    if (migrationErrors.length > 0) {
      throw new Error(migrationErrors.join("\n"));
    }
    dependencies.log("Local migration inventory matches the repository.");
  };

  // Auth users and domain rows live only in this disposable stack. Deleting
  // users through Auth first can invoke application cascades and immutable
  // audit guards; destroying the stack is the authoritative cleanup boundary.
  // A native `stop` keeps the stack's data, so the destroy always follows,
  // even when the stop failed. Runs once: from `finally` or from a signal.
  const destroyStack = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (startAttempted && project) {
      for (const cleanupArgs of [["stop"], ["stack", "destroy", "--yes"]]) {
        try {
          dependencies.supabase(withWorkdir(cleanupArgs), true);
        } catch (error) {
          cleanupErrors.push(asError(error));
        }
      }
    }
    if (project) {
      try {
        dependencies.removeProject(project);
      } catch (error) {
        cleanupErrors.push(asError(error));
      }
    }
    slot?.release();
  };
  const removeSignalHandlers = cleanUpOnTerminationSignals((signal) => {
    interrupted = signal;
    dependencies.log(`${signal} received: destroying the local Supabase stack.`);
    destroyStack();
    // The process ends right after: report what could not be cleaned now.
    for (const error of cleanupErrors) dependencies.log(`Cleanup failed after ${signal}: ${error.message}`);
  }, process, (signal) => {
    cancelRequested ??= signal;
  });
  const pgTapFiles = dependencies.pgTapFiles;
  if (dependencies.pgTapGroup) {
    dependencies.log(`Isolated pgTAP group of ${pgTapFiles!.length} files.`);
  } else if (pgTapFiles || dependencies.skipRlsMatrix) {
    dependencies.log(
      `Partial run (${pgTapFiles ? `pgTAP: ${pgTapFiles.join(", ")}` : "every pgTAP file"}; ` +
      `RLS matrix ${dependencies.skipRlsMatrix ? "skipped" : "kept"}): not a full db:ci:local proof.`
    );
  }

  try {
    checkpoint("reserve native stack slot");
    slot = await dependencies.acquireStackSlot();
    checkpoint("prepare isolated project");
    const options: IsolatedProjectOptions = {};
    if (dependencies.preferredApiPort !== undefined) options.preferredApiPort = dependencies.preferredApiPort;
    if (dependencies.applicationOnly && dependencies.delegatedDatabaseChecks === "rls-matrix" && dependencies.useVerifiedStartupMigrations) {
      options.applicationOnly = true;
    }
    project = Object.keys(options).length
      ? await dependencies.prepareProject(dependencies.reservedPorts, dependencies.environment, options)
      : await dependencies.prepareProject(dependencies.reservedPorts, dependencies.environment);
    slot.recordStack(project.rootDirectory);
    dependencies.onProjectPrepared?.({ ...project });
    if (interrupted) throw new Error(`Interrupted by ${interrupted} before the stack started`);
    startAttempted = true;
    checkpoint("start local stack");
    // Postgres starts eagerly; Auth and the Data API start on their first request.
    dependencies.supabase(withWorkdir(["start", "--runtime", "native"]), true);
    dependencies.log("Local Supabase stack started.");
    if (dependencies.onStackStarted) {
      checkpoint("read local status");
      dependencies.onStackStarted({ ...parseLocalSupabaseStatus(
        dependencies.supabase(withWorkdir(["status", "--env"]), true)
      ) });
    }

    const projectRoot = project.rootDirectory;
    const verifySchema = () => {
      verifyMigrationInventory();
      checkpoint("verify generated database types");
      dependencies.verifyDatabaseTypes(projectRoot);
      dependencies.log("Generated database types match the migrated local schema.");
    };
    let migrationSource: NativeMigrationSource = "native-reset";
    // Helpers need the verified fresh schema only. The primary still exercises db reset.
    if (project.canUseStartupMigrations && (dependencies.pgTapGroup === "helper" ||
        (dependencies.useVerifiedStartupMigrations && dependencies.delegatedDatabaseChecks === "rls-matrix"))) {
      try {
        verifySchema();
        migrationSource = "native-start";
        dependencies.log("The new native stack started with the complete repository schema.");
      } catch {
        dependencies.log("Initial native schema could not be verified; running the normal database reset.");
      }
    }
    if (migrationSource === "native-reset") {
      resetDatabase();
      verifySchema();
    }
    dependencies.useVerifiedStartupMigrations?.(migrationSource);

    if (dependencies.delegatedDatabaseChecks) {
      dependencies.log(`Database pgTAP tests and behavioral RLS matrix delegated to ${dependencies.delegatedDatabaseChecks}: not run on this stack.`);
    } else {
      checkpoint("run pgTAP");
      const pgTapDirectory = path.join(project.rootDirectory, PGTAP_DIRECTORY);
      const pgTapOutput = dependencies.supabase(withWorkdir([
        "test",
        "db",
        "--local",
        ...(pgTapFiles ? pgTapFiles.map((file) => path.join(pgTapDirectory, file)) : [pgTapDirectory]),
      ]), true);
      const expectedTestFiles = pgTapFiles?.length ?? fs.readdirSync(
        path.join(process.cwd(), PGTAP_DIRECTORY)
      ).filter((file) => file.endsWith(".sql")).length;
      validatePgTapReport(pgTapOutput, expectedTestFiles);
      dependencies.log(pgTapOutput.trim());
      dependencies.log("Database pgTAP tests passed.");
      if (typeof dependencies.pgTapGroup === "function") await dependencies.pgTapGroup();
      // Lot 3.1: the owner's CI/production maxima (a 1 000-operation copy into a v3: 3,5 s), single runs asserted
      // wherever the database checks run alone, CI included (E2E RLS Matrix). A caller that starts work alongside them
      // (onStackStarted: the Army production build) skips them: the same probe measured that build's load too, up to
      // 5,6 s (docs/testing/lot3-1-v3-copy-scale.md).
      if (dependencies.pgTapGroup === "helper") {
        dependencies.log("CI statement ceilings run on the primary stack after this group exits.");
      } else if (dependencies.onStackStarted) {
        dependencies.log("CI statement ceilings skipped: work started alongside the database checks.");
      } else {
        checkpoint("run CI statement ceilings");
        const ceilingOutput = dependencies.supabase(withWorkdir([
          "test",
          "db",
          "--local",
          path.join(project.rootDirectory, "supabase", "tests", "ceiling"),
        ]), true);
        validatePgTapReport(ceilingOutput, fs.readdirSync(
          path.join(process.cwd(), "supabase", "tests", "ceiling")
        ).filter((file) => file.endsWith(".sql")).length);
        dependencies.log(ceilingOutput.trim());
        dependencies.log("CI statement ceilings passed.");
      }
      // Wall-clock budgets are opt-in on an identified native host; a single-run
      // CI timing depends on the runner class drawn
      // (docs/testing/large-estimate-statement-budget.md).
      if (dependencies.pgTapGroup !== "helper" && dependencies.environment.DB_CI_STATEMENT_BUDGET === "enforce") {
        activePhase = "run statement budgets";
        const budgetOutput = dependencies.supabase(withWorkdir([
          "test",
          "db",
          "--local",
          path.join(project.rootDirectory, "supabase", "tests", "budget"),
        ]), true);
        validatePgTapReport(budgetOutput, fs.readdirSync(
          path.join(process.cwd(), "supabase", "tests", "budget")
        ).filter((file) => file.endsWith(".sql")).length);
        dependencies.log(budgetOutput.trim());
        dependencies.log("Statement budgets passed.");
      }
    }

    if (dependencies.skipRlsMatrix) {
      dependencies.log("Behavioral RLS matrix skipped (--skip-rls).");
    } else {
      checkpoint("read local status");
      status = parseLocalSupabaseStatus(
        dependencies.supabase(withWorkdir(["status", "--env"]), true)
      );
      checkpoint("provision local Auth users");
      provisioned = await dependencies.provisionUsers(status);
      const localEnvironment = {
        ...createLocalCiEnvironment(dependencies.environment),
        ...provisioned.environment,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: status.anonKey,
        NEXT_PUBLIC_SUPABASE_URL: status.url,
        RLS_E2E: "1",
        RLS_E2E_EPHEMERAL: "1",
        RLS_E2E_LOCAL: "1",
        SUPABASE_SERVICE_ROLE_KEY: status.serviceRoleKey,
      };
      if (!dependencies.delegatedDatabaseChecks) {
        checkpoint("run behavioral RLS matrix");
        if (!status.databaseUrl) throw new Error("Local PostgreSQL status is missing for the RLS fixtures");
        // Its estimates are on engine 1, which only the database owner can still insert.
        await dependencies.runRls({
          ...localEnvironment,
          E2E_ARMY_LOCAL_DB_URL: status.databaseUrl,
          E2E_ARMY_LOCAL_PSQL: dependencies.resolvePsql(),
        });
        dependencies.log("Behavioral RLS matrix passed.");
      }
      if (!dependencies.runApplication) {
        checkpoint("run database integration tests");
        if (!status.databaseUrl) throw new Error("Local PostgreSQL status is missing for the integration fixtures");
        const started = Date.now();
        await dependencies.runDatabaseIntegration({
          ...localEnvironment,
          E2E_ARMY_LOCAL_DB_URL: status.databaseUrl,
          E2E_ARMY_LOCAL_PSQL: dependencies.resolvePsql(),
        });
        dependencies.log(`Database integration tests passed in ${Math.round((Date.now() - started) / 1000)} s.`);
      }
      if (dependencies.runApplication) {
        checkpoint("run application validation");
        if (!status.databaseUrl) throw new Error("Local PostgreSQL status is missing for the application fixtures");
        await dependencies.runApplication({
          ...localEnvironment,
          E2E_ARMY_LOCAL_DB_URL: status.databaseUrl,
          E2E_ARMY_LOCAL_PSQL: dependencies.resolvePsql(),
        });
        dependencies.log("Application validation passed.");
      }
    }
  } catch (error) {
    primaryError = createPhaseError(activePhase, error);
  } finally {
    destroyStack();
    removeSignalHandlers();
    dependencies.onCleanupCompleted?.(cleanupErrors.length === 0);
  }

  if (interrupted && !primaryError) primaryError = new Error(`Interrupted by ${interrupted}; the local stack was destroyed`);
  if (primaryError || cleanupErrors.length > 0) {
    throw new AggregateError(
      [primaryError, ...cleanupErrors].filter(Boolean),
      primaryError?.message ?? "Local Supabase CI cleanup failed"
    );
  }
}
