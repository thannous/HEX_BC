import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CALC_V3_OUTSIDE_AREAS, calcV3Outside, pathReferences, signInProof } from "../../scripts/tester-army/calc-v3-outside";
import { CALC_V3_PHASES } from "../../scripts/tester-army/calc-v3-phases";
import { ciCorpus, executableText, invokedScriptNames, type InvocationCorpus } from "../../scripts/tester-army/ci-invocations";
import { calcV3Impact, loadCalcV3Repository, selectCalcV3FromRepository, type CalcV3Repository } from "../../scripts/tester-army/select-calc-v3";
import { isEntryPoint, MAP_PATH, matchesAny, selectFromRepository, selectJourneys } from "../../scripts/tester-army/select-journeys";
import {
  fileAtRevision, impactMapChange, packageJsonChange, PACKAGE_JSON, selectionDataChanges, type DataChange,
} from "../../scripts/tester-army/selection-data-diff";

// What a small pull request runs (docs/testing/tester-army-ci.md, "Sélection par impact des parcours critical"): the
// three development-tooling pull requests of 6 December 2026 (#1000, #1001, #1002) ran the 22 calc-v3 phases, and two
// of them the whole critical and takeoff suites, for changes no phase or journey could observe. What this file must
// catch: a proof that says "outside" for what a phase or CI does run, and a proof that silently stops proving.
const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
let repository: CalcV3Repository;
let ci: InvocationCorpus;
// The tree read once, with both corpora: about 4 s here, up to 6.5 times more on a CI runner.
beforeAll(() => {
  repository = loadCalcV3Repository(root);
  ci = ciCorpus(root, repository.map, repository.graph, repository.files);
  repository.outside.jobCorpus();
}, 90_000);

const calc = (paths: string[], data: ReadonlyMap<string, DataChange> | string | null = null) => selectCalcV3FromRepository(repository, paths, data);
const critical = (paths: string[], dataChanges?: ReadonlyMap<string, DataChange>) =>
  selectJourneys({ map: repository.map, graph: repository.graph, event: "pull_request", paths, dataChanges });
type PackageJson = { scripts: Record<string, string>; dependencies: Record<string, string>; engines?: unknown; overrides?: unknown };
type StoredMap = { nonRuntime: string[]; full: string[]; rules: Array<{ paths: string[] }> };
function edited<T>(file: string, edit: (json: T) => void): string {
  const json = JSON.parse(read(file)) as T;
  edit(json);
  return `${JSON.stringify(json, null, 2)}\n`;
}
const packageChange = (base: string | null, head: string | null = read(PACKAGE_JSON)) => packageJsonChange(base, head, () => ci);
const mapChange = (base: string | null, head: string | null = read(MAP_PATH)) =>
  impactMapChange(base, head, { map: repository.map, graph: repository.graph, repositoryFiles: repository.files, corpus: () => ci });

