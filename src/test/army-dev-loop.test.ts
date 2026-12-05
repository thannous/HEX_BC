// Isolation guard for the opt-in TesterArmy iteration loop
// (scripts/tester-army/dev-loop.ts, docs/testing/tester-army-local-development.md).
//
// The loop keeps one owned native stack and one production build between
// journey runs. No journey can observe its bookkeeping: a journey passes just
// as well on a stale build, an orphaned stack or a leaked key. Ways the loop
// could fail, each pinned below:
// 1. two supervisors claim one checkout and share its .build/tester-army build;
// 2. a dead supervisor, or a recycled pid now running something else, is
//    taken for a live loop (stop then skips the orphaned stack), or a live
//    loop is taken for a stale one (stop destroys a stack in use), also when
//    the checkout is reached through a symbolic link;
// 3. a key, a database URL or the account address reaches the state file;
// 4. a journey-only change triggers a rebuild, or an application change, a
//    deleted source or a build replaced by another run in this checkout does
//    not, or an iteration reads its sources from another checkout than its
//    own: the iteration then exercises other code than the checkout;
// 5. the Army production build type-checks a file outside the rebuild hash,
//    so a skipped rebuild would skip a check a qualification run performs;
// 6. migrations or supabase/config.toml change under a running loop and the
//    iterations keep running against the schema of the start;
// 7. stop removes a directory it does not own, destroys a stack another
//    session prepared (a corrupted or foreign state), or reports a destroyed
//    stack while one of its ports still listens;
// 8. the command line accepts an ambiguous or unfiltered selection, an
//    invalid pattern, a repeated option, an out-of-range TTL or a forbidden
//    port;
// 9. a dead supervisor's workdir is gone (a WSL restart empties /tmp) while
//    its native registry entry and data remain: stop reports the stack
//    destroyed and deletes the only record of it (also when the registry
//    holds the resolved path, as macOS /private/var), or a supervisor
//    releases its state although `stack destroy` failed;
// 10. a failed state write during a run leaves the supervisor busy forever,
//    disarms its idle TTL or replaces the iteration's result;
// 11. an iteration's raw SDK archive under .e2e/army/critical/runs/ reads as
//    a qualifying critical run, or a qualifying run starts in a checkout
//    whose loop shares its .e2e/army output;
// 12. the supervisor entry (`e2e:army:ci -- dev-loop`) binds a shared-stack
//    port, or takes a journey filter it then ignores, that only the `start`
//    client refuses;
// 13. the supervisor's own modules change under a running loop: an iteration
//    then records the current checkout but applies the checks loaded at start.
// 14. a state copied or restored into another checkout while its loop runs
//    is taken for this checkout's: stop signals the other checkout's
//    supervisor, run drives its socket, cleanup removes its socket or stack;
// 15. a migration or config.toml edit made after an iteration's preflight
//    reaches the journeys, which run against the schema of the start. While
//    it builds, build-local.mjs refuses only an edit to a tracked file,
//    through `git diff HEAD`; supabase/ is outside its untracked scopes, so a
//    migration added during the build, like any edit before its first or
//    after its last snapshot, is refused only by the pre-journey recheck;
// 16. after a SIGKILL during an iteration, the journey process and its
//    `next start` survive on the application port while stop reports the
//    loop closed and deletes its state;
// 17. a no-rebuild iteration's evidence names a build whose manifest and
//    inputs only the in-memory session summary held, lost with a killed
//    supervisor;
// 18. an unreadable, malformed or unpermitted registry entry is skipped, so
//    the proof reports the registry clear and deletes the only recovery state;
// 19. the closure proof requires the application port closed while the loop
//    owns no listener there: a `start` on a port another process holds, or an
//    idle loop next to an unrelated listener, then leaves a cleanup-failed
//    state that blocks every Army suite of the checkout and hides the real
//    cause, while a loop killed during its journeys must still keep its state
//    until the port closes;
// 20. a state whose recorded checkout no longer exists (moved or renamed) is
//    called a copy, which steers the operator into deleting the only record
//    of a native stack instead of recovering it;
// 21. the registry entry another session's `stack destroy` leaves behind (an
//    empty data/, no state.json) is taken for this stack: every stop stays
//    cleanup-failed until someone deletes other sessions' entries by hand.
//    Its name, the CLI's hash of another root, proves it foreign; an entry
//    named after this root's hash, or not named by a hash, still blocks (18).
// 22. the shell this stack's own `stack destroy` leaves (named after its root,
//    no state.json, empty directories only) keeps every stop cleanup-failed
//    until someone removes it by hand; or the proof removes more than empty
//    directories, an entry holding a file or another session's entry, or
//    removes it before the workdir, the ports and every stack host naming it
//    are proven gone.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanUpAbandonedLoop, runDevLoopSession } from "../../scripts/tester-army/dev-loop";
import {
  applicationSourceDigest,
  createLoopState,
  decideRebuild,
  DEV_LOOP_ITERATION_SCOPE,
  DEV_LOOP_STATE_SCHEMA,
  DEV_LOOP_SUPERVISOR_ENTRY,
  findRegisteredStack,
  inspectRegistry,
  listeningPorts,
  type LoopState,
  type LoopStateStore,
  markIterationArchive,
  ownsRecordedProject,
  proveStackDestroyed,
  readLoopState,
  removeOwnedTemporaryDirectory,
  stackInputsDigest,
  supervisorModulesDigest,
  writeLoopState,
} from "../../scripts/tester-army/dev-loop-state";
import { buildSourceEvidence, buildSourceScopes, prepareArmyTypeScriptConfig } from "../../scripts/tester-army/local-recipe-common.mjs";
import { inspectRegistryShell, nativeStackRegistryId, removeRegistryShell } from "./local-dev-supabase-owner";
import { nativeStackHostsFor } from "./native-stack-guard";

const root = process.cwd();
const temporary: string[] = [];

