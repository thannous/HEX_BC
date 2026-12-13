import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import { promisify } from "node:util";
import { cp, mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_JOURNEYS_OUTSIDE_SELECTIONS } from "./journey-preflight.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const directory = path.join(root, ".e2e/retro-runtime/setup-archive-checks", randomUUID());
await mkdir(directory, { recursive: true });
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const relative = (file) => path.relative(root, file).split(path.sep).join("/");
const workspaceRunnerBytes = await readFile(path.join(root, "scripts/run-tester-army.mjs"));
if (process.argv.slice(2).some(value => value !== "--preimage")) throw new Error("Only --preimage selects the retained original wrapper.");
const baseline = process.argv.includes("--preimage");
const runnerBytes = baseline ? await readFile(path.join(root, ".e2e/retro-runtime/setup-archive-change-20261012/run-tester-army.preimage.mjs")) : workspaceRunnerBytes;
const helperPath = path.join(root, "scripts/tester-army/setup-failure-archive.mjs");
const helperBytes = await readFile(helperPath).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE)$/i.test(key)));
const secret = "synthetic-setup-password-a75a2df7";
// What the fixture CLI plants in the 0.20 app log, navigation events and trace page.
const browserLeaks = ["aGFybmVzcy1zaWduYXR1cmU", "eyJzdWIiOiJoYXJuZXNz", "opaque-console-token", "pkce-harness-secret", "hash-harness-secret", "refresh-harness-secret", "json-harness-secret", secret, "current-token", "harness@example.invalid", "signed-download-harness-token"];
const results = [];

