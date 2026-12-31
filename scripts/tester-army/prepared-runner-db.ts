import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createPhaseError, runLocalSupabaseCi, type NativeMigrationSource } from "../../src/test/local-supabase-ci";
import type { LocalSupabaseStatus } from "../../src/test/local-supabase-status";
import { assertNoRemoteSupabaseEnvironment, createLocalCiEnvironment } from "../../src/test/supabase-cli";
import { ARMY_DEFAULT_APP_PORT, ARMY_PR_BUILD_API_PORT } from "./application-environment";
import { resolveDelegatedDatabaseChecks } from "./database-checks";

type Options = NonNullable<Parameters<typeof runLocalSupabaseCi>[0]>;
const preparationLimitMs = 5 * 60_000;
const cleanupLimitMs = 120_000;
const journeyLimitMs = 90 * 60_000;

function privateDirectory() {
  const temp = process.env.RUNNER_TEMP;
  const directory = process.env.ARMY_PREPARED_DB_DIR;
  if (!temp || !directory || !path.isAbsolute(temp) || path.join(temp, "army-prepared-db") !== directory) {
    throw new Error("Runner database requires its private job directory");
  }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error("Runner database directory must be owned and private");
  }
  return directory;
}

/** Matrix siblings have different runner tracking IDs. A repeated attempt cannot consume an earlier stack. */
function identity() {
  const env = process.env;
  if (env.GITHUB_ACTIONS !== "true" || env.GITHUB_EVENT_NAME !== "pull_request" ||
      !env.GITHUB_RUN_ID || !env.GITHUB_RUN_ATTEMPT || !env.GITHUB_JOB || !env.RUNNER_TRACKING_ID) {
    throw new Error("Runner database requires a tracked pull request job");
  }
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
  return createHash("sha256").update(JSON.stringify([tree, fs.realpathSync("."), env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT,
    env.GITHUB_JOB, env.RUNNER_TRACKING_ID])).digest("hex");
}

function publish(directory: string, name: string, payload: unknown) {
  const temporary = path.join(directory, randomUUID());
  fs.writeFileSync(temporary, JSON.stringify(payload), { flag: "wx", mode: 0o600 });
  fs.renameSync(temporary, path.join(directory, name));
}

function read(directory: string, name: string) {
  return JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
}

async function until(test: () => boolean, timeout: number, description: string) {
  const deadline = Date.now() + timeout;
  while (!test()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await delay(120);
  }
}

function release(directory: string) {
  fs.closeSync(fs.openSync(path.join(directory, "release"), "a", 0o600));
}

