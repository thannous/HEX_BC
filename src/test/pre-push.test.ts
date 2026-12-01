import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = process.cwd();

function withRepository(run: (repo: string, remote: string) => void) {
  const temp = mkdtempSync(join(tmpdir(), "mergeone-pre-push-test-"));
  const repo = join(temp, "work");
  const remote = join(temp, "remote.git");
  try {
    mkdirSync(repo);
    git(repo, "init", "--initial-branch=main");
    git(temp, "init", "--bare", remote);
    git(repo, "config", "user.name", "MergeOne Fixture");
    git(repo, "config", "user.email", "fixture@example.test");
    git(repo, "config", "commit.gpgSign", "false");
    git(repo, "config", "core.autocrlf", "false");
    mkdirSync(join(repo, ".githooks"));
    mkdirSync(join(repo, "scripts"));
    copyFileSync(join(root, ".githooks/pre-push"), join(repo, ".githooks/pre-push"));
    copyFileSync(join(root, "scripts/pre-push.mjs"), join(repo, "scripts/pre-push.mjs"));
    symlinkSync(join(root, "node_modules"), join(repo, "node_modules"), "junction");
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    writeFileSync(join(repo, "eslint.config.mjs"), 'export default [{ rules: { "no-console": "error" } }];\n');
    writeFileSync(join(repo, "unrelated.mjs"), 'console.log("present on main");\n');
    git(repo, "add", ".");
    git(repo, "commit", "-m", "Fixture main");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-u", "origin", "main");
    git(repo, "config", "core.hooksPath", ".githooks");
    run(repo, remote);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function callGit(cwd: string, ...args: string[]) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 15_000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
}

function git(cwd: string, ...args: string[]) {
  const result = callGit(cwd, ...args);
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
  return result.stdout.trim();
}

it("checks only the committed files being pushed and leaves staged edits intact", { timeout: 25_000 }, () => {
  withRepository((repo, remote) => {
    const file = "[id].mjs";
    writeFileSync(join(repo, file), "export const amount = 42;\r\n");
    git(repo, "add", "--", file);
    git(repo, "commit", "-m", "Add valid source");
    const validCommit = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, file), 'console.log("staged only");\n');
    git(repo, "add", "--", file);
    expect(git(repo, "push", "origin", "HEAD:refs/heads/topic")).toContain("1 source files linted");
    expect(git(remote, "rev-parse", "refs/heads/topic")).toBe(validCommit);
    expect(git(repo, "show", ":./" + file)).toContain("staged only");

    git(repo, "commit", "-m", "Add lint error");
    writeFileSync(join(repo, file), "export const amount = 42;\n");
    const refused = callGit(repo, "push", "origin", "HEAD^{/Add lint error}:refs/heads/topic");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(file);
    expect(refused.stderr).toContain("no-console");
    expect(git(remote, "rev-parse", "refs/heads/topic")).toBe(validCommit);
  });
});

it("refuses whitespace errors in documentation before publishing the branch", { timeout: 25_000 }, () => {
  withRepository((repo, remote) => {
    writeFileSync(join(repo, "guide.md"), "# Fixture \n");
    git(repo, "add", "guide.md");
    git(repo, "commit", "-m", "Add a trailing space");
    const refused = callGit(repo, "push", "origin", "HEAD:refs/heads/topic");
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain("guide.md:1: trailing whitespace");
    expect(callGit(remote, "show-ref", "--verify", "--quiet", "refs/heads/topic").status).toBe(1);
  });
});

it("requires a tracking base for the remote receiving a new branch", { timeout: 25_000 }, () => {
  withRepository((repo) => {
    const other = join(repo, "..", "other.git");
    git(repo, "init", "--bare", other);
    git(repo, "remote", "add", "other", other);
    const refused = callGit(repo, "push", "other", "HEAD:refs/heads/topic");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("Fetch main from other");
    expect(callGit(other, "show-ref", "--verify", "--quiet", "refs/heads/topic").status).toBe(1);
  });
});
