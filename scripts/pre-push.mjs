import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const root = process.cwd();
const git = (args, options = {}) =>
  execFileSync("git", ["--no-replace-objects", ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options });

function baseForNewBranch(remote, location, tip) {
  // A push by URL can reuse a tracking branch only when its fetch URL matches.
  const candidates = remote === location ? git(["remote"]).trim().split("\n").filter(Boolean) : [remote];
  const name = candidates.find((candidate) => git(["remote", "get-url", candidate]).trim() === location);
  if (!name) throw new Error("Use a remote whose fetch URL matches the destination when creating a branch.");

  const branch = "refs/remotes/" + name + "/main";
  try {
    git(["show-ref", "--verify", "--quiet", branch]);
  } catch (error) {
    if (error.status !== 1) throw error;
    throw new Error(`Fetch main from ${name} before pushing a new branch.`);
  }
  return git(["merge-base", tip, branch]).trim();
}

function filesToLint(remote, location, updates) {
  const commits = new Map();
  for (const update of updates.split(/\r?\n/u).filter(Boolean)) {
    // A Git revision expression on the left can contain spaces.
    const fields = /^.+ ([0-9a-f]+) (\S+) ([0-9a-f]+)$/u.exec(update);
    if (!fields) throw new Error("Invalid reference update from Git.");
    const [, tip, remoteRef, remoteTip] = fields;
    if (!remoteRef.startsWith("refs/heads/") || /^0+$/u.test(tip)) continue;

    const base = /^0+$/u.test(remoteTip) ? baseForNewBranch(remote, location, tip) : remoteTip;
    const env = { ...process.env, GIT_ATTR_SOURCE: tip };
    // The repository contains LF and CRLF files. Real trailing spaces still fail.
    git(["-c", "core.whitespace=blank-at-eol,blank-at-eof,space-before-tab,cr-at-eol",
      "diff", "--check", base, tip, "--"], { env, stdio: ["ignore", "inherit", "inherit"] });
    const files = git(["diff", "--name-only", "--diff-filter=ACMRT", "-z", base, tip, "--"], { env });
    const lintPaths = commits.get(tip) ?? new Set();
    for (const file of files.split("\0")) {
      if (/\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file)) lintPaths.add(file);
    }
    if (lintPaths.size) commits.set(tip, lintPaths);
  }
  return commits;
}

async function lintCommit(tip, files) {
  const { ESLint } = await import("eslint");
  const temporary = mkdtempSync(join(tmpdir(), "mergeone-pre-push-"));
  const snapshot = join(temporary, "tree");
  try {
    mkdirSync(snapshot);
    // Export the pushed tree through a separate index to keep local edits out of ESLint.
    const env = { ...process.env, GIT_ATTR_SOURCE: tip, GIT_INDEX_FILE: join(temporary, "index") };
    git(["read-tree", tip], { env });
    for (const entry of git(["ls-files", "--stage", "-z"], { env }).split("\0")) {
      const file = entry.slice(entry.indexOf("\t") + 1);
      if (files.has(file) && !entry.startsWith("100")) {
        throw new Error(`Cannot lint ${file} because the pushed entry is not a regular file.`);
      }
    }
    // A symlink in the committed tree must never redirect ESLint outside it.
    git(["-c", "core.symlinks=false", "checkout-index", "--all", "--ignore-skip-worktree-bits",
      "--prefix=" + snapshot + "/"], { env });
    symlinkSync(join(root, "node_modules"), join(snapshot, "node_modules"), "junction");
    process.chdir(snapshot);
    const eslint = new ESLint({ cwd: snapshot, globInputPaths: false, warnIgnored: false });
    const results = await eslint.lintFiles([...files]);
    if (results.some(({ errorCount, warningCount }) => errorCount || warningCount)) {
      const formatter = await eslint.loadFormatter("stylish");
      console.error(await formatter.format(results.map((result) => ({
        ...result, filePath: relative(snapshot, result.filePath),
      }))));
      process.exitCode = 1;
    }
    return results.length;
  } finally {
    process.chdir(root);
    rmSync(temporary, { recursive: true, force: true });
  }
}

try {
  const updates = readFileSync(0, "utf8");
  if (updates.trim()) {
    const commits = filesToLint(process.argv[2], process.argv[3], updates.trim());
    let linted = 0;
    for (const [tip, files] of commits) {
      linted += await lintCommit(tip, files);
    }
    if (!process.exitCode) console.log(`pre-push: patch format and ESLint passed (${linted} source files linted).`);
  }
} catch (error) {
  console.error(`pre-push: ${error.message}`);
  process.exitCode = 1;
}
