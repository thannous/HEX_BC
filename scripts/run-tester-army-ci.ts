import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";
import { compactPhaseArchives } from "./tester-army/ci-archive-copies";
import { selectBusinessCorpus } from "./tester-army/business-corpus-selection";

import { BROWSER_RESTRICTED_LOCAL_PORTS, describeSafeFailure, runLocalSupabaseCi } from "../src/test/local-supabase-ci";
import { assertLoopbackSupabaseUrl, type LocalSupabaseStatus } from "../src/test/local-supabase-status";
import { SafeDiagnosticError } from "../src/test/safe-diagnostic-error";
import { createLocalCiEnvironment, type SupabaseEnvironment } from "../src/test/supabase-cli";
import type { Database } from "../src/types/database";
import { withPreparedRunnerDatabase } from "./tester-army/prepared-runner-db";
import { prepareBusinessJourneyFixtures } from "./tester-army/business-journey-fixtures";
import { startBlockedStatementWatch } from "./tester-army/blocked-statements";
import { awaitBrowserInstall } from "./tester-army/browser-install";
import { resolveDelegatedDatabaseChecks } from "./tester-army/database-checks";
import { runExplorationCampaign } from "./tester-army/exploration-campaign";
import { runCalcV3Campaign } from "./tester-army/calc-v3-campaign";
import {
  CALC_V3_PHASES, CALC_V3_PHASE_DEFINITIONS, CALC_V3_FORBIDDEN_PORTS, calcV3Scope, parseCalcV3Phases, type CalcV3Phase,
} from "./tester-army/calc-v3-phases";
import { runDevLoopSession } from "./tester-army/dev-loop";
import {
  DEFAULT_DEV_LOOP_TTL_MINUTES, DEV_LOOP_SESSION_SCOPE, DEV_LOOP_STATE_FILE, DEV_LOOP_STATE_SCHEMA, DEV_LOOP_TTL_RANGE,
  isGestureLab, LoopStateStore, proveLoopClosed, stackInputsDigest, supervisorModulesDigest,
} from "./tester-army/dev-loop-state";
import { CRITICAL_JOURNEY_FILE, FULL_JOURNEY_FILE } from "./tester-army/journey-files.mjs";
import {
  ciRetries, describeNotPassed, describeQuarantined, describeTolerated, journeyOutcomes, quarantineProblems, summaryProvesPass,
  toleratesKnownIntermittent, type QuarantinedJourney,
} from "./tester-army/journey-outcomes";
import {
  grepAlternativeProblems, listArmySelection, localJourneyCoverageProblems, selectionPreflightProblems,
} from "./tester-army/journey-preflight.mjs";
import { discoverScenarios, isolatedParallelCases, scenarioPattern } from "./tester-army/scenario-shards";
import { sharedExecutionInputs } from "./tester-army/shared-journeys";
import { buildSourceEvidence, prepareArmyTypeScriptConfig, redactOutput, sqlInventory, untrackedJourneyInputs } from "./tester-army/local-recipe-common.mjs";
import { ARMY_DEFAULT_APP_PORT, armyApplicationEnvironment } from "./tester-army/application-environment";
import { buildOutputEvidence } from "./tester-army/build-local.mjs";
import { LOCAL_RUNTIME_DIST, needsLocalRuntime } from "./tester-army/local-runtime-build.mjs";
import {
  decidePrebuiltReuse, installPrebuiltLocalRuntime, installPrebuiltOutput, prebuiltRefusalWarning, readPrebuiltCandidate, removeInstalledOutput,
  verifyInstalledOutput, type PrebuiltCandidate, type PrebuiltDecision,
} from "./tester-army/prebuilt-build";
import { assertLocalAppPortAvailable, describeArmyRunFailure, outputTail, reserveAppPort } from "./tester-army/app-port";
import { runLocalDevelopmentSession } from "./tester-army/local-development";
import { EvidenceRetentionError, failedPhase, keepRunError } from "./tester-army/phase-failure";
import { createKnownSecretsFile, createLineLog, startProcessWatch } from "./tester-army/hang-diagnostic";
import { startOrderTimings } from "./tester-army/file-durations";
import { aloneInShardFiles, loadShardDurations, neverTogetherGroups } from "./tester-army/select-journeys";
import { assertInstalledDependencies } from "./tester-army/installed-dependencies.mjs";

