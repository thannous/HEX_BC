// Tells someone when a TesterArmy campaign of main, the rls-matrix run of main that carries its pgTAP and
// RLS checks, the Quality Gate of a push or the production recovery sweep is red, and when it is green again.
// Runs with plain Node (type stripping, no npm install): node builtins,
// the runner's `gh` and erasable TypeScript syntax. Contract: src/test/army-nightly-alert.test.ts.
//
// One issue per watched workflow, found by its exact title among the open issues this alert
// opened: a red campaign opens it, or adds a comment when it is already open; the first green
// campaign closes it. Quality Gate and the sweep run often: while their issue is open, only a failure it does not
// tell yet adds a comment. A campaign that did not conclude (cancelled, skipped) changes nothing, nor
// does one that finishes after another gave its verdict on a later revision of main. A cancelled
// rls-matrix push run is red: the database checks its Army jobs delegated to it never ran.
// The issue names the run, its failed jobs and every journey that did not pass, read from the
// manifest of the aggregate evidence (rls-matrix runs no journey: its failed job is the whole report). It only simulates unless ALERT_WRITE is "true" and the
// run is a campaign of main: a pull request's or a filtered run's result never reaches the issue.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

type WatchedWorkflow = {
  file: string;
  /** The artifact of its aggregate job; null for a workflow that runs no journey. */
  artifact: string | null;
  /** The events that run it on main, among ALERT_EVENTS. */
  events: ("schedule" | "push")[];
  /** What a red run means, for a workflow that names no journey. */
  meaning?: string;
  /** While its issue is open, a red run comments only on a failure the issue does not tell yet. */
  tellsOnce?: boolean;
  /** Its job prints why it fails, as error annotations that start with this text (scripts/check-durable-recovery.mjs). */
  reasonPrefix?: string;
  /** The reasons that are an event only that run knows, not a state a later run tells again: they start with one of these texts. */
  eventReasons?: string[];
  /** Its runs speak of a moment, not of a revision: the one started later supersedes, on the same revision too. */
  byTime?: boolean;
};

/**
 * The runs watched, by workflow name. E2E RLS Matrix runs pgTAP and the RLS matrix that the Army jobs of a push to main delegate to it
 * (scripts/tester-army/database-checks.ts), and its schedule alone measures the CI statement ceilings on main.
 * Quality Gate runs on a push the whole Vitest suite a pull request only samples. The recovery sweep is the only
 * scheduler of the production's e-mails and interrupted tasks: what it gives up is told nowhere else.
 */
export const ALERT_WORKFLOWS: Record<string, WatchedWorkflow> = {
  "TesterArmy Full": { file: ".github/workflows/e2e-army-full.yml", artifact: "army-full-evidence", events: ["schedule", "push"] },
  "TesterArmy calc-v3": { file: ".github/workflows/e2e-army-calc-v3.yml", artifact: "army-calc-v3-evidence", events: ["schedule", "push"] },
  "E2E RLS Matrix": { file: ".github/workflows/e2e-rls-matrix.yml", artifact: null, events: ["schedule", "push"],
    meaning: "Ce workflow ne lance aucun parcours : il exécute pgTAP, les plafonds de requêtes et la matrice RLS de cette révision. L'étape en échec et son rapport sont dans le journal du run." },
  "Quality Gate": { file: ".github/workflows/quality-gate.yml", artifact: null, events: ["push"], tellsOnce: true,
    meaning: "Ce workflow exécute sur main les contrôles statiques, TypeScript, tous les tests unitaires et le build ; une PR n'en lance qu'une partie. Tant qu'il est rouge, une autre PR peut échouer pour une raison qui n'est pas la sienne." },
  "Recover Durable Fallback": { file: ".github/workflows/recover-durable-fallback.yml", artifact: null, events: ["schedule"], tellsOnce: true,
    reasonPrefix: "Recovery failed: ", eventReasons: ["email-given-up ", "task-given-up "], byTime: true,
    meaning: [
      "Ce passage envoie les e-mails en attente de la production et reprend les tâches interrompues.",
      "",
      "- `email-configuration-missing` : des e-mails de ce type attendent et le déploiement ne peut pas les écrire. Vérifier `EMAIL_FROM`, `RESEND_API_KEY`, `MERGEONE_TAKEOFF_EMAIL_ORIGIN`, et `EMAIL_REDIRECT_TO` ou `EMAIL_DELIVERY_MODE`. Les avis `takeoff-completion` et `assembly-review` se coupent en retirant `MERGEONE_NOTICE_EMAILS`.",
      "- `email-given-up` : des e-mails de ce type sont abandonnés, avec le code de la cause. Ils ne seront pas renvoyés, même quand ce ticket se ferme.",
      "- `task-given-up` : l'analyse d'un dossier est abandonnée après ses reprises. Elle est à relancer depuis l'affaire.",
      "- `recovery-step-failed` : cette étape de la reprise a échoué ou n'a pas fini à temps ; les autres ont eu lieu.",
    ].join("\n") },
};
/**
 * The events whose run of a watched workflow speaks for main: the schedule, and a push,
 * which those workflows only accept on main. Each runs the whole unfiltered workflow.
 */
