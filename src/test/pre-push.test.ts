import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

it("runs repository hygiene on the pushed snapshot without leaking dirty working-tree state", { timeout: 25_000 }, () => {
  withRepository((repo, remote) => {
    copyFileSync(join(root, "scripts/check-repository-hygiene.mjs"), join(repo, "scripts/check-repository-hygiene.mjs"));
    git(repo, "add", "scripts/check-repository-hygiene.mjs");
    git(repo, "commit", "-m", "Add repository hygiene script");
    git(repo, "push", "--no-verify", "origin", "main");

    // Clean commit + dirty local secret in working tree: push must succeed because snapshot is isolated.
    writeFileSync(join(repo, "docs.md"), "# Clean doc\n");
    git(repo, "add", "docs.md");
    git(repo, "commit", "-m", "Add clean doc");
    const cleanCommit = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, ".env.local"), "SECRET=local-only\n");
    const allowed = git(repo, "push", "origin", "HEAD:refs/heads/topic-hygiene");
    expect(allowed).toContain("repository hygiene");
    expect(git(remote, "rev-parse", "refs/heads/topic-hygiene")).toBe(cleanCommit);
    rmSync(join(repo, ".env.local"));

    // Committed secret + removed in working tree without committing: push must still be refused.
    const fakeToken = ["ghp_", "A".repeat(40)].join("");
    writeFileSync(join(repo, "leak.txt"), `${fakeToken}\n`);
    git(repo, "add", "leak.txt");
    git(repo, "commit", "-m", "Commit secret");
    writeFileSync(join(repo, "leak.txt"), "scrubbed only in working tree\n");
    const refused = callGit(repo, "push", "origin", "HEAD:refs/heads/topic-hygiene");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("Repository hygiene failed");
    expect(refused.stderr).toContain("leak.txt");
    expect(git(remote, "rev-parse", "refs/heads/topic-hygiene")).toBe(cleanCommit);
  });
});