const suite = process.argv[2];
if (!["critical", "full", "dev", "dev-loop", "calc-v3", "explore"].includes(suite)) {
  throw new Error("Usage: run-tester-army-ci.ts critical|full|dev|dev-loop|calc-v3|explore [--app-port PORT] [critical or full: --grep PATTERN | --files A.e2e.ts,B.e2e.ts] [critical or full: --shard I/N] [critical or full: --tenant-calc-engine 3|absent] [full only: --phase development] [calc-v3 only: --phase NAME[,NAME...] [one phase only: --grep PATTERN]] [dev-loop only: --ttl-minutes N]");
}
// Journey files a --files run may name: critical and local journeys of the
// critical suite; for full, any journey folder of its selection (its shards,
// the takeoff journeys and their login setup among them).
const FILES_PATTERN = suite === "full" ? FULL_JOURNEY_FILE : CRITICAL_JOURNEY_FILE;
let grep: string | undefined;
let scenarios: string[] | undefined;
let selectedFixtureFiles: string[] | undefined;
let files: string[] = [];
// The calc-v3 phases to run on this stack, in this order (a group job runs several); none: the complete campaign.
let calcV3Phases: CalcV3Phase[] | undefined;
// The development phase of the full suite alone: its own job in a sharded nightly run.
let fullPhase: "development" | undefined;
// This run's place among the parallel jobs of one selection (docs/testing/tester-army-ci.md), recorded only.
let shard: { index: number; total: number } | undefined;
let appPort = ARMY_DEFAULT_APP_PORT;
let ttlMinutes = DEFAULT_DEV_LOOP_TTL_MINUTES;
// Test the defaults of a fresh tenant unless the recipe requests saved coefficients.
let tenantCalcEngine: 3 | "absent" | undefined;
const suppliedOptions = new Set<string>();
for (let index = 3; index < process.argv.length; index += 2) {
  const option = process.argv[index];
  const value = process.argv[index + 1];
  if (!["--grep", "--files", "--scenarios", "--app-port", "--phase", "--ttl-minutes", "--shard", "--tenant-calc-engine"].includes(option) || suppliedOptions.has(option) || !value?.trim()) {
    throw new Error("Only one --app-port, one --grep or --files, one --shard, one --tenant-calc-engine and one --phase with explicit values are allowed.");
  }
  suppliedOptions.add(option);
  if (option === "--files") {
    // Impact selection (scripts/tester-army/select-journeys.ts): the e2e CLI
    // narrows the critical or full tests glob to these files and still runs the
    // login setup they depend on. Each file must exist and must run, checked below.
    if ((suite !== "critical" && suite !== "full") || suppliedOptions.has("--grep")) {
      throw new Error("--files is restricted to critical and full and excludes --grep.");
    }
    files = value.split(",");
    if (new Set(files).size !== files.length || files.some((file) => !FILES_PATTERN.test(file) || !fs.existsSync(file))) {
      throw new Error(suite === "full"
        ? "full --files lists distinct existing e2e/army/{critical,extended,local,takeoff}/**/*.e2e.ts paths, comma-separated."
        : "--files lists distinct existing e2e/army/critical or e2e/army/local *.e2e.ts paths, comma-separated.");
    }
  } else if (option === "--scenarios") {
    scenarios = value.split(",");
  } else if (option === "--grep") {
    if (files.length) throw new Error("--grep excludes --files.");
    // A dev-loop session selects its journeys per `run`, never at start.
    if (suite === "dev" || suite === "dev-loop" || suite === "explore") {
      throw new Error("--grep is restricted to critical, full and one calc-v3 phase; dev and dev-loop cannot be filtered.");
    }
    // Forwarded to two command lines: a leading dash would read as their next flag.
    if (suite === "full" && value.startsWith("-")) throw new Error("A full --grep pattern cannot start with a dash.");
    new RegExp(value);
    grep = value;
  } else if (option === "--shard") {
    const match = /^([1-9][0-9]?)\/([1-9][0-9]?)$/.exec(value);
    if ((suite !== "critical" && suite !== "full") || !match || Number(match[1]) > Number(match[2])) {
      throw new Error("--shard I/N is restricted to critical and full, with 1 <= I <= N <= 99.");
    }
    shard = { index: Number(match[1]), total: Number(match[2]) };
  } else if (option === "--tenant-calc-engine") {
    if ((suite !== "critical" && suite !== "full") || (value !== "3" && value !== "absent")) {
      throw new Error("--tenant-calc-engine is restricted to critical and full and accepts only 3 or absent.");
    }
    tenantCalcEngine = value === "3" ? 3 : "absent";
  } else if (option === "--phase" && suite === "full") {
    if (value !== "development") throw new Error("full --phase names its development phase only; --files or --grep narrow its full phase.");
    fullPhase = value;
  } else if (option === "--phase") {
    if (suite !== "calc-v3") throw new Error("--phase is restricted to calc-v3 (its phases) and full (development).");
    calcV3Phases = parseCalcV3Phases(value);
  } else if (option === "--ttl-minutes") {
    if (suite !== "dev-loop" || !/^[0-9]+$/.test(value) || Number(value) < DEV_LOOP_TTL_RANGE[0] || Number(value) > DEV_LOOP_TTL_RANGE[1]) {
      throw new Error(`--ttl-minutes is restricted to dev-loop: an integer from ${DEV_LOOP_TTL_RANGE[0]} to ${DEV_LOOP_TTL_RANGE[1]}.`);
    }
    ttlMinutes = Number(value);
  } else {
    if (!/^[0-9]+$/.test(value) || Number(value) < 1024 || Number(value) > 65535) {
      throw new Error("--app-port must be an integer from 1024 to 65535; the host is always loopback.");
    }
    if (BROWSER_RESTRICTED_LOCAL_PORTS.has(Number(value))) {
      throw new Error("--app-port is blocked by the browser for HTTP; choose an unrestricted local port.");
    }
    // The loop binds `next start` on this port for hours: never the developers' local stack.
    if (suite === "dev-loop" && CALC_V3_FORBIDDEN_PORTS.has(String(Number(value)))) {
      throw new Error("dev-loop --app-port refuses 45585 and 33485, the ports of the developers' local acceptance stack.");
    }
    appPort = Number(value);
  }
}
if (scenarios) {
  if (!shard || grep !== undefined || (suite !== "critical" && suite !== "full")) {
    throw new Error("--scenarios requires a critical or full shard and excludes --grep.");
  }
  grep = scenarioPattern(files, scenarios);
}
// The journey environment below is an allowlist: forward the e2e.config.ts
// worker knob explicitly, and refuse an invalid value before any SQL step.
const workers = process.env.E2E_ARMY_WORKERS ?? "";
if (workers !== "" && !/^[1-4]$/.test(workers)) {
  throw new Error(`E2E_ARMY_WORKERS must be an integer from 1 to 4 (default 1); received "${workers}".`);
}
// One retry of a failed journey, in CI only and only for the campaigns that qualify a change (critical, full and its
// takeoff shards, calc-v3): it tells an intermittent journey from one that fails twice. A journey that needed it
// keeps its campaign red (journey-outcomes.ts). Exploration, the development sessions and a workstation run keep zero.
const retries = suite === "critical" || suite === "full" || suite === "calc-v3" ? ciRetries(process.env) : 0;
if (suite === "calc-v3" && grep && calcV3Phases?.length !== 1) throw new Error("A calc-v3 --grep filters exactly one --phase.");
if (fullPhase && (grep || files.length || shard)) throw new Error("full --phase development runs that phase alone: no --grep, --files or --shard.");
// A filtered full run proves only the production full selection it filters;
// the development phase (its own journeys) runs with the unfiltered suite only,
// or alone (--phase development) beside the shards of a sharded full suite.
const fullPhases = fullPhase ? [fullPhase] : grep || files.length ? ["full"] : ["full", "development"];
const selectedBusinessCorpus = selectBusinessCorpus();
// Corpus routing reaches only the Node journey process and collection. It is
// deliberately absent from the backend, build and browser app environments.
const businessJourneyEnvironment = selectedBusinessCorpus.journeyEnvironment;
const root = process.cwd();
const evidence = path.join(root, ".e2e/army/ci", `${new Date().toISOString().replace(/[:.]/g, "-")}-${suite}`);
fs.mkdirSync(evidence, { recursive: true });
// Exercise internal recovery on the owned stack with a per-run secret.
const localCronSecret = randomUUID();
const knownSecrets: string[] = [];
// CI only (e2e-army-critical.yml, issue #715): a folder no artifact uploads, where the runner records its
// secrets (mode 0600) and its process list shortly before the step's limit, for the diagnostic step that runs
// after a step that left no evidence (scripts/tester-army/hang-diagnostic.ts).
const hangWatchDirectory = process.env.ARMY_HANG_WATCH_DIR?.trim() || undefined;
const recordSecrets = hangWatchDirectory ? createKnownSecretsFile(hangWatchDirectory) : undefined;
/** Every secret of the run: redacted from its output, refused in its evidence, recorded for the diagnostic. */
function rememberSecret(...secrets: Array<string | undefined>) {
  for (const secret of secrets) if (secret) knownSecrets.push(secret);
  recordSecrets?.(...secrets);
}
rememberSecret(localCronSecret);
const hangWatchMinutes = process.env.ARMY_HANG_WATCH_AFTER_MINUTES?.trim();
if (hangWatchDirectory && hangWatchMinutes) {
  if (!/^[1-9][0-9]{0,2}$/.test(hangWatchMinutes)) throw new Error("ARMY_HANG_WATCH_AFTER_MINUTES must be a whole number of minutes from 1 to 999.");
  startProcessWatch(hangWatchDirectory, Number(hangWatchMinutes) * 60_000);
}
// dev and dev-loop keep the owned stack until Ctrl+C, SIGTERM or (dev-loop) their idle TTL.
const interactive = suite === "dev" || suite === "dev-loop";
const developmentStop = new AbortController();
const interruptDevelopment = () => developmentStop.abort("SIGINT");
const terminateDevelopment = () => developmentStop.abort("SIGTERM");
const developmentNetworkLog = path.join(root, ".e2e/army/coverage", `${path.basename(evidence)}-network.jsonl`);
const parallelCases = isolatedParallelCases(suite, workers, files, root);
const manifest: Record<string, unknown> = {
  schemaVersion: "army-native-ci-1",
  suite,
  businessCorpus: { identity: selectedBusinessCorpus.identity, mode: selectedBusinessCorpus.mode },
  startedAt: new Date().toISOString(),
  command: [process.execPath, ...process.argv.slice(1)],
  node: process.version,
  platform: process.platform,
  appOrigin: `http://localhost:${appPort}`,
  // The run, attempt and job that produced this evidence: an aggregate proves no journey from another attempt's
  // artifact, which a rerun that uploads none leaves in place under the same name.
  ...(process.env.GITHUB_RUN_ID ? { ci: { runId: Number(process.env.GITHUB_RUN_ID), runAttempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    job: process.env.GITHUB_JOB ?? null } } : {}),
  scope: suite === "dev" ? "interactive-development" : suite === "dev-loop" ? DEV_LOOP_SESSION_SCOPE
    : grep || files.length ? `filtered-${suite}` : calcV3Phases ? calcV3Scope(calcV3Phases) : fullPhase ? `full-${fullPhase}` : suite,
  ...(suite === "dev-loop" ? { qualification: false, ttlMinutes } : {}),
  ...(scenarios ? { scenarios } : grep ? { grep } : {}),
  // Not `files`: retainEvidence writes the evidence inventory under that key.
  ...(files.length ? { journeyFiles: files } : {}),
  ...(shard ? { shard } : {}),
  ...(tenantCalcEngine ? { tenantCalcEngine } : {}),
  ...(calcV3Phases ? { calcV3Phases } : {}),
  ...(suite === "full" && !fullPhases.includes("development")
    ? { phasesNotRun: { development: "a filtered full run proves only the selected journeys of its production full phase" } }
    : {}),
  ...(suite === "full" && !fullPhases.includes("full")
    ? { phasesNotRun: { full: "--phase development runs the development phase alone; the shards of the full suite run its full phase" } }
    : {}),
  ...(suite === "dev" ? { e2e: "not-run" } : { workers: suite === "calc-v3"
    ? Math.max(...(calcV3Phases ?? CALC_V3_PHASES).map((phase) => CALC_V3_PHASE_DEFINITIONS[phase].parallelWorkers ?? 1))
    : Number(workers || 1) }),
  ...(suite === "critical" || suite === "full" || suite === "calc-v3" ? { retries } : {}),
  ...(suite === "critical" ? { parallelCases } : {}),
  status: "preparing",
  steps: [],
};
// Where a step, a journey phase and their checks record evidence. Every suite
// uses this run's own; a dev-loop iteration passes its own directory and
// manifest, so each iteration keeps its checks and evidence.
interface RunContext { evidence: string; manifest: Record<string, unknown>; grep?: string; files: string[]; lab?: string }
const mainContext: RunContext = { evidence, manifest, grep, files };
let loopState: LoopStateStore | undefined;

