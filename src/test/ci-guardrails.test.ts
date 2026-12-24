import { createHash } from "node:crypto";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { NODE_ROOT_INPUTS, planVitest, repositoryTestsFor } from "../../scripts/ci-vitest-plan.mjs";
import { changedScenarioPilots } from "../../scripts/tester-army/scenario-shards";

const root = process.cwd();

// Exercise the Linux workflow even on macOS installations without GNU coreutils.
const portableSha256 = process.platform === "darwin" ? 'sha256sum() { shasum -a 256 "$@"; }\n' : "";

const ARMY_WORKFLOWS = [
  {
    file: ".github/workflows/e2e-army-critical.yml",
    runStep: "Run native database and TesterArmy critical journeys",
    // Under the memory guard (issue #715).
    command: "run: node --import tsx scripts/tester-army/memory-guard.ts --reserve-mib 1536 --swap-max-mib 2048 -- node --import tsx scripts/run-tester-army-ci.ts critical",
  },
  {
    file: ".github/workflows/e2e-army-full.yml",
    runStep: "Run native database and TesterArmy full journeys",
    command: "run: node --import tsx scripts/tester-army/memory-guard.ts --reserve-mib 1536 --swap-max-mib 2048 -- node --import tsx scripts/run-tester-army-ci.ts full",
  },
  {
    file: ".github/workflows/e2e-army-calc-v3.yml",
    runStep: "Run native database and TesterArmy calc-v3 phases",
    command: "node --import tsx scripts/run-tester-army-ci.ts calc-v3",
  },
] as const;

function read(relativePath: string) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

const calcAction = ".github/actions/aggregate-calc-v3";

function workflowSteps(workflow: string): string[] {
  return workflow.split(/^\s+- (?:(?:&[\w-]+\s+)?name:|\*[\w-]+$)/mu).slice(1);
}

function stepNamed(workflow: string, name: string): string {
  const step = workflowSteps(workflow).find((candidate) =>
    candidate.trimStart().startsWith(name)
  );
  expect(step, `step "${name}"`).toBeDefined();
  return step ?? "";
}

function runScript(step: string): string {
  const lines = step.split(/\r?\n/u);
  const start = lines.findIndex((line) => /^\s+run: \|$/u.test(line));
  expect(start).toBeGreaterThan(-1);
  const indent = lines[start].indexOf("run:") + 2;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && line.length - line.trimStart().length < indent) {
      break;
    }
    body.push(line.slice(indent));
  }
  return body.join("\n");
}

function armyTargetGuardScript(): string {
  const workflow = read(".github/workflows/e2e-army-critical.yml");
  const guard = workflowSteps(workflow).find((step) => /^\s+id: target_guard$/mu.test(step));
  expect(guard, "TesterArmy Critical target_guard step").toBeDefined();
  return runScript(guard ?? "");
}

/** Job bodies of a workflow, by job id, in file order. */
function workflowJobs(workflow: string): Record<string, string> {
  const body = workflow.slice(workflow.search(/^jobs:\s*$/mu));
  const parts = body.split(/^ {2}([A-Za-z0-9_-]+):\s*$/mu).slice(1);
  const jobs: Record<string, string> = {};
  for (let index = 0; index < parts.length; index += 2) jobs[parts[index]] = parts[index + 1];
  return jobs;
}

/** Every `run:` value of a workflow, inline or block scalar, with its line number. */
function runValues(workflow: string): { line: number; script: string }[] {
  const lines = workflow.split(/\r?\n/u);
  const values: { line: number; script: string }[] = [];
  lines.forEach((line, index) => {
    const match = /^(\s*)(?:-\s+)?run:\s*(.*)$/u.exec(line);
    if (!match) return;
    if (!/^[|>][+-]?\s*$/u.test(match[2])) {
      values.push({ line: index + 1, script: match[2] });
      return;
    }
    const indent = match[1].length;
    const body: string[] = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() !== "" && next.length - next.trimStart().length <= indent) break;
      body.push(next);
    }
    values.push({ line: index + 1, script: body.join("\n") });
  });
  return values;
}

/**
 * `${{ }}` expressions of a shell script other than a needed job's result. Every
 * `${{` counts, read up to its first `}}` (or the end of the script when none
 * closes it): braces inside an expression, as in format('{0}', ...), cannot
 * hide it, and the allowed form contains no brace or quote.
 */
function shellInterpolations(script: string): string[] {
  return (script.match(/\$\{\{[\s\S]*?(?:\}\}|$)/gu) ?? [])
    .filter((expression) => !/^\$\{\{\s*needs\.[A-Za-z0-9_-]+\.result\s*\}\}$/u.test(expression));
}

function expectInstallStepsToHaveNoSecrets(workflow: string) {
  const installSteps = workflowSteps(workflow).filter(
    (step) =>
      /^\s+(?:run:\s*)?npm ci\b/mu.test(step) ||
      /^\s+run:\s*npx playwright install\b/mu.test(step)
  );

  expect(installSteps.length).toBeGreaterThan(0);
  for (const step of installSteps) {
    expect(step).not.toContain("secrets.");
    const withoutCacheFlag = /^\s+id: decision_install$/mu.test(step)
      ? step.replace("        env:\n          CACHE_HIT: ${{ steps.decision_cache.outputs.cache-hit }}\n        run: |", "")
      : step;
    expect(withoutCacheFlag).not.toMatch(/^\s+env:/mu);
  }
}

// The guard is a bash script: run it for real when a bash >= 4 that receives
// our environment is available (always the case on the ubuntu CI runner).
const bashProbe = spawnSync(
  "bash",
  ["-c", 'printf "%s:%s" "${BASH_VERSINFO[0]}" "${GUARD_PROBE:-}"'],
  { encoding: "utf8", env: { ...process.env, GUARD_PROBE: "ok" } }
);
const [bashMajor, probeEnv] = (bashProbe.stdout ?? "").split(":");
const canRunGuard = Number(bashMajor) >= 4 && probeEnv === "ok";

const PROD = "prodref.supabase.co";
const STAGING = "stagingref.supabase.co";

type GuardCase = {
  label: string;
  url: string;
  staging?: string;
  production?: string;
  accepted: boolean;
};

const GUARD_CASES: GuardCase[] = [
  { label: "production URL, current configuration (no variables)", url: `https://${PROD}`, accepted: false },
  { label: "staging variable equal to production", url: `https://${PROD}`, staging: PROD, production: PROD, accepted: false },
  { label: "production variable missing", url: `https://${STAGING}`, staging: STAGING, accepted: false },
  { label: "production URL with a distinct staging host", url: `https://${PROD}`, staging: STAGING, production: PROD, accepted: false },
  { label: "production variable pasted as a URL", url: `https://${PROD}`, staging: PROD, production: `https://${PROD}`, accepted: false },
  { label: "production variable with a trailing dot", url: `https://${PROD}`, staging: PROD, production: `${PROD}.`, accepted: false },
  { label: "production variable with a trailing slash", url: `https://${PROD}`, staging: PROD, production: ` ${PROD}/`, accepted: false },
  { label: "production variable wildcard", url: `https://${PROD}`, staging: PROD, production: "*", accepted: false },
  { label: "staging variable pasted as a URL", url: `https://${STAGING}`, staging: `https://${STAGING}`, production: PROD, accepted: false },
  { label: "userinfo", url: `https://${STAGING}@${PROD}`, staging: STAGING, production: PROD, accepted: false },
  { label: "suffix", url: `https://${STAGING}.${PROD}`, staging: STAGING, production: PROD, accepted: false },
  { label: "explicit port", url: `https://${STAGING}:443`, staging: STAGING, production: PROD, accepted: false },
  { label: "path", url: `https://${STAGING}/rest/v1`, staging: STAGING, production: PROD, accepted: false },
  { label: "plain http", url: `http://${STAGING}`, staging: STAGING, production: PROD, accepted: false },
  { label: "look-alike loopback", url: `http://localhost.${PROD}`, accepted: false },
  { label: "embedded newline", url: `https://${STAGING}\nhttps://${PROD}`, staging: STAGING, production: PROD, accepted: false },
  { label: "distinct staging host", url: `https://${STAGING}`, staging: STAGING, production: PROD, accepted: true },
  { label: "distinct staging host, case and spaces", url: ` https://STAGINGREF.supabase.co/ `, staging: ` ${STAGING.toUpperCase()} `, production: PROD.toUpperCase(), accepted: true },
  { label: "loopback 127.0.0.1", url: "http://127.0.0.1:54321", accepted: true },
  { label: "loopback [::1]", url: "http://[::1]:54321", accepted: true },
];

// @e2e-dev/web >= 0.14: route.continue() sends the request straight to the
// network, skipping every older route; route.fallback() hands it to the route
// registered before. Routes run newest first, so an observer that ends in
// continue() silently bypasses the campaign guard installed before it (origin
// allowlist, send/status/email/approve/invite blocks, offer recipient,
// lifecycle and labor-role admissions). Every journey keeps passing: a guard
// only fails a test when it sees a forbidden request, so no E2E assertion can
// notice that it no longer sees any. Failure modes covered here: an observer
// or mock (inline, extracted, or in a *-support.ts / *-fixtures.ts helper)
// ends in continue(); a guard file gains a continue() outside its guard; a
// guard scope gains a second catch-all; an allowlisted guard disappears.
// Only the final allow decision of a guard that is the oldest route for its
// requests may call continue(). Keyed by file | enclosing scopes | route
// pattern, with the exact number of calls.
const ARMY_ROUTE_GUARD_CONTINUES: Record<string, number> = {
  "e2e/army/anonymous-login.e2e.ts | beforeEach | **/*": 1,
  "e2e/army/anonymous-navigation-support.ts | restrictAnonymousNavigation | **/*": 1,
  "e2e/army/public-pages.e2e.ts | beforeEach | **/*": 1,
  "e2e/army/critical/access-boundaries.e2e.ts | test | **/*": 1,
  "e2e/army/critical/fixtures.ts | restrictCriticalBrowser | **/*": 1,
  "e2e/army/local/brief-evidence.e2e.ts | test | **/*": 1,
  "e2e/army/local/business-lifecycle.e2e.ts | business | **/*": 1,
  "e2e/army/local/offer-emission-fixtures.ts | restrictOfferBrowser | **/*": 1,
  "e2e/army/local/purchase-decimals.e2e.ts | fixture | **/*": 1,
  "e2e/army/local/purchase-draft-eligibility.e2e.ts | test | **/*": 1,
  "e2e/army/local/purchase-preparation.e2e.ts | campaign | **/*": 1,
  "e2e/army/local/purchase-readiness.e2e.ts | readinessTestFor > fixture | **/*": 1,
  "e2e/army/local/resend-portal-fixtures.ts | restrictOfferBrowser | **/*": 1,
  "e2e/army/performance/editor-grid.e2e.ts | test | **/*": 1,
};

type RouteContinueSite = { site: string; key: string; scope: string; pattern: string };

function scopeName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
    return node.name?.getText() ?? "<anonymous>";
  }
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return undefined;
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) {
    return parent.name.getText();
  }
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    return ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
  }
  return "<anonymous>";
}

// The pattern of the browser.route() call this function is the handler of.
function routePattern(handler: ts.Node): string | undefined {
  const call = handler.parent;
  if (!call || !ts.isCallExpression(call) || call.arguments[1] !== handler) return undefined;
  const callee = call.expression;
  const pattern = call.arguments[0];
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "route" || !pattern) {
    return undefined;
  }
  return ts.isStringLiteralLike(pattern) ? pattern.text : pattern.getText();
}