it("runs supabase migration git-guard only when migrations change and blocks immutable edits", { timeout: 30_000 }, () => {
  withRepository((repo, remote) => {
    mkdirSync(join(repo, "src/test"), { recursive: true });
    mkdirSync(join(repo, "supabase/migrations"), { recursive: true });
    copyFileSync(join(root, "scripts/guard-supabase-migrations.ts"), join(repo, "scripts/guard-supabase-migrations.ts"));
    copyFileSync(join(root, "src/test/supabase-migration-git-guard.ts"), join(repo, "src/test/supabase-migration-git-guard.ts"));
    copyFileSync(join(root, "src/test/supabase-migrations.ts"), join(repo, "src/test/supabase-migrations.ts"));
    writeFileSync(join(repo, "supabase/config.toml"), "[db.seed]\nenabled = false\n[db.migrations]\n");
    writeFileSync(
      join(repo, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    );
    const initialSql = "select 1;\n";
    const initialName = "20260101000000_initial.sql";
    const tombstoneName = "20260718014058_protect_takeoff_replace_with_recovery.sql";
    writeFileSync(join(repo, "supabase/migrations", initialName), initialSql);
    writeFileSync(join(repo, "supabase/migrations", tombstoneName), "");
    writeFileSync(
      join(repo, "supabase/migrations.manifest.json"),
      JSON.stringify({
        algorithm: "sha256",
        migrations: {
          [initialName]: createHash("sha256").update(initialSql).digest("hex"),
          [tombstoneName]: createHash("sha256").update("").digest("hex"),
        },
      }, null, 2) + "\n",
    );
    git(repo, "add", ".");
    git(repo, "commit", "-m", "Add baseline migration");
    git(repo, "push", "--no-verify", "origin", "main");

    // Non-migration change: migration guard is NOT triggered.
    writeFileSync(join(repo, "feature.mjs"), "export const x = 1;\n");
    git(repo, "add", "feature.mjs");
    git(repo, "commit", "-m", "Non-migration change");
    const nonMigCommit = git(repo, "rev-parse", "HEAD");
    const nonMigOut = git(repo, "push", "origin", "HEAD:refs/heads/topic-mig");
    expect(nonMigOut).not.toContain("migration git-guard");
    expect(git(remote, "rev-parse", "refs/heads/topic-mig")).toBe(nonMigCommit);

    // Modifying a deployed migration must be refused even if reverted in the working tree.
    const editedSql = "select 2;\n";
    writeFileSync(join(repo, "supabase/migrations", initialName), editedSql);
    writeFileSync(
      join(repo, "supabase/migrations.manifest.json"),
      JSON.stringify({
        algorithm: "sha256",
        migrations: {
          [initialName]: createHash("sha256").update(editedSql).digest("hex"),
          [tombstoneName]: createHash("sha256").update("").digest("hex"),
        },
      }, null, 2) + "\n",
    );
    git(repo, "add", "supabase");
    git(repo, "commit", "-m", "Mutate deployed migration");
    // Revert in working tree (uncommitted) to prove snapshot isolation.
    writeFileSync(join(repo, "supabase/migrations", initialName), initialSql);
    const refused = callGit(repo, "push", "origin", "HEAD:refs/heads/topic-mig");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("deployed migration is immutable");
    expect(git(remote, "rev-parse", "refs/heads/topic-mig")).toBe(nonMigCommit);

    // Reset back to nonMigCommit and add a valid append-only migration + manifest entry.
    git(repo, "reset", "--hard", nonMigCommit);
    const nextSql = "select 3;\n";
    const nextName = "20260719000000_append_only.sql";
    writeFileSync(join(repo, "supabase/migrations", nextName), nextSql);
    writeFileSync(
      join(repo, "supabase/migrations.manifest.json"),
      JSON.stringify({
        algorithm: "sha256",
        migrations: {
          [initialName]: createHash("sha256").update(initialSql).digest("hex"),
          [tombstoneName]: createHash("sha256").update("").digest("hex"),
          [nextName]: createHash("sha256").update(nextSql).digest("hex"),
        },
      }, null, 2) + "\n",
    );
    git(repo, "add", "supabase");
    git(repo, "commit", "-m", "Add append-only migration");
    const validMigCommit = git(repo, "rev-parse", "HEAD");
    const allowed = git(repo, "push", "origin", "HEAD:refs/heads/topic-mig");
    expect(allowed).toContain("migration git-guard");
    expect(git(remote, "rev-parse", "refs/heads/topic-mig")).toBe(validMigCommit);

    // The branch already exists on the remote. Its unapplied migration can
    // still be restamped while the immutable migrations on main stay put.
    const restamped = "20260720000000_append_only.sql";
    renameSync(join(repo, "supabase/migrations", nextName), join(repo, "supabase/migrations", restamped));
    const manifest = join(repo, "supabase/migrations.manifest.json");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace(nextName, restamped));
    git(repo, "add", "supabase");
    git(repo, "commit", "-m", "Restamp the unapplied topic migration");
    const restampedCommit = git(repo, "rev-parse", "HEAD");
    expect(git(repo, "push", "origin", "HEAD:refs/heads/topic-mig")).toContain("migration git-guard");
    expect(git(remote, "rev-parse", "refs/heads/topic-mig")).toBe(restampedCommit);

    mkdirSync(join(repo, "docs/testing"), { recursive: true });
    const index = join(repo, "docs/testing/shared-supabase-applications.json");
    writeFileSync(index, JSON.stringify({ applications: [{ migrations: [restamped.slice(0, -4)] }] }));
    git(repo, "add", "docs");
    git(repo, "commit", "-m", "Record the topic migration as applied");
    git(repo, "push", "origin", "HEAD:refs/heads/topic-mig");
    const appliedCommit = git(repo, "rev-parse", "HEAD");

    const changed = "20260721000000_append_only.sql";
    renameSync(join(repo, "supabase/migrations", restamped), join(repo, "supabase/migrations", changed));
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace(restamped, changed));
    writeFileSync(index, JSON.stringify({ applications: [] }));
    git(repo, "add", "supabase", "docs");
    git(repo, "commit", "-m", "Try to restamp a shared migration");
    const changedCommit = git(repo, "rev-parse", "HEAD");
    const appliedRefusal = callGit(repo, "push", "origin", "HEAD:refs/heads/topic-mig");
    expect(appliedRefusal.status).toBe(1);
    expect(appliedRefusal.stderr).toContain("shared migration is immutable");
    expect(git(remote, "rev-parse", "refs/heads/topic-mig")).toBe(appliedCommit);

    // Merge the migration onto main with a different SHA, without an application receipt.
    git(repo, "push", "--no-verify", "origin", `${restampedCommit}:refs/heads/squashed-topic`);
    git(repo, "switch", "--detach", "origin/main");
    git(repo, "restore", `--source=${restampedCommit}`, "--", "supabase");
    git(repo, "add", "supabase");
    git(repo, "commit", "-m", "Squash the migration onto main");
    git(repo, "push", "--no-verify", "origin", "HEAD:refs/heads/main");
    git(repo, "switch", "--detach", nonMigCommit);
    const mergedRefusal = callGit(repo, "push", "origin", `${changedCommit}:refs/heads/squashed-topic`);
    expect(mergedRefusal.status).toBe(1);
    expect(mergedRefusal.stderr).toContain("deployed migration is immutable");
    expect(git(remote, "rev-parse", "refs/heads/squashed-topic")).toBe(restampedCommit);

    // The branch being pushed has the current main. The checkout still points at
    // its older history, which must not turn main's migration into a new addition.
    git(repo, "switch", "-c", "rebased-topic", "origin/main");
    const newest = "20260722000000_new_work.sql";
    writeFileSync(join(repo, "supabase/migrations", newest), nextSql);
    const rebasedManifest = JSON.parse(readFileSync(manifest, "utf8"));
    rebasedManifest.migrations[newest] = createHash("sha256").update(nextSql).digest("hex");
    writeFileSync(manifest, JSON.stringify(rebasedManifest, null, 2) + "\n");
    git(repo, "add", "supabase");
    git(repo, "commit", "-m", "Add newer migration on current main");
    const rebasedTip = git(repo, "rev-parse", "HEAD");
    git(repo, "switch", "--detach", nonMigCommit);
    expect(git(repo, "push", "origin", "rebased-topic:refs/heads/rebased-topic")).toContain("migration git-guard");
    expect(git(remote, "rev-parse", "refs/heads/rebased-topic")).toBe(rebasedTip);
  });
});

