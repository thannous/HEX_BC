// The cache transports bytes. The completed build job attests their digest independently.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const workflow = ".github/workflows/e2e-army-critical.yml";
const git = (ref) => execFileSync("git", ["rev-parse", "--verify", ref], { encoding: "utf8" }).trim();
const successful = (entry) => entry?.status === "completed" && entry.conclusion === "success";
const positive = (n) => Number.isSafeInteger(n) && n > 0;

// Match repeated bundles farther apart than the cache action’s default window.
// The consumer auto-detects either tar format, always after digest verification.
export function packArchive(directory, archive) {
  const args = ["-cf", archive, "-C", directory, "."];
  const options = { env: { PATH: process.env.PATH }, stdio: "pipe" };
  try {
    execFileSync("tar", ["--use-compress-program=zstd -q -T2 -3 --long=27", ...args], options);
  } catch {
    console.log("PR build compression failed. Repacking the archive without zstd.");
    execFileSync("tar", args, options);
  }
}

async function digest(file) {
  if (!(await lstat(file)).isFile()) throw new Error("Expected a regular build archive");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Bind the active run to the runner's workflow ref. Only a previous run
 * needs its own workflow lookup and a successful overall conclusion. */
export async function verifiedBuild({ repository, pr, head, branch, base, run, attempt, tree, sha256 }, get, current, pause = (ms) => delay(ms)) {
  const reject = reason => {
    if (process.env.GITHUB_ACTIONS === "true") console.log(`PR build refused: ${reason}`);
    return false;
  };
  if (!positive(run) || !positive(attempt) || !positive(pr) || typeof branch !== "string" || !branch || ![base, head, tree].every(s => /^[0-9a-f]{40}$/u.test(s)) ||
      !/^[0-9a-f]{64}$/u.test(sha256)) return reject("invalid receipt");
  const route = `actions/runs/${run}/attempts/${attempt}`;
  if (current?.run === run) {
    if (attempt !== current.attempt) return reject("different attempt");
    if (current.workflowRef !== `${repository}/${workflow}@refs/pull/${pr}/merge` || current.headRef !== branch) return reject("different caller");
  } else {
    const producer = await get(route);
    if (!successful(producer) || producer.id !== run || producer.run_attempt !== attempt || producer.event !== "pull_request" ||
        producer.path !== workflow || producer.repository?.full_name !== repository || producer.head_repository?.full_name !== repository ||
        producer.head_sha !== head || producer.head_branch !== branch) return reject("unverified previous run");
  }
  const jobsRoute = `${route}/jobs?per_page=100`;
  let page = await get(jobsRoute);
  // Keep the 6 s network deadline. An archive transferred during post-job
  // cleanup may arrive before the producer finishes. Recheck the whole
  // page, never combining a marker from one response with another result.
  if (current?.run === run) {
    for (let n = 0; n < 4; n++) {
      const builds = page.jobs.filter(job => job.name === "army-build");
      if (page.jobs.length === page.total_count && builds.length === 1 && successful(builds[0]) &&
          builds[0].steps?.some(s => s.name.startsWith("Army PR build ") && successful(s))) break;
      if (n > 0 && !(attempt === 1 && published(page, run, attempt))) break;
      await pause(800);
      page = await get(jobsRoute);
    }
  }
  const { jobs, total_count } = page;
  if (jobs.length !== total_count) return reject("incomplete job list");
  const builds = jobs.filter(j => j.name === "army-build");
  if (builds.length !== 1) return reject("missing or ambiguous producer");
  const [job] = builds;
  if (!successful(job) || job.head_sha !== head || job.run_id !== run || job.run_attempt !== attempt) return reject("producer identity or conclusion");
  const proofs = job.steps?.filter(step => step.name.startsWith("Army PR build ")) ?? [];
  if (proofs.length !== 1 || !successful(proofs[0])) return reject("missing or ambiguous successful proof");
  if (proofs[0].name !== `Army PR build ${pr} ${base} ${tree} ${sha256}`) return reject("merge or archive digest mismatch");
  return true;
}

function metadata(token, signal) {
  return async (route) => {
    const url = `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${route}`;
    const request = key => fetch(url, { headers: { Accept: "application/vnd.github+json", "Cache-Control": "no-cache",
      ...(key && { Authorization: `Bearer ${key}` }) }, redirect: "error", signal });
    let response = await request(token);
    if (response.status === 403 && token) {
      token = undefined; // Public metadata needs no Actions permission.
      response = await request();
    }
    if (!response.ok) throw new Error(`GitHub Actions metadata HTTP ${response.status}`);
    return response.json();
  };
}

// This only authorizes an early transfer of opaque bytes. verifiedBuild
// still requires a single successful producer for the exact merge and digest.
function published(page, run, attempt) {
  if (page.jobs.length !== page.total_count) return false;
  const builds = page.jobs.filter(job => job.name === "army-build");
  const [job] = builds;
  return builds.length === 1 && job.status === "in_progress" && job.run_id === run && job.run_attempt === attempt &&
    job.steps?.some(step => step.name === "Save this PR merge's production build" && successful(step)) &&
    job.steps.some(step => step.name.startsWith("Army PR build ") && successful(step));
}

// Wait only after the private database and browser preparation have started.
// No producer, no metadata, or a late build simply leaves the local path open.
export async function waitForBuild({ run, attempt }, get, pause = (ms) => delay(ms)) {
  if (!positive(run) || attempt !== 1) return;
  let queued = false;
  let fastChecks = 0;
  for (let n = 0; ; n++) {
    const page = await get(`actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`);
    if (published(page, run, attempt)) return;
    const { jobs } = page;
    const builds = jobs.filter(j => j.name === "army-build" && j.run_id === run && j.run_attempt === attempt);
    if (builds.length !== 1 || builds[0].status === "completed" || n >= 28) return;
    // Allow two final probes only while a successful compilation is being
    // published. Never use step progress as evidence for restoration.
    const compiled = builds[0].steps?.some(step =>
      step.name === "Build the production application once for this run" && successful(step));
    if (n >= 26 && !compiled) return;
    // A producer still waiting for a runner after two observations would
    // need to install, compile and publish in the time left. Probe the cache
    // now instead. Running producers retain the full head start.
    if (queued && builds[0].status === "queued") return;
    queued = builds[0].status === "queued";
    // A cached archive and a step marker cannot authorize reuse. Only adjust
    // the polling cadence. Leave the last probes for slow cache publication.
    const publishing = !queued && compiled && fastChecks < 3 && n < 24;
    if (publishing) fastChecks++;
    await pause(publishing ? 1500 : 5000);
  }
}

// The event can still name the base at PR creation. GitHub's merge commit
// contains the base actually compiled, including in a depth-one checkout.
export function mergeBase(pull, headers) {
  const parents = headers.split("\n").filter(line => line.startsWith("parent ")).map(line => line.slice(7));
  if (pull.base.ref !== "main" || parents.length !== 2 || parents[1] !== pull.head.sha ||
      ![...parents, pull.base.sha].every(id => typeof id === "string" && /^[0-9a-f]{40}$/u.test(id))) {
    throw new Error("Unexpected PR merge parents or target");
  }
  return parents[0];
}

// Only the producer does these lookups. Consumers independently derive the
// first parent and require the successful producer to attest that exact base.
export async function confirmBase(announced, tested, get) {
  if (tested === announced) return;
  const [advance, main] = await Promise.all([
    get(`compare/${announced}...${tested}?per_page=1`),
    get(`compare/${tested}...main?per_page=1`),
  ]);
  if (advance.status !== "ahead" || advance.merge_base_commit?.sha !== announced ||
      !["ahead", "identical"].includes(main.status) || main.merge_base_commit?.sha !== tested) {
    throw new Error("Cannot verify the tested base between the PR event and main");
  }
  console.log(`Verified main advance from ${announced} to tested base ${tested}`);
}

async function main([command, directory, cache], env = process.env) {
  const current = { run: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT),
    workflowRef: env.GITHUB_WORKFLOW_REF, headRef: env.GITHUB_HEAD_REF };
  if (command === "wait") {
    const deadline = AbortSignal.timeout(150_000);
    await waitForBuild(current, metadata(env.GITHUB_TOKEN, deadline), ms => delay(ms, undefined, { signal: deadline }))
      .catch(() => console.log("Shared build status unavailable. Checking the cache without waiting."));
    return;
  }
  const { number: pr, pull_request: pull } = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
  const repository = env.GITHUB_REPOSITORY;
  if (!["pack", "restore"].includes(command) || !directory || !cache || env.GITHUB_EVENT_NAME !== "pull_request" ||
      typeof pull?.draft !== "boolean" || !positive(pr) || pull.number !== pr || pull.head.repo.full_name !== repository || pull.base.repo.full_name !== repository ||
      git("HEAD") !== env.GITHUB_SHA || env.GITHUB_REF !== `refs/pull/${pr}/merge`) throw new Error("Unexpected PR merge checkout");
  const headers = execFileSync("git", ["cat-file", "-p", "HEAD"], { encoding: "utf8" }).split("\n\n", 1)[0];
  const base = mergeBase(pull, headers);
  const tree = git("HEAD^{tree}");
  const archive = path.join(cache, "build.tar");
  const receipt = path.join(cache, "producer.json");
  if (command === "pack") {
    await confirmBase(pull.base.sha, base, metadata(env.GITHUB_TOKEN, AbortSignal.timeout(6000)));
    await mkdir(cache, { recursive: true });
    packArchive(directory, archive);
    await writeFile(receipt, JSON.stringify({ run: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT) }));
    await appendFile(env.GITHUB_OUTPUT, `base=${base}\ntree=${tree}\nsha256=${await digest(archive)}\n`);
    return;
  }
  const stat = await lstat(receipt);
  if (!stat.isFile() || stat.size > 1024) throw new Error("Invalid cached producer identity");
  const { run, attempt } = JSON.parse(await readFile(receipt, "utf8"));
  const sha256 = await digest(archive);
  const get = metadata(env.GITHUB_TOKEN, AbortSignal.timeout(6000));
  if (!await verifiedBuild({ repository, pr, head: pull.head.sha, branch: pull.head.ref, base, run, attempt, tree, sha256 }, get, current)) {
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
  console.log(`Verified PR build from run ${run}, attempt ${attempt}, tree ${tree}, archive ${sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
