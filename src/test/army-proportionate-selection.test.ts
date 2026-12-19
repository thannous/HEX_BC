import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CALC_V3_OUTSIDE_AREAS, calcV3Outside, namesVerticalSurvey, pathReferences, signInPairs, signInProof, signInWitnesses,
} from "../../scripts/tester-army/calc-v3-outside";
import { CALC_V3_PHASE_DEFINITIONS, CALC_V3_PHASES, type CalcV3Phase } from "../../scripts/tester-army/calc-v3-phases";
import { ciCorpus, executableText, invokedScriptNames, namedFiles, type InvocationCorpus } from "../../scripts/tester-army/ci-invocations";
import {
  calcV3Impact, loadCalcV3GroupDurations, loadCalcV3Repository, selectCalcV3FromRepository, type CalcV3Repository,
} from "../../scripts/tester-army/select-calc-v3";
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
let witnesses: CalcV3Phase[];
// The tree read once, with both corpora: about 4 s here, up to 6.5 times more on a CI runner.
beforeAll(() => {
  repository = loadCalcV3Repository(root);
  ci = ciCorpus(root, repository.map, repository.graph, repository.files);
  repository.outside.jobCorpus();
  witnesses = repository.outside.witnesses();
}, 90_000);

const calc = (paths: string[], data: ReadonlyMap<string, DataChange> | string | null = null) => selectCalcV3FromRepository(repository, paths, data);
const critical = (paths: string[], dataChanges?: ReadonlyMap<string, DataChange>) =>
  selectJourneys({ map: repository.map, graph: repository.graph, event: "pull_request", paths, dataChanges });
const measured = (phase: CalcV3Phase) => {
  const durations = loadCalcV3GroupDurations(root);
  return durations?.seconds[phase] ?? durations?.defaultSeconds ?? 0;
};
type PackageJson = { scripts: Record<string, string>; dependencies: Record<string, string>; engines?: unknown; overrides?: unknown };
type StoredMap = { nonRuntime: string[]; full: string[]; rules: Array<{ paths: string[] }> };
function edited<T>(file: string, edit: (json: T) => void): string {
  const json = JSON.parse(read(file)) as T;
  edit(json);
  return `${JSON.stringify(json, null, 2)}\n`;
}
const scripts = (edit: (scripts: Record<string, string>) => void) => edited<PackageJson>(PACKAGE_JSON, (json) => edit(json.scripts));
const packageChange = (base: string | null, head: string | null = read(PACKAGE_JSON)) => packageJsonChange(base, head, () => ci);
const mapChange = (base: string | null, head: string | null = read(MAP_PATH), extraFiles: string[] = []) =>
  impactMapChange(base, head, { map: repository.map, graph: repository.graph, repositoryFiles: [...repository.files, ...extraFiles], corpus: () => ci });

