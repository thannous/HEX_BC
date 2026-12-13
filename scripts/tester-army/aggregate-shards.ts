// Aggregate check of parallel TesterArmy jobs: army-critical (shards of the
// critical selection), army-takeoff (shards of the full-only journeys the same
// selection reaches, each a runner full --files run), army-full (shards of the
// nightly full suite and its development job) and army-calc-v3 (groups of
// phases, each group one job that runs its phases on one stack). Runs with
// plain Node (type stripping, builtins, the calc-v3 phase table and the carry-over ledger only), after
// `actions/download-artifact` put each job's evidence in
// <evidence>/<artifact name>/. Contract:
// docs/testing/tester-army-ci.md, "Jobs parallèles"; failure modes:
// src/test/army-shard-aggregate.test.ts.
//
// Green only when every job it depends on succeeded, every planned unit left
// its own passing, privacy-checked evidence whose bytes match the unit's
// inventory, all units tested the same sources, each shard ran exactly its
// planned files, and the shards together cover the plan. A split pilot file must cover
// every native scenario and target exactly once across all of its slices.
// Likewise each calc-v3 group ran exactly its planned phases, and the groups
// together ran the selected phases, each once.
// A sharded whole suite must also list exactly the files the e2e CLI
// discovered: every shard's report records the whole discovery, the tests
// outside its positional files skipped as unselected.
// A journey that passed only on its CI retry stays red and is named
// "intermittent", apart from one that failed both attempts; the journeys in
// quarantine (`test.fail`) are listed with their ticket, and one without a
// ticket is refused (journey-outcomes.ts). On a pull request, a journey of KNOWN_INTERMITTENT that passed on its
// retry is a warning (knownIntermittent), never proven.
// It writes <out>/manifest.json (each unit's manifest SHA-256) beside a copy of
// every unit's evidence, so one artifact keeps the whole run.
//
// critical and takeoff on a pull request (--ledger): the carry-over ledger of the run (carry-ledger.ts,
// docs/testing/tester-army-ci.md, "Report des parcours prouvés"), red or green. A journey file is proven when
// the unit that ran it left evidence whose identity and integrity check (manifest, inventory, scope, shard,
// files, phases run, source and build unchanged in every phase), all units tested the same commit, and each of its
// journeys passed on its first attempt, outside quarantine. The ledger records the run's attempt, tested tree and
// runtime. The journeys the selection carried and did not run are passed on unchanged.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { phaseArchiveFiles } from "./ci-archive-copies.ts";
import { calcV3Scope } from "./calc-v3-phases.ts";
import { durationWarnings, measuredSeconds } from "./file-durations.ts";
import { journeyOutcomes, quarantineProblems, summaryProvesPass, toleratesKnownIntermittent } from "./journey-outcomes.ts";
import { scenarioDurations } from "./scenario-shards.ts";
import { verifyScenarioReport } from "./scenario-evidence.ts";
import { RUNTIME, ledgerFor, type Ledger, type LedgerEntry, type LedgerSuite } from "./carry-ledger.ts";

import { makeSharedReceipt, sharedDiscovery, sharedFiles, verifySharedReceipt, type SharedReceipt, type SharedSource } from "./shared-journeys.ts";

export type AggregateSuite = "critical" | "takeoff" | "full" | "calc-v3";
export type AggregateInput = {
  suite: AggregateSuite;
  /**
   * critical and takeoff: the selection (selection.json, its shards or takeoffShards); full: the shard plan;
   * calc-v3: { phases, groups }, the selected phase names (["none"] when nothing runs) and the matrix of the
   * group jobs, as the plan job outputs them.
   */
  plan: unknown;
  /** Directory holding one subdirectory per downloaded artifact. */
  evidence: string;
  /** Output directory of the aggregate evidence (created only when a unit was planned). */
  out: string;
  /** Result of each job the aggregate needs (needs.<job>.result). */
  results: Record<string, string>;
  /** The tested commit (GITHUB_SHA). */
  revision?: string;
  /**
   * critical and takeoff: this aggregate's run and attempt (GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT). A shard proves journeys
   * only from evidence its runner recorded in them; without them, nothing is proven.
   */
  run?: { id: number; attempt: number };
  sharing?: { runId: string; receipt?: unknown };
  /** A pull request's aggregate: a known intermittent journey that passed on its retry is a warning (journey-outcomes.ts). */
  tolerateKnownIntermittent?: boolean;
};
export type AggregateResult = {
  status: "passed" | "failed" | "not-run";
  problems: string[];
  /**
   * Every selected journey that did not pass, as "<unit> : <file> : <title> (<what happened>)", for the job summary:
   * "(intermittent: failed on attempt 1, passed on attempt 2)" apart from "(failed on both attempts)".
   */
  notPassed: string[];
  /** Every journey marked `test.fail` that ran, as "<ticket> : <unit> : <file> : <title> (<reason>)". */
  quarantined: string[];
  /** The known intermittent journeys a pull request tolerated, as "<unit> : <file> : <title> (<what happened>)". */
  knownIntermittent: string[];
  durationWarnings: string[];
  /** The aggregate evidence directory to retain, null when nothing was planned. */
  evidence: string | null;
  sharedReceipt?: SharedReceipt;
  /** critical and takeoff: the journey files the run proved (login setup aside), for the carry-over ledger. */
  proven: string[];
  /** critical and takeoff: every journey file the run planned or ran, proven or not. */
  ran: string[];
};

type PlannedShard = { shard: number; total: number; files: string[]; scenarios?: string[] };
type Plan = { files: string[]; workers: number | null; shards: PlannedShard[]; development?: string; reason?: string };
type Unit = {
  id: string;
  artifact: string;
  kind: "shard" | "development" | "calc-v3";
  shard?: PlannedShard;
  phase?: string;
  /** calc-v3: the phases the group job was started with; ["all"] is the complete campaign in one job. */
  phases?: string[];
};
/**
 * files: what its selected results ran; discovered: every file the e2e CLI discovered, selected or not; passed:
 * the files whose every selected result passed on its first attempt, outside quarantine.
 */
type Report = { path: string; sha256: string; summary: unknown; files: string[]; discovered: string[]; passed: string[] };
type ScenarioReport = { file: string; discoveryDigest: string; executedIds: string[] };
type UnitRecord = {
  id: string;
  artifact: string;
  kind: Unit["kind"];
  status: "passed" | "failed" | "missing";
  manifestSha256?: string;
  scope?: string;
  journeyFiles?: string[];
  phases?: string[];
  reports?: Report[];
  scenarios?: ScenarioReport;
  sharedReceipt?: SharedReceipt;
  source?: SharedSource;
  /** False when its evidence failed an identity or integrity check, red journeys aside: it proves no journey. */
  verified?: boolean;
  /**
   * True when the e2e manifest of each of its phases records the source, and outside development the production
   * build, unchanged during the run. A phase that failed that check keeps its report for diagnosis: without this,
   * its passes would prove journeys.
   */
  intact?: boolean;
  /** The status its runner recorded, and the run, attempt and job that produced the evidence (absent before they were recorded). */
  runner?: { status: unknown; runId: unknown; runAttempt: unknown; job: unknown };
};