/** The revision, tracked diff and application inputs, plus the untracked journey files the diff leaves out. */
async function runSourceEvidence() {
  return { ...await buildSourceEvidence(), untrackedJourneyInputs: untrackedJourneyInputs(),
    ...(["critical", "calc-v3"].includes(suite) ? { sharedInputs: sharedExecutionInputs(suite === "critical" && process.env.E2E_ARMY_NATIVE_WEBMCP === "1") } : {}) };
}

function redact(value: string) {
  return redactOutput(value, { NODE_ENV: "test", ...Object.fromEntries(knownSecrets.map((secret, index) => [`SECRET_${index}`, secret])) });
}

/**
 * Runs one step; a failure names its cause (TI-672): `failureCause` when the
 * step recorded one, otherwise the last lines of its output. The full output
 * stays in the step's retained log.
 */
async function runNode(args: string[], environment: NodeJS.ProcessEnv, name: string, context = mainContext,
  failureCause?: () => string | undefined) {
  console.log(`TesterArmy CI: ${name}`);
  const chunks: Buffer[] = [];
  // Written as it arrives, redacted line by line: a step stopped at its time limit
  // still leaves this log for the workflow's diagnostic (scripts/tester-army/hang-diagnostic.ts).
  // The complete output replaces it below, as before.
  const logFile = path.join(context.evidence, `${name}.log`);
  const progress = createLineLog(logFile, redact);
  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let bytes = 0;
    const capture = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 64 * 1024 * 1024) child.kill("SIGTERM");
      else { chunks.push(chunk); progress.write(chunk); }
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    const interrupt = () => child.kill("SIGINT");
    const terminate = () => child.kill("SIGTERM");
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    const removeHandlers = () => { process.off("SIGINT", interrupt); process.off("SIGTERM", terminate); };
    child.once("error", (error) => { removeHandlers(); reject(error); });
    child.once("close", (code, signal) => { removeHandlers(); resolve(code ?? (signal ? 130 : 3)); });
  });
  const output = redact(Buffer.concat(chunks).toString("utf8"));
  fs.writeFileSync(logFile, output);
  (context.manifest.steps as unknown[]).push({ name, command: [process.execPath, ...args], exitCode });
  if (exitCode !== 0) {
    let cause: string | undefined;
    try { cause = failureCause?.(); } catch { /* An unreadable record falls back to the output. */ }
    cause = redact(cause || `last output lines:\n    ${outputTail(output) || "(none)"}`);
    // The public job log and manifest receive it: the same privacy check as the evidence.
    if (failsPrivacyCheck(cause)) cause = "its cause failed the privacy check and stays in the retained log";
    throw new Error(`${name} failed with exit code ${exitCode} (retained log ${name}.log): ${cause}`);
  }
}

/** The app, build and journey environment of a backend, without the ARMY account. */
function applicationEnvironment(backend: URL, anonKey: string, serviceRoleKey: string): NodeJS.ProcessEnv {
  return armyApplicationEnvironment({ root, backend, anonKey, serviceRoleKey, appPort, recoverySecret: localCronSecret });
}

// The production build the army-build job of this workflow run made once (scripts/tester-army/army-build.ts), downloaded
// to ARMY_PREBUILT_BUILD_DIR. Read before the stack exists, so that the stack can take the API port it was built for; served
// only when the reuse rule (scripts/tester-army/prebuilt-build.ts) proves it is this checkout's build for this stack's origin
// and anon key. Anything else, an absent download included, builds here as before, and the manifest says why.
const prebuiltOffer = suite === "critical" || suite === "full" || suite === "calc-v3"
  ? readPrebuiltCandidate(process.env.ARMY_PREBUILT_BUILD_DIR) : undefined;
const preferredApiPort = (() => {
  if (!prebuiltOffer || !("candidate" in prebuiltOffer)) return undefined;
  try {
    const origin = new URL(prebuiltOffer.candidate.prebuilt.backend);
    return origin.protocol === "http:" && origin.hostname === "127.0.0.1" && /^[0-9]+$/.test(origin.port) ? Number(origin.port) : undefined;
  } catch { return undefined; }
})();

async function reusePrebuiltBuild(backend: URL, anonKey: string): Promise<PrebuiltDecision> {
  if (!prebuiltOffer) return { reuse: false, reason: "this suite builds for itself" };
  if ("reason" in prebuiltOffer) return { reuse: false, reason: prebuiltOffer.reason };
  const { candidate } = prebuiltOffer;
  let decision: PrebuiltDecision;
  try {
    decision = decidePrebuiltReuse({ candidate, source: await buildSourceEvidence(), backendOrigin: backend.origin, anonKey,
      runtime: { node: process.version, platform: process.platform, arch: process.arch } });
    if (decision.reuse) {
      await installPrebuiltOutput(candidate, root);
      await prepareArmyTypeScriptConfig(root);
      decision = verifyInstalledOutput(candidate, await buildOutputEvidence());
    }
  } catch (error) {
    decision = { reuse: false, reason: `the prebuilt build could not be checked or installed (${redact(error instanceof Error ? error.message : String(error)).split("\n")[0]})` };
  }
  if (!decision.reuse) removeInstalledOutput(root, candidate.buildDirectoryName);
  return decision;
}

// The sources and stack .build/tester-army/local was built from in this process; a dev loop builds it again when they change.
let localRuntimeSource: string | undefined;

/** MergeOne local, the second build that the selected ChatGPT journeys serve: the army-build job's, otherwise built here. */
async function localRuntimeBuild(environment: NodeJS.ProcessEnv, context = mainContext, offered?: PrebuiltCandidate) {
  const pairs = suite === "dev-loop" && context.grep ? await listArmySelection({ root, suite: "critical", grep: context.grep,
    env: { ...createLocalCiEnvironment(process.env), ...businessJourneyEnvironment } }) : undefined;
  if (!needsLocalRuntime(pairs ? pairs.map((pair) => pair.file) : selectedFixtureFiles ?? context.files)) return;
  const source = JSON.stringify((await buildSourceEvidence()).inputs);
  if (localRuntimeSource === source) return;
  if (offered) {
    let decision: PrebuiltDecision;
    try {
      decision = installPrebuiltLocalRuntime(offered, root);
      if (decision.reuse) decision = verifyInstalledOutput({ build: { compiledOutput: offered.prebuilt.localRuntime } }, await buildOutputEvidence(root, LOCAL_RUNTIME_DIST));
    } catch (error) {
      decision = { reuse: false, reason: redact(error instanceof Error ? error.message : String(error)).split("\n")[0] };
    }
    context.manifest.localRuntimeBuild = decision.reuse ? { source: "prebuilt", digest: offered.prebuilt.localRuntime?.digest } : { source: "local", prebuiltRefused: decision.reason };
    if (decision.reuse) {
      localRuntimeSource = source;
      return;
    }
    console.log(`TesterArmy CI: building MergeOne local here: ${decision.reason}`);
  }
  await runNode(["scripts/tester-army/local-runtime-build.mjs"], environment, "local-runtime-build", context);
  localRuntimeSource = source;
}

/**
 * The production build of this run: the army-build job's when the reuse rule accepts it, otherwise
 * scripts/tester-army/build-local.mjs here, as before. The manifest records which, and why.
 */
async function productionBuild(environment: NodeJS.ProcessEnv, backend: URL, anonKey: string) {
  // On a PR cache miss, reach runNode's spawn
  // before yielding so the child runs during the synchronous database reset.
  const buildsForPrStack = (suite === "critical" || suite === "full" || suite === "calc-v3") && process.env.GITHUB_EVENT_NAME === "pull_request" &&
    !process.env.ARMY_PREBUILT_BUILD_DIR;
  const decision: PrebuiltDecision = buildsForPrStack
    ? { reuse: false, reason: "PR shards build for their own stack" }
    : await reusePrebuiltBuild(backend, anonKey);
  const offered = prebuiltOffer && "candidate" in prebuiltOffer ? prebuiltOffer.candidate : undefined;
  if (decision.reuse && offered) {
    manifest.build = {
      source: "prebuilt", artifact: offered.prebuilt.artifact, buildId: offered.build.buildId,
      ...(process.env.ARMY_PR_BUILD_TREE ? { testedTree: process.env.ARMY_PR_BUILD_TREE, archiveSha256: process.env.ARMY_PR_BUILD_SHA256 } : {}),
      buildManifest: `builds/${offered.buildDirectoryName}/manifest.json`, buildManifestSha256: offered.buildManifestSha256,
      compiledOutputDigest: offered.prebuilt.compiledOutputDigest,
    };
    console.log(`TesterArmy CI: build reused from artifact ${offered.prebuilt.artifact.name} (run ${offered.prebuilt.artifact.runId}, attempt ${offered.prebuilt.artifact.runAttempt})`);
    if (suite === "critical" || suite === "full") await localRuntimeBuild(environment, mainContext, offered);
    return;
  }
  if (prebuiltOffer) {
    manifest.build = { source: "local", prebuiltRefused: decision.reuse ? "unknown" : decision.reason, ...(offered ? { artifact: offered.prebuilt.artifact } : {}) };
    console.log(`TesterArmy CI: building here, the prebuilt build is not reused: ${decision.reuse ? "unknown" : decision.reason}`);
    const warning = prebuiltRefusalWarning(process.env.ARMY_PREBUILT_BUILD_DIR, decision);
    if (warning) console.log(warning);
  }
  await runNode(["scripts/tester-army/build-local.mjs", "--execute"], environment, "build");
  if (suite === "critical" || suite === "full") await localRuntimeBuild(environment);
}