export const ALERT_EVENTS = ["schedule", "push"];

export type AlertInput = {
  workflow: string;
  /** The event that started the run (schedule, push…). */
  event?: string;
  /** The run's conclusion, as the GitHub API gives it. */
  conclusion: string;
  runUrl: string;
  revision: string;
  /** When the run started (ISO 8601). */
  date: string;
  failedJobs: string[];
  /** The aggregate's journeys that did not pass; null when its evidence could not be read. */
  notPassed: string[] | null;
  /** False for a workflow that runs no journey (E2E RLS Matrix): its failed jobs say everything. */
  journeys?: boolean;
  /** Why the run failed, as its job says it; null when it could not be read. For a workflow that gives reasons only. */
  reasons?: string[] | null;
  /** The open issue of this workflow, if any. */
  openIssue: number | null;
  /** What that issue already tells: its text and the comments of this alert. */
  told?: string;
  /** A later run already gave its verdict: only what this one alone knows is told, and its reasons hold nothing else. */
  late?: boolean;
};
export type AlertPlan =
  | { action: "none" }
  | { action: "create"; title: string; body: string }
  | { action: "comment"; issue: number; body: string }
  | { action: "close"; issue: number; body: string };

const RED = new Set(["failure", "timed_out", "startup_failure"]);
const LISTED = 100;
const REASON_UNREAD = "Le motif n'a pas pu être lu : voir le run.";
const NO_FAILED_JOB = "Aucun job en échec n'a pu être listé : voir le run.";
/** A code span: what it holds can neither mention a user nor format the issue. */
const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;
/** The workflow that runs pgTAP and the RLS matrix the Army jobs of a push to main delegate (scripts/tester-army/database-checks.ts). */
const DELEGATED_CHECKS = "E2E RLS Matrix";
const delegationCancelled = (workflow: string, event: string, conclusion: string) =>
  workflow === DELEGATED_CHECKS && event === "push" && conclusion === "cancelled";

/**
 * What a run of main says about its workflow: green, red, or nothing (it did not conclude). A cancelled rls-matrix
 * push run is red: the Army jobs of that push delegated their database checks to it, so none ran for that revision.
 */
export function alertVerdict(workflow: string, event: string, conclusion: string): "green" | "red" | null {
  if (conclusion === "success") return "green";
  return RED.has(conclusion) || delegationCancelled(workflow, event, conclusion) ? "red" : null;
}

export const alertTitle = (workflow: string) => `CI rouge sur main : ${workflow}`;
/**
 * The titles an open alert of the workflow may carry: the current one, and the one used while
 * the alert only followed the scheduled campaigns, so an alert opened then is still commented
 * and closed rather than left open beside a second one.
 */
export const alertTitles = (workflow: string) => [alertTitle(workflow), `CI nocturne rouge : ${workflow}`];