describe("proportionate selection of the three development-tooling pull requests", () => {
  it("runs no calc-v3 phase for the login page and the development launchers (#1000), while the critical login setup runs", () => {
    const paths = ["src/app/login/page.tsx", "src/app/login/local-sign-in.ts", "scripts/dev-chatgpt-local.mjs", "scripts/dev-supabase-env.mjs"];
    const phases = calc(paths);
    expect(phases.phases).toEqual([]);
    expect(phases.notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/^src\/app\/login\/page\.tsx \(login\): the phases sign in there with the controls of e2e\/army\/critical\/auth\.setup\.e2e\.ts/u),
      "scripts/dev-local.mjs: no calc-v3 job runs, loads or names it",
    ]));
    const selection = critical(paths);
    expect(selection.mode).toBe("files");
    expect(selection.files).toEqual(expect.arrayContaining([repository.map.suite.setup, ...repository.map.suite.anonymous]));
  });

  it("runs nothing for a development script added to package.json and declared non-runtime in the map (#1001)", () => {
    const [name, script] = ["dev:devices", "scripts/dev-devices.mjs"];
    expect(JSON.parse(read(PACKAGE_JSON)).scripts[name]).toBe(`node ${script}`);
    expect(repository.map.nonRuntime).toContain(script);
    const changes = new Map([
      [PACKAGE_JSON, packageChange(edited<PackageJson>(PACKAGE_JSON, (json) => { delete json.scripts[name]; }))],
      [MAP_PATH, mapChange(edited<StoredMap>(MAP_PATH, (json) => { json.nonRuntime = json.nonRuntime.filter((entry) => entry !== script); }))],
    ]);
    expect(changes.get(PACKAGE_JSON)).toEqual({ inert: true, reason: `package.json: only scripts no CI job runs changed (${name})` });
    expect(changes.get(MAP_PATH)).toEqual({ inert: true, reason: `${MAP_PATH}: only adds scripts no CI job runs, loads or names (${script})` });
    const paths = [PACKAGE_JSON, script, MAP_PATH, "src/test/dev-devices.test.ts", "docs/testing/development-https.md"];
    expect(critical(paths, changes)).toMatchObject({ mode: "none", fullOnly: { mode: "none" } });
    expect(calc(paths, changes).phases).toEqual([]);
    // Without a base to compare with, both stay shared inputs.
    expect(critical(paths).mode).toBe("full");
    expect(calc(paths).phases).toEqual(CALC_V3_PHASES);
  });

  it("runs no calc-v3 phase for the profile's API key entry and the proxy boundary (#1002), and every one beside a shared-core change", () => {
    const paths = ["src/components/ai/ApiKeyAccessEntry.tsx", "src/lib/ai/access/route-boundary.ts", "src/lib/http/dev-https-proxy.ts"];
    const phases = calc(paths);
    expect(phases.phases).toEqual([]);
    expect(phases.notes).toEqual(expect.arrayContaining([
      "src/app/dashboard/profile/page.tsx (profile-ai-access): no phase visits it",
      "src/app/api/ai-access/api-key/test/route.ts (profile-ai-access): no phase visits it",
    ]));
    expect(critical(paths).mode).toBe("files");
    // The merged pull request also changed what the critical login setup loads: every journey and phase ran, rightly.
    expect(calc([...paths, "src/lib/ai/access/api-key-errors.ts"]).phases).toEqual(CALC_V3_PHASES);
    expect(critical([...paths, "src/lib/ai/access/api-key-errors.ts"]).mode).toBe("full");
  });
});

