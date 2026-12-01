import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const REPOSITORY = "thannous/HEX_BC";
export const QUALITY_WORKFLOW_PATH = ".github/workflows/quality-gate.yml";
const API = `https://api.github.com/repos/${REPOSITORY}/actions`;
const SHA = /^[0-9a-f]{40}$/u;
const RECEIPT_NAME = /^Typecheck verified inputs ([0-9a-f]{64})$/u;

function gitText(env, ...args) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    env, encoding: "utf8", timeout: 1_000, maxBuffer: 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : "";
}

function testedPullRequestBase(env) {
  const { GITHUB_SHA: merge, MERGEONE_TYPECHECK_HEAD_SHA: head } = env;
  if (!SHA.test(merge ?? "") || !SHA.test(head ?? "")) return null;
  if (gitText(env, "rev-parse", "--verify", "HEAD").trim() !== merge) return null;

  // The PR event can name an older base. A shallow checkout still has the
  // two parent headers in the commit GitHub asked this job to test.
  const [header] = gitText(env, "cat-file", "commit", merge).split("\n\n", 1);
  const parents = header.split("\n").filter((line) => line.startsWith("parent ")).map((line) => line.slice(7));
  return parents.length === 2 && SHA.test(parents[0]) && parents[1] === head ? parents[0] : null;
}

export function ciTypecheckContext(env) {
  if (env.GITHUB_ACTIONS !== "true" || env.RUNNER_ENVIRONMENT !== "github-hosted" ||
      env.GITHUB_REPOSITORY !== REPOSITORY || !env.ImageOS || !env.ImageVersion ||
      !env.GITHUB_WORKFLOW_REF?.startsWith(`${REPOSITORY}/${QUALITY_WORKFLOW_PATH}@`)) {
    return null;
  }
  const runnerImage = [env.ImageOS, env.ImageVersion];
  if (env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_OUTPUT && isAbsolute(env.GITHUB_OUTPUT)) {
    return { runnerImage, output: env.GITHUB_OUTPUT };
  }
  if (env.GITHUB_EVENT_NAME === "pull_request" && /^refs\/pull\/\d+\/merge$/u.test(env.GITHUB_REF)) {
    const base = testedPullRequestBase(env);
    if (base) return { runnerImage, base };
  }
  return null;
}

export function publishTypecheckProof(context, digest) {
  appendFileSync(context.output, `verified_inputs=${digest}\n`);
}

/** A fresh successful Typecheck step on the exact protected base is the only CI issuer. */
export async function readMainTypecheckProof(base, request = fetch) {
  const timeout = AbortSignal.timeout(1_500);
  async function get(url) {
    const response = await request(url, {
      headers: { Accept: "application/vnd.github+json" }, signal: timeout, redirect: "error",
    });
    if (!response.ok) throw new Error("Unusable GitHub Actions response");
    return response.json();
  }
  try {
    if (!SHA.test(base)) return null;
    const params = new URLSearchParams({ event: "push", branch: "main", head_sha: base, status: "success", per_page: "5" });
    const { workflow_runs: runs } = await get(`${API}/workflows/quality-gate.yml/runs?${params}`);
    const run = runs.find((entry) => entry.event === "push" && entry.head_branch === "main" &&
      entry.head_sha === base && entry.status === "completed" && entry.conclusion === "success" &&
      entry.head_repository?.full_name === REPOSITORY &&
      entry.path?.replace(/@(?:refs\/heads\/)?main$/u, "") === QUALITY_WORKFLOW_PATH &&
      Number.isSafeInteger(entry.id) && entry.id > 0 && Number.isSafeInteger(entry.run_attempt) && entry.run_attempt > 0);
    if (!run) return null;
    const { jobs } = await get(`${API}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=20`);
    const job = jobs.find((entry) => entry.name === "Typecheck" && entry.head_sha === base &&
      entry.status === "completed" && entry.conclusion === "success" && entry.run_id === run.id);
    if (!job) return null;
    const verifiedStep = (step) => step.status === "completed" && step.conclusion === "success";
    const compiler = job.steps.find((step) => step.name === "Typecheck" && verifiedStep(step));
    const markers = job.steps.filter((step) => verifiedStep(step) && step.number > compiler?.number &&
      RECEIPT_NAME.test(step.name));
    if (markers.length !== 1) return null;
    return { run: run.id, digest: RECEIPT_NAME.exec(markers[0].name)[1] };
  } catch {
    return null;
  }
}
