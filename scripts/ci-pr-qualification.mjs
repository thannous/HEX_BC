// The native Actions job history is the receipt. No artifact supplied by a PR
// can turn a failed, partial or superseded run into a qualifying one.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const checks = {
  "e2e-army-critical.yml": {
    "army-critical": "Aggregate the critical shards",
    "army-takeoff": "Aggregate the takeoff shards",
    "army-calc-v3": "Verify the Calc groups and retain their evidence",
  },
  "e2e-army-smoke.yml": { smoke: "Check verified inputs from main" },
  "e2e-rls-matrix.yml": { "rls-matrix": "Check verified inputs from main" },
  "quality-gate.yml": { "quality-gate": "Aggregate results" },
};
const success = item => item?.status === "completed" && item.conclusion === "success";
const positive = value => Number.isSafeInteger(value) && value > 0;
const sha = value => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);

export function identity(event, env, commit) {
  const { number, pull_request: pr } = event;
  const repo = env.GITHUB_REPOSITORY;
  if (!positive(number) || repo !== "thannous/HEX_BC" || env.GITHUB_ACTIONS !== "true" ||
      env.RUNNER_ENVIRONMENT !== "github-hosted" || !env.ImageOS || !env.ImageVersion || !Object.hasOwn(checks, env.CALLER) ||
      env.GITHUB_EVENT_NAME !== "pull_request" || env.GITHUB_REF !== `refs/pull/${number}/merge` ||
      pr?.number !== number || pr.base.ref !== "main" || pr.head.repo.full_name !== repo ||
      pr.base.repo.full_name !== repo || !pr.head.ref || !env.ARMY_RUNTIME ||
      ![commit.sha, commit.tree, pr.head.sha, pr.base.sha].every(sha) || commit.sha !== env.GITHUB_SHA ||
      commit.parents !== `${pr.base.sha} ${pr.head.sha}` || !Array.isArray(pr.labels) ||
      pr.labels.some(label => label.name.toLowerCase() === "army-full") ||
      !(pr.draft === true || (pr.draft === false && event.action === "ready_for_review"))) return null;
  const inputs = {
    version: 1, repo, number, branch: pr.head.ref, base: pr.base.sha, head: pr.head.sha,
    tree: commit.tree, workflow: env.CALLER, runtime: env.ARMY_RUNTIME,
    image: [env.ImageOS, env.ImageVersion], labels: pr.labels.map(label => label.name).sort(),
  };
  return { ...inputs, digest: createHash("sha256").update(JSON.stringify(inputs)).digest("hex") };
}

export async function previousDraft(inputs, currentId, get, now = Date.now()) {
  const { workflow, branch, repo, number, base, head, digest } = inputs;
  const query = new URLSearchParams({ event: "pull_request", branch, per_page: "10" });
  const { workflow_runs: runs } = await get(`actions/workflows/${workflow}/runs?${query}`);
  // Never search past a newer failed, cancelled or incomplete run, including
  // a push to a different SHA followed by a return to the original SHA.
  if (runs.some(run => !positive(run.run_number)) ||
      new Set(runs.map(run => run.run_number)).size !== runs.length) return null;
  const [current, previous] = [...runs].sort((a, b) => b.run_number - a.run_number);
  const samePR = run =>
    run?.event === "pull_request" && run.path === `.github/workflows/${workflow}` &&
    run.repository?.full_name === repo && run.head_repository?.full_name === repo &&
    run.head_sha === head && run.head_branch === branch && run.run_attempt === 1 &&
    run.pull_requests?.length === 1 && run.pull_requests[0].number === number &&
    run.pull_requests[0].base.sha === base && run.pull_requests[0].head.sha === head;
  if (!positive(currentId) || current?.id !== currentId || !samePR(current) || !samePR(previous) ||
      !positive(previous.id) || previous.id >= currentId || !positive(current.workflow_id) ||
      previous.workflow_id !== current.workflow_id || !success(previous)) return null;
  const age = now - Date.parse(previous.created_at);
  if (!(age >= 0 && age <= 2 * 60 * 60 * 1000)) return null;
  const { jobs, total_count: total } = await get(`actions/runs/${previous.id}/attempts/1/jobs?per_page=100`);
  if (jobs.length !== total) return null;
  function verified(name, stepName) {
    const matches = jobs.filter(job => job.name === name);
    const [job] = matches;
    return matches.length === 1 && success(job) && job.head_sha === head &&
      job.run_id === previous.id && job.run_attempt === 1 &&
      job.steps?.some(step => step.name === stepName && success(step));
  }
  if (!verified("PR qualification / Identity", `Draft qualification v1 ${digest}`)) return null;
  for (const [name, step] of Object.entries(checks[workflow])) {
    const job = `Brouillon · ${name}`;
    if (!verified(job, step) || (name !== "quality-gate" && !verified(job, "Draft evidence complete"))) return null;
  }
  return previous.id;
}

async function main(env) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const [hash, tree, parents] = execFileSync("git", ["show", "-s", "--format=%H%n%T%n%P", "HEAD"], { encoding: "utf8" }).trim().split("\n");
  const inputs = identity(event, env, { sha: hash, tree, parents });
  if (!inputs || env.GITHUB_RUN_ATTEMPT !== "1") return;
  if (event.pull_request.draft) {
    appendFileSync(env.GITHUB_OUTPUT, `prepare=true\ndigest=${inputs.digest}\n`);
    return;
  }
  const signal = AbortSignal.timeout(6000);
  const source = await previousDraft(inputs, Number(env.GITHUB_RUN_ID), async route => {
    const response = await fetch(`https://api.github.com/repos/${inputs.repo}/${route}`, {
      headers: env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}, signal, redirect: "error",
    });
    if (!response.ok) throw new Error(`GitHub Actions metadata HTTP ${response.status}`);
    return response.json();
  });
  if (source) {
    console.log(`Verified ${inputs.workflow} run ${source} for PR ${inputs.number}, tree ${tree}, digest ${inputs.digest}`);
    appendFileSync(env.GITHUB_OUTPUT, `source=${source}\n`);
  } else console.log("No exact draft qualification. Running the normal checks.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(error => console.warn("No draft proof. Running the normal checks.", error.message));
}