function temporaryDirectory(prefix = "army-dev-loop-unit-") {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporary.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function write(checkout: string, file: string, contents: string) {
  fs.mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
  fs.writeFileSync(path.join(checkout, file), contents);
}

// Without GIT_DIR and the like that a hook exports, the fixture commits land in `checkout`, never in the repository running the suite.
const fixtureGitEnvironment: NodeJS.ProcessEnv = { ...process.env };
for (const name of Object.keys(fixtureGitEnvironment)) if (name.startsWith("GIT_")) delete fixtureGitEnvironment[name];

function git(checkout: string, ...args: string[]) {
  const result = spawnSync("git", ["-c", "user.email=army@example.invalid", "-c", "user.name=army", "-c", "commit.gpgsign=false", ...args],
    { cwd: checkout, encoding: "utf8", env: fixtureGitEnvironment });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * A Git checkout this file owns, `files` committed. The real checkout changes
 * under the suite (other work edits, checks out or stashes it), and Git then
 * fails, or lists a file that is gone by the time it is read.
 */
function gitCheckout(files: Record<string, string>, prefix?: string) {
  const checkout = temporaryDirectory(prefix);
  for (const [file, contents] of Object.entries(files)) write(checkout, file, contents);
  git(checkout, "init", "-q");
  git(checkout, "add", "-A");
  git(checkout, "commit", "-q", "--no-verify", "-m", "fixture");
  return checkout;
}

function loopState(overrides: Partial<LoopState> = {}): LoopState {
  const now = Date.now();
  return {
    schemaVersion: DEV_LOOP_STATE_SCHEMA,
    loopId: "5f0c7a52-0d4e-4d39-9d2c-4a1f7f6c2b10",
    status: "ready",
    checkout: root,
    supervisor: { pid: process.pid },
    appOrigin: "http://localhost:3118",
    ttlMinutes: 60,
    startedAt: new Date(now - 60_000).toISOString(),
    lastActivityAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 3_600_000).toISOString(),
    evidence: ".e2e/army/ci/2026-10-18T00-00-00-000Z-dev-loop",
    stack: { projectId: "miaouffrage-ci-1-abcd1234", rootDirectory: "/tmp/miaouffrage-supabase-ci-abc", ports: [16001, 16002] },
    iterations: 0,
    ...overrides,
  };
}

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function within<T>(promise: Promise<T>, milliseconds: number, what: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} within ${milliseconds} ms`)), milliseconds); }),
  ]);
}

async function closedPort() {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

/** Every message the supervisor sends for one request, until it closes the connection. */
function request(socketPath: string, body: Record<string, unknown>) {
  return new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(`${JSON.stringify(body)}\n`));
    socket.on("data", (chunk: string) => { buffer += chunk; });
    socket.once("error", reject);
    socket.once("close", () => resolve(buffer.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)));
  });
}

/**
 * A supervisor session on a Git checkout of its own: fake supervisor modules,
 * one migration, one application source, one journey, a build stub that
 * records the checkout's sources as build-local.mjs does, and journeys that
 * only record their call. The stub calls `afterBuild` with its call count,
 * 1 being the start. The application port is closed when the session opens.
 */
async function openSession(options: {
  afterBuild?: (count: number, checkout: string) => void;
} = {}) {
  const checkout = gitCheckout({
    "supabase/migrations/001_base.sql": "create table a ();\n",
    "supabase/config.toml": "project_id = \"miaouffrage\"\n",
    [DEV_LOOP_SUPERVISOR_ENTRY]: "import { session } from \"./tester-army/dev-loop\";\nvoid session;\n",
    "scripts/tester-army/dev-loop.ts": "export const session = 1;\n",
    "src/app/page.tsx": "export default function Page() { return null; }\n",
    "e2e/army/local/hub.e2e.ts": "export {};\n",
  }, "army-dev-loop-session-");
  write(checkout, ".build/tester-army/next/BUILD_ID", "build-unit\n");
  const appOrigin = `http://localhost:${await closedPort()}`;
  let current = loopState({
    checkout, status: "starting", expiresAt: null, appOrigin,
    stackInputsSha256: await stackInputsDigest(checkout), supervisorModulesSha256: supervisorModulesDigest(checkout),
  });
  const store = {
    get current() { return current; },
    update(patch: Partial<LoopState>) {
      current = { ...current, ...patch };
    },
    release() { /* the caller removes the state */ },
  } as unknown as LoopStateStore;
  const controller = new AbortController();
  const journeys: string[] = [];
  let buildCount = 0;
  const session = runDevLoopSession({
    root: checkout, store, signal: controller.signal, ttlMinutes: 60,
    sessionEvidence: temporaryDirectory(),
    sessionManifest: { command: ["unit"], startedAt: new Date().toISOString(), appOrigin, workers: 1, fixtures: {}, database: {} },
    redact: (value) => value,
    build: async () => {
      write(checkout, ".e2e/army/recipes/builds/unit/manifest.json", JSON.stringify({
        buildId: "build-unit", sourceChangedDuringBuild: false, inputs: (await buildSourceEvidence(checkout)).inputs,
      }));
      buildCount += 1;
      options.afterBuild?.(buildCount, checkout);
    },
    journeys: async (context) => {
      journeys.push(context.grep ?? context.files.join(","));
    },
    finalize: (context) => { fs.writeFileSync(path.join(context.evidence, "manifest.json"), JSON.stringify(context.manifest)); },
  });
  session.catch(() => { /* asserted by the caller */ });
  for (let attempt = 0; !(current.status === "ready" && current.socket) && attempt < 500; attempt += 1) await sleep(20);
  expect(current).toMatchObject({ status: "ready", socket: expect.any(String) });
  const results = async (grep: string) =>
    (await request(current.socket!, { action: "run", loopId: current.loopId, grep })).filter((message) => message.type === "result");
  return { checkout, controller, session, journeys, results };
}

