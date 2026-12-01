import { appendFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const REPOSITORY = "thannous/HEX_BC";
export const QUALITY_WORKFLOW_PATH = ".github/workflows/quality-gate.yml";
const API = `https://api.github.com/repos/${REPOSITORY}/actions`;
const SHA = /^[0-9a-f]{40}$/u;
const RECEIPT_NAME = /^Typecheck verified inputs ([0-9a-f]{64})$/u;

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
  if (env.GITHUB_EVENT_NAME === "pull_request" && /^refs\/pull\/\d+\/merge$/u.test(env.GITHUB_REF) &&
      SHA.test(env.MERGEONE_TYPECHECK_BASE_SHA ?? "")) {
    return { runnerImage, base: env.MERGEONE_TYPECHECK_BASE_SHA };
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