export function planAlert(input: AlertInput): AlertPlan {
  const revision = `\`${input.revision.slice(0, 8)}\``;
  // A workflow that runs no journey runs no campaign either: its issue names the run.
  const [run, runs, green] = input.journeys === false ? ["run", "run rouge", "au premier run vert"] : ["campagne", "campagne rouge", "à la première campagne verte"];
  const day = `${run} du ${input.date.slice(0, 10)}`;
  const verdict = alertVerdict(input.workflow, input.event ?? "", input.conclusion);
  if (verdict === "green") {
    return input.openIssue === null ? { action: "none" } : { action: "close", issue: input.openIssue,
      body: `**${input.workflow}** est de nouveau vert sur ${revision} (${day}).\n\nRun : ${input.runUrl}\n` };
  }
  if (verdict !== "red") return { action: "none" };
  const cancelled = delegationCancelled(input.workflow, input.event ?? "", input.conclusion);
  const watched = ALERT_WORKFLOWS[input.workflow];
  const jobs = input.failedJobs.map(code);
  const reasons = input.reasons === undefined ? [] : input.reasons?.length ? input.reasons.map(code) : [REASON_UNREAD];
  // What fails: the reasons when the workflow gives them, else its failed jobs. An issue that tells it all is enough.
  const facts = reasons.length ? reasons : jobs.length ? jobs : [NO_FAILED_JOB];
  // An event is told once per run: the same code in a later run is another loss.
  const isEvent = (fact: string) => watched?.eventReasons?.some((text) => fact.startsWith(`\`${text}`));
  const told = (fact: string) => input.told?.includes(fact) && (!isEvent(fact) || tellsRun(input.told, input.runUrl));
  if (watched?.tellsOnce && input.openIssue !== null && facts.every(told)) return { action: "none" };
  const lines = [`**${input.workflow}** ${input.late ? "était" : "est"} rouge sur ${revision} (${day}).`, "", `Run : ${input.runUrl}`, "",
    ...(input.late ? ["Un run plus récent a déjà rendu son verdict. Celui-ci est signalé parce qu'il est le seul à savoir ce qui suit.", ""] : []),
    ...(cancelled ? ["Ce run de push a été annulé : pgTAP, les plafonds de requêtes et la matrice RLS de cette révision n'ont pas tous été exécutés, alors que les jobs Army de ce push les lui ont délégués. Relancer le run, ou attendre le run d'un push plus récent.", ""] : []),
    input.failedJobs.length
      ? `Jobs ${cancelled ? "annulés ou en échec" : "en échec"} : ${jobs.join(", ")}`
      : NO_FAILED_JOB,
    ...(reasons.length ? ["", "Motifs :", "", ...reasons.map((reason) => `- ${reason}`)] : [])];
  if (input.journeys === false) {
    if (watched?.meaning) lines.push("", watched.meaning);
  } else if (input.notPassed === null) {
    lines.push("", "Les parcours non passés n'ont pas pu être lus (preuves agrégées absentes ou illisibles) : voir le résumé du run.");
  } else if (input.notPassed.length === 0) {
    lines.push("", "Les preuves ne nomment aucun parcours rouge : l'échec peut précéder les parcours (préparation, build, base) ou tenir à l'agrégation des preuves.");
  } else {
    // A code span: a title can neither mention a user nor format the issue.
    lines.push("", `### Parcours non passés (${input.notPassed.length})`, "",
      ...input.notPassed.slice(0, LISTED).map((journey) => `- \`${journey.replaceAll("`", "'").replace(/\s+/gu, " ").slice(0, 300)}\``));
    if (input.notPassed.length > LISTED) lines.push("", `… et ${input.notPassed.length - LISTED} autres, dans le résumé du run.`);
  }
  if (watched?.tellsOnce) lines.push("", "Ce ticket ne reçoit un commentaire que si un autre échec s'ajoute, et se ferme seul au premier run vert.", "");
  else lines.push("", `Ce ticket reçoit un commentaire à chaque ${runs} de main (${input.journeys === false ? "planifié" : "planifiée"} ou après un push) et se ferme seul ${green}.`, "");
  const body = lines.join("\n");
  return input.openIssue === null ? { action: "create", title: alertTitle(input.workflow), body } : { action: "comment", issue: input.openIssue, body };
}

/** Whether a text of this alert names the run. */
export const tellsRun = (text: string, runUrl: string) => text.split(/\s+/u).includes(runUrl);

function gh(args: string[]): string {
  const result = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  return result.stdout;
}

/**
 * The journeys the aggregate job recorded as not passed; null when its evidence cannot be read.
 * A re-run keeps the artifact of each attempt under one name: the newest is the one that matches
 * the run's conclusion and jobs.
 */
function readNotPassed(repository: string, runId: string, artifact: string): string[] | null {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-alert-"));
  try {
    const artifacts = (JSON.parse(gh(["api", `repos/${repository}/actions/runs/${runId}/artifacts?name=${artifact}&per_page=100`])) as
      { artifacts: { id: number; created_at: string; expired: boolean }[] }).artifacts.filter((entry) => !entry.expired)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (!artifacts.length) return null;
    const archive = path.join(directory, "evidence.zip");
    const download = spawnSync("gh", ["api", `repos/${repository}/actions/artifacts/${artifacts[0].id}/zip`], { maxBuffer: 512 * 1024 * 1024 });
    if (download.status !== 0) return null;
    fs.writeFileSync(archive, download.stdout);
    const manifest = spawnSync("unzip", ["-p", archive, "manifest.json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (manifest.status !== 0) return null;
    const notPassed = (JSON.parse(manifest.stdout) as { notPassed?: unknown }).notPassed;
    return Array.isArray(notPassed) && notPassed.every((entry) => typeof entry === "string") ? notPassed : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** The reasons a run's failed jobs printed as error annotations: null when they printed none, undefined when the annotations could not be read. */
function readReasons(repository: string, jobIds: string[], prefix: string): string[] | null | undefined {
  try {
    const messages = jobIds.flatMap((id) => (JSON.parse(gh(["api", `repos/${repository}/check-runs/${id}/annotations?per_page=100`])) as
      { annotation_level: string; message: string }[]).filter((entry) => entry.annotation_level === "failure").map((entry) => entry.message));
    return failureReasons(messages, prefix);
  } catch {
    return undefined;
  }
}

/** Only the fixed labels the job prints: this goes to a public issue, so anything else is left in the run. */
export function failureReasons(messages: string[], prefix: string): string[] | null {
  const reasons = messages.filter((message) => message.startsWith(prefix)).map((message) => message.slice(prefix.length))
    .filter((reason) => /^[a-z-]+(?: [a-z-]+(?: [A-Z_]+(?:, [A-Z_]+)*)?)?$/u.test(reason));
  return reasons.length ? [...new Set(reasons)].sort() : null;
}

const ALERT_AUTHORS = ["app/github-actions", "github-actions", "github-actions[bot]"];

type IssueText = { body: string; comments: { author?: { login?: string }; body: string }[] };

/** What an issue tells: its text and this alert's own comments, since anyone may comment on a public repository. */
function toldBy({ body, comments }: IssueText): string {
  return [body, ...comments.filter((comment) => ALERT_AUTHORS.includes(comment.author?.login ?? "")).map((comment) => comment.body)].join("\n");
}

/** Whether an issue of the workflow, closed ones included, already names the run: a replay must not open it again. */
function alreadyTold(repository: string, workflow: string, runUrl: string): boolean {
  const issues = JSON.parse(gh(["issue", "list", "--repo", repository, "--state", "all", "--search", `in:title "${workflow}"`,
    "--json", "number,title,author,body,comments", "--limit", "50"])) as (IssueText & Parameters<typeof alertIssues>[0][number])[];
  const own = alertIssues(issues, alertTitles(workflow));
  return issues.some((issue) => own.includes(issue.number) && tellsRun(toldBy(issue), runUrl));
}

export type Campaign = { id: number; head_sha: string; html_url: string };

/**
 * The campaign that already gave its verdict on a later revision than this run's, if any. A
 * scheduled campaign and one that follows a push overlap: the older revision may finish last,
 * and its result must then neither close the alert a newer red one opened nor reopen one a
 * newer green one closed.
 */
export function supersededBy(run: { id: number; head_sha: string }, concluded: Campaign[],
  isAhead: (base: string, head: string) => boolean): Campaign | null {
  const shas = new Map<string, boolean>();
  for (const other of concluded) {
    if (other.id === run.id || other.head_sha === run.head_sha) continue;
    if (!shas.has(other.head_sha)) shas.set(other.head_sha, isAhead(run.head_sha, other.head_sha));
    if (shas.get(other.head_sha)) return other;
  }
  return null;
}

/** The open alert issues of a workflow: one of its exact titles, opened by this workflow's token and by nobody else. */
export function alertIssues(issues: { number: number; title: string; author?: { login?: string; is_bot?: boolean } }[], titles: string[]): number[] {
  return issues.filter((issue) => titles.includes(issue.title) && issue.author?.is_bot === true &&
    ALERT_AUTHORS.includes(issue.author.login ?? ""))
    .map((issue) => issue.number).sort((a, b) => a - b);
}

function main() {
  const repository = process.env.ALERT_REPOSITORY ?? "";
  const runId = process.env.ALERT_RUN_ID ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !/^\d+$/u.test(runId)) throw new Error("ALERT_REPOSITORY (owner/name) and a numeric ALERT_RUN_ID are required.");
  const run = JSON.parse(gh(["api", `repos/${repository}/actions/runs/${runId}`])) as {
    id: number; name: string; event: string; conclusion: string | null; html_url: string; head_sha: string; head_branch: string; run_started_at: string; run_attempt?: number;
  };
  // A re-run keeps its run's address: the attempt tells its own losses from those of the first.
  const runUrl = (run.run_attempt ?? 1) > 1 ? `${run.html_url}/attempts/${run.run_attempt}` : run.html_url;
  const watched = ALERT_WORKFLOWS[run.name];
  if (!watched) throw new Error(`Run ${runId} belongs to « ${run.name} », which this alert does not watch.`);
  const conclusion = run.conclusion ?? "";
  const verdict = alertVerdict(run.name, run.event, conclusion);
  /**
   * The run of main that already gave its verdict on a later revision, or later in time for the sweep. Asked once
   * before the work and again right before writing: the alerts of E2E RLS Matrix run in parallel, so a newer verdict may
   * arrive while this one runs, and an older green must then not close the issue that newer red has just written to.
   */
  const newerVerdict = () => {
    if (!ALERT_EVENTS.includes(run.event) || verdict === null) return null;
    // The latest runs of main that gave a verdict, newest first; a revision is compared once.
    const concluded = (JSON.parse(gh(["api", `repos/${repository}/actions/workflows/${path.basename(watched.file)}/runs?branch=${encodeURIComponent(run.head_branch)}&status=completed&per_page=30`])) as
      { workflow_runs: (Campaign & { event: string; conclusion: string | null; run_started_at: string })[] }).workflow_runs
      .filter((other) => ALERT_EVENTS.includes(other.event) && alertVerdict(run.name, other.event, other.conclusion ?? "") !== null);
    if (watched.byTime) return concluded.find((other) => other.id !== run.id && other.run_started_at > run.run_started_at) ?? null;
    return supersededBy(run, concluded, (base, head) =>
      gh(["api", `repos/${repository}/compare/${base}...${head}`, "--jq", ".status"]).trim() === "ahead");
  };
  const reportSuperseded = (newer: Campaign) => {
    const report = [`### Alerte ${run.name}`, "", `Run ${run.html_url} : résultat dépassé, rien n'est écrit. Le run ${newer.html_url} a déjà rendu son verdict ${watched.byTime ? "plus tard" : "sur une révision plus récente"} (\`${newer.head_sha.slice(0, 8)}\`).`, ""].join("\n");
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
    console.log(report);
  };
  // Only a campaign of main speaks for main: a pull request's or a dispatched (maybe filtered) run is simulated.
  const simulated = process.env.ALERT_WRITE !== "true" ? "simulation, rien n'est écrit"
    : !ALERT_EVENTS.includes(run.event) ? `simulation : run « ${run.event} », seule une campagne de main (planifiée ou après un push) écrit` : null;
  // A job stopped by its time limit concludes "cancelled": in a red run it is named too.
  const failed = verdict === "red"
    ? gh(["api", "--paginate", `repos/${repository}/actions/runs/${runId}/jobs?per_page=100`, "--jq",
      '.jobs[] | select(.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "cancelled") | "\\(.id) \\(.name)"']).split("\n").filter(Boolean)
      .map((line) => ({ id: line.slice(0, line.indexOf(" ")), name: line.slice(line.indexOf(" ") + 1) }))
    : [];
  const read = verdict === "red" && watched.reasonPrefix ? readReasons(repository, failed.map((job) => job.id), watched.reasonPrefix) : null;
  // What only this run knows outlives a newer verdict. Annotations that could not be read may hold some.
  const events = (read ?? []).filter((reason) => watched.eventReasons?.some((text) => reason.startsWith(text)));
  const outlives = events.length > 0 || read === undefined;
  const newer = newerVerdict();
  if (newer && (!outlives || alreadyTold(repository, run.name, runUrl))) return reportSuperseded(newer);
  // One search on the workflow's name, which every title of its alert ends with; the exact titles decide.
  const open = alertIssues(JSON.parse(gh(["issue", "list", "--repo", repository, "--state", "open", "--search", `in:title "${run.name}"`,
    "--json", "number,title,author", "--limit", "50"])), alertTitles(run.name));
  const plan = planAlert({ workflow: run.name, event: run.event, conclusion, runUrl, revision: run.head_sha, date: run.run_started_at,
    failedJobs: failed.map((job) => job.name), notPassed: verdict === "red" && watched.artifact !== null ? readNotPassed(repository, runId, watched.artifact) : [],
    journeys: watched.artifact !== null,
    ...(verdict === "red" && watched.reasonPrefix ? { reasons: (newer ? events : read) ?? null } : {}), late: newer !== null,
    openIssue: open[0] ?? null, ...(verdict === "red" && watched.tellsOnce && open.length
      ? { told: toldBy(JSON.parse(gh(["issue", "view", String(open[0]), "--repo", repository, "--json", "body,comments"])) as IssueText) } : {}) });

  const report = [`### Alerte ${run.name}`, "", `Run ${run.html_url} : ${conclusion || "sans conclusion"}. Décision : ${plan.action}${simulated ? ` (${simulated})` : ""}.`, "",
    ...("body" in plan ? ["title" in plan ? `Titre : ${plan.title}` : `Ticket : #${plan.issue}`, "", plan.body] : [])].join("\n");
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  console.log(report);
  if (simulated || plan.action === "none") return;
  const newest = outlives ? null : newerVerdict();
  if (newest) return reportSuperseded(newest);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "army-alert-body-")), "body.md");
  fs.writeFileSync(file, plan.body);
  if (plan.action === "create") {
    const created = gh(["issue", "create", "--repo", repository, "--title", plan.title, "--body-file", file]).trim();
    // Assigned afterwards: a login that cannot be assigned must not cost the alert itself.
    const assignees = (process.env.ALERT_ASSIGNEES ?? "").split(",").map((login) => login.trim()).filter((login) => /^[A-Za-z0-9-]+$/u.test(login));
    const number = /\/issues\/(\d+)$/u.exec(created)?.[1];
    if (assignees.length && number) {
      try { gh(["issue", "edit", number, "--repo", repository, "--add-assignee", assignees.join(",")]); } catch (error) {
        console.log(`::warning title=CI night alert::${(error as Error).message.replace(/\r?\n/gu, " ")}`);
      }
    }
  } else if (plan.action === "comment") {
    gh(["issue", "comment", String(plan.issue), "--repo", repository, "--body-file", file]);
  } else {
    // Every open alert of the workflow closes, should a second one ever have been opened.
    for (const issue of open) {
      gh(["issue", "comment", String(issue), "--repo", repository, "--body-file", file]);
      gh(["issue", "close", String(issue), "--repo", repository]);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