describe("package.json and the impact map compared with their base", () => {
  it("keeps package.json a shared input for anything but scripts no CI job runs", () => {
    const head = JSON.parse(read(PACKAGE_JSON));
    const dependency = Object.keys(head.dependencies)[0];
    const refused: Array<[string, string | null, RegExp]> = [
      ["a dependency bump", edited<PackageJson>(PACKAGE_JSON, (json) => { json.dependencies[dependency] = "0.0.0-base"; }), /^package\.json: dependencies changed$/u],
      ["engines", edited<PackageJson>(PACKAGE_JSON, (json) => { delete json.engines; }), /^package\.json: engines changed$/u],
      ["overrides", edited<PackageJson>(PACKAGE_JSON, (json) => { json.overrides = {}; }), /^package\.json: overrides changed$/u],
      ["the build", edited<PackageJson>(PACKAGE_JSON, (json) => { json.scripts.build = "echo base"; }), /the script build is run in CI/u],
      ["a script the build runs", edited<PackageJson>(PACKAGE_JSON, (json) => { json.scripts["build:compile"] = "echo base"; }), /the script build:compile is run in CI/u],
      ["a quality gate script", edited<PackageJson>(PACKAGE_JSON, (json) => { json.scripts.typecheck = "echo base"; }), /the script typecheck is run in CI \(\.github\/workflows\/quality-gate\.yml\)/u],
      ["an Army runner script", edited<PackageJson>(PACKAGE_JSON, (json) => { json.scripts["e2e:army:ci"] = "echo base"; }), /the script e2e:army:ci is run in CI/u],
      ["an unreadable base", null, /cannot be read/u],
      ["a base that is not JSON", "{", /cannot be read/u],
    ];
    for (const [what, base, reason] of refused) {
      const change = packageChange(base);
      expect(change, what).toMatchObject({ inert: false, reason: expect.stringMatching(reason) });
      const changes = new Map([[PACKAGE_JSON, change]]);
      expect(critical([PACKAGE_JSON], changes).mode, what).toBe("full");
      expect(calc([PACKAGE_JSON], changes).phases, what).toEqual(CALC_V3_PHASES);
    }
    expect(packageChange(JSON.stringify(head))).toEqual({ inert: true, reason: "package.json: only its layout or key order changed" });
  });

  it("keeps the impact map a shared input unless it only adds inert scripts to nonRuntime or docs", () => {
    const add = (entry: string) => edited<StoredMap>(MAP_PATH, (json) => { json.nonRuntime.push(entry); });
    const refused: Array<[string, string, string, RegExp]> = [
      ["a rule edit", edited<StoredMap>(MAP_PATH, (json) => { json.rules[0].paths.push("src/never-matched/**"); }), read(MAP_PATH), /: rules changed$/u],
      ["a full edit", edited<StoredMap>(MAP_PATH, (json) => { json.full = json.full.filter((glob) => glob !== PACKAGE_JSON); }), read(MAP_PATH), /: full changed$/u],
      ["a removed entry", add("scripts/removed-tool.mjs"), read(MAP_PATH), /nonRuntime loses scripts\/removed-tool\.mjs/u],
      ["a glob", read(MAP_PATH), add("scripts/dev-*.mjs"), /is a glob/u],
      ["application code", read(MAP_PATH), add("src/lib/browser-download.ts"), /is not under scripts\//u],
      ["a missing file", read(MAP_PATH), add("scripts/zz-missing-tool.mjs"), /is not a file of the tree/u],
      ["a shared input", read(MAP_PATH), add("scripts/next-build.mjs"), /is a shared input \(full\)/u],
      ["an imported script", read(MAP_PATH), add("scripts/dev-supabase-env.mjs"), /is imported by scripts\//u],
      ["a script the quality gate runs", read(MAP_PATH), add("scripts/check-repository-hygiene.mjs"), /is run, loaded or named in CI/u],
    ];
    for (const [what, base, head, reason] of refused) {
      const change = mapChange(base, head);
      expect(change, what).toMatchObject({ inert: false, reason: expect.stringMatching(reason) });
      const changes = new Map([[MAP_PATH, change]]);
      expect(critical([MAP_PATH], changes).mode, what).toBe("full");
      expect(calc([MAP_PATH], changes).phases, what).toEqual(CALC_V3_PHASES);
    }
  });

  it("compares with a git revision, and leaves both shared inputs when the base cannot be read", { timeout: 120_000 }, () => {
    const inputs = { root, paths: [PACKAGE_JSON, MAP_PATH], map: repository.map, graph: repository.graph, repositoryFiles: repository.files, corpus: () => ci };
    for (const base of ["0".repeat(40), "--output=x", null]) {
      for (const change of selectionDataChanges({ ...inputs, base }).values()) expect(change.inert, String(base)).toBe(false);
    }
    // The working tree against its own commit: nothing changed, as a CI checkout reads it (a local edit of either is skipped).
    if ([PACKAGE_JSON, MAP_PATH].some((file) => fileAtRevision(root, "HEAD", file) !== read(file))) return;
    for (const change of selectionDataChanges({ ...inputs, base: "HEAD" }).values()) expect(change.inert).toBe(true);
    expect(calc([PACKAGE_JSON], "HEAD").phases).toEqual([]);
    // The command line decision reads the same comparison from its --base.
    expect(selectFromRepository(root, { event: "pull_request", base: "HEAD", paths: [PACKAGE_JSON], repositoryFiles: [...repository.files] }).mode).toBe("none");
    expect(selectFromRepository(root, { event: "push", base: "HEAD", paths: [PACKAGE_JSON], repositoryFiles: [...repository.files] }).mode).toBe("full");
  });
});

describe("entry points outside the calc-v3 phases", () => {
  it("keeps every phase for what the phases visit, what no proof covers, and deleted paths", () => {
    for (const file of [
      "src/app/dashboard/estimates/[versionId]/edit/page.tsx", "src/lib/estimates/generated-ouvrages.ts",
      // The phases open affaire pages under computed paths, which cover its takeoff tab.
      "src/app/dashboard/affaires/[projectId]/takeoff/page.tsx",
      // Only journeys of other suites name it: no application entry point accounts for it.
      "src/app/api/takeoff/health/route.ts",
      "src/app/login/deleted-helper.ts", "scripts/deleted-tool.mjs",
    ]) expect(calc([file]).phases, file).toEqual(CALC_V3_PHASES);
  });

  it("reads the pages and routes the phases open, so that an unread phase never looks like an unvisited page", () => {
    const visited = repository.outside.visited();
    for (const route of ["src/app/dashboard/estimates/[versionId]/edit/page.tsx", "src/app/dashboard/affaires/[projectId]/page.tsx",
      "src/app/dashboard/estimates/new/page.tsx", "src/app/login/page.tsx", "src/app/api/estimates/route.ts"]) {
      expect(visited.has(route), route).toBe(true);
    }
    const topLevel = new Set(["dashboard", "api", "login"]);
    for (const text of ['await app.open("/dashboard/profile");', "await open(`/dashboard/profile?tab=${tab}`);",
      "await expect(browser).toHaveURL(/\\/dashboard\\/profile/);"]) {
      expect(pathReferences(text, topLevel), text).toContainEqual(expect.objectContaining({ segments: ["dashboard", "profile"] }));
    }
  });

  it("proves each declared area on this tree, or the declaration is stale", () => {
    for (const area of CALC_V3_OUTSIDE_AREAS) {
      const entries = repository.files.filter((file) => matchesAny(file, area.paths) && isEntryPoint(repository.graph, file));
      expect(entries.length, area.id).toBeGreaterThan(0);
      expect(entries.some((file) => repository.outside.entry(file, file)), area.id).toBe(true);
    }
  });

  it("brings the phases back when a page the phases visit loads an API family declared outside", { timeout: 60_000 }, () => {
    const { map, graph, runner, files } = repository;
    const client = "src/components/ai/ai-access-api.ts", editor = "src/app/dashboard/estimates/[versionId]/edit/page.tsx";
    const importers = new Map(graph.importers).set(client, new Set([...graph.importers.get(client) ?? [], editor]));
    const changed = { ...graph, importers };
    const outside = calcV3Outside({ root, map, graph: changed, repositoryFiles: files, runner, ownInputs: [] });
    expect(calcV3Impact(map, changed, runner, "src/app/api/ai-access/api-key/test/route.ts", outside)).toEqual({ all: expect.stringMatching(/^Impact not mapped/u) });
  });

  it("brings the phases back for a script a calc-v3 job runs, and knows what the jobs run", { timeout: 60_000 }, () => {
    const job = repository.outside.jobCorpus();
    for (const file of ["scripts/next-build.mjs", "scripts/run-tester-army-ci.ts", "scripts/tester-army/calc-v3-campaign.ts", "scripts/tester-army/army-build.ts"]) {
      expect(job.files.has(file), file).toBe(true);
    }
    for (const file of ["scripts/dev-local.mjs", "scripts/dev-chatgpt-local.mjs", "scripts/dev-devices.mjs"]) expect(job.files.has(file), file).toBe(false);
    // A phase journey that starts importing a development launcher: the launchers then run in its job.
    const { map, graph, runner, files } = repository;
    const phase = "e2e/army/local/estimate-totals-order.e2e.ts";
    const imports = new Map(graph.imports).set(phase, new Set([...graph.imports.get(phase) ?? [], "scripts/dev-local.mjs"]));
    const outside = calcV3Outside({ root, map, graph: { ...graph, imports }, repositoryFiles: files, runner, ownInputs: [] });
    expect(calcV3Impact(map, graph, runner, "scripts/dev-chatgpt-local.mjs", outside)).toEqual({ all: expect.stringMatching(/^Run by a calc-v3 job: /u) });
  });

  it("calls the login page proven only for sign-ins the critical login setup performs, on a change the critical selection runs", () => {
    expect(repository.outside.login()).toMatchObject({ proven: true });
    const setup = { file: "setup", text: [
      'await app.open("/login");', 'await screen.getByLabel("Email", { exact: true }).fill(user);',
      'await screen.getByRole("button", "Se connecter", { exact: true }).tap();', "await expect(browser).toHaveURL(/\\/dashboard/);",
    ].join("\n") };
    expect(signInProof(setup, [{ file: "phase", text: setup.text }]).proven).toBe(true);
    expect(signInProof(setup, [{ file: "phase", text: "readyUrl: `${origin}/login`," }]).proven).toBe(true);
    for (const text of [setup.text.replace('"Se connecter"', '"Mot de passe oublié"'), "await expect(browser).toHaveURL(/\\/login(?:\\?|$)/);"]) {
      expect(signInProof(setup, [{ file: "phase", text }]), text).toMatchObject({ proven: false });
    }
    // A change the critical selection runs no journey for proves nothing there.
    expect(repository.outside.entry("src/app/login/page.tsx", "docs/testing/notes.md")).toBeNull();
  });
});

describe("what CI invokes", () => {
  it("knows the scripts the workflows, the build and the runners invoke, and not the development ones", () => {
    for (const name of ["build", "build:compile", "lint", "typecheck", "test:ci:node", "validate-openapi", "e2e:army:ci"]) expect(ci.scripts.has(name), name).toBe(true);
    for (const name of ["dev:devices", "dev"]) expect(ci.scripts.has(name), name).toBe(false);
    expect(ci.files.has("scripts/next-build.mjs")).toBe(true);
    expect(ci.files.has("scripts/dev-devices.mjs")).toBe(false);
  });

  it("reads npm invocations in their usual forms, and every word of a file that computes the name", () => {
    const defined = new Map(["a", "b:c", "test", "prepare", "x", "y"].map((name) => [name, ""]));
    expect(invokedScriptNames("run: npm run b:c -- --flag", defined)).toEqual(["b:c"]);
    expect(invokedScriptNames('spawn("npm", ["run", "--silent", "a"]);', defined)).toEqual(["a"]);
    expect(invokedScriptNames("npm ci && npm test", defined).sort()).toEqual(["prepare", "test"]);
    expect(invokedScriptNames('const steps = { x: 1 }; spawn("npm", ["run", step]);', defined)).toEqual(["x"]);
    expect(invokedScriptNames('spawn("npm", ["run", name]); Object.keys(pkg.scripts);', defined).sort()).toEqual([...defined.keys()].sort());
    expect(invokedScriptNames("// a comment about `run`, never a call\nnpm install", defined)).toEqual(["prepare"]);
    expect(executableText("tool.mjs", "// npm run a\n/* npm run b */\nrun(); // npm run x")).not.toMatch(/npm run [ab]/u);
    expect(executableText("tool.mjs", "run(); // npm run x")).toContain("npm run x");
    expect(executableText("ci.yml", "  # npm run a\n  run: npm run b")).not.toContain("npm run a");
  });
});