/** The producer owns the native slot and always destroys its stack. Only test credentials are handed to its own job. */
export async function prepareRunnerDatabase() {
  const dir = privateDirectory();
  fs.mkdirSync(path.join(dir, "producer"), { mode: 0o700 });
  const began = Date.now();
  let destroyed = false;
  let migrationSource: NativeMigrationSource | undefined;
  let job: string | undefined;
  let status: Readonly<LocalSupabaseStatus> | undefined;
  let failure: unknown;
  let cancelled = false;
  const cancel = () => { cancelled = true; release(dir); };
  // Own these signals alongside the native guard. It stops at its next checkpoint, runs its
  // normal teardown, and returns here so private credentials disappear before the job exits.
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    job = identity();
    publish(dir, "identity", { job });
    if (resolveDelegatedDatabaseChecks(process.env) !== "rls-matrix") throw new Error("Runner database needs the PR database check");
    await runLocalSupabaseCi({
      reservedPorts: new Set([ARMY_DEFAULT_APP_PORT]), preferredApiPort: ARMY_PR_BUILD_API_PORT,
      delegatedDatabaseChecks: "rls-matrix", applicationOnly: true,
      useVerifiedStartupMigrations: (source) => { migrationSource = source; },
      onStackStarted: (started) => { status = started; },
      onCleanupCompleted: (complete) => { destroyed = complete; },
      runApplication: async (environment) => {
        if (!status || !migrationSource) throw new Error("Missing status or migration proof of initialized runner database");
        const access = Object.fromEntries(Object.entries(environment).filter(([name]) =>
          /^(?:RLS_E2E(?:_|$)|NEXT_PUBLIC_SUPABASE_|SUPABASE_SERVICE_ROLE_KEY$|E2E_ARMY_LOCAL_(?:DB_URL|PSQL)$)/u.test(name)));
        const ready = Date.now();
        publish(dir, "ready", { access, status, began, ready, job, migrationSource });
        console.log(`Runner database preinitialized with ${migrationSource}, inventory, types and local Auth in ${ready - began} ms.`);
        await until(() => fs.existsSync(path.join(dir, "release")), journeyLimitMs, "runner database release");
      },
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
    fs.rmSync(path.join(dir, "ready"), { force: true });
    const phase = failure instanceof Error ? /^Phase failed: ([a-z ]{1,55})(?::|$)/u.exec(failure.message)?.[1] : undefined;
    publish(dir, "closed", { success: !failure && !cancelled, cancelled, destroyed, job, phase: phase ?? "initialization or cleanup" });
  }
}

async function waitFor(dir: string, name: string) {
  await until(() => fs.existsSync(path.join(dir, name)) || fs.existsSync(path.join(dir, "closed")),
    preparationLimitMs, "native database initialization");
}

async function closeAndVerify(dir: string) {
  release(dir);
  await until(() => fs.existsSync(path.join(dir, "closed")), cleanupLimitMs, "owned native stack destruction");
  const closed = read(dir, "closed");
  if (closed.destroyed !== true) throw new Error("Runner database destruction was not confirmed");
  return closed;
}

/** Called by the final workflow step, even for an unselected shard. */
export async function cleanupRunnerDatabase() {
  if (!process.env.ARMY_PREPARED_DB_DIR || !fs.existsSync(process.env.ARMY_PREPARED_DB_DIR)) return;
  const dir = privateDirectory();
  await waitFor(dir, "identity");
  if (read(dir, "identity").job !== identity()) throw new Error("Refusing to release another runner database");
  const closed = await closeAndVerify(dir);
  if (!closed.success) console.log(`Runner database preparation failed during ${closed.phase}; destruction confirmed.`);
  fs.rmSync(dir, { recursive: true });
}

export async function withPreparedRunnerDatabase(options: Options, record: (receipt: {
  mode: string; job: string; migrationSource: NativeMigrationSource; initializationMs?: number; readyBeforeApplicationMs?: number; phase?: string;
}) => void) {
  assertNoRemoteSupabaseEnvironment(process.env);
  if (!options.runApplication || options.delegatedDatabaseChecks !== "rls-matrix") throw new Error("Prepared runner database requires a delegated application run");
  const dir = privateDirectory();
  const job = identity();
  await waitFor(dir, "identity");
  if (read(dir, "identity").job !== job) throw new Error("Runner database belongs to another job or revision");
  fs.mkdirSync(path.join(dir, "consumer"), { mode: 0o700 }); // one application only
  await waitFor(dir, "ready");
  if (fs.existsSync(path.join(dir, "closed"))) {
    const closed = read(dir, "closed");
    if (closed.job !== job || closed.success !== false || closed.cancelled || closed.destroyed !== true) {
      throw new Error("Prepared database did not offer a verified, safely destroyed initialization failure");
    }
    options.log?.(`Runner database preparation failed during ${closed.phase}; destruction confirmed, starting a fresh native reset.`);
    record({ mode: "fresh-reset", job, migrationSource: "native-reset", phase: closed.phase });
    return runLocalSupabaseCi(options);
  }
  try {
    const { access, status, ready, began, migrationSource, job: source } = read(dir, "ready");
    if (source !== job) throw new Error("Runner database receipt belongs to a different source");
    if (migrationSource !== "native-start" && migrationSource !== "native-reset") throw new Error("Missing native migration source");
    const receipt = { mode: "runner-preinitialized", job, migrationSource, initializationMs: ready - began, readyBeforeApplicationMs: Date.now() - ready };
    record(receipt);
    options.log?.(`Runner database preinitialized: ${migrationSource} verified, own job ${job}, ${receipt.initializationMs} ms.`);
    try { options.onStackStarted?.(status); }
    catch (error) { throw createPhaseError("read local status", error); }
    try { await options.runApplication({ ...createLocalCiEnvironment(process.env), ...access }); }
    catch (error) { throw createPhaseError("run application validation", error); }
  } finally {
    const closed = await closeAndVerify(dir);
    if (!closed.success) throw new Error("Runner database supervisor failed after handoff");
  }
}
