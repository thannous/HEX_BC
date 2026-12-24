// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { RECEIPT_PATH } from "../../scripts/ci-migration-receipt.mjs";
import { planVitest } from "../../scripts/ci-vitest-plan.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

const migration = "20261201000000_example";
const entry = { date: "2026-12-10", title: "Exemple", checks: ["Vérifié"], migrations: [migration] };

function candidate(index: object, mixed = false, reader = false) {
  const root = mkdtempSync(join(tmpdir(), "ci-receipt-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "CI");
  git("config", "user.email", "test@example.test");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", "/dev/null");
  mkdirSync(join(root, "docs/testing"), { recursive: true });
  mkdirSync(join(root, "supabase/migrations"), { recursive: true });
  writeFileSync(join(root, RECEIPT_PATH), JSON.stringify({ applications: [], description: "registre" }));
  writeFileSync(join(root, "supabase/migrations", migration + ".sql"), "select 1;\r\n");
  if (reader) writeFileSync(join(root, "reader.ts"), 'export { RECEIPT_PATH } from "./scripts/ci-migration-receipt.mjs";');
  writeFileSync(join(root, "supabase/migrations.manifest.json"), JSON.stringify({
    algorithm: "sha256", migrations: { [migration + ".sql"]: createHash("sha256").update("select 1;\n").digest("hex") },
  }));
  git("add", "."); git("commit", "-qm", "base"); git("switch", "-qc", "candidate");
  writeFileSync(join(root, RECEIPT_PATH), JSON.stringify(index));
  if (mixed) writeFileSync(join(root, "other.ts"), "export {};");
  git("add", "."); git("commit", "-qm", "receipt");
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "main"); git("merge", "--no-ff", "-qm", "test merge", head);
  return (overrides = {}) => planVitest({ ...process.env, EVENT_NAME: "pull_request", PR_HEAD_SHA: head, ...overrides }, root);
}

it("limits receipt proofs to the isolated, validated append on the tested merge", () => {
  const plan = candidate({ applications: [entry], description: "registre" });
  expect(plan()).toMatchObject({ receipt: true, jsdom: "changed", node: [1, 2] });
  for (const env of [{ ARMY_FULL_LABEL: "true" }, { PR_HEAD_SHA: "a".repeat(40) }, { EVENT_NAME: "merge_group" }]) {
    expect(plan(env)).toEqual({ node: [1, 2], nodeFiles: [], jsdom: "full", jsdomFiles: [] });
  }
});
it("routes mixed changes and edits to metadata through the ordinary suites", () => {
  expect(candidate({ applications: [entry], description: "registre" }, true)().receipt).not.toBe(true);
  expect(candidate({ applications: [entry], description: "modifié" })()).toEqual({ node: [1, 2], nodeFiles: [], jsdom: "changed", jsdomFiles: [] });
  expect(candidate({ applications: [entry], description: "registre" }, false, true)().receipt).toBe(false);
});
it.each([null, { ...entry, receipt: ["old.json"], migrations: null }, { ...entry, migrations: ["20261201000000_absent"] }, { ...entry, checks: [] }, { ...entry, date: "2026-02-31" }])(
  "rejects an invalid appended receipt", (invalid) => {
    expect(() => candidate({ applications: [invalid], description: "registre" })()).toThrow();
  });
