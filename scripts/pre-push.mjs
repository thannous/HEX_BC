import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const root = process.cwd();
const LINT_EXTENSION_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const TYPECHECK_TRIGGER_PATTERN = /^(?:tsconfig\.json|package\.json|package-lock\.json)$|\.(?:[cm]?[jt]s|[jt]sx)$/u;
const MIGRATION_TRIGGER_PATTERN = /^(?:supabase\/migrations\/|supabase\/migrations\.manifest\.json$)/u;

const git = (args, options = {}) =>
  execFileSync("git", ["--no-replace-objects", ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options });

function treeHasFile(tip, filePath) {
  try {
    git(["cat-file", "-e", `${tip}:${filePath}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function isCleanHeadTree(tip) {
  try {
    if (git(["rev-parse", "HEAD"]).trim() !== tip) return false;
    return git(["status", "--porcelain", "--untracked-files=all"]).trim() === "";
  } catch {
    return false;
  }
}

function runNodeCheck(name, args, { cwd, env }) {
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => resolve({ name, code: 1, output: `${error.message}\n` }));
    child.on("close", (code, signal) =>
      resolve({
        name,
        code: code ?? 1,
        output: `${Buffer.concat(chunks).toString("utf8")}${signal ? `Interrupted by ${signal}.\n` : ""}`,
      }),
    );
  });
}

function requireTrackedMain(remote, location) {
  // A push by URL can reuse a tracking branch only when its fetch URL matches.
  const candidates = remote === location ? git(["remote"]).trim().split("\n").filter(Boolean) : [remote];
  const name = candidates.find((candidate) => git(["remote", "get-url", candidate]).trim() === location);
  if (!name) throw new Error("Use a remote whose fetch URL matches the destination when creating a branch.");
  try {
    git(["show-ref", "--verify", "--quiet", "refs/remotes/" + name + "/main"]);
  } catch (error) {
    if (error.status !== 1) throw error;
    throw new Error(`Fetch main from ${name} before pushing a new branch.`);
  }
}

// Tracking refs can lag behind, or belong to an alias that has since been reassigned.
function integratedMain(tip, receivingMain) {
  if (!receivingMain) return null;
  try {
    return git(["merge-base", tip, receivingMain], { stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    if (error.status === 1) return null; // Unrelated histories.
    throw new Error("Fetch main from the push destination and retry: its advertised commit is unavailable.");
  }
}

function collectCommitsToCheck(remote, location, updates) {
  const commits = new Map();
  let advertisedMain;
  const getMain = () => {
    if (advertisedMain === undefined) {
      const row = git(["ls-remote", "--refs", "--", location, "refs/heads/main"]);
      advertisedMain = row.trim().split("\t")[0];
    }
    return advertisedMain;
  };
  for (const update of updates.split(/\r?\n/u).filter(Boolean)) {
    // A Git revision expression on the left can contain spaces.
    const fields = /^.+ ([0-9a-f]+) (\S+) ([0-9a-f]+)$/u.exec(update);
    if (!fields) throw new Error("Invalid reference update from Git.");
    const [, tip, remoteRef, remoteTip] = fields;
    if (!remoteRef.startsWith("refs/heads/") || /^0+$/u.test(tip)) continue;

    const creatingBranch = /^0+$/u.test(remoteTip);
    if (creatingBranch) requireTrackedMain(remote, location);
    const base = creatingBranch ? integratedMain(tip, getMain()) : remoteTip;
    if (!base) throw new Error("Cannot establish a common main for the new branch at the push destination.");
    const env = { ...process.env, GIT_ATTR_SOURCE: tip };
    // The repository contains LF and CRLF files. Real trailing spaces still fail.
    git(["-c", "core.whitespace=blank-at-eol,blank-at-eof,space-before-tab,cr-at-eol",
      "diff", "--check", base, tip, "--"], { env, stdio: ["ignore", "inherit", "inherit"] });

    const existingFiles = git(["diff", "--name-only", "--diff-filter=ACMRT", "-z", base, tip, "--"], { env })
      .split("\0")
      .filter(Boolean);
    const allChangedFiles = git(["diff", "--name-only", "-z", base, tip, "--"], { env })
      .split("\0")
      .filter(Boolean);

    const plan = commits.get(tip) ?? {
      lintFiles: new Set(),
      migrationChecks: [],
      needsTypecheck: false,
    };

    for (const file of existingFiles) {
      if (LINT_EXTENSION_PATTERN.test(file)) plan.lintFiles.add(file);
    }
    for (const file of allChangedFiles) {
      if (TYPECHECK_TRIGGER_PATTERN.test(file)) plan.needsTypecheck = true;
    }
    const changedMigrations = allChangedFiles.some((file) => MIGRATION_TRIGGER_PATTERN.test(file));
    const existingTopic = !creatingBranch && remoteRef !== "refs/heads/main";
    // A rebase may introduce and then omit a main migration, leaving the endpoint inventory unchanged.
    const incomingMigrations = existingTopic && git(["rev-list", "--full-history", "-1", tip, "--not", base, "--",
      "supabase/migrations", "supabase/migrations.manifest.json"]).length > 0;
    if (changedMigrations || incomingMigrations) {
      plan.migrationChecks.push({ base, main: existingTopic ? integratedMain(tip, getMain()) : null });
    }
    commits.set(tip, plan);
  }
  return commits;
}

async function checkCommit(tip, plan) {
  const hasLint = plan.lintFiles.size > 0;
  const hasHygiene = treeHasFile(tip, "scripts/check-repository-hygiene.mjs");
  const hasMigrationGuard = plan.migrationChecks.length > 0 && treeHasFile(tip, "scripts/guard-supabase-migrations.ts");
  const hasTypecheck = plan.needsTypecheck && treeHasFile(tip, "scripts/typecheck.mjs") && treeHasFile(tip, "tsconfig.json");

  if (!hasLint && !hasHygiene && !hasMigrationGuard && !hasTypecheck) {
    return { linted: 0, checks: [] };
  }

  const temporary = mkdtempSync(join(tmpdir(), "mergeone-pre-push-"));
  const snapshot = join(temporary, "tree");
  const indexFile = join(temporary, "index");
  const gitDir = git(["rev-parse", "--absolute-git-dir"]).trim();

  try {
    mkdirSync(snapshot);
    // Export the pushed tree through a separate index to keep local edits out of all checks.
    const indexEnv = { ...process.env, GIT_ATTR_SOURCE: tip, GIT_INDEX_FILE: indexFile };
    git(["read-tree", tip], { env: indexEnv });
    for (const entry of git(["ls-files", "--stage", "-z"], { env: indexEnv }).split("\0")) {
      if (!entry) continue;
      const file = entry.slice(entry.indexOf("\t") + 1);
      if (plan.lintFiles.has(file) && !entry.startsWith("100")) {
        throw new Error(`Cannot lint ${file} because the pushed entry is not a regular file.`);
      }
      if (hasHygiene && entry.startsWith("120000")) {
        throw new Error(`Repository hygiene failed: ${file}: symbolic link requires explicit review.`);
      }
    }
    // A symlink in the committed tree must never redirect any check outside the snapshot.
    git(["-c", "core.symlinks=false", "checkout-index", "--all", "--ignore-skip-worktree-bits",
      "--prefix=" + snapshot + "/"], { env: indexEnv });
    symlinkSync(join(root, "node_modules"), join(snapshot, "node_modules"), "junction");

    const snapshotGitEnv = {
      ...process.env,
      GIT_DIR: gitDir,
      GIT_WORK_TREE: snapshot,
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_INDEX_FILE: indexFile,
    };

    const childChecks = [];
    const completedCheckNames = [];

    if (hasHygiene) {
      completedCheckNames.push("repository hygiene");
      childChecks.push(
        runNodeCheck("check:repository-hygiene", [join(snapshot, "scripts/check-repository-hygiene.mjs")], {
          cwd: snapshot,
          env: snapshotGitEnv,
        }),
      );
    }

    if (hasMigrationGuard) {
      completedCheckNames.push("migration git-guard");
      for (const { base, main } of plan.migrationChecks) {
        childChecks.push(
          runNodeCheck(
            "supabase:migrations:git-guard",
            ["--import", "tsx", join(snapshot, "scripts/guard-supabase-migrations.ts")],
            {
              cwd: snapshot,
              env: {
                ...snapshotGitEnv,
                MIGRATION_BASE_SHA: base,
                MIGRATION_DIFF_MODE: "push",
                MIGRATION_INTEGRATED_MAIN_SHA: main ?? "",
              },
            },
          ),
        );
      }
    }

    if (hasTypecheck) {
      completedCheckNames.push("typecheck");
      // Reuse the root TS7 receipt only when HEAD matches the pushed commit and
      // the working tree has zero dirty or untracked files; otherwise run
      // typecheck inside the isolated snapshot so local edits cannot leak.
      const typecheckCwd = isCleanHeadTree(tip) ? root : snapshot;
      childChecks.push(
        runNodeCheck("typecheck", [join(typecheckCwd, "scripts/typecheck.mjs")], {
          cwd: typecheckCwd,
          env: { ...process.env },
        }),
      );
    }

    let linted = 0;
    const lintPromise = hasLint
      ? (async () => {
          try {
            const { ESLint } = await import("eslint");
            process.chdir(snapshot);
            const eslint = new ESLint({ cwd: snapshot, globInputPaths: false, warnIgnored: false });
            const results = await eslint.lintFiles([...plan.lintFiles]);
            linted = results.length;
            if (results.some(({ errorCount, warningCount }) => errorCount || warningCount)) {
              const formatter = await eslint.loadFormatter("stylish");
              const formatted = await formatter.format(results.map((result) => ({
                ...result, filePath: relative(snapshot, result.filePath),
              })));
              return { name: "eslint", code: 1, output: formatted };
            }
            return { name: "eslint", code: 0, output: "" };
          } catch (error) {
            return {
              name: "eslint",
              code: 1,
              output: `${error instanceof Error ? error.message : String(error)}\n`,
            };
          }
        })()
      : Promise.resolve({ name: "eslint", code: 0, output: "" });

    const allResults = await Promise.all([lintPromise, ...childChecks]);
    for (const result of allResults) {
      if (result.code !== 0) {
        if (result.output) {
          process.stderr.write(result.output.endsWith("\n") ? result.output : `${result.output}\n`);
        } else {
          console.error(`pre-push: ${result.name} failed (exit ${result.code}).`);
        }
        process.exitCode = 1;
      }
    }

    return { linted, checks: completedCheckNames };
  } finally {
    process.chdir(root);
    rmSync(temporary, { recursive: true, force: true });
  }
}

try {
  const updates = readFileSync(0, "utf8");
  if (updates.trim()) {
    const commits = collectCommitsToCheck(process.argv[2], process.argv[3], updates.trim());
    let linted = 0;
    const checksRun = new Set();
    for (const [tip, plan] of commits) {
      const outcome = await checkCommit(tip, plan);
      linted += outcome.linted;
      for (const checkName of outcome.checks) checksRun.add(checkName);
    }
    if (!process.exitCode) {
      const extra = checksRun.size > 0 ? `; ${[...checksRun].join(", ")}` : "";
      console.log(`pre-push: patch format and ESLint passed (${linted} source files linted${extra}).`);
    }
  }
} catch (error) {
  console.error(`pre-push: ${error.message}`);
  process.exitCode = 1;
}