const SETUP = "e2e/army/critical/auth.setup.e2e.ts";
/** The jobs each aggregate needs, by workflow job id (the guard checks the workflows against it). */
export const AGGREGATE_JOBS: Record<AggregateSuite, { plan: string; units: string; development?: string }> = {
  critical: { plan: "army-select", units: "army-critical-shard" },
  takeoff: { plan: "army-select", units: "army-takeoff-shard" },
  full: { plan: "army-full-plan", units: "army-full-shard", development: "army-full-development" },
  "calc-v3": { plan: "army-calc-v3-plan", units: "army-calc-v3-group" },
};
/** The workflow jobs that run the shards proving critical and takeoff journeys (a pull request's critical shards apart). */
export const SHARD_JOBS: Record<"critical" | "takeoff", readonly string[]> = {
  critical: ["army-critical-shard", "army-critical-pr-shard", "army-critical-pr-first"],
  takeoff: ["army-takeoff-shard", "army-takeoff-pr-first"],
};

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const same = (a: readonly string[], b: readonly string[]) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const strings = (value: unknown): string[] | undefined => (Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : undefined);

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function listFiles(directory: string, base = directory): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) return [`${path.relative(base, file).replaceAll("\\", "/")} (symlink)`];
    return entry.isDirectory() ? listFiles(file, base) : [path.relative(base, file).replaceAll("\\", "/")];
  });
}

function readPlan(value: unknown, problems: string[]): Plan | undefined {
  const plan = record(value);
  const shards = Array.isArray(plan.shards) ? plan.shards.map(record) : undefined;
  const files = strings(plan.files);
  if (plan.schemaVersion !== "army-shard-plan-1" || !shards || !files ||
    shards.some((shard) => !Number.isInteger(shard.shard) || !Number.isInteger(shard.total) || !strings(shard.files) ||
      (shard.scenarios !== undefined && !strings(shard.scenarios)))) {
    problems.push("The shard plan is unreadable (army-shard-plan-1 expected).");
    return undefined;
  }
  return {
    files, workers: typeof plan.workers === "number" ? plan.workers : null, reason: String(plan.reason ?? ""),
    development: typeof plan.development === "string" ? plan.development : undefined,
    shards: shards.map((shard) => ({ shard: shard.shard as number, total: shard.total as number, files: strings(shard.files)!,
      ...(shard.scenarios !== undefined ? { scenarios: strings(shard.scenarios)! } : {}) })),
  };
}

/** Numbered shards partition the files, or all registered scenarios for an explicitly sliced file. */
function checkPlan(plan: Plan, allowScenarios: boolean, problems: string[]) {
  if (plan.shards.length === 0) {
    if (plan.files.length) problems.push("A plan without shards lists no file.");
    return;
  }
  plan.shards.forEach((shard, index) => {
    if (shard.shard !== index + 1 || shard.total !== plan.shards.length) {
      problems.push(`The plan numbers shard ${index + 1} as ${shard.shard}/${shard.total}.`);
    }
  });
  if (plan.files.length === 0) {
    if (plan.shards.some((shard) => shard.scenarios)) problems.push("Scenario slices require an explicit plan of journey files.");
    if (plan.shards.length !== 1 || plan.shards[0].files.length) problems.push("An unsharded plan must be one shard of the runner's own suite.");
    return;
  }
  const owners = new Map<string, PlannedShard[]>();
  for (const shard of plan.shards) {
    if (!shard.files.includes(SETUP)) problems.push(`Planned shard ${shard.shard} lacks the login setup.`);
    if (shard.scenarios && (!allowScenarios || shard.files.length !== 2 || !shard.scenarios.length)) {
      problems.push(`Shard ${shard.shard} must slice one pilot file on a partial PR selection.`);
    }
    for (const file of shard.files) if (file !== SETUP) owners.set(file, [...(owners.get(file) ?? []), shard]);
  }
  const doubled: string[] = [];
  for (const [file, shards] of owners) {
    if (shards.some((shard) => shard.scenarios)) {
      const expected = Object.keys(scenarioDurations(file) ?? {});
      const codes = shards.flatMap((shard) => shard.scenarios ?? []);
      if (!expected.length || shards.some((shard) => !shard.scenarios) || codes.length !== expected.length || !same(codes, expected)) {
        problems.push(`Scenario shards do not partition the registered scenarios for ${file}.`);
      }
    } else if (shards.length > 1) doubled.push(file);
  }
  if (doubled.length) problems.push(`Files planned in 2 shards: ${doubled.join(", ")}.`);
  if (!same([...owners.keys(), SETUP], plan.files)) problems.push("The shards' files are not the plan's files.");
}

const PHASE_NAME = /^[a-z0-9-]+$/u;
const distinctPhases = (phases: readonly string[]) => phases.length > 0 && phases.every((phase) => PHASE_NAME.test(phase)) && new Set(phases).size === phases.length;

/**
 * The calc-v3 group jobs of the plan: the groups must be numbered 1..n and
 * partition the selected phases (each phase in exactly one group, no empty
 * group). An explicit complete campaign is the single group "all".
 */
function plannedGroups(input: AggregateInput, problems: string[]): { units: Unit[]; scope: string } {
  const plan = record(input.plan);
  const phases = strings(plan.phases);
  const groups = Array.isArray(plan.groups) ? plan.groups.map(record) : undefined;
  const readable = groups?.every((group) => Number.isInteger(group.group) && Number.isInteger(group.total) && typeof group.phases === "string");
  if (phases?.length === 1 && phases[0] === "none") {
    if (!readable || groups!.length) problems.push("A calc-v3 plan without phases plans no group.");
    return { units: [], scope: "not-run" };
  }
  if (!phases || !distinctPhases(phases)) {
    problems.push("The calc-v3 plan must list distinct phase names.");
    return { units: [], scope: "calc-v3" };
  }
  if (!groups || !readable) {
    problems.push("The calc-v3 group plan is unreadable (a list of groups with group, total and comma-separated phases expected).");
    return { units: [], scope: "calc-v3" };
  }
  if (groups.length === 0) problems.push("The calc-v3 plan selects phases but plans no group.");
  const owners = new Map<string, number>();
  const units: Unit[] = groups.map((group, index) => {
    if (group.group !== index + 1 || group.total !== groups.length) problems.push(`The plan numbers group ${index + 1} as ${String(group.group)}/${String(group.total)}.`);
    const list = String(group.phases).split(",");
    if (!distinctPhases(list)) problems.push(`Planned group ${index + 1} must list at least one phase, each a distinct phase name.`);
    for (const phase of new Set(list.filter(Boolean))) owners.set(phase, (owners.get(phase) ?? 0) + 1);
    return { id: `group ${index + 1}/${groups.length}`, artifact: `army-calc-v3-group-${index + 1}-evidence`, kind: "calc-v3", phases: list };
  });
  const doubled = [...owners].filter(([, count]) => count > 1).map(([phase]) => phase);
  const unplanned = phases.filter((phase) => !owners.has(phase));
  const unselected = [...owners.keys()].filter((phase) => !phases.includes(phase));
  if (doubled.length) problems.push(`Phases planned in 2 groups: ${doubled.join(", ")}.`);
  if (unplanned.length && groups.length) problems.push(`Selected phases planned in no group: ${unplanned.join(", ")}.`);
  if (unselected.length) problems.push(`Groups plan phases the selection does not list: ${unselected.join(", ")}.`);
  return { units, scope: "calc-v3" };
}

