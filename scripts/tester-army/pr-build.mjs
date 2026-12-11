// A PR cache transports bytes. The successful draft job attests their digest independently.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workflow = ".github/workflows/e2e-army-critical.yml";
const git = (ref) => execFileSync("git", ["rev-parse", "--verify", ref], { encoding: "utf8" }).trim();
const successful = (entry) => entry?.status === "completed" && entry.conclusion === "success";
const positive = (n) => Number.isSafeInteger(n) && n > 0;

async function digest(file) {
  if (!(await lstat(file)).isFile()) throw new Error("Expected a regular build archive");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** GitHub, independently of the cache, identifies the producer and its exact successful proof step. */
export async function verifiedDraft({ repository, pr, head, branch, base, run, attempt, tree, sha256 }, get) {
  if (!positive(run) || !positive(attempt) || !positive(pr) || typeof branch !== "string" || !branch || ![base, head, tree].every(s => /^[0-9a-f]{40}$/u.test(s)) ||
      !/^[0-9a-f]{64}$/u.test(sha256)) return false;
  const route = `actions/runs/${run}/attempts/${attempt}`;
  const producer = await get(route);
  if (!successful(producer) || producer.id !== run || producer.run_attempt !== attempt || producer.event !== "pull_request" ||
      producer.path !== workflow || producer.repository?.full_name !== repository || producer.head_repository?.full_name !== repository ||
      producer.head_sha !== head || producer.head_branch !== branch) return false;
  const { jobs } = await get(`${route}/jobs?per_page=100`);
  const builds = jobs.filter(j => j.name === "army-build");
  if (builds.length !== 1) return false;
  const [job] = builds;
  return successful(job) && job.head_sha === head && job.run_id === run && job.run_attempt === attempt &&
    job.steps?.some(step => successful(step) && step.name === `Army PR build ${pr} ${base} ${tree} ${sha256}`);
}

async function main([command, directory, cache], env = process.env) {
  const { number: pr, pull_request: pull } = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
  const repository = env.GITHUB_REPOSITORY;
  if (!["pack", "restore"].includes(command) || !directory || !cache || env.GITHUB_EVENT_NAME !== "pull_request" ||
      pull?.draft !== (command === "pack") || !positive(pr) || pull.head.repo.full_name !== repository || pull.base.repo.full_name !== repository ||
      git("HEAD") !== env.GITHUB_SHA || env.GITHUB_REF !== `refs/pull/${pr}/merge`) throw new Error("Unexpected PR merge checkout");
  // Shallow checkouts still contain the parent IDs in the raw commit object.
  const headers = execFileSync("git", ["cat-file", "-p", "HEAD"], { encoding: "utf8" }).split("\n\n", 1)[0];
  const parents = [...headers.matchAll(/^parent ([0-9a-f]{40})$/gmu)].map(match => match[1]);
  if (parents.length !== 2 || parents[0] !== pull.base.sha || parents[1] !== pull.head.sha) throw new Error("Merge parents differ from the PR");
  const tree = git("HEAD^{tree}");
  const archive = path.join(cache, "build.tar");
  const receipt = path.join(cache, "producer.json");
  if (command === "pack") {
    await mkdir(cache, { recursive: true });
    execFileSync("tar", ["-cf", archive, "-C", directory, "."]);
    await writeFile(receipt, JSON.stringify({ run: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT) }));
    await appendFile(env.GITHUB_OUTPUT, `tree=${tree}\nsha256=${await digest(archive)}\n`);
    return;
  }
  const stat = await lstat(receipt);
  if (!stat.isFile() || stat.size > 1024) throw new Error("Invalid cached producer identity");
  const { run, attempt } = JSON.parse(await readFile(receipt, "utf8"));
  const sha256 = await digest(archive);
  const signal = AbortSignal.timeout(6000);
  const get = async (route) => {
    const url = `https://api.github.com/repos/${repository}/${route}`;
    const request = token => fetch(url, { headers: { Accept: "application/vnd.github+json", ...(token && { Authorization: `Bearer ${token}` }) }, redirect: "error", signal });
    let response = await request(env.GITHUB_TOKEN);
    if (response.status === 403 && env.GITHUB_TOKEN) response = await request(); // Public metadata needs no Actions permission.
    if (!response.ok) throw new Error(`GitHub Actions metadata HTTP ${response.status}`);
    return response.json();
  };
  if (!await verifiedDraft({ repository, pr, head: pull.head.sha, branch: pull.head.ref, base: pull.base.sha, run, attempt, tree, sha256 }, get)) {
    throw new Error("The successful PR producer did not attest this archive and Git tree");
  }
  await mkdir(directory, { recursive: true });
  execFileSync("tar", ["-xf", archive, "-C", directory]);
  const record = JSON.parse(await readFile(path.join(directory, "prebuilt.json"), "utf8"));
  if (record.artifact?.name !== "army-prebuilt-build" || record.artifact.runId !== String(run) || record.artifact.runAttempt !== String(attempt)) {
    throw new Error("The build manifest names another producer");
  }
  await appendFile(env.GITHUB_ENV, `ARMY_PR_BUILD_TREE=${tree}\nARMY_PR_BUILD_SHA256=${sha256}\n`);
  await appendFile(env.GITHUB_OUTPUT, "verified=true\n");
  console.log(`Verified draft build from run ${run}, attempt ${attempt}, tree ${tree}, archive ${sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