describe("TesterArmy dev loop", () => {
  it("claims a checkout exclusively and never writes a secret into its state", () => {
    const file = path.join(temporaryDirectory(), "dev-loop", "state.json");
    expect(readLoopState(file)).toBeNull();
    createLoopState(file, loopState());
    expect(() => createLoopState(file, loopState({ loopId: "another" }))).toThrow(/already exists/);
    expect(readLoopState(file)?.loopId).toBe(loopState().loopId);

    const before = fs.readFileSync(file, "utf8");
    const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJyb2xlIjoic2VydmljZV9yb2xlIn0", "c2lnbmF0dXJl"].join(".");
    for (const leak of [
      { error: `service key ${jwt}` },
      { error: "key sb_secret_abcdefghijklmnop" },
      { error: "fixture postgresql://postgres:postgres@127.0.0.1:16003/postgres" },
      { error: "login army-ci-0f3a@example.test" },
      { lastIteration: { index: 1, status: "passed", evidence: "x", seconds: 1, password: "Army-1" } } as unknown as Partial<LoopState>,
    ]) {
      expect(() => writeLoopState(file, loopState(leak))).toThrow(/secret/);
      expect(fs.readFileSync(file, "utf8")).toBe(before);
    }
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    fs.writeFileSync(file, JSON.stringify({ schemaVersion: "army-dev-loop-state-0" }));
    expect(() => readLoopState(file)).toThrow(/state/);
  });

  it("rebuilds for application changes and a replaced build, never for journey-only changes", async () => {
    const checkout = gitCheckout({
      "src/app/page.tsx": "export default function Page() { return null; }\n",
      "src/lib/total.ts": "export const total = 1;\n",
      "next.config.ts": "export default {};\n",
      "package.json": "{ \"name\": \"fixture\" }\n",
      "package-lock.json": "{ \"lockfileVersion\": 3 }\n",
      "tsconfig.json": "{}\n",
      "e2e/army/local/hub.e2e.ts": "export {};\n",
      "e2e.config.ts": "export default {};\n",
    });
    const inputs = async () => (await buildSourceEvidence(checkout)).inputs;
    const sources = await inputs();
    const digest = applicationSourceDigest(sources);
    expect(applicationSourceDigest([...sources].reverse())).toBe(digest);

    write(checkout, "e2e/army/local/hub.e2e.ts", "export const edited = 1;\n");
    write(checkout, "e2e/army/local/new.e2e.ts", "export {};\n");
    write(checkout, "e2e.config.ts", "export default { workers: 2 };\n");
    expect(applicationSourceDigest(await inputs())).toBe(digest);

    for (const file of ["src/app/page.tsx", "src/lib/total.ts", "next.config.ts", "package.json", "package-lock.json", "tsconfig.json"]) {
      const original = fs.readFileSync(path.join(checkout, file), "utf8");
      write(checkout, file, `${original}\n`);
      expect(applicationSourceDigest(await inputs()), file).not.toBe(digest);
      write(checkout, file, original);
    }
    expect(applicationSourceDigest(await inputs())).toBe(digest);
    write(checkout, "src/lib/added.ts", "export {};\n");
    expect(applicationSourceDigest(await inputs())).not.toBe(digest);
    fs.rmSync(path.join(checkout, "src/lib/added.ts"));
    fs.rmSync(path.join(checkout, "src/lib/total.ts"));
    const deleted = applicationSourceDigest(await inputs());
    expect(deleted).not.toBe(digest);

    const built = { appSourceSha256: digest, buildId: "build-1" };
    const intact = { buildManifestIntact: true };
    expect(decideRebuild({ built, appSourceSha256: digest, buildIdOnDisk: "build-1", ...intact })).toMatchObject({ rebuild: false });
    expect(decideRebuild({ built: undefined, appSourceSha256: digest, buildIdOnDisk: "build-1", ...intact })).toMatchObject({ rebuild: true });
    expect(decideRebuild({ built, appSourceSha256: deleted, buildIdOnDisk: "build-1", ...intact }))
      .toMatchObject({ rebuild: true, reason: expect.stringMatching(/application sources changed/) });
    expect(decideRebuild({ built, appSourceSha256: digest, buildIdOnDisk: "build-2", ...intact }))
      .toMatchObject({ rebuild: true, reason: expect.stringMatching(/replaced/) });
    expect(decideRebuild({ built, appSourceSha256: digest, buildIdOnDisk: null, ...intact }))
      .toMatchObject({ rebuild: true, reason: expect.stringMatching(/missing/) });
    // The build an iteration runs on must still have the manifest of its inputs (17).
    expect(decideRebuild({ built, appSourceSha256: digest, buildIdOnDisk: "build-1", buildManifestIntact: false }))
      .toMatchObject({ rebuild: true, reason: expect.stringMatching(/manifest of build build-1/) });
  });

  it("keeps every source the Army build type-checks inside the rebuild hash", async () => {
    const checkout = temporaryDirectory();
    await prepareArmyTypeScriptConfig(checkout);
    const config = JSON.parse(fs.readFileSync(path.join(checkout, ".build/tester-army/tsconfig.json"), "utf8")) as { include: string[] };
    // Generated by Next at build time, not repository sources.
    const generated = new Set(["../../next-env.d.ts", "next/types/**/*.ts", "next/dev/types/**/*.ts"]);
    for (const include of config.include.filter((pattern) => !generated.has(pattern))) {
      expect(include.startsWith("../../"), include).toBe(true);
      const prefix = include.slice("../../".length).split("*")[0];
      expect(prefix.startsWith("e2e/"), include).toBe(false);
      expect(buildSourceScopes.some((scope: string) => prefix === scope || prefix.startsWith(`${scope}/`)), include).toBe(true);
    }
  });

  it("detects migration and Supabase configuration changes under a running loop", async () => {
    const checkout = temporaryDirectory();
    fs.mkdirSync(path.join(checkout, "supabase/migrations"), { recursive: true });
    fs.mkdirSync(path.join(checkout, "supabase/tests/database"), { recursive: true });
    fs.writeFileSync(path.join(checkout, "supabase/migrations/001_base.sql"), "create table a ();\n");
    fs.writeFileSync(path.join(checkout, "supabase/config.toml"), "project_id = \"miaouffrage\"\n");
    fs.writeFileSync(path.join(checkout, "supabase/tests/database/a.sql"), "select 1;\n");
    const recorded = await stackInputsDigest(checkout);
    fs.writeFileSync(path.join(checkout, "supabase/tests/database/a.sql"), "select 2;\n");
    expect(await stackInputsDigest(checkout)).toBe(recorded);
    fs.writeFileSync(path.join(checkout, "supabase/migrations/002_next.sql"), "create table b ();\n");
    const added = await stackInputsDigest(checkout);
    expect(added).not.toBe(recorded);
    fs.writeFileSync(path.join(checkout, "supabase/migrations/001_base.sql"), "create table a (id int);\n");
    expect(await stackInputsDigest(checkout)).not.toBe(added);
    const migrated = await stackInputsDigest(checkout);
    fs.writeFileSync(path.join(checkout, "supabase/config.toml"), "project_id = \"miaouffrage\"\n[auth]\n");
    expect(await stackInputsDigest(checkout)).not.toBe(migrated);
  });

  it("removes only its own temporary directories and proves ports closed", async () => {
    const owned = temporaryDirectory("miaouffrage-army-loop-");
    const foreignPrefix = temporaryDirectory("miaouffrage-other-");
    expect(() => removeOwnedTemporaryDirectory(foreignPrefix, "miaouffrage-army-loop-")).toThrow(/Refusing/);
    expect(() => removeOwnedTemporaryDirectory(path.join(root, "miaouffrage-army-loop-x"), "miaouffrage-army-loop-")).toThrow(/Refusing/);
    expect(() => removeOwnedTemporaryDirectory(path.join(os.tmpdir(), "miaouffrage-army-loop-x", ".."), "miaouffrage-army-loop-")).toThrow(/Refusing/);
    expect(fs.existsSync(foreignPrefix)).toBe(true);
    removeOwnedTemporaryDirectory(owned, "miaouffrage-army-loop-");
    expect(fs.existsSync(owned)).toBe(false);

    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    expect(await listeningPorts([port])).toEqual([port]);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    expect(await listeningPorts([port])).toEqual([]);
  });

  it("destroys an abandoned stack only when its workdir carries the recorded project", () => {
    const workdir = temporaryDirectory("miaouffrage-supabase-ci-");
    fs.mkdirSync(path.join(workdir, "supabase"));
    const projectId = "miaouffrage-ci-4242-abcd1234";
    const config = (id: string) => fs.writeFileSync(path.join(workdir, "supabase/config.toml"), `# isolated\nproject_id = "${id}"\n[api]\nport = 16001\n`);
    const state = loopState({ supervisor: { pid: 4242 }, stack: { projectId, rootDirectory: workdir, ports: [16001] } });
    config(projectId);
    expect(ownsRecordedProject(state)).toBe(true);
    // Another session's stack, a project of another supervisor, or no config at all.
    config("miaouffrage-ci-7777-ffff0000");
    expect(ownsRecordedProject(state)).toBe(false);
    config(projectId);
    expect(ownsRecordedProject(loopState({ supervisor: { pid: 5151 }, stack: state.stack }))).toBe(false);
    fs.rmSync(path.join(workdir, "supabase/config.toml"));
    expect(ownsRecordedProject(state)).toBe(false);
    expect(ownsRecordedProject(loopState({ stack: undefined }))).toBe(false);
  });

  it("leaves the cleanup unproven for an unreadable registry entry only when its name can be this stack's", async () => {
    // The loop's workdir, gone as at stop. The CLI records and hashes its resolved form (macOS /private/var).
    const workdir = temporaryDirectory("miaouffrage-supabase-ci-");
    fs.rmSync(workdir, { recursive: true });
    const resolved = path.join(fs.realpathSync(os.tmpdir()), path.basename(workdir));
    const stack = { projectId: "miaouffrage-ci-4242-abcd1234", rootDirectory: workdir, ports: [] };
    const foreignId = nativeStackRegistryId("/fictional/other-session/miaouffrage-supabase-ci-other");
    const registry = (entries: Record<string, string | null>) => {
      const directory = temporaryDirectory("army-dev-loop-registry-");
      for (const [name, state] of Object.entries(entries)) {
        fs.mkdirSync(path.join(directory, name, "data"), { recursive: true });
        if (state !== null) fs.writeFileSync(path.join(directory, name, "state.json"), state);
      }
      return directory;
    };

    // Leftovers of other roots, as other sessions' `stack destroy` leave them, beside the registry lock (21).
    const shared = registry({ [foreignId]: null, [nativeStackRegistryId("/fictional/third-root")]: "{", [nativeStackRegistryId("/fictional/fourth-root")]: "{}" });
    fs.writeFileSync(path.join(shared, "registry.lock"), "");
    expect(inspectRegistry(workdir, shared)).toEqual({ registered: null, unreadable: [], leftovers: [] });
    expect(await proveStackDestroyed(stack, shared)).toEqual({
      projectDirectoryRemoved: true, registryEntryRemoved: true, portsClosed: true, leftoversRemoved: [], problems: [],
    });

    // Not named by a hash: it may be this stack (18).
    for (const name of ["leftover-stack", foreignId.toUpperCase()]) {
      expect(inspectRegistry(workdir, registry({ [name]: null, [foreignId]: null })).unreadable, name).toEqual([`${name} (state.json: ENOENT)`]);
    }
    // Named after this root's hash, in either form, and holding no file: its own teardown shell (22).
    for (const name of [nativeStackRegistryId(resolved), nativeStackRegistryId(workdir)]) {
      expect(inspectRegistry(workdir, registry({ [name]: null, [foreignId]: null })), name).toEqual({ registered: null, unreadable: [], leftovers: [name] });
    }
    const own = registry({ [nativeStackRegistryId(resolved)]: "{}", [foreignId]: null });
    expect(await proveStackDestroyed(stack, own)).toMatchObject({
      registryEntryRemoved: false, problems: [`native registry entry ${nativeStackRegistryId(resolved)} (state.json: no identity.projectRoot) is unreadable, so it may be this stack: cleanup unproven`],
    });
    // Without an absolute recorded root, no hash proves an entry foreign.
    expect(inspectRegistry("miaouffrage-supabase-ci-relative", registry({ [foreignId]: null })).unreadable).toEqual([`${foreignId} (state.json: ENOENT)`]);

    // The readable entry of this stack is still found among foreign leftovers.
    const id = nativeStackRegistryId(resolved);
    const found = registry({
      [foreignId]: null,
      [id]: JSON.stringify({ identity: { projectRoot: resolved, branchContext: "ordinary-workspace", stackName: "default" }, ports: [{ key: "api", port: 16001 }] }),
    });
    expect(findRegisteredStack(workdir, found)).toEqual({ id, directory: path.join(found, id), apiPort: 16001 });
    expect(await proveStackDestroyed(stack, found)).toMatchObject({ registryEntryRemoved: false, problems: [`native registry entry ${id} remains (stack data kept)`] });
  });

  describe.skipIf(process.platform === "win32")("the shell this stack's own `stack destroy` leaves (22)", () => {
    // The loop's workdir, gone as at stop; the CLI names the entry after its resolved form.
    const gone = () => {
      const workdir = temporaryDirectory("miaouffrage-supabase-ci-");
      fs.rmSync(workdir, { recursive: true });
      const id = nativeStackRegistryId(path.join(fs.realpathSync(os.tmpdir()), path.basename(workdir)));
      return { workdir, id, stack: { projectId: "miaouffrage-ci-4242-abcd1234", rootDirectory: workdir, ports: [] as number[] } };
    };
    const foreignId = nativeStackRegistryId("/fictional/other-session/miaouffrage-supabase-ci-other");
    /** A registry holding this stack's entry as `stack destroy` leaves it, `files` added, beside another session's shell. */
    const registryWith = (id: string, files: Record<string, string> = {}, directories = ["data"]) => {
      const directory = temporaryDirectory("army-dev-loop-registry-");
      for (const name of directories) fs.mkdirSync(path.join(directory, id, name), { recursive: true });
      for (const [file, contents] of Object.entries(files)) write(path.join(directory, id), file, contents);
      fs.mkdirSync(path.join(directory, foreignId, "data"), { recursive: true });
      return directory;
    };
    const hostsListing = (listing: string[]) => {
      const calls: string[][] = [];
      return { calls, stackHosts: (ids: ReadonlySet<string>) => { calls.push([...ids]); return listing; } };
    };

    it("is removed, empty directory by empty directory, and the stop concludes", async () => {
      const { workdir, id, stack } = gone();
      const registry = registryWith(id, {}, ["data/base", "data/pg_wal", "logs"]);
      const hosts = hostsListing([]);
      expect(await proveStackDestroyed(stack, registry, { stackHosts: hosts.stackHosts, retryDelayMs: 0 })).toEqual({
        projectDirectoryRemoved: true, registryEntryRemoved: true, portsClosed: true, leftoversRemoved: [id], problems: [],
      });
      expect(hosts.calls).toEqual([[id]]);
      expect(fs.readdirSync(registry)).toEqual([foreignId]);
      // Another session's shell is never touched.
      expect(fs.readdirSync(path.join(registry, foreignId))).toEqual(["data"]);

      // `stop` on the state a supervisor left cleanup-failed: the state goes, nothing is destroyed.
      const shell = registryWith(id);
      const statePath = path.join(temporaryDirectory(), "state.json");
      const state = loopState({ status: "cleanup-failed", stack: { ...stack, rootDirectory: workdir } });
      createLoopState(statePath, state);
      const cleanup = await cleanUpAbandonedLoop(statePath, state, {
        registry: shell, supabase: () => { throw new Error("no CLI call expected"); }, proof: { stackHosts: () => [], retryDelayMs: 0 },
      });
      expect(cleanup).toMatchObject({ errors: [], proof: { registryEntryRemoved: true, leftoversRemoved: [id], problems: [] } });
      expect(cleanup.notes).toEqual([`removed native registry entry ${id}: the empty directories its stack destroy left`]);
      expect(fs.existsSync(statePath)).toBe(false);
      expect(fs.readdirSync(shell)).toEqual([foreignId]);
    });

    it("holding a file, a symbolic link or a state.json, still leaves the cleanup unproven and loses nothing", async () => {
      const { workdir, id, stack } = gone();
      for (const [entry, found] of [
        [{ "data/PG_VERSION": "17\n" }, "holds data/PG_VERSION"],
        [{ "owner.lock": "" }, "holds owner.lock"],
      ] as const) {
        const registry = registryWith(id, entry);
        const hosts = hostsListing([]);
        expect(inspectRegistry(workdir, registry)).toEqual({ registered: null, unreadable: [`${id} (state.json: ENOENT; ${found})`], leftovers: [] });
        expect(await proveStackDestroyed(stack, registry, { stackHosts: hosts.stackHosts, retryDelayMs: 0 })).toEqual({
          projectDirectoryRemoved: true, registryEntryRemoved: false, portsClosed: true, leftoversRemoved: [],
          problems: [`native registry entry ${id} (state.json: ENOENT; ${found}) is unreadable, so it may be this stack: cleanup unproven`],
        });
        expect(hosts.calls).toEqual([]);
        for (const file of Object.keys(entry)) expect(fs.existsSync(path.join(registry, id, file)), file).toBe(true);
      }
      const linked = registryWith(id);
      fs.symlinkSync(temporaryDirectory(), path.join(linked, id, "data", "elsewhere"));
      expect(inspectRegistry(workdir, linked).unreadable).toEqual([`${id} (state.json: ENOENT; holds the symbolic link ${path.join("data", "elsewhere")})`]);
      // A state.json that names no project root is read, not taken for a shell (18).
      expect(inspectRegistry(workdir, registryWith(id, { "state.json": "{}" })).unreadable).toEqual([`${id} (state.json: no identity.projectRoot)`]);
    });

    it("is kept until the workdir, the stack hosts and their listing are proven gone", async () => {
      const { workdir, id, stack } = gone();
      // The workdir is still there: nothing of the registry is removed, no host is listed.
      fs.mkdirSync(workdir);
      const early = registryWith(id);
      const unlisted = hostsListing([]);
      expect(await proveStackDestroyed(stack, early, { stackHosts: unlisted.stackHosts, retryDelayMs: 0 })).toMatchObject({
        projectDirectoryRemoved: false, registryEntryRemoved: false, leftoversRemoved: [],
        problems: ["project directory remains", `native registry entry ${id} (the empty shell of its stack destroy) kept until the rest of the cleanup is proven`],
      });
      expect(unlisted.calls).toEqual([]);
      expect(fs.readdirSync(path.join(early, id))).toEqual(["data"]);
      fs.rmdirSync(workdir);

      // Beside an entry that may be this stack (no hash name, no state.json): kept, read twice, no host listed.
      const doubtful = registryWith(id);
      fs.mkdirSync(path.join(doubtful, "leftover-stack", "data"), { recursive: true });
      expect(await proveStackDestroyed(stack, doubtful, { stackHosts: unlisted.stackHosts, retryDelayMs: 0 })).toEqual({
        projectDirectoryRemoved: true, registryEntryRemoved: false, portsClosed: true, leftoversRemoved: [],
        problems: [
          "native registry entry leftover-stack (state.json: ENOENT) is unreadable, so it may be this stack: cleanup unproven",
          `native registry entry ${id} (the empty shell of its stack destroy) kept until the rest of the cleanup is proven`,
        ],
      });
      // Beside a readable registration of the same root under another name (sorted after the shell, so both are seen).
      const registeredElsewhere = registryWith(id, {
        "../zz-registered/state.json": JSON.stringify({ identity: { projectRoot: workdir }, ports: [{ key: "api", port: 16001 }] }),
      });
      expect(await proveStackDestroyed(stack, registeredElsewhere, { stackHosts: unlisted.stackHosts, retryDelayMs: 0 })).toMatchObject({
        registryEntryRemoved: false, leftoversRemoved: [],
        problems: [
          "native registry entry zz-registered remains (stack data kept)",
          `native registry entry ${id} (the empty shell of its stack destroy) kept until the rest of the cleanup is proven`,
        ],
      });
      // While one of the stack's ports still listens.
      const server = net.createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as net.AddressInfo).port;
      const listening = registryWith(id);
      try {
        expect(await proveStackDestroyed({ ...stack, ports: [port] }, listening, { stackHosts: unlisted.stackHosts, retryDelayMs: 0 })).toMatchObject({
          portsClosed: false, registryEntryRemoved: false, leftoversRemoved: [],
          problems: [`native registry entry ${id} (the empty shell of its stack destroy) kept until the rest of the cleanup is proven`, `ports still listening: ${port}`],
        });
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
      expect(unlisted.calls).toEqual([]);
      for (const registry of [doubtful, registeredElsewhere, listening]) expect(fs.readdirSync(path.join(registry, id))).toEqual(["data"]);

      // A stack host naming it on the first reads, gone on a later one: removed then.
      const exiting = registryWith(id);
      let reads = 0;
      expect(await proveStackDestroyed(stack, exiting, { stackHosts: () => (reads += 1) < 3 ? ["PID 4343 (stack x)"] : [], retryDelayMs: 0 }))
        .toMatchObject({ registryEntryRemoved: true, leftoversRemoved: [id], problems: [] });
      expect(reads).toBe(3);
      expect(fs.existsSync(path.join(exiting, id))).toBe(false);

      // A stack host naming it, still there after its rereads.
      const serving = registryWith(id);
      const host = hostsListing(["PID 4343 (stack x)"]);
      expect(await proveStackDestroyed(stack, serving, { stackHosts: host.stackHosts, retryDelayMs: 0 })).toMatchObject({
        registryEntryRemoved: false, leftoversRemoved: [],
        problems: [`native registry entry ${id} kept: a native stack host may still serve it (PID 4343 (stack x)), cleanup unproven`],
      });
      expect(host.calls).toHaveLength(5);
      expect(fs.readdirSync(path.join(serving, id))).toEqual(["data"]);

      // The processes cannot be listed.
      const blind = registryWith(id);
      expect(await proveStackDestroyed(stack, blind, { stackHosts: () => { throw new Error("ps failed"); }, retryDelayMs: 0 })).toMatchObject({
        registryEntryRemoved: false, problems: [`native registry entry ${id} kept: its native stack hosts could not be listed (ps failed), cleanup unproven`],
      });
      expect(fs.readdirSync(path.join(blind, id))).toEqual(["data"]);
    });

    it("is never removed recursively, and stays when something appears in it before its removal", async () => {
      const { workdir, id, stack } = gone();
      // Written while the hosts are listed, after the shell was recognised.
      for (const [file, kept] of [["data/PG_VERSION", ["data"]], ["owner.lock", ["data", "owner.lock"]]] as const) {
        const registry = registryWith(id);
        const stackHosts = () => { write(path.join(registry, id), file, "17\n"); return []; };
        expect(await proveStackDestroyed(stack, registry, { stackHosts, retryDelayMs: 0 })).toEqual({
          projectDirectoryRemoved: true, registryEntryRemoved: false, portsClosed: true, leftoversRemoved: [],
          problems: [`native registry entry ${id} (state.json: ENOENT; holds ${file}) is unreadable, so it may be this stack: cleanup unproven`],
        });
        // Nothing removed, not even the empty data/ beside a new top-level file.
        expect(fs.readdirSync(path.join(registry, id)).sort(), file).toEqual([...kept]);
        expect(fs.readFileSync(path.join(registry, id, file), "utf8")).toBe("17\n");
      }

      // Two forms of this root's id (macOS: /var and /private/var), one written meanwhile: only the other is reported removed.
      const rawId = nativeStackRegistryId(workdir);
      if (rawId !== id) {
        const registry = registryWith(id);
        fs.mkdirSync(path.join(registry, rawId, "data"), { recursive: true });
        const stackHosts = () => { write(path.join(registry, rawId), "data/PG_VERSION", "17\n"); return []; };
        expect(await proveStackDestroyed(stack, registry, { stackHosts, retryDelayMs: 0 })).toMatchObject({
          registryEntryRemoved: false, leftoversRemoved: [id],
          problems: [`native registry entry ${rawId} (state.json: ENOENT; holds data/PG_VERSION) is unreadable, so it may be this stack: cleanup unproven`],
        });
        expect(fs.existsSync(path.join(registry, id))).toBe(false);
        expect(fs.existsSync(path.join(registry, rawId, "data/PG_VERSION"))).toBe(true);
      }
    });

    it("removes and inspects a shell one entry at a time, never following a link", () => {
      const entry = () => {
        const directory = path.join(temporaryDirectory("army-dev-loop-registry-"), "entry");
        fs.mkdirSync(path.join(directory, "data", "base"), { recursive: true });
        fs.mkdirSync(path.join(directory, "logs"));
        return directory;
      };
      const nested = entry();
      expect(inspectRegistryShell(nested)).toEqual({
        shell: true, directories: [path.join(nested, "data", "base"), path.join(nested, "data"), path.join(nested, "logs"), nested],
      });
      expect(removeRegistryShell(nested)).toBeNull();
      expect(fs.existsSync(nested)).toBe(false);
      expect(inspectRegistryShell(nested)).toEqual({ shell: true, directories: [] });

      const holding = entry();
      write(holding, "data/base/PG_VERSION", "17\n");
      expect(removeRegistryShell(holding)).toBe(`holds ${path.join("data", "base", "PG_VERSION")}`);
      expect(fs.readdirSync(holding).sort()).toEqual(["data", "logs"]);

      // Written between two removals: the next rmdir fails, the removal stops there and its fresh inspection names it.
      const racing = entry();
      const rmdir = fs.rmdirSync;
      const spy = vi.spyOn(fs, "rmdirSync").mockImplementation((target: fs.PathLike) => {
        if (target === path.join(racing, "data", "base")) write(racing, "data/PG_VERSION", "17\n");
        rmdir(target);
      });
      try { expect(removeRegistryShell(racing)).toBe(`holds ${path.join("data", "PG_VERSION")}`); } finally { spy.mockRestore(); }
      expect(fs.readdirSync(racing).sort()).toEqual(["data", "logs"]);
      expect(fs.readFileSync(path.join(racing, "data", "PG_VERSION"), "utf8")).toBe("17\n");

      const rootLink = path.join(temporaryDirectory("army-dev-loop-registry-"), "entry");
      fs.symlinkSync(entry(), rootLink);
      expect(inspectRegistryShell(rootLink)).toEqual({ shell: false, found: "the entry is a symbolic link" });
      expect(removeRegistryShell(rootLink)).toBe("the entry is a symbolic link");
      const deepLink = entry();
      fs.symlinkSync(temporaryDirectory(), path.join(deepLink, "data", "base", "elsewhere"));
      expect(inspectRegistryShell(deepLink)).toEqual({ shell: false, found: `holds the symbolic link ${path.join("data", "base", "elsewhere")}` });

      // Permissions mean nothing to root.
      if (process.getuid?.() !== 0) {
        const locked = entry();
        fs.chmodSync(path.join(locked, "data", "base"), 0o000);
        try {
          expect(inspectRegistryShell(locked)).toEqual({ shell: false, found: `${path.join("data", "base")} unreadable (EACCES)` });
        } finally { fs.chmodSync(path.join(locked, "data", "base"), 0o700); }
        // The entry's own removal refused: what it removed stays removed, the entry is named.
        const fixed = entry();
        fs.chmodSync(path.dirname(fixed), 0o500);
        try {
          expect(removeRegistryShell(fixed)).toBe("the entry not removed (EACCES)");
        } finally { fs.chmodSync(path.dirname(fixed), 0o700); }
        expect(fs.readdirSync(fixed)).toEqual([]);
      }
    });

    it("is kept and reported, as any unreadable entry, when the recorded root is not one this loop creates", async () => {
      const outside = path.join(temporaryDirectory("army-dev-loop-elsewhere-"), "miaouffrage-supabase-ci-moved");
      const wrongPrefix = temporaryDirectory("army-dev-loop-unit-");
      fs.rmSync(wrongPrefix, { recursive: true });
      for (const root of [outside, wrongPrefix]) {
        const id = nativeStackRegistryId(path.join(fs.realpathSync(path.dirname(root)), path.basename(root)));
        const registry = registryWith(id);
        const hosts = hostsListing([]);
        expect(inspectRegistry(root, registry), root).toEqual({ registered: null, unreadable: [`${id} (state.json: ENOENT)`], leftovers: [] });
        expect(await proveStackDestroyed({ projectId: "miaouffrage-ci-4242-abcd1234", rootDirectory: root, ports: [] }, registry,
          { stackHosts: hosts.stackHosts, retryDelayMs: 0 })).toEqual({
          projectDirectoryRemoved: true, registryEntryRemoved: false, portsClosed: true, leftoversRemoved: [],
          problems: [`native registry entry ${id} (state.json: ENOENT) is unreadable, so it may be this stack: cleanup unproven`],
        });
        expect(hosts.calls).toEqual([]);
        expect(fs.readdirSync(path.join(registry, id))).toEqual(["data"]);
      }
    });

    it("counts a native stack host as this stack's when it names its id or no id at all", () => {
      const id = nativeStackRegistryId("/fictional/workdir");
      const cli = "/fictional/node_modules/@supabase/cli-darwin-arm64/bin/supabase";
      const host = (stackId: string) =>
        `${cli} __supabase_stack_host__ /fictional/home/.supabase/stacks /fictional/home/.supabase/cache/stack ${stackId} ` +
        `/fictional/home/.supabase/stacks/${stackId}/startup-${"0".repeat(32)}.json`;
      const listing = [
        ` 4343 1 ${host(id)}`,
        ` 4444 1 ${host(foreignId)}`,
        ` 4545 1 ${cli} __supabase_stack_host__ /fictional/state {"identity":{"projectRoot":"/fictional/legacy"}}`,
        ` 4646 1 grep __supabase_stack_host__ ${id}`,
      ];
      expect(nativeStackHostsFor(new Set([id]), () => listing)).toEqual([`PID 4343 (stack ${id.slice(0, 12)})`, "PID 4545 (identity unavailable)"]);
      expect(nativeStackHostsFor(new Set([nativeStackRegistryId("/fictional/none")]), () => listing.slice(1, 2))).toEqual([]);
    });
  });

  it("marks an iteration's raw SDK archive as a non-qualification run", () => {
    const checkout = temporaryDirectory();
    const output = path.join(checkout, ".e2e/army/critical");
    const archive = path.join(output, "runs", "2026-10-18T02-00-00-000Z");
    fs.mkdirSync(archive, { recursive: true });
    const sdkManifest = path.join(output, "manifest.json");
    fs.writeFileSync(sdkManifest, JSON.stringify({ archive: { path: path.relative(checkout, archive), manifestSha256: "0".repeat(64) } }));
    const iteration = { campaignStartedAt: new Date(Date.now() - 5_000).toISOString(), loopId: "loop-unit", index: 3, manifest: ".e2e/army/ci/x-dev-loop/iterations/003/manifest.json" };
    const marker = markIterationArchive(checkout, iteration);
    expect(marker).toBe(".e2e/army/critical/runs/2026-10-18T02-00-00-000Z/dev-loop-iteration.json");
    expect(JSON.parse(fs.readFileSync(path.join(checkout, marker!), "utf8"))).toMatchObject({
      scope: DEV_LOOP_ITERATION_SCOPE, qualification: false, loopId: "loop-unit", iteration: 3, iterationManifest: iteration.manifest,
    });
    // No fresh SDK run since the iteration's campaign started: nothing to mark.
    expect(markIterationArchive(checkout, { ...iteration, campaignStartedAt: new Date(Date.now() + 60_000).toISOString() })).toBeNull();
    // An archive outside the owned runs directory is refused.
    fs.writeFileSync(sdkManifest, JSON.stringify({ archive: { path: ".e2e/army/elsewhere", manifestSha256: "0".repeat(64) } }));
    expect(() => markIterationArchive(checkout, iteration)).toThrow(/runs/);
  });

  describe.skipIf(process.platform === "win32")("supervisor session", () => {
    it("decides each rebuild from its own checkout and records that checkout's sources", async () => {
      const loop = await openSession();
      try {
        write(loop.checkout, "e2e/army/local/hub.e2e.ts", "export const edited = 1;\n");
        write(loop.checkout, "e2e/army/local/new.e2e.ts", "export {};\n");
        const [journeyOnly] = await loop.results("HUB03");
        expect(journeyOnly).toMatchObject({ status: "passed", rebuilt: false });
        const manifest = JSON.parse(fs.readFileSync(path.join(loop.checkout, String(journeyOnly.evidence)), "utf8")) as { source: unknown; database: object };
        expect(manifest.source).toMatchObject({
          revision: git(loop.checkout, "rev-parse", "HEAD"),
          untrackedJourneyInputs: [expect.objectContaining({ path: "e2e/army/local/new.e2e.ts" })],
        });
        // The checks the iteration relies on, run once at loop start; no database snapshot is restored, so none is named.
        expect(Object.keys(manifest.database).sort()).toEqual(["checks", "stackInputsSha256"]);
        expect(loop.journeys).toEqual(["HUB03"]);
      } finally {
        loop.controller.abort("SIGTERM");
        await within(loop.session, 5_000, "the session returns after SIGTERM");
      }
    }, 60_000);

    it("rechecks migrations and config.toml after a rebuild, immediately before the journeys", async () => {
      // An application edit makes the iteration rebuild; a new migration lands
      // as the build returns. build-local.mjs would not see that untracked file
      // either (supabase/ is outside its scopes): only the recheck refuses it (15).
      const loop = await openSession({
        afterBuild: (count, checkout) => {
          if (count === 2) write(checkout, "supabase/migrations/002_during_build.sql", "create table b ();\n");
        },
      });
      try {
        write(loop.checkout, "src/app/page.tsx", "export default function Page() { return 1; }\n");
        expect(await loop.results("HUB03")).toEqual([expect.objectContaining({
          status: "failed", rebuilt: true, error: expect.stringMatching(/Migrations or supabase\/config.toml changed/),
        })]);
        expect(loop.journeys).toEqual([]);
      } finally {
        loop.controller.abort("SIGTERM");
        await within(loop.session, 5_000, "the session returns after SIGTERM");
      }
    }, 60_000);
  });
});
