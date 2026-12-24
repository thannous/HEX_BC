// Guardrail for the impact selection of TesterArmy critical journeys
// (scripts/tester-army/select-journeys.ts, docs/testing/tester-army-ci.md).
//
// A pull request now runs only the journeys its files reach, so the selection
// itself becomes part of the evidence. Ways it can silently lose coverage,
// each pinned below:
// 1. the runner (e2e.config.ts) and the selector run different journeys, or a
//    journey the CI runs is reached by no rule of the map, so only an edit of
//    the journey file itself selects it: the selector itself must then run
//    the full suite, since this guard alone cannot block a merge;
// 2. a rule names a journey the CI no longer runs (renamed, deleted);
// 3. the map names a path that no longer exists (renamed journey, deleted
//    route): its rule matches nothing and the impact it described is lost;
// 4. a fail-safe default weakens: a shared-core path, an unknown, deleted or
//    unmapped path, an empty diff, an unknown event, a git error or a code push
//    stops forcing the full suite;
// 5. a dependency of the shared core (root layout, auth, calculation engine,
//    journey fixtures) is treated as a local change;
// 6. a journey reads a fixture by path that the map does not route to it;
// 7. the workflow skips the journeys for anything but an explicit "none", or
//    leaks the worker count or the build-cache save outside their scope;
// 8. a takeoff journey (e2e/army/takeoff/**, run only by the full selection)
//    that a pull request reaches is not run by its CI: reached by no rule,
//    dropped when the selector is unsure, skipped by the takeoff job for
//    anything but an explicit "none", or listed in a form (a subfolder, for
//    example) the runner's full --files refuses before running anything.
// 9. the partition of a selection into parallel shard jobs (army-shards.json,
//    planShards) loses or doubles a journey: a selected file in no shard or in
//    two, a shard without the login setup or without an authenticated business
//    journey (the runner refuses it), a plan that depends on the order of its
//    input, a list the runner's --files would refuse or that cannot be
//    established still sharded instead of one shard running the runner's own
//    whole suite, a nightly full listing other than the runner's full
//    selection in the working tree (an unregistered journey would never run),
//    or a matrix output the workflow cannot read.
// 10. two journeys that each start their own cold development server
//    (army-shards.json neverTogether: the two chatgpt-local files) planned in
//    one shard, where its two workers would compile both servers at once on
//    one runner: because another file outweighs them, because their measured
//    seconds fit one shard, or because the list names a file no suite runs.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  MAP_PATH,
  buildSourceGraph,
  classifyPath,
  decisionSkipped,
  expandJourneys,
  globToRegExp,
  isEntryPoint,
  listRepositoryFiles,
  loadImpactMap,
  loadShardDurations,
  matchesAny,
  planFullSuite,
  planShards,
  referenceMatchesRoute,
  reverseClosure,
  scanApiReferences,
  selectFromRepository,
  selectJourneys,
  selectionJourneys,
  shardMatrix,
  validateImpactMap,
  validateShardDurations,
  withSuiteJourneys,
  type ImpactMap,
  type ShardDurations,
  type ShardPlan,
  type SourceGraph,
  type StoredImpactMap,
} from "../../scripts/tester-army/select-journeys";
import { CRITICAL_JOURNEY_FILE, FULL_JOURNEY_FILE, FULL_ONLY_JOURNEY_FILE } from "../../scripts/tester-army/journey-files.mjs";

const root = process.cwd();
const SELECTOR = "scripts/tester-army/select-journeys.ts";

// Owner decision of 17/10/2026: these paths always run the full suite.
const REQUIRED_FULL = [
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "tsconfig.json",
  "e2e.config.ts",
  "scripts/tester-army/journey-selections.mjs",
  "e2e/army/critical/fixtures.ts",
  "scripts/run-tester-army-ci.ts",
  "scripts/run-tester-army.mjs",
  "scripts/tester-army/select-journeys.ts",
  "scripts/tester-army/army-impact-map.json",
  "scripts/tester-army/build-local.mjs",
  "scripts/tester-army/local-runtime-build.mjs",
  "scripts/next-build.mjs",
  "scripts/next-build-env.mjs",
  "src/proxy.ts",
  "src/app/layout.tsx",
  "src/lib/auth/server.ts",
  "src/lib/estimate-calculations.ts",
  "src/lib/estimates/document-section-totals.ts",
  "src/types/database.ts",
  "supabase/migrations/29991231000000_new_migration.sql",
] as const;

let map: ImpactMap;
let files: string[];
let fileSet: Set<string>;
let graph: SourceGraph;
/** The journey files the runner runs for the CI critical suite (a loopback backend) and for the full selection. */
let criticalSuite: string[];
let fullSelection: string[];

/** The journey files of this tree that e2e.config.ts runs for an environment, the configuration loaded as the e2e CLI loads it. */
async function runnerJourneys(environment: Record<string, string>): Promise<string[]> {
  vi.resetModules();
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  try {
    const { tests } = (await import("../../e2e.config")).default;
    return selectionJourneys(typeof tests === "string" ? [tests] : tests, files);
  } finally {
    vi.unstubAllEnvs();
  }
}