/** Units the plan expects, with their artifact directories. */
/** wholeSuite: a sharded listing of the whole suite, which every shard's CLI discovery must equal. */
function plannedUnits(input: AggregateInput, problems: string[]): { units: Unit[]; plan?: Plan; scope: string; wholeSuite?: boolean } {
  if (input.suite === "calc-v3") return plannedGroups(input, problems);
  const selection = record(input.plan);
  const plan = readPlan(input.suite === "critical" ? selection.shards : input.suite === "takeoff" ? selection.takeoffShards : input.plan, problems);
  if (!plan) return { units: [], scope: input.suite };
  const partial = selection.event === "pull_request" && (input.suite === "critical" ? selection.mode === "files" && !selection.shared
    : input.suite === "takeoff" && record(selection.fullOnly).mode === "files");
  checkPlan(plan, partial, problems);
  let scope: string = input.suite;
  if (input.suite === "takeoff") {
    const fullOnly = record(selection.fullOnly);
    if (selection.schemaVersion !== "army-impact-selection-4" || !["none", "files", "all"].includes(String(fullOnly.mode))) {
      problems.push("The selection is unreadable (army-impact-selection-4 with a full-only decision expected).");
    }
    if (fullOnly.mode === "none" && plan.shards.length) problems.push("A none full-only decision plans no shard.");
    if (fullOnly.mode !== "none" && plan.shards.length === 0) problems.push(`A ${String(fullOnly.mode)} full-only decision plans at least one shard.`);
    if (plan.files.length && !same(plan.files, strings(fullOnly.files) ?? [])) {
      problems.push("The plan does not cover the selection: its files differ from the selected full-only journeys.");
    }
    // Shards run full --files; an unsharded fail-safe runs the runner's whole full selection.
    scope = plan.files.length ? "filtered-full" : "full";
  } else if (input.suite === "critical") {
    if (selection.schemaVersion !== "army-impact-selection-4" || !["none", "files", "full"].includes(String(selection.mode))) {
      problems.push("The selection is unreadable (army-impact-selection-4 expected).");
    }
    if (selection.mode === "none" && plan.shards.length) problems.push("A none selection plans no shard.");
    if (selection.mode !== "none" && plan.shards.length === 0) problems.push(`A ${String(selection.mode)} selection plans at least one shard.`);
    if (selection.mode === "files" && plan.files.length && !same([...plan.files, ...sharedFiles(selection.shared)], strings(selection.files) ?? [])) {
      problems.push("The plan does not cover the selection: its files differ from the selected journeys.");
    }
    scope = selection.mode === "files" && plan.files.length ? "filtered-critical" : "critical";
  } else {
    if (!["separate", "in-shard", "none"].includes(String(plan.development))) problems.push("The full plan does not say where its development phase runs.");
    if (plan.development === "separate" && plan.files.length === 0) problems.push("A full plan with a development job lists its shards' files.");
    if (plan.development !== "separate" && plan.files.length) problems.push("A sharded full plan runs its development phase in its own job.");
    scope = plan.development === "none" ? "filtered-full" : "full";
  }
  const prefix = { critical: "army-critical", takeoff: "army-takeoff", full: "army-full" }[input.suite];
  const units: Unit[] = plan.shards.map((shard) => ({ id: `shard ${shard.shard}/${shard.total}`, artifact: `${prefix}-shard-${shard.shard}-evidence`, kind: "shard", shard }));
  if (input.suite === "full" && plan.development === "separate") {
    units.push({ id: "development", artifact: "army-full-development-evidence", kind: "development", phase: "development" });
  }
  const wholeSuite = plan.files.length > 0 && (input.suite === "critical" ? selection.mode === "full"
    : input.suite === "full" && plan.development === "separate");
  return { units, plan, scope, wholeSuite };
}

function firstJob(input: AggregateInput) {
  const name = `army-${input.suite}-pr-first`;
  return (input.suite === "critical" || input.suite === "takeoff") && Object.hasOwn(input.results, name) ? name : undefined;
}

function preparedCount(input: AggregateInput) {
  if (!firstJob(input)) return 0;
  const prepared = record(input.plan).prepared;
  // Historical PR plans assigned only shard 1 to the prepared job.
  if (prepared === undefined) return 1;
  const count = record(prepared)[input.suite];
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : -1;
}

function checkJobs(input: AggregateInput, units: Unit[], plan: Plan | undefined, problems: string[]) {
  const jobs = AGGREGATE_JOBS[input.suite];
  const expect = (job: string, wanted: string) => {
    const actual = input.results[job];
    if (actual === undefined) problems.push(`No result was given for the job ${job}.`);
    else if (actual !== wanted) problems.push(`Job ${job} ${actual}, expected ${wanted}.`);
  };
  expect(jobs.plan, "success");
  const first = firstJob(input);
  const prepared = preparedCount(input);
  if (prepared < 0 || (prepared > units.length && record(input.plan).prepared !== undefined)) {
    problems.push("Invalid number of prepared shards in the PR selection.");
  }
  if (first && ((units.length > 0 && prepared > 0) || input.results[first] !== "skipped")) expect(first, "success");
  const needsMatrix = units.some((unit) => unit.kind !== "development" && (!first || (unit.shard?.shard ?? 0) > prepared));
  expect(jobs.units, needsMatrix ? "success" : "skipped");
  if (jobs.development) expect(jobs.development, plan?.development === "separate" ? "success" : "skipped");
}

/** Phases a unit must have run, each with its report under <phase>/report.json. */
function expectedPhases(input: AggregateInput, unit: Unit, plan: Plan | undefined): string[] {
  if (unit.kind === "development") return ["development"];
  if (input.suite === "critical") return ["critical"];
  // An unsharded takeoff run is the runner's own full selection: both phases on its stack.
  if (input.suite === "takeoff") return unit.shard?.files.length ? ["full"] : ["full", "development"];
  return plan?.development === "in-shard" ? ["full", "development"] : ["full"];
}

/** A calc-v3 unit that is the explicit complete campaign in one job: the runner is started without --phase. */
const wholeCampaign = (unit: Unit) => unit.phases?.length === 1 && unit.phases[0] === "all";

function expectedScope(input: AggregateInput, unit: Unit, plan: Plan | undefined): string {
  if (unit.kind === "calc-v3") return calcV3Scope(wholeCampaign(unit) ? undefined : unit.phases);
  if (unit.kind === "development") return "full-development";
  if (input.suite === "takeoff") return unit.shard?.files.length ? "filtered-full" : "full";
  if (unit.shard?.files.length) return `filtered-${input.suite}`;
  return input.suite === "full" && plan?.development === "none" ? "filtered-full" : input.suite;
}

/** What the aggregate lists of the journeys, across its units. */
type Journeys = { notPassed: string[]; quarantined: string[]; knownIntermittent: string[]; durationWarnings: string[]; tolerate?: boolean };

/**
 * Names the journeys of a report's run that did not pass, as "<unit> : <file> : <title> (<what happened>)", and
 * those in quarantine, as "<ticket> : <unit> : <file> : <title> (<reason>)". Returns what it read.
 */
function nameJourneys(run: Record<string, unknown>, where: string, journeys: Journeys) {
  const outcomes = journeyOutcomes(run, { tolerateKnownIntermittent: journeys.tolerate });
  for (const journey of outcomes.notPassed) {
    journeys.notPassed.push(`${where} : ${path.posix.basename(journey.file)} : ${journey.title} (${journey.label})`);
  }
  for (const journey of outcomes.tolerated) {
    journeys.knownIntermittent.push(`${where} : ${path.posix.basename(journey.file)} : ${journey.title} (${journey.label})`);
  }
  for (const journey of outcomes.quarantined) {
    journeys.quarantined.push(`${journey.ticket ?? "no ticket"} : ${where} : ${path.posix.basename(journey.file)} : ${journey.title} (${journey.reason})`);
  }
  return outcomes;
}

