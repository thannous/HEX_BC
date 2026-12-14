import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { selectFromRepository, shardMatrix, type Selection } from "./select-journeys.ts";
import { canReserveSlot, normalWave } from "./scenario-shards.ts";
import { planCalcV3 } from "./select-calc-v3.ts";
import { calcV3NeedsProductionBuild } from "./prebuilt-build.ts";

type Suite = "critical" | "takeoff";
type Producer = { run: string; attempt: string; revision: string };
type Published = Selection & { producer: Producer; prepared: Record<Suite, number> };
// Keep room for Calc, its build and the quality jobs on the shared runner pool.
const MAX_PREPARED = normalWave;

export function prMatrix(selection: Selection, suite: Suite) {
  const critical = suite === "critical";
  const mode = critical ? selection.mode : selection.fullOnly.mode;
  const rows = shardMatrix(critical ? selection.shards : selection.takeoffShards);
  if (!["none", "files", critical ? "full" : "all"].includes(mode) || (mode === "none") !== (rows.length === 0) ||
      rows.some((row, i) => row.shard !== i + 1 || row.total !== rows.length)) throw new Error(`Invalid ${suite} shard plan`);
  return rows;
}

// Size the wave and evaluate build demand from the same unfiltered merge
// in both, independently of any carry-over, model decision or scenario splitting.
export function scope() {
  const parent = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^2"], { encoding: "utf8" });
  const forced = process.env.ARMY_FULL_LABEL === "true" || parent.status !== 0 || parent.stdout.trim() !== process.env.PR_HEAD_SHA;
  return selectFromRepository(process.cwd(), { event: "pull_request", base: "HEAD^1", head: "HEAD",
    forceFull: forced ? "full PR scope" : null });
}

export function needsPrBuild(upper: Selection, calcPhases: () => readonly string[]) {
  return upper.mode !== "none" || upper.fullOnly.mode !== "none" || calcV3NeedsProductionBuild(calcPhases());
}

export function preparedSlots(upper: Selection, suite: Suite) {
  const rows = prMatrix(upper, suite);
  // A speculative seventh Takeoff job could still be alive when the eighth
  // Critical job starts. Hold one slot until the selector has assigned it.
  const limit = MAX_PREPARED[suite] - Number(suite === "critical" && canReserveSlot(upper, process.cwd()));
  return rows.slice(0, limit).map(row => row.shard);
}

export function routeShards(upper: Selection, selection: Selection, suite: Suite) {
  const reserved = preparedSlots(upper, suite).length;
  const rows = prMatrix(selection, suite);
  return { prepared: Math.min(reserved, rows.length), remaining: rows.slice(reserved) };
}

export function preparedShard(selection: Published, suite: Suite, expected: Producer, slot: number) {
  const actual = selection.producer;
  if (selection.event !== "pull_request" || !actual || actual.run !== expected.run ||
      actual.attempt !== expected.attempt || actual.revision !== expected.revision) {
    throw new Error("The selector did not publish this plan for the expected run, attempt and revision");
  }
  const rows = prMatrix(selection, suite);
  const count = selection.prepared?.[suite];
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_PREPARED[suite] ||
      !Number.isInteger(count) || count < 0 || count > Math.min(rows.length, MAX_PREPARED[suite])) {
    throw new Error("Invalid prepared shard assignment");
  }
  // Narrowing can leave prepared runners idle. Only the final plan assigns work.
  return slot <= count ? rows[slot - 1] : undefined;
}

type Job = {
  name: string; run_id: number; run_attempt: number; status: string; conclusion: string | null;
  started_at: string; completed_at: string | null;
  steps?: { name: string; status: string; conclusion: string | null }[];
};

function selectorIn(jobs: Job[], run: string) {
  const selectors = jobs.filter(job => job.name === "army-critical selection" && String(job.run_id) === run);
  if (selectors.length > 1) throw new Error("Ambiguous Critical selector");
  return selectors[0];
}

/** Latest includes the current starter before we trust the selector's execution. */
export function completedSelector(jobs: Job[], run: string, attempt: string, starter: string): Job | null {
  if (!jobs.some(job => job.name === starter && String(job.run_id) === run && String(job.run_attempt) === attempt)) return null;
  const selector = selectorIn(jobs, run);
  if (!selector || selector.status !== "completed") return null;
  if (selector.conclusion !== "success") throw new Error(`Critical selection ended with ${selector.conclusion}`);
  if (!Number.isSafeInteger(selector.run_attempt) || selector.run_attempt < 1 || selector.run_attempt > Number(attempt) ||
      !selector.started_at || !selector.completed_at) throw new Error("Incomplete selector execution identity");
  return selector;
}

/** A rerun of failed jobs can copy a successful selector, with a new job ID and attempt
 * but its original start and completion. Find the attempt that actually produced its artifact. */
export async function producerAttempt(selector: Job, historical: (attempt: number) => Promise<Job[]>) {
  let origin = selector.run_attempt;
  for (let attempt = origin - 1; attempt > 0; attempt--) {
    const earlier = selectorIn(await historical(attempt), String(selector.run_id));
    if (!earlier) continue;
    if (earlier.conclusion !== "success" || earlier.started_at !== selector.started_at || earlier.completed_at !== selector.completed_at) break;
    origin = attempt;
  }
  return String(origin);
}