// The production build of critical, full and calc-v3 needs only the stack's
// origin and keys (it never receives the ARMY account or the SQL transport): it
// starts as soon as the stack runs, while db reset, pgTAP and the RLS matrix
// prepare and check the database (db reset alone when a pull request or a push to
// main delegates the other two). runApplication, which runs only after they pass,
// awaits it.
// Some SQL maintenance probes require NOWAIT table locks. An explicit serial campaign keeps the build's reads
// away from that qualification window; every database, build and browser check still runs unchanged.
const buildsEarly = process.env.E2E_ARMY_SERIAL_BUILD !== "1" && (suite === "critical" ||
  (suite === "full" && !fullPhases.every((phase) => phase === "development")) ||
  (suite === "calc-v3" && (calcV3Phases ?? CALC_V3_PHASES).some((phase) => CALC_V3_PHASE_DEFINITIONS[phase].serverMode === "production")));
let earlyBuild: { origin: string; anonKey: string; done: Promise<void> } | undefined;

function startEarlyBuild(status: Readonly<LocalSupabaseStatus>) {
  const backend = new URL(status.url);
  assertLoopbackSupabaseUrl(backend.href);
  rememberSecret(status.anonKey, status.serviceRoleKey);
  const done = productionBuild(applicationEnvironment(backend, status.anonKey, status.serviceRoleKey), backend, status.anonKey);
  // Awaited by runApplication, or in main's finally when the database checks fail first.
  done.catch(() => {});
  earlyBuild = { origin: backend.origin, anonKey: status.anonKey, done };
}

async function awaitEarlyBuild(build: NonNullable<typeof earlyBuild>, backend: URL, anonKey: string) {
  if (build.origin !== backend.origin || build.anonKey !== anonKey) {
    throw new Error("The production build was started for another backend than the journeys'.");
  }
  await build.done;
}

// Started once the stack is proven owned, stopped before the stack is destroyed.
let blockedStatementWatch: ReturnType<typeof startBlockedStatementWatch> | undefined;

async function runApplication(local: SupabaseEnvironment) {
  try { await runOwnedApplication(local); }
  catch (error) {
    const diagnostic = redact(error instanceof Error ? error.message : String(error));
    manifest.applicationFailure = diagnostic;
    throw new SafeDiagnosticError(diagnostic);
  } finally {
    await blockedStatementWatch?.stop();
  }
}