function checkReport(unitDirectory: string, phase: string, where: string, problems: string[], journeys: Journeys,
  broken: (problem: string) => void): Report | undefined {
  const relative = `${phase}/report.json`;
  const file = path.join(unitDirectory, relative);
  if (!fs.existsSync(file)) {
    broken(`${where} has no ${relative}.`);
    return undefined;
  }
  const bytes = fs.readFileSync(file);
  let run: Record<string, unknown>;
  try { run = record(record(JSON.parse(bytes.toString("utf8"))).run); } catch {
    broken(`${where} ${relative} is not JSON.`);
    return undefined;
  }
  const results = (Array.isArray(run.results) ? run.results : []).map(record).filter((result) => result.selected === true);
  journeys.durationWarnings.push(...durationWarnings(measuredSeconds(results)));
  const summary = record(run.summary);
  if (results.length === 0) broken(`${where} ${relative} has no selected result.`);
  // A journey that needed its retry is among them: the e2e CLI exits 0 on it, the aggregate does not.
  const outcomes = nameJourneys(run, where, journeys);
  const red = outcomes.notPassed;
  if (red.length) problems.push(`${where} ${relative}: ${red.length} selected result(s) not passed, first ${red[0].file} (${red[0].label}).`);
  for (const problem of quarantineProblems(outcomes.quarantined)) problems.push(`${where} ${relative}: ${problem}.`);
  if (!summaryProvesPass(summary, results.length, outcomes.tolerated) || run.exitCode !== 0) {
    // Results the summary does not account for (a partial report): no file of the unit is proven.
    const problem = `${where} ${relative} counts do not add up to every selected result executed and passed.`;
    if (summary.selected !== results.length || summary.executed !== results.length) broken(problem);
    else problems.push(problem);
  }
  const discovered = (Array.isArray(run.results) ? run.results : []).map((result) => String(record(result).file));
  const files = sorted(results.map((result) => String(result.file)));
  const failing = new Set([...outcomes.notPassed, ...outcomes.quarantined, ...outcomes.tolerated].map((journey) => journey.file));
  return { path: relative, sha256: sha256(bytes), summary, files, discovered: sorted(discovered), passed: files.filter((ran) => !failing.has(ran)) };
}

/** Checks one unit's evidence and returns what the aggregate manifest records of it. */
/**
 * Where each unit's artifact was downloaded: <evidence>/<artifact>/, except
 * that actions/download-artifact extracts the only artifact a pattern matches
 * into <evidence> itself. That flat directory is read as the single planned
 * unit, whose manifest identity (shard, phase, scope) is then checked as any
 * other's; flat beside several planned units, none can be told apart.
 */
function unitDirectories(input: AggregateInput, units: Unit[], problems: string[]): Map<Unit, string> {
  const flat = fs.existsSync(path.join(input.evidence, "manifest.json"));
  if (flat && units.length > 1) problems.push(`The evidence holds one artifact, extracted flat, for ${units.length} planned units.`);
  return new Map(units.map((unit) => [unit, flat && units.length === 1 ? input.evidence : path.join(input.evidence, unit.artifact)]));
}