it("runs typecheck in root on clean HEAD for cache reuse, isolates in snapshot when dirty, and skips for non-TS changes", { timeout: 25_000 }, () => {
  withRepository((repo, remote) => {
    const cwdLog = join(repo, "..", "typecheck-cwd.log");
    writeFileSync(join(repo, "tsconfig.json"), '{"compilerOptions":{"noEmit":true}}\n');
    writeFileSync(
      join(repo, "scripts/typecheck.mjs"),
      [
        'import fs from "node:fs";',
        `fs.appendFileSync(${JSON.stringify(cwdLog)}, process.cwd() + "\\n");`,
        'const source = fs.existsSync("feature.ts") ? fs.readFileSync("feature.ts", "utf8") : "";',
        'if (source.includes("TYPE_ERROR")) { process.stderr.write("simulated type error\\n"); process.exit(1); }',
      ].join("\n") + "\n",
    );
    git(repo, "add", "tsconfig.json", "scripts/typecheck.mjs");
    git(repo, "commit", "-m", "Add typecheck fixture");
    git(repo, "push", "--no-verify", "origin", "main");

    // 1. Non-TS change skips typecheck completely.
    writeFileSync(join(repo, "README.md"), "# Doc only\n");
    git(repo, "add", "README.md");
    git(repo, "commit", "-m", "Doc change");
    const docOut = git(repo, "push", "origin", "HEAD:refs/heads/topic-tc");
    expect(docOut).not.toContain("typecheck");
    expect(callGit(repo, "rev-parse", "HEAD").stdout.trim()).toBe(git(remote, "rev-parse", "refs/heads/topic-tc"));

    // 2. Clean HEAD with TS change runs typecheck in root (enabling TS7 receipt reuse).
    writeFileSync(join(repo, "feature.ts"), "export const ok = 1;\n");
    git(repo, "add", "feature.ts");
    git(repo, "commit", "-m", "Add valid TS");
    const cleanTip = git(repo, "rev-parse", "HEAD");
    const cleanOut = git(repo, "push", "origin", "HEAD:refs/heads/topic-tc");
    expect(cleanOut).toContain("typecheck");
    const loggedCwdsAfterClean = readFileSync(cwdLog, "utf8").trim().split("\n");
    expect(realpathSync(loggedCwdsAfterClean.at(-1)!)).toBe(realpathSync(repo));

    // 3. Committed TS error + uncommitted fix in working tree: must run inside snapshot and refuse push.
    writeFileSync(join(repo, "feature.ts"), "export const bad = TYPE_ERROR;\n");
    git(repo, "add", "feature.ts");
    git(repo, "commit", "-m", "Commit TS error");
    writeFileSync(join(repo, "feature.ts"), "export const fixedLocally = 1;\n");
    const refused = callGit(repo, "push", "origin", "HEAD:refs/heads/topic-tc");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("simulated type error");
    const loggedCwdsAfterDirty = readFileSync(cwdLog, "utf8").trim().split("\n");
    const dirtyCwd = loggedCwdsAfterDirty.at(-1)!;
    expect(dirtyCwd).not.toBe(realpathSync(repo));
    expect(dirtyCwd).toContain("mergeone-pre-push-");
    expect(git(remote, "rev-parse", "refs/heads/topic-tc")).toBe(cleanTip);
  });
});

