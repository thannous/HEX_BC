// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ALERT_WORKFLOWS } from "../../scripts/tester-army/nightly-alert";
import { criticalSelection, FULL_SELECTION } from "../../scripts/tester-army/journey-selections.mjs";
import { listRepositoryFiles, loadImpactMap, matchesAny } from "../../scripts/tester-army/select-journeys";

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

type Github = { event_name: string; ref: string; run_id: number };

/**
 * What GitHub computes for a workflow value: each `${{ }}` expression evaluated for one event.
 * The expressions of these workflows only use comparisons, `&&`, `||`, `!`, literals and the
 * `github` context, which JavaScript evaluates the same way.
 */
function evaluate(value: string, github: Github): string {
  const text = value.trim().replace(/^(["'])(.*)\1$/u, "$2");
  return text.replace(/\$\{\{(.+?)\}\}/gu, (_, expression: string) =>
    String(new Function("github", "inputs", `return (${expression});`)(github, {})));
}

/** The value of a key of a workflow, at one indentation, within a block that starts at a given line. */
function valueOf(workflow: string, block: RegExp, key: string): string {
  const start = block.exec(workflow);
  if (!start) throw new Error(`No block ${block}.`);
  const value = new RegExp(`^ +${key}: *(.+)$`, "mu").exec(workflow.slice(start.index));
  if (!value) throw new Error(`No ${key} under ${block}.`);
  return value[1];
}

/** The globs of a block list under `paths-ignore` of the push trigger, in either list style. */
function pushPathsIgnored(workflow: string): string[] {
  const push = /^ {2}push:\n((?: {4,}.*\n|\n)+)/mu.exec(workflow)?.[1] ?? "";
  const list = /^ {4}paths-ignore:(?: *\[(.*)\]\n|\n((?: {6,}- .+\n)+))/mu.exec(push);
  if (!list) return [];
  const entries = list[1] !== undefined ? list[1].split(",") : list[2].split("\n").map((line) => line.replace(/^ *- /u, ""));
  return entries.map((entry) => entry.trim().replace(/^(["'])(.*)\1$/u, "$2")).filter(Boolean);
}

const event = (event_name: string, ref = "refs/heads/main", run_id = 1): Github => ({ event_name, ref, run_id });

// The full and calc-v3 campaigns follow each push on main. The account runs 20 jobs at once and a busy
// day brings more than twenty pushes: they must stay one at a time and never be started or superseded
// by a push of documentation only. The critical suite does not follow a push: the full campaign of the
// same commit runs every critical journey (398 of 398 on run 46258570870, 29/11/2026), so a second
// run of them only took seven jobs from the pull requests.
describe("full and calc-v3 campaigns of main after a push", () => {
  const shards = JSON.parse(read("scripts/tester-army/army-shards.json")) as { suites: { full: { maxShards: number } }; calcV3: { maxGroups: number } };
  const campaigns = [
    { file: ".github/workflows/e2e-army-full.yml", job: /^ {2}army-full-shard:$/mu, widest: shards.suites.full.maxShards },
    { file: ".github/workflows/e2e-army-calc-v3.yml", job: /^ {2}army-calc-v3-group:$/mu, widest: shards.calcV3.maxGroups },
  ];

  // rls-matrix carries the pgTAP and RLS checks the Army jobs of a push to main delegate to it: its red runs alert too.
  // So do the Quality Gate of a push, which runs the tests a pull request samples, and the production recovery sweep.
  it("covers exactly the workflows whose red result on main raises the alert", () => {
    expect([...campaigns.map((campaign) => campaign.file), ".github/workflows/e2e-rls-matrix.yml",
      ".github/workflows/quality-gate.yml", ".github/workflows/recover-durable-fallback.yml"].sort())
      .toEqual(Object.values(ALERT_WORKFLOWS).map((workflow) => workflow.file).sort());
  });

  // rls-matrix follows the same pushes as the Army workflows whose database checks it runs (each push run on its own).
  it("runs the critical suite on pull requests, merge groups, and on demand only, its journeys being in the full campaign of a push", () => {
    const critical = read(".github/workflows/e2e-army-critical.yml");
    const triggers = /^on:\n((?: {2,}.*\n|\n)+)/mu.exec(critical)?.[1] ?? "";
    expect(triggers.split("\n").filter((line) => /^ {2}\w+:/u.test(line)).map((line) => line.trim())).toEqual(["workflow_dispatch:", "pull_request:", "merge_group:"]);
    // What the full campaign selects contains what the critical suite selects on its owned stack.
    const journeys = listRepositoryFiles(root).filter((file) => file.endsWith(".e2e.ts"));
    const selected = (globs: readonly string[]) => journeys.filter((file) => matchesAny(file, globs));
    const criticalFiles = selected(criticalSelection(undefined, true));
    expect(criticalFiles.length).toBeGreaterThan(40);
    expect(criticalFiles.filter((file) => !selected(FULL_SELECTION).includes(file))).toEqual([]);
  });

  for (const file of [...campaigns.map((campaign) => campaign.file), ".github/workflows/e2e-rls-matrix.yml"]) {
    const workflow = read(file);

    it(`${file} follows a push to main unless it changes documentation only`, () => {
      expect(valueOf(workflow, /^ {2}push:$/mu, "branches")).toBe("[main]");
      const ignored = pushPathsIgnored(workflow);
      // GitHub starts the workflow when one changed path escapes the ignored globs.
      const starts = (paths: string[]) => paths.some((changed) => !matchesAny(changed, ignored));
      expect(starts(["docs/testing/tester-army-ci.md", "README.md", "src/components/affaires/notes.md"])).toBe(false);
      for (const code of ["src/components/affaires/AffaireHub.tsx", "e2e/army/takeoff/intake-dossier.e2e.ts", "supabase/migrations/1.sql", "package.json"]) {
        expect(starts(["docs/testing/tester-army-ci.md", code]), code).toBe(true);
      }
      // The same documentation paths as the critical selection of a push: one definition of "documentation only".
      const { docs } = loadImpactMap(root).map;
      for (const sample of ["docs/a.md", "docs/deep/b.png", "AGENTS.md", "src/x/y.md", "src/x/y.ts", "docs.ts", ".github/workflows/a.yml"]) {
        expect(matchesAny(sample, ignored), sample).toBe(matchesAny(sample, docs));
      }
    });
  }

  for (const file of campaigns.map((campaign) => campaign.file)) {
    const workflow = read(file);

    it(`${file} runs one push campaign at a time and never cancels a running one`, () => {
      const group = (github: Github) => evaluate(valueOf(workflow, /^concurrency:$/mu, "group"), github);
      const cancels = (github: Github) => evaluate(valueOf(workflow, /^concurrency:$/mu, "cancel-in-progress"), github);
      // Every push shares one group: GitHub then keeps one run in progress and the newest pending.
      expect(group(event("push", "refs/heads/main", 1))).toBe(group(event("push", "refs/heads/main", 2)));
      expect(cancels(event("push"))).toBe("false");
      // The scheduled and dispatched campaigns stay outside that queue, each on its own.
      for (const name of ["schedule", "workflow_dispatch"]) {
        expect(group(event(name, "refs/heads/main", 1)), name).not.toBe(group(event(name, "refs/heads/main", 2)));
        expect(group(event(name)), name).not.toBe(group(event("push")));
        expect(cancels(event(name)), name).toBe("false");
      }
      // A pull request keeps its own group per branch, where a new push replaces the run in progress.
      expect(group(event("pull_request", "refs/pull/1/merge", 1))).toBe(group(event("pull_request", "refs/pull/1/merge", 2)));
      expect(group(event("pull_request", "refs/pull/1/merge"))).not.toBe(group(event("pull_request", "refs/pull/2/merge")));
      expect(group(event("pull_request", "refs/pull/1/merge"))).not.toBe(group(event("push")));
      expect(cancels(event("pull_request", "refs/pull/1/merge"))).toBe("true");
    });
  }

  for (const { file, job, widest } of campaigns) {
    const workflow = read(file);

    // The full campaign of a push runs its shards together: it carries the critical journeys of that push, whose
    // verdict must not wait for three waves. calc-v3 stays two groups wide.
    it(`${file} bounds the width of a push campaign and runs the others at full width`, () => {
      const width = (github: Github) => Number(evaluate(valueOf(workflow, job, "max-parallel"), github));
      expect(width(event("push"))).toBe(file.endsWith("e2e-army-full.yml") ? widest : 2);
      // Elsewhere every planned job may run at once, as before the limit existed.
      for (const name of ["schedule", "workflow_dispatch", "pull_request"]) expect(width(event(name)), name).toBeGreaterThanOrEqual(widest);
      // A red job never cancels the others of the campaign.
      expect(valueOf(workflow, job, "fail-fast")).toBe("false");
    });
  }
});