function checkUnit(input: AggregateInput, unit: Unit, directory: string, plan: Plan | undefined, problems: string[], journeys: Journeys): UnitRecord {
  const where = unit.kind === "shard" ? unit.id : `${unit.id} (${unit.artifact})`;
  const manifestFile = path.join(directory, "manifest.json");
  if (!fs.existsSync(manifestFile)) {
    problems.push(`${where} left no evidence: ${unit.artifact}/manifest.json is missing.`);
    return { id: unit.id, artifact: unit.artifact, kind: unit.kind, status: "missing" };
  }
  const before = problems.length;
  // An identity or integrity problem: the unit proves no journey (a red journey alone leaves the others proven).
  let verified = true;
  const broken = (problem: string) => {
    verified = false;
    problems.push(problem);
  };
  const bytes = fs.readFileSync(manifestFile);
  let manifest: Record<string, unknown>;
  try { manifest = record(JSON.parse(bytes.toString("utf8"))); } catch {
    problems.push(`${where} ${unit.artifact}/manifest.json is not JSON.`);
    return { id: unit.id, artifact: unit.artifact, kind: unit.kind, status: "failed", manifestSha256: sha256(bytes), verified: false };
  }
  // The takeoff shards are runs of the full suite.
  const suite = input.suite === "takeoff" ? "full" : input.suite;
  if (manifest.schemaVersion !== "army-native-ci-1" || manifest.suite !== suite) broken(`${where} is not a ${suite} runner manifest.`);
  if (manifest.status !== "passed") {
    const error = typeof manifest.error === "string" ? `: ${manifest.error.slice(0, 300)}` : "";
    problems.push(`${where} status ${String(manifest.status)}${error}.`);
  }
  if (manifest.privacy !== "passed") broken(`${where} did not pass its privacy check.`);
  const scope = expectedScope(input, unit, plan);
  if (manifest.scope !== scope) broken(`${where} has scope ${String(manifest.scope)}, expected ${scope}.`);

  // Integrity: the downloaded bytes are the unit's own inventory, nothing more.
  const inventory = Array.isArray(manifest.files) ? manifest.files.map(record) : [];
  const listed = new Map<string, string>();
  for (const entry of inventory) {
    const relative = String(entry.path ?? "");
    if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/u).includes("..")) {
      broken(`${where} inventory names an unsafe path ${relative}.`);
      continue;
    }
    listed.set(relative, String(entry.sha256));
    const file = path.join(directory, relative);
    if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== entry.sha256) broken(`${where} ${relative} does not match its inventory.`);
  }
  if (input.suite !== "calc-v3" && manifest.status === "passed") {
    try {
      const { shared } = phaseArchiveFiles(directory, listed);
      if (shared !== (manifest.archiveCopies ?? 0)) broken(`${where} has the wrong archive copy count.`);
    } catch (error) { broken(`${where} has an invalid SDK archive: ${String(error)}`); }
  }
  if (inventory.length === 0) broken(`${where} has no evidence inventory.`);
  for (const file of listFiles(directory)) {
    if (file !== "manifest.json" && !listed.has(file)) broken(`${where} ${file} is not in its inventory.`);
  }

  const source = record(manifest.source);
  const result: UnitRecord = {
    id: unit.id, artifact: unit.artifact, kind: unit.kind, status: "passed", manifestSha256: sha256(bytes), scope: String(manifest.scope),
    source: { revision: source.revision, diffSha256: source.diffSha256, inputsSha256: Array.isArray(source.inputs) && source.inputs.length ? sha256(JSON.stringify(source.inputs)) : "",
      ...(source.sharedInputs ? { sharedInputs: source.sharedInputs } : {}) },
    runner: { status: manifest.status, runId: record(manifest.ci).runId, runAttempt: record(manifest.ci).runAttempt, job: record(manifest.ci).job },
  };
  if (unit.kind === "calc-v3") {
    const planned = unit.phases!;
    const whole = wholeCampaign(unit);
    // The runner records its --phase list as given: the group's planned phases, in the plan's order.
    const recorded = strings(manifest.calcV3Phases);
    if (whole) {
      if (manifest.calcV3Phases !== undefined) problems.push(`${where} records phases for the whole campaign.`);
    } else if (recorded?.join(",") !== planned.join(",")) {
      problems.push(`${where} records calc-v3 phases ${recorded?.join(",") ?? "(none)"}, planned ${planned.join(",")}.`);
    }
    const campaignFile = path.join(directory, "calc-v3.json");
    let campaign: Record<string, unknown> = {};
    try { campaign = record(readJson(campaignFile)); } catch { problems.push(`${where} has no readable calc-v3.json.`); }
    const phases = (Array.isArray(campaign.phases) ? campaign.phases : []).map(record);
    result.phases = phases.map((phase) => String(phase.phase));
    if (phases.length === 0 || phases.some((phase) => phase.status !== "passed")) {
      problems.push(`${where} calc-v3.json: phases ${phases.map((phase) => `${String(phase.phase)} ${String(phase.status)}`).join(", ") || "none"}.`);
    }
    if (!whole) {
      // The campaign ran exactly the group's phases: none skipped (a stopped campaign), none added, none twice.
      const missing = planned.filter((phase) => !result.phases!.includes(phase));
      const unplanned = sorted(result.phases.filter((phase) => !planned.includes(phase)));
      const repeated = sorted(result.phases.filter((phase, index) => result.phases!.indexOf(phase) !== index));
      if (missing.length) problems.push(`${where} calc-v3.json did not run ${missing.join(", ")}.`);
      if (unplanned.length) problems.push(`${where} calc-v3.json ran ${unplanned.join(", ")}, which its plan does not list.`);
      if (repeated.length) problems.push(`${where} calc-v3.json ran ${repeated.join(", ")} more than once.`);
    }
    // The phase's own status and its e2e report each decide the aggregate: the report names the red journeys
    // and the quarantined ones, a journey not passed in it is red even under a phase recorded as passed, and
    // a quarantine without a ticket is refused here as in the phase.
    // A phase that stopped before its journeys has no report and names none.
    for (const phase of sorted(result.phases).filter((name) => PHASE_NAME.test(name))) {
      const reportFile = path.join(directory, phase, "sdk", "report.json");
      let run: Record<string, unknown>;
      try { run = record(record(readJson(reportFile)).run); } catch {
        if (phases.some((entry) => entry.phase === phase && entry.status === "passed")) problems.push(`${where} calc-v3 ${phase}: a passed phase lacks its native report.`);
        continue;
      }
      if (phases.some((entry) => entry.phase === phase && entry.status === "passed")) {
        const selected = (Array.isArray(run.results) ? run.results : []).filter((row) => record(row).selected === true).length;
        const summary = record(run.summary);
        if (!selected || run.exitCode !== 0 || ["selected", "executed", "passed"].some((key) => summary[key] !== selected) ||
            ["failed", "skipped", "flaky", "interrupted"].some((key) => (summary[key] ?? 0) !== 0)) {
          problems.push(`${where} calc-v3 ${phase}: native counts do not prove that the selected journeys passed.`);
        }
      }
      if (phase === "journeys" && input.sharing) {
        try {
          result.sharedReceipt = makeSharedReceipt(input.sharing.runId, result.source!, run,
            record(readJson(path.join(directory, phase, "phase.json"))), sha256(fs.readFileSync(reportFile)));
        } catch (error) {
          // A valid standalone Calc phase may use a different profile. Critical will reject a missing receipt if it delegated.
          console.log(`Calc journeys cannot supply shared evidence: ${String(error)}`);
        }
      }
      const outcomes = nameJourneys(run, `calc-v3 ${phase}`, journeys);
      // On its own, whatever status the phase recorded: the e2e CLI exits 0 on a journey that needed its retry.
      const red = outcomes.notPassed;
      if (red.length) problems.push(`${where} calc-v3 ${phase}: ${red.length} selected result(s) not passed, first ${red[0].file} (${red[0].label}).`);
      for (const problem of quarantineProblems(outcomes.quarantined)) problems.push(`${where} calc-v3 ${phase}: ${problem}.`);
    }
  } else {
    if (unit.kind === "shard") {
      const shard = record(manifest.shard);
      if (shard.index !== unit.shard!.shard || shard.total !== unit.shard!.total) {
        broken(`${where}: its manifest records shard ${String(shard.index)}/${String(shard.total)}.`);
      }
    }
    if (plan?.workers != null && manifest.workers !== plan.workers) broken(`${where} ran ${String(manifest.workers)} workers, planned ${plan.workers}.`);
    const first = firstJob(input);
    if (first && unit.shard) {
      const producer = unit.shard.shard <= preparedCount(input) ? first : (input.suite === "critical" ? "army-critical-pr-shard" : "army-takeoff-shard");
      if (result.runner?.job !== producer || !input.run || result.runner.runId !== input.run.id ||
          !Number.isSafeInteger(result.runner.runAttempt) || Number(result.runner.runAttempt) < 1 || Number(result.runner.runAttempt) > input.run.attempt) {
        broken(`${where} does not identify its expected producer ${producer} in this workflow run.`);
      }
    }
    const planned = unit.shard?.files ?? [];
    const slice = unit.shard?.scenarios;
    if (slice) {
      const marked = strings(manifest.scenarios);
      if (!marked || marked.length !== slice.length || !same(marked, slice) || manifest.grep != null) {
        broken(`${where} recorded a different scenario selection than its plan.`);
      }
    } else if (manifest.scenarios !== undefined || manifest.scenarioDiscovery !== undefined) {
      broken(`${where} recorded scenario filters for a whole-file shard.`);
    }
    const journeyFiles = strings(manifest.journeyFiles);
    result.journeyFiles = journeyFiles;
    if (planned.length ? !journeyFiles || !same(journeyFiles, planned) : journeyFiles !== undefined) {
      broken(`${where} recorded journey files ${journeyFiles?.join(",") ?? "(none)"}, planned ${planned.join(",") || "(the runner's own suite)"}.`);
    }
    if (input.suite === "full" && plan?.development === "none" && typeof manifest.grep !== "string") problems.push(`${where} is not a --grep run.`);
    const phases = (Array.isArray(manifest.phases) ? manifest.phases : []).map(record);
    const wanted = expectedPhases(input, unit, plan);
    result.phases = phases.map((phase) => String(phase.phase));
    if (!same(result.phases, wanted) || phases.length !== wanted.length || phases.some((phase) => phase.status !== "passed")) {
      // Another list of phases is another run; a red phase is what its report names.
      const problem = `${where} phases ${phases.map((phase) => `${String(phase.phase)} ${String(phase.status)}`).join(", ") || "none"}, expected ${wanted.join(", ")} passed.`;
      if (!same(result.phases, wanted) || phases.length !== wanted.length) broken(problem);
      else problems.push(problem);
    }
    if (input.suite === "critical" && record(input.plan).shared !== undefined) {
      try {
        if (phases[0]?.serverMode !== "production") throw new Error("Shared journeys require a production-mode Critical server.");
        const files = sharedFiles(record(input.plan).shared);
        const run = record(record(readJson(path.join(directory, "critical", "report.json"))).run);
        const profile = sharedDiscovery(run, files, false, input.revision);
        verifySharedReceipt(input.sharing?.receipt, input.sharing?.runId ?? "", result.source!, profile);
      } catch (error) { broken(`${where}: ${String(error)}`); }
    }
    result.reports = wanted.flatMap((phase) => checkReport(directory, phase, where, problems, journeys, broken) ?? []);
    if (slice && result.reports[0]) {
      const file = planned.find((f) => f !== SETUP)!;
      try {
        const run = record(record(readJson(path.join(directory, result.reports[0].path))).run);
        const rows = (Array.isArray(run.results) ? run.results : []).map(record);
        const discovery = verifyScenarioReport(file, slice, manifest.scenarioDiscovery, rows);
        const executedIds = rows.filter((row) => row.selected === true && row.file === file)
          .map((row) => JSON.stringify([row.testId, row.targetId]));
        result.scenarios = { file, discoveryDigest: sha256(JSON.stringify(discovery)), executedIds };
      } catch (error) { broken(`${where}: ${String(error)}`); }
    }
    result.intact = wanted.every((phase) => {
      try {
        const army = record(readJson(path.join(directory, phase, "manifest.json")));
        return record(army.source).changedDuringRun === false && (phase === "development" || record(army.productionBuild).changedDuringRun === false);
      } catch { return false; }
    });
    const ran = result.reports.find((report) => report.path === `${wanted[0]}/report.json`)?.files ?? [];
    if (planned.length) {
      for (const file of planned) if (!ran.includes(file)) broken(`${where} did not run ${file}.`);
      for (const file of ran) if (!planned.includes(file)) broken(`${where} ran ${file}, which its plan does not list.`);
    }
  }
  if (problems.length > before) result.status = "failed";
  result.verified = verified;
  return result;
}

