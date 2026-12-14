// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DEPENDENCY_AUDIT_TRIGGER_FILES,
  dependencyAuditVerdict,
  resolveDependencyAuditScope,
} from "@/test/dependency-audit-scope";

const root = process.cwd();
const ZERO = "0".repeat(40);

function git(directory: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function commit(directory: string, files: Record<string, string>, message: string) {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.writeFileSync(path.join(directory, file), content);
  }
  git(directory, "add", "-A");
  git(directory, "commit", "-q", "-m", message);
  return git(directory, "rev-parse", "HEAD");
}

/**
 * A repository shaped like the Quality Gate's checkout:
 *   base ── source (src only) ── lock (package-lock.json) ── npmrc (.npmrc) ── policy (audit exceptions)
 *     ├── mainDeps (package.json on main after the branch started) ── mainSource (src only)
 *     └── one commit per file of the audit's own code (auditCode)
 * and, like the `refs/pull/N/merge` commit a pull_request run checks out, merge commits whose
 * first parent is the pull request's base:
 *   mergeSource = merge(mainDeps, source)    main changed package.json, the pull request only source
 *   mergeLock   = merge(mainSource, lock)     main changed only source, the pull request package-lock.json
 */
let repository: string;
const sha: Record<string, string> = {};
const AUDIT_CODE = ["src/test/dependency-audit.ts", "src/test/dependency-audit-scope.ts", "scripts/check-dependency-audit.ts"];
const auditCode: Record<string, string> = {};

beforeAll(() => {
  repository = fs.mkdtempSync(path.join(os.tmpdir(), "dependency-audit-scope-"));
  git(repository, "init", "-q", "-b", "main");
  git(repository, "config", "user.email", "ci@example.test");
  git(repository, "config", "user.name", "CI");
  git(repository, "config", "commit.gpgsign", "false");
  sha.base = commit(repository, {
    "package.json": '{"name":"fixture"}\n',
    "package-lock.json": '{"lockfileVersion":3}\n',
    ".npmrc": "audit=true\n",
    "config/dependency-audit-policy.json": '{"version":1,"exceptions":[]}\n',
    "src/a.ts": "export const a = 1;\n",
  }, "base");
  sha.mainDeps = commit(repository, { "package.json": '{"name":"fixture","version":"2.0.0"}\n' }, "main changes package.json");
  git(repository, "checkout", "-q", "-b", "feature", sha.base);
  sha.source = commit(repository, { "src/a.ts": "export const a = 2;\n" }, "source only");
  sha.lock = commit(repository, { "package-lock.json": '{"lockfileVersion":3,"packages":{}}\n' }, "lockfile");
  sha.npmrc = commit(repository, { ".npmrc": "audit=true\nfund=false\n" }, "npmrc");
  sha.policy = commit(repository, { "config/dependency-audit-policy.json": '{"version":1,"exceptions":[{}]}\n' }, "policy");
  for (const file of AUDIT_CODE) {
    git(repository, "checkout", "-q", "--detach", sha.base);
    auditCode[file] = commit(repository, { [file]: `// ${file}\n` }, `audit code ${file}`);
  }

  git(repository, "checkout", "-q", "--detach", sha.mainDeps);
  git(repository, "merge", "-q", "--no-ff", "--no-edit", sha.source);
  sha.mergeSource = git(repository, "rev-parse", "HEAD");
  git(repository, "checkout", "-q", "--detach", sha.mainDeps);
  sha.mainSource = commit(repository, { "src/b.ts": "export const b = 1;\n" }, "main changes source");
  git(repository, "merge", "-q", "--no-ff", "--no-edit", sha.lock);
  sha.mergeLock = git(repository, "rev-parse", "HEAD");
});

afterAll(() => {
  fs.rmSync(repository, { force: true, recursive: true });
});

function scopeAt(head: string, environment: Record<string, string | undefined>) {
  git(repository, "checkout", "-q", "--detach", head);
  return resolveDependencyAuditScope({ environment, rootDirectory: repository });
}