beforeAll(async () => {
  files = listRepositoryFiles(root);
  map = loadImpactMap(root, files).map;
  fileSet = new Set(files);
  graph = buildSourceGraph(root, map, files);
  const critical = { E2E_ARMY_SUITE: "critical", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" };
  criticalSuite = await runnerJourneys(critical);
  fullSelection = await runnerJourneys({ ...critical, E2E_ARMY_CRITICAL_SELECTION: "full" });
});

function select(paths: string[], event = "pull_request") {
  return selectJourneys({ map, graph, event, paths });
}

/** Brace alternatives expanded; only patterns without * or ? remain literal paths. */
function expandBraces(glob: string): string[] {
  const start = glob.indexOf("{");
  if (start === -1) return [glob];
  const end = glob.indexOf("}", start);
  return glob.slice(start + 1, end).split(",")
    .flatMap((alternative) => expandBraces(`${glob.slice(0, start)}${alternative}${glob.slice(end + 1)}`));
}

function mapGlobs(): Array<{ where: string; glob: string }> {
  return [
    ...map.docs.map((glob) => ({ where: "docs", glob })),
    ...map.nonRuntime.map((glob) => ({ where: "nonRuntime", glob })),
    ...map.full.map((glob) => ({ where: "full", glob })),
    ...map.rules.flatMap((rule) => rule.paths.map((glob) => ({ where: `rule ${rule.id}`, glob }))),
  ];
}

// The former chatgpt-local.e2e.ts, split so that no single file sets the duration of the Critical check.
const CHATGPT_TAKEOFF = "e2e/army/local/chatgpt-local-takeoff.e2e.ts";
const CHATGPT_DECISIONS = "e2e/army/local/chatgpt-local-decisions.e2e.ts";
// 30/11/2026: the two longest (decisions, intake-documents) are split again: assistant and intake-transcription.
const CHATGPT_ASSISTANT = "e2e/army/local/chatgpt-local-assistant.e2e.ts";
const CHATGPT_INTAKE = [
  "e2e/army/local/chatgpt-local-intake-confirmation.e2e.ts",
  "e2e/army/local/chatgpt-local-intake-refusals.e2e.ts",
  "e2e/army/local/chatgpt-local-intake-launch.e2e.ts",
  "e2e/army/local/chatgpt-local-intake-documents.e2e.ts",
  "e2e/army/local/chatgpt-local-intake-recovery.e2e.ts",
  "e2e/army/local/chatgpt-local-intake-reread.e2e.ts",
  "e2e/army/local/chatgpt-local-intake-transcription.e2e.ts",
];
const CHATGPT_JOURNEYS = [CHATGPT_ASSISTANT, CHATGPT_DECISIONS, ...CHATGPT_INTAKE, CHATGPT_TAKEOFF];

// Owner request of 18/10/2026: the takeoff (métré) journeys join the map.
const TAKEOFF_GLOB = "e2e/army/takeoff/**/*.e2e.ts";
const TEAM_B = "e2e/army/takeoff/team-b-user-stories.e2e.ts";

/** The takeoff journeys the runner's full selection runs. */
function takeoffJourneys(): string[] {
  return fullSelection.filter((file) => globToRegExp(TAKEOFF_GLOB).test(file));
}

/** The map without the rules that reach a journey. */
function unreached(journey: string): ImpactMap {
  return { ...map, rules: map.rules.filter((rule) => !expandJourneys(map, rule.journeys).includes(journey) || rule.journeys.includes("*")) };
}

describe("TesterArmy critical impact map", () => {
  it("links the item table contract to the items endpoint without reaching vertical detection", () => {
    const contract = "src/lib/takeoff/item-table-contracts.ts";
    const routes = [...graph.apiCallers].filter(([, callers]) => callers.has(contract)).map(([route]) => route);
    expect(routes).toContain("src/app/api/affaires/[projectId]/takeoff/items/route.ts");
    expect(routes).not.toContain("src/app/api/affaires/[projectId]/takeoff/reperage/detect/route.ts");
  });

  it("links the DCE client to its upload route without making it a caller of every affaire API", () => {
    const client = "src/lib/affaires/dce-client.ts";
    const routes = [...graph.apiCallers].filter(([, callers]) => callers.has(client)).map(([route]) => route);
    expect(routes).toEqual(["src/app/api/affaires/[projectId]/intake/dce/route.ts"]);
  });

  it("keeps the DPGF interceptor and material request client on the routes they use", () => {
    const callers = (path: string) => graph.apiCallers.get(`src/app/api/affaires/[projectId]/${path}/route.ts`);
    const editor = "e2e/army/critical/editor-idle-requests.e2e.ts";
    const material = "src/lib/material-requests/client.ts";
    expect(callers("dpgf-source")).toContain(editor);
    expect(callers("material-requests")).toContain(material);
    expect(callers("material-requests/[requestId]/files/complete")).toContain(material);
    const detection = callers("takeoff/reperage/detect");
    expect(detection).toContain("src/components/takeoff/reperage/DetectedPassages.tsx");
    for (const unrelated of [editor, material]) expect(detection).not.toContain(unrelated);
  });

  it("matches a rooted browser request to the handler, including dynamic and catch-all routes", () => {
    const [reference] = scanApiReferences('await page.browser.route("/api/projects/demo/source?view=short", handler)');
    expect(reference).toEqual({ segments: ["projects", "demo", "source"], scope: "endpoint" });
    for (const route of ["projects/[id]/source", "projects/[id]/[name]", "projects/[...path]", "projects/[id]/source/[[...rest]]"]) {
      expect(referenceMatchesRoute(reference, route.split("/"), false)).toBe(true);
    }
    for (const route of ["projects/[id]/other", "projects/[id]/source/detail", "projects/team/[id]/source"]) {
      expect(referenceMatchesRoute(reference, route.split("/"), false)).toBe(false);
    }
  });

  it.each([
    ['browser.route("**/api/projects/*/source", handler)', ["projects"]],
    ['browser.waitForResponse("**/api/projects/*/source?active".replace("source", "other"))', []],
    ['browser.unroute("**/api/projects/**/source")', ["projects"]],
    ['browser.route("**/api/projects/{one,two}/source", handler)', ["projects"]],
    ['browser.waitForResponse("**/api/projects/report" + suffix)', ["projects"]],
    ['browser.waitForRequest("**/api/proj" + suffix)', []],
    ['browser.route("**/api/**", handler)', []],
  ] as const)("keeps the known family for %s", (source, segments) => {
    expect(scanApiReferences(source)).toEqual([{ segments, scope: "family" }]);
  });

  it("rebuilds the import and API edges after a source file changes", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-graph-source-"));
    try {
      const source = "src/client.ts";
      const fixtureMap: ImpactMap = {
        ...map,
        runnerEntries: [],
        graph: { ...map.graph, apiCallers: [source], apiCallersExcluded: [], importersExcluded: [] },
      };
      const nested = "src/app/api/one/fixed/child/route.ts";
      const paths = [source, "src/lib/one.ts", "src/lib/two.ts", "src/app/api/one/route.ts", "src/app/api/two/route.ts", nested];
      for (const file of paths) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
        fs.writeFileSync(path.join(directory, file), "");
      }
      const select = (name: string) => {
        fs.writeFileSync(path.join(directory, source), `import "@/lib/${name}"; fetch("/api/${name}");`);
        return buildSourceGraph(directory, fixtureMap, paths);
      };

      const before = select("one");
      expect(before.imports.get(source)).toEqual(new Set(["src/lib/one.ts"]));
      expect(before.apiCallers.get("src/app/api/one/route.ts")).toEqual(new Set([source]));
      const after = select("two");
      expect(after.imports.get(source)).toEqual(new Set(["src/lib/two.ts"]));
      expect(after.apiCallers.get("src/app/api/one/route.ts")).toBeUndefined();
      expect(after.apiCallers.get("src/app/api/two/route.ts")).toEqual(new Set([source]));

      fs.writeFileSync(path.join(directory, source), 'browser.waitForResponse("**/api/one")');
      const collection = buildSourceGraph(directory, fixtureMap, paths);
      expect(collection.apiCallers.get("src/app/api/one/route.ts")).toEqual(new Set([source]));
      expect(collection.apiCallers.has(nested)).toBe(false);
      fs.writeFileSync(path.join(directory, source), 'browser.route("/api/one/fixed", handler)');
      expect(buildSourceGraph(directory, fixtureMap, paths).apiCallers.has(nested)).toBe(false);
      fs.writeFileSync(path.join(directory, source), 'browser.route("**/api/one/**", handler)');
      const watched = buildSourceGraph(directory, fixtureMap, paths);
      expect(watched.apiCallers.get(nested)).toEqual(new Set([source]));
      expect(isEntryPoint(watched, nested)).toBe(true);
      expect(classifyPath(fixtureMap, watched, nested, "pull_request").class).toBe("unmapped");
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("is structurally valid and names only existing paths", () => {
    expect(validateImpactMap(map, (file) => fileSet.has(file))).toEqual([]);
    const stale: string[] = [];
    for (const { where, glob } of mapGlobs()) {
      const alternatives = expandBraces(glob);
      // Every literal path exists; a wildcard glob matches at least one file.
      for (const literal of alternatives.filter((pattern) => !/[*?]/u.test(pattern))) {
        if (!fileSet.has(literal)) stale.push(`${where}: ${literal}`);
      }
      const patterns = alternatives.filter((pattern) => /[*?]/u.test(pattern));
      if (patterns.length && !files.some((file) => patterns.some((pattern) => globToRegExp(pattern).test(file)))) {
        stale.push(`${where}: ${glob}`);
      }
    }
    expect(stale).toEqual([]);
  });

  it("refuses a journey list stored in the map, which the selection would ignore", () => {
    const stored = JSON.parse(fs.readFileSync(path.join(root, MAP_PATH), "utf8")) as StoredImpactMap;
    expect(withSuiteJourneys(stored, files)).toEqual(map);
    expect(() => withSuiteJourneys({ ...stored, suite: { ...stored.suite, journeys: map.suite.journeys } } as StoredImpactMap, files))
      .toThrow("stores suite.journeys");
    expect(() => withSuiteJourneys({ ...stored, fullOnly: { ...stored.fullOnly, globs: [TAKEOFF_GLOB] } } as StoredImpactMap, files))
      .toThrow("stores fullOnly.globs");
  });

  it("maps exactly the journeys the runner runs for the CI critical suite, each reachable from a rule", () => {
    // The CI stack is loopback, so the local business selection is the one CI runs.
    expect(criticalSuite).toContain("e2e/army/critical/stale-save.e2e.ts");
    expect(criticalSuite).toContain("e2e/army/local/tech-debt-lock-boundaries.e2e.ts");
    expect(map.suite.journeys).toEqual(criticalSuite);
    // The validator, which selectFromRepository runs first, refuses a journey no rule reaches.
    for (const journey of ["e2e/army/critical/dpgf-import.e2e.ts", "e2e/army/local/purchase-readiness.e2e.ts"]) {
      expect(validateImpactMap(unreached(journey), (file) => fileSet.has(file)), journey)
        .toContain(`No rule of the map reaches the journey ${journey}.`);
    }
  });

  it("refuses a critical selection the runner does not know rather than run the default list under its name", async () => {
    const critical = { E2E_ARMY_SUITE: "critical", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" };
    for (const name of ["takeoff", "Full", "constructor"]) {
      await expect(runnerJourneys({ ...critical, E2E_ARMY_CRITICAL_SELECTION: name }), name)
        .rejects.toThrow(`Unknown E2E_ARMY_CRITICAL_SELECTION "${name}": expected full, development or polish.`);
    }
    expect(await runnerJourneys({ ...critical, E2E_ARMY_CRITICAL_SELECTION: "" })).toEqual(criticalSuite);
  });

  it("maps exactly the takeoff journeys only the runner's full selection runs, each reachable from a rule", () => {
    const fullOnly = takeoffJourneys();
    expect(fullOnly).toContain(TEAM_B);
    expect(map.fullOnly.journeys).toEqual(fullOnly);
    expect(fullOnly.filter((journey) => map.suite.journeys.includes(journey))).toEqual([]);
    expect(validateImpactMap(unreached(TEAM_B), (file) => fileSet.has(file))).toContain(`No rule of the map reaches the journey ${TEAM_B}.`);
    // "*" (the application shell) reaches them too.
    expect(expandJourneys(map, ["*"])).toEqual(expect.arrayContaining([...map.suite.journeys, ...fullOnly]));
  });

  it("keeps the owner's shared-core paths on the full suite", () => {
    for (const file of REQUIRED_FULL) {
      expect(matchesAny(file, map.full), `${file} in the full globs`).toBe(true);
      expect(classifyPath(map, graph, file, "pull_request").class, file).toBe("full");
      expect(select([file, "docs/testing/tester-army-ci.md"]).mode, file).toBe("full");
    }
  });

  it("fails safe on unknown, deleted, unmapped or undeterminable changes", () => {
    expect(select(["src/feature-without-rule/new-module.ts"]).mode).toBe("full");
    expect(select(["deleted-root-file.cfg"]).mode).toBe("full");
    expect(select([]).mode).toBe("full");
    expect(select(["docs/README.md"], "workflow_dispatch").mode).toBe("full");
    expect(select(["docs/README.md"], "schedule").mode).toBe("full");
    expect(selectJourneys({ map, graph, event: "pull_request", paths: ["docs/README.md"], forceFull: "label army-full" }).mode)
      .toBe("full");
    // A push skips nothing the pull request did not prove: only docs are skipped.
    expect(select(["src/app/dashboard/estimates/[versionId]/edit/page.tsx"], "push").mode).toBe("full");
    expect(select(["src/app/portal/page.tsx"], "push").mode).toBe("full");
    expect(select(["docs/testing/tester-army-ci.md", "AGENTS.md"], "push").mode).toBe("none");

    // A new entry point (route, page, script) that no rule covers.
    const synthetic: SourceGraph = {
      files: new Set(["src/app/api/new-endpoint/route.ts", "src/lib/new-endpoint.ts"]),
      imports: new Map([["src/app/api/new-endpoint/route.ts", new Set(["src/lib/new-endpoint.ts"])]]),
      importers: new Map([["src/lib/new-endpoint.ts", new Set(["src/app/api/new-endpoint/route.ts"])]]),
      apiCallers: new Map(),
      serverModules: new Set(),
      namedApiRoutes: new Set(),
      runnerClosure: new Set(),
    };
    for (const file of synthetic.files) {
      expect(selectJourneys({ map, graph: synthetic, event: "pull_request", paths: [file] }).mode, file).toBe("full");
    }
  });

  it("follows a route to the browser code that calls it, not to the server code sharing its contract", () => {
    // reader.ts answers route.ts; contract.ts names the route for panel.tsx, and store.ts only imports the contract.
    const importers = { "reader.ts": ["route.ts"], "contract.ts": ["panel.tsx", "store.ts"], "panel.tsx": ["page.tsx"], "store.ts": ["core.ts"] };
    const linked: SourceGraph = {
      files: new Set(["reader.ts", "route.ts", "contract.ts", "panel.tsx", "page.tsx", "store.ts", "core.ts"]),
      imports: new Map(), importers: new Map(Object.entries(importers).map(([file, by]) => [file, new Set(by)])),
      apiCallers: new Map([["route.ts", new Set(["contract.ts"])]]), serverModules: new Set(["route.ts", "store.ts"]),
      namedApiRoutes: new Set(["route.ts"]), runnerClosure: new Set(),
    };
    expect([...reverseClosure(linked, "reader.ts")].sort()).toEqual(["contract.ts", "page.tsx", "panel.tsx", "reader.ts", "route.ts"]);
    // A change of the contract itself still reaches the server code that imports it.
    expect([...reverseClosure(linked, "contract.ts")].sort()).toEqual(["contract.ts", "core.ts", "page.tsx", "panel.tsx", "store.ts"]);
    // The real graph knows both kinds.
    expect(graph.serverModules.has("src/lib/supabase/service-role.ts")).toBe(true);
    expect(graph.serverModules.has("src/app/api/health/route.ts")).toBe(true);
    expect(graph.serverModules.has("src/components/DashboardShell.tsx")).toBe(false);
  });

  it("runs the full suite when the CI runs a journey no rule reaches, or a rule names one the CI no longer runs", () => {
    // A filtered run would otherwise skip that journey and still be recorded as
    // a passing filtered-critical proof (a merge is not blocked by this guard).
    const editor = ["src/app/dashboard/estimates/[versionId]/edit/page.tsx"];
    expect(selectFromRepository(root, { event: "pull_request", paths: editor, repositoryFiles: files }).mode).toBe("files");

    const unmapped = "e2e/army/critical/zz-unmapped-journey.e2e.ts";
    const added = selectFromRepository(root, { event: "pull_request", paths: editor, repositoryFiles: [...files, unmapped] });
    expect(added).toMatchObject({ mode: "full", files: [] });
    expect(added.reason).toMatch(/^fail-safe: Invalid impact map: /u);
    expect(added.reason).toContain(unmapped);

    const removedJourney = "e2e/army/critical/dpgf-import.e2e.ts";
    const removed = selectFromRepository(root, {
      event: "pull_request", paths: editor, repositoryFiles: files.filter((file) => file !== removedJourney),
    });
    expect(removed.mode).toBe("full");
    expect(removed.reason).toContain(removedJourney);
  });

  it("escalates every dependency of the shared core to the full suite", () => {
    const reverse = new Map<string, string[]>();
    for (const [target, importers] of graph.importers) {
      for (const importer of importers) reverse.set(importer, [...(reverse.get(importer) ?? []), target]);
    }
    for (const core of ["src/app/layout.tsx", "src/lib/auth/server.ts", "src/lib/estimate-calculations.ts", "e2e/army/critical/fixtures.ts"]) {
      const dependencies = reverse.get(core) ?? [];
      expect(dependencies.length, `${core} imports`).toBeGreaterThan(0);
      for (const dependency of dependencies) {
        expect(select([dependency]).mode, `${dependency} (loaded by ${core})`).toBe("full");
      }
    }
  });

  it("selects only what a change reaches, with the login setup", () => {
    const docs = select(["docs/testing/tester-army-ci.md", "README.md", "notes/plan.md"]);
    expect(docs.mode).toBe("none");

    const test = select(["src/app/dashboard/estimates/[versionId]/edit/page.test.tsx"]);
    expect(test.mode).toBe("none");

    const editor = select(["src/app/dashboard/estimates/[versionId]/edit/page.tsx"]);
    expect(editor.mode).toBe("files");
    expect(editor.files).toContain(map.suite.setup);
    expect(editor.files).toContain("e2e/army/critical/numeric-entry.e2e.ts");
    expect(editor.files).not.toContain("e2e/army/critical/dashboard-ux.e2e.ts");
    expect(editor.files.length).toBeLessThan(map.suite.journeys.length);

    // Lever 3 of docs/testing/ci-retro-2026-10-18.md: the V1 totals journeys ran only in the full
    // suite, so a PR on the editor's bulk, suggestion or supplier controllers needed a manual one.
    const v1Totals = ["e2e/army/local/bulk-actions-v1-totals.e2e.ts", "e2e/army/local/supplier-preselection-v1-totals.e2e.ts"];
    for (const controller of ["Bulk", "Suggestions", "Supplier"]) {
      const hook = `src/hooks/useEstimateEditor${controller}Controller.ts`;
      expect(select([hook]).files, hook).toEqual(expect.arrayContaining(v1Totals));
    }
    // Their stored-totals oracle reads the affaire hub and the affaires list (PR #58 review).
    for (const page of ["src/app/dashboard/affaires/[projectId]/page.tsx", "src/app/dashboard/affaires/page.tsx"]) {
      expect(select([page]).files, page).toEqual(expect.arrayContaining(v1Totals));
    }

    // A journey edit runs that journey; an anonymous one also needs an
    // authenticated business journey for the runner's proof.
    expect(select(["e2e/army/critical/dpgf-import.e2e.ts"]).files)
      .toEqual([map.suite.setup, "e2e/army/critical/dpgf-import.e2e.ts"].sort());
    expect(select(["e2e/army/critical/auth-rejection.e2e.ts"]).files)
      .toEqual([map.suite.setup, map.suite.anchor, "e2e/army/critical/auth-rejection.e2e.ts"].sort());
  });

  // TKW01 opens the takeoff notice from « Toutes les notifications » and marks it read: a change to that page alone
  // must still run it, never leave both Army checks with nothing to prove.
  it("runs the takeoff worker journey when only the notifications page changes", () => {
    for (const file of ["src/app/dashboard/notifications/page.tsx", "src/app/dashboard/notifications/actions.ts"]) {
      const selection = select([file]);
      expect(selection.mode, file).toBe("none");
      expect(selection.fullOnly, file).toMatchObject({ mode: "files" });
      expect(selection.fullOnly.files, file).toContain("e2e/army/takeoff/worker-lifecycle.e2e.ts");
    }
  });

  it("covers both entries into the estimate synthesis when its page or calculation changes", () => {
    for (const file of [
      "src/app/dashboard/estimates/[versionId]/synthese/page.tsx",
      "src/lib/estimates/estimate-synthesis.ts",
    ]) {
      expect(select([file]).files, file).toEqual(expect.arrayContaining([
        "e2e/army/critical/numeric-entry-v3.e2e.ts",
        "e2e/army/critical/team-a-hub.e2e.ts",
      ]));
    }
  });

  it("selects the authenticated legend reading when only its fictional pipe PDF changes", () => {
    const fixture = "docs/test-fixtures/takeoff-fictional-plans/raw/d-plan-81.pdf";
    expect(select([fixture]).fullOnly.files).toContain("e2e/army/takeoff/legend-networks.e2e.ts");
  });

  it("selects the journeys of the lab's Verdicts screen and of the provider fixtures the local server preloads", () => {
    // TI-662 review: VEC01 (chatgpt-local-decisions.e2e.ts) judges a run on the Verdicts screen through the campaign routes.
    const takeoffLab = "e2e/army/local/takeoff-lab.e2e.ts";
    const verdicts = ["src/components/takeoff/lab/LabVerdictsScreen.tsx", "src/app/dashboard/admin/takeoff/lab/verdicts/page.tsx",
      ...files.filter((file) => file.startsWith("src/app/api/admin/takeoff/lab/campaigns/") && file.endsWith("/route.ts"))];
    expect(verdicts.length).toBeGreaterThanOrEqual(5);
    for (const file of verdicts) expect(select([file]).files, file).toEqual(expect.arrayContaining([CHATGPT_DECISIONS, takeoffLab]));
    // Preloaded with NODE_OPTIONS --import (no import names them): their rule, not the nonRuntime journey folders, decides.
    expect(select(["e2e/army/local/chatgpt-provider-fixture.mjs"]).files).toEqual(expect.arrayContaining([...CHATGPT_JOURNEYS, takeoffLab]));
    expect(select(["e2e/army/local/profile-provider-fixture.mjs"]).files).toContain("e2e/army/local/profile-polish.e2e.ts");
    // TI-662: the owned takeoff worker's review viewer shows the vector reading.
    const workerLifecycle = "e2e/army/takeoff/worker-lifecycle.e2e.ts";
    expect(select(["src/components/takeoff/review/TakeoffVectorViewer.tsx"]).fullOnly.files).toContain(workerLifecycle);
    // The helpers of those folders stay non-runtime themselves: their importing journeys select them.
    expect(select(["e2e/army/local/takeoff-lab-support.ts"]).files).toEqual(expect.arrayContaining([CHATGPT_DECISIONS, takeoffLab]));
    // The shared server lifecycle selects all ChatGPT journeys.
    expect(select(["e2e/army/local/chatgpt-local-journey-support.ts"]).files).toEqual(expect.arrayContaining(CHATGPT_JOURNEYS));
    const probe = select(["e2e/army/local/chatgpt-live-probe.mts"]);
    expect([...probe.files, ...probe.fullOnly.files]).toEqual(expect.arrayContaining([
      ...CHATGPT_JOURNEYS, takeoffLab, "e2e/army/takeoff/takeoff-payment-settings.e2e.ts",
    ]));
    for (const intake of ["src/app/api/affaires/[projectId]/intake/route.ts",
      "e2e/army/local/chatgpt-local-intake-support.ts", "e2e/fixtures/word/intake-word.docx"]) {
      expect(select([intake]).files, intake).toEqual(expect.arrayContaining(CHATGPT_INTAKE));
    }
    for (const shared of ["scripts/dev-chatgpt-local.mjs", "scripts/dev-supabase-env.mjs", "scripts/dev-local.mjs",
      "e2e/army/local/chatgpt-server-support.ts", "e2e/fixtures/sample-plan.pdf",
      "src/components/takeoff/TakeoffPreparationPanel.tsx"]) {
      expect(fileSet.has(shared), shared).toBe(true);
      expect(select([shared]).files, shared).toEqual(expect.arrayContaining([CHATGPT_TAKEOFF, CHATGPT_DECISIONS]));
    }
    // PRX02 (price reuse arbitration) lives in the Decisions file.
    expect(select(["src/components/estimates/PriceReuseDialog.tsx"]).files).toContain(CHATGPT_DECISIONS);
  });

  it("keeps cold ChatGPT dev-server journeys out of broad UI PRs while selecting them for AI, assistant, intake and shared-core changes", () => {
    const broadUiPaths = [
      "src/app/dashboard/estimates/new/page.tsx",
      "src/app/dashboard/estimates/[versionId]/edit/page.tsx",
      "src/app/dashboard/affaires/page.tsx",
      "src/app/dashboard/affaires/[projectId]/page.tsx",
      "src/app/dashboard/affaires/[projectId]/plans/page.tsx",
      "src/components/affaires/AffaireHub.tsx",
      "src/components/affaires/AffairesDenseTable.tsx",
      "src/components/affaires/AffaireRegisterCard.tsx",
    ];
    for (const uiPath of broadUiPaths) {
      expect(fileSet.has(uiPath), uiPath).toBe(true);
      const selection = select([uiPath]);
      expect(selection.mode, uiPath).toBe("files");
      expect(selection.files.filter((file) => CHATGPT_JOURNEYS.includes(file)), uiPath).toEqual([]);
    }

    // Domain-scoped AI / ChatGPT / intake-AI / photo-analysis / price-reuse / takeoff-preparation paths keep coverage.
    expect(select(["src/components/ai/ChatGptConnectionCard.tsx"]).files).toEqual(expect.arrayContaining(CHATGPT_JOURNEYS));
    for (const intakeUi of ["src/components/affaires/IntakeDropzone.tsx", "src/components/affaires/BriefDraftCard.tsx"]) {
      const filesForIntake = select([intakeUi]).files;
      expect(filesForIntake, intakeUi).toEqual(expect.arrayContaining(CHATGPT_INTAKE));
      expect(filesForIntake, intakeUi).not.toContain(CHATGPT_TAKEOFF);
    }
    const photo = select(["src/components/material-requests/MaterialRequestOriginal.tsx"]).files;
    expect(photo).toContain(CHATGPT_ASSISTANT);
    expect(photo).not.toContain(CHATGPT_DECISIONS);

    const priceReuse = select(["src/components/estimates/PriceReuseDialog.tsx"]).files;
    expect(priceReuse).toContain(CHATGPT_DECISIONS);
    expect(priceReuse).not.toContain(CHATGPT_ASSISTANT);

    const prep = select(["src/components/takeoff/TakeoffPreparationPanel.tsx"]).files;
    expect(prep).toEqual(expect.arrayContaining([CHATGPT_TAKEOFF, CHATGPT_DECISIONS]));
    expect(prep).not.toContain(CHATGPT_ASSISTANT);

    // Assistant / WebMCP paths always reach the assistant ChatGPT journeys (explicit rule + full shell where imported).
    const assistantRule = map.rules.find((rule) => rule.id === "chatgpt-local-assistant");
    expect(assistantRule).toBeDefined();
    expect(assistantRule!.journeys).toEqual(expect.arrayContaining([CHATGPT_ASSISTANT, CHATGPT_DECISIONS]));
    for (const assistantPath of [
      "src/components/assistant/assistant-page-webmcp.ts",
      "src/lib/assistant/conversation.ts",
      "src/app/api/assistant/session/messages/route.ts",
    ]) {
      expect(fileSet.has(assistantPath), assistantPath).toBe(true);
      expect(matchesAny(assistantPath, assistantRule!.paths), assistantPath).toBe(true);
      const selection = select([assistantPath]);
      expect(selection.mode === "full" || selection.files.includes(CHATGPT_ASSISTANT), assistantPath).toBe(true);
    }

    // Full suite (army-full label and main/nightly full) always retains every ChatGPT local journey.
    expect(selectJourneys({ map, graph, event: "pull_request", paths: [broadUiPaths[0]], forceFull: "label army-full" }).mode).toBe("full");
    expect(fullSelection).toEqual(expect.arrayContaining(CHATGPT_JOURNEYS));
  });

  it("runs every takeoff journey a pull request reaches, and all of them when unsure", () => {
    const all = [map.suite.setup, ...map.fullOnly.journeys].sort();

    // PR #39: the supplier CSV import of the affaire prices page (US-4.1, -b, -c)
    // reached only dashboard-ux, so its three journeys needed the 30-minute nightly.
    const catalogue = select([
      "e2e/army/takeoff/team-b-user-stories.e2e.ts",
      "src/components/catalogue/PricesManager.tsx",
      "src/components/catalogue/price-book-csv-import/usePriceBookCsvWorkflow.ts",
      "src/components/catalogue/prices-manager/usePriceLookups.ts",
    ]);
    expect(catalogue.mode).toBe("files");
    expect(catalogue.files).not.toContain(TEAM_B);
    expect(catalogue.fullOnly.mode).toBe("files");
    expect(catalogue.fullOnly.files).toContain(TEAM_B);
    expect(catalogue.fullOnly.files).toContain(map.suite.setup);
    expect(catalogue.fullOnly.files.length).toBeLessThan(all.length);
    expect(select(["src/app/dashboard/affaires/[projectId]/prices/page.tsx"]).fullOnly.files).toContain(TEAM_B);

    // A journey or helper edit runs the journeys that load it, not the critical suite.
    const contracts = "e2e/army/takeoff/contracts.e2e.ts";
    expect(select([contracts])).toMatchObject({ mode: "none", files: [], fullOnly: { mode: "files", files: [map.suite.setup, contracts].sort() } });
    expect(select(["e2e/army/takeoff/native-ui.ts"]).fullOnly.files)
      .toEqual(expect.arrayContaining([TEAM_B, "e2e/army/takeoff/takeoff-dpgf-review.e2e.ts"]));
    // Shared pages: the editor, which the estimate wizard opens, reaches the wizard's takeoff journeys.
    expect(select(["src/app/dashboard/estimates/[versionId]/edit/page.tsx"]).fullOnly.files)
      .toEqual(expect.arrayContaining([contracts, TEAM_B, "e2e/army/takeoff/generated-review.e2e.ts"]));
    expect(select(["src/app/dashboard/[...unknown]/page.tsx"]).fullOnly.files).toContain(contracts);

    // Documentation and tests reach nothing.
    expect(select(["docs/testing/tester-army-ci.md", "e2e/army/takeoff/team-b-fixture-contract.md"]).fullOnly)
      .toEqual({ mode: "none", reason: expect.any(String), files: [] });
    expect(select(["src/components/catalogue/PriceBookCsvImport.test.ts"]).fullOnly.mode).toBe("none");

    // Unsure (shared core, unmapped path, empty diff, other event, forced, or
    // changes that reach every critical journey): all of them.
    const everyCriticalJourney = select(map.suite.journeys.filter((journey) => journey !== map.suite.setup));
    expect(everyCriticalJourney.mode).toBe("full");
    for (const unsure of [
      everyCriticalJourney,
      select(["scripts/run-tester-army-ci.ts"]),
      select(["src/feature-without-rule/new-module.ts"]),
      select([]),
      select(["docs/README.md"], "workflow_dispatch"),
      selectJourneys({ map, graph, event: "pull_request", paths: ["docs/README.md"], forceFull: "label army-full" }),
    ]) {
      expect(unsure.fullOnly).toMatchObject({ mode: "all", files: all });
    }
    // A push to main keeps its critical suite; takeoff journeys stay with the nightly full suite.
    expect(select(["src/components/catalogue/PricesManager.tsx"], "push")).toMatchObject({ mode: "full", fullOnly: { mode: "none", files: [] } });
    expect(select(["docs/README.md"], "push").fullOnly.mode).toBe("none");
  });

  it("runs a takeoff journey no rule reaches, never one the checkout lacks", () => {
    const editor = ["src/app/dashboard/estimates/[versionId]/edit/page.tsx"];
    const added = "e2e/army/takeoff/zz-unmapped-journey.e2e.ts";
    const unlisted = selectFromRepository(root, { event: "pull_request", paths: editor, repositoryFiles: [...files, added] });
    expect(unlisted.mode).toBe("full");
    expect(unlisted.reason).toContain(added);
    expect(unlisted.fullOnly.mode).toBe("all");
    expect(unlisted.fullOnly.files).toEqual([map.suite.setup, ...map.fullOnly.journeys, added].sort());

    const removed = "e2e/army/takeoff/contracts.e2e.ts";
    const missing = selectFromRepository(root, {
      event: "pull_request", paths: editor, repositoryFiles: files.filter((file) => file !== removed),
    });
    expect(missing.mode).toBe("full");
    expect(missing.reason).toContain(removed);
    expect(missing.fullOnly).toMatchObject({ mode: "all" });
    expect(missing.fullOnly.files).not.toContain(removed);
    expect(missing.fullOnly.files).toContain(TEAM_B);

    const push = selectFromRepository(root, { event: "push", paths: editor, repositoryFiles: [...files, added] });
    expect(push).toMatchObject({ mode: "full", fullOnly: { mode: "none", files: [] } });
  });

  it("selects listed and unlisted takeoff journeys in subfolders", () => {
    const refusedBy = (selection: { fullOnly: { files: string[] } }) =>
      selection.fullOnly.files.filter((file) => !FULL_ONLY_JOURNEY_FILE.test(file));
    const editor = ["src/app/dashboard/estimates/[versionId]/edit/page.tsx"];
    // The full selection globs e2e/army/takeoff/**: a journey in a subfolder runs,
    // reached by no rule (fail-safe) as by one (its own change selects it).
    const nested = "e2e/army/takeoff/metre/new-journey.e2e.ts";
    const unlisted = selectFromRepository(root, { event: "pull_request", paths: editor, repositoryFiles: [...files, nested] });
    expect(unlisted.fullOnly.mode).toBe("all");
    expect(unlisted.fullOnly.files).toContain(nested);
    expect(refusedBy(unlisted)).toEqual([]);
    const listedMap: ImpactMap = { ...map, fullOnly: { ...map.fullOnly, journeys: [...map.fullOnly.journeys, nested].sort() },
      rules: [...map.rules, { id: "metre", paths: ["src/metre/**"], journeys: [nested] }] };
    expect(validateImpactMap(listedMap, (file) => file === nested || fileSet.has(file))).toEqual([]);
    const listed = selectJourneys({ map: listedMap, graph, event: "pull_request", paths: [nested] });
    expect(listed.fullOnly).toEqual({ mode: "files", reason: expect.any(String), files: [map.suite.setup, nested].sort() });
    expect(refusedBy(listed)).toEqual([]);
  });

  // Each case scans the repository independently; keeping them separate avoids
  // a shared 5-second budget for several complete scans on a busy CI runner.
  it.each(["e2e/army/takeoff/_draft/new-journey.e2e.ts", "e2e/army/takeoff/US 4.1.e2e.ts"])(
    "fails safe when the takeoff runner refuses %s", (refused) => {
    expect(FULL_ONLY_JOURNEY_FILE.test(refused), refused).toBe(false);
    const oddMap: ImpactMap = { ...map, fullOnly: { ...map.fullOnly, journeys: [...map.fullOnly.journeys, refused] } };
    expect(validateImpactMap(oddMap, (file) => file === refused || fileSet.has(file)))
      .toContain(`The runner's full --files refuses the full-only journey ${refused}.`);
    const selection = selectFromRepository(root, { event: "pull_request", paths: ["src/app/dashboard/estimates/[versionId]/edit/page.tsx"], repositoryFiles: [...files, refused] });
    expect(selection.mode).toBe("full");
    expect(selection.fullOnly).toMatchObject({ mode: "all", files: [] });
  });

  it("routes every fixture a journey reads by path to that journey", () => {
    const forward = new Map<string, Set<string>>();
    for (const [target, importers] of graph.importers) {
      for (const importer of importers) forward.set(importer, new Set([...(forward.get(importer) ?? []), target]));
    }
    const fixtures = files.filter((file) => file.startsWith("e2e/fixtures/") && !file.endsWith("/.gitignore"));
    const misrouted: string[] = [];
    let found = 0;
    for (const journey of [...map.suite.journeys, ...map.fullOnly.journeys]) {
      // The journey and the critical or same-directory helpers it imports name
      // the fixtures they read; shared multi-entry harnesses
      // (extended/component-fixture.ts) list every entry, so the journey's own
      // argument is what counts there.
      const helpers = journey.startsWith("e2e/army/takeoff/") ? ["e2e/army/critical/", "e2e/army/takeoff/"] : ["e2e/army/critical/"];
      const reach = new Set<string>();
      const pending = [journey];
      while (pending.length) {
        const file = pending.pop()!;
        if (reach.has(file) || (!helpers.some((helper) => file.startsWith(helper)) && file !== journey)) continue;
        reach.add(file);
        forward.get(file)?.forEach((next) => pending.push(next));
      }
      const text = [...reach].map((file) => fs.readFileSync(path.join(root, file), "utf8")).join("\n");
      for (const fixture of fixtures) {
        // Named in a string: a path (`fixtures/x.csv`) or a stem whose extension
        // is added in code ("deslop-client-list" for `${entry}.tsx`).
        const stem = path.posix.basename(fixture).replace(/\.[^.]+$/u, "").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
        if (!new RegExp(`(?<=["'\`/])${stem}(?=["'\`.])`, "u").test(text)) continue;
        found += 1;
        const decision = classifyPath(map, graph, fixture, "pull_request");
        if (decision.class !== "full" && decision.class !== "unmapped" && !decision.journeys?.includes(journey)) {
          misrouted.push(`${fixture} -> ${journey} (${decision.class})`);
        }
      }
    }
    expect(misrouted).toEqual([]);
    // dpgf-minimal.csv, sample-plan.pdf and the deslop entries at least.
    expect(found).toBeGreaterThanOrEqual(4);
  });

  it("falls back to the full suite from the command line when git cannot answer", () => {
    const environment = { ...process.env };
    delete environment.GITHUB_OUTPUT;
    delete environment.GITHUB_STEP_SUMMARY;
    const run = (args: string[]) => spawnSync(process.execPath, [SELECTOR, ...args], {
      cwd: root, encoding: "utf8", env: environment, windowsHide: true,
    });

    const missing = run(["--event", "pull_request", "--base", "0".repeat(40), "--head", "HEAD"]);
    expect(missing.status, missing.stderr).toBe(0);
    expect(JSON.parse(missing.stdout)).toMatchObject({ mode: "full", reason: expect.stringMatching(/^fail-safe: /u) });

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-impact-"));
    try {
      const paths = path.join(directory, "paths.txt");
      fs.writeFileSync(paths, "docs/testing/tester-army-ci.md\nAGENTS.md\n");
      const docs = run(["--event", "pull_request", "--paths-file", paths]);
      expect(docs.status, docs.stderr).toBe(0);
      expect(JSON.parse(docs.stdout)).toMatchObject({ mode: "none", files: [] });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }

    expect(run(["--event", "pull_request", "--force-full"]).status).toBe(2);
    expect(run(["--event", "pull_request", "--unknown", "x"]).status).toBe(2);
    // Four selector processes: the 5 s default does not hold on a loaded runner (PR #75, run 39176050241).
  });
});

describe("TesterArmy shard plans", () => {
  let durations: ShardDurations;

  beforeAll(() => {
    durations = loadShardDurations(root).durations;
  });

  /** A plan's shards: numbered 1..n, each with the setup and an authenticated journey, disjoint, together the plan's files. */
  function expectPartition(plan: ShardPlan, expected: readonly string[], label: string) {
    const setup = map.suite.setup;
    const anonymous = new Set(map.suite.anonymous);
    expect(plan.files, label).toEqual([...expected].sort());
    expect(plan.shards.map((shard) => [shard.shard, shard.total]), label)
      .toEqual(plan.shards.map((_, index) => [index + 1, plan.shards.length]));
    const owners = new Map<string, number[]>();
    for (const shard of plan.shards) {
      expect(shard.files, `${label} shard ${shard.shard}`).toContain(setup);
      expect(shard.files.some((file) => file !== setup && !anonymous.has(file)), `${label} shard ${shard.shard} authenticated`).toBe(true);
      expect(shard.files, `${label} shard ${shard.shard} sorted`).toEqual([...shard.files].sort());
      for (const file of shard.files) if (file !== setup) owners.set(file, [...(owners.get(file) ?? []), shard.shard]);
    }
    expect([...owners].filter(([, shards]) => shards.length !== 1), `${label} overlap`).toEqual([]);
    expect([...owners.keys(), setup].sort(), `${label} union`).toEqual([...expected].sort());
  }

  it("partitions every selected journey into exactly one shard, with the login setup and an authenticated journey in each", () => {
    expect(validateShardDurations(durations, [...map.suite.journeys, ...map.fullOnly.journeys, ...fullSelection])).toEqual([]);
    const settings = durations.suites.critical;

    // The full critical suite (a shared-core path): the runner's listing, split.
    const full = selectFromRepository(root, { event: "pull_request", paths: ["scripts/run-tester-army-ci.ts"], repositoryFiles: files });
    expect(full.mode).toBe("full");
    expect(full.shards.shards.length).toBeGreaterThan(1);
    expect(full.shards.shards.length).toBeLessThanOrEqual(settings.maxShards);
    expect(full.shards.workers).toBe(settings.workers);
    expectPartition(full.shards, criticalSuite, "full critical suite");

    // An impact selection: exactly its files, the anchor of an anonymous change included.
    for (const paths of [["src/app/dashboard/estimates/[versionId]/edit/page.tsx"], ["e2e/army/critical/auth-rejection.e2e.ts"]]) {
      const selection = selectFromRepository(root, { event: "pull_request", paths, repositoryFiles: files });
      expect(selection.mode, paths[0]).toBe("files");
      expectPartition(selection.shards, selection.files, paths[0]);
    }
    // A small selection stays one job: no shard costs a stack and a build for seconds of journeys.
    const small = selectFromRepository(root, { event: "pull_request", paths: ["e2e/army/critical/dpgf-import.e2e.ts"], repositoryFiles: files });
    expect(small.shards.shards).toMatchObject([{ shard: 1, total: 1, files: small.files, seconds: expect.any(Number) }]);

    // Nothing to run: no shard, so the matrix job is skipped and the aggregate claims nothing.
    const none = selectFromRepository(root, { event: "pull_request", paths: ["docs/testing/tester-army-ci.md"], repositoryFiles: files });
    expect(none.mode).toBe("none");
    expect(none.shards).toMatchObject({ files: [], shards: [] });

    // The configured durations determine the number of single-worker jobs. Files without a measurement use the default.
    // A small selection owns one job and an empty selection has no job.
    expect(full.fullOnly.mode).toBe("all");
    const takeoffSeconds = full.fullOnly.files.filter((file) => file !== map.suite.setup)
      .reduce((sum, file) => sum + (durations.seconds[file] ?? durations.defaultSeconds), 0);
    expect(full.takeoffShards.shards).toHaveLength(
      Math.min(durations.suites.takeoff.maxShards, Math.ceil(takeoffSeconds / durations.suites.takeoff.secondsPerShard)));
    expect(full.takeoffShards.workers).toBe(1);
    expectPartition(full.takeoffShards, full.fullOnly.files, "every takeoff journey");
    const contracts = selectFromRepository(root, { event: "pull_request", paths: ["e2e/army/takeoff/contracts.e2e.ts"], repositoryFiles: files });
    expect(contracts.takeoffShards.shards).toMatchObject([{ shard: 1, total: 1, files: contracts.fullOnly.files, seconds: expect.any(Number) }]);
    expect(none.fullOnly.mode).toBe("none");
    expect(none.takeoffShards).toMatchObject({ files: [], shards: [] });
    // Every critical, takeoff and full plan in-process: timed out at 5,06 s on a loaded runner (PR #71, run 39178555436).
  });

  it("splits partial PR selections on their shorter budget without changing the model decision or files", () => {
    const critical = ["e2e/army/critical/hub-launch-metre.e2e.ts", "e2e/army/local/intake-cad.e2e.ts"];
    const takeoff = ["e2e/army/takeoff/contracts.e2e.ts", "e2e/army/takeoff/worker-lifecycle.e2e.ts"];
    const paths = [...critical, ...takeoff];
    // Two 120-second suites fit the model's existing combined 250-second bypass.
    const timings = { ...durations, seconds: Object.fromEntries(paths.map((file) => [file, 60])) };
    const plan = (weights: ShardDurations) => selectJourneys({
      map, graph, event: "pull_request", base: "a".repeat(40), paths,
      shards: { suiteJourneys: criticalSuite, durations: weights, durationsSha256: "b".repeat(64) },
    });
    const selection = plan(timings);
    for (const [suite, shardPlan, business] of [
      ["critical", selection.shards, critical], ["takeoff", selection.takeoffShards, takeoff],
    ] as const) {
      expect(shardPlan.shards, suite).toHaveLength(2);
      expectPartition(shardPlan, [map.suite.setup, ...business], suite);
    }
    expect(decisionSkipped(selection)).toContain("selection already small");
    // A mandatory separation already required two shards at the campaign budget.
    expect(decisionSkipped(plan({ ...timings, neverTogether: [critical] }))).toBeNull();
    // The configuration remains usable with only the campaign budget.
    const suites = structuredClone(timings.suites);
    delete suites.critical.partialSecondsPerShard;
    delete suites.takeoff.partialSecondsPerShard;
    const campaign = plan({ ...timings, suites });
    expect(campaign.shards.shards).toHaveLength(1);
    expect(campaign.takeoffShards.shards).toHaveLength(1);
    expect(validateShardDurations({ ...timings, suites: {
      ...suites, takeoff: { ...suites.takeoff, partialSecondsPerShard: 0 },
    } })).toContainEqual(expect.stringContaining("partialSecondsPerShard"));
  });

  it("runs one unsharded shard, never a partial list, when the list is refused by the runner or cannot be established", () => {
    const listing = criticalSuite;
    const base = { suite: "critical" as const, setup: map.suite.setup, anonymous: map.suite.anonymous, accepts: CRITICAL_JOURNEY_FILE };
    const whole = { files: [], shards: [{ shard: 1, total: 1, files: [], seconds: 0 }] };
    // A path the runner's critical --files refuses (subfolder): the runner's own whole suite.
    expect(planShards({ ...base, files: [...listing, "e2e/army/critical/nested/x.e2e.ts"], wholeSuite: true, durations }))
      .toMatchObject(whole);
    // No measured durations: one shard; the whole suite runs the runner's own selection, a selection its files.
    expect(planShards({ ...base, files: listing, wholeSuite: true, durations: null })).toMatchObject(whole);
    const editor = selectFromRepository(root, { event: "pull_request", paths: ["src/app/dashboard/estimates/[versionId]/edit/page.tsx"], repositoryFiles: files });
    expect(planShards({ ...base, files: editor.files, wholeSuite: false, durations: null }))
      .toMatchObject({ files: editor.files, shards: [{ shard: 1, total: 1, files: editor.files }] });
    // A selection without its login setup is not a runner selection either.
    expect(planShards({ ...base, files: editor.files.filter((file) => file !== map.suite.setup), wholeSuite: false, durations }))
      .toMatchObject(whole);

    // Fail-safe of the selector (a journey the map does not list): full suite, one unsharded shard.
    const unmapped = selectFromRepository(root, {
      event: "pull_request", paths: ["src/app/dashboard/estimates/[versionId]/edit/page.tsx"],
      repositoryFiles: [...files, "e2e/army/critical/zz-unmapped-journey.e2e.ts"],
    });
    expect(unmapped.mode).toBe("full");
    expect(unmapped.shards).toMatchObject(whole);
  });

  it("keeps Critical placement and starts the costliest whole-suite groups first", () => {
    // Replay the placement contract used by green main runs 45614367833 and 45617465771.
    // Read today's weights so the weekly duration refresh can legitimately change the matrix.
    const settings = durations.suites.critical;
    const setup = map.suite.setup;
    const weight = (file: string) => durations.seconds[file] ?? durations.defaultSeconds;
    const anonymous = new Set(map.suite.anonymous);
    // Two workers per shard: a file that switches a database-wide setting has a shard of its own.
    const alone = criticalSuite.filter((file) => durations.aloneInShard?.includes(file)).sort((a, b) => weight(b) - weight(a));
    const business = criticalSuite.filter((file) => file !== setup && !alone.includes(file)).sort();
    const total = business.reduce((sum, file) => sum + weight(file), 0);
    const groups = (durations.neverTogether ?? []).map((group) => group.filter((file) => business.includes(file)));
    const shared = Math.min(settings.maxShards - alone.length, business.filter((file) => !anonymous.has(file)).length,
      Math.max(1, Math.ceil(total / settings.secondsPerShard), ...groups.map((group) => group.length)));
    const count = shared + alone.length;
    const expected = Array.from({ length: shared }, () => ({ files: [setup], seconds: 0 }));
    for (const file of business.toSorted((a, b) => Number(anonymous.has(a)) - Number(anonymous.has(b)) || weight(b) - weight(a))) {
      const group = groups.find((entries) => entries.includes(file));
      const eligible = expected.filter((shard) => !group?.some((member) => shard.files.includes(member)));
      const [lightest] = eligible.toSorted((a, b) => a.seconds - b.seconds);
      lightest.files.push(file);
      lightest.seconds += weight(file);
    }
    for (const file of alone) expected.push({ files: [setup, file], seconds: weight(file) });
    const cost = (entry: typeof expected[number]) => Math.max(entry.seconds / settings.workers, ...entry.files.slice(1).map(weight));
    expected.sort((a, b) => cost(b) - cost(a));
    const matrix = expected.map((entry, index) => ({ shard: index + 1, total: count, files: count === 1 ? "" : entry.files.sort().join(",") }));
    const actual = selectFromRepository(root, { event: "push", forceFull: "whole Critical suite", repositoryFiles: files }).shards;
    expect(JSON.stringify(shardMatrix(actual))).toBe(JSON.stringify(matrix));
  });

  it("reports the longest serial file as a cost floor without affecting placement or shard count", () => {
    const setup = map.suite.setup;
    const seconds = { A: 500, B: 300, C: 250, D: 180, E: 110 };
    const plan = (files: string[], workers: number) => planShards({
      suite: "critical", files: [setup, ...files], setup, anonymous: [], wholeSuite: false, accepts: /./,
      durations: { ...durations, seconds, neverTogether: [], coldServers: ["A", "B"],
        suites: { ...durations.suites, critical: { workers, secondsPerShard: 600, maxShards: 5 } } },
    });
    const all = Object.keys(seconds);
    const packed = plan(all, 2);
    expect(shardMatrix(packed)).toEqual(shardMatrix(plan(all, 1)));
    expect(packed.shards.map(({ seconds, costSeconds }) => [seconds, costSeconds])).toEqual([[500, 500], [410, 300], [430, 250]]);
    const single = plan(["B", "C"], 2);
    expect(single.shards).toMatchObject([{ seconds: 550, costSeconds: 300 }]);
    expect(plan(["C", "D", "E"], 2).shards).toMatchObject([{ seconds: 540, costSeconds: 270 }]);
  });

  it("registers each sharded journey that launches Next dev directly or through a helper", () => {
    const launchCommand = /["'`]scripts\/dev-chatgpt-local\.mjs["'`]|["'`](?:node_modules\/)?next\/dist\/bin\/next["'`]\s*,\s*["'`]dev["'`]|["'`]next["'`]\s*,\s*\[?\s*["'`]dev["'`]|["'`]next dev\b/u;
    const owners = new Set(files.filter((file) => {
      if (!file.startsWith("e2e/army/") || !/\.[cm]?[jt]s$/u.test(file)) return false;
      const source = fs.readFileSync(path.join(root, file), "utf8");
      return /\b(?:spawn|execFile|exec)(?:Sync)?\s*\(/u.test(source) && launchCommand.test(source);
    }));
    for (const owner of owners) {
      for (const importer of graph.importers.get(owner) ?? []) if (importer.startsWith("e2e/army/")) owners.add(importer);
    }
    const cold = [...new Set([...criticalSuite, ...fullSelection])].filter((file) => owners.has(file));
    expect(cold).toContain("e2e/army/local/profile-polish.e2e.ts");
    expect([...(durations.coldServers ?? [])].sort()).toEqual(cold.sort());
  });

  it("reports cold-server collisions without moving files even when another shard is available", () => {
    const setup = map.suite.setup;
    const files = [setup, "A", "B", "C"];
    const durationsForTest = { ...durations, seconds: { A: 500, B: 250, C: 150 }, neverTogether: [],
      suites: { ...durations.suites, critical: { maxShards: 3, secondsPerShard: 500, workers: 2 } } };
    const plan = (coldServers: string[]) => planShards({ suite: "critical", files, setup,
      anonymous: [], accepts: /./, wholeSuite: false, durations: { ...durationsForTest, coldServers } });
    const observed = plan(["B", "C"]);
    expect(shardMatrix(observed)).toEqual(shardMatrix(plan([])));
    expect(observed.warnings).toEqual(["⚠ critical shard 2/2 shares 2 cold Next dev servers: B, C."]);
    expect(plan(["A", "B"]).warnings ?? []).toEqual([]);
  });

  it("rejects duplicate, malformed or unselected cold-server paths in the registry", () => {
    const journeys = [...criticalSuite, ...fullSelection];
    for (const coldServers of ["all", [CHATGPT_TAKEOFF, CHATGPT_TAKEOFF], [7], ["e2e/army/local/zz-absent.e2e.ts"]]) {
      const problems = validateShardDurations({ ...durations, coldServers } as ShardDurations, journeys);
      expect(problems.some((problem) => problem.includes("coldServers"))).toBe(true);
    }
  });

  it("never places two members of the same hard exclusion group in one shard", () => {
    const connectionServers = files.filter((file) =>
      /^e2e\/army\/local\/.+\.e2e\.ts$/u.test(file)
      && /\bchatGptLocalServer\s*\(/u.test(fs.readFileSync(path.join(root, file), "utf8"))
    ).sort();
    // The known journeys are a floor: a renamed import must not drop one from the exclusion group.
    expect(connectionServers).toEqual(expect.arrayContaining(CHATGPT_JOURNEYS));
    const servers = [...connectionServers, "e2e/army/local/profile-polish.e2e.ts", "e2e/army/local/takeoff-lab.e2e.ts"].sort();
    expect(durations.neverTogether?.map((group) => [...group].sort())).toEqual([servers]);
    expect(criticalSuite).toEqual(expect.arrayContaining(connectionServers));
    const shardsOf = (plan: ShardPlan, file: string) => plan.shards.filter((shard) => shard.files.includes(file)).map((shard) => shard.shard);
    const expectApart = (plan: ShardPlan, label: string, journeys = connectionServers) => {
      const shards = journeys.map((file) => shardsOf(plan, file));
      expect(shards.map((matches) => matches.length), label).toEqual(journeys.map(() => 1));
      expect(new Set(shards.flat()).size, label).toBe(journeys.length);
    };

    // The plans of this tree: the whole critical suite, their shared fixture selection and the nightly full suite.
    const critical = selectFromRepository(root, { event: "pull_request", paths: ["scripts/run-tester-army-ci.ts"], repositoryFiles: files });
    expectApart(critical.shards, "full critical suite", servers);
    const fixture = selectFromRepository(root, { event: "pull_request", paths: ["e2e/army/local/chatgpt-provider-fixture.mjs"], repositoryFiles: files });
    expect(fixture.mode).toBe("files");
    expectApart(fixture.shards, "provider fixture selection");
    const intake = selectFromRepository(root, { event: "pull_request", paths: ["src/app/api/affaires/[projectId]/intake/route.ts"], repositoryFiles: files });
    expectApart(intake.shards, "intake route selection", CHATGPT_INTAKE);
    expectApart(planFullSuite(root, { repositoryFiles: files }), "nightly full suite", servers);

    const setup = map.suite.setup;
    const base = { suite: "critical" as const, setup, anonymous: map.suite.anonymous, accepts: CRITICAL_JOURNEY_FILE, wholeSuite: false };
    const measured = (seconds: Record<string, number>, secondsPerShard: number, maxShards: number, neverTogether = durations.neverTogether): ShardDurations =>
      ({ ...durations, neverTogether, coldServers: [], suites: { ...durations.suites, critical: { maxShards, secondsPerShard, workers: 2 } }, seconds });

    // A heavier third journey: longest first onto the least loaded shard would put both servers in the second shard.
    const heavier = "e2e/army/local/legacy-editor-parity.e2e.ts";
    const three = [setup, heavier, CHATGPT_TAKEOFF, CHATGPT_DECISIONS];
    const weights = { [heavier]: 500, [CHATGPT_TAKEOFF]: 450, [CHATGPT_DECISIONS]: 407 };
    const unruled = planShards({ ...base, files: three, durations: measured(weights, 700, 2, []) });
    expect(shardsOf(unruled, CHATGPT_TAKEOFF)).toEqual(shardsOf(unruled, CHATGPT_DECISIONS));
    const ruled = planShards({ ...base, files: three, durations: measured(weights, 700, 2) });
    expect(ruled.shards.map((shard) => shard.seconds)).toEqual([907, 450]);
    expectApart(ruled, "heavier third journey", [CHATGPT_TAKEOFF, CHATGPT_DECISIONS]);
    expectPartition(ruled, three, "heavier third journey");

    // Seconds that fit one shard: two shards all the same, and one when only one of the two files is selected.
    const light = measured({ [CHATGPT_TAKEOFF]: 10, [CHATGPT_DECISIONS]: 10 }, 300, 5);
    const both = planShards({ ...base, files: [setup, CHATGPT_TAKEOFF, CHATGPT_DECISIONS], durations: light });
    expect(both.shards).toHaveLength(2);
    expectApart(both, "seconds that fit one shard", [CHATGPT_TAKEOFF, CHATGPT_DECISIONS]);
    expectPartition(both, [setup, CHATGPT_TAKEOFF, CHATGPT_DECISIONS], "seconds that fit one shard");
    expect(planShards({ ...base, files: [setup, CHATGPT_TAKEOFF], durations: light }).shards).toHaveLength(1);
    // The input order changes nothing.
    expect(planShards({ ...base, files: [...three].reverse(), durations: measured(weights, 700, 2) }).shards).toEqual(ruled.shards);

    // A list the planner cannot honour is refused with the durations file: a lone file, a file twice, a file no
    // suite runs, more files than a suite that runs them has shards.
    const journeys = [...map.suite.journeys, ...map.fullOnly.journeys, ...fullSelection];
    const problems = (neverTogether: unknown) => validateShardDurations({ ...durations, neverTogether } as ShardDurations, journeys);
    expect(problems([[CHATGPT_TAKEOFF, CHATGPT_DECISIONS]])).toEqual([]);
    expect(problems(undefined)).toEqual([]);
    for (const refused of [[[CHATGPT_TAKEOFF]], [[CHATGPT_TAKEOFF, CHATGPT_TAKEOFF]], [[CHATGPT_TAKEOFF, "e2e/army/local/zz-missing.e2e.ts"]],
      [[CHATGPT_TAKEOFF, CHATGPT_DECISIONS], [CHATGPT_TAKEOFF, heavier]], [CHATGPT_TAKEOFF, CHATGPT_DECISIONS], "all",
      [map.suite.journeys.filter((journey) => journey !== setup).slice(0, durations.suites.critical.maxShards + 1)]]) {
      expect(problems(refused), JSON.stringify(refused).slice(0, 120)).not.toEqual([]);
    }
  });

  it("gives a shard of its own to a file that switches a database-wide setting, where shards run several workers", () => {
    const writers = (statement: RegExp) => files.filter((file) => file.startsWith("e2e/army/") && /\.[cm]?[jt]s$/u.test(file) &&
      statement.test(fs.readFileSync(path.join(root, file), "utf8")));
    // The takeoff's launch settings are rows of a migration (takeoff_activation_as_production): no journey switches them.
    expect(writers(/(?:insert into|delete from|update) private\.takeoff_(?:launch|plan_dispatch|item_list_order)_activation/u)).toEqual([]);
    // The registry: the journeys of the critical suite, run two files at a time, that reach a statement on the brief's policy.
    const owners = new Set(writers(/(?:insert into|delete from|update) private\.intake_current_brief_activation/u));
    expect(owners).toContain("e2e/army/local/chatgpt-local-intake-documents.e2e.ts");
    for (const owner of owners) {
      for (const importer of graph.importers.get(owner) ?? []) if (importer.startsWith("e2e/army/")) owners.add(importer);
    }
    expect(durations.suites.critical.workers).toBeGreaterThan(1);
    expect([durations.suites.full.workers, durations.suites.takeoff.workers]).toEqual([1, 1]);
    expect([...(durations.aloneInShard ?? [])].sort()).toEqual(criticalSuite.filter((file) => owners.has(file)).sort());

    // The plans of this tree: alone beside the login in Critical, placed as any other file by the one-worker Full.
    const critical = selectFromRepository(root, { event: "push", forceFull: "whole Critical suite", repositoryFiles: files }).shards;
    const setup = map.suite.setup;
    for (const file of durations.aloneInShard ?? []) {
      expect(critical.shards.filter((shard) => shard.files.includes(file)).map((shard) => shard.files)).toEqual([[setup, file].sort()]);
    }
    expect(critical.reason).toContain(`${durations.aloneInShard?.length} journey file(s) alone in their shard`);
    expectPartition(critical, criticalSuite, "critical suite");
    const full = planFullSuite(root, { repositoryFiles: files });
    expect(full.shards.every((shard) => shard.files.length > 2)).toBe(true);

    const seconds = { A: 300, B: 200, C: 100, D: 100, S: 50, T: 40 };
    const plan = (list: string[], workers: number, maxShards = 4, aloneInShard = ["S", "T"]) => planShards({
      suite: "critical", files: [setup, ...list], setup, anonymous: [], wholeSuite: false, accepts: /./,
      durations: { ...durations, seconds, neverTogether: [], coldServers: [], aloneInShard,
        suites: { ...durations.suites, critical: { workers, secondsPerShard: 400, maxShards } } },
    });
    const all = Object.keys(seconds);
    // 700 s of shared files make two shards; the two switching files follow, each alone.
    expect(shardMatrix(plan(all, 2)).map((shard) => shard.files)).toEqual(
      [`A,D,${setup}`, `B,C,${setup}`, `S,${setup}`, `T,${setup}`].map((entry) => entry.split(",").sort().join(",")));
    expect(shardMatrix(plan(all, 2))).toEqual(shardMatrix(plan([...all].reverse(), 2)));
    // One worker runs one file after another: nothing to keep apart, and the plan of a list without them is unchanged.
    expect(shardMatrix(plan(all, 1))).toEqual(shardMatrix(plan(all, 1, 4, [])));
    expect(shardMatrix(plan(["A", "B", "C", "D"], 2))).toEqual(shardMatrix(plan(["A", "B", "C", "D"], 2, 4, [])));
    // Only switching files, or one of them with a single other file: no shard is shared.
    expect(shardMatrix(plan(["S", "T"], 2)).map((shard) => shard.files)).toEqual([[setup, "S"].sort().join(","), [setup, "T"].sort().join(",")]);
    expect(plan(["A", "S"], 2).shards.map((shard) => shard.files)).toEqual([[setup, "A"].sort(), [setup, "S"].sort()]);
    // The shards left are fewer than the measure asks for: the shared files pack into them.
    expect(plan(all, 2, 3).shards.map((shard) => shard.seconds)).toEqual([700, 50, 40]);
    expect(() => plan(all, 2, 2)).toThrow("No shard is left beside the 2 file(s) alone in their shard.");

    const journeys = [...map.suite.journeys, ...map.fullOnly.journeys, ...fullSelection];
    const problems = (aloneInShard: unknown) => validateShardDurations({ ...durations, aloneInShard } as ShardDurations, journeys);
    expect(problems(undefined)).toEqual([]);
    expect(problems([CHATGPT_TAKEOFF])).toEqual([]);
    for (const refused of ["all", [7], [CHATGPT_TAKEOFF, CHATGPT_TAKEOFF], ["e2e/army/local/zz-absent.e2e.ts"],
      map.suite.journeys.filter((journey) => journey !== setup).slice(0, durations.suites.critical.maxShards)]) {
      expect(problems(refused).some((problem) => problem.includes("aloneInShard")), JSON.stringify(refused).slice(0, 120)).toBe(true);
    }
  });

  it("shards the nightly full suite from the runner's full selection and the working tree, its development phase in its own job", () => {
    const added = "e2e/army/extended/zz-unregistered-journey.e2e.ts";
    const plan = planFullSuite(root, { repositoryFiles: [...files, added] });
    expect(plan.development).toBe("separate");
    expect(plan.workers).toBe(durations.suites.full.workers);
    expect(plan.shards.length).toBeGreaterThan(1);
    expect(plan.shards.length).toBeLessThanOrEqual(durations.suites.full.maxShards);
    expect(plan.files).toContain(added);
    expectPartition(plan, [...fullSelection, added], "full suite");
    expect(plan.files.filter((file) => !FULL_JOURNEY_FILE.test(file))).toEqual([]);

    // A filtered dispatch (--grep) is one unsharded shard without the development phase.
    expect(planFullSuite(root, { repositoryFiles: files, unsharded: "dispatch --grep" }))
      .toMatchObject({ files: [], development: "none", shards: [{ shard: 1, total: 1, files: [] }] });
    // An unreadable impact map: one unsharded shard running both phases on its stack, as before sharding.
    const mapless = fs.mkdtempSync(path.join(os.tmpdir(), "army-full-plan-"));
    try {
      expect(planFullSuite(mapless, { repositoryFiles: files }))
        .toMatchObject({ files: [], development: "in-shard", shards: [{ shard: 1, total: 1, files: [] }] });
    } finally {
      fs.rmSync(mapless, { recursive: true, force: true });
    }
  });

  it("hands the workflow one matrix entry per shard, its files comma-joined", () => {
    const environment = { ...process.env };
    delete environment.GITHUB_STEP_SUMMARY;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-shards-"));
    try {
      const readOutputs = (args: string[]) => {
        const output = path.join(directory, `${args.join("-").replace(/[^a-z]+/gu, "-")}.txt`);
        const summary = `${output}.md`;
        const result = spawnSync(process.execPath, [SELECTOR, ...args], {
          cwd: root, encoding: "utf8", env: { ...environment, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary }, windowsHide: true,
        });
        expect(result.status, result.stderr).toBe(0);
        const selection = JSON.parse(result.stdout);
        const plans: ShardPlan[] = selection.schemaVersion === "army-shard-plan-1" ? [selection] : [selection.shards, selection.takeoffShards];
        for (const warning of plans.flatMap((plan) => plan.warnings ?? [])) {
          expect(result.stderr).toContain(warning);
          expect(fs.readFileSync(summary, "utf8")).toContain(warning);
        }
        return Object.fromEntries(fs.readFileSync(output, "utf8").trim().split("\n").map((line) => {
          const index = line.indexOf("=");
          return [line.slice(0, index), line.slice(index + 1)];
        }));
      };
      const paths = path.join(directory, "paths.txt");
      fs.writeFileSync(paths, "scripts/run-tester-army-ci.ts\n");
      const critical = readOutputs(["--event", "pull_request", "--paths-file", paths]);
      expect(critical.mode).toBe("full");
      const matrix = JSON.parse(critical.critical_shards) as Array<{ shard: number; total: number; files: string }>;
      const selection = selectFromRepository(root, { event: "pull_request", paths: ["scripts/run-tester-army-ci.ts"] });
      expect(matrix).toEqual(shardMatrix(selection.shards));
      expect(matrix.map((entry) => entry.files.split(",")).flat().filter((file) => file !== map.suite.setup).sort())
        .toEqual(criticalSuite.filter((file) => file !== map.suite.setup));
      expect(JSON.parse(critical.takeoff_shards)).toEqual(shardMatrix(selection.takeoffShards));

      fs.writeFileSync(paths, "docs/testing/tester-army-ci.md\n");
      expect(readOutputs(["--event", "pull_request", "--paths-file", paths])).toMatchObject({ mode: "none", critical_shards: "[]", takeoff_shards: "[]" });

      const nightly = readOutputs(["--plan", "full"]);
      expect(nightly.development).toBe("separate");
      expect(JSON.parse(nightly.shards)).toEqual(shardMatrix(planFullSuite(root, {})));
      expect(readOutputs(["--plan", "full", "--unsharded", "dispatch --grep"]))
        .toMatchObject({ development: "none", shards: JSON.stringify([{ shard: 1, total: 1, files: "" }]) });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
    // Four selector processes and two in-process plans: timed out at 5,3 s on a loaded runner (PR #75, run 39176050241).
  });
});

describe("TesterArmy critical workflow wiring", () => {
  const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
  const steps = (workflow: string) => workflow.split(/^\s+- name:/mu).slice(1);

  it("skips the journeys only on an explicit none and keeps workers and cache saves in scope", () => {
    const workflow = read(".github/workflows/e2e-army-critical.yml");
    const jobs = jobBlocks(workflow);
    // The selection by impact decides before any install: a "none" selection starts no shard and installs nothing.
    const select = steps(jobs["army-select"]);
    const selecting = select.findIndex((step) => /^\s+id: select$/mu.test(step));
    expect(select[selecting]).toMatch(/^\s+node .*scripts\/tester-army\/select-journeys\.ts /mu);
    const installs = select.map((step, index) => (/\bnpm ci\b/u.test(step) ? index : -1)).filter((index) => index !== -1);
    // The only install is the decision filter's, after the selection, on a pull request that holds journeys
    // and the key, and it may fail without failing the job (docs/testing/tester-army-ci.md).
    expect(installs).toHaveLength(1);
    expect(installs[0]).toBeGreaterThan(selecting);
    const install = select[installs[0]];
    const cache = select[installs[0] - 1];
    expect(cache).toContain("id: decision_cache");
    expect(cache).toContain("uses: actions/cache/restore@");
    expect(cache).toContain("path: node_modules");
    expect(cache).toContain("hashFiles('.nvmrc', '.npmrc', 'package-lock.json', 'tools/**')");
    expect(cache).not.toContain("restore-keys");
    expect(cache).not.toContain("secrets.");
    expect(cache).toContain("steps.select.outputs.decision == 'ask'");
    expect(cache).toContain("env.ARMY_DECISION_KEY_SET == 'true'");
    expect(cache).toContain("!contains(github.event.pull_request.labels.*.name, 'army-full')");
    expect(install).toContain("steps.decision_cache.outputs.cache-hit");
    expect(install).toContain("! node scripts/tester-army/installed-dependencies.mjs");
    expect(install).not.toContain("secrets.");
    expect(install).toMatch(/^\s+id: decision_install$/mu);
    expect(install).toMatch(/^\s+continue-on-error: true$/mu);
    expect(install).toContain("github.event_name == 'pull_request' && env.ARMY_DECISION_KEY_SET == 'true'");
    expect(install).toContain("!contains(github.event.pull_request.labels.*.name, 'army-full')");
    // Review of the decision filter: the selection's own answer, which already says no when no journey is selected
    // (decisionSkipped), and also when the shared core changes, so a lockfile change never installs beside the key.
    expect(install).toContain("steps.select.outputs.decision == 'ask'");
    expect(install).not.toContain("steps.select.outputs.mode");
    const asking = select.find((step) => /^\s+id: decision$/mu.test(step));
    expect(asking).toMatch(/^\s+if: steps\.decision_install\.outcome == 'success'$/mu);
    expect(asking).toMatch(/^\s+continue-on-error: true$/mu);
    expect(asking).toContain("run: node --import tsx scripts/tester-army/decision-listing.ts --selection .e2e/army/ci/selection.json --out .e2e/army/ci/decision.json");
    const narrowing = select.find((step) => /^\s+id: narrow$/mu.test(step));
    expect(narrowing).toMatch(/^\s+if: steps\.decision\.outcome == 'success'$/mu);
    expect(narrowing).toMatch(/^\s+continue-on-error: true$/mu);
    expect(narrowing).toContain('select-journeys.ts "${args[@]}" --decision .e2e/army/ci/decision.json');
    // The narrowed plan when the model answered, else the selection by impact: never an empty output.
    for (const output of ["mode", "full_only_mode", "critical_shards", "takeoff_shards"]) {
      expect(jobs["army-select"]).toContain(`\n      ${output}: \${{ ${output.endsWith("_shards") ? `steps.share.outputs.${output} || ` : ""}steps.narrow.outputs.${output} || steps.select.outputs.${output} }}\n`);
    }
    // No job reads the file list as an output: each shard receives its files from the matrix.
    expect(jobs["army-select"]).not.toMatch(/^ {6}files: /mu);
    // An empty or missing selector output must run the journeys: only an
    // explicit none skips the shards (an empty matrix then fails, never passes).
    const shard = jobs["army-critical-shard"];
    expect(shard).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) && needs\.army-select\.result == 'success' && needs\.army-select\.outputs\.mode != 'none' && github\.event_name != 'pull_request' \}\}$/mu);
    expect(shard).not.toMatch(/mode == /u);
    expect(shard).toContain("\n        include: ${{ fromJSON(needs.army-select.outputs.critical_shards) }}\n");
    const journeys = steps(shard).find((step) => step.trimStart().startsWith("Run native database and TesterArmy critical journeys"));
    expect(journeys).toBeDefined();
    expect(journeys).toMatch(/^\s+E2E_ARMY_WORKERS: "2"$/mu);
    expect(journeys).toMatch(/^\s+ARMY_FILES: \$\{\{ steps\.first\.outputs\.files \|\| matrix\.files \}\}$/mu);
    expect(journeys).toContain('run: node --import tsx scripts/tester-army/memory-guard.ts --reserve-mib 1536 --swap-max-mib 2048 -- node --import tsx scripts/run-tester-army-ci.ts critical --shard "$ARMY_SHARD" ${ARMY_FILES:+--files "$ARMY_FILES"}');

    for (const file of fs.readdirSync(path.join(root, ".github/workflows"))) {
      const other = read(`.github/workflows/${file}`);
      const count = other.split("E2E_ARMY_WORKERS").length - 1;
      expect(count, file).toBe(file === "e2e-army-critical.yml" ? 1 : 0);
    }

    // The critical workflow no longer follows a push to main: it restores the Next build cache and never saves it.
    // The one save is the full campaign's build job, on a push to main, once the build succeeded.
    const draftSaves = steps(workflow).filter((step) => /uses: actions\/cache\/save@/u.test(step));
    expect(draftSaves.map((save) => save.trimStart().split("\n")[0])).toEqual(["Save this PR merge's production build"]);
    expect(draftSaves[0]).toContain("if: steps.bundle.outcome == 'success'");
    expect(workflow).not.toMatch(/uses: actions\/cache@/u);
    const full = read(".github/workflows/e2e-army-full.yml");
    const saves = steps(full).filter((step) => /uses: actions\/cache\/save@/u.test(step));
    expect(saves.map((save) => save.trimStart().split("\n")[0])).toEqual(["Save the Army Next build cache"]);
    expect(saves[0]).toMatch(/if: .*github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && steps\.build\.outcome == 'success'/u);
    expect(steps(jobBlocks(full)["army-full-build"]).filter((step) => step.trimStart().startsWith("Save the Army Next build cache"))).toHaveLength(1);
    expect(full).not.toMatch(/uses: actions\/cache@/u);
    for (const file of fs.readdirSync(path.join(root, ".github/workflows"))) {
      if (file !== "e2e-army-full.yml") expect(read(`.github/workflows/${file}`), file).not.toContain("Save the Army Next build cache");
    }
  });

  it("runs the takeoff journeys a change reaches in parallel shard jobs, at one worker, skipping only an explicit none", () => {
    const workflow = read(".github/workflows/e2e-army-critical.yml");
    const jobs = jobBlocks(workflow);
    expect(Object.keys(jobs)).toEqual(["proof", "calc-pr", "calc-pr-result", "army-pr-scope", "army-select", "army-build", "army-critical-shard", "army-critical-pr-shard", "army-critical-pr-first", "army-takeoff-shard", "army-takeoff-pr-shard", "army-takeoff-pr-first", "army-critical-independent", "army-critical-shared", "army-takeoff"]);
    const shard = jobs["army-takeoff-shard"];
    // Same decision as the critical shards: army-select's, read once, never recomputed; army-build's result never skips it.
    expect(shard).toMatch(/^ {4}needs: \[army-select, army-build\]$/mu);
    expect(shard).not.toMatch(/scripts\/tester-army\/select-journeys\.ts/u);
    // An empty or missing output runs the journeys (an empty matrix then fails, never passes).
    expect(shard).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) && needs\.army-select\.result == 'success' && needs\.army-select\.outputs\.full_only_mode != 'none' && github\.event_name != 'pull_request' \}\}$/mu);
    expect(shard).not.toMatch(/full_only_mode == /u);
    expect(shard).toContain("\n        include: ${{ fromJSON(needs.army-select.outputs.takeoff_shards) }}\n");
    const remaining = jobs["army-takeoff-pr-shard"];
    expect(remaining).toContain("needs: [army-select]");
    expect(remaining).toContain("steps: *takeoff-shard-steps");
    expect(remaining).not.toContain("E2E_ARMY_WORKERS");
    expect(remaining).toContain("include: ${{ fromJSON(needs.army-select.outputs.takeoff_remaining) }}");
    expect(shard).not.toMatch(/uses: actions\/cache\/save@/u);
    const run = steps(shard).find((step) => step.trimStart().startsWith("Run native database and TesterArmy takeoff journeys"));
    expect(run).toBeDefined();
    expect(run).toMatch(/^\s+ARMY_FILES: \$\{\{ steps\.first\.outputs\.files \|\| matrix\.files \}\}$/mu);
    expect(run).toContain('run: node --import tsx scripts/run-tester-army-ci.ts full --shard "$ARMY_SHARD" ${ARMY_FILES:+--files "$ARMY_FILES"}');
    // One worker, as in the nightly full suite where these journeys are qualified.
    expect(shard).not.toContain("E2E_ARMY_WORKERS");
    expect(jobs["army-takeoff"]).toContain("No takeoff journey reached by this change");
  });
});

/** Job bodies of a workflow, by job id, in file order. */
function jobBlocks(workflow: string): Record<string, string> {
  const body = workflow.slice(workflow.search(/^jobs:\s*$/mu));
  const parts = body.split(/^ {2}([A-Za-z0-9_-]+):\s*$/mu).slice(1);
  const jobs: Record<string, string> = {};
  for (let index = 0; index < parts.length; index += 2) jobs[parts[index]] = parts[index + 1];
  return jobs;
}