async function runOwnedApplication(local: SupabaseEnvironment) {
  if (interactive && developmentStop.signal.aborted) return;
  if (local.RLS_E2E_EPHEMERAL !== "1" || local.RLS_E2E_LOCAL !== "1") throw new Error("An owned ephemeral stack is required.");
  const backend = new URL(local.NEXT_PUBLIC_SUPABASE_URL!);
  assertLoopbackSupabaseUrl(backend.href);
  if (backend.protocol !== "http:" || backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash) {
    throw new Error("Only a bare loopback HTTP backend is allowed.");
  }
  rememberSecret(local.NEXT_PUBLIC_SUPABASE_ANON_KEY!, local.SUPABASE_SERVICE_ROLE_KEY!);
  if (!local.E2E_ARMY_LOCAL_DB_URL || !local.E2E_ARMY_LOCAL_PSQL) throw new Error("The owned local SQL fixture transport is required.");
  rememberSecret(local.E2E_ARMY_LOCAL_DB_URL, decodeURIComponent(new URL(local.E2E_ARMY_LOCAL_DB_URL).password));
  // Which statement ran for more than a second, and which backend blocked it
  // (blocked-statements.jsonl). An interactive session has no journeys to explain.
  if (!interactive) {
    blockedStatementWatch = startBlockedStatementWatch({
      databaseUrl: local.E2E_ARMY_LOCAL_DB_URL, psql: local.E2E_ARMY_LOCAL_PSQL, evidence, manifest, redact,
    });
  }
  // auth-js reports a dropped connection without its cause; keep it here.
  let networkFailure: unknown;
  const admin = createClient<Database>(backend.origin, local.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
    global: {
      fetch: async (input, init) => {
        try {
          return await fetch(input, init);
        } catch (error) {
          networkFailure = error;
          throw error;
        }
      },
    },
  });
  // A provisioning failure names its step and only allowlisted identifiers
  // (error name, HTTP status, machine code, network cause), never a message.
  const provisioning: { completed: string[]; failed?: { step: string; detail: string } } = { completed: [] };
  manifest.provisioning = provisioning;
  const provisioningFailure = (step: string, summary: string, error: unknown, status?: number, observed?: string) => {
    const detail = [
      error == null ? undefined : describeSafeFailure(error, status),
      networkFailure === undefined ? undefined : `network ${describeSafeFailure(networkFailure)}`,
      observed,
    ].filter(Boolean).join("; ") || "unexpected result";
    provisioning.failed = { step, detail };
    return new SafeDiagnosticError(`${summary} [step ${step}: ${detail}]`);
  };
  const email = `army-ci-${randomUUID()}@example.test`;
  // TesterArmy masks any 8 characters in a row a text shares with the password: beginning it like the journeys' own names
  // (« ARMY-<time> ») masked those names in the reports and downloads of a run in 4,096 (#1667).
  const password = `${randomUUID()}-Aa1!`;
  rememberSecret(email, password);
  const { data: user, error: userError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (userError || !user.user) throw provisioningFailure("create account", "Could not create the local ARMY account.", userError);
  provisioning.completed.push("create account");
  if (interactive && developmentStop.signal.aborted) return;
  const { data: memberships, error: membershipError, status: membershipStatus } = await admin.from("tenant_memberships")
    .select("tenant_id, role, is_default").eq("user_id", user.user.id);
  if (membershipError || memberships?.length !== 1 || memberships[0].role !== "admin" || !memberships[0].is_default) {
    throw provisioningFailure("verify personal tenant", "New ARMY account must own exactly one default personal admin tenant.",
      membershipError, membershipStatus, memberships
        ? `memberships=${memberships.length} default-admin=${memberships.filter((row) => row.role === "admin" && row.is_default).length}`
        : undefined);
  }
  provisioning.completed.push("verify personal tenant");
  const tenantId = memberships[0].tenant_id;
  if (interactive && developmentStop.signal.aborted) return;
  const { data: tenant, error: tenantError, status: tenantStatus } = await admin.from("tenants")
    .update({ name: `ARMY CI ${suite}` }).eq("id", tenantId).eq("created_by", user.user.id)
    .eq("is_active", true).select("id").single();
  if (tenantError || tenant?.id !== tenantId) {
    throw provisioningFailure("verify owned tenant", "Could not verify the newly owned ARMY tenant.", tenantError, tenantStatus);
  }
  provisioning.completed.push("verify owned tenant");
  if (interactive && developmentStop.signal.aborted) return;
  // GEN's reviewed one-hour component costs exactly 4,000 cents. Create its
  // basis only for this newly provisioned CI owner, never alter existing roles.
  const { data: laborRole, error: laborRoleError, status: laborRoleStatus } = await admin.from("labor_roles").insert({
    tenant_id: tenantId, user_id: user.user.id, name: "ARMY CI generated-work basis",
    hourly_rate_cents: 4000, position: 0, is_active: true,
  }).select("id, tenant_id, user_id, hourly_rate_cents, position, is_active").single();
  if (laborRoleError || !laborRole) {
    throw provisioningFailure("create labor basis", "Could not create the owned GEN labor-rate basis.", laborRoleError, laborRoleStatus);
  }
  provisioning.completed.push("create labor basis");
  if (interactive && developmentStop.signal.aborted) return;
  const { data: preferredRole, error: preferredRoleError, status: preferredRoleStatus } = await admin.from("labor_roles")
    .select("id, hourly_rate_cents, position").eq("tenant_id", tenantId).eq("user_id", user.user.id)
    .eq("is_active", true).order("position", { ascending: true }).order("id", { ascending: true }).limit(1).single();
  if (preferredRoleError || preferredRole?.id !== laborRole.id || preferredRole.hourly_rate_cents !== 4000 || preferredRole.position !== 0) {
    throw provisioningFailure("verify labor basis", "The owned GEN basis must be the first active labor role at exactly 4,000 cents.",
      preferredRoleError, preferredRoleStatus);
  }
  provisioning.completed.push("verify labor basis");
  if (interactive && developmentStop.signal.aborted) return;
  const { data: article, error: articleError, status: articleStatus } = await admin.from("products").insert({
    tenant_id: tenantId, reference: "ARMY-CU22-ML", designation: "ARMY cuivre plomberie 22 mm",
    unit: "ml", unit_price_cents: 1234, is_active: true,
  }).select("id").single();
  if (articleError || !article) {
    throw provisioningFailure("create catalogue article", "Could not create the local ARMY catalogue fixture.", articleError, articleStatus);
  }
  provisioning.completed.push("create catalogue article");
  if (interactive && developmentStop.signal.aborted) return;
  const { data: policyBefore, error: policyBeforeError, status: policyBeforeStatus } = await admin.from("tenant_calc_policies")
    .select("tenant_id").eq("tenant_id", tenantId);
  if (policyBeforeError || policyBefore?.length !== 0) {
    throw provisioningFailure("verify absent calc policy", "The new ARMY tenant must start without a calc policy row.",
      policyBeforeError, policyBeforeStatus);
  }
  provisioning.completed.push("verify absent calc policy");
  let tenantCalcPolicy: Record<string, unknown> = { before: "absent", after: "absent" };
  if (tenantCalcEngine === 3) {
    const engine = tenantCalcEngine;
    const [fo, mo] = [1.3, 1.2];
    const reason = "ARMY: explicit default coefficients (--tenant-calc-engine 3)";
    const { data: policy, error: policyError, status: policyStatus } = await admin.rpc("set_tenant_calc_policy", {
      p_tenant_id: tenantId, p_new_estimate_calc_engine: engine, p_default_sale_coefficient_fo: fo,
      p_default_sale_coefficient_mo: mo, p_allowed_tax_rates_bp: [2000, 1000, 550, 210],
      p_change_reason: reason, p_actor_user_id: user.user.id,
    });
    if (policyError || policy?.tenant_id !== tenantId || policy.new_estimate_calc_engine !== engine ||
      (policy.default_sale_coefficient_fo === null ? null : Number(policy.default_sale_coefficient_fo)) !== fo ||
      (policy.default_sale_coefficient_mo === null ? null : Number(policy.default_sale_coefficient_mo)) !== mo ||
      JSON.stringify(policy.allowed_tax_rates_bp) !== "[2000,1000,550,210]") {
      throw provisioningFailure(`set calc policy ${engine}`, `Could not set the campaign tenant to engine ${engine}.`, policyError, policyStatus);
    }
    provisioning.completed.push(`set calc policy ${engine}`);
    tenantCalcPolicy = {
      before: "absent",
      after: { engine, fo: fo.toFixed(4), mo: mo.toFixed(4), allowedTaxRatesBp: [2000, 1000, 550, 210] },
      reason, writer: "public.set_tenant_calc_policy as service_role",
    };
  }
  const explorationFeatureFlags: Array<{ id: string; tenantId: string; key: string; before: boolean; enabled: boolean }> = [];
  if (suite === "explore") {
    // The server's local default does not populate the client feature-flags API.
    // Tenant bootstrap already inserted this disabled row: enable only that
    // prerequisite on the fresh owned tenant so the visible Metres entry exists.
    const key = "TAKEOFF_MODULE_ENABLED";
    const { data: before, error: beforeError, status: beforeStatus } = await admin.from("feature_flags")
      .select("id,tenant_id,flag_key,enabled,value").eq("tenant_id", tenantId).eq("flag_key", key).single();
    if (beforeError || !before || before.tenant_id !== tenantId || before.flag_key !== key || before.enabled !== false || before.value !== null) {
      throw provisioningFailure("verify exploration takeoff flag", "The fresh exploration tenant must have exactly one disabled takeoff flag.", beforeError, beforeStatus);
    }
    const { data: enabled, error: enabledError, status: enabledStatus } = await admin.from("feature_flags")
      .update({ enabled: true }).eq("id", before.id).eq("tenant_id", tenantId).eq("flag_key", key)
      .eq("enabled", false).is("value", null).select("id,tenant_id,flag_key,enabled,value").single();
    if (enabledError || !enabled || enabled.id !== before.id || enabled.tenant_id !== tenantId || enabled.flag_key !== key || enabled.enabled !== true || enabled.value !== null) {
      throw provisioningFailure("enable exploration takeoff flag", "The owned exploration takeoff flag readback differs.", enabledError, enabledStatus);
    }
    explorationFeatureFlags.push({ id: enabled.id, tenantId, key, before: before.enabled, enabled: enabled.enabled });
    provisioning.completed.push("enable exploration takeoff flag");
  }
  manifest.fixtures = {
    userId: user.user.id, tenantId, articleId: article.id, laborRole, backend: backend.origin, tenantCalcPolicy,
    ...(suite === "explore" ? { explorationFeatureFlags } : {}),
    lifecycle: "destroyed with the owned stack",
  };

  const environment: NodeJS.ProcessEnv = {
    ...applicationEnvironment(backend, local.NEXT_PUBLIC_SUPABASE_ANON_KEY!, local.SUPABASE_SERVICE_ROLE_KEY!),
    E2E_LOGIN_EMAIL: email, E2E_LOGIN_PASSWORD: password,
  };
  if (suite === "calc-v3") {
    // Calc returns before the normal journey loop, including for development-only phases.
    if (browserInstallDirectory) await awaitBrowserInstall({ directory: browserInstallDirectory, evidence, manifest, redact });
    // Lot 2 baseline phases (docs/testing/tester-army-calc-v3.md). The PostgreSQL
    // route seeds fixtures here; only resend-portal receives it for its owned
    // expiry-clock fixture. The application process never inherits this route.
    await runCalcV3Campaign({
      root, evidence, appPort, environment, backend: backend.origin, anonKey: local.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      databaseUrl: local.E2E_ARMY_LOCAL_DB_URL, psql: local.E2E_ARMY_LOCAL_PSQL, admin,
      owner: { userId: user.user.id, tenantId, laborRoleId: laborRole.id },
      phases: calcV3Phases, grep, retries, remember: (secret) => { rememberSecret(secret); }, redact,
      onQuarantined: (phase, journeys) => recordQuarantined(manifest, phase, journeys),
      build: () => earlyBuild ? awaitEarlyBuild(earlyBuild, backend, local.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
        : productionBuild(environment, backend, local.NEXT_PUBLIC_SUPABASE_ANON_KEY!),
    });
    manifest.calcV3 = "calc-v3.json";
    return;
  }
  if (suite === "dev") {
    manifest.development = await runLocalDevelopmentSession({
      root, evidence, port: appPort, environment, email, password,
      networkLog: developmentNetworkLog, signal: developmentStop.signal, redact,
    });
    return;
  }
  const business = suite === "critical" || (suite === "full" && fullPhase !== "development")
    ? await prepareBusinessJourneyFixtures({
      directory: path.join(evidence, "business-fixtures"), backend: backend.origin,
      anonKey: local.NEXT_PUBLIC_SUPABASE_ANON_KEY!, admin,
      databaseUrl: local.E2E_ARMY_LOCAL_DB_URL, psql: local.E2E_ARMY_LOCAL_PSQL,
      owner: { userId: user.user.id, tenantId, laborRoleId: laborRole.id },
      remember: (secret) => { rememberSecret(secret); },
    }, { files: selectedFixtureFiles ?? (files.length ? files : undefined) })
    : { env: {}, secretEnv: {}, identities: {} };
  manifest.businessFixtures = business.identities;
  // Only the Node journey process receives this transport. The app uses the
  // e2e.config.ts inheritEnv allowlist; the production build never receives it.
  const journeyEnvironment = {
    ...environment,
    ...businessJourneyEnvironment,
    ...business.env,
    ...business.secretEnv,
    E2E_ARMY_TAKEOFF_WORKER: "1",
    E2E_ARMY_BLOCK_WORKERS: "1",
    E2E_ARMY_LOCAL_DB_URL: local.E2E_ARMY_LOCAL_DB_URL,
    E2E_ARMY_LOCAL_PSQL: local.E2E_ARMY_LOCAL_PSQL,
    ...(workers === "" ? {} : { E2E_ARMY_WORKERS: workers }),
    E2E_ARMY_PARALLEL_CASES: parallelCases ? "1" : "0",
    // Read by e2e.config.ts; absent on a workstation and for the suites that never retry.
    ...(retries ? { E2E_ARMY_RETRIES: "1" } : {}),
    // A pull request's campaign: run-tester-army.mjs leaves a known intermittent journey to this launcher (journey-outcomes.ts).
    ...(retries && toleratesKnownIntermittent(process.env) ? { E2E_ARMY_TOLERATE_KNOWN_INTERMITTENT: "1" } : {}),
  };
  if (suite === "dev-loop") {
    // docs/testing/tester-army-local-development.md: this stack, account and
    // build serve every iteration until stop or the idle TTL; returning hands
    // the stack back to runLocalSupabaseCi, which destroys it.
    manifest.devLoop = await runDevLoopSession({
      root, store: loopState!, signal: developmentStop.signal, ttlMinutes,
      sessionEvidence: evidence, sessionManifest: manifest, redact,
      build: (context) => runNode(["scripts/tester-army/build-local.mjs", "--execute"], environment, "build", context),
      journeys: async (context) => {
        const phase = isGestureLab(context.files) ? "full" : "critical";
        try {
          await localRuntimeBuild(environment, context);
          await runJourneys(phase, journeyEnvironment, context);
        } catch (error) {
          const failure = failedPhase({ error, launched: context.manifest.phase === phase, redact,
            retain: () => retainCurrentJourney(true, context) });
          const phases = (context.manifest.phases ??= []) as unknown[];
          phases.push({ phase, status: "failed", error: failure.message });
          throw new Error(failure.message, { cause: error });
        }
      },
      finalize: (context) => { writeRetainedManifest(context); },
    });
    return;
  }
  // Started with the stack (startEarlyBuild), otherwise here. The development
  // phase runs under next dev: alone, it needs no production build.
  if (earlyBuild) {
    await awaitEarlyBuild(earlyBuild, backend, local.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  } else if (!(suite === "full" && fullPhases.every((phase) => phase === "development"))) {
    await productionBuild(environment, backend, local.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  }
  // Before the phases: an install failure is the run's error, not a phase's.
  if (browserInstallDirectory) await awaitBrowserInstall({ directory: browserInstallDirectory, evidence, manifest, redact });
  if (suite === "explore") {
    manifest.exploration = await runExplorationCampaign({
      root, evidence, environment: journeyEnvironment, run: runNode, redact,
      model: process.env.E2E_ARMY_MODEL,
    });
    const after = await runSourceEvidence();
    if (JSON.stringify(after) !== JSON.stringify(manifest.source)) throw new Error("Sources changed during exploration.");
    return;
  }
  const failures: string[] = [];
  for (const phase of suite === "full" ? fullPhases : [suite!]) {
    try {
      await runJourneys(phase, phase === "development"
        ? { ...journeyEnvironment, E2E_ARMY_SERVER_MODE: "development" }
        : journeyEnvironment);
    } catch (error) {
      // A phase stopped before its journeys (a busy port) has no output to retain (TI-672).
      const failure = failedPhase({ error, launched: manifest.phase === phase, redact, retain: () => retainCurrentJourney(true) });
      const phases = (manifest.phases ??= []) as unknown[];
      phases.push({ phase, status: "failed", error: failure.message });
      failures.push(`${phase}: ${failure.message}`);
      if (failure.stop) break;
    }
  }
  if (failures.length) throw new Error(failures.join("; "));
}

// Critical, Takeoff and Calc workflows install Chromium in the
// background while the stack, the database checks and the build run, into
// this directory, whose exit-code file appears when it ends. runApplication
// waits for it before the journeys; a failed install fails the run with its log.
const browserInstallDirectory = process.env.ARMY_BROWSER_INSTALL_DIR?.trim() || undefined;

// A fresh checkout has no timings history, the runner's only source for starting the longest files first
// (startOrderTimings). A history left by an earlier run of this checkout is the runner's own measure and stays.
function seedStartOrder(files: readonly string[]) {
  const history = path.join(root, ".e2e/army/critical/timings.json");
  if (Number(workers || "1") < 2 || fs.existsSync(history)) return;
  try {
    fs.mkdirSync(path.dirname(history), { recursive: true });
    fs.writeFileSync(history, `${JSON.stringify(startOrderTimings(loadShardDurations(root).durations, files), null, 2)}\n`);
  } catch (error) {
    console.warn(`Start order not seeded, files run in path order: ${(error as Error).message}`);
  }
}

async function runJourneys(phase: string, environment: NodeJS.ProcessEnv, context = mainContext) {
  const { manifest, grep, files } = context;
  await assertLocalAppPortAvailable(appPort);
  seedStartOrder(files);
  manifest.phase = phase;
  manifest.campaignStartedAt = new Date().toISOString();
  // The guided recorder only runs on its own disposable workstation journey. Never pass its
  // options to the build, the app server, a shared selection or a qualification run in CI.
  const lab = !grep && isGestureLab(files) ? (suite === "dev-loop" ? context.lab : process.env.ARMY_METRE_LAB) : undefined;
  if (lab && (process.env.CI || process.env.GITHUB_ACTIONS)) throw new Error("The gesture lab recorder is local only.");
  await runNode(["scripts/run-tester-army.mjs", phase, ...(grep ? ["--grep", grep] : []),
    ...(lab === "record" ? ["--headed"] : []), ...files],
    lab ? { ...environment, ARMY_METRE_LAB: lab } : environment, `journeys-${phase}`, context,
    () => journeysFailure(context));
  const report = JSON.parse(fs.readFileSync(path.join(root, ".e2e/army/critical/report.json"), "utf8"));
  const run = report.run;
  // Before any other check, so that the error names the journeys: the e2e CLI exits 0 on a journey that only
  // passed on its retry, and reports a `test.fail` journey that failed as passed.
  const outcomes = journeyOutcomes(run, { tolerateKnownIntermittent: toleratesKnownIntermittent(process.env) });
  recordQuarantined(manifest, phase, outcomes.quarantined);
  if (outcomes.tolerated.length) {
    manifest.knownIntermittent = [...((manifest.knownIntermittent ?? []) as unknown[]), ...outcomes.tolerated.map(({ file, title, detail }) => ({ phase, file, title, detail }))];
    console.log(`::warning title=Known intermittent journey::${redact(describeTolerated(outcomes.tolerated))}`);
  }
  const notPassed = describeNotPassed(outcomes.notPassed, redact);
  if (notPassed) throw new Error(notPassed);
  const unticketed = quarantineProblems(outcomes.quarantined);
  if (unticketed.length) throw new Error(unticketed.join("; "));
  type JourneyResult = { selected: boolean; status: string; kind: string; file: string;
    titlePath: string[]; tags: string[]; targetId: string };
  const results: JourneyResult[] = run?.results?.filter((result: JourneyResult) => result.selected) ?? [];
  const authenticatedTargets = new Set(results.filter((result) => result.kind === "setup" &&
    result.file === "e2e/army/critical/auth.setup.e2e.ts" && result.status === "passed" &&
    result.titlePath?.length === 1 &&
    result.titlePath[0] === "authenticate the existing E2E account without provisioning memberships"
  ).map((result) => result.targetId));
  const businessResults = results.filter((result) => result.kind === "test" &&
    result.tags?.includes("critical") && !result.tags.includes("anonymous"));
  if (authenticatedTargets.size === 0 || businessResults.length === 0 ||
    businessResults.some((result) => !authenticatedTargets.has(result.targetId))) {
    throw new Error("Business validation requires the exact passing ARMY login setup and a non-anonymous business test on each selected business target.");
  }
  const tolerated = new Set(outcomes.tolerated.map((journey) => `${journey.file}\n${journey.title}`));
  if (run?.exitCode !== 0 || run.errors?.length || results.length < 2 ||
    results.some((result) => result.status !== "passed" && !tolerated.has(`${result.file}\n${result.titlePath?.join(" > ")}`)) ||
    !summaryProvesPass(run.summary ?? {}, results.length, outcomes.tolerated)) {
    throw new Error("TesterArmy must execute every selected business journey without skip, retry success or interruption.");
  }
  // The CLI silently drops a positional file that matches no test: a filtered
  // run proves exactly the requested files (plus the login setup), each passed.
  if (files.length && (results.some((result) => !files.includes(result.file) && result.file !== "e2e/army/critical/auth.setup.e2e.ts") ||
    files.some((file) => !results.some((result) => result.file === file &&
      (result.status === "passed" || tolerated.has(`${result.file}\n${result.titlePath?.join(" > ")}`)))))) {
    throw new Error("A --files run must execute and pass every requested journey file and nothing else.");
  }
  // Likewise each alternative of the pattern (a dev-loop iteration has no preflight listing).
  const grepProblems = grep ? grepAlternativeProblems(grep, results.filter((result) => result.kind === "test" && result.status === "passed")) : [];
  if (grepProblems.length) throw new Error(`A --grep run must pass a test of each alternative: ${grepProblems.join(" ")}`);
  const armyManifest = JSON.parse(fs.readFileSync(path.join(root, ".e2e/army/critical/manifest.json"), "utf8"));
  if (armyManifest.source?.changedDuringRun !== false ||
    (phase !== "development" && armyManifest.productionBuild?.changedDuringRun !== false)) {
    throw new Error("The source and production build must stay unchanged throughout the campaign.");
  }
  try {
    retainCurrentJourney(true, context);
  } catch (error) {
    throw new EvidenceRetentionError(`its evidence was not retained: ${redact(error instanceof Error ? error.message : String(error))}`);
  }
  const phases = (manifest.phases ??= []) as unknown[];
  phases.push({ phase, status: "passed", serverMode: environment.E2E_ARMY_SERVER_MODE, result: run.summary, ...(outcomes.quarantined.length ? { quarantined: outcomes.quarantined } : {}) });
}

/** The journeys marked `test.fail` that a phase ran: kept in the manifest and printed with the run's result. */
function recordQuarantined(manifest: Record<string, unknown>, phase: string, journeys: QuarantinedJourney[]) {
  const others = ((manifest.quarantined ?? []) as Array<QuarantinedJourney & { phase: string }>).filter((journey) => journey.phase !== phase);
  if (others.length || journeys.length) manifest.quarantined = [...others, ...journeys.map((journey) => ({ phase, ...journey }))];
}

/**
 * Why a journey phase failed: the run-level cause the army CLI recorded, then the journeys that did not pass, an
 * intermittent one (passed on its retry) named apart from one that failed every attempt. Undefined when the phase
 * left neither: the last lines of its output then stand for the cause.
 */
function journeysFailure(context: RunContext) {
  const causes = [armyRunFailure(context)];
  const file = path.join(root, ".e2e/army/critical/report.json");
  if (fs.existsSync(file) && fs.statSync(file).mtimeMs >= Date.parse(String(context.manifest.campaignStartedAt))) {
    const outcomes = journeyOutcomes(JSON.parse(fs.readFileSync(file, "utf8")).run);
    recordQuarantined(context.manifest, String(context.manifest.phase), outcomes.quarantined);
    causes.push(describeNotPassed(outcomes.notPassed, redact), ...quarantineProblems(outcomes.quarantined));
  }
  return causes.filter(Boolean).join("; ") || undefined;
}

/** The run-level cause the army CLI recorded for this phase (an app that could not start), with the app port. */
function armyRunFailure(context: RunContext) {
  const file = path.join(root, ".e2e/army/critical/manifest.json");
  if (!fs.existsSync(file) || fs.statSync(file).mtimeMs < Date.parse(String(context.manifest.campaignStartedAt))) return undefined;
  const causes = describeArmyRunFailure(JSON.parse(fs.readFileSync(file, "utf8")), redact);
  return causes.length ? `app port ${appPort}; ${causes.join("; ")}` : undefined;
}

function retainCurrentJourney(required = false, context = mainContext) {
  const { evidence, manifest } = context;
  const source = path.join(root, ".e2e/army/critical");
  const currentManifest = path.join(source, "manifest.json");
  if (!manifest.campaignStartedAt || !fs.existsSync(currentManifest) ||
    fs.statSync(currentManifest).mtimeMs < Date.parse(String(manifest.campaignStartedAt))) {
    if (required) throw new Error("The current phase must retain a fresh manifest before another phase can run.");
    return;
  }
  const current = JSON.parse(fs.readFileSync(currentManifest, "utf8"));
  const setupFailure = current.failureArchive?.status === "retained";
  const archive = setupFailure ? current.failureArchive : current.archive;
  if (!archive?.path || !archive.manifestSha256) throw new Error("The current phase must retain its own verifiable archive.");
  const archiveSource = path.resolve(root, archive.path);
  const archiveRelative = path.relative(source, archiveSource);
  if (!archiveRelative.startsWith(`runs${path.sep}`) || archiveRelative.split(path.sep).includes("..")) {
    throw new Error("The phase archive must remain inside the owned runs directory.");
  }
  const archiveBytes = fs.readFileSync(path.join(archiveSource, "manifest.json"));
  if (createHash("sha256").update(archiveBytes).digest("hex") !== archive.manifestSha256) {
    throw new Error("The phase archive manifest does not match its retained fingerprint.");
  }
  const phaseEvidence = path.join(evidence, String(manifest.phase));
  fs.cpSync(archiveSource, path.join(phaseEvidence, archiveRelative), { recursive: true });
  for (const name of setupFailure ? ["manifest.json"] : ["manifest.json", "report.json", "results", "artifacts"]) {
    const input = path.join(source, name);
    if (fs.existsSync(input)) fs.cpSync(input, path.join(phaseEvidence, name), { recursive: true });
  }
}

function failsPrivacyCheck(text: string) {
  return knownSecrets.some((secret) => secret && (text.includes(secret) || text.includes(encodeURIComponent(secret)))) ||
    /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(text) ||
    /Bearer\s+[A-Za-z0-9._~+/-]+=*/i.test(text);
}

function retainEvidence(context = mainContext) {
  const { evidence, manifest } = context;
  retainCurrentJourney(false, context);
  const builds = path.join(root, ".e2e/army/recipes/builds");
  if (fs.existsSync(builds)) for (const build of fs.readdirSync(builds)) {
    const input = path.join(builds, build, "manifest.json");
    if (fs.existsSync(input) && fs.statSync(input).mtimeMs >= Date.parse(String(manifest.startedAt))) {
      fs.mkdirSync(path.join(evidence, "builds", build), { recursive: true });
      fs.copyFileSync(input, path.join(evidence, "builds", build, "manifest.json"));
      const log = path.join(builds, build, "build.log");
      if (fs.existsSync(log)) fs.copyFileSync(log, path.join(evidence, "builds", build, "build.log"));
    }
  }
  const files: Array<{ path: string; sha256: string }> = [];
  function inspect(directory: string) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error("CI evidence must not contain symlinks.");
      if (entry.isDirectory()) { if (entry.name === "sessions") throw new Error("Browser sessions cannot be published."); inspect(file); continue; }
      const bytes = fs.readFileSync(file);
      if (failsPrivacyCheck(bytes.toString("utf8"))) throw new Error("CI evidence failed the privacy check; upload is forbidden.");
      files.push({ path: path.relative(evidence, file).split(path.sep).join("/"), sha256: createHash("sha256").update(bytes).digest("hex") });
    }
  }
  inspect(evidence);
  manifest.files = files;
  if ((suite === "critical" || suite === "full") && manifest.status === "passed") {
    const retained = compactPhaseArchives(evidence, files);
    manifest.files = retained;
    manifest.archiveCopies = files.length - retained.length;
  }
  manifest.privacy = "passed";
}

/** Retains the context's evidence and writes its manifest; false when retention failed. */
function writeRetainedManifest(context: RunContext) {
  const { evidence, manifest } = context;
  let retained = true;
  try { retainEvidence(context); } catch (error) {
    manifest.privacy = "failed";
    // The run's own error stays first (TI-672); the privacy check below still covers the whole text.
    manifest.error = keepRunError(manifest, redact(error instanceof Error ? error.message : String(error)));
    manifest.status = "failed";
    retained = false;
  }
  // The failure reason reaches the manifest and the public job log only
  // through the same privacy check as the uploaded evidence.
  if (manifest.status === "failed" && failsPrivacyCheck(String(manifest.error ?? ""))) {
    manifest.error = "The failure detail failed the privacy check and was withheld.";
  }
  fs.writeFileSync(path.join(evidence, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return retained;
}

// One loop per checkout: claimed before anything else starts (only the
// application port check precedes it). The digest covers the modules this
// process just loaded, whose checks every iteration applies.
function claimLoopState() {
  const now = new Date().toISOString();
  loopState = LoopStateStore.claim(path.join(root, DEV_LOOP_STATE_FILE), {
    schemaVersion: DEV_LOOP_STATE_SCHEMA, loopId: randomUUID(), status: "starting", checkout: root,
    supervisor: { pid: process.pid }, appOrigin: `http://localhost:${appPort}`, ttlMinutes,
    startedAt: String(manifest.startedAt), lastActivityAt: now, expiresAt: null,
    evidence: path.relative(root, evidence).replaceAll("\\", "/"), iterations: 0,
    supervisorModulesSha256: supervisorModulesDigest(root),
  });
  manifest.devLoopState = { loopId: loopState.current.loopId, file: DEV_LOOP_STATE_FILE };
}

// After runLocalSupabaseCi, which removes the workdir even when `stack destroy`
// failed: the state goes only once workdir, native registry entry and stack
// ports are gone, and the application port too while journeys were running.
async function releaseLoopState() {
  if (!loopState) return;
  const stack = loopState.current.stack;
  const proof = await proveLoopClosed(loopState.current);
  manifest.devLoopCleanup = {
    project: stack?.projectId ?? null, projectDirectoryRemoved: proof.projectDirectoryRemoved,
    registryEntryRemoved: proof.registryEntryRemoved, registryLeftoversRemoved: proof.leftoversRemoved,
    portsClosed: proof.portsClosed, appPortClosed: proof.appPortClosed,
  };
  if (proof.problems.length === 0) {
    loopState.release();
    return;
  }
  loopState.update({ status: "cleanup-failed", expiresAt: null, error: proof.problems.join("; ") });
  manifest.status = "failed";
  manifest.error = "The dev loop was not provably closed (stack, native registry or application port); run `npm run e2e:army:dev-loop -- stop`.";
  process.exitCode = 1;
}

async function main() {
  if (interactive) {
    process.on("SIGINT", interruptDevelopment);
    process.on("SIGTERM", terminateDevelopment);
  }
  try {
    manifest.toolchain = assertInstalledDependencies(root);
    createLocalCiEnvironment(process.env);
    // An open (or stale) loop shares .build/tester-army/next and .e2e/army/critical with every run of this checkout.
    if (suite !== "dev-loop" && fs.existsSync(path.join(root, DEV_LOOP_STATE_FILE))) {
      throw new Error(`A dev loop is open in this checkout (${DEV_LOOP_STATE_FILE}) and shares its .build/tester-army build and .e2e/army journey output: stop it first with \`npm run e2e:army:dev-loop -- stop\`.`);
    }
    if (fs.readdirSync(root).some((name) => /^\.env(?:\.(?:local|production|development|test)(?:\.local)?)?$/.test(name))) {
      throw new Error("CI refuses ambient .env files; use a clean checkout without shared backend credentials.");
    }
    // Before any stack (TI-672): a campaign binds its port only for its journeys, minutes from now, so a
    // neighbour still in its database checks is seen by its lease alone, held until this process exits. The probe
    // then refuses any other listener (a zombie `next start`). Both precede the claim: a loop refused for its port
    // leaves no state and keeps that cause.
    reserveAppPort({ port: appPort, label: `run-tester-army-ci.ts ${suite}` });
    await assertLocalAppPortAvailable(appPort);
    if (suite === "dev-loop") claimLoopState();
    manifest.source = await runSourceEvidence();
    manifest.database = {
      migrations: await sqlInventory(path.join(root, "supabase/migrations")),
      tests: await sqlInventory(path.join(root, "supabase/tests/database")),
    };
    // Fail closed before any stack, the source already recorded (src/test/army-journey-preflight.test.ts):
    // a local journey no selection collects, a filter part of which selects nothing, or two development servers at once.
    if (suite === "critical" || suite === "full" || suite === "dev-loop") {
      const problems = localJourneyCoverageProblems(root);
      if (problems.length) throw new Error(problems.join(" "));
    }
    if ((suite === "critical" || suite === "full") && (grep || files.length)) {
      const pairs = await listArmySelection({ root, suite, grep: scenarios ? undefined : grep, files,
        env: { ...createLocalCiEnvironment(process.env), ...businessJourneyEnvironment } });
      if (scenarios) {
        const file = files.find((entry) => entry !== "e2e/army/critical/auth.setup.e2e.ts")!;
        manifest.scenarioDiscovery = discoverScenarios(file, pairs);
      }
      // Two journeys that each start a development server never run at once on this machine, nor does a journey
      // beside a file that switches a database-wide setting (army-shards.json).
      const problems = selectionPreflightProblems({ pairs, grep, files, workers: workers === "" ? 1 : Number(workers),
        neverTogether: neverTogetherGroups(root), aloneInShard: aloneInShardFiles(root) });
      selectedFixtureFiles = [...new Set(pairs.filter((pair) => pair.disposition === "run" && pair.kind === "test").map((pair) => pair.file))];
      manifest.selectionPreflight = {
        status: problems.length ? "failed" : "passed",
        runnable: pairs.filter((pair) => pair.disposition === "run" && pair.kind === "test")
          .map((pair) => ({ file: pair.file, title: pair.titlePath.join(" › ") })),
        problems,
      };
      if (problems.length) throw new Error(`The filtered ${suite} run is refused before any stack: ${problems.join(" ")}`);
    }
    loopState?.update({ stackInputsSha256: await stackInputsDigest(root) });
    // On a pull request and on a push to main, rls-matrix runs pgTAP and the RLS matrix once for every Army job.
    const delegatedDatabaseChecks = resolveDelegatedDatabaseChecks(process.env);
    if (delegatedDatabaseChecks && interactive) throw new Error("An interactive session runs its own database checks: it cannot delegate them.");
    // Recorded only when delegated: this run then proves nothing about pgTAP and the RLS matrix by itself.
    if (delegatedDatabaseChecks) {
      manifest.database = { ...(manifest.database as Record<string, unknown>), checks: { status: "delegated", to: delegatedDatabaseChecks } };
    }
    const runDatabase = process.env.ARMY_PREPARED_DB_DIR && ["critical", "full", "calc-v3"].includes(suite)
      ? (options: NonNullable<Parameters<typeof runLocalSupabaseCi>[0]>) => withPreparedRunnerDatabase(options, (initialization) => {
        manifest.database = { ...(manifest.database as Record<string, unknown>), initialization };
      })
      : runLocalSupabaseCi;
    await runDatabase({
      reservedPorts: new Set([appPort]),
      runApplication,
      ...(delegatedDatabaseChecks ? { delegatedDatabaseChecks } : {}),
      ...(buildsEarly ? { onStackStarted: startEarlyBuild } : {}),
      ...(preferredApiPort === undefined ? {} : { preferredApiPort }),
      // Only the dev loop keeps a state file: it needs this exact stack to
      // destroy it after an abnormal supervisor exit.
      onProjectPrepared: (project) => {
        loopState?.update({ stack: { projectId: project.projectId, rootDirectory: project.rootDirectory, ports: [...(project.ports ?? [])] } });
      },
      log: (message) => {
        const line = redact(suite === "dev" && message === "Application validation passed."
          ? "Development session stopped; no E2E validation was run."
          : suite === "dev-loop" && message === "Application validation passed."
            ? "Dev loop stopped; its iterations are not qualification runs."
            : message);
        fs.appendFileSync(path.join(evidence, "database.log"), `${line}\n`);
        console.log(line);
      },
    });
    manifest.status = interactive ? "stopped" : "passed";
  } catch (error) {
    manifest.status = "failed";
    manifest.error = redact(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    // A build still running after failed database checks ends before the evidence is retained.
    await earlyBuild?.done.catch(() => {});
    manifest.finishedAt = new Date().toISOString();
    if (suite === "dev-loop") {
      process.off("SIGINT", interruptDevelopment);
      process.off("SIGTERM", terminateDevelopment);
      manifest.stopRequested = developmentStop.signal.aborted ? developmentStop.signal.reason : null;
      await releaseLoopState();
    }
    if (suite === "dev") {
      process.off("SIGINT", interruptDevelopment);
      process.off("SIGTERM", terminateDevelopment);
      manifest.stopRequested = developmentStop.signal.aborted ? developmentStop.signal.reason : null;
      try {
        manifest.sourceAfter = await runSourceEvidence();
        manifest.sourceChanged = JSON.stringify(manifest.source) !== JSON.stringify(manifest.sourceAfter);
        manifest.databaseAfter = { migrations: await sqlInventory(path.join(root, "supabase/migrations")) };
        if (fs.existsSync(developmentNetworkLog)) {
          fs.writeFileSync(path.join(evidence, "server-network.jsonl"), redact(fs.readFileSync(developmentNetworkLog, "utf8")));
        }
      } catch {
        manifest.status = "failed";
        manifest.error = "Development source or network evidence could not be retained.";
        process.exitCode = 1;
      }
    }
    if (!writeRetainedManifest(mainContext)) process.exitCode = 1;
    if (process.env.GITHUB_OUTPUT && manifest.privacy === "passed") fs.appendFileSync(process.env.GITHUB_OUTPUT, `evidence=${path.relative(root, evidence)}\n`);
    if (manifest.status === "failed") console.log(`TesterArmy CI error: ${manifest.error ?? "unknown"}`);
    // In a green run too: a quarantined journey reports `passed` and proves nothing until its ticket is closed.
    const quarantined = (manifest.quarantined ?? []) as QuarantinedJourney[];
    if (quarantined.length) console.log(`TesterArmy CI quarantine (${quarantined.length} expected to fail, proving nothing): ${redact(describeQuarantined(quarantined))}`);
    console.log(`TesterArmy CI ${manifest.status}; evidence: ${path.relative(root, evidence)}`);
  }
}

void main();
