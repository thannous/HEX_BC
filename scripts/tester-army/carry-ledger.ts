// Carry-over ledger of a pull request's TesterArmy journeys (docs/testing/tester-army-ci.md, "Report des parcours
// prouvés"): which journey files a run of the pull request proved, at which base and head, so that a later push
// does not run again a journey that nothing changed since can reach. Runs with plain Node (type stripping,
// builtins only): the army-select job reads it before any install, the aggregate jobs write it.
//
// Three parts, each refusing rather than guessing:
// - ledgerFor (aggregate-shards.ts): the files a run's verified evidence proved, plus what it carried itself;
// - readLedger and trustedEntries (select-journeys.ts --carry): a ledger of another schema, suite, pull request or
//   job, or from an attempt its run has since rerun, is refused whole; an entry whose head is not the head its run
//   tested, or whose run was rerun since, is dropped;
// - fetchLedgers (`node carry-ledger.ts fetch`, army-select): the ledger of the latest earlier run of the same
//   pull request, through the GitHub API with the job's token, unless a later run started shards and left none. Any failure leaves nothing to carry, never a
//   failed job: the selection by impact then runs as before.
//
// What may be carried, and when nothing is, is decided by carryOver in select-journeys.ts.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LEDGER_SCHEMA = "army-carry-ledger-2";
export type LedgerSuite = "critical" | "takeoff";
export const LEDGER_SUITES: readonly LedgerSuite[] = ["critical", "takeoff"];
/**
 * One journey file proven by a run. The merge commit it ran on had `base` as first parent, `head` as second and
 * `tree` as tree; `runAttempt` is the attempt of the run that proved it, `runtime` the runner it ran on
 * (select-journeys.ts --runtime). A later run carries it only when its rebuilt tree is `tree`, its run is still at
 * that attempt and its runtime is the same.
 */
export type LedgerEntry = {
  file: string; suite: LedgerSuite; base: string; head: string; runId: number; runAttempt: number; tree: string; runtime: string;
};
export type Ledger = {
  schemaVersion: typeof LEDGER_SCHEMA;
  suite: LedgerSuite;
  /** The pull request whose runs proved the entries. */
  pullRequest: number;
  /** The run, attempt and job (army-critical, army-takeoff) that wrote the ledger. */
  runId: number;
  runAttempt: number;
  job: string;
  entries: LedgerEntry[];
};
/** An earlier run of this workflow for the same pull request, as the GitHub API lists it: its latest attempt. */
export type EarlierRun = { id: number; headSha: string; attempt: number };

/** The name of the artifact that holds a suite's ledger (army-critical-ledger, army-takeoff-ledger). */
export const ledgerArtifact = (suite: LedgerSuite) => `army-${suite}-ledger`;
/** The job that writes a suite's ledger. */
export const ledgerJob = (suite: LedgerSuite) => `army-${suite}`;
export const LEDGER_FILE = "ledger.json";

const SHA = /^[0-9a-f]{40}$/u;
const JOURNEY = /^e2e\/army\/[A-Za-z0-9_./-]+\.e2e\.ts$/u;
/** A runtime fingerprint: printable, one line. */
export const RUNTIME = /^[\x21-\x7e][\x20-\x7e]{0,199}$/u;
const isRunId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** A ledger of this suite and pull request; any other shape throws, so the caller carries nothing from it. */
export function readLedger(value: unknown, suite: LedgerSuite, pullRequest: number): Ledger {
  const ledger = record(value);
  if (ledger.schemaVersion !== LEDGER_SCHEMA) throw new Error(`not a ${LEDGER_SCHEMA} ledger`);
  if (ledger.suite !== suite) throw new Error(`a ${String(ledger.suite)} ledger, not a ${suite} one`);
  if (ledger.pullRequest !== pullRequest) throw new Error(`the ledger of pull request ${String(ledger.pullRequest)}, not ${pullRequest}`);
  if (!isRunId(ledger.runId) || !isRunId(ledger.runAttempt) || !Array.isArray(ledger.entries)) throw new Error("the ledger has no run id, attempt or entry list");
  if (ledger.job !== ledgerJob(suite)) throw new Error(`the ledger was written by job ${String(ledger.job)}, not ${ledgerJob(suite)}`);
  const entries = ledger.entries.map((value, index): LedgerEntry => {
    const entry = record(value);
    if (typeof entry.file !== "string" || !JOURNEY.test(entry.file) || entry.file.split("/").includes("..") || entry.suite !== suite ||
      typeof entry.base !== "string" || !SHA.test(entry.base) || typeof entry.head !== "string" || !SHA.test(entry.head) ||
      !isRunId(entry.runId) || !isRunId(entry.runAttempt) || typeof entry.tree !== "string" || !SHA.test(entry.tree) ||
      typeof entry.runtime !== "string" || !RUNTIME.test(entry.runtime)) {
      throw new Error(`ledger entry ${index + 1} is unreadable`);
    }
    return { file: entry.file, suite, base: entry.base, head: entry.head, runId: entry.runId, runAttempt: entry.runAttempt, tree: entry.tree, runtime: entry.runtime };
  });
  if (new Set(entries.map((entry) => entry.file)).size !== entries.length) throw new Error("the ledger lists a journey file twice");
  return { schemaVersion: LEDGER_SCHEMA, suite, pullRequest, runId: ledger.runId, runAttempt: ledger.runAttempt, job: ledger.job, entries };
}