describe("which runs of the dependency audit block", () => {
  it("blocks a pull request only when it changes a dependency file or the audit exceptions", () => {
    const pullRequest = (head: string) => scopeAt(head, { DEPENDENCY_AUDIT_EVENT: "pull_request", DEPENDENCY_AUDIT_BASE: sha.base });
    expect(pullRequest(sha.source)).toMatchObject({ blocking: false, changedFiles: [] });
    expect(pullRequest(sha.lock)).toMatchObject({ blocking: true, changedFiles: ["package-lock.json"] });
    expect(pullRequest(sha.npmrc)).toMatchObject({ blocking: true, changedFiles: [".npmrc", "package-lock.json"] });
    expect(pullRequest(sha.policy).changedFiles).toContain("config/dependency-audit-policy.json");
    expect(DEPENDENCY_AUDIT_TRIGGER_FILES).toEqual([
      "package.json", "package-lock.json", ".npmrc", "config/dependency-audit-policy.json", ...AUDIT_CODE,
    ]);
  });

  it("blocks a pull request or a push that changes the audit's own code", () => {
    for (const file of AUDIT_CODE) {
      expect(scopeAt(auditCode[file], { DEPENDENCY_AUDIT_EVENT: "pull_request", DEPENDENCY_AUDIT_BASE: sha.base }), file)
        .toMatchObject({ blocking: true, changedFiles: [file] });
      expect(scopeAt(auditCode[file], { DEPENDENCY_AUDIT_EVENT: "push", DEPENDENCY_AUDIT_BASE: sha.base, DEPENDENCY_AUDIT_FORCED: "false" }), file)
        .toMatchObject({ blocking: true, changedFiles: [file] });
    }
  });

  it("judges a pull request by its own changes, not by what main changed since it started", () => {
    // The base main has moved to a package.json change; the pull request itself changed only source.
    expect(scopeAt(sha.source, { DEPENDENCY_AUDIT_EVENT: "pull_request", DEPENDENCY_AUDIT_BASE: sha.mainDeps }))
      .toMatchObject({ blocking: false, changedFiles: [] });
  });

  // What CI runs: HEAD is GitHub's merge commit, the base (pull_request.base.sha) its first parent.
  it("judges GitHub's merge commit by what the pull request brings to its base", () => {
    expect(git(repository, "rev-parse", `${sha.mergeSource}^1`)).toBe(sha.mainDeps);
    expect(scopeAt(sha.mergeSource, { DEPENDENCY_AUDIT_EVENT: "pull_request", DEPENDENCY_AUDIT_BASE: sha.mainDeps }))
      .toMatchObject({ blocking: false, changedFiles: [] });
    expect(git(repository, "rev-parse", `${sha.mergeLock}^1`)).toBe(sha.mainSource);
    expect(scopeAt(sha.mergeLock, { DEPENDENCY_AUDIT_EVENT: "pull_request", DEPENDENCY_AUDIT_BASE: sha.mainSource }))
      .toMatchObject({ blocking: true, changedFiles: ["package-lock.json"] });
  });

  it("blocks a push to main only when its before..after range changes a dependency file", () => {
    const push = (before: string, head: string, forced = "false") =>
      scopeAt(head, { DEPENDENCY_AUDIT_EVENT: "push", DEPENDENCY_AUDIT_BASE: before, DEPENDENCY_AUDIT_FORCED: forced });
    expect(push(sha.base, sha.source)).toMatchObject({ blocking: false, changedFiles: [] });
    // Only the pushed range counts: package-lock.json changed before `lock`, not in lock..npmrc.
    expect(push(sha.lock, sha.npmrc)).toMatchObject({ blocking: true, changedFiles: [".npmrc"] });
    expect(push(sha.source, sha.lock)).toMatchObject({ blocking: true, changedFiles: ["package-lock.json"] });
  });

  it("counts a forced or first push as a dependency change", () => {
    const push = (before: string | undefined, head: string, forced?: string) =>
      scopeAt(head, { DEPENDENCY_AUDIT_EVENT: "push", DEPENDENCY_AUDIT_BASE: before, DEPENDENCY_AUDIT_FORCED: forced });
    // GitHub says so for a forced push.
    expect(push(sha.base, sha.source, "true")).toMatchObject({ blocking: true });
    // A rewritten history, even unflagged: the old head is no ancestor of the new one.
    expect(push(sha.mainDeps, sha.source, "false")).toMatchObject({ blocking: true });
    // The first push of a branch has no before.
    expect(push(ZERO, sha.source)).toMatchObject({ blocking: true });
    expect(push("", sha.source)).toMatchObject({ blocking: true });
    expect(push(undefined, sha.source)).toMatchObject({ blocking: true });
  });

  it("blocks whenever the changes cannot be known", () => {
    const unknown = "1234567890abcdef1234567890abcdef12345678";
    for (const [event, base] of [["pull_request", ""], ["pull_request", "main"], ["pull_request", unknown], ["push", "not-a-sha"], ["push", unknown]]) {
      expect(scopeAt(sha.source, { DEPENDENCY_AUDIT_EVENT: event, DEPENDENCY_AUDIT_BASE: base }).blocking, `${event} ${base}`).toBe(true);
    }
  });

  it("keeps blocking outside a pull request or a push: a manual run, a schedule, CI without event, or local without origin/main", () => {
    for (const event of ["workflow_dispatch", "schedule", "", undefined]) {
      expect(scopeAt(sha.source, { DEPENDENCY_AUDIT_EVENT: event, DEPENDENCY_AUDIT_BASE: sha.base }).blocking, String(event)).toBe(true);
    }
    expect(scopeAt(sha.source, { CI: "true" }).blocking).toBe(true);
  });

  it("aligns local runs with origin/main and blocks on committed, staged, or unstaged dependency edits", () => {
    git(repository, "update-ref", "refs/remotes/origin/main", sha.mainDeps);
    try {
      // origin/main changed package.json after the branch started; local branch only changed src/a.ts.
      const untouched = scopeAt(sha.source, {});
      expect(untouched).toMatchObject({ blocking: false, changedFiles: [] });
      expect(untouched.reason).toContain("DEPENDENCY_AUDIT_STRICT=1");

      // Committed lockfile change blocks locally.
      expect(scopeAt(sha.lock, {})).toMatchObject({ blocking: true, changedFiles: ["package-lock.json"] });

      // Unstaged working-tree edit to package.json blocks locally.
      git(repository, "checkout", "-q", "--detach", sha.source);
      const originalPackageJson = fs.readFileSync(path.join(repository, "package.json"), "utf8");
      fs.writeFileSync(path.join(repository, "package.json"), '{"name":"fixture","version":"1.0.1"}\n');
      expect(resolveDependencyAuditScope({ environment: {}, rootDirectory: repository }))
        .toMatchObject({ blocking: true, changedFiles: ["package.json"] });

      // Staged-only edit (even after restoring working tree to HEAD) still blocks locally.
      git(repository, "add", "package.json");
      fs.writeFileSync(path.join(repository, "package.json"), originalPackageJson);
      expect(resolveDependencyAuditScope({ environment: {}, rootDirectory: repository }))
        .toMatchObject({ blocking: true, changedFiles: ["package.json"] });

      // Strict mode and CI always block even when dependency files are untouched.
      git(repository, "reset", "-q", "--hard", sha.source);
      expect(resolveDependencyAuditScope({ environment: { DEPENDENCY_AUDIT_STRICT: "1" }, rootDirectory: repository }).blocking).toBe(true);
      expect(resolveDependencyAuditScope({ environment: { CI: "true" }, rootDirectory: repository }).blocking).toBe(true);
      expect(
        resolveDependencyAuditScope({
          environment: { DEPENDENCY_AUDIT_EVENT: "pull_request", DEPENDENCY_AUDIT_BASE: sha.base, DEPENDENCY_AUDIT_STRICT: "1" },
          rootDirectory: repository,
        }).blocking,
      ).toBe(true);
    } finally {
      git(repository, "reset", "-q", "--hard", sha.source);
      git(repository, "update-ref", "-d", "refs/remotes/origin/main");
    }
  });
});