/** calc-v3: the groups' campaigns together ran the selected phases, each in exactly one group. */
function checkPhasesAcrossGroups(input: AggregateInput, records: UnitRecord[], problems: string[]) {
  const expected = strings(record(input.plan).phases) ?? [];
  // The complete campaign in one job has no list to compare: its own campaign file decides.
  if (expected.length === 1 && expected[0] === "all") return undefined;
  const owners = new Map<string, string[]>();
  for (const unit of records) for (const phase of new Set(unit.phases ?? [])) owners.set(phase, [...(owners.get(phase) ?? []), unit.id]);
  const executed = sorted(owners.keys());
  const union = {
    expected: sorted(expected), executed,
    missing: sorted(expected.filter((phase) => !owners.has(phase))),
    unexpected: executed.filter((phase) => !expected.includes(phase)),
    duplicated: executed.filter((phase) => owners.get(phase)!.length > 1),
  };
  if (union.missing.length) problems.push(`Planned phases missing from every group: ${union.missing.join(", ")}.`);
  if (union.unexpected.length) problems.push(`Phases run outside the plan: ${union.unexpected.join(", ")}.`);
  if (union.duplicated.length) problems.push(`Phases run by two groups: ${union.duplicated.join(", ")}.`);
  return union;
}

/** Union, overlap and source identity across the units. */
function checkAcrossUnits(input: AggregateInput, plan: Plan | undefined, records: UnitRecord[], problems: string[], wholeSuite = false) {
  const sources = records.filter((unit) => unit.source);
  const revisions = sorted(sources.map((unit) => JSON.stringify(unit.source)));
  if (revisions.length > 1) problems.push(`Units tested different sources (revision, diff or inputs): ${sorted(sources.map((unit) => String(unit.source!.revision))).join(", ")}.`);
  if (input.revision && sources.some((unit) => unit.source!.revision !== input.revision)) {
    problems.push(`A unit's revision differs from the tested commit ${input.revision}.`);
  }
  if (input.suite === "calc-v3") return checkPhasesAcrossGroups(input, records, problems);
  if (!plan || plan.files.length === 0) return undefined;
  const owners = new Map<string, string[]>();
  for (const unit of records.filter((entry) => entry.kind === "shard" && entry.reports)) {
    for (const file of unit.reports![0]?.files ?? []) if (file !== SETUP) owners.set(file, [...(owners.get(file) ?? []), unit.id]);
  }
  const slicedFiles = new Set(plan.shards.filter((shard) => shard.scenarios).flatMap((shard) => shard.files.filter((file) => file !== SETUP)));
  for (const file of slicedFiles) {
    const proofs = records.flatMap((unit) => unit.scenarios?.file === file ? [unit.scenarios] : []);
    const ids = proofs.flatMap((proof) => proof.executedIds);
    if (new Set(proofs.map((proof) => proof.discoveryDigest)).size !== 1 || ids.length !== new Set(ids).size) {
      problems.push(`Scenario shards for ${file} disagree on discovery or repeat a native test and target.`);
    }
  }
  const executed = sorted([...owners.keys(), ...(owners.size ? [SETUP] : [])]);
  const union = {
    expected: plan.files, executed,
    missing: plan.files.filter((file) => !executed.includes(file)),
    unexpected: executed.filter((file) => !plan.files.includes(file)),
    duplicated: [...owners].filter(([file, units]) => units.length > 1 && !slicedFiles.has(file)).map(([file]) => file),
  };
  if (union.missing.length) problems.push(`Planned files missing from every shard: ${union.missing.join(", ")}.`);
  if (union.unexpected.length) problems.push(`Files run outside the plan: ${union.unexpected.join(", ")}.`);
  if (union.duplicated.length) problems.push(`Files run by two shards: ${union.duplicated.join(", ")}.`);
  if (!wholeSuite) return union;
  // Each shard's report lists every test the e2e CLI discovered for the suite,
  // unselected ones skipped: the listing must be exactly that discovery.
  const discoveries = records.filter((entry) => entry.kind === "shard" && entry.reports?.[0]).map((entry) => entry.reports![0].discovered);
  const discovered = sorted(discoveries.flat());
  const expectedDiscovery = [...plan.files, ...(input.suite === "critical" ? sharedFiles(record(input.plan).shared) : [])];
  const unlisted = sorted(discoveries.flatMap((files) => files.filter((file) => !expectedDiscovery.includes(file))));
  const undiscovered = sorted(discoveries.flatMap((files) => expectedDiscovery.filter((file) => !files.includes(file))));
  if (unlisted.length) problems.push(`The e2e CLI discovers journeys the plan does not list: ${unlisted.join(", ")}.`);
  if (undiscovered.length) problems.push(`The plan lists journeys the e2e CLI does not discover: ${undiscovered.join(", ")}.`);
  return { ...union, discovered };
}