// Mirrors the e2e 0.20 output layout: the SDK empties results/ when tests start,
// files each test under results/<file>-<title>-<id16>/ (attempt-<n>/ evidence,
// trace.md beside it) and never touches the journeys' artifacts/.
const fixtureCli = `
const fs = require("node:fs/promises");
const path = require("node:path");
(async () => {
  if (process.env.HARNESS_SCENARIO === "native-missing-shard") {
    const args = process.argv.slice(2);
    if (args[0] === "merge-reports") {
      process.stderr.write("missing shard 2 of 2\\n");
      process.exitCode = 2;
    } else {
      process.stdout.write("attempted " + args[args.indexOf("--shard") + 1] + "\\n");
    }
    return;
  }
  const critical = process.env.E2E_ARMY_SUITE === "critical";
  const output = path.join(process.cwd(), ".e2e/army", critical ? "critical" : "coverage");
  if (process.argv[2] === "list") { process.stdout.write(JSON.stringify({pairs:[]})); return; }
  const manifest = JSON.parse(await fs.readFile(path.join(output,"manifest.json"),"utf8"));
  const scenario = process.env.HARNESS_SCENARIO;
  if (process.env.HARNESS_CORPUS_CHANGE) await fs.appendFile(path.join(process.cwd(),process.env.HARNESS_CORPUS_CHANGE),"\\n");
  if (scenario === "collision") {
    const archive = path.join(output,"runs",manifest.startedAt.replace(/[:.]/g,"-")+"-setup-failed");
    await fs.mkdir(archive,{recursive:true}); await fs.writeFile(path.join(archive,"manifest.json"),"existing-owner-bytes");
  }
  if (scenario === "destination-link") await fs.symlink(process.env.HARNESS_OUTSIDE,path.join(output,"runs"),"junction");
  if (scenario === "source-link") await fs.symlink(process.env.HARNESS_OUTSIDE,path.join(output,"profile-"+manifest.startedAt.replace(/[:.]/g,"-"),"foreign"),"junction");
  if (!["no-logs","source-link","destination-link","log-link"].includes(scenario)) {
    await fs.mkdir(path.join(output,"logs"),{recursive:true});
    if (process.env.HARNESS_APP_LOG === "rotated") await fs.writeFile(path.join(output,"logs/app.log"),"Rotated\\n");
    if (process.env.HARNESS_APP_LOG !== "unchanged") await fs.appendFile(path.join(output,"logs/app.log"),"CURRENT "+process.env.E2E_LOGIN_PASSWORD+" Bearer arbitrary-token?token=current-token\\n");
    if (process.env.E2E_COVERAGE_NETWORK_LOG) await fs.writeFile(process.env.E2E_COVERAGE_NETWORK_LOG,JSON.stringify({kind:critical ? "guard-installed" : "current-network",password:process.env.E2E_LOGIN_PASSWORD})+"\\n");
  }
  process.stdout.write("setup stdout "+process.env.E2E_LOGIN_PASSWORD+"\\n");
  process.stdout.write(JSON.stringify({details:JSON.stringify({session_id:"11111111-2222-4333-8444-555555555555"})})+"\\n");
  process.stderr.write("setup stderr Bearer opaque-current-token\\n");
  if (scenario === "large-output") process.stdout.write("current-line\\n".repeat(900000));
  if (scenario === "fresh" || scenario.startsWith("critical-") || scenario === "coverage-leaks") {
    const sdk = path.join(output,"results");
    if (path.resolve(process.env.E2E_ARMY_ARTIFACT_ROOT || ".") !== sdk) { process.exitCode=4; return; }
    await fs.rm(sdk,{recursive:true,force:true});
    const attempt = async (segment) => { const dir = path.join(sdk,segment,"attempt-1"); await fs.mkdir(dir,{recursive:true}); return dir; };
    const at = new Date().toISOString();
    if (scenario === "fresh") {
      const results=[{file:"e2e/army/critical/auth.setup.e2e.ts",titlePath:["fixture auth report"],targetId:"chromium-desktop",status:"passed"},{file:"e2e/army/local/fixture.e2e.ts",titlePath:["fixture business report"],targetId:"chromium-desktop",status:"passed"}];
      await attempt("auth-setup-fixture-auth-report-0000000000000001");
      const business = await attempt("fixture-fixture-business-report-0000000000000002");
      await fs.mkdir(path.join(business,"downloads")); await fs.writeFile(path.join(business,"downloads/001-export.xlsx"),"PK harness-only download\\n");
      await fs.mkdir(path.join(output,"artifacts/business"),{recursive:true}); await fs.writeFile(path.join(output,"artifacts/business/ARMY-HARNESS-current.json"),"{\\"scope\\":\\"harness-only\\"}\\n");
      await fs.writeFile(path.join(output,"report.json"),JSON.stringify({run:{startedAt:at,status:"passed",results,summary:{discovered:2,selected:2,executed:2,passed:2,failed:0,interrupted:0,skipped:0,flaky:0},usage:{modelTokens:0,maxModelCallsInStep:0}}},null,2)+"\\n");
      return;
    }
    // Synthetic values only: what the 0.20 app log and navigation events can carry.
    const leaks = [
      "GET http://127.0.0.1:45585/storage/v1/object/sign/x?token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJoYXJuZXNzLWZ1bGwifQ.aGFybmVzcy1zaWduYXR1cmU 400",
      "console cut eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJoYXJuZXNzLWN1dA",
      "console Authorization: Bearer opaque-console-token",
      "GET http://localhost:3107/auth/callback?code=pkce-harness-secret&next=/ 500",
      "navigated to http://localhost:3107/auth#access_token=hash-harness-secret&refresh_token=refresh-harness-secret",
      "console "+JSON.stringify({refresh_token:"json-harness-secret"}),
      "console password "+process.env.E2E_LOGIN_PASSWORD,
    ];
    const appLog = leaks.map((text) => ({source:"console",level:"error",text,at}));
    const steps = [{events:[{kind:"navigation",text:leaks[4]}]}];
    const tests=[["e2e/army/critical/auth.setup.e2e.ts","authenticate","auth-setup-authenticate-0000000000000011"],["e2e/army/critical/access-boundaries.e2e.ts","access boundaries","access-boundaries-access-boundaries-0000000000000012"],["e2e/army/critical/estimate-integrity.e2e.ts","business","estimate-integrity-business-0000000000000013"]];
    const results=tests.map(([file,title]) => ({file,titlePath:[title],targetId:"chromium-desktop",status:"passed",attempts:[{index:0,status:"passed",steps,appLog,artifacts:[]}]}));
    for (const [, , segment] of tests) await attempt(segment);
    // SDK 0.21 failure snapshots can contain the visible account identifier
    // even with authenticated traces off (observed in candidate-1).
    await fs.writeFile(path.join(sdk,"estimate-integrity-business-0000000000000013","attempt-1","screen-at-failure.txt"),"Visible account "+process.env.E2E_LOGIN_EMAIL+"\\n"+leaks.join("\\n")+"\\n");
    await fs.mkdir(path.join(output,"artifacts/business"),{recursive:true});
    await fs.writeFile(path.join(output,"artifacts/business/download-proof.json"),JSON.stringify({download_url:"http://127.0.0.1/storage/v1/object/sign/pdf?token=signed-download-harness-token",expectedCents:101,account:process.env.E2E_LOGIN_EMAIL})+"\\n");
    // Coverage keeps trace "off": its report.json still carries the app log.
    if (critical && scenario !== "critical-no-trace") await fs.writeFile(path.join(sdk,"access-boundaries-access-boundaries-0000000000000012","trace.md"),"# access boundaries\\n\\n"+leaks.map((line) => "- "+line).join("\\n")+"\\n");
    await fs.writeFile(path.join(output,"report.json"),JSON.stringify({run:{startedAt:at,status:"passed",results,summary:{discovered:3,selected:3,executed:3,passed:3,failed:0,interrupted:0,skipped:0,flaky:0},usage:{modelTokens:0,maxModelCallsInStep:0}}},null,2)+"\\n");
    return;
  }
  process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=2;});
`;