describe("what the audit step reports", () => {
  const notBlocking = { blocking: false, changedFiles: [], reason: "aucun fichier de dépendances modifié" };
  const blocking = { blocking: true, changedFiles: ["package-lock.json"], reason: "modifie package-lock.json" };
  const failure = "Dependency audit gate failed:\n- high vulnerability: left-pad source 1234\n- 100% of nothing";

  it("turns advisories into a warning and a summary line when no dependency file changed", () => {
    const verdict = dependencyAuditVerdict(notBlocking, failure);
    expect(verdict.exitCode).toBe(0);
    // One workflow command: its newlines and percent signs are escaped, never a second command.
    expect(verdict.annotation).toBe("::warning title=Audit des dépendances (non bloquant)::Dependency audit gate failed:%0A- high vulnerability: left-pad source 1234%0A- 100%25 of nothing");
    expect(verdict.summary).toContain("non bloquant");
    expect(verdict.summary).toContain("aucun fichier de dépendances modifié");
    expect(verdict.summary).toContain("high vulnerability: left-pad source 1234");
  });

  it("fails the step when a dependency file changed", () => {
    const verdict = dependencyAuditVerdict(blocking, failure);
    expect(verdict).toMatchObject({ exitCode: 1, annotation: null });
    expect(verdict.summary).toContain("bloquant");
    expect(verdict.summary).toContain("modifie package-lock.json");
  });

  it("passes a clean audit whatever the scope", () => {
    for (const scope of [notBlocking, blocking]) {
      expect(dependencyAuditVerdict(scope, null)).toMatchObject({ exitCode: 0, annotation: null });
    }
  });
});