function armyRouteContinueSites(): RouteContinueSite[] {
  const files = fs
    .readdirSync(path.join(root, "e2e", "army"), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.[cm]?[jt]sx?$/u.test(name))
    .map((name) => path.posix.join("e2e/army", name.split(path.sep).join("/")))
    .sort();
  expect(files.length).toBeGreaterThan(0);

  return files.flatMap((file) => {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    const sites: RouteContinueSite[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "continue"
      ) {
        let handler: ts.Node = node.parent;
        while (!ts.isFunctionLike(handler) && !ts.isSourceFile(handler)) handler = handler.parent;
        const scopes: string[] = [];
        for (let ancestor: ts.Node | undefined = handler.parent; ancestor; ancestor = ancestor.parent) {
          const name = scopeName(ancestor);
          if (name) scopes.unshift(name);
        }
        const scope = scopes.join(" > ") || "<module>";
        const pattern = routePattern(handler) ?? "<not a route handler>";
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        sites.push({ site: `${file}:${line}`, key: `${file} | ${scope} | ${pattern}`, scope, pattern });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return sites;
  });
}

describe("CI and local quality guardrails", () => {
  // This guard runs on lean PRs too, before a stale fingerprint can break the full suite on main.
  it("only splits reviewed scenario files with a current fingerprint", () => {
    expect(changedScenarioPilots(root),
      "Review scenario isolation and coverage before updating the fingerprint in scenario-shards.ts or withdrawing the pilot.",
    ).toEqual([]);
  });

  it("can bundle the editor used by UI01 to UI04 for a browser without Node-only Server Actions", async () => {
    const { bundleComponentFixture } = await import("../../e2e/army/extended/component-fixture");
    const bundle = await bundleComponentFixture({ entry: "ui-polish" });
    expect(bundle.outputFiles.some((file) => !file.path.endsWith(".css") && file.contents.length > 0)).toBe(true);
  });

  it("only installs a verifier attested for the exact run, attempt, merge, platform and bytes", () => {
    const file = ".github/workflows/e2e-army-critical.yml";
    const flow = read(file);
    const jobs = workflowJobs(flow);
    const producer = jobs["army-select"];
    expect(producer).toContain("verifier: ${{ steps.verifier_upload.outcome == 'success' && steps.verifier_pack.outputs.receipt || '' }}");
    expect(producer.indexOf("Prepare the evidence verifier")).toBeLessThan(producer.indexOf("Install dependencies for the decision filter"));
    expect(stepNamed(producer, "Prepare the evidence verifier")).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(stepNamed(producer, "Retain the verifier")).toContain("name: army-verifier-${{ github.run_attempt }}");
    const pack = read("scripts/tester-army/pack-verifier.sh");
    expect(pack).toContain('git rev-parse HEAD)" == "$GITHUB_SHA"');
    expect(pack).toContain('git archive --format=tar --output="$out/verifier.tar" HEAD -- "${sources[@]}"');
    expect(pack).toContain('$(git show HEAD:.nvmrc)');
    expect(pack).toContain("bin/node LICENSE");
    const download = stepNamed(jobs["calc-pr-result"], "Download this attempt's verifier");
    expect(download).toContain("github.run_attempt == 1");
    expect(download).toContain("needs.army-select.result == 'success'");
    expect(download).toContain("pattern: '{army-verifier-${{ github.run_attempt }},${{ env.ARMY_BATCH_ARTIFACTS }}}'");
    expect(download).toContain("path: ${{ runner.temp }}/army-batch");
    expect(jobs["calc-pr-result"]).toContain("ARMY_BATCH_ARTIFACTS: 'army-calc-v3-selection,army-calc-v3-group-*-evidence'");
    const calc = read(`${calcAction}/action.yml`);
    expect(stepNamed(calc, "Download the group evidence")).toContain("inputs.groups != '[]' && inputs.prepared != 'true'");
    expect(stepNamed(calc, "Aggregate the calc-v3 groups")).toContain("inputs.prepared == 'true' && format('{0}/army-batch', runner.temp) || '.e2e/army/ci/aggregate-input/groups'");
    expect(jobs["army-critical-shared"]).toContain("ARMY_BATCH_ARTIFACTS: 'army-critical-selection,army-critical-shard-*-evidence'");
    for (const id of ["army-critical-independent", "army-takeoff"]) {
      expect(jobs[id]).toContain("      - *download-verifier\n      - *check-verifier");
      expect(stepNamed(jobs[id], "Setup Node.js")).toContain("steps.verifier.outputs.ready != 'true'");
    }
    for (const id of ["army-critical-independent", "army-takeoff", "calc-pr-result"]) {
      expect(stepNamed(jobs[id], "Checkout")).toContain("steps.verifier.outputs.ready != 'true'");
    }
    expect(stepNamed(read(`${calcAction}/action.yml`), "Setup Node.js")).toContain("inputs.prepared != 'true'");
    const install = stepNamed(jobs["calc-pr-result"], "Check the producer, run and verifier digest");
    expect(install).toContain("continue-on-error: true");
    const command = runScript(install);
    const receipt = "$GITHUB_RUN_ID/$GITHUB_RUN_ATTEMPT/$GITHUB_SHA/$RUNNER_OS/$RUNNER_ARCH/${digest%% *}";
    expect(pack).toContain(receipt);
    expect(command).toContain(receipt);
    expect(command.indexOf(receipt)).toBeLessThan(command.indexOf("tar -xf"));
    expect(command.indexOf("mv \"$tmp/$entry\"")).toBeLessThan(command.indexOf("ready=true"));
    expect(command).toContain("trap rollback_verifier EXIT");
  });

  it("only overlaps the same pinned Node download on internal PR jobs, keeping the installer fallback", () => {
    const install = read("scripts/tester-army/prepared-node.sh");
    const version = install.match(/^version=([\d.]+)$/mu)?.[1];
    const files = ARMY_WORKFLOWS.map(({ file }) => file).filter(file => !file.includes("-full"));
    const downloads = [...files, ".github/workflows/quality-gate.yml"].map(file => {
      const workflow = read(file);
      const jobIds = file.includes("-critical")
        ? ["army-pr-scope", "army-select", "army-build", "army-critical-shard", "army-takeoff-shard"]
        : file.includes("-calc-v3")
          ? ["army-calc-v3-plan", "army-calc-v3-group"]
          : ["static", "typecheck", "tests", "node-tests", "build"];
      for (const id of jobIds) {
        const job = workflowJobs(workflow)[id];
        expect(job.indexOf("prefetch-node")).toBeGreaterThan(-1);
        expect(job.indexOf("prefetch-node")).toBeLessThan(job.indexOf("uses: actions/checkout"));
        expect(job.indexOf("verify-node")).toBeGreaterThan(job.indexOf("uses: actions/checkout"));
        expect(job.indexOf("verify-node")).toBeLessThan(job.indexOf("uses: actions/setup-node"));
        const setup = stepNamed(job, "Setup Node.js");
        expect(setup).toContain("steps.fast_node.outputs.ready != 'true'");
        expect(setup).toContain("node-version-file: .nvmrc");
        if (/shard|group/u.test(id)) expect(setup).toContain("|| steps.node_modules_cache.outputs.cache-hit != 'true'");
      }
      const step = stepNamed(workflow, "Fetch the pinned Linux Node release");
      expect(step).toContain("github.event.pull_request.head.repo.full_name == github.repository");
      expect(step).toContain('army-node.XXXXXXXX") || exit 0');
      expect(stepNamed(workflow, "Verify the release against the digest")).toContain("prepared-node.sh || echo");
      expect(step).toContain(`github.com/actions/node-versions/releases/download/${version}-`);
      expect(step).toContain(`/node-${version}-linux-x64.tar.gz`);
      expect(step).toContain(`expected=${install.match(/^digest=([a-f0-9]{64})$/mu)?.[1]}`);
      expect(step.indexOf("sha256sum -c -")).toBeLessThan(step.indexOf("tar -xzf"));
      return step;
    });
    for (const step of downloads.slice(1)) expect(step).toBe(downloads[0]);
  });

  it.skipIf(process.platform === "win32")("activates only a complete Node release matching both pins", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "army-node-"));
    const installer = read("scripts/tester-army/prepared-node.sh");
    const version = installer.match(/^version=([\d.]+)$/mu)?.[1] ?? "";
    try {
      const env = {
        NODE_ENV: "test" as const, PATH: process.env.PATH, NODE_RELEASE: dir,
        GITHUB_PATH: path.join(dir, "path"), GITHUB_OUTPUT: path.join(dir, "output"),
      };
      const run = (source: string, pin = version) => {
        fs.writeFileSync(path.join(dir, ".nvmrc"), pin + "\n");
        const result = spawnSync("bash", ["-c", portableSha256 + source], { cwd: dir, env, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
        return [env.GITHUB_OUTPUT, env.GITHUB_PATH].map((file) => fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "");
      };
      expect(run(installer)).toEqual(["", ""]);
      fs.mkdirSync(path.join(dir, "bin"));
      fs.writeFileSync(path.join(dir, "LICENSE"), "fixture");
      fs.writeFileSync(path.join(dir, "bin/npm"), "#!/bin/sh\n", { mode: 0o755 });
      fs.writeFileSync(path.join(dir, "bin/node"), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
      expect(spawnSync("tar", ["-czf", "release.tar.gz", "bin", "LICENSE"], { cwd: dir }).status).toBe(0);
      const digest = createHash("sha256").update(fs.readFileSync(path.join(dir, "release.tar.gz"))).digest("hex");
      const pinned = installer.replace(/^digest=[a-f0-9]{64}$/mu, `digest=${digest}`);
      expect(run(installer)).toEqual(["", ""]);
      const launch = runScript(stepNamed(read(ARMY_WORKFLOWS[0].file), "Fetch the pinned Linux Node release"));
      const prefetch = (source: string) => {
        // Exercise the real asynchronous extraction with a local archive.
        const script = portableSha256 + 'curl() { cp "$PWD/release.tar.gz" "$work/release.tar.gz"; }\n'
          + source + '\nwait\ncat "$GITHUB_OUTPUT"';
        const result = spawnSync("bash", ["-c", script], {
          cwd: dir, env: { ...env, RUNNER_TEMP: dir, GITHUB_OUTPUT: path.join(dir, "prefetch") }, encoding: "utf8",
        });
        expect(result.status, result.stderr).toBe(0);
        return result.stdout.trim().split("directory=").at(-1)!.trim();
      };
      expect(fs.existsSync(path.join(prefetch(launch), "runtime"))).toBe(false);
      env.NODE_RELEASE = prefetch(launch.replace(/expected=[a-f0-9]{64}/u, `expected=${digest}`));
      expect(run(pinned, "0.0.0")).toEqual(["", ""]);
      expect(run(installer)).toEqual(["", ""]);
      const runtime = path.join(env.NODE_RELEASE, "runtime");
      fs.renameSync(runtime, path.join(env.NODE_RELEASE, "staging"));
      expect(run(pinned)).toEqual(["", ""]);
      fs.renameSync(path.join(env.NODE_RELEASE, "staging"), runtime);
      expect(run(pinned)).toEqual(["ready=true", path.join(runtime, "bin")]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("refuses a corrupted verifier and rolls back a partial install before checkout", () => {
    const source = read(".github/workflows/e2e-army-critical.yml");
    const install = runScript(stepNamed(source, "Check the producer, run and verifier digest"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "army-verify-"));
    const workspace = path.join(dir, "workspace");
    const artifact = path.join(dir, "army-batch", "army-verifier-1", "verifier.tar.zst");
    try {
      fs.mkdirSync(workspace);
      fs.mkdirSync(path.dirname(artifact), { recursive: true });
      fs.writeFileSync(artifact, "test bytes");
      const hash = createHash("sha256").update(fs.readFileSync(artifact)).digest("hex");
      const receipt = `781/1/${"a".repeat(40)}/Linux/X64/${hash}`;
      const env = {
        NODE_ENV: "test" as const, PATH: process.env.PATH, GITHUB_RUN_ID: "781", GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: "a".repeat(40), RUNNER_OS: "Linux", RUNNER_ARCH: "X64", GITHUB_WORKSPACE: workspace,
        RUNNER_TEMP: dir, GITHUB_PATH: path.join(dir, "path"), GITHUB_OUTPUT: path.join(dir, "output"),
      };
      const run = (prefix: string, value: string) => spawnSync("bash", ["-c", portableSha256 + prefix + "\n" + install],
        { cwd: workspace, encoding: "utf8", env: { ...env, RECEIPT: value } });
      for (const bad of [receipt.replace("781/1", "781/2"), receipt.replace("Linux", "macOS"), receipt + "0"]) {
        expect(run("tar() { exit 83; }", bad).status).toBe(0);
      }
      const foreign = path.join(dir, "army-batch", "army-critical-shard-1-evidence", "verifier.tar.zst");
      fs.mkdirSync(path.dirname(foreign));
      fs.renameSync(artifact, foreign);
      expect(run("tar() { exit 83; }", receipt).status).toBe(0);
      fs.copyFileSync(foreign, artifact);
      expect(run("tar() { exit 83; }", receipt).status).toBe(83);
      const fake = `tar() {
        mkdir -p "$tmp"/{scripts/tester-army,e2e,.github/actions/aggregate-calc-v3,bin}
        touch "$tmp"/{scripts/tester-army/aggregate-shards.ts,.github/actions/aggregate-calc-v3/action.yml,package.json}
        printf '26.12.1\\n' > "$tmp/.nvmrc"
        printf '#!/bin/sh\\necho 26.12.1\\n' > "$tmp/bin/node"
        chmod +x "$tmp/bin/node"
      }`;
      const interrupted = run(fake + '\nmv() { if [[ "$1" == */e2e ]]; then return 84; fi; command mv "$@"; }', receipt);
      expect(interrupted.status, interrupted.stderr).toBe(84);
      expect(fs.readdirSync(workspace)).toEqual([]);
      expect(fs.existsSync(env.GITHUB_OUTPUT)).toBe(false);
      expect(fs.existsSync(env.GITHUB_PATH)).toBe(false);
      const success = run(fake, receipt);
      expect(success.status, success.stderr).toBe(0);
      expect(fs.readFileSync(env.GITHUB_OUTPUT, "utf8")).toBe("ready=true\n");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reserves the six protected check names for qualifying revisions and runs verify:fast in draft", () => {
    const drafts = read(".github/workflows/pr-draft.yml");
    expect(drafts).toContain("if: github.event.pull_request.draft == true");
    expect(drafts).toContain("run: npm run verify:fast -- --base HEAD^1");
    for (const [file, names] of Object.entries({
      "quality-gate": ["quality-gate"], "e2e-rls-matrix": ["rls-matrix"], "e2e-army-smoke": ["smoke"],
      "e2e-army-critical": ["army-critical-independent", "army-takeoff", "calc-pr-result"],
    })) {
      const flow = read(`.github/workflows/${file}.yml`);
      expect(flow).toContain("types: [opened, synchronize, reopened, ready_for_review, converted_to_draft]");
      const jobs = workflowJobs(flow);
      for (const id of names) {
        const job = jobs[id];
        const expected = ({ "calc-pr-result": "army-calc-v3", "army-critical-independent": "army-critical" } as Record<string, string>)[id] ?? id;
        const expression = /^ {4}name: \$\{\{ (.+) \}\}$/mu.exec(job)?.[1];
        expect(expression).toBeDefined();
        for (const draft of [true, false]) {
          const github = { event_name: "pull_request", event: { pull_request: { draft } } };
          const needs = { "army-select": { outputs: { needs_calc_receipt: "false" } } };
          const name = vm.runInNewContext(expression!, { github, needs });
          expect(name === expected).toBe(!draft);
        }
        expect(job).toMatch(/^ {4}if: .*github\.event\.pull_request\.draft != true/mu);
      }
    }
  });

  it("waits for Calc exactly when the Critical plan delegates journeys, including on failed or skipped shards", () => {
    const jobs = workflowJobs(read(".github/workflows/e2e-army-critical.yml"));
    expect(jobs["army-select"]).toContain("needs_calc_receipt: ${{ steps.share.outputs.needs_calc_receipt }}");
    const standalone = jobs["army-critical-independent"], shared = jobs["army-critical-shared"];
    expect(standalone).toContain("steps: &critical-aggregate-steps");
    expect(shared).toContain("steps: *critical-aggregate-steps");
    expect(standalone).toContain("needs: [army-select, army-critical-shard, army-critical-pr-shard, army-critical-pr-first, proof]");
    expect(shared).toContain("needs: [army-select, army-critical-shard, army-critical-pr-shard, army-critical-pr-first, calc-pr-result, proof]");
    for (const draft of [true, false]) for (const receipt of ["true", "false", ""]) {
      const context = { github: { event: { pull_request: { draft } } }, needs: { proof: { outputs: { prepare: "true" } }, "army-select": { outputs: { needs_calc_receipt: receipt } } },
        cancelled: () => false };
      for (const [job, delegated] of [[standalone, false], [shared, true]] as const) {
        const evaluate = (key: string) => {
          const expression = new RegExp(`^    ${key}: \\$\\{\\{ (.+) \\}\\}$`, "mu").exec(job)![1];
          return vm.runInNewContext(expression.replaceAll("needs.army-select", 'needs["army-select"]'), context);
        };
        const qualifies = !draft && (receipt === "true") === delegated;
        expect(evaluate("name") === "army-critical").toBe(qualifies);
        expect(evaluate("if")).toBe((receipt === "true") === delegated);
        expect(evaluate("name") === "Brouillon · army-critical").toBe(draft && (receipt === "true") === delegated);
      }
    }
  });

  it("checks the background Chromium install before Calc leaves the shared journey loop", () => {
    const runner = read("scripts/run-tester-army-ci.ts");
    const calc = runner.slice(runner.indexOf('if (suite === "calc-v3") {', runner.indexOf("async function runOwnedApplication(")),
      runner.indexOf("await runCalcV3Campaign("));
    expect(calc).toContain("if (browserInstallDirectory) await awaitBrowserInstall(");
  });

  it("starts and releases a separate native database in each PR journey job", () => {
    for (const [file, jobName] of [
      ["e2e-army-critical.yml", "army-critical-shard"],
      ["e2e-army-critical.yml", "army-takeoff-shard"],
      ["e2e-army-calc-v3.yml", "army-calc-v3-group"],
    ]) {
      const job = workflowJobs(read(".github/workflows/" + file))[jobName];
      const chromium = stepNamed(job, "Install TesterArmy Chromium");
      expect(chromium).toContain("nohup");
      expect(chromium).toContain('mv "$1/exit-code.tmp" "$1/exit-code"');
      if (jobName === "army-calc-v3-group") {
        const cache = stepNamed(job, "Restore Playwright Chromium");
        expect(job.indexOf(cache)).toBeGreaterThan(job.indexOf("prepare-runner-db.ts start"));
        expect(job.indexOf(chromium)).toBeGreaterThan(job.indexOf(cache));
        expect(job.indexOf(chromium)).toBeLessThan(job.indexOf("uses: ./.github/actions/restore-army-pr-build"));
      } else {
        expect(job.indexOf(chromium)).toBeLessThan(job.indexOf("Restore Supabase native stack cache"));
      }
      const prepare = stepNamed(job, "Preinitialize this runner's private database");
      expect(prepare).toContain("if: github.event_name == 'pull_request'");
      expect(prepare).toContain("ARMY_DATABASE_CHECKS_DELEGATED_TO: rls-matrix");
      expect(prepare).toContain("mkdir -m 700");
      expect(prepare).toContain("scripts/tester-army/prepare-runner-db.ts start");
      const journeys = workflowSteps(job).find(step => step.includes("id: journeys"));
      expect(journeys).toContain("ARMY_DATABASE_CHECKS_DELEGATED_TO:");
      expect(journeys).toContain("'rls-matrix'");
      const restore = job.indexOf("uses: ./.github/actions/restore-army-pr-build");
      expect(job.indexOf(prepare)).toBeLessThan(restore);
      expect(journeys).toContain("ARMY_BROWSER_INSTALL_DIR: ${{ runner.temp }}/army-browser-install");
      if (jobName !== "army-calc-v3-group") {
        const assignment = stepNamed(job, "Read this slot's shard from the verified selector attempt");
        expect(job.indexOf(prepare)).toBeLessThan(job.indexOf("Wait for the successful PR selector"));
        expect(job.indexOf(assignment)).toBeLessThan(restore);
        expect(workflowSteps(job).find(value => value.includes("id: pr_build"))).toContain("steps.first.outputs.run == 'true'");
      }
      const cleanup = stepNamed(job, "Release this runner's private database");
      expect(cleanup).toContain("if: always() && steps.db_prepare.outcome == 'success'");
      expect(cleanup).toContain("scripts/tester-army/prepare-runner-db.ts cleanup");
      expect(job.indexOf(cleanup)).toBeGreaterThan(job.indexOf("id: journeys"));
    }
  });

  it("pins every third-party action to an immutable commit", () => {
    const workflowFiles = fs.readdirSync(path.join(root, ".github/workflows"))
      .filter((name) => /\.ya?ml$/u.test(name)).map((name) => `.github/workflows/${name}`);
    const localActions = fs.readdirSync(path.join(root, ".github/actions"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map((entry) => `.github/actions/${entry.name}`);
    const actionLines = [...workflowFiles, ...localActions.map((action) => `${action}/action.yml`)]
      .flatMap((file) => read(file).split(/\r?\n/u).filter((line) => line.includes("uses:")));

    expect(actionLines.length).toBeGreaterThan(0);
    // A sub-action (actions/cache/restore) is pinned by its repository commit.
    for (const line of actionLines) {
      // A repository-relative reusable workflow runs from the caller's exact commit.
      if (["e2e-army-calc-v3", "ci-pr-qualification"].some(file => line.trim() === `uses: ./.github/workflows/${file}.yml`) || localActions.some((action) => line.trim() === `uses: ./${action}`)) continue;
      expect(line).toMatch(/uses:\s+[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[a-f0-9]{40}(?:\s+#\s+v\d[^\s]*)?$/u);
    }
  });

  it("keeps the existing quality check fail-closed and production-aware", () => {
    const workflow = read(".github/workflows/quality-gate.yml");

    expect(workflow).toContain("permissions:\n  contents: read");
    expect(workflow).toContain("github.ref || github.run_id");
    expect(workflow).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    );
    // The first step of its job after the install: it has no condition to lose. The other checks are found in
    // their job, with their condition, and executed below.
    expect(workflowSteps(workflowJobs(workflow).build).filter((step) => /^\s+run: npm run verify:production\s*$/mu.test(step)))
      .toHaveLength(1);
    expect(workflow).not.toContain("continue-on-error");
  });

  // A browser cannot observe its parent CI's verdict or the local gate's
  // command selection. Execute the actual workflow shell and package chain;
  // only the child npm commands are controlled, without running other suites.
  const qualityJobs = ["static", "typecheck", "tests", "node-tests", "build"];
  it.each([
    { event: "pull_request", job: "static", status: "skipped" },
    { event: "pull_request", job: "typecheck", status: "skipped" },
    { event: "pull_request", job: "tests", status: "skipped" },
    { event: "pull_request", job: "node-tests", status: "skipped" },
    { event: "pull_request", job: "build", status: "skipped" },
    { event: "push", job: "static", status: "skipped" },
    { event: "push", job: "tests", status: "skipped" },
    { event: "push", job: "build", status: "skipped" },
    { event: "workflow_dispatch", job: "build", status: "skipped" },
    ...qualityJobs.flatMap((job) =>
      ["failure", "cancelled", "", "unknown"].map((status) => ({ event: "pull_request", job, status }))
    ),
  ])("refuses $job=$status in the quality aggregate for $event", ({ event, job, status }) => {
    let script = runScript(stepNamed(read(".github/workflows/quality-gate.yml"), "Aggregate results"));
    for (const name of qualityJobs) {
      script = script.replaceAll(`\${{ needs.${name}.result }}`, name === job ? status : "success");
    }
    const result = spawnSync("bash", ["-c", script], {
      encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", GITHUB_EVENT_NAME: event },
    });
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1);
    expect(result.stdout).not.toContain("Quality Gate au vert.");
  });

  // Every check of the local gate, whatever order or lane the gate runs it in.
  const QUALITY_COMMANDS = [
    "supabase:migrations:git-guard", "audit:dependencies", "audit:signatures", "check:repository-hygiene",
    "check:database-types", "check:architecture", "check:conventions", "validate-openapi", "typecheck", "check:database-queries", "lint",
    "check:army-recipes", "test:ci:node", "test:ci:jsdom", "test:critical-coverage",
  ];

  /** Runs the gate with an npm stub that records commands and can fail two of them with distinct exit codes. */
  function runGate(gate: { shell: string } | { node: string[] }, fail: string, secondFailure = "") {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "quality-gate-commands-"));
    try {
      const executable = path.join(directory, "npm");
      const log = path.join(directory, "commands.log");
      fs.writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$COMMAND_LOG"\nif [ "$1" = run ] && [ "$2" = "$FAIL_COMMAND" ]; then exit 31; fi\nif [ "$1" = run ] && [ "$2" = "$SECOND_FAIL_COMMAND" ]; then exit 33; fi\n');
      fs.chmodSync(executable, 0o755);
      fs.writeFileSync(log, "");
      const options = {
        cwd: directory, encoding: "utf8" as const, env: {
          NODE_ENV: "test" as const,
          PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`,
          COMMAND_LOG: log, FAIL_COMMAND: fail, SECOND_FAIL_COMMAND: secondFailure,
        },
      };
      const result = "shell" in gate ? spawnSync("bash", ["-c", gate.shell], options) : spawnSync(process.execPath, gate.node, options);
      return { result, calls: fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }

  it.each([
    { command: "check:repository-hygiene", job: "static" },
    { command: "audit:dependencies", job: "static" },
    { command: "audit:signatures", job: "static" },
    { command: "check:architecture", job: "static" },
    { command: "check:conventions", job: "static" },
    { command: "check:database-queries", job: "typecheck" },
    { command: "check:army-recipes", job: "static" },
    { command: "test:critical-coverage", job: "tests" },
  ])("runs $command and propagates its child failure in the CI gate", ({ command, job }) => {
    const jobs = workflowJobs(read(".github/workflows/quality-gate.yml"));
    const step = workflowSteps(jobs[job]).find((candidate) =>
      new RegExp(`^\\s+run: npm run ${command}\\s*$`, "mu").test(candidate)
    );
    expect(step, `${job} must run the real ${command} command`).toBeDefined();
    const condition = command === "test:critical-coverage"
      ? /^\s+if: \$\{\{ !cancelled\(\) && steps\.jsdom_proof\.outputs\.reused != 'true' \}\}$/mu
      : /^\s+if: \$\{\{ !cancelled\(\) \}\}$/mu;
    expect(step).toMatch(condition);
    const ciCommand = /^\s+run: (.+)$/mu.exec(step!)?.[1];
    expect(ciCommand).toBeDefined();
    for (const fail of ["", command]) {
      const { result, calls } = runGate({ shell: ciCommand! }, fail);
      expect(calls, `${command} must execute exactly once`).toEqual([`run ${command}`]);
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(fail ? 31 : 0);
    }
  });

  // The local gate (verify:pr) runs its checks in parallel lanes. What a
  // parallel gate can get wrong and a browser cannot see: a check dropped from
  // every lane, a check run twice, a red check hidden by the lanes that end
  // after it, and a red check that keeps the other checks from reporting.
  const localGate = (load?: number) => {
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["verify:pr"]).toBe("npm run check:quality --");
    expect(scripts["check:quality"]).toBe("node scripts/check-quality.mjs");
    const workstation = `import os from "node:os";
      import { syncBuiltinESMExports } from "node:module";
      os.availableParallelism = () => 18;
      os.totalmem = () => 64 * 1024 ** 3;
      os.loadavg = () => [${load}, 0, 0];
      syncBuiltinESMExports();`;
    const flags = load === undefined ? [] : ["--import", `data:text/javascript,${encodeURIComponent(workstation)}`];
    return { node: [...flags, path.join(process.cwd(), "scripts", "check-quality.mjs")] };
  };
  const everyCheckOnce = QUALITY_COMMANDS.map((command) => `run ${command}`).sort();

  function localChecks(calls: string[]) {
    return calls.map((call) => call === "run lint -- --concurrency 4" ? "run lint" : call).sort();
  }

  it("runs every check of the local gate exactly once and passes when all pass", () => {
    const { result, calls } = runGate(localGate(), "");
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    expect(localChecks(calls)).toEqual(everyCheckOnce);
  });

  it.skipIf(process.platform === "win32").each([{ load: 2, parallelLint: true }, { load: 29, parallelLint: false }])(
    "runs every check with the expected CPU budget at workstation load $load",
    ({ load, parallelLint }) => {
      const { result, calls } = runGate(localGate(load), "");
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      expect(localChecks(calls)).toEqual(everyCheckOnce);
      expect(calls.includes("run lint -- --concurrency 4")).toBe(parallelLint);
    }
  );

  it.each(QUALITY_COMMANDS)("fails the local gate with the exit code of a red %s, names it and still runs every other check", (command) => {
    const { result, calls } = runGate(localGate(), command);
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(31);
    expect(`${result.stdout}${result.stderr}`).toContain(`échec : ${command} (code 31)`);
    // One pass shows every problem: no check is skipped or repeated because another one is red.
    expect(localChecks(calls)).toEqual(everyCheckOnce);
  });

  it("returns the lint exit code when lint and recipes both fail", () => {
    const { result, calls } = runGate(localGate(), "lint", "check:army-recipes");
    expect(result.status, result.stdout + result.stderr).toBe(31);
    expect(result.stdout).toContain("échec : lint (code 31)");
    expect(result.stdout).toContain("échec : check:army-recipes (code 33)");
    expect(localChecks(calls)).toEqual(everyCheckOnce);
  });

  it("runs the offline RMO admission check with the platform interpreter and refuses its absence", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "quality-gate-python-"));
    try {
      const pythonCommand = process.platform === "win32" ? "python" : "python3";
      const probe = spawnSync(pythonCommand, ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" });
      expect(probe.status, `${probe.stdout}${probe.stderr}`).toBe(0);
      // Windows needs the real installation beside python.exe (DLLs and stdlib),
      // and a file symlink can require privileges. POSIX keeps a single-command PATH.
      const presentPath = process.platform === "win32" ? path.dirname(probe.stdout.trim()) : directory;
      if (process.platform !== "win32") fs.symlinkSync(probe.stdout.trim(), path.join(directory, pythonCommand));
      const run = (interpreterPath: string) => spawnSync(process.execPath, ["scripts/tester-army/check-cctp-rmo.mjs"], {
        cwd: root, encoding: "utf8", timeout: 25_000,
        env: { NODE_ENV: "test", PATH: interpreterPath, SystemRoot: process.env.SystemRoot },
      });
      const present = run(presentPath);
      expect(present.status, `${present.stdout}${present.stderr}`).toBe(0);
      expect(JSON.parse(present.stdout)).toMatchObject({ passed: 12, total: 12 });
      if (process.platform !== "win32") fs.unlinkSync(path.join(directory, pythonCommand));
      const absent = run(directory);
      expect(absent.status, `${absent.stdout}${absent.stderr}`).not.toBe(0);
      expect(absent.stdout).not.toContain('"passed":12');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  // The audited host guard remains; the business runner now owns an ephemeral
  // native stack. Neither a PR nor a nightly run receives shared credentials.
  it("runs Army business workflows only with their isolated native stack", () => {
    for (const { file, runStep, command } of ARMY_WORKFLOWS) {
      const workflow = read(file);
      // One secret only, the key of the decision filter, in the job that selects the journeys of a pull
      // request: no job that starts a stack or runs a journey receives a secret.
      const secrets = workflow.split("\n").filter((line) => line.includes("secrets."));
      if (file === ".github/workflows/e2e-army-critical.yml") {
        expect(secrets.map((line) => line.trim())).toEqual([
          "ARMY_DECISION_KEY_SET: ${{ secrets.ARMY_DECISION_FILTER_API_KEY != '' }}",
          "ARMY_DECISION_FILTER_API_KEY: ${{ secrets.ARMY_DECISION_FILTER_API_KEY }}",
        ]);
        const selection = workflow.slice(workflow.indexOf("\n  army-select:"), workflow.indexOf("\n  army-critical-shard:"));
        expect(selection.split("secrets.").length - 1).toBe(2);
        // Review: the dependencies (and the key after them) only when the model is really asked: a change to the
        // shared core, the lockfile included, never installs the pull request's dependency tree beside the key.
        expect(stepNamed(workflow, "Install dependencies for the decision filter")).toContain("steps.select.outputs.decision == 'ask'");
        // The checkout, an install and the model (6 min) fit with room for the narrowing step.
        expect(Number(/timeout-minutes: (\d+)/u.exec(selection)?.[1])).toBeGreaterThanOrEqual(18);
      } else expect(secrets, file).toEqual([]);
      expect(workflow, file).not.toContain("environment: e2e-staging");
      expect(workflow, file).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
      expect(workflow, file).not.toContain("pull_request_target");
      expect(stepNamed(workflow, runStep), file).toContain(command);
      // The browser comes from the pinned package alone. --with-deps adds an apt
      // run that only brought font packages to the hosted image: on 2026-11-11
      // its mirror stopped resolving and every Army job failed before a journey.
      expect(workflow, file).toContain("npx @e2e-dev/web install chromium");
      expect(workflow, file).not.toMatch(/install chromium[^\n]*--with-deps/u);
      expect(workflow, file).toContain("steps.journeys.outputs.evidence");
      expect(workflow, file).toContain("if-no-files-found: error");
      // No step that runs a stack or a journey may fail unseen. The decision filter steps may:
      // their failure keeps the selection by impact, which runs more journeys, never fewer. So may the download
      // of the run's prebuilt application (one per sharded job): without it the job builds its own, as before. So may
      // the upload of a carry-over ledger: without it the next push of the pull request carries nothing over.
      const tolerated = workflowSteps(workflow).filter((step) => /^ {8}continue-on-error:/mu.test(step));
      // One job may fail without failing the run: the one that builds the application once. Its shards then build
      // their own, as before, and its last step says so as a warning (src/test/army-prebuilt-build.test.ts).
      const tolerantJobs = workflow.split(/^ {2}(?=[A-Za-z0-9_-]+:\s*$)/mu)
        .filter((job) => /^ {4}continue-on-error:/mu.test(job)).map((job) => job.split(":")[0]);
      expect(tolerantJobs, file).toEqual([{
        ".github/workflows/e2e-army-critical.yml": "army-build",
        ".github/workflows/e2e-army-calc-v3.yml": "army-calc-v3-build",
        ".github/workflows/e2e-army-full.yml": "army-full-build",
      }[file]]);
      expect(tolerated.map((step) => /^\s+id: (\w+)$/mu.exec(step)?.[1]), file)
        .toEqual(file === ".github/workflows/e2e-army-critical.yml"
          ? ["verifier_download", "verifier", "verifier_pack", "verifier_upload", "decision_cache", "decision_install", "decision", "narrow", "db_prepare", "prebuilt", "pr_build", "db_prepare", "prebuilt", "pr_build", "ledger_upload", "ledger_upload"]
          : file.includes("calc-v3") ? ["db_prepare", "prebuilt", "pr_build"] : ["prebuilt"]);
      for (const step of tolerated.filter((value) => /^\s+id: ledger_upload$/mu.test(value))) {
        expect(step, file).toContain("uses: actions/upload-artifact@");
        expect(step, file).toMatch(/\n {10}name: army-(?:critical|takeoff)-ledger\n/u);
      }
      for (const step of tolerated.filter((value) => /^\s+id: prebuilt$/mu.test(value))) {
        expect(step, file).toContain("uses: actions/download-artifact@");
        expect(step, file).toContain(`\n          name: ${file.includes("calc-v3") ? "army-calc-v3-prebuilt-build" : "army-prebuilt-build"}\n`);
      }
      expectInstallStepsToHaveNoSecrets(workflow);
    }
  });

  // A rerun uploads its evidence under the name the attempt before it used, and
  // the job that aggregates downloads one of the two by name. On 11/11/2026
  // (run 42942966412) a calc-v3 group passed on its rerun and the check stayed
  // red: it had downloaded the failed attempt's evidence. `overwrite` deletes
  // the earlier artifact first, so a name designates one artifact.
  it("replaces the artifact of an earlier attempt when a job is rerun", () => {
    for (const file of [...ARMY_WORKFLOWS.map((entry) => entry.file), `${calcAction}/action.yml`]) {
      const uploads = workflowSteps(read(file)).filter((step) => step.includes("actions/upload-artifact@"));
      expect(uploads.length, file).toBeGreaterThan(0);
      for (const step of uploads) expect(step, file).toMatch(/^\s+overwrite: true$/mu);
    }
  });

  it("starts every job of an Army business workflow with the same target guard", () => {
    const guards = new Set<string>();
    let jobs = 0;
    for (const { file } of ARMY_WORKFLOWS) {
      const definitions = workflowJobs(read(file));
      for (const [id, job] of Object.entries(definitions)) {
        if (file.endsWith("e2e-army-critical.yml") && id === "proof") {
          expect(job).toContain("uses: ./.github/workflows/ci-pr-qualification.yml");
          expect(job).not.toContain("steps:");
          continue;
        }
        if (file.endsWith("e2e-army-critical.yml") && id === "calc-pr") {
          expect(job).toContain("uses: ./.github/workflows/e2e-army-calc-v3.yml");
          expect(job).not.toContain("steps:");
          continue;
        }
        jobs += 1;
        const alias = /^ {4}steps: \*([\w-]+)$/mu.exec(job)?.[1];
        const steps = alias ? Object.values(definitions).find((definition) => definition.includes(`\n    steps: &${alias}\n`)) : job;
        const first = workflowSteps(steps ?? "")[0] ?? "";
        expect(first, `${file} job ${id}`).toMatch(/^\s+id: target_guard$/mu);
        expect(first, `${file} job ${id}`).toContain("NEXT_PUBLIC_SUPABASE_URL: http://127.0.0.1:54321");
        guards.add(runScript(first));
      }
    }
    expect(jobs).toBeGreaterThan(ARMY_WORKFLOWS.length);
    expect([...guards]).toEqual([armyTargetGuardScript()]);
  });

  // A `${{ }}` expression is pasted into the script text before the shell runs
  // it: a dispatch input (grep pattern, phase), a selector output listing a pull
  // request's file names, or a matrix value can then inject shell code. These
  // values reach a script only through `env:` and quoted expansion; only a
  // needed job's result, a fixed word, stays inline.
  it("never interpolates workflow inputs, step outputs or event text into a shell script", () => {
    const workflowDirectory = path.join(root, ".github", "workflows");
    const offenders: string[] = [];
    for (const name of fs.readdirSync(workflowDirectory).filter((entry) => /\.ya?ml$/u.test(entry)).sort()) {
      for (const { line, script } of runValues(read(`.github/workflows/${name}`))) {
        for (const expression of shellInterpolations(script)) offenders.push(`${name}:${line}: ${expression}`);
      }
    }
    for (const { line, script } of runValues(read(`${calcAction}/action.yml`))) {
      for (const expression of shellInterpolations(script)) offenders.push(`${calcAction}:${line}: ${expression}`);
    }
    expect(offenders).toEqual([]);
  });

  it("finds every expression of a shell script, braces inside it and unclosed ones included", () => {
    const needed = '[[ "${{ needs.army-critical.result }}" == success ]]';
    expect(shellInterpolations(needed)).toEqual([]);
    expect(shellInterpolations(`node x \${{ format('{0}', inputs.grep) }} && ${needed}`)).toHaveLength(1);
    expect(shellInterpolations("echo ${{ toJSON(github.event.pull_request.title) }}")).toHaveLength(1);
    expect(shellInterpolations("echo ${{ needs.a.result || inputs.phase }}")).toHaveLength(1);
    expect(shellInterpolations('echo "${{ needs.a.result }}${{ inputs.phase }}"')).toHaveLength(1);
    // The workflow parser still expands an expression the scan cannot close.
    expect(shellInterpolations("echo ${{ inputs.phase")).toHaveLength(1);
  });

  // Parallel jobs (docs/testing/tester-army-ci.md, "Jobs parallèles"): a
  // sharded suite is green only through its aggregate job. Ways the wiring
  // could turn a partial run into a green check: the aggregate does not need
  // every job it vouches for, runs only on success (a failed shard then shows
  // a skipped, not a red, check) or after a cancellation, hands the aggregator
  // other job results than its own, reads another suite's artifacts or misses
  // a shard's; the matrix is not the plan job's output or stops at the first
  // red shard; or the aggregate check changes the name watchers read.
  it("checks every sharded Army suite in one stable aggregate job that needs every job it plans", async () => {
    const { AGGREGATE_JOBS } = await import("../../scripts/tester-army/aggregate-shards");
    const fullName = "${{ github.event_name == 'workflow_dispatch' && inputs.grep != '' && 'army-full (filtré --grep, non qualifiant)' || 'army-full' }}";
    const suites = [
      { suite: "critical", file: ".github/workflows/e2e-army-critical.yml", output: "critical_shards", aggregate: "army-critical-independent", name: "army-critical",
        unit: "army-critical-shard-${{ matrix.shard }}-evidence", pattern: "army-critical-shard-*-evidence", artifact: "army-critical-evidence" },
      { suite: "takeoff", file: ".github/workflows/e2e-army-critical.yml", output: "takeoff_shards", aggregate: "army-takeoff", name: "army-takeoff",
        unit: "army-takeoff-shard-${{ matrix.shard }}-evidence", pattern: "army-takeoff-shard-*-evidence", artifact: "army-takeoff-evidence" },
      { suite: "full", file: ".github/workflows/e2e-army-full.yml", output: "shards", aggregate: "army-full", name: fullName,
        unit: "army-full-shard-${{ matrix.shard }}-evidence", pattern: "army-full-*-evidence", artifact: "army-full-evidence" },
      { suite: "calc-v3", file: ".github/workflows/e2e-army-calc-v3.yml", output: "groups", aggregate: "army-calc-v3", name: "army-calc-v3",
        unit: "army-calc-v3-group-${{ matrix.group }}-evidence", pattern: "army-calc-v3-group-*-evidence", artifact: "army-calc-v3-evidence" },
    ] as const;
    // The job that builds the production application once per run (scripts/tester-army/army-build.ts).
    const builds: Record<string, string> = {
      ".github/workflows/e2e-army-critical.yml": "army-build",
      ".github/workflows/e2e-army-full.yml": "army-full-build",
      ".github/workflows/e2e-army-calc-v3.yml": "army-calc-v3-build",
    };
    for (const { suite, file, output, aggregate, name, unit, pattern, artifact } of suites) {
      const workflow = read(file);
      const jobs = workflowJobs(workflow);
      const { plan, units, development } = AGGREGATE_JOBS[suite];
      const needed = [plan, units, ...(development ? [development] : [])];
      const prUnits = suite === "critical" || suite === "takeoff" ? [`army-${suite}-pr-shard`, `army-${suite}-pr-first`] : [];
      // A workflow holds exactly the jobs of the suites it aggregates (critical and takeoff share one), and its build.
      const fileJobs = suites.filter((other) => other.file === file).flatMap((other) => {
        const jobsOf = AGGREGATE_JOBS[other.suite];
        return [jobsOf.plan, jobsOf.units, ...(jobsOf.development ? [jobsOf.development] : []), other.aggregate];
      });
      const extraUnits = file === ".github/workflows/e2e-army-critical.yml" ? ["proof", "army-pr-scope", "army-critical-pr-shard", "army-critical-pr-first", "army-takeoff-pr-shard", "army-takeoff-pr-first", "army-critical-shared", "calc-pr", "calc-pr-result"] : [];
      expect(Object.keys(jobs).sort(), file).toEqual([...new Set([...fileJobs, builds[file], ...extraUnits])].sort());

      // The matrix is the plan job's output, and a red shard never cancels the others. A unit also waits for the
      // run's build, whose failure never skips it: only the plan's result and output decide whether it runs.
      expect(jobs[units], file).toMatch(new RegExp(`^ {4}needs: \\[${plan}, ${builds[file]}\\]$`, "mu"));
      // Calc also accepts the PR caller's plan. Both activation paths are exercised below.
      if (suite === "calc-v3") expect(jobs[units], file).toContain("!cancelled() &&");
      else expect(jobs[units], file).toMatch(new RegExp(`^ {4}if: \\$\\{\\{ !cancelled\\(\\) && needs\\.${plan}\\.result == 'success'( && [^\\n]*)? \\}\\}$`, "mu"));
      expect(jobs[units], file).toMatch(/^ {6}fail-fast: false$/mu);
      const matrixSource = suite === "calc-v3" ? "needs.army-calc-v3-plan.outputs.groups || inputs.pr_groups" : `needs.${plan}.outputs.${output}`;
      expect(jobs[units], file).toContain(`: \${{ fromJSON(${matrixSource}) }}\n`);
      expect(jobs[units], file).toContain(`\n          name: ${unit}\n`);
      if (suite === "critical" || suite === "takeoff") {
        const pr = jobs[prUnits[0]];
        const mode = suite === "critical" ? "mode" : "full_only_mode";
        expect(pr).toContain("\n    needs: [army-select]\n");
        expect(pr).toContain(`if: \${{ !cancelled() && needs.army-select.result == 'success' && needs.army-select.outputs.${mode} != 'none' && needs.army-select.outputs.${suite}_remaining != '[]' && github.event_name == 'pull_request' }}`);
        expect(pr).toContain(`include: \${{ fromJSON(needs.army-select.outputs.${suite}_remaining) }}`);
        expect(pr).toContain(`\n    steps: *${suite}-shard-steps\n`);
        expect(pr).toContain("fail-fast: false");
        expect(pr).not.toContain("ARMY_SHARED_BUILD_AVAILABLE");
        const first = jobs[`army-${suite}-pr-first`];
        expect(first).toContain("needs: [army-pr-scope, proof]");
        expect(first).toContain(`needs.army-pr-scope.outputs.${suite} != 'none'`);
        expect(first).toContain("fail-fast: false");
        expect(first).toContain("include: ${{ fromJSON(needs.army-pr-scope.outputs." + suite + "_slots) }}");
        expect(first).toContain("ARMY_PREPARED_SLOT: ${{ matrix.shard }}");
        expect(jobs["army-pr-scope"]).toContain("scripts/tester-army/pr-first-shard.ts scope");
        expect(jobs[plan]).toContain("scripts/tester-army/pr-first-shard.ts publish");
        expect(first).toContain(`steps: *${suite}-shard-steps`);
        expect(jobs[units]).toContain("SELECTOR_ATTEMPT: ${{ steps.selector.outputs.attempt }}");
        expect(jobs[units]).toContain("env.ARMY_PREPARE_FIRST == '' || steps.first.outputs.run == 'true'");
        expect(jobs[aggregate]).toContain(`format(',army-${suite}-pr-first={0}', needs.army-${suite}-pr-first.result)`);
        expect(jobs[aggregate]).toContain("shard=$SHARDS_RESULT$FIRST_RESULT");
      }

      // The aggregate needs every job it vouches for and runs after their
      // failure, never after a cancelled run; its name is the stable check.
      const job = jobs[aggregate];
      const draftAware = suite === "critical" || suite === "takeoff";
      const expectedName = draftAware ? "${{ github.event.pull_request.draft && 'Brouillon · " + name + "' || '" + name + "' }}" : name;
      if (suite !== "critical") expect(job, file).toContain(`\n    name: ${expectedName}\n`);
      expect(job, file).toContain(`\n    needs: [${[...needed, ...prUnits, ...(draftAware ? ["proof"] : [])].join(", ")}]\n`);
      const condition = suite === "critical" ? "!cancelled() && (github.event.pull_request.draft != true || needs.proof.outputs.prepare == 'true') && needs.army-select.outputs.needs_calc_receipt != 'true'"
        : draftAware ? "!cancelled() && (github.event.pull_request.draft != true || needs.proof.outputs.prepare == 'true')"
        : suite === "calc-v3" ? "!cancelled() && !inputs.aggregate_in_caller" : "!cancelled()";
      expect(job, file).toContain(`\n    if: \${{ ${condition} }}\n`);
      // The Calc check executes the same composite in a PR and in a standalone campaign.
      const body = suite === "calc-v3" ? read(`${calcAction}/action.yml`) : job;
      const step = stepNamed(body, "Aggregate the");
      const results = [...step.matchAll(/^\s+([A-Z_]+_RESULT): \$\{\{ needs\.([a-z0-9-]+)\.result \}\}$/gmu)];
      const script = runValues(step).map((value) => value.script).join("\n");
      if (suite === "critical" || suite === "takeoff") {
        expect(results.map((match) => match[2]), file).toEqual([plan]);
        expect(step).toContain(`SHARDS_RESULT: \${{ github.event_name == 'pull_request' && needs.army-${suite}-pr-shard.result || needs.army-${suite}-shard.result }}`);
        expect(script).toContain(`army-${suite}-shard=$SHARDS_RESULT`);
      } else if (suite === "calc-v3") {
        expect(step).toContain("PLAN_RESULT: ${{ inputs.plan-result }}");
        expect(step).toContain("GROUPS_RESULT: ${{ inputs.group-result }}");
        expect(script).toContain('army-calc-v3-plan=$PLAN_RESULT,army-calc-v3-group=$GROUPS_RESULT');
      } else {
        expect(results.map((match) => match[2]).sort(), file).toEqual([...needed].sort());
      }
      expect(script, file).toContain(`scripts/tester-army/aggregate-shards.ts ${suite}`);
      for (const [, variable, need] of results) expect(script, file).toContain(`${need}=$${variable}`);
      expect(script, file).toContain('--revision "$GITHUB_SHA"');
      const upload = stepNamed(body, "Retain sanitized business evidence");
      expect(upload, file).toMatch(/^\s+if: always\(\) && steps\.aggregate\.outputs\.evidence != ''$/mu);
      expect(upload, file).toContain("path: ${{ steps.aggregate.outputs.evidence }}");
      expect(upload, file).toContain(artifact);

      // It downloads every unit's artifact and none of the aggregate's own.
      const download = draftAware ? `'{army-critical-selection,${pattern}}'` : pattern;
      expect(body, file).toContain(`pattern: ${download}\n`);
      if (draftAware) {
        const mode = suite === "critical" ? "mode" : "full_only_mode";
        expect(job).toContain(`ARMY_BATCH_ARTIFACTS: 'army-critical-selection,${pattern}'`);
        expect(stepNamed(job, "Download the selection and shard evidence")).toContain("steps.verifier.outputs.ready != 'true'");
        expect(step).toContain("INPUT_DIR: ${{ steps.verifier.outputs.ready == 'true' && 'army-batch' || 'army-aggregate' }}");
        expect(step).toContain("PLAN_DIR: ${{ steps.verifier.outputs.ready != 'true' && needs.army-select.outputs." + mode + " == 'none' && '.' || 'army-critical-selection' }}");
        expect(script).toContain('--plan "$RUNNER_TEMP/$INPUT_DIR/$PLAN_DIR/selection.json"');
        expect(script).toContain('--evidence "$RUNNER_TEMP/$INPUT_DIR"');
      }
      const glob = new RegExp(`^${pattern.replace(/\./gu, "\\.").replace("*", "[^/]+")}$`, "u");
      const units_ = ["1", "12"].map((value) => unit.replace(/\$\{\{ matrix\.[a-z]+ \}\}/u, value));
      if (development) {
        units_.push("army-full-development-evidence");
        expect(jobs[development], file).toContain("\n          name: army-full-development-evidence\n");
      }
      for (const name_ of units_) expect(glob.test(name_), `${file} ${name_}`).toBe(true);
      expect(glob.test(artifact), file).toBe(false);
      expect(workflow.split(`name: ${artifact}\n`).length - 1, file).toBeLessThanOrEqual(1);
    }
  });

  // calc-v3 groups (docs/testing/tester-army-ci.md, "Jobs parallèles"): each
  // group job runs the phases of its matrix entry on one stack. Ways the wiring
  // could drop phases while every job stays green: the job runs another list
  // than its matrix entry (or the whole campaign for a group), the aggregate is
  // not given the matrix the jobs were started from, or group jobs start for a
  // plan without groups.
  it("runs each calc-v3 group job on the phases of its matrix entry and hands the aggregate the same matrix", () => {
    const jobs = workflowJobs(read(".github/workflows/e2e-army-calc-v3.yml"));
    expect(jobs["army-calc-v3-plan"]).toContain("\n      phases: ${{ steps.plan.outputs.phases }}\n      groups: ${{ steps.plan.outputs.groups }}\n");
    const group = jobs["army-calc-v3-group"];
    expect(group).toContain("\n    name: army-calc-v3 group ${{ matrix.group }}/${{ matrix.total }}\n");
    const pr = workflowJobs(read(".github/workflows/e2e-army-critical.yml"));
    const scope = pr["army-pr-scope"];
    expect(scope).not.toContain("    needs:");
    expect(stepNamed(scope, "Checkout the pull request merge")).toContain("fetch-depth: 2");
    const localPlan = jobs["army-calc-v3-plan"];
    expect(localPlan).toContain("if: ${{ !(github.event_name == 'pull_request' && inputs.aggregate_in_caller && inputs.pr_groups != '') }}");
    const select = (job: string) => stepNamed(job, "Plan the calc-v3 phases");
    expect(select(scope)).toBe(select(localPlan).replace("${{ github.event_name == 'workflow_dispatch' && inputs.phase || 'nightly' }}", "nightly"));
    const retained = (job: string) => stepNamed(job, "Retain the phase selection").split("\n\n")[0].trim();
    expect(retained(scope)).toBe(retained(localPlan));
    expect(scope).toContain("calc_groups: ${{ steps.plan.outputs.groups }}");
    expect(scope).toContain("calc_phases: ${{ steps.plan.outputs.phases }}");
    expect(pr["calc-pr"]).toContain("needs: [proof, army-pr-scope]");
    expect(pr["calc-pr"]).toContain("needs.army-pr-scope.result == 'success' && needs.army-pr-scope.outputs.calc_groups != '' && needs.army-pr-scope.outputs.calc_phases != ''");
    expect(pr["calc-pr"]).toContain("needs.proof.outputs.source == ''");
    expect(pr["calc-pr"]).toContain("pr_groups: ${{ needs.army-pr-scope.outputs.calc_groups }}");
    const condition = /\n    if: \$\{\{ (.+) \}\}/u.exec(group)![1]
      .replaceAll("needs.army-calc-v3-plan", "plan");
    const enabled = (result: string, groups: string, prepared: string, event = "pull_request", caller = true, cancelled = false) =>
      vm.runInNewContext(condition, {
        github: { event_name: event }, inputs: { aggregate_in_caller: caller, pr_groups: prepared },
        plan: { result, outputs: { groups } }, cancelled: () => cancelled,
      });
    const planned = '[{"group":1,"total":1,"phases":"journeys"}]';
    expect(enabled("success", planned, "", "push", false)).toBe(true);
    expect(enabled("success", "[]", "", "push", false)).toBe(false);
    expect(enabled("skipped", "", planned)).toBe(true);
    expect(enabled("skipped", "", "[]")).toBe(false);
    expect(enabled("skipped", "", "")).toBe(false);
    expect(enabled("skipped", "", planned, "push")).toBe(false);
    expect(enabled("skipped", "", planned, "pull_request", false)).toBe(false);
    expect(enabled("skipped", "", planned, "pull_request", true, true)).toBe(false);
    expect(enabled("failure", planned, planned)).toBe(false);
    const step = stepNamed(group, "Run native database and TesterArmy calc-v3 phases");
    expect(step).toContain("\n          CALC_V3_PHASES: ${{ matrix.phases }}\n");

    // The step's own shell, with a `node` that records its arguments.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "calc-v3-group-step-"));
    try {
      const log = path.join(directory, "arguments.log");
      fs.writeFileSync(path.join(directory, "node"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$ARGUMENTS_LOG"\nexit "${NODE_EXIT:-0}"\n', { mode: 0o755 });
      const run = (phases: string, exit = "0") => {
        fs.writeFileSync(log, "");
        const result = spawnSync("bash", ["-c", runScript(step)], { cwd: directory, encoding: "utf8",
          env: { NODE_ENV: "test", PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`, ARGUMENTS_LOG: log, NODE_EXIT: exit, CALC_V3_PHASES: phases } });
        return { status: result.status, calls: fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
      };
      const runner = "--import tsx scripts/run-tester-army-ci.ts calc-v3";
      expect(run("journeys,resume,access")).toEqual({ status: 0, calls: [`${runner} --phase journeys,resume,access`] });
      expect(run("mobile")).toEqual({ status: 0, calls: [`${runner} --phase mobile`] });
      // Only the explicit complete campaign runs without a list.
      expect(run("all")).toEqual({ status: 0, calls: [runner] });
      // A red group is a red job: the runner's exit code is the step's.
      expect(run("journeys,resume", "1").status).toBe(1);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }

    const aggregate = stepNamed(read(`${calcAction}/action.yml`), "Aggregate the calc-v3 groups");
    expect(aggregate).toContain("PHASES_JSON: ${{ inputs.phases }}");
    expect(aggregate).toContain("GROUPS_JSON: ${{ inputs.groups }}");
    expect(runScript(aggregate)).toContain('--phases "$phases" --groups "$GROUPS_JSON"');
  });

  it("publishes the Calc check and shared receipt from the verifier on PRs and runs it once per campaign", () => {
    const workflow = read(".github/workflows/e2e-army-calc-v3.yml");
    const standalone = workflowJobs(workflow)["army-calc-v3"];
    const jobs = workflowJobs(read(".github/workflows/e2e-army-critical.yml"));
    const pr = jobs["calc-pr-result"];
    expect(jobs["calc-pr"]).toContain("aggregate_in_caller: true");
    expect(workflow).toMatch(/aggregate_in_caller:\s+description:[^\n]+\s+type: boolean\s+default: false/u);
    expect(standalone).toContain("!cancelled() && !inputs.aggregate_in_caller");
    expect(pr).toContain("needs: [calc-pr, proof, army-select, army-pr-scope]");
    const evaluate = (expression: string, groups: string, phases: string, plan = "success", call = "skipped") =>
      vm.runInNewContext(expression.replaceAll("needs.army-pr-scope", "scope").replaceAll("needs.calc-pr", "calc"), {
        github: { event_name: "pull_request", event: { pull_request: { draft: false } } },
        scope: { result: plan, outputs: { calc_groups: groups, calc_phases: phases } },
        needs: { proof: { outputs: { source: "" } } }, cancelled: () => false, calc: { result: call, outputs: { group_result: "success" } },
      });
    const check = (job: string, key = "if") => new RegExp(`^ +${key}: \\$\\{\\{ (.+) \\}\\}$`, "mu").exec(job)![1];
    const gate = check(stepNamed(pr, "Fail a rejected phase workflow"));
    const status = check(stepNamed(pr, "Verify the Calc groups"), "group-result");
    const start = check(jobs["calc-pr"]);
    expect(evaluate(start, "[]", "[]")).toBe(false);
    expect(evaluate(start, "[1]", '["journeys"]')).toBe(true);
    expect(evaluate(status, "[]", "[]")).toBe("skipped");
    expect(evaluate(status, "[1]", '["journeys"]', "success", "success")).toBe("success");
    expect(evaluate(gate, "[]", "[]")).toBe(false);
    expect(evaluate(gate, "[]", "[]", "failure")).toBe(true);
    expect(evaluate(gate, "[]", '["journeys"]')).toBe(true);
    expect(evaluate(gate, "", "")).toBe(true);
    expect(evaluate(gate, "[1]", '["journeys"]')).toBe(true);
    expect(evaluate(gate, "[]", "[]", "success", "failure")).toBe(true);
    expect(stepNamed(pr, "Fail a rejected phase workflow")).toContain("run: exit 1");
    for (const [input, output, source] of [
      ["phases", "phases", "army-calc-v3-plan.outputs.phases"], ["groups", "groups", "army-calc-v3-plan.outputs.groups"],
      ["plan-result", "plan_result", "army-calc-v3-plan.result"], ["group-result", "group_result", "army-calc-v3-group.result"],
    ]) {
      const value = source.endsWith(".result") ? `fromJSON(toJSON(jobs.${source.split(".")[0]})).result` : `jobs.${source}`;
      const declaration = workflow.split(`\n      ${output}:\n`)[1]?.split("\n");
      expect(declaration?.[1].trim()).toBe(`value: \${{ ${value} }}`);
      expect(stepNamed(standalone, "Verify the Calc groups")).toContain(`${input}: \${{ needs.${source} }}`);
      const origin = output === "group_result" ? "army-pr-scope.outputs.calc_groups == '[]' && needs.calc-pr.result || needs.calc-pr.outputs.group_result"
        : output === "plan_result" ? "army-pr-scope.result" : `army-pr-scope.outputs.calc_${output}`;
      expect(stepNamed(pr, "Verify the Calc groups")).toContain(`${input}: \${{ needs.${origin} }}`);
    }
    for (const job of [standalone, pr]) {
      expect(stepNamed(job, "Verify the Calc groups")).toContain(`id: aggregate\n        uses: ./${calcAction}`);
      expect(job).toContain("shared_receipt: ${{ steps.aggregate.outputs.shared_receipt }}");
    }
    expect(read(`${calcAction}/action.yml`)).toContain("value: ${{ steps.aggregate.outputs.shared_receipt }}");
    expect(jobs["army-critical-independent"]).not.toContain("ARMY_SHARED_RECEIPT:");
    expect(jobs["army-critical-shared"]).toContain("ARMY_SHARED_RECEIPT: ${{ needs.calc-pr-result.result == 'success' && needs.calc-pr-result.outputs.shared_receipt || '' }}");
  });

  it.skipIf(!canRunGuard && !process.env.CI)(
    "refuses every Supabase target except loopback or a distinct, well-formed staging host",
    () => {
      expect(canRunGuard, "bash >= 4 is required on CI").toBe(true);

      // The per-job check above verifies that every business job starts with this exact script.
      const script = armyTargetGuardScript();
      for (const scenario of GUARD_CASES) {
        const result = spawnSync("bash", ["-e", "-c", script], {
          encoding: "utf8",
          env: {
            NODE_ENV: process.env.NODE_ENV,
            PATH: process.env.PATH ?? "",
            NEXT_PUBLIC_SUPABASE_URL: scenario.url,
            E2E_STAGING_SUPABASE_HOST: scenario.staging ?? "",
            PRODUCTION_SUPABASE_HOST: scenario.production ?? "",
          },
        });
        expect(result.status, `${scenario.label}: ${result.stdout}${result.stderr}`)
          .toBe(scenario.accepted ? 0 : 1);
      }
    }
  );

  it("keeps Army business runs deterministic and authenticated evidence private", async () => {
    const config = read("e2e.config.ts");
    // Zero retries unless the CI launcher asks for one, which classifies a failure and never passes it:
    // src/test/army-retry-quarantine.test.ts loads the configuration and reads the result.
    expect(config).not.toMatch(/retries: \d/u);
    expect(read("e2e/army/local/calc-v3.config.ts")).toContain("retries: 0");
    expect(config).toContain('trace: critical || performance || coverage ? "off" : "on"');
    // The application a business campaign starts on its owned stack refuses to run workers, whatever the suite's
    // other options; read on the configuration the e2e CLI loads, not on its text.
    const applicationEnvironment = async (suite: string, supabaseUrl: string) => {
      vi.resetModules();
      vi.stubEnv("E2E_ARMY_SUITE", suite);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", supabaseUrl);
      try {
        const loaded = (await import("../../e2e.config")).default as unknown;
        const found: Array<Record<string, string>> = [];
        const visit = (value: unknown) => {
          if (!value || typeof value !== "object") return;
          if ("inheritEnv" in value && "env" in value) found.push((value as { env: Record<string, string> }).env);
          for (const child of Object.values(value)) visit(child);
        };
        visit(loaded);
        return found;
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    };
    const owned = await applicationEnvironment("critical", "http://127.0.0.1:54321");
    expect(owned.length).toBeGreaterThan(0);
    expect(owned.map((environment) => environment.E2E_ARMY_BLOCK_WORKERS)).toEqual(owned.map(() => "1"));
    expect(config).toContain("maxDuration:");
    const source = ts.createSourceFile(
      "run-tester-army-ci.ts", read("scripts/run-tester-army-ci.ts"), ts.ScriptTarget.Latest, true
    );
    const calls: ts.CallExpression[] = [];
    const candidates: ts.ConditionalExpression[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "runDatabase"
          && node.initializer && ts.isConditionalExpression(node.initializer)) candidates.push(node.initializer);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "runDatabase") calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].whenFalse.getText(source)).toBe("runLocalSupabaseCi");
    expect(candidates[0].whenTrue.getText(source)).toContain("withPreparedRunnerDatabase(options");
    expect(calls).toHaveLength(1);
    expect(ts.isAwaitExpression(calls[0].parent)).toBe(true);
    const options = calls[0].arguments[0];
    expect(options && ts.isObjectLiteralExpression(options)).toBe(true);
    const callbacks = options && ts.isObjectLiteralExpression(options)
      ? options.properties.filter((property) => ts.isShorthandPropertyAssignment(property) && property.name.text === "runApplication")
      : [];
    expect(callbacks).toHaveLength(1);
  });

  // The dedicated backup role cannot SET ROLE postgres as Supabase CLI does.
  // Keep the supply-chain and secret-scope guard when using pg_dump directly:
  // replacing the immutable image with a mutable tag must fail this check.
  // This ref guard applies to this workflow's execution; repository secrets
  // remain available to other workflows written by trusted collaborators.
  it("pins the backup client and runs this backup only on main", () => {
    const workflow = read(".github/workflows/supabase-backup.yml");

    expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
    expect(workflow).toMatch(/^\s+POSTGRES_IMAGE: postgres:[\w.-]+@sha256:[a-f0-9]{64}$/mu);
    expect(workflow).not.toContain("npm install -g supabase");
    expect(workflow).not.toMatch(
      /^\s{6}SUPABASE_DB_URL:.*secrets\.SUPABASE_DB_URL/mu
    );
    expect(workflow.indexOf("secrets.SUPABASE_DB_URL")).toBeGreaterThan(
      workflow.indexOf("Validate required secrets")
    );
    expect(workflow.indexOf("secrets.SUPABASE_DB_URL")).toBeGreaterThan(
      workflow.indexOf('docker pull "$POSTGRES_IMAGE"')
    );
  });

  // Browser E2E does not exercise the scheduled backup's shell pipeline.
  // Run that exact pipeline with synthetic pg_dump output, real encryption
  // and restoration, without contacting a database or starting Docker.
  it("encrypts a synthetic backup and restores its current dump format", () => {
    const workflow = read(".github/workflows/supabase-backup.yml");
    fs.mkdirSync(path.join(root, "outputs"), { recursive: true });
    const temporary = fs.mkdtempSync(path.join(root, "outputs", "backup-roundtrip-"));
    const workspace = path.join(temporary, "workspace");
    const runnerTemp = path.join(temporary, "runner");
    const bin = path.join(temporary, "bin");
    const privateKey = path.join(temporary, "private.pem");
    const publicCert = path.join(workspace, ".github", "backup-recipient.pem");
    const output = path.join(temporary, "github-output");
    try {
      fs.mkdirSync(path.dirname(publicCert), { recursive: true });
      fs.mkdirSync(runnerTemp);
      fs.mkdirSync(bin);
      fs.writeFileSync(output, "");
      fs.writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env python3
import os, sys
from pathlib import Path
args = sys.argv[1:]
assert args[:2] == ["run", "--rm"]
assert os.environ["PGSSLMODE"] == "verify-full"
assert os.environ["PGSSLROOTCERT"] == "/supabase-ca.crt"
mounts = [args[i + 1] for i, value in enumerate(args[:-1]) if value == "--volume"]
root = next(value[:-8] for value in mounts if value.endswith(":/backup"))
name = next(value.removeprefix("--file=/backup/") for value in args if value.startswith("--file=/backup/"))
assert name in ("database.dump", "roles.sql")
if "pg_dump" in args:
    assert {value for value in args if value.startswith("--schema=")} == {"--schema=public", "--schema=private", "--schema=auth", "--schema=storage"}
Path(root, name).write_bytes(b"synthetic private SQL marker\\n")

`, { mode: 0o700 });
      const run = (command: string, args: string[], env: Record<string, string | undefined> = {}, input?: Buffer) =>
        spawnSync(command, args, { cwd: temporary, env: { ...process.env, ...env }, input, timeout: 30_000 });
      const runStep = (name: string, env: Record<string, string | undefined>) =>
        run("bash", ["-e", "-c", runScript(stepNamed(workflow, name))], env);
      const common: Record<string, string | undefined> = {
        RUNNER_TEMP: runnerTemp,
        GITHUB_WORKSPACE: workspace,
        GITHUB_OUTPUT: output,
        SUPABASE_DB_URL: "postgresql://fixture:synthetic@fixture.invalid:5432/postgres",
        POSTGRES_IMAGE: /^\s+POSTGRES_IMAGE:\s*(\S+)$/mu.exec(workflow)?.[1],
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      };
      const key = run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
        "-subj", "/CN=backup-fixture", "-keyout", privateKey, "-out", publicCert]);
      expect(key.status, key.stderr.toString()).toBe(0);
      const certificate = fs.readFileSync(publicCert);
      fs.copyFileSync(publicCert, path.join(workspace, ".github", "supabase-ca.crt"));
      expect(runStep("Validate required secrets", { ...common, SUPABASE_DB_URL: "" }).status).not.toBe(0);
      expect(fs.existsSync(path.join(runnerTemp, "backup-plain"))).toBe(false);
      const required = runStep("Validate required secrets", common);
      expect(required.status, required.stderr.toString()).toBe(0);
      for (const invalid of [Buffer.from("invalid certificate"), Buffer.concat([certificate, fs.readFileSync(privateKey)])]) {
        fs.writeFileSync(publicCert, invalid);
        expect(runStep("Validate backup encryption certificate", common).status).not.toBe(0);
      }
      fs.writeFileSync(publicCert, certificate);
      const validated = runStep("Validate backup encryption certificate", common);
      expect(validated.status, validated.stderr.toString()).toBe(0);
      const dumped = runStep("Dump and encrypt database", common);
      expect(dumped.status, dumped.stderr.toString()).toBe(0);
      const archivePath = /^archive_path=(.+)$/mu.exec(fs.readFileSync(output, "utf8"))?.[1] ?? "";
      expect(path.dirname(archivePath)).toBe(path.join(runnerTemp, "backup-encrypted"));
      expect(archivePath).toMatch(/\.tar\.gz\.cms$/u);
      expect(fs.readFileSync(archivePath).includes("synthetic private SQL marker")).toBe(false);
      const decrypted = run("openssl", ["cms", "-decrypt", "-inform", "DER", "-in", archivePath,
        "-recip", publicCert, "-inkey", privateKey]);
      expect(decrypted.status, decrypted.stderr.toString()).toBe(0);
      const listing = run("tar", ["-tzf", "-"], {}, decrypted.stdout);
      expect(listing.status, listing.stderr.toString()).toBe(0);
      for (const name of ["database.dump", "roles.sql"]) {
        const entry = listing.stdout.toString().split("\n").find((item) => item.endsWith(`/${name}`));
        expect(entry, name).toBeDefined();
        const restored = run("tar", ["-xOzf", "-", entry ?? ""], {}, decrypted.stdout);
        expect(restored.status, restored.stderr.toString()).toBe(0);
        expect(restored.stdout.toString()).toBe("synthetic private SQL marker\n");
      }
      const cleaned = runStep("Remove plaintext dump", common);
      expect(cleaned.status, cleaned.stderr.toString()).toBe(0);
      expect(fs.existsSync(path.join(runnerTemp, "backup-plain"))).toBe(false);
      expect(fs.existsSync(archivePath)).toBe(true);
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  });

  it("does not let manual refs execute release credentials", () => {
    const workflow = read(".github/workflows/release-please.yml");

    expect(workflow).not.toMatch(/^\s{2}workflow_dispatch:/mu);
    expect(workflow).toContain('branches: ["main"]');
  });

  it("keeps every TesterArmy campaign guard on the path of the routes registered after it", () => {
    const grouped = new Map<string, RouteContinueSite[]>();
    for (const site of armyRouteContinueSites()) {
      grouped.set(site.key, [...(grouped.get(site.key) ?? []), site]);
    }

    const offenders = [...grouped]
      .filter(([key, sites]) => sites.length > (ARMY_ROUTE_GUARD_CONTINUES[key] ?? 0))
      .flatMap(([, sites]) => sites)
      .sort((a, b) => a.site.localeCompare(b.site, "en", { numeric: true }))
      .map(({ site, scope, pattern }) => `${site} (in ${scope}, route ${pattern})`);
    const staleGuards = Object.entries(ARMY_ROUTE_GUARD_CONTINUES)
      .filter(([key, count]) => (grouped.get(key)?.length ?? 0) < count)
      .map(([key]) => key);

    expect(
      { offenders, staleGuards },
      "@e2e-dev/web >=0.14 route.continue() skips older routes (campaign guards); " +
        "use route.fallback() in observers. Only the final allow decision of a guard " +
        "that is the oldest route for its requests may call continue() " +
        "(ARMY_ROUTE_GUARD_CONTINUES)."
    ).toEqual({ offenders: [], staleGuards: [] });
  });

  it("isolates shared CI caches to push-to-main saves and scopes PR Webpack caches away from main and forks", () => {
    const quality = read(".github/workflows/quality-gate.yml");
    const rls = read(".github/workflows/e2e-rls-matrix.yml");
    const smoke = read(".github/workflows/e2e-army-smoke.yml");
    const critical = read(".github/workflows/e2e-army-critical.yml");
    const calcV3 = read(".github/workflows/e2e-army-calc-v3.yml");

    // Shared caches (node_modules, compile caches, Playwright Chromium, Supabase stack, main Webpack)
    // must NEVER be saved outside a push to protected main.
    const mainOnlySaveSteps: Array<{ file: string; workflow: string; stepName: string }> = [
      { file: "quality-gate.yml", workflow: quality, stepName: "Save node_modules cache" },
      { file: "quality-gate.yml", workflow: quality, stepName: "Save signature audit receipt" },
      { file: "quality-gate.yml", workflow: quality, stepName: "Save jsdom compile cache" },
      { file: "quality-gate.yml", workflow: quality, stepName: "Save Node compile cache" },
      { file: "quality-gate.yml", workflow: quality, stepName: "Save production build cache\n" },
      { file: "quality-gate.yml", workflow: quality, stepName: "Save JS weight baseline" },
      { file: "e2e-rls-matrix.yml", workflow: rls, stepName: "Save Supabase native stack cache" },
      { file: "e2e-army-smoke.yml", workflow: smoke, stepName: "Save Playwright Chromium cache" },
    ];
    for (const { file, workflow, stepName } of mainOnlySaveSteps) {
      const step = stepNamed(workflow, stepName);
      expect(step, `${file} ${stepName}`).toContain("github.event_name == 'push' && github.ref == 'refs/heads/main'");
      expect(step, `${file} ${stepName}`).toContain("uses: actions/cache/save@");
    }

    // PR Turbopack build cache must use a PR-scoped key prefix and refuse fork PR writes.
    const buildInputs = stepNamed(quality, "Restore dependencies and the production compiler cache together");
    expect(buildInputs).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(buildInputs).toContain("steps.build_proof.outputs.reused != 'true'");
    expect(buildInputs).toContain("uses: ./.github/actions/restore-army-inputs");
    expect(buildInputs).toContain("modules: ${{ hashFiles('.nvmrc', '.npmrc', 'package-lock.json', 'tools/**') }}");
    expect(buildInputs).toContain("production: ${{ hashFiles('.nvmrc', 'package-lock.json', 'next.config.ts', 'tsconfig.json', 'postcss.config.mjs') }}");
    expect(buildInputs).toContain("pr: ${{ github.event.pull_request.number }}");
    expect(buildInputs).toContain("base: ${{ github.event.pull_request.base.sha }}");
    const prRestore = stepNamed(quality, "Restore production build cache (PR)");
    expect(prRestore).toContain("lookup-only: ${{ steps.build_inputs.outputs.production == 'true' }}");
    expect(prRestore).toContain("path: .next/cache/turbopack");
    expect(prRestore).toContain("key: production-next-turbopack-pr-${{ github.event.pull_request.number }}-");
    const prSave = stepNamed(quality, "Save production build cache (PR)");
    expect(prSave).toContain("path: .next/cache/turbopack");
    expect(prSave).toContain("github.event_name == 'pull_request'");
    expect(prSave).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(prSave).toContain("key: ${{ steps.next-cache-pr.outputs.cache-primary-key }}");

    // node_modules cache restores must use exact key only (no restore-keys) across all 5 PR workflows.
    for (const [file, workflow] of [
      ["quality-gate.yml", quality],
      ["e2e-rls-matrix.yml", rls],
      ["e2e-army-smoke.yml", smoke],
      ["e2e-army-critical.yml", critical],
      ["e2e-army-calc-v3.yml", calcV3],
    ] as const) {
      const restores = workflowSteps(workflow).filter((step) => step.trimStart().startsWith("Restore node_modules cache"));
      expect(restores.length, file).toBeGreaterThan(0);
      for (const step of restores) {
        expect(step, file).toContain("path: node_modules");
        expect(step, file).toContain("key: node-modules-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('.nvmrc', '.npmrc', 'package-lock.json', 'tools/**') }}");
        expect(step, file).not.toContain("restore-keys:");
      }
    }

    // Compile caches must include hashFiles('.nvmrc') in both key and every restore-keys prefix.
    for (const stepName of ["Restore jsdom compile cache", "Restore Node compile cache"]) {
      const step = stepNamed(quality, stepName);
      const restoreBlock = step.slice(step.indexOf("restore-keys:"));
      expect(step, stepName).toMatch(/key: [^\n]*hashFiles\('\.nvmrc'\)/u);
      expect(restoreBlock, stepName).toContain("hashFiles('.nvmrc')");
    }
  });

  it("wires pre-install main-proof reuse, merge_group, safe runner fallbacks, and fail-closed lean PR Vitest", () => {
    const prWorkflows = [
      ".github/workflows/quality-gate.yml",
      ".github/workflows/e2e-rls-matrix.yml",
      ".github/workflows/e2e-army-smoke.yml",
      ".github/workflows/e2e-army-critical.yml",
      ".github/workflows/e2e-army-calc-v3.yml",
    ];
    for (const file of prWorkflows) {
      const workflow = read(file);
      expect(workflow, file).toMatch(/^ {2}merge_group:\s*$/mu);
      // Every CI_LARGE_RUNNER reference must fall back safely to ubuntu-24.04: the runs-on of a job, or the runtime
      // the carry-over ledger records for it (the same expression).
      for (const line of workflow.split(/\r?\n/u).filter((entry) => entry.includes("CI_LARGE_RUNNER"))) {
        expect(["runs-on: ${{ vars.CI_LARGE_RUNNER || 'ubuntu-24.04' }}", "ARMY_RUNTIME: runner=${{ vars.CI_LARGE_RUNNER || 'ubuntu-24.04' }}"], file)
          .toContain(line.trim());
      }
    }

    // Every job using ci-main-proof.mjs must run it BEFORE npm ci and emit its marker only on push to main.
    const quality = read(".github/workflows/quality-gate.yml");
    const proofJobs = [
      { file: "quality-gate.yml", job: workflowJobs(quality).tests, scope: "tests-jsdom", marker: "Tests jsdom verified inputs" },
      { file: "quality-gate.yml", job: workflowJobs(quality)["node-tests"], scope: "tests-node", marker: "Tests Node verified inputs" },
      { file: "quality-gate.yml", job: workflowJobs(quality).build, scope: "build", marker: "Build verified inputs" },
      { file: "e2e-rls-matrix.yml", job: workflowJobs(read(".github/workflows/e2e-rls-matrix.yml"))["rls-matrix"], scope: "rls-matrix", marker: "RLS verified inputs" },
      { file: "e2e-army-smoke.yml", job: workflowJobs(read(".github/workflows/e2e-army-smoke.yml")).smoke, scope: "smoke", marker: "Smoke verified inputs" },
    ];
    for (const { file, job, scope, marker } of proofJobs) {
      const steps = workflowSteps(job);
      const proofIndex = steps.findIndex((step) => step.includes(`run: node scripts/ci-main-proof.mjs ${scope}`));
      const installIndex = steps.findIndex((step) => /^\s+run:\s*npm ci\b/mu.test(step));
      expect(proofIndex, `${file} ${scope}`).toBeGreaterThan(-1);
      expect(installIndex, `${file} ${scope}`).toBeGreaterThan(proofIndex);
      const markerStep = steps.find((step) => step.trimStart().startsWith(marker));
      expect(markerStep, `${file} ${marker}`).toBeDefined();
      expect(markerStep).toContain("github.event_name == 'push' && github.ref == 'refs/heads/main'");
      expect(markerStep).toContain(".conclusion == 'success'");
    }

    // Execute the actual Unit tests (jsdom) and Unit tests (Node) shell scripts with stubbed npm & git.
    const jsdomScript = runScript(stepNamed(workflowJobs(quality).tests, "Unit tests (jsdom)"));
    const nodeScript = runScript(stepNamed(workflowJobs(quality)["node-tests"], "Unit tests (Node)"));
    expect(workflowJobs(quality)["node-tests"]).toContain("fromJSON(needs.vitest-plan.outputs.node || '[1,2]')");
    expect(workflowJobs(quality)["node-tests"]).toContain("SUITE_FILES: ${{ needs.vitest-plan.outputs.node_files }}");
    expect(workflowJobs(quality)["vitest-plan"]).toContain("node_files: ${{ steps.plan.outputs.node_files }}");
    expect(workflowJobs(quality).tests).toContain("needs.vitest-plan.outputs.jsdom");
    const runVitestStep = (script: string, options: { event: string; fullLabel?: string; shard?: string; changedFiles: string[]; failArg?: string; badDiff?: boolean; unproven?: boolean }) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "quality-gate-vitest-"));
      try {
        const log = path.join(directory, "npm.log");
        fs.writeFileSync(log, "");
        fs.writeFileSync(path.join(directory, "npm"), [
          "#!/bin/sh",
          'printf "%s\\n" "$*" >> "$NPM_LOG"',
          'if [ -n "$FAIL_ARG" ]; then case "$*" in *"$FAIL_ARG"*) exit 37 ;; esac; fi',
        ].join("\n") + "\n", { mode: 0o755 });
        fs.writeFileSync(path.join(directory, "git"), [
          "#!/bin/sh",
          'if [ "$1" = "rev-parse" ]; then echo "$MERGE_PARENT"; exit 0; fi',
          'if [ "$1" = "diff" ]; then [ "$BAD_DIFF" != "true" ] || exit 1; printf "%s" "$CHANGED_FILES" | tr "\\n" "\\0"; exit 0; fi',
          "exit 0",
        ].join("\n") + "\n", { mode: 0o755 });
        const env: NodeJS.ProcessEnv = {
          NODE_ENV: "test", PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`, NPM_LOG: log,
          CHANGED_FILES: options.changedFiles.length ? `${options.changedFiles.join("\n")}\n` : "",
          FAIL_ARG: options.failArg ?? "", EVENT_NAME: options.event, ARMY_FULL_LABEL: options.fullLabel ?? "false",
          PR_HEAD_SHA: "a".repeat(40), MERGE_PARENT: (options.unproven ? "b" : "a").repeat(40), BAD_DIFF: String(options.badDiff ?? false),
        };
        const plan = planVitest(env, directory);
        const shard = Number(options.shard ?? 1);
        if (script === nodeScript && !plan.node.includes(shard)) return { status: 0, calls: [] };
        const result = spawnSync("bash", ["-c", script], {
          cwd: directory, encoding: "utf8", env: { ...env, SHARD: `${shard}/${plan.node.length}`, SUITE_MODE: plan.jsdom, SUITE_FILES: (script === nodeScript ? plan.nodeFiles : plan.jsdomFiles).join(" ") },
        });
        return { status: result.status, calls: fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    };

    // Normal PR: lean affected run without forcing the disabled interface catalogue test.
    expect(runVitestStep(jsdomScript, { event: "pull_request", changedFiles: ["src/lib/foo.ts"] }))
      .toEqual({ status: 0, calls: ["run test:ci:jsdom -- --changed HEAD^1 --passWithNoTests"] });
    for (const uiPath of ["src/components/Foo.tsx", "src/app/dashboard/page.tsx", "public/locales/ui/ja.json"]) {
      expect(runVitestStep(jsdomScript, { event: "pull_request", changedFiles: [uiPath] }), uiPath)
        .toEqual({ status: 0, calls: ["run test:ci:jsdom -- --changed HEAD^1 --passWithNoTests"] });
    }
    expect(runVitestStep(jsdomScript, { event: "pull_request", changedFiles: ["src/components/Foo.tsx"], failArg: "--changed" }))
      .toEqual({ status: 37, calls: ["run test:ci:jsdom -- --changed HEAD^1 --passWithNoTests"] });
    // Then the tests that read the repository from disk, which --changed cannot select.
    const leanNodeCalls = (changedFiles: string[]) => [
      "run test:ci:node -- --changed HEAD^1 --passWithNoTests",
      `run test:ci:node -- ${repositoryTestsFor(changedFiles).join(" ")}`,
    ];
    expect(repositoryTestsFor(["src/lib/foo.ts"])).toEqual(expect.arrayContaining([
      "src/test/ci-guardrails.test.ts", "src/test/army-proportionate-selection.test.ts", "src/test/xlsx-client-import.test.ts",
    ]));
    const sqlReader = "src/lib/takeoff/item-send-contract.test.ts";
    expect(repositoryTestsFor(["src/lib/foo.ts"])).not.toContain(sqlReader);
    expect(repositoryTestsFor(["supabase/tests/database/takeoff-item-send.test.sql"])).toContain(sqlReader);
    // These start a program that loads the repository, which src/test/vitest.repository-reads.ts cannot see.
    expect(repositoryTestsFor(["src/lib/foo.ts"])).toEqual(expect.arrayContaining([
      "src/lib/auth/react-server-command.test.ts", "src/lib/takeoff/bench/count-pins/cli.test.ts",
      "src/test/takeoff-bench-check-command.test.ts", "src/test/takeoff-bench-command.test.ts",
    ]));
    expect(repositoryTestsFor(["e2e/army/local/foo.e2e.ts"])).toEqual(expect.arrayContaining([
      "src/test/army-calc-runner.test.ts", "src/test/army-profile-takeoff-isolation.test.ts", "src/test/chatgpt-live-probe.test.ts",
    ]));
    for (const changedFiles of [["src/lib/foo.ts"], ["supabase/migrations/20260101000000_foo.sql"], ["docs/foo.md"]]) {
      expect(runVitestStep(nodeScript, { event: "pull_request", shard: "1", changedFiles })).toEqual({ status: 0, calls: leanNodeCalls(changedFiles) });
    }
    expect(runVitestStep(nodeScript, { event: "pull_request", shard: "2", changedFiles: ["src/lib/foo.ts"] }))
      .toEqual({ status: 0, calls: [] });
    // A failing affected test does not hide the repository readers, and a failing reader fails the step.
    expect(runVitestStep(nodeScript, { event: "pull_request", shard: "1", changedFiles: ["src/lib/foo.ts"], failArg: "--changed" }))
      .toEqual({ status: 37, calls: leanNodeCalls(["src/lib/foo.ts"]) });
    expect(runVitestStep(nodeScript, { event: "pull_request", shard: "1", changedFiles: ["src/lib/foo.ts"], failArg: "ci-guardrails" }).status)
      .toBe(37);

    // Workflow, script, fixture, hook, config, and tool PRs must run the full Node test suite
    // (subprocess-tested scripts and filesystem-loaded fixtures are invisible to static import graphs).
    expect(NODE_ROOT_INPUTS).toEqual([".gitignore", "e2e.config.ts", "eslint.config.mjs", "vercel.json"]);
    for (const fullFallbackPath of [
      ".github/workflows/e2e-rls-matrix.yml",
      "scripts/pre-push.mjs",
      "docs/test-fixtures/fake-plan-lot-archi.expected.json",
      ".githooks/pre-push",
      "config/dependency-audit-policy.json",
      "tools/minimatch-v3-api/index.js",
      "src/lib/takeoff/vectors/extraction-child/walk.mjs",
      ...NODE_ROOT_INPUTS,
    ]) {
      expect(runVitestStep(nodeScript, { event: "pull_request", shard: "2", changedFiles: [fullFallbackPath] }), fullFallbackPath)
        .toEqual({ status: 0, calls: ["run test:ci:node -- --shard=2/2"] });
    }

    // Config/lockfile change, army-full label, merge_group, and push:main must run the FULL suite.
    for (const fullCase of [
      { event: "pull_request", changedFiles: ["src/lib/foo.ts"], badDiff: true },
      { event: "pull_request", changedFiles: ["src/lib/foo.ts"], unproven: true },
      { event: "pull_request", changedFiles: [".nvmrc"] },
      { event: "pull_request", changedFiles: [".npmrc"] },
      { event: "pull_request", changedFiles: ["vitest.config.ts"] },
      { event: "pull_request", changedFiles: ["package-lock.json"] },
      { event: "pull_request", fullLabel: "true", changedFiles: ["src/lib/foo.ts"] },
      { event: "merge_group", changedFiles: ["src/lib/foo.ts"] },
      { event: "push", changedFiles: ["src/lib/foo.ts"] },
      { event: "workflow_dispatch", changedFiles: ["src/lib/foo.ts"] },
    ]) {
      expect(runVitestStep(jsdomScript, fullCase), JSON.stringify(fullCase))
        .toEqual({ status: 0, calls: ["run test:ci:jsdom"] });
      expect(runVitestStep(nodeScript, { ...fullCase, shard: "2" }), JSON.stringify(fullCase))
        .toEqual({ status: 0, calls: ["run test:ci:node -- --shard=2/2"] });
    }
  });
});