it("waits for child checks and reports both failures when ESLint throws during config load", { timeout: 25_000 }, () => {
  withRepository((repo, remote) => {
    writeFileSync(join(repo, "tsconfig.json"), '{"compilerOptions":{"noEmit":true}}\n');
    writeFileSync(
      join(repo, "scripts/typecheck.mjs"),
      [
        'setTimeout(() => { process.stderr.write("child typecheck finished after eslint throw\\n"); process.exit(1); }, 150);',
      ].join("\n") + "\n",
    );
    git(repo, "add", "tsconfig.json", "scripts/typecheck.mjs");
    git(repo, "commit", "-m", "Add delayed failing typecheck fixture");
    git(repo, "push", "--no-verify", "origin", "main");

    writeFileSync(join(repo, "eslint.config.mjs"), 'throw new Error("broken eslint config");\n');
    writeFileSync(join(repo, "broken.ts"), "export const x = 1;\n");
    git(repo, "add", "eslint.config.mjs", "broken.ts");
    git(repo, "commit", "-m", "Break eslint config alongside failing typecheck");

    const refused = callGit(repo, "push", "origin", "HEAD:refs/heads/topic-throw");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("broken eslint config");
    expect(refused.stderr).toContain("child typecheck finished after eslint throw");
    expect(callGit(remote, "show-ref", "--verify", "--quiet", "refs/heads/topic-throw").status).toBe(1);
  });
});

it("refuses a value outside the design tokens before publishing the branch", { timeout: 25_000 }, () => {
  withRepository((repo, remote) => {
    mkdirSync(join(repo, "config"));
    mkdirSync(join(repo, "src/styles"), { recursive: true });
    mkdirSync(join(repo, "src/app"), { recursive: true });
    // The script and the few files it always reads (stylesheets, test and text settings), as in the repository.
    for (const file of ["scripts/check-conventions.mjs", "scripts/design-token-check.mjs", "src/styles/estimate-frozen.css",
      "src/app/globals.css", "src/styles/shadcn-bridge.css", "config/vitest-include.json", "config/agent-text-budgets.json"]) {
      copyFileSync(join(root, file), join(repo, file));
    }
    writeFileSync(join(repo, "config/lint-baselines.json"), "{}\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "Add the conventions check");
    git(repo, "push", "--no-verify", "origin", "main");

    writeFileSync(join(repo, "src/Bar.tsx"), 'export const Bar = () => <div className="flex gap-2" />;\n');
    git(repo, "add", "src/Bar.tsx");
    git(repo, "commit", "-m", "Add a bar");
    const allowedCommit = git(repo, "rev-parse", "HEAD");
    expect(git(repo, "push", "origin", "HEAD:refs/heads/topic-tokens")).toContain("conventions");

    writeFileSync(join(repo, "src/Bar.tsx"), 'export const Bar = () => <div className="flex gap-1.5" />;\n');
    git(repo, "commit", "-am", "Space the bar off the scale");
    const refused = callGit(repo, "push", "origin", "HEAD:refs/heads/topic-tokens");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("gap-1.5 is outside the design tokens");
    expect(git(remote, "rev-parse", "refs/heads/topic-tokens")).toBe(allowedCommit);
  });
});