// The last steps only indicate that publication is near. The runner must
// still observe a successful selector with a complete execution identity.
export function selectorDelay(jobs: Job[], producer: Producer, fastChecks: number) {
  const selector = selectorIn(jobs, producer.run);
  if (fastChecks >= 3 || selector?.status !== "in_progress" || String(selector.run_attempt) !== producer.attempt) return 8000;
  const publishing = selector.steps?.some(step =>
    (step.name === "Retain the journey selection" || step.name === "Route the final selection to the prepared and remaining runners") &&
    (step.status === "in_progress" || (step.status === "completed" && step.conclusion === "success")));
  return publishing ? 1500 : 8000;
}

async function waitForSelector(producer: Producer, suite: Suite, slot: number) {
  const base = `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${producer.run}`;
  let token = process.env.GH_TOKEN;
  const deadline = Date.now() + 18 * 60_000;
  // Prepared runners read only this public workflow's job metadata. Native download-artifact
  // separately retrieves the selection using the current run's artifact service.
  async function jobs(route: string): Promise<Job[]> {
    const entries: Job[] = [];
    for (let page = 1; Date.now() < deadline;) {
      const url = `${base}/${route}&per_page=100&page=${page}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000),
        headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(() => undefined);
      if (response?.ok) {
        const data = await response.json() as { jobs: Job[]; total_count: number };
        entries.push(...data.jobs);
        if (!data.jobs.length || entries.length >= data.total_count) return entries;
        page++;
      } else if (token && response && [401, 403].includes(response.status)) {
        // Public metadata remains readable without a token on forks.
        token = undefined;
      } else {
        await delay(8000);
      }
    }
    throw new Error("Timed out reading the Critical selector's jobs");
  }
  let fastChecks = 0;
  while (Date.now() < deadline) {
    const latest = await jobs("jobs?filter=latest");
    const selector = completedSelector(latest, producer.run, producer.attempt, `army-${suite} shard ${slot} (préparé)`);
    if (selector) return producerAttempt(selector, attempt => jobs(`attempts/${attempt}/jobs?`));
    const interval = selectorDelay(latest, producer, fastChecks);
    if (interval === 1500) fastChecks++;
    await delay(interval);
  }
  throw new Error("Timed out waiting for the successful Critical selector");
}

function output(key: string, value: string) {
  if (/[\r\n]/u.test(value)) throw new Error("Unexpected multiline output");
  fs.appendFileSync(process.env.GITHUB_OUTPUT!, `${key}=${value}\n`);
}

async function main() {
  const [command, file] = process.argv.slice(2);
  const { GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: revision } = process.env;
  if (!run?.match(/^\d+$/u) || !attempt?.match(/^[1-9]\d*$/u) || !revision?.match(/^[a-f0-9]{40}$/u)) {
    throw new Error("Missing GitHub run identity");
  }
  const producer = { run, attempt, revision };
  if (command === "build") {
    // The producer can start before the matrices. Recompute the same upper
    // bound on its own two-parent checkout, never an assignment for a shard.
    const required = needsPrBuild(scope(), () =>
      planCalcV3(process.cwd(), { ...process.env, EVENT_NAME: "pull_request" }).phases);
    output("build", String(required));
    return;
  }
  if (command === "scope") {
    const upper = scope();
    output("mode", upper.mode);
    output("full_only_mode", upper.fullOnly.mode);
    for (const suite of ["critical", "takeoff"] as const) {
      output(`${suite}_slots`, JSON.stringify(preparedSlots(upper, suite).map(shard => ({ shard }))));
    }
    return;
  }
  if (command === "publish") {
    const selection: Selection = JSON.parse(fs.readFileSync(file, "utf8"));
    const upper = scope();
    const prepared = { critical: 0, takeoff: 0 };
    for (const suite of ["critical", "takeoff"] as const) {
      const row = routeShards(upper, selection, suite);
      prepared[suite] = row.prepared;
      output(`${suite}_remaining`, JSON.stringify(row.remaining));
    }
    fs.writeFileSync(file, JSON.stringify({ ...selection, producer, prepared }, null, 2) + "\n");
    return;
  }
  const suite = process.env.ARMY_PREPARE_FIRST;
  if (suite !== "critical" && suite !== "takeoff") throw new Error("Unknown starter suite");
  const slot = Number(process.env.ARMY_PREPARED_SLOT);
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_PREPARED[suite]) throw new Error("Unknown prepared runner slot");
  if (command === "wait") {
    output("attempt", await waitForSelector(producer, suite, slot));
  } else if (command === "read") {
    const row = preparedShard(JSON.parse(fs.readFileSync(file, "utf8")), suite, { ...producer, attempt: process.env.SELECTOR_ATTEMPT! }, slot);
    output("run", String(Boolean(row)));
    if (row) {
      output("total", String(row.total));
      output("files", row.files);
      output("scenarios", "scenarios" in row ? String(row.scenarios ?? "") : "");
    }
  } else throw new Error("Unknown starter command");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