describe("proportionate selection of the three development-tooling pull requests", () => {
  it("runs only the sign-in witnesses for the login page and the development launchers (#1000)", () => {
    const paths = ["src/app/login/page.tsx", "src/app/login/local-sign-in.ts", "scripts/dev-chatgpt-local.mjs", "scripts/dev-supabase-env.mjs"];
    const phases = calc(paths);
    expect(phases.phases).toEqual(witnesses);
    expect(phases.notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/^src\/app\/login\/page\.tsx \(login\): the phases sign in there only as /u),
      "scripts/dev-local.mjs: no calc-v3 job runs, loads or names it",
    ]));
    expect(critical(paths).mode).toBe("files");
  });

  it("runs nothing for a development script added to package.json and declared non-runtime in the map (#1001)", () => {
    const [name, script] = ["dev:devices", "scripts/dev-devices.mjs"];
    expect(JSON.parse(read(PACKAGE_JSON)).scripts[name]).toBe(`node ${script}`);
    expect(repository.map.nonRuntime).toContain(script);
    const changes = new Map([
      [PACKAGE_JSON, packageChange(scripts((list) => { delete list[name]; }))],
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

  it("selects every phase for the profile reached by the CGV journey (#1520) and the AI access routes (#1463)", () => {
    const paths = ["src/components/ai/ApiKeyAccessEntry.tsx", "src/lib/ai/access/route-boundary.ts", "src/lib/http/dev-https-proxy.ts"];
    // V3M02 is critical-only, but it shares the emission-v3 file. The static
    // selection reads the whole file and cannot prove the profile unvisited.
    for (const page of ["src/app/dashboard/profile/page.tsx", "src/app/dashboard/profile/cgv/page.tsx"]) {
      expect(repository.outside.visited().has(page), page).toBe(true);
      expect(calc([page])).toMatchObject({ phases: CALC_V3_PHASES, reason: `Impact not mapped: ${page}` });
    }
    expect(calc(paths.slice(0, 1))).toMatchObject({
      phases: CALC_V3_PHASES, reason: `Impact not mapped: ${paths[0]} (through src/app/dashboard/profile/page.tsx)`,
    });
    // #1002 ran only the sign-in witnesses for the two boundaries: the routes under /api/ai-access were called by
    // the profile alone. Since #1463 screens of an affaire read the key's state there (useProfileKeyCeiling), and the
    // phases open those screens: the routes are no longer outside, and unproven, every phase runs.
    for (const boundary of paths.slice(1)) {
      expect(calc([boundary])).toMatchObject({
        phases: CALC_V3_PHASES,
        reason: `Impact not mapped: ${boundary} (through src/app/api/ai-access/api-key/test/route.ts)`,
      });
    }
    expect(calc(["src/app/api/ai-access/api-key/route.ts"]).reason).toBe(
      "Impact not mapped: src/app/api/ai-access/api-key/route.ts (through src/app/dashboard/affaires/[projectId]/demandes-materiel/[requestId]/page.tsx)",
    );
    expect(calc(paths).phases).toEqual(CALC_V3_PHASES);
    expect(critical(paths).mode).toBe("files");
    // The merged pull request also changed what the critical login setup loads: every journey and phase ran, rightly.
    expect(calc([...paths, "src/lib/ai/access/api-key-errors.ts"]).phases).toEqual(CALC_V3_PHASES);
    expect(critical([...paths, "src/lib/ai/access/api-key-errors.ts"]).mode).toBe("full");
  });
});

describe("the login page and its sign-in witnesses", () => {
  it("runs exactly the witnesses for a login change, whatever the critical selection runs", () => {
    expect(witnesses.length).toBeGreaterThan(0);
    const login = ["src/app/login/login-form.tsx", "src/app/login/page.tsx"];
    const unvisited = "src/app/dashboard/admin/takeoff/item-template/page.tsx";
    expect(calc([unvisited])).toMatchObject({ phases: [], notes: [`${unvisited} (takeoff-screens): no phase visits it`] });
    for (const paths of [["src/app/login/page.tsx"], login, [...login, unvisited]]) {
      expect(calc(paths).phases, paths.join()).toEqual(witnesses);
    }
    expect(calc([...login, "src/app/dashboard/profile/page.tsx"]).phases).toEqual(CALC_V3_PHASES);
  });

  it("covers every login setup, browser target and server mode the phases sign in with, by its cheapest phase", () => {
    const pairs = signInPairs();
    // Today: the critical setup on desktop and on mobile, the offer setup on desktop.
    expect(pairs.size).toBeGreaterThanOrEqual(3);
    for (const [pair, phases] of pairs) {
      const witness = witnesses.filter((phase) => phases.includes(phase));
      expect(witness, pair).toHaveLength(1);
      expect(Math.min(...phases.map(measured)), pair).toBe(measured(witness[0]));
    }
    // A phase that signs in on a new target, or with the collector (another network guard, app.url /login), brings its own witness.
    const tablet = { ...CALC_V3_PHASE_DEFINITIONS, journeys: { ...CALC_V3_PHASE_DEFINITIONS.journeys, target: "chromium-mobile" as const, serverMode: "development" as const } };
    expect(signInWitnesses(measured, tablet)).toContain("journeys");
    const collected = { ...CALC_V3_PHASE_DEFINITIONS, journeys: { ...CALC_V3_PHASE_DEFINITIONS.journeys, sentinelCollector: true } };
    expect(signInWitnesses(measured, collected)).toContain("journeys");
  });

  it("proves the login page only for sign-ins the phases' setups perform, and never for an empty proof", () => {
    expect(repository.outside.login()).toMatchObject({ proven: true });
    const setup = { file: "setup", text: [
      'await app.open("/login");', 'await screen.getByLabel("Email", { exact: true }).fill(user);',
      'await screen.getByRole("button", "Se connecter", { exact: true }).tap();', "await expect(browser).toHaveURL(/\\/dashboard/);",
    ].join("\n") };
    const forgotten = 'await screen.getByRole("link", "Mot de passe oublié").tap();';
    expect(signInProof([setup], [setup, { file: "profile", text: "app: {\n  url: `${origin}/login`,\n  readyUrl: `${origin}/login`," }]).proven).toBe(true);
    for (const [what, setups, phases] of [
      ["another control", [setup], [setup, { file: "phase", text: setup.text.replace('"Se connecter"', '"Mot de passe oublié"') }]],
      ["a redirect expected on the login page", [setup], [setup, { file: "phase", text: "await expect(browser).toHaveURL(/\\/login(?:\\?|$)/);" }]],
      ["an absolute URL", [setup], [setup, { file: "phase", text: `await app.open("http://127.0.0.1:3000/login");\n${forgotten}\nawait expect(browser).toHaveURL(/\\/dashboard/);` }]],
      ["a control after a URL check that is not the dashboard", [setup], [setup, { file: "phase",
        text: `await app.open("/login");\nawait expect(browser).toHaveURL(/connexion/);\n${forgotten}\nawait expect(browser).toHaveURL(/\\/dashboard/);` }]],
      ["a url property opened", [setup], [setup, { file: "phase", text: `await app.open({ url: "/login" });\n${forgotten}\nawait expect(browser).toHaveURL(/\\/dashboard/);` }]],
      ["a negated URL check before another control", [setup], [setup, { file: "phase",
        text: `await app.open("/login");\nawait expect(browser).not.toHaveURL(/\\/dashboard/);\n${forgotten}\nawait expect(browser).toHaveURL(/\\/dashboard/);` }]],
      ["a url property that is not a profile's", [setup], [setup, { file: "phase",
        text: 'await expect(page).toMatchObject({\n  url: expect.stringContaining("/login?next="),\n});' }]],
      ["a control declared before the sign-in", [setup], [setup, { file: "phase",
        text: `const forgotten = screen.getByRole("link", "Mot de passe oublié");\nawait app.open("/login");\nawait forgotten.tap();\nawait expect(browser).toHaveURL(/\\/dashboard/);` }]],
      ["no phase file", [setup], []],
      ["a setup that never names /login", [{ file: "setup", text: "await app.open(routes.login);" }], [{ file: "setup", text: "await app.open(routes.login);" }]],
      ["no setup", [], [setup]],
    ] as const) {
      expect(signInProof(setups, phases), what).toMatchObject({ proven: false });
    }
  });
});

describe("package.json and the impact map compared with their base", () => {
  it("keeps package.json a shared input for anything but scripts no CI job runs, under their old or new name", () => {
    const head = JSON.parse(read(PACKAGE_JSON));
    const dependency = Object.keys(head.dependencies)[0];
    // The base is the head with the change undone: base → head adds, removes or renames what the row says.
    const refused: Array<[string, string | null, RegExp]> = [
      ["a dependency bump", edited<PackageJson>(PACKAGE_JSON, (json) => { json.dependencies[dependency] = "0.0.0-base"; }), /^package\.json: dependencies changed$/u],
      ["engines", edited<PackageJson>(PACKAGE_JSON, (json) => { delete json.engines; }), /^package\.json: engines changed$/u],
      ["overrides", edited<PackageJson>(PACKAGE_JSON, (json) => { json.overrides = {}; }), /^package\.json: overrides changed$/u],
      ["the build", scripts((list) => { list.build = "echo base"; }), /the script build is run in CI/u],
      ["a script the build runs", scripts((list) => { list["build:compile"] = "echo base"; }), /the script build:compile is run in CI/u],
      ["a quality gate script", scripts((list) => { list.typecheck = "echo base"; }), /the script typecheck is run in CI \(\.github\/workflows\/quality-gate\.yml\)/u],
      ["an Army runner script", scripts((list) => { list["e2e:army:ci"] = "echo base"; }), /the script e2e:army:ci is run in CI/u],
      // Install hooks npm runs on its own on npm ci (npm 11): added in the head.
      ...["prepublish", "preprepare", "postinstall", "dependencies"].map((hook): [string, string, RegExp] =>
        [`an added ${hook}`, read(PACKAGE_JSON), new RegExp(`the script ${hook} is run in CI \\(npm and the platforms`, "u")]),
      ["an unreadable base", null, /cannot be read/u],
      ["a base that is not JSON", "{", /cannot be read/u],
    ];
    for (const [what, base, reason] of refused) {
      const head = what.startsWith("an added ")
        ? scripts((list) => { list[what.slice("an added ".length)] = "node scripts/patch-runtime.mjs"; })
        : read(PACKAGE_JSON);
      const change = packageChange(base, head);
      expect(change, what).toMatchObject({ inert: false, reason: expect.stringMatching(reason) });
      const changes = new Map([[PACKAGE_JSON, change]]);
      expect(critical([PACKAGE_JSON], changes).mode, what).toBe("full");
      expect(calc([PACKAGE_JSON], changes).phases, what).toEqual(CALC_V3_PHASES);
    }
    // Removed or renamed in the head: the old name is still invoked by CI.
    for (const [what, head, name] of [
      ["build:compile removed", scripts((list) => { delete list["build:compile"]; }), "build:compile"],
      ["typecheck removed", scripts((list) => { delete list.typecheck; }), "typecheck"],
      ["check:installed-dependencies removed", scripts((list) => { delete list["check:installed-dependencies"]; }), "check:installed-dependencies"],
      ["build renamed build:all", scripts((list) => { list["build:all"] = list.build; delete list.build; }), "build"],
      ["e2e:army:ci renamed e2e:army:ci2", scripts((list) => { list["e2e:army:ci2"] = list["e2e:army:ci"]; delete list["e2e:army:ci"]; }), "e2e:army:ci"],
    ] as const) {
      expect(packageChange(read(PACKAGE_JSON), head), what).toMatchObject({ inert: false, reason: expect.stringContaining(`the script ${name} is run in CI`) });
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
    expect(mapChange(read(MAP_PATH), `${read(MAP_PATH)}\n`).reason).toMatch(/no entry added, the rest equal as JSON/u);
    // A file of the tree no text can name by its extension (read through path.join pieces, say): refused for that reason.
    const data = "scripts/seed/base.txt";
    expect(mapChange(read(MAP_PATH), add(data), [data])).toEqual({ inert: false,
      reason: `${MAP_PATH}: the added entry ${data} has an extension the CI scan cannot find a name with (.txt)` });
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

  it("recognizes the links into the vertical survey from the affaire, item, receipt and estimate editor", () => {
    for (const [component, label] of [
      ["src/app/dashboard/affaires/[projectId]/_components/AffaireTakeoffContent.tsx", "Liaisons verticales"],
      ["src/components/estimates/components/estimate-editor-row/VerticalProofDetails.tsx", "Ouvrir la rubrique"],
      ["src/components/takeoff/item-detail/PosteVerticalLinks.tsx", "Compléter la rubrique"],
      ["src/components/takeoff/VerticalPosteStatus.tsx", "Reçu"],
      ["src/components/takeoff/TakeoffVerticalRegister.tsx", "Repérée sur"],
      ["src/app/dashboard/affaires/[projectId]/takeoff/liaisons-verticales/page.tsx", "Plan de repérage"],
    ]) {
      expect(read(component), component).toContain(label);
      expect(namesVerticalSurvey(`screen.getByRole("link", "${label}").click()`), label).toBe(true);
    }
    expect(namesVerticalSurvey('getByRole("link", /^Reçu$/i)')).toBe(true);
    expect(namesVerticalSurvey('expect("le fournisseur n’a rien reçu")')).toBe(false);
  });

  it("runs the owners of the vertical survey routes and keeps other changed paths and new consumers", () => {
    const leaf = "src/lib/takeoff/reperage/detect-passages.ts";
    const phases = ["source-coverage-decisions", "source-coverage-edits", "source-coverage-recovery"];
    const mobile = "e2e/army/local/mobile-journeys.e2e.ts";
    expect(calc([leaf]).phases).toEqual(phases);
    expect(calc([leaf, mobile]).phases).toEqual([...phases, "mobile"]);
    expect(calc([leaf, "supabase/migrations/new.sql"]).phases).toEqual(CALC_V3_PHASES);

    const { map, graph, runner, files } = repository;
    // A phase starts loading the helper that visits an affaire under a computed URL.
    const imports = new Map(graph.imports).set(mobile, new Set([...graph.imports.get(mobile) ?? [], "e2e/army/local/source-coverage-support.ts"]));
    const changed = { ...graph, imports };
    const outside = calcV3Outside({ root, map, graph: changed, repositoryFiles: files, runner, ownInputs: [], seconds: measured });
    expect(calcV3Impact(map, changed, runner, leaf, outside)).toMatchObject({ phases: [...phases, "mobile"] });
    // An additional unaudited application entry uses the same server code.
    const server = "src/lib/takeoff/reperage/server.ts";
    const importers = new Map(graph.importers).set(server, new Set([...graph.importers.get(server) ?? [], "src/app/new-survey/page.tsx"]));
    expect(calcV3Impact(map, { ...graph, importers }, runner, leaf, outside)).toMatchObject({ all: expect.stringContaining("new-survey") });
  });

  it("reads the pages and routes the phases open, so that an unread phase never looks like an unvisited page", () => {
    const visited = repository.outside.visited();
    for (const route of ["src/app/dashboard/estimates/[versionId]/edit/page.tsx", "src/app/dashboard/affaires/[projectId]/page.tsx",
      "src/app/dashboard/estimates/new/page.tsx", "src/app/login/page.tsx", "src/app/api/estimates/route.ts"]) {
      expect(visited.has(route), route).toBe(true);
    }
    const topLevel = new Set(["dashboard", "api", "login"]);
    for (const text of ['await app.open("/dashboard/profile");', "await open(`/dashboard/profile?tab=${tab}`);",
      "await expect(browser).toHaveURL(/\\/dashboard\\/profile/);", 'await app.open("http://127.0.0.1:3000/dashboard/profile");']) {
      expect(pathReferences(text, topLevel), text).toContainEqual(expect.objectContaining({ segments: ["dashboard", "profile"] }));
    }
  });

  it("proves each declared area on this tree, or the declaration is stale", () => {
    for (const area of CALC_V3_OUTSIDE_AREAS) {
      const entries = repository.files.filter((file) => matchesAny(file, area.paths) && isEntryPoint(repository.graph, file));
      expect(entries.length, area.id).toBeGreaterThan(0);
      expect(entries.some((file) => repository.outside.entry(file)), area.id).toBe(true);
    }
  });

  it("brings the phases back when a page the phases visit loads an API family declared outside", { timeout: 60_000 }, () => {
    const { map, graph, runner, files } = repository;
    const client = "src/components/ai/ai-access-api.ts", editor = "src/app/dashboard/estimates/[versionId]/edit/page.tsx";
    const importers = new Map(graph.importers).set(client, new Set([...graph.importers.get(client) ?? [], editor]));
    const changed = { ...graph, importers };
    const outside = calcV3Outside({ root, map, graph: changed, repositoryFiles: files, runner, ownInputs: [], seconds: measured });
    expect(calcV3Impact(map, changed, runner, "src/app/api/ai-access/api-key/test/route.ts", outside)).toEqual({ all: expect.stringMatching(/^Impact not mapped/u) });
  });

  it("brings the phases back for a script a calc-v3 job runs, and knows what the jobs run", { timeout: 60_000 }, () => {
    const job = repository.outside.jobCorpus();
    for (const file of ["scripts/next-build.mjs", "scripts/check-xlsx-runtime.mjs", "scripts/run-tester-army-ci.ts", "scripts/tester-army/calc-v3-campaign.ts", "scripts/tester-army/army-build.ts"]) {
      expect(job.files.has(file), file).toBe(true);
    }
    for (const file of ["scripts/dev-local.mjs", "scripts/dev-chatgpt-local.mjs", "scripts/dev-devices.mjs"]) expect(job.files.has(file), file).toBe(false);
    // A phase journey that starts importing a development launcher: the launchers then run in its job.
    const { map, graph, runner, files } = repository;
    const phase = "e2e/army/local/estimate-totals-order.e2e.ts";
    const imports = new Map(graph.imports).set(phase, new Set([...graph.imports.get(phase) ?? [], "scripts/dev-local.mjs"]));
    const outside = calcV3Outside({ root, map, graph: { ...graph, imports }, repositoryFiles: files, runner, ownInputs: [], seconds: measured });
    expect(calcV3Impact(map, graph, runner, "scripts/dev-chatgpt-local.mjs", outside)).toEqual({ all: expect.stringMatching(/^Run by a calc-v3 job: /u) });
  });
});

describe("what CI invokes", () => {
  it("knows the scripts the workflows, the build and the runners invoke, and not the development ones", () => {
    // check:xlsx-runtime: in the build's chained command line (npm run a && npm run b).
    for (const name of ["build", "build:compile", "check:xlsx-runtime", "lint", "typecheck", "test:ci:node", "validate-openapi", "e2e:army:ci"]) expect(ci.scripts.has(name), name).toBe(true);
    expect(ci.invokes("dev:devices")).toBeNull();
    expect(ci.files.has("scripts/next-build.mjs")).toBe(true);
    expect(ci.files.has("scripts/dev-devices.mjs")).toBe(false);
  });

  it("reads npm invocations in their usual forms, and every word of a file that computes the name", () => {
    const defined = new Map(["seed", "lint", "test", "prepare", "x", "y"].map((name) => [name, ""]));
    for (const text of [
      "run: npm run seed -- --flag", 'run: npm run "seed"', "run: npm run 'seed'", "run: npm --silent run-script seed", "run: npm run -w tools/x seed",
      "run: npm run --workspace tools/x seed", "run: |\n  npm \\\n    run seed", 'spawn("npm", ["--silent", "run", "seed"]);',
      'spawn(npmCommand, [...prefix, "run", "seed"]);', "run: node --run seed", "run: yarn seed", "run: pnpm run seed", "run: bun run seed",
      'run: npx concurrently "npm:seed"', "await $`npm run seed`", "npm.cmd run seed", '"npm" run seed', "${npm} run seed",
    ]) expect(invokedScriptNames(text, defined), text).toEqual(["seed"]);
    // Arrays with nested brackets: a conditional spread, an index; a computed name read from the text's words.
    const icons = new Map([["gen:icons", ""], ["seed", ""]]);
    for (const text of [
      'spawn("npm", ["run", "gen:icons", ...(verbose ? ["--verbose"] : [])]);', 'spawn("npm", ["run", "gen:icons", argv[2]]);',
      'spawn("npm", ["run", process.argv[2]]); // gen:icons', 'spawn("npm", ["run", names[index]]); const names = ["gen:icons"];',
    ]) expect(invokedScriptNames(text, icons), text).toEqual(["gen:icons"]);
    // A computed name after a literal start: every script with that start; a GitHub expression alone: every script.
    const families = new Map(["gen:icons", "gen:fonts", "test:ci:node", "test:ci:jsdom", "seed"].map((name) => [name, ""]));
    for (const [text, start] of [
      ["execSync(`npm run gen:${asset}`);", "gen:"], ["execSync('npm run test:ci:' + kind);", "test:ci:"], ["run: npm run test:ci:$KIND", "test:ci:"],
      ["run: npm run gen:${{ matrix.asset }}", "gen:"], ['spawn("npm", ["run", `gen:${asset}`]);', "gen:"], ['spawn("npm", ["run", "test:ci:" + kind]);', "test:ci:"],
    ] as const) {
      expect(invokedScriptNames(text, families).sort(), text).toEqual([...families.keys()].filter((name) => name.startsWith(start)).sort());
    }
    expect(invokedScriptNames("run: npm run ${{ matrix.script }}", families).sort()).toEqual([...families.keys()].sort());
    for (const text of ["run: npx run-s seed lint", "run: run-p seed lint", "run: npx npm-run-all seed lint",
      "npm run seed && npm run lint", "npm run seed | tee log; yarn lint"]) {
      expect(invokedScriptNames(text, defined).sort(), text).toEqual(["lint", "seed"]);
    }
    expect(invokedScriptNames('spawn("npm", ["test"]);', defined)).toEqual(["test"]);
    expect(invokedScriptNames("npm ci && npm test", defined).sort()).toEqual(["prepare", "test"]);
    expect(invokedScriptNames("run: yarn install", defined)).toEqual(["prepare"]);
    // A computed name: every word of the text (in the corpus: of the whole corpus); names from package.json: every script.
    expect(invokedScriptNames('const steps = { x: 1 }; spawn("npm", ["run", step]);', defined)).toEqual(["x"]);
    expect(invokedScriptNames("execSync('npm run ' + name); // y", defined)).toEqual(["y"]);
    expect(invokedScriptNames('spawn("npm", ["run", name]); Object.keys(pkg.scripts);', defined).sort()).toEqual([...defined.keys()].sort());
    expect(invokedScriptNames("run: npx run-s 'check:*'", defined).sort()).toEqual([...defined.keys()].sort());
    // Not npm's: another tool's run, a list of words.
    expect(invokedScriptNames('spawn(process.execPath, [vitest, "run", ...files]); ["seed", "run"]', defined)).toEqual([]);
    expect(invokedScriptNames("// a comment about `run`, never a call\nnpm install", defined)).toEqual(["prepare"]);
    expect(executableText("tool.mjs", "// npm run a\n/* npm run b */\nrun(); // npm run x")).not.toMatch(/npm run [ab]/u);
    expect(executableText("tool.mjs", "run(); // npm run x")).toContain("npm run x");
    expect(executableText("ci.yml", "  # npm run a\n  run: npm run b")).not.toContain("npm run a");
    // A whole-line comment ending with a backslash does not swallow the line after it.
    for (const [file, comment] of [["ci.yml", "# every path under C:\\cache\\"], ["tool.mjs", "// every path under C:\\cache\\"], ["tool.sh", "# C:\\cache\\"]]) {
      expect(invokedScriptNames(executableText(file, `  ${comment}\n  npm run seed`), defined), file).toEqual(["seed"]);
    }
  });

  it("reads the files a long text names in linear time", () => {
    // 400 kB of slashes and words with no file name (an inlined fixture): quadratic, this takes minutes and the
    // test times out; linear, milliseconds.
    expect(namedFiles("ab/".repeat(140_000))).toEqual({ basenames: [], paths: [] });
    expect(namedFiles(`${"a".repeat(400_000)} x`)).toEqual({ basenames: [], paths: [] });
    // A segment longer than any file name names nothing: 100 kB of "a.js." would otherwise yield 20,000 growing names.
    expect(namedFiles("a.js.".repeat(20_000))).toEqual({ basenames: [], paths: [] });
    expect(namedFiles('run("node ./scripts/dev-local.mjs", "e2e/fixtures/sample.csv")')).toEqual({
      basenames: ["dev-local.mjs", "sample.csv"],
      paths: ["./scripts/dev-local.mjs", "scripts/dev-local.mjs", "e2e/fixtures/sample.csv", "fixtures/sample.csv"],
    });
    // A path closed by punctuation, and one deeper than the deepest file of this tree.
    expect(namedFiles("$(node --import tsx e2e/army/local/calc-v3.config.ts)").paths).toContain("e2e/army/local/calc-v3.config.ts");
    expect(namedFiles("cat e2e/fixtures/sample.csv).").paths).toContain("e2e/fixtures/sample.csv");
    const deepest = repository.files.reduce((deep, file) => (file.split("/").length > deep.split("/").length ? file : deep));
    expect(namedFiles(`open ${deepest}`).paths).toContain(deepest);
    expect(namedFiles(`${"d/".repeat(20)}x.ts`).paths).toContain(`${"d/".repeat(20)}x.ts`);
  });
});