describe("the Quality Gate audit step", () => {
  function step(workflow: string, name: string) {
    const match = new RegExp(`^ {6}- name: ${name}\\n((?: {8}.*\\n)+)`, "mu").exec(workflow);
    if (!match) throw new Error(`step ${name} not found`);
    return match[1];
  }

  it("hands the event, its base and the forced flag to the audit, and nothing lets it pass by itself", () => {
    const workflow = fs.readFileSync(path.join(root, ".github/workflows/quality-gate.yml"), "utf8");
    expect(step(workflow, "Audit dependencies")).toBe([
      "        if: ${{ !cancelled() }}",
      "        env:",
      "          DEPENDENCY_AUDIT_EVENT: ${{ github.event_name }}",
      "          DEPENDENCY_AUDIT_BASE: ${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || github.event.before }}",
      "          DEPENDENCY_AUDIT_FORCED: ${{ github.event.forced }}",
      "        run: npm run audit:dependencies",
      "",
    ].join("\n"));
    // The signatures check always runs and always blocks. Its receipt comes from the cache of main alone, at a
    // path outside the checkout, and main saves it again only after the registry itself answered (TI-791).
    expect(step(workflow, "Verify dependency signatures")).toBe([
      "        id: signature_audit",
      "        if: ${{ !cancelled() }}",
      "        env:",
      "          MERGEONE_AUDIT_SIGNATURES_RECEIPT: ${{ runner.temp }}/signature-audit/receipt.json",
      "        run: npm run audit:signatures",
      "",
    ].join("\n"));
    // The pinned commit of the cache action changes with its updates; the rest of each step does not.
    const cacheStep = (name: string) => step(workflow, name).replace(/@[a-f0-9]{40} # v\S+/u, "@pinned");
    const receiptKey = "signature-audit-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('.nvmrc', '.npmrc', 'package-lock.json', 'scripts/audit-signature*.mjs') }}-";
    expect(cacheStep("Restore signature audit receipt")).toBe([
      "        id: signature_receipt",
      "        if: ${{ !cancelled() }}",
      "        uses: actions/cache/restore@pinned",
      "        with:",
      "          path: ${{ runner.temp }}/signature-audit",
      `          key: ${receiptKey}\${{ github.run_id }}-\${{ github.run_attempt }}`,
      "          restore-keys: |",
      `            ${receiptKey}`,
      "",
    ].join("\n"));
    expect(cacheStep("Save signature audit receipt")).toBe([
      "        if: ${{ !cancelled() && github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.signature_audit.outputs.receipt != '' }}",
      "        uses: actions/cache/save@pinned",
      "        with:",
      "          path: ${{ runner.temp }}/signature-audit",
      "          key: ${{ steps.signature_receipt.outputs.cache-primary-key }}",
      "",
    ].join("\n"));
    // The static job keeps its full history, which the base needs.
    expect(workflow).toMatch(/^ {2}static:\n(?: {4}.*\n|\n)*? {10}fetch-depth: 0\n/mu);
  });

  // The real command, in a repository with a blocking advisory: npm is replaced by a script that prints it.
  it("cannot fail the job when no dependency file changed, and fails it when one did", () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "dependency-audit-npm-"));
    try {
      const report = {
        auditReportVersion: 2,
        vulnerabilities: { "left-pad": { name: "left-pad", severity: "high", via: [{ dependency: "left-pad", name: "left-pad", severity: "high", source: 1234, title: "ReDoS", url: "https://example.test/1234" }] } },
        metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
      };
      fs.writeFileSync(path.join(bin, "report.json"), JSON.stringify(report));
      fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\ncat "${path.join(bin, "report.json")}"\nexit 1\n`);
      fs.chmodSync(path.join(bin, "npm"), 0o755);
      const run = (head: string) => {
        git(repository, "checkout", "-q", "--detach", head);
        const summary = path.join(bin, `summary-${head}.md`);
        const result = spawnSync(process.execPath, ["--import", path.join(root, "node_modules/tsx/dist/loader.mjs"), path.join(root, "scripts/check-dependency-audit.ts")], {
          cwd: repository, encoding: "utf8",
          env: { NODE_ENV: "test", PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, HOME: process.env.HOME, GITHUB_STEP_SUMMARY: summary,
            DEPENDENCY_AUDIT_EVENT: "pull_request", DEPENDENCY_AUDIT_BASE: sha.base, DEPENDENCY_AUDIT_FORCED: "" },
        });
        return { ...result, summary: fs.existsSync(summary) ? fs.readFileSync(summary, "utf8") : "" };
      };
      const unrelated = run(sha.source);
      expect(unrelated.status, unrelated.stdout + unrelated.stderr).toBe(0);
      expect(unrelated.stdout).toContain("::warning title=Audit des dépendances (non bloquant)::");
      expect(unrelated.stdout).toContain("high vulnerability: left-pad source 1234");
      expect(unrelated.summary).toContain("non bloquant");

      const lockfile = run(sha.lock);
      expect(lockfile.status, lockfile.stdout + lockfile.stderr).toBe(1);
      expect(lockfile.stdout).not.toContain("::warning");
      expect(lockfile.stderr).toContain("high vulnerability: left-pad source 1234");
      expect(lockfile.summary).toContain("modifie package-lock.json");
    } finally {
      fs.rmSync(bin, { force: true, recursive: true });
    }
  });

  it("locally skips untouched dependency audits by default, warns when online, and blocks when touched or strict", () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "dependency-audit-local-npm-"));
    git(repository, "update-ref", "refs/remotes/origin/main", sha.base);
    try {
      const report = {
        auditReportVersion: 2,
        vulnerabilities: { "left-pad": { name: "left-pad", severity: "high", via: [{ dependency: "left-pad", name: "left-pad", severity: "high", source: 1234, title: "ReDoS", url: "https://example.test/1234" }] } },
        metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
      };
      const callsLog = path.join(bin, "calls.log");
      fs.writeFileSync(callsLog, "");
      fs.writeFileSync(path.join(bin, "report.json"), JSON.stringify(report));
      fs.writeFileSync(
        path.join(bin, "npm"),
        `#!/bin/sh\necho "called" >> "${callsLog}"\nif [ "$FAKE_OFFLINE" = "1" ]; then echo '{"error":{"code":"ENOAUDIT"}}'; exit 1; fi\ncat "${path.join(bin, "report.json")}"\nexit 1\n`,
      );
      fs.chmodSync(path.join(bin, "npm"), 0o755);

      const runLocal = (extraEnv: Record<string, string | undefined> = {}) =>
        spawnSync(
          process.execPath,
          ["--import", path.join(root, "node_modules/tsx/dist/loader.mjs"), path.join(root, "scripts/check-dependency-audit.ts")],
          {
            cwd: repository,
            encoding: "utf8",
            env: {
              NODE_ENV: "test",
              PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
              HOME: process.env.HOME,
              ...extraEnv,
            },
          },
        );
      const callCount = () => fs.readFileSync(callsLog, "utf8").trim().split("\n").filter(Boolean).length;

      // Untouched local branch: skips network audit and exits 0.
      git(repository, "checkout", "-q", "--detach", sha.source);
      const skipped = runLocal();
      expect(skipped.status, skipped.stdout + skipped.stderr).toBe(0);
      expect(callCount()).toBe(0);
      expect(skipped.stdout).toContain("Dependency audit skipped locally");
      expect(skipped.stdout).toContain("DEPENDENCY_AUDIT_STRICT=1");

      // Untouched local branch with DEPENDENCY_AUDIT_ONLINE=1 and offline error: warns non-blocking.
      const onlineOffline = runLocal({ DEPENDENCY_AUDIT_ONLINE: "1", FAKE_OFFLINE: "1" });
      expect(onlineOffline.status, onlineOffline.stdout + onlineOffline.stderr).toBe(0);
      expect(callCount()).toBe(1);
      expect(onlineOffline.stderr).toContain("Dependency audit warning (non-blocking):");
      expect(onlineOffline.stdout).toContain("DEPENDENCY_AUDIT_STRICT=1");

      // Untouched local branch with DEPENDENCY_AUDIT_STRICT=1: runs npm and blocks.
      const strict = runLocal({ DEPENDENCY_AUDIT_STRICT: "1" });
      expect(strict.status, strict.stdout + strict.stderr).toBe(1);
      expect(callCount()).toBe(2);
      expect(strict.stderr).toContain("high vulnerability: left-pad source 1234");
      expect(strict.stderr).toContain("DEPENDENCY_AUDIT_STRICT=1");

      // Touched dependency file (unstaged edit): runs npm and blocks.
      fs.writeFileSync(path.join(repository, "package.json"), '{"name":"fixture","version":"9.9.9"}\n');
      const touched = runLocal();
      expect(touched.status, touched.stdout + touched.stderr).toBe(1);
      expect(callCount()).toBe(3);
      expect(touched.stderr).toContain("high vulnerability: left-pad source 1234");
      expect(touched.stderr).toContain("package.json");
    } finally {
      git(repository, "reset", "-q", "--hard", sha.source);
      git(repository, "update-ref", "-d", "refs/remotes/origin/main");
      fs.rmSync(bin, { force: true, recursive: true });
    }
  });
});