/**
 * The entries a later run may rely on. The ledger must come from the latest attempt of an earlier run of this pull
 * request: a rerun that did not replace it may have failed what it lists, so it is refused whole. Each entry's run
 * must be an earlier run of the pull request, still at the entry's attempt, that tested the entry's head. The code
 * that wrote an entry is then the code of its head: a later change to the selection or the aggregate is in the
 * diff since that head, which carries nothing.
 */
export function trustedEntries(ledger: Ledger, runs: readonly EarlierRun[]): { entries: LedgerEntry[]; dropped: string[] } {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const writer = byId.get(ledger.runId);
  if (!writer) return { entries: [], dropped: [`the ledger comes from run ${ledger.runId}, not an earlier run of this pull request`] };
  if (writer.attempt !== ledger.runAttempt) {
    return { entries: [], dropped: [`the ledger comes from attempt ${ledger.runAttempt} of run ${ledger.runId}, which is at attempt ${writer.attempt}`] };
  }
  const entries: LedgerEntry[] = [];
  const dropped: string[] = [];
  for (const entry of ledger.entries) {
    const run = byId.get(entry.runId);
    if (run?.headSha !== entry.head) dropped.push(`${entry.file}: run ${entry.runId} did not test head ${entry.head}`);
    else if (run.attempt !== entry.runAttempt) dropped.push(`${entry.file}: proven by attempt ${entry.runAttempt} of run ${entry.runId}, now at attempt ${run.attempt}`);
    else entries.push(entry);
  }
  return { entries, dropped };
}

/**
 * The ledger a check job leaves: the files its run proved (`proven`, from verified evidence, every journey passed
 * on its first attempt) at the run's base, head, tree and runtime, then the entries the run carried and did not
 * run, unchanged. A file the run planned or ran is never carried forward: it is proven again, or it is not proven
 * any more.
 */
export function ledgerFor(input: {
  suite: LedgerSuite;
  pullRequest: number;
  runId: number;
  runAttempt: number;
  base: string;
  head: string;
  /** The tree the run tested (its merge commit's). */
  tree: string;
  runtime: string;
  proven: readonly string[];
  /** Every file the run planned or ran, proven or not. */
  ran: readonly string[];
  carried: readonly LedgerEntry[];
}): Ledger {
  const ran = new Set([...input.ran, ...input.proven]);
  const { suite, base, head, runId, runAttempt, tree, runtime } = input;
  const entries: LedgerEntry[] = [...new Set(input.proven)].sort().map((file) => ({ file, suite, base, head, runId, runAttempt, tree, runtime }));
  const seen = new Set(entries.map((entry) => entry.file));
  for (const entry of input.carried) {
    if (entry.suite !== suite || ran.has(entry.file) || seen.has(entry.file)) continue;
    seen.add(entry.file);
    entries.push({ ...entry });
  }
  return { schemaVersion: LEDGER_SCHEMA, suite, pullRequest: input.pullRequest, runId, runAttempt, job: ledgerJob(suite),
    entries: entries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)) };
}

/** What `fetch` leaves in its directory for `select-journeys.ts --carry`. */
export const RUNS_FILE = "runs.json";
/** The run each suite's ledger was downloaded from: a ledger that names another run is refused. */
export const SOURCES_FILE = "sources.json";
/**
 * The merge base of each base and head pair (the current one and every ledger entry's), by "<base> <head>": the
 * selector rebuilds each tested tree from its pair and merge base (the checkout is too shallow to compute it).
 */
export const MERGE_BASES_FILE = "merge-bases.json";
export const pairKey = (pair: { base: string; head: string }) => `${pair.base} ${pair.head}`;
export const ledgerPath = (directory: string, suite: LedgerSuite) => path.join(directory, `${suite}.json`);

type Fetcher = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

/**
 * Lists the earlier runs of this workflow for the pull request (same head repository and number), then, for each
 * suite, downloads the ledger of the most recent one that left it. A more recent run that started shards of the
 * suite without leaving a ledger stops the search: none is read. A fork's runs carry no pull request number in the
 * API: nothing is listed for them.
 */