const exec = promisify(execFile);
async function command(cwd, executable, args, env = environment) {
  const maxBuffer = 32 * 1024 * 1024;
  const operation = exec(executable, args, { cwd, env, encoding: "buffer", windowsHide: true, timeout: 30000, maxBuffer });
  operation.child.stdin?.end();
  // Match spawnSync's single limit for both output streams.
  let bytes = 0;
  for (const stream of [operation.child.stdout, operation.child.stderr]) {
    stream?.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBuffer && !operation.child.killed) operation.child.kill();
    });
  }
  let exitCode = 0;
  const output = await operation.catch((error) => {
    if (bytes <= maxBuffer && typeof error.code !== "number" &&
        (error.code !== null || !error.signal || error.killed)) throw error;
    exitCode = error.code;
    return error;
  });
  if (bytes > maxBuffer) throw Object.assign(new Error("Child process output exceeded maxBuffer"), { code: "ENOBUFS" });
  return { executable, args, cwd: relative(cwd), exitCode, stdout: output.stdout.toString("utf8"), stderr: output.stderr.toString("utf8") };
}
async function fixture(name) {
  const cwd = path.join(directory, name);
  const output = path.join(cwd, ".e2e/army/coverage");
  await mkdir(path.join(cwd, "scripts/tester-army"), { recursive: true });
  await writeFile(path.join(cwd, "scripts/run-tester-army.mjs"), runnerBytes);
  if (helperBytes) await writeFile(path.join(cwd, "scripts/tester-army/setup-failure-archive.mjs"), helperBytes);
  await cp(path.join(root, "scripts/tester-army/coverage-evidence.mjs"), path.join(cwd, "scripts/tester-army/coverage-evidence.mjs"));
  await cp(path.join(root, "scripts/tester-army/installed-dependencies.mjs"), path.join(cwd, "scripts/tester-army/installed-dependencies.mjs"));
  await cp(path.join(root, "scripts/tester-army/local-recipe-common.mjs"), path.join(cwd, "scripts/tester-army/local-recipe-common.mjs"));
  await cp(path.join(root, "scripts/tester-army/shared-write-guard.mjs"), path.join(cwd, "scripts/tester-army/shared-write-guard.mjs"));
  await cp(path.join(root, "scripts/tester-army/journey-outcomes.ts"), path.join(cwd, "scripts/tester-army/journey-outcomes.ts"));
  await writeFile(path.join(cwd, "scripts/tester-army/coverage-profile.mjs"), 'export async function loadCoverageProfile(){if(process.env.E2E_ARMY_BASE_URL?.startsWith("invalid-"))throw new Error("profile setup failed for password "+process.env.E2E_LOGIN_PASSWORD);return {env:{},metadata:{scenarioSet:"harness-only",fixture:{scope:"no business/auth"}},evidence:[]};}\n');
  await mkdir(path.join(cwd, "node_modules/@next/env"), { recursive: true });
  await writeFile(path.join(cwd, "node_modules/@next/env/index.js"), "module.exports={loadEnvConfig(){}};\n");
  await mkdir(path.join(cwd, "node_modules/e2e/dist/cli"), { recursive: true });
  await writeFile(path.join(cwd, "node_modules/e2e/dist/cli/bin.js"), fixtureCli);
  await mkdir(path.join(cwd, "e2e/army"), { recursive: true });
  for (const file of ["e2e.config.ts", "next.config.ts", "tsconfig.json", "package.json", "package-lock.json"]) await writeFile(path.join(cwd, file), file.endsWith(".json") ? "{}\n" : "export {};\n");
  // A valid synthetic installation lets this archive harness exercise the
  // same dependency preflight as a real invocation.
  const dependencies = { "@next/env": "1.0.0" };
  const devDependencies = { "e2e": "0.26.0", "@e2e-dev/core": "0.26.0", "@e2e-dev/web": "0.17.1", "playwright": "1.65.1" };
  const manifest = { name: "archive-fixture", version: "1.0.0", engines: { node: `^${process.versions.node}` }, dependencies, devDependencies };
  const packageVersions = { ...dependencies, ...devDependencies, "playwright-core": "1.65.1" };
  const packages = Object.fromEntries(Object.entries(packageVersions).map(([name, version]) => [`node_modules/${name}`, { version }]));
  await writeFile(path.join(cwd, "package.json"), JSON.stringify(manifest));
  await writeFile(path.join(cwd, "package-lock.json"), JSON.stringify({ name: manifest.name, version: manifest.version, lockfileVersion: 3, packages: { "": manifest, ...packages } }));
  for (const [name, version] of Object.entries(packageVersions)) {
    const directory = path.join(cwd, "node_modules", name);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, version }));
  }
  // The real wrapper imports and executes the journey preflight before setup.
  // Mount it with the selections it imports and its documented exclusions; the
  // fixture CLI still owns all test execution, without a browser or backend.
  const preflightInputs = new Set(["scripts/tester-army/journey-files.mjs", "scripts/tester-army/journey-preflight.mjs",
    "scripts/tester-army/journey-selections.mjs", "scripts/tester-army/calc-v3-phases.ts", "scripts/tester-army/coverage-phases.ts",
    ...Object.entries(LOCAL_JOURNEYS_OUTSIDE_SELECTIONS).flat()]);
  for (const file of preflightInputs) {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await cp(path.join(root, file), path.join(cwd, file));
  }
  await writeFile(path.join(cwd, ".gitignore"), ".e2e/\n.build/\nnode_modules/\n");
  await mkdir(path.join(cwd, ".build/tester-army/next"), { recursive: true });
  await mkdir(output, { recursive: true });
  for (const file of ["BUILD_ID", "required-server-files.json", "build-manifest.json"]) await writeFile(path.join(cwd, ".build/tester-army/next", file), file === "BUILD_ID" ? "HARNESS\n" : "{}\n");
  const gitCommands = [];
  for (const args of [["init", "--quiet", "--initial-branch=main"], ["add", "."], ["-c", "user.name=Setup Archive Harness", "-c", "user.email=harness@example.invalid", "commit", "--quiet", "-m", "test fixture only"]]) {
    gitCommands.push(await command(cwd, "git", args));
  }
  assert.ok(gitCommands.every(item => item.exitCode === 0), "ephemeral Git fixture must be captured");
  await cp(path.join(root, "scripts/tester-army/business-corpus-selection.ts"),
    path.join(cwd, "scripts/tester-army/business-corpus-selection.ts"));
  const outside = path.join(directory, `${name}-outside`);
  await mkdir(outside); await writeFile(path.join(outside, "app.log"), "outside-owner-bytes\n");
  return { cwd, output, outside, gitCommands };
}
async function execute(f, scenario, extras = {}, mode = "coverage") {
  const result = await command(f.cwd, process.execPath, ["scripts/run-tester-army.mjs", mode], { ...environment, E2E_LOGIN_EMAIL: "harness@example.invalid", E2E_LOGIN_PASSWORD: secret, NEXT_PUBLIC_SUPABASE_ANON_KEY: "synthetic-anon-key", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:45585", E2E_ALLOWED_SUPABASE_HOST: "127.0.0.1", HARNESS_SCENARIO: scenario, HARNESS_OUTSIDE: f.outside, ...extras });
  const invocation = `${scenario}-${randomUUID()}`;
  await writeFile(path.join(f.cwd, `${invocation}-stdout.log`), result.stdout);
  await writeFile(path.join(f.cwd, `${invocation}-stderr.log`), result.stderr);
  const output = mode.startsWith("critical") ? path.join(f.cwd, ".e2e/army/critical")
    : mode === "smoke-sharded" ? path.join(f.cwd, ".e2e/army") : f.output;
  return { ...result, invocation, manifest: JSON.parse(await readFile(path.join(output, "manifest.json"), "utf8")) };
}
async function failures(f) { return (await readdir(path.join(f.output, "runs")).catch(error => { if (error.code === "ENOENT") return []; throw error; })).filter(name => name.endsWith("-setup-failed")); }
async function allText(directory) { let text = ""; for (const entry of await readdir(directory, { withFileTypes: true })) { const file = path.join(directory, entry.name); assert.ok(!entry.isSymbolicLink(), "archive must not contain a link"); text += entry.isDirectory() ? await allText(file) : await readFile(file, "utf8"); } return text; }
async function failedManifest(f) {
  const names = await failures(f); assert.equal(names.length, 1, "failed setup must have its own immutable archive");
  const archive = path.join(f.output, "runs", names[0]);
  const manifest = JSON.parse(await readFile(path.join(archive, "manifest.json"), "utf8"));
  assert.equal(manifest.result.status, "evidence_unavailable"); assert.notEqual(manifest.result.exitCode, 0);
  assert.equal(manifest.report, undefined); assert.equal(manifest.result.tests, undefined); assert.equal(manifest.result.summary, undefined);
  assert.equal(manifest.fixtures.authentication?.attempted, undefined, "no Auth execution can be inferred from an unavailable report");
  assert.ok(!(await readdir(archive)).includes("report.json")); assert.ok(!(await readdir(archive)).includes("artifacts")); assert.ok(!(await readdir(archive)).includes("results"));
  assert.equal(manifest.evidenceRoots, undefined); assert.equal(manifest.artifacts, undefined); assert.equal(manifest.tracePaths, undefined);
  for (const entry of manifest.failureEvidence.files) assert.equal(entry.sha256, digest(await readFile(path.join(f.cwd, entry.path))), "retained byte hashes must match");
  return { archive, manifest };
}
const cases = [];
function test(name, body) {
  cases.push({ name, body });
}
if (!baseline) test("failed-native-merge-does-not-publish-stale-evidence", async (f) => {
  const previous = path.join(f.cwd, ".e2e/army");
  await mkdir(path.join(previous, "results"), { recursive: true });
  await writeFile(path.join(previous, "report.json"), "previous run");
  await writeFile(path.join(previous, "results", "trace.md"), "previous run");
  const run = await execute(f, "native-missing-shard", { E2E_ARMY_SERVER_MODE: "production" }, "smoke-sharded");
  assert.equal(run.exitCode, 2);
  assert.match(run.stdout.toString(), /attempted 1\/2\n.*attempted 2\/2/su);
  assert.match(run.stderr.toString(), /missing shard 2 of 2/u);
  assert.equal(run.manifest.report, undefined);
  await assert.rejects(readFile(path.join(previous, "report.json")), { code: "ENOENT" });
  await assert.rejects(readdir(path.join(previous, "results")), { code: "ENOENT" });
});
async function runCase({ name, body }) {
  const f = await fixture(name);
  try { await body(f); return { name, status: "passed", directory: relative(f.cwd) }; }
  catch (error) { return { name, status: "failed", directory: relative(f.cwd), error: error.message }; }
}
async function runCases() {
  const width = Math.min(3, availableParallelism());
  while (cases.length) {
    const batch = await Promise.allSettled(cases.splice(0, width).map(runCase));
    for (const result of batch) {
      if (result.status === "rejected") throw result.reason;
      results.push(result.value);
    }
  }
}

test("stale-installation-stops-before-sdk", async f => {
  await writeFile(path.join(f.cwd, "node_modules/e2e/package.json"), JSON.stringify({ name: "e2e", version: "0.21.3" }));
  const run = await execute(f, "missing");
  assert.notEqual(run.exitCode, 0);
  assert.equal(run.manifest.result.status, "evidence_unavailable");
  assert.match(run.manifest.result.error, /e2e/);
  assert.equal(run.manifest.report, undefined);
  assert.ok(!run.stdout.includes("setup stdout"), "the fixture SDK must not start");
});

test("absent-and-second-invocation", async f => {
  await mkdir(path.join(f.output, "logs")); await writeFile(path.join(f.output, "logs/app.log"), `PREVIOUS INVOCATION ${secret}\n`);
  const run = await execute(f, "missing"); assert.equal(run.exitCode, 1);
  const { archive, manifest } = await failedManifest(f); const before = await readFile(path.join(archive, "manifest.json"));
  assert.ok(manifest.failureEvidence.files.some(entry => entry.kind === "inputs" && entry.path.endsWith("source/scripts/run-tester-army.mjs")), "available nested source bytes must be retained");
  const text = await allText(archive); assert.ok(text.includes("setup stdout")); assert.ok(text.includes("setup stderr")); assert.ok(text.includes("CURRENT")); assert.ok(text.includes("current-network")); assert.ok(!text.includes("PREVIOUS INVOCATION")); assert.ok(!text.includes(secret)); assert.ok(!text.includes("opaque-current-token")); assert.ok(!text.includes("current-token"));
  assert.ok(!text.includes("11111111-2222-4333-8444-555555555555"), "nested serialized session identifiers must be removed");
  await execute(f, "no-logs"); assert.equal((await failures(f)).length, 2); assert.deepEqual(await readFile(path.join(archive, "manifest.json")), before);
  const large = await execute(f, "large-output"); assert.equal(large.exitCode, 1);
  const largeManifest = JSON.parse(await readFile(path.join(f.cwd, large.manifest.failureArchive.path, "manifest.json"), "utf8"));
  assert.equal(largeManifest.failureEvidence.runnerOutputTruncated, true, "real output above the cap must be declared truncated");
  const streams = largeManifest.failureEvidence.files.filter(entry => entry.kind.startsWith("runner-"));
  assert.ok(streams.reduce((sum, entry) => sum + entry.bytes, 0) <= 8 * 1024 * 1024, "retained runner output must stay bounded");
  const stdout = await readFile(path.join(f.cwd, streams.find(entry => entry.kind === "runner-stdout").path), "utf8");
  assert.ok(stdout.includes("current-line")); assert.ok(stdout.endsWith("\n")); assert.ok(!stdout.includes(secret));
});
// The recent stale report intentionally depends on the real one-second
// tolerance. Keep its child process outside the concurrent batches.
await runCases();
test("stale-report-and-artifacts", async f => {
  await writeFile(path.join(f.output, "report.json"), JSON.stringify({ run: { startedAt: "2000-01-01T00:00:00Z", results: [{ status: "passed", file: "auth.setup.e2e.ts" }] } }));
  await mkdir(path.join(f.output, "artifacts")); await writeFile(path.join(f.output, "artifacts/old.json"), '{"marker":"STALE-ARTIFACT"}');
  const oldResult = path.join(f.output, "results/old-test-0000000000000000");
  await mkdir(path.join(oldResult, "attempt-1"), { recursive: true }); await writeFile(path.join(oldResult, "attempt-1/old.json"), '{"marker":"STALE-RESULT"}'); await writeFile(path.join(oldResult, "trace.md"), "STALE-TRACE\n");
  const run = await execute(f, "stale"); assert.equal(run.exitCode, 1); const { archive } = await failedManifest(f); const staleText = await allText(archive);
  for (const marker of ["STALE-ARTIFACT", "STALE-RESULT", "STALE-TRACE"]) assert.ok(!staleText.includes(marker), `${marker} must not become this run's evidence`);
  assert.equal(run.manifest.artifacts, undefined); assert.equal(run.manifest.tracePaths, undefined);
  await assert.rejects(readFile(path.join(f.output, "artifacts/old.json")), { code: "ENOENT" }, "business evidence is cleared before a non-discovery run");
  const recentAt = new Date().toISOString();
  await writeFile(path.join(f.output, "report.json"), JSON.stringify({ run: { startedAt: recentAt, status: "passed", results: [{ status: "passed", file: "e2e/army/critical/auth.setup.e2e.ts", titlePath: ["STALE-RECENT-AUTH"], targetId: "chromium-desktop" }], summary: { discovered: 1, selected: 1, executed: 1, passed: 1, failed: 0, skipped: 0, flaky: 0 }, usage: { modelTokens: 0, maxModelCallsInStep: 0 } } }));
  const recent = await execute(f, "stale"); assert.equal(recent.exitCode, 1);
  assert.ok(Date.parse(recent.manifest.startedAt) - Date.parse(recentAt) < 1000, "recent stale report must exercise the existing one-second tolerance");
  assert.equal(recent.manifest.report, undefined, "unchanged recent report must not become current evidence");
  assert.equal(recent.manifest.fixtures.authentication?.attempted, undefined, "old recent authentication must never be inferred");
  assert.equal((await failures(f)).length, 2);
});
await runCases();
test("missing-optional-proofs", async f => {
  await execute(f, "no-logs"); const { manifest } = await failedManifest(f); assert.ok(manifest.failureEvidence.unavailable.some(item => item.kind === "app-log")); assert.ok(manifest.failureEvidence.unavailable.some(item => item.kind === "network"));
});
test("preflight-error-secret", async f => {
  const run = await execute(f, "no-logs", { E2E_ARMY_BASE_URL: `invalid-${secret}` }); assert.notEqual(run.exitCode, 0); const { archive } = await failedManifest(f); assert.ok(!(await allText(archive)).includes(secret)); assert.ok(!JSON.stringify(run.manifest).includes(secret));
});
test("exclusive-existing-archive", async f => {
  const run = await execute(f, "collision"); const names = await failures(f); assert.equal(names.length, 1); assert.equal(await readFile(path.join(f.output, "runs", names[0], "manifest.json"), "utf8"), "existing-owner-bytes"); assert.equal(run.manifest.failureArchive.status, "unavailable"); assert.notEqual(run.exitCode, 0);
});
test("destination-junction", async f => {
  const run = await execute(f, "destination-link"); assert.equal(run.manifest.failureArchive.status, "unavailable"); assert.deepEqual(await readdir(f.outside), ["app.log"]); assert.equal(await readFile(path.join(f.outside, "app.log"), "utf8"), "outside-owner-bytes\n");
});
test("source-junction", async f => {
  await execute(f, "source-link"); const { archive, manifest } = await failedManifest(f); assert.ok(!(await allText(archive)).includes("outside-owner-bytes")); assert.ok(manifest.failureEvidence.unavailable.some(item => item.reason === "unsafe-path")); assert.equal(await readFile(path.join(f.outside, "app.log"), "utf8"), "outside-owner-bytes\n");
});
test("application-log-junction", async f => {
  await symlink(f.outside, path.join(f.output, "logs"), "junction"); await execute(f, "log-link"); const { archive } = await failedManifest(f); assert.ok(!(await allText(archive)).includes("outside-owner-bytes")); assert.equal(await readFile(path.join(f.outside, "app.log"), "utf8"), "outside-owner-bytes\n");
});
test("application-log-archives-only-current-append", async f => {
  const output = path.join(f.cwd, ".e2e/army/critical");
  const file = path.join(output, "logs/app.log");
  await mkdir(path.dirname(file), { recursive: true });
  const old = "Mémoire du premier passage 🛠\n";
  await writeFile(file, old);
  const runs = [];
  for (let i = 1; i <= 2; i++) {
    const run = await execute(f, "critical-fresh", {}, "critical");
    assert.equal(run.exitCode, 0, run.stderr);
    const cumulative = await readFile(file, "utf8");
    assert.equal(run.manifest.appLog.sha256, digest(cumulative));
    const folder = path.join(f.cwd, run.manifest.archive.path);
    const manifestBytes = await readFile(path.join(folder, "manifest.json"));
    assert.equal(digest(manifestBytes), run.manifest.archive.manifestSha256);
    const { appLog } = JSON.parse(manifestBytes);
    const archived = path.join(folder, "logs/app.log");
    assert.equal(path.join(f.cwd, appLog.path), archived);
    const current = await readFile(archived, "utf8");
    assert.equal(appLog.sha256, digest(current));
    assert.ok(current.startsWith("CURRENT "));
    assert.ok(!current.includes(secret) && !current.includes("arbitrary-token") && !current.includes("current-token"));
    assert.equal(cumulative, old + current.repeat(i));
    assert.match(appLog.scope, /append since initial snapshot/);
    if (process.platform !== "win32") assert.equal((await stat(archived)).mode & 0o077, 0);
    runs.push({ archived, current });
  }
  assert.notEqual(runs[0].archived, runs[1].archived);
  assert.equal(await readFile(runs[0].archived, "utf8"), runs[0].current);
});
test("application-log-keeps-whole-redaction-at-the-append-boundary", async f => {
  const output = path.join(f.cwd, ".e2e/army/critical");
  const file = path.join(output, "logs/app.log");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "Previous line\nBearer ");
  const run = await execute(f, "critical-fresh", {}, "critical");
  assert.equal(run.exitCode, 0, run.stderr);
  const archive = path.join(f.cwd, run.manifest.archive.path);
  const { appLog } = JSON.parse(await readFile(path.join(archive, "manifest.json"), "utf8"));
  const archived = await readFile(path.join(f.cwd, appLog.path), "utf8");
  assert.equal(archived, await readFile(file, "utf8"));
  assert.equal(appLog.sha256, digest(archived));
  assert.match(appLog.scope, /cumulative/);
  assert.ok(!archived.includes("CURRENT") && !archived.includes(secret));
});
test("application-log-empty-append-and-replacement", async f => {
  const file = path.join(f.cwd, ".e2e/army/critical/logs/app.log");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "Previous pass\n");
  for (const mode of ["unchanged", "rotated"]) {
    const run = await execute(f, "critical-fresh", { HARNESS_APP_LOG: mode }, "critical");
    assert.equal(run.exitCode, 0, run.stderr);
    const archive = path.join(f.cwd, run.manifest.archive.path);
    const { appLog } = JSON.parse(await readFile(path.join(archive, "manifest.json"), "utf8"));
    const kept = await readFile(path.join(f.cwd, appLog.path), "utf8");
    assert.equal(appLog.sha256, digest(kept));
    const whole = await readFile(file, "utf8");
    assert.equal(run.manifest.appLog.sha256, digest(whole));
    if (mode === "unchanged") {
      assert.equal(kept, "");
      assert.equal(whole, "Previous pass\n");
    } else {
      assert.equal(kept, whole);
      assert.match(kept, /^Rotated\nCURRENT /);
      assert.match(appLog.scope, /cumulative/);
      assert.ok(!kept.includes(secret));
    }
  }
});
test("fresh-success-contract", async f => {
  await mkdir(path.join(f.output, "artifacts/business"), { recursive: true }); await writeFile(path.join(f.output, "artifacts/business/ARMY-OLD-stale.json"), '{"marker":"STALE-BUSINESS"}\n');
  const run = await execute(f, "fresh"); assert.equal(run.exitCode, 0, run.stderr); assert.equal(run.manifest.result.status, "passed"); assert.equal((await failures(f)).length, 0);
  assert.equal(run.manifest.productionBuild.directory, ".build/tester-army/next");
  assert.ok(run.manifest.productionBuild.inputs.every(entry => entry.path.startsWith(".build/tester-army/next/")), "runtime identity must reference compiler output outside the evidence archive");
  assert.ok(!(await readdir(f.output)).includes("next"), "evidence must not contain the production build");
  const pilotPaths = run.manifest.source.pilotInputs.map(entry => entry.path);
  assert.equal(new Set(pilotPaths).size, pilotPaths.length, "coverage proof must contain each input exactly once");
  const archiveDirectory = path.join(f.cwd, run.manifest.archive.path);
  const archived = JSON.parse(await readFile(path.join(archiveDirectory, "manifest.json"), "utf8")); assert.equal(archived.report.sha256, digest(await readFile(path.join(f.cwd, archived.report.path)))); assert.equal(archived.result.summary.passed, 2);
  assert.deepEqual(run.manifest.evidenceRoots, { sdk: ".e2e/army/coverage/results", business: ".e2e/army/coverage/artifacts" });
  assert.deepEqual(run.manifest.artifacts.map(entry => entry.path), [".e2e/army/coverage/results/fixture-fixture-business-report-0000000000000002/attempt-1/downloads/001-export.xlsx", ".e2e/army/coverage/artifacts/business/ARMY-HARNESS-current.json"], "SDK results and this run's business evidence only");
  assert.deepEqual(run.manifest.tracePaths, []);
  assert.deepEqual(archived.evidenceRoots, { sdk: `${run.manifest.archive.path}/results`, business: `${run.manifest.archive.path}/artifacts` });
  for (const entry of archived.artifacts) assert.equal(entry.sha256, digest(await readFile(path.join(f.cwd, entry.path))), "archived evidence must match its fingerprint");
  assert.ok(!(await allText(archiveDirectory)).includes("STALE-BUSINESS"));
});
test("critical-results-layout-and-scrub", async f => {
  const output = path.join(f.cwd, ".e2e/army/critical");
  await mkdir(path.join(output, "artifacts/chromium-desktop/old/trace"), { recursive: true }); await writeFile(path.join(output, "artifacts/chromium-desktop/old/trace/trace.zip"), "STALE-ZIP");
  const leaks = [...browserLeaks, "STALE-ZIP"];
  const clean = (text, label) => { for (const leak of leaks) assert.ok(!text.includes(leak), `${label} must not retain ${leak.slice(0, 12)}`); };
  const run = await execute(f, "critical-fresh", {}, "critical"); assert.equal(run.exitCode, 0, run.stderr); assert.equal(run.manifest.result.status, "passed");
  const trace = ".e2e/army/critical/results/access-boundaries-access-boundaries-0000000000000012/trace.md";
  const network = ".e2e/army/critical/artifacts/server-network.jsonl";
  assert.deepEqual(run.manifest.tracePaths, [trace]); assert.ok(run.manifest.artifacts.every(entry => entry.path.startsWith(".e2e/army/critical/results/") || entry.path.endsWith("artifacts/business/download-proof.json") || entry.path === network), "only current SDK and business proofs");
  const networkText = await readFile(path.join(f.cwd, network), "utf8");
  clean(networkText, "server network log");
  assert.ok(networkText.trim().split(/\r?\n/).map(line => JSON.parse(line)).some(entry => entry.kind === "guard-installed"), "the current server guard receipt is retained");
  const reportBytes = await readFile(path.join(output, "report.json")); assert.equal(run.manifest.report.sha256, digest(reportBytes), "the hash covers the scrubbed report");
  const report = JSON.parse(reportBytes.toString()); assert.equal(report.run.results.length, 3); assert.ok(report.run.results[1].attempts[0].appLog[0].text.includes("<redacted"));
  clean(reportBytes.toString(), "report.json"); clean(await readFile(path.join(f.cwd, trace), "utf8"), "trace.md");
  const screen = ".e2e/army/critical/results/estimate-integrity-business-0000000000000013/attempt-1/screen-at-failure.txt";
  clean(await readFile(path.join(f.cwd, screen), "utf8"), "screen-at-failure.txt");
  assert.ok(run.manifest.confidentiality.reportValuesRedacted > 0); assert.equal(run.manifest.confidentiality.tracePagesRewritten, 1);
  assert.equal(run.manifest.confidentiality.failureScreensRewritten, 1);
  const business = JSON.parse(await readFile(path.join(output, "artifacts/business/download-proof.json"), "utf8"));
  clean(JSON.stringify(business), "business JSON"); assert.equal(business.expectedCents, 101);
  const archiveDirectory = path.join(f.cwd, run.manifest.archive.path);
  assert.deepEqual((await readdir(archiveDirectory)).sort(), ["artifacts", "logs", "manifest.json", "report.json", "results"], "current business proofs are archived");
  clean(await allText(archiveDirectory), "archive");
  const archived = JSON.parse(await readFile(path.join(archiveDirectory, "manifest.json"), "utf8"));
  assert.deepEqual(archived.tracePaths, [`${run.manifest.archive.path}/results/access-boundaries-access-boundaries-0000000000000012/trace.md`]);
  for (const entry of archived.artifacts) assert.equal(entry.sha256, digest(await readFile(path.join(f.cwd, entry.path))), "archived evidence must match its fingerprint");
  await assert.rejects(readFile(path.join(output, "artifacts/chromium-desktop/old/trace/trace.zip")), { code: "ENOENT" });
  const missing = await execute(f, "critical-no-trace", {}, "critical"); assert.equal(missing.exitCode, 3); assert.equal(missing.manifest.result.status, "evidence_unavailable"); assert.match(missing.manifest.result.error, /did not retain their traces/);
});
test("coverage-browser-scrub", async f => {
  const clean = (text, label) => { for (const leak of browserLeaks) assert.ok(!text.includes(leak), `${label} must not retain ${leak.slice(0, 12)}`); };
  const run = await execute(f, "coverage-leaks"); assert.equal(run.exitCode, 0, run.stderr); assert.equal(run.manifest.result.status, "passed");
  const reportBytes = await readFile(path.join(f.output, "report.json")); assert.equal(run.manifest.report.sha256, digest(reportBytes), "the hash covers the scrubbed report");
  clean(reportBytes.toString(), "coverage report.json"); assert.deepEqual(run.manifest.tracePaths, []);
  assert.equal(run.manifest.confidentiality.valuesRetained, false); assert.ok(run.manifest.confidentiality.browserEvidence.reportValuesRedacted > 0, "the 0.20 app-log rules must apply to coverage too");
  const archiveDirectory = path.join(f.cwd, run.manifest.archive.path); clean(await allText(archiveDirectory), "coverage archive");
  const archived = JSON.parse(await readFile(path.join(archiveDirectory, "manifest.json"), "utf8")); assert.equal(archived.report.sha256, digest(await readFile(path.join(f.cwd, archived.report.path))));
});
test("list-keeps-business-evidence", async f => {
  await mkdir(path.join(f.output, "artifacts/business"), { recursive: true }); await writeFile(path.join(f.output, "artifacts/business/keep.json"), '{"marker":"KEEP-BUSINESS"}\n');
  const run = await execute(f, "list", {}, "coverage-list"); assert.equal(run.exitCode, 0, run.stderr); assert.equal(run.manifest.result.status, "collected");
  assert.equal(await readFile(path.join(f.output, "artifacts/business/keep.json"), "utf8"), '{"marker":"KEEP-BUSINESS"}\n', "discovery must not clear business evidence");
});
// A writing mode on a remote Supabase needs the per-run acknowledgement of its
// host (shared-write-guard.mjs); one that only a .env file supplies does not count.
test("shared-write-refusal", async f => {
  const remote = { NEXT_PUBLIC_SUPABASE_URL: "https://shared-project.supabase.co", E2E_ALLOWED_SUPABASE_HOST: "shared-project.supabase.co" };
  const refused = await execute(f, "critical-fresh", remote, "critical");
  assert.notEqual(refused.exitCode, 0); assert.equal(refused.manifest.result.status, "evidence_unavailable");
  assert.match(refused.manifest.result.error, /E2E_ARMY_SHARED_WRITE_HOST=shared-project\.supabase\.co/); assert.equal(refused.manifest.report, undefined);
  await writeFile(path.join(f.cwd, "node_modules/@next/env/index.js"), 'module.exports={loadEnvConfig(){process.env.E2E_ARMY_SHARED_WRITE_HOST="shared-project.supabase.co";}};\n');
  const fromEnvFile = await execute(f, "critical-fresh", remote, "critical");
  assert.notEqual(fromEnvFile.exitCode, 0); assert.match(fromEnvFile.manifest.result.error, /never delete their data/);
});
// A browser cannot observe whether its wrapper records source changes. Copy a
// real public input after the fixture Git commit, then mutate it in the real
// child process: neither git diff nor the src/public untracked scan sees it.
for (const [label, file] of [
  ["business-ts", "e2e/fixtures/business/corpus.ts"],
  ["business-xlsx", "e2e/fixtures/business/optima-hydraulique-fictif.xlsx"],
  ["corpus-selection-ts", "scripts/tester-army/business-corpus-selection.ts"],
]) {
  test(`changed-untracked-${label}`, async f => {
    const target = path.join(f.cwd, file);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(root, file), target);
    const before = await readFile(target);
    const tracked = await command(f.cwd, "git", ["ls-files", "--error-unmatch", file]);
    assert.notEqual(tracked.exitCode, 0, "the corpus input must be untracked");
    const run = await execute(f, "critical-fresh", { HARNESS_CORPUS_CHANGE: file }, "critical");
    const after = await readFile(target);
    assert.notDeepEqual(after, before, "the child must actually change this corpus input");
    assert.equal(run.manifest.source.changedDuringRun, true, "changed corpus inputs must invalidate native qualification");
    assert.equal(run.manifest.source.pilotInputs.find(entry => entry.path === file)?.sha256, digest(before));
    assert.equal(run.manifest.source.pilotInputsAfter.find(entry => entry.path === file)?.sha256, digest(after));
  });
}
await runCases();
assert.deepEqual(await readFile(path.join(root, "scripts/run-tester-army.mjs")), workspaceRunnerBytes, "workspace runner must remain frozen during check");
if (helperBytes) assert.deepEqual(await readFile(helperPath), helperBytes, "helper must remain frozen during check");
const receipt = { schemaVersion: "miaouffrage-setup-archive-check-1", finishedAt: new Date().toISOString(), scope: "isolated real wrapper/child/filesystem; no browser, auth, database or product qualification", source: { baseline, runnerSha256: digest(runnerBytes), helperSha256: helperBytes ? digest(helperBytes) : null, fixtureCliSha256: digest(fixtureCli) }, directory: relative(directory), results, passed: results.filter(item => item.status === "passed").length, failed: results.filter(item => item.status === "failed").length };
const file = path.join(directory, "receipt.json"); const bytes = `${JSON.stringify(receipt, null, 2)}\n`; await writeFile(file, bytes, { flag: "wx" });
console.log(JSON.stringify({ receipt: relative(file), sha256: digest(bytes), passed: receipt.passed, failed: receipt.failed, failures: results.filter(item => item.status === "failed").map(({ name, error }) => ({ name, error })) }));
process.exitCode = receipt.failed ? 1 : 0;