export function aggregateEvidence(input: AggregateInput): AggregateResult {
  const startedAt = new Date().toISOString();
  const problems: string[] = [];
  const journeys: Journeys = { notPassed: [], quarantined: [], knownIntermittent: [], durationWarnings: [],
    // A calc-v3 phase keeps every retry red: its campaign (calc-v3-campaign.ts) tolerates none.
    tolerate: input.tolerateKnownIntermittent && input.suite !== "calc-v3" };
  const { notPassed, quarantined, knownIntermittent } = journeys;
  if (input.suite === "critical" && record(input.plan).shared !== undefined) {
    const selection = record(input.plan);
    if (!input.sharing || !input.revision || selection.head !== input.revision || selection.event !== "pull_request" || selection.mode === "none" ||
        !strings(record(selection.shards).files)?.length) problems.push("Shared journeys require a proven pull request with local Critical evidence.");
  }
  const { units, plan, scope, wholeSuite } = plannedUnits(input, problems);
  checkJobs(input, units, plan, problems);
  if (units.length === 0) {
    // An explicit none: nothing ran, nothing is claimed.
    return { status: problems.length ? "failed" : "not-run", problems, ...journeys, evidence: null, proven: [], ran: [] };
  }
  const directories = unitDirectories(input, units, problems);
  const records = units.map((unit) => checkUnit(input, unit, directories.get(unit)!, plan, problems, journeys));
  const union = checkAcrossUnits(input, plan, records, problems, wholeSuite);
  fs.rmSync(input.out, { recursive: true, force: true });
  for (const unit of units) {
    const source = directories.get(unit)!;
    if (fs.existsSync(source)) fs.cpSync(source, path.join(input.out, "units", unit.artifact), { recursive: true });
  }
  const sharedReceipt = records.find((unit) => unit.sharedReceipt)?.sharedReceipt;
  const shared = input.suite === "critical" && record(input.plan).shared !== undefined ? { files: record(input.plan).shared, receipt: input.sharing?.receipt } : undefined;
  const status = problems.length ? "failed" : "passed";
  const { proven, ran } = provenFiles(input, plan, records, status === "passed");
  const manifest = {
    schemaVersion: "army-ci-aggregate-1", suite: input.suite, scope, status, revision: input.revision ?? null,
    startedAt, finishedAt: new Date().toISOString(), jobs: input.results,
    plan: input.suite === "calc-v3" ? { phases: record(input.plan).phases, groups: record(input.plan).groups } : { reason: plan?.reason, files: plan?.files, workers: plan?.workers,
      development: plan?.development, shards: plan?.shards },
    // notPassed: read by nightly-alert.ts to name the red journeys of a scheduled campaign.
    units: records, ...(shared ? { shared } : {}), ...(union ? { union } : {}), problems, notPassed, quarantined, knownIntermittent,
  };
  fs.mkdirSync(input.out, { recursive: true });
  fs.writeFileSync(path.join(input.out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { status, problems, ...journeys, evidence: input.out, proven, ran, ...(status === "passed" && sharedReceipt ? { sharedReceipt } : {}) };
}

/**
 * critical and takeoff: the journey files the run proved and those it planned or ran. Nothing is proven when a
 * shard job did not succeed in this attempt (the matrix result does not say which: a job can fail after its runner
 * recorded a pass) or the units tested different sources or another commit than the tested one. Otherwise each
 * verified shard whose runner passed and recorded this run, this attempt and a shard job proves the planned files
 * (its own run's files for a whole-suite shard) that passed in its first phase's report, provided every phase of the
 * shard kept its source and production build unchanged: an earlier attempt's artifact, left in place by a rerun
 * that uploaded none, proves nothing.
 */
function provenFiles(input: AggregateInput, plan: Plan | undefined, records: UnitRecord[], aggregatePassed: boolean): { proven: string[]; ran: string[] } {
  if (input.suite !== "critical" && input.suite !== "takeoff") return { proven: [], ran: [] };
  const shards = records.filter((unit) => unit.kind === "shard");
  const ran = sorted([...(plan?.files ?? []), ...shards.flatMap((unit) => unit.reports?.flatMap((report) => report.files) ?? [])]).filter((file) => file !== SETUP);
  const sources = new Set(shards.filter((unit) => unit.source).map((unit) => JSON.stringify(unit.source)));
  if (sources.size !== 1 || !input.revision || shards.some((unit) => !unit.source || unit.source.revision !== input.revision)) return { proven: [], ran };
  const run = input.run;
  const suite = input.suite;
  const first = firstJob(input);
  const prepared = preparedCount(input);
  if (!run || prepared < 0 || prepared > shards.length ||
      (first && input.results[first] !== (prepared ? "success" : "skipped")) ||
      input.results[AGGREGATE_JOBS[suite].units] !== (first && shards.length <= prepared ? "skipped" : "success")) return { proven: [], ran };
  const current = (unit: UnitRecord) => unit.runner?.status === "passed" && unit.runner.runId === run.id &&
    unit.runner.runAttempt === run.attempt && SHARD_JOBS[suite].includes(String(unit.runner.job));
  const eligible = shards.filter((unit) => unit.verified && unit.intact && current(unit));
  const incompleteSlices = new Set<string>();
  for (const shard of plan?.shards ?? []) {
    if (!shard.scenarios) continue;
    const file = shard.files.find((f) => f !== SETUP)!;
    const owner = eligible.find((unit) => unit.artifact === `army-${suite}-shard-${shard.shard}-evidence`);
    if (!aggregatePassed || !owner?.reports?.[0]?.passed.includes(file)) incompleteSlices.add(file);
  }
  const proven = eligible.flatMap((unit) => {
    const planned = unit.journeyFiles?.length ? unit.journeyFiles : undefined;
    // A file red in any phase of the unit (the development phase of an unsharded run) is not proven.
    const failing = new Set((unit.reports ?? []).flatMap((report) => report.files.filter((file) => !report.passed.includes(file))));
    return (unit.reports?.[0]?.passed ?? []).filter((file) => file !== SETUP && !incompleteSlices.has(file) && !failing.has(file) && (!planned || planned.includes(file)));
  });
  return { proven: sorted(proven), ran };
}

/**
 * The carry-over ledger of a pull request's critical or takeoff check (carry-ledger.ts), or null when the selection
 * is not a pull request's with a base, head, number, tested tree and runtime (forced by its label, not the merge
 * commit, unreadable), was made for another commit than the tested one, or names another runtime than this job's
 * (`runtime`: the runner the shards were given, read again here).
 */
export function aggregateLedger(input: AggregateInput, result: Pick<AggregateResult, "proven" | "ran">,
  run: { id: number; attempt: number; runtime: string | undefined }): Ledger | null {
  if ((input.suite !== "critical" && input.suite !== "takeoff") || !Number.isSafeInteger(run.id) || run.id <= 0 ||
    !Number.isSafeInteger(run.attempt) || run.attempt <= 0) return null;
  const selection = record(input.plan);
  const carry = record(selection.carryOver);
  const commit = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/u.test(value);
  const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
  if (selection.schemaVersion !== "army-impact-selection-4" || selection.event !== "pull_request" || !commit(selection.base) ||
    !commit(carry.head) || !commit(carry.tree) || typeof carry.runtime !== "string" || !RUNTIME.test(carry.runtime) ||
    carry.runtime !== run.runtime || !positive(carry.pullRequest) || !input.revision || selection.head !== input.revision) return null;
  const suite: LedgerSuite = input.suite;
  const carried: LedgerEntry[] = (Array.isArray(selection.carried) ? selection.carried : []).map(record).flatMap((entry) => {
    const at = record(entry.provenAt);
    return entry.suite === suite && typeof entry.file === "string" && commit(at.base) && commit(at.head) && positive(at.runId) &&
      positive(at.runAttempt) && commit(at.tree) && typeof at.runtime === "string" && RUNTIME.test(at.runtime)
      ? [{ file: entry.file, suite, base: at.base, head: at.head, runId: at.runId, runAttempt: at.runAttempt, tree: at.tree, runtime: at.runtime }] : [];
  });
  return ledgerFor({ suite, pullRequest: carry.pullRequest, runId: run.id, runAttempt: run.attempt, base: selection.base, head: carry.head,
    tree: carry.tree, runtime: carry.runtime, proven: result.proven, ran: result.ran, carried });
}

function summary(input: AggregateInput, result: AggregateResult): string {
  const title = { critical: "TesterArmy critical", takeoff: "TesterArmy takeoff", full: "TesterArmy full", "calc-v3": "TesterArmy calc-v3" }[input.suite];
  const lines = [`### ${title} : agrégation des jobs parallèles`, ""];
  if (result.status === "not-run") return `${[...lines, "Aucun parcours sélectionné : aucun job lancé, aucune preuve revendiquée.", ""].join("\n")}\n`;
  lines.push(result.status === "passed" ? "Tous les jobs prévus ont réussi, leurs preuves sont intègres et couvrent la sélection." : "Agrégation en échec :", "");
  lines.push(...result.durationWarnings, "");
  for (const problem of result.problems.slice(0, 50)) lines.push(`- ${problem}`);
  if (result.notPassed.length) {
    // The names a reader needs first: without them, finding the red journeys means downloading the evidence.
    lines.push("", `#### Parcours non passés (${result.notPassed.length})`, "");
    for (const journey of result.notPassed.slice(0, 200)) lines.push(`- ${journey}`);
    if (result.notPassed.some((journey) => / \(intermittent: [^()]*\)$/u.test(journey))) {
      lines.push("", "Un parcours « intermittent » a échoué puis réussi à sa seconde tentative, la seule que la CI accorde : " +
        "le check reste rouge. Ce libellé classe l'échec, il ne prouve pas que le changement testé n'y est pour rien.");
    }
  }
  if (result.knownIntermittent.length) {
    if (lines.at(-1) !== "") lines.push("");
    lines.push(`#### Parcours intermittents connus (${result.knownIntermittent.length})`, "",
      "Déclarés dans `KNOWN_INTERMITTENT` (journey-outcomes.ts) : échoués puis réussis à leur seconde tentative, ils ne rendent pas " +
      "cette PR rouge. Ils ne prouvent rien, et restent rouges sur `main`.", "");
    for (const journey of result.knownIntermittent.slice(0, 200)) lines.push(`- ${journey}`);
  }
  if (result.quarantined.length) {
    // Listed in a green aggregate too: a quarantined journey reports `passed` and proves nothing.
    if (lines.at(-1) !== "") lines.push("");
    lines.push(`#### Parcours en quarantaine (${result.quarantined.length})`, "",
      "Marqués `test.fail` : ils échouent comme attendu, ne prouvent rien et rendront le check rouge le jour où ils passeront. " +
      "Chacun cite le ticket qui doit le réparer.", "");
    for (const journey of result.quarantined.slice(0, 200)) lines.push(`- ${journey}`);
  }
  return `${lines.join("\n")}\n`;
}

function ledgerSummary(ledger: Ledger, proven: number): string {
  const carried = ledger.entries.length - proven;
  return `${["#### Report des parcours prouvés", "",
    `Ledger \`army-${ledger.suite}-ledger\` : ${proven} fichier(s) de parcours prouvé(s) par ce run, ${carried} reporté(s) d'un run précédent de la PR. ` +
    "Le push suivant de cette PR ne relance que ceux que ses changements atteignent.", ""].join("\n")}\n`;
}

/** The plan job's group matrix (its `groups` output); undefined when it is not JSON, which the aggregate refuses. */
function calcV3Groups(json: string): unknown {
  try { return JSON.parse(json); } catch { return undefined; }
}

function main() {
  const [suite, ...args] = process.argv.slice(2);
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    if (!["--plan", "--phases", "--groups", "--evidence", "--out", "--results", "--revision", "--ledger"].includes(args[index]) || values.has(args[index]) || !args[index + 1]) {
      throw new Error(`Unknown, repeated or empty argument ${args[index]}.`);
    }
    values.set(args[index], args[index + 1]);
  }
  if (!["critical", "takeoff", "full", "calc-v3"].includes(suite) || !values.get("--evidence") || !values.get("--out") || !values.has("--results") ||
    (suite === "calc-v3" ? !values.has("--phases") || !values.has("--groups") : !values.has("--plan"))) {
    throw new Error("Usage: node scripts/tester-army/aggregate-shards.ts critical|takeoff|full --plan FILE | calc-v3 --phases A,B --groups MATRIX_JSON " +
      "--evidence DIR --out DIR --results job=result,... [--revision SHA] [--ledger FILE]");
  }
  const results = Object.fromEntries(values.get("--results")!.split(",").filter(Boolean).map((pair) => {
    const index = pair.indexOf("=");
    return [pair.slice(0, index), pair.slice(index + 1)];
  }));
  let plan: unknown;
  try {
    plan = suite === "calc-v3" ? { phases: values.get("--phases")!.split(",").filter(Boolean), groups: calcV3Groups(values.get("--groups")!) }
      : readJson(values.get("--plan")!);
  } catch {
    plan = undefined;
  }
  const input: AggregateInput = { suite: suite as AggregateSuite, plan, evidence: path.resolve(values.get("--evidence")!),
    out: path.resolve(values.get("--out")!), results, revision: values.get("--revision"),
    run: { id: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT) },
    tolerateKnownIntermittent: toleratesKnownIntermittent(process.env) };
  if (process.env.ARMY_SHARE_JOURNEYS === "true" && process.env.GITHUB_RUN_ID) {
    input.sharing = { runId: process.env.GITHUB_RUN_ID, receipt: JSON.parse(process.env.ARMY_SHARED_RECEIPT || "null") };
  }
  const result = aggregateEvidence(input);
  if (process.env.GITHUB_OUTPUT && result.status !== "failed" && !result.quarantined.length && !result.knownIntermittent.length) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, "clean=true\n");
  }
  if (process.env.GITHUB_OUTPUT && result.evidence) fs.appendFileSync(process.env.GITHUB_OUTPUT, `evidence=${result.evidence}\n`);
  const ledgerFile = values.get("--ledger");
  // Red or green: what passed is proven, and a later push does not run it again unless its changes reach it. A
  // ledger that cannot be written only costs the next push its carry-over, never this check its verdict.
  try {
    const ledger = ledgerFile ? aggregateLedger(input, result, { id: Number(process.env.GITHUB_RUN_ID),
      attempt: Number(process.env.GITHUB_RUN_ATTEMPT), runtime: process.env.ARMY_RUNTIME }) : null;
    if (ledgerFile && ledger) {
      fs.mkdirSync(path.dirname(path.resolve(ledgerFile)), { recursive: true });
      fs.writeFileSync(ledgerFile, `${JSON.stringify(ledger, null, 2)}\n`);
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `ledger=${ledgerFile}\n`);
      if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ledgerSummary(ledger, result.proven.length));
    }
  } catch (error) {
    console.log(`::warning title=TesterArmy carry-over::Ledger not written: ${(error as Error).message.replace(/\r?\n/gu, " ")}`);
  }
  if (process.env.GITHUB_OUTPUT && result.status === "passed" && result.sharedReceipt) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `shared_receipt=${JSON.stringify(result.sharedReceipt)}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(input, result));
  for (const problem of result.problems) console.log(`::error title=TesterArmy aggregate::${problem.replace(/\r?\n/gu, " ")}`);
  for (const journey of result.quarantined) console.log(`::warning title=TesterArmy quarantine::${journey.replace(/\r?\n/gu, " ")}`);
  for (const journey of result.knownIntermittent) console.log(`::warning title=Known intermittent journey::${journey.replace(/\r?\n/gu, " ")}`);
  console.log(`TesterArmy ${suite} aggregate ${result.status}${result.evidence ? `; evidence: ${result.evidence}` : ""}.`);
  if (result.status === "failed") process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