export async function fetchLedgers(input: {
  api: string;
  repository: string;
  token: string;
  runId: number;
  pullRequest: number;
  headRepository: string;
  headRef: string;
  /** The base and head this run tests: their merge base is recorded with those of the ledgers' entries. */
  current: { base: string; head: string };
  out: string;
  fetcher?: Fetcher;
  unzip?: (archive: string, directory: string) => void;
  log?: (line: string) => void;
}): Promise<{ runs: EarlierRun[]; ledgers: Partial<Record<LedgerSuite, number>>; mergeBases: Record<string, string> }> {
  const fetcher: Fetcher = input.fetcher ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }));
  const log = input.log ?? (() => undefined);
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${input.token}`, "X-GitHub-Api-Version": "2022-11-28" };
  const get = async (route: string) => {
    const response = await fetcher(`${input.api}/repos/${input.repository}${route}`, { headers });
    if (!response.ok) throw new Error(`GitHub API ${route.split("?")[0]} answered ${response.status}`);
    return record(await response.json());
  };
  fs.mkdirSync(input.out, { recursive: true });
  const current = await get(`/actions/runs/${input.runId}`);
  const workflow = current.workflow_id;
  if (!isRunId(workflow)) throw new Error("the current run has no workflow id");
  const listing = await get(`/actions/workflows/${workflow}/runs?event=pull_request&branch=${encodeURIComponent(input.headRef)}&per_page=100`);
  const runs = (Array.isArray(listing.workflow_runs) ? listing.workflow_runs : []).map(record)
    .filter((run) => isRunId(run.id) && (run.id as number) < input.runId && typeof run.head_sha === "string" && SHA.test(run.head_sha)
      && record(run.head_repository).full_name === input.headRepository
      && Array.isArray(run.pull_requests) && run.pull_requests.some((pr) => record(pr).number === input.pullRequest))
    .map((run) => ({ id: run.id as number, headSha: run.head_sha as string, attempt: isRunId(run.run_attempt) ? run.run_attempt : 1 }))
    .sort((a, b) => b.id - a.id);
  fs.writeFileSync(path.join(input.out, RUNS_FILE), `${JSON.stringify(runs, null, 2)}\n`);
  log(`${runs.length} earlier run(s) of pull request ${input.pullRequest}.`);
  // Whether a run, any attempt of it, started a shard job of the suite (army-critical shard N/M, army-takeoff shard
  // N/M): a job cancelled or skipped before its first step ran no journey. A listing that is not complete counts as
  // started.
  const jobsOf = new Map<number, Record<string, unknown>[] | null>();
  const shardsStarted = async (runId: number, suite: LedgerSuite) => {
    if (!jobsOf.has(runId)) {
      const listing = await get(`/actions/runs/${runId}/jobs?filter=all&per_page=100`);
      const jobs = (Array.isArray(listing.jobs) ? listing.jobs : []).map(record);
      jobsOf.set(runId, Number.isSafeInteger(listing.total_count) && (listing.total_count as number) <= jobs.length ? jobs : null);
    }
    const jobs = jobsOf.get(runId);
    if (!jobs) return true;
    return jobs.some((job) => typeof job.name === "string" && job.name.startsWith(`army-${suite} shard `) && job.conclusion !== "skipped" &&
      (job.status === "in_progress" || (Array.isArray(job.steps) ? job.steps : []).map(record)
        .some((step) => step.status !== "queued" && step.status !== "pending" && step.conclusion !== "skipped")));
  };
  const ledgers: Partial<Record<LedgerSuite, number>> = {};
  for (const suite of LEDGER_SUITES) {
    for (const run of runs.slice(0, 10)) {
      const artifacts = await get(`/actions/runs/${run.id}/artifacts?name=${ledgerArtifact(suite)}&per_page=10`);
      const artifact = (Array.isArray(artifacts.artifacts) ? artifacts.artifacts : []).map(record)
        .find((entry) => entry.name === ledgerArtifact(suite) && entry.expired !== true && typeof entry.archive_download_url === "string");
      if (!artifact) {
        // A later run without a ledger may have failed what an older run proved (a red run whose upload failed, a
        // rerun, a forced run, a cancelled one): once its shards started, nothing older is read.
        if (await shardsStarted(run.id, suite)) {
          log(`${suite}: run ${run.id} started ${suite} shards and left no ledger; nothing older is read.`);
          break;
        }
        continue;
      }
      const response = await fetcher(String(artifact.archive_download_url), { headers });
      if (!response.ok) throw new Error(`the ${suite} ledger of run ${run.id} did not download (${response.status})`);
      // The archive goes to a directory of its own; only its ledger.json is read, as JSON.
      const directory = fs.mkdtempSync(path.join(input.out, `${suite}-`));
      const archive = path.join(directory, "ledger.zip");
      fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
      (input.unzip ?? unzip)(archive, path.join(directory, "files"));
      fs.copyFileSync(path.join(directory, "files", LEDGER_FILE), ledgerPath(input.out, suite));
      ledgers[suite] = run.id;
      log(`${suite}: ledger of run ${run.id}.`);
      break;
    }
    if (ledgers[suite] === undefined) log(`${suite}: no ledger read.`);
  }
  fs.writeFileSync(path.join(input.out, SOURCES_FILE), `${JSON.stringify(ledgers, null, 2)}\n`);
  // The merge bases, from the compare API: the checkout is two commits deep and cannot compute them.
  const pairs = new Map<string, { base: string; head: string }>();
  if (Object.keys(ledgers).length) pairs.set(pairKey(input.current), input.current);
  for (const suite of LEDGER_SUITES) {
    if (ledgers[suite] === undefined) continue;
    const entries = record(JSON.parse(fs.readFileSync(ledgerPath(input.out, suite), "utf8"))).entries;
    for (const entry of (Array.isArray(entries) ? entries : []).map(record)) {
      if (typeof entry.base === "string" && SHA.test(entry.base) && typeof entry.head === "string" && SHA.test(entry.head)) {
        pairs.set(pairKey({ base: entry.base, head: entry.head }), { base: entry.base, head: entry.head });
      }
    }
  }
  const mergeBases: Record<string, string> = {};
  for (const [key, pair] of [...pairs].slice(0, 12)) {
    const compared = await get(`/compare/${pair.base}...${pair.head}?per_page=1`);
    const sha = record(compared.merge_base_commit).sha;
    if (typeof sha === "string" && SHA.test(sha)) mergeBases[key] = sha;
  }
  fs.writeFileSync(path.join(input.out, MERGE_BASES_FILE), `${JSON.stringify(mergeBases, null, 2)}\n`);
  return { runs, ledgers, mergeBases };
}

function unzip(archive: string, directory: string) {
  fs.mkdirSync(directory, { recursive: true });
  const result = spawnSync("unzip", ["-q", "-o", archive, LEDGER_FILE, "-d", directory], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`unzip failed: ${(result.stderr || result.error?.message || "").trim().slice(0, 200)}`);
}

async function main() {
  const [command, flag, out] = process.argv.slice(2);
  if (command !== "fetch" || flag !== "--out" || !out) throw new Error("Usage: node scripts/tester-army/carry-ledger.ts fetch --out DIR");
  const env = process.env;
  const runId = Number(env.GITHUB_RUN_ID);
  const pullRequest = Number(env.PR_NUMBER);
  const missing = ["GITHUB_TOKEN", "GITHUB_REPOSITORY", "GITHUB_RUN_ID", "PR_NUMBER", "PR_HEAD_REPOSITORY", "PR_HEAD_REF", "PR_BASE_SHA", "PR_HEAD_SHA"]
    .filter((name) => !env[name]);
  const nothing = (why: string) => {
    // Nothing to carry: the selection by impact runs every journey it reaches, as before the ledger existed.
    for (const suite of LEDGER_SUITES) fs.rmSync(ledgerPath(out, suite), { force: true });
    console.log(`::notice title=TesterArmy carry-over::No ledger read (${why}); the selection by impact stands.`);
  };
  // A slow API must not hold the selection: past this budget, nothing is carried.
  const deadline = setTimeout(() => {
    nothing("the GitHub API did not answer within 90 s");
    process.exit(0);
  }, 90_000);
  try {
    if (missing.length) throw new Error(`missing ${missing.join(", ")}`);
    const { runs, ledgers } = await fetchLedgers({ api: env.GITHUB_API_URL || "https://api.github.com", repository: env.GITHUB_REPOSITORY!, token: env.GITHUB_TOKEN!,
      runId, pullRequest, headRepository: env.PR_HEAD_REPOSITORY!, headRef: env.PR_HEAD_REF!, current: { base: env.PR_BASE_SHA!, head: env.PR_HEAD_SHA! },
      out, log: (line) => console.log(line) });
    const found = LEDGER_SUITES.filter((suite) => ledgers[suite] !== undefined).map((suite) => `${suite} (run ${ledgers[suite]})`);
    console.log(`::notice title=TesterArmy carry-over::${found.length ? `Ledger(s) found: ${found.join(", ")}` : `No ledger among ${runs.length} earlier run(s)`}.`);
  } catch (error) {
    nothing((error as Error).message);
  } finally {
    clearTimeout(deadline);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.log(`::notice title=TesterArmy carry-over::No ledger read (${(error as Error).message}).`);
  });
}
