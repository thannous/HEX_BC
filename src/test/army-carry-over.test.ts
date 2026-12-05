// @vitest-environment node

// The carry-over of a pull request's proven TesterArmy journeys (scripts/tester-army/carry-ledger.ts,
// select-journeys.ts carryOver; docs/testing/tester-army-ci.md, "Report des parcours prouvés").
//
// A later push of a pull request no longer runs the journeys an earlier run proved. What no campaign shows on
// demand, each pinned here, any of which would let a journey the change reaches go unrun:
// 1. a path changed since the proof (on the base or on the pull request) reaches a journey, and it is carried;
// 2. a shared path, an unknown path, or a change to the selection or the runner since the proof carries anything;
// 3. a commit that cannot be fetched, a ledger of another schema, suite or pull request, an entry whose head is
//    not the head its run tested, or a file that is no journey of the tree is carried all the same;
// 4. a forced (army-full) or fail-safe selection, a push or a selection without a base is reduced;
// 5. the reduced plan loses the login setup or the anchor beside anonymous journeys, keeps a job for carried
//    journeys, or runs a journey it also calls carried;
// 6. the decision model is asked about a carried journey, or its narrowing drops the carried list;
// 7. the fetch of the ledger takes another pull request's, a later run's or another head repository's run.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  LEDGER_SCHEMA, MERGE_BASES_FILE, RUNS_FILE, SOURCES_FILE, fetchLedgers, ledgerFor, ledgerPath, pairKey, readLedger, trustedEntries, type Ledger,
  type LedgerEntry,
} from "../../scripts/tester-army/carry-ledger";
import {
  buildSourceGraph, carryOver, decisionSkipped, expandJourneys, gitChangedSince, listRepositoryFiles, loadImpactMap, loadShardDurations, matchesAny,
  narrowSelection, selectFromRepository, selectJourneys, type Selection, type SourceGraph,
} from "../../scripts/tester-army/select-journeys";

const root = process.cwd();
const repositoryFiles = listRepositoryFiles(root);
const { map } = loadImpactMap(root, repositoryFiles);
const { durations, sha256: durationsSha256 } = loadShardDurations(root);
const shards = { suiteJourneys: map.suite.journeys, durations, durationsSha256 };
const setup = map.suite.setup;
const anchor = map.suite.anchor;
const [PROVEN_BASE, PROVEN_HEAD, BASE, HEAD, MERGE] = ["1", "2", "3", "4", "5"].map((digit) => digit.repeat(40));
const RUN = 4_100;
const PR = 77;

let graph: SourceGraph;
beforeAll(() => { graph = buildSourceGraph(root, map, repositoryFiles); });

let directories: string[] = [];
afterEach(() => {
  for (const directory of directories) fs.rmSync(directory, { recursive: true, force: true });
  directories = [];
});
const temporary = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-carry-"));
  directories.push(directory);
  return directory;
};

/** A pull request's selection by impact for these paths. */
const select = (paths: string[]) => selectJourneys({ map, graph, event: "pull_request", paths, base: BASE, head: MERGE, shards });
/** What a green run of a full selection leaves: every journey of both suites, proven at PROVEN_BASE / PROVEN_HEAD. */
const everyJourney = (overrides: Partial<LedgerEntry> = {}): LedgerEntry[] => [
  ...map.suite.journeys.filter((file) => file !== setup).map((file) => ({ file, suite: "critical" as const, base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN, ...overrides })),
  ...map.fullOnly.journeys.map((file) => ({ file, suite: "takeoff" as const, base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN, ...overrides })),
];
const carry = (selection: Selection, entries: readonly LedgerEntry[], since: string[] | null | ((entry: { base: string; head: string }) => string[] | null)) =>
  carryOver({ map, graph, selection, head: HEAD, pullRequest: PR, entries, shards, changedSince: typeof since === "function" ? since : () => since });
const covered = (plan: Selection["shards"]) => [...new Set(plan.shards.flatMap((shard) => shard.files))].sort();

/** A path the app-shell rule names: it reaches every journey ("*"), so the pull request runs everything. */
const sharedPath = repositoryFiles.find((file) => file.startsWith("src/styles/") && file.endsWith(".css"))!;
/** A runtime file a rule ties to some journeys, not all: its own selection by impact is a list of files. */
let ruledFile: string | undefined;
function ruled(): string {
  if (ruledFile) return ruledFile;
  for (const rule of map.rules) {
    if (rule.journeys.includes("*")) continue;
    const journeys = expandJourneys(map, rule.journeys);
    if (!journeys.some((journey) => map.suite.journeys.includes(journey) && journey !== setup && journey !== anchor)) continue;
    const file = repositoryFiles.find((name) => name.startsWith("src/") && matchesAny(name, rule.paths) && !matchesAny(name, map.full)
      && !matchesAny(name, map.nonRuntime) && !matchesAny(name, map.docs));
    if (file && select([file]).mode === "files") return (ruledFile = file);
  }
  throw new Error("No rule names a runtime file that selects some journeys.");
}

describe("the journeys a pull request carries over", () => {
  it("runs nothing again after a full proof when only documentation changed since", () => {
    const selection = select([sharedPath]);
    expect(selection.mode).toBe("full");
    expect(selection.fullOnly.mode).toBe("all");
    const carried = carry(selection, everyJourney(), ["docs/testing/tester-army-ci.md"]);
    expect(carried).toMatchObject({ mode: "none", files: [], fullOnly: { mode: "none", files: [] } });
    expect(carried.shards.shards).toEqual([]);
    expect(carried.takeoffShards.shards).toEqual([]);
    expect(carried.carried?.map((entry) => entry.file).sort()).toEqual(everyJourney().map((entry) => entry.file).sort());
    expect(carried.carried?.[0]).toEqual({ file: carried.carried![0].file, suite: expect.any(String), provenAt: { base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN } });
    expect(carried.carryOver).toMatchObject({ head: HEAD, pullRequest: PR, applied: true, dropped: [] });
    expect(carried.reason).toContain("proven earlier on this pull request");
    // Nothing left to judge: the decision model is not asked.
    expect(decisionSkipped(carried)).toBe("no journey is selected");
    // The selection by impact is not modified in place.
    expect(selection.mode).toBe("full");
  });

  it("runs again exactly what the paths changed since reach, as their own selection by impact would", () => {
    const carried = carry(select([sharedPath]), everyJourney(), [ruled()]);
    const own = select([ruled()]);
    expect(carried.mode).toBe("files");
    expect(carried.files).toEqual(own.files);
    expect(carried.fullOnly.files).toEqual(own.fullOnly.files);
    expect(covered(carried.shards)).toEqual(carried.files);
    expect(covered(carried.takeoffShards)).toEqual(carried.fullOnly.files);
    // Nothing that runs is called carried, and every proven journey that does not run is.
    const running = new Set([...carried.files, ...carried.fullOnly.files]);
    const carriedFiles = carried.carried!.map((entry) => entry.file);
    expect(carriedFiles.filter((file) => running.has(file))).toEqual([]);
    expect(everyJourney().map((entry) => entry.file).filter((file) => !running.has(file)).sort()).toEqual([...carriedFiles].sort());
    expect(carried.files).toContain(setup);
  });

  it("carries nothing proven before a shared path, an unknown path or a change to the selection itself, or a commit it cannot read", () => {
    const selection = select([sharedPath]);
    const cases: Array<[label: string, since: string[] | null, dropped: string]> = [
      ["a shared path", [sharedPath], `${sharedPath} changed since`],
      ["the selector", ["scripts/tester-army/select-journeys.ts"], "scripts/tester-army/select-journeys.ts changed since"],
      ["the workflow", [".github/workflows/e2e-army-critical.yml"], "e2e-army-critical.yml changed since"],
      ["the lockfile", ["package-lock.json"], "package-lock.json changed since"],
      ["an unknown path", ["src/never-mapped/brand-new.ts"], "src/never-mapped/brand-new.ts changed since"],
      ["an unreadable commit", null, "a commit cannot be fetched"],
    ];
    for (const [label, since, dropped] of cases) {
      const carried = carry(selection, everyJourney(), since);
      expect({ mode: carried.mode, fullOnly: carried.fullOnly.mode, carried: carried.carried }, label).toEqual({ mode: "full", fullOnly: "all", carried: [] });
      expect(carried.shards, label).toEqual(selection.shards);
      expect(carried.carryOver?.applied, label).toBe(false);
      expect(carried.carryOver?.dropped.join("\n"), label).toContain(dropped);
    }
  });

  it("judges each proof on what changed since it: an older one behind a shared path is dropped, a newer one carried", () => {
    const older = everyJourney({ base: "6".repeat(40), head: "7".repeat(40), runId: RUN - 10 }).slice(0, 2);
    const newer = everyJourney().slice(2);
    const carried = carry(select([sharedPath]), [...older, ...newer], (entry) => (entry.head === PROVEN_HEAD ? ["README.md"] : [sharedPath]));
    expect(carried.carried?.map((entry) => entry.file).sort()).toEqual(newer.map((entry) => entry.file).sort());
    expect(carried.files).toEqual(expect.arrayContaining(older.filter((entry) => entry.suite === "critical").map((entry) => entry.file)));
    expect(carried.carryOver?.dropped).toEqual([expect.stringContaining(`2 file(s) proven at head ${"7".repeat(12)}`)]);
  });

  it("asks what changed since each recorded tested tree, and carries that tree on", () => {
    const tree = "8".repeat(40);
    const asked: Array<{ base: string; head: string; tree?: string }> = [];
    const carried = carry(select([sharedPath]), [...everyJourney({ tree }).slice(0, 2), ...everyJourney().slice(2)],
      (entry) => { asked.push(entry); return []; });
    expect(asked).toEqual([{ base: PROVEN_BASE, head: PROVEN_HEAD, tree }, { base: PROVEN_BASE, head: PROVEN_HEAD }]);
    expect(carried.carried?.filter((entry) => entry.provenAt.tree === tree)).toHaveLength(2);
  });

  it("keeps the login setup, brings the anchor back beside anonymous journeys and never carries what runs", () => {
    const anonymous = map.suite.anonymous[0];
    // Proven: everything but one anonymous journey, which therefore still runs.
    const entries = everyJourney().filter((entry) => entry.file !== anonymous);
    const carried = carry(select([sharedPath]), entries, []);
    expect(carried.files).toEqual([anchor, anonymous, setup].sort());
    expect(carried.carried?.map((entry) => entry.file)).not.toContain(anchor);
    expect(covered(carried.shards)).toEqual(carried.files);
    // No proof for the setup or a file the tree does not hold: dropped, never carried.
    const odd = carry(select([sharedPath]), [
      { file: setup, suite: "critical", base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN },
      { file: "e2e/army/critical/removed-since.e2e.ts", suite: "critical", base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN },
      { file: map.suite.journeys.find((file) => file !== setup)!, suite: "takeoff", base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN },
    ], []);
    expect(odd.carried).toEqual([]);
    expect(odd.mode).toBe("full");
    expect(odd.carryOver?.dropped).toHaveLength(3);
  });

  it("reduces only a pull request's selection by impact", () => {
    const selection = select([sharedPath]);
    const forced = selectJourneys({ map, graph, event: "pull_request", paths: [], forceFull: "label army-full", base: BASE, shards });
    const cases: Array<[label: string, given: Selection, reason: string]> = [
      ["a forced full suite", forced, "full suite forced: label army-full"],
      ["a fail-safe", { ...selection, reason: "fail-safe: Invalid impact map" }, "fail-safe"],
      ["a push", { ...selection, event: "push" }, "only a pull request carries"],
      ["no base", { ...selection, base: null }, "no base commit"],
    ];
    for (const [label, given, reason] of cases) {
      const carried = carry(given, everyJourney(), []);
      expect({ ...carried, carryOver: undefined, carried: undefined }, label).toEqual({ ...given, carryOver: undefined, carried: undefined });
      expect(carried.carryOver, label).toMatchObject({ applied: false, head: HEAD, reason: expect.stringContaining(reason) });
      expect(carried.carried, label).toEqual([]);
    }
  });

  it("asks the decision model only about what still runs, and its narrowing keeps the carried list", () => {
    const carried = carry(select([sharedPath]), everyJourney(), [ruled()]);
    const carriedFile = carried.carried!.find((entry) => entry.suite === "critical")!.file;
    const listing = { schemaVersion: "army-decision-1", model: "m", minPercent: 20, base: BASE,
      critical: { judged: 1, leftOut: [{ file: carriedFile, reason: "5%" }], notes: [], failure: null }, takeoff: null };
    const narrowed = narrowSelection({ map, selection: carried, listing, shards });
    // A carried journey is not among the selection's files: the model's exclusion of it removes nothing.
    expect(narrowed.decision?.leftOut).toEqual([]);
    expect(narrowed.files).toEqual(carried.files);
    expect(narrowed.carried).toEqual(carried.carried);
    expect(narrowed.carryOver).toEqual(carried.carryOver);
  });
});

describe("the carry-over ledger", () => {
  const ledger = (overrides: Partial<Ledger> = {}, entries: unknown[] = everyJourney().filter((entry) => entry.suite === "critical")): unknown =>
    ({ schemaVersion: LEDGER_SCHEMA, suite: "critical", pullRequest: PR, runId: RUN, entries, ...overrides });

  it("is refused whole for another schema, suite or pull request, or an unreadable entry", () => {
    const entry = everyJourney()[0];
    const refused: Array<[label: string, value: unknown, reason: string]> = [
      ["nothing", null, "not a army-carry-ledger-1"],
      ["another schema", ledger({ schemaVersion: "army-carry-ledger-0" as typeof LEDGER_SCHEMA }), "not a"],
      ["another suite", ledger({ suite: "takeoff" }), "a takeoff ledger"],
      ["another pull request", ledger({ pullRequest: PR + 1 }), `pull request ${PR + 1}`],
      ["no run", ledger({ runId: 0 }), "no run id"],
      ["a short head", ledger({}, [{ ...entry, head: "abc" }]), "entry 1 is unreadable"],
      ["a path outside the journeys", ledger({}, [{ ...entry, file: "e2e/army/../../etc/x.e2e.ts" }]), "unreadable"],
      ["another suite's entry", ledger({}, [{ ...entry, suite: "takeoff" }]), "unreadable"],
      ["a file twice", ledger({}, [entry, entry]), "twice"],
      ["a short tree", ledger({}, [{ ...entry, tree: "abc" }]), "entry 1 is unreadable"],
    ];
    for (const [label, value, reason] of refused) expect(() => readLedger(value, "critical", PR), label).toThrow(reason);
    expect(readLedger(ledger(), "critical", PR).entries).toHaveLength(map.suite.journeys.length - 1);
    expect(readLedger(ledger({}, [{ ...entry, tree: "3".repeat(40) }]), "critical", PR).entries).toEqual([{ ...entry, tree: "3".repeat(40) }]);
  });

  it("trusts an entry only when its run is an earlier run of the pull request that tested its head", () => {
    const [first, second] = everyJourney();
    const read = readLedger(ledger({}, [first, { ...second, head: "9".repeat(40) }]), "critical", PR);
    expect(trustedEntries(read, [{ id: RUN, headSha: PROVEN_HEAD }])).toEqual({ entries: [first], dropped: [expect.stringContaining(second.file)] });
    expect(trustedEntries(read, [{ id: RUN + 1, headSha: PROVEN_HEAD }]).entries).toEqual([]);
  });

  it("records what the run proved at its own base and head, then the carried entries it did not run", () => {
    const [a, b, c] = everyJourney().filter((entry) => entry.suite === "critical").map((entry) => entry.file);
    const old = { suite: "critical" as const, base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN, tree: "4".repeat(40) };
    const written = ledgerFor({ suite: "critical", pullRequest: PR, runId: RUN + 5, base: BASE, head: HEAD, tree: "5".repeat(40), proven: [b], ran: [a, b],
      carried: [{ file: a, ...old }, { file: c, ...old }, { file: c, ...old, suite: "takeoff" }] });
    expect(written).toEqual({ schemaVersion: LEDGER_SCHEMA, suite: "critical", pullRequest: PR, runId: RUN + 5, entries: [
      { file: b, suite: "critical", base: BASE, head: HEAD, runId: RUN + 5, tree: "5".repeat(40) }, { file: c, ...old },
    ].sort((x, y) => x.file.localeCompare(y.file)) });
    // a ran and was not proven: neither its old proof nor a new one is kept.
    expect(written.entries.map((entry) => entry.file)).not.toContain(a);
  });

  it("is read from the fetch directory by the selector, and a refused ledger leaves the selection by impact as it is", () => {
    const directory = temporary();
    fs.writeFileSync(path.join(directory, RUNS_FILE), JSON.stringify([{ id: RUN, headSha: PROVEN_HEAD }]));
    fs.writeFileSync(path.join(directory, SOURCES_FILE), JSON.stringify({ critical: RUN, takeoff: RUN }));
    fs.writeFileSync(ledgerPath(directory, "critical"), JSON.stringify(ledger()));
    fs.writeFileSync(ledgerPath(directory, "takeoff"), JSON.stringify(ledger({ suite: "takeoff" }, everyJourney().filter((entry) => entry.suite === "takeoff"))));
    const request = { event: "pull_request", base: BASE, paths: [sharedPath], repositoryFiles, prHead: HEAD, pullRequest: PR, carryDirectory: directory,
      changedSince: () => ["docs/README.md"] };
    const carried = selectFromRepository(root, request);
    expect(carried).toMatchObject({ mode: "none", fullOnly: { mode: "none" }, carryOver: { applied: true, pullRequest: PR } });
    expect(carried.carried).toHaveLength(everyJourney().length);
    // The tree this checkout tests goes with the selection, for the ledger entries of this run.
    expect(carried.carryOver?.tree).toBe(spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8" }).stdout.trim());

    fs.writeFileSync(ledgerPath(directory, "critical"), JSON.stringify(ledger({ pullRequest: PR + 1 })));
    const partly = selectFromRepository(root, request);
    expect(partly.mode).toBe("full");
    expect(partly.fullOnly.mode).toBe("none");
    expect(partly.carryOver?.dropped).toEqual([expect.stringContaining("critical ledger refused")]);

    // A ledger that names another run than the one it was downloaded from is refused too.
    fs.writeFileSync(ledgerPath(directory, "critical"), JSON.stringify(ledger()));
    fs.writeFileSync(path.join(directory, SOURCES_FILE), JSON.stringify({ critical: RUN + 1, takeoff: RUN }));
    expect(selectFromRepository(root, request).carryOver?.dropped).toEqual([expect.stringContaining(`downloaded from run ${RUN + 1}`)]);

    const nothing = selectFromRepository(root, { ...request, carryDirectory: temporary() });
    expect(nothing).toMatchObject({ mode: "full", carried: [], carryOver: { applied: false, reason: expect.stringContaining("could not be listed") } });
    // Without a pull request head (the label army-full, a push), nothing is recorded for a ledger.
    expect(selectFromRepository(root, { ...request, prHead: null }).carryOver).toBeUndefined();
  });
});

describe("the paths changed since a proof, on a checkout", () => {
  const repositoryWithGit = () => {
    const repository = temporary();
    const run = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: repository, encoding: "utf8" }).stdout.trim();
    run("init", "-q", "-b", "main");
    return { repository, run };
  };
  const write = (repository: string, file: string, text: string) => fs.writeFileSync(path.join(repository, file), text);

  it("counts only what a merge of the base branch changed in the tested tree", () => {
    // The proof ran on base m1 with head pr1. The base branch then changed a (m2), and the pull request merged it
    // (pr2). The tested tree changed only a, though the head diff and the merge base diff also name b.
    const { repository, run } = repositoryWithGit();
    write(repository, "a.txt", "1\n");
    write(repository, "b.txt", "1\n");
    run("add", ".");
    run("commit", "-q", "-m", "c0");
    const c0 = run("rev-parse", "HEAD");
    run("checkout", "-q", "-b", "pr");
    write(repository, "pr.txt", "1\n");
    run("add", "pr.txt");
    run("commit", "-q", "-m", "pr1");
    const pr1 = run("rev-parse", "HEAD");
    run("checkout", "-q", "main");
    write(repository, "b.txt", "2\n");
    run("commit", "-q", "-am", "m1");
    const m1 = run("rev-parse", "HEAD");
    write(repository, "a.txt", "2\n");
    run("commit", "-q", "-am", "m2");
    const m2 = run("rev-parse", "HEAD");
    run("checkout", "-q", "pr");
    run("merge", "-q", "--no-edit", "main");
    const pr2 = run("rev-parse", "HEAD");
    // The tree the proof's run tested, as its ledger entry records it.
    const provenTree = run("merge-tree", "--write-tree", m1, pr1);
    const proven = { base: m1, head: pr1, tree: provenTree };
    const current = { base: m2, head: pr2 };
    const mergeBases = { [pairKey(proven)]: c0, [pairKey(current)]: m2 };
    const union = ["a.txt", "b.txt"];
    // The checkout is the tree GitHub tests for the current pair (pr2 already contains m2).
    expect(gitChangedSince(repository, current, mergeBases)(proven)).toEqual(["a.txt"]);
    // A rebuild that is not the recorded tree (GitHub merged otherwise), or no recorded tree: the diffs stand.
    expect(gitChangedSince(repository, current, mergeBases)({ ...proven, tree: run("rev-parse", "HEAD^{tree}") })?.sort()).toEqual(union);
    expect(gitChangedSince(repository, current, mergeBases)({ base: m1, head: pr1 })?.sort()).toEqual(union);
    // A checkout that is not the tree tested now leaves the rebuild untrusted too.
    run("checkout", "-q", "--detach", m1);
    expect(gitChangedSince(repository, current, mergeBases)(proven)?.sort()).toEqual(union);
  });

  it("counts what only the merge base changed when the tree is not rebuilt, and reads nothing without a merge base", () => {
    // Only the fallback: the entries record no tree. A repository where the pull request head moved without
    // changing its tree, and its merge base changed p: a merge of the base branch followed by a revert. Neither
    // the base nor the head diff names p.
    const { repository, run } = repositoryWithGit();
    fs.writeFileSync(path.join(repository, "p.txt"), "Y\n");
    run("add", "p.txt");
    run("commit", "-q", "-m", "c0");
    const older = run("rev-parse", "HEAD");
    fs.writeFileSync(path.join(repository, "p.txt"), "X\n");
    run("commit", "-q", "-am", "c1");
    const base = run("rev-parse", "HEAD");
    run("commit", "-q", "--allow-empty", "-m", "e1");
    const provenHead = run("rev-parse", "HEAD");
    run("commit", "-q", "--allow-empty", "-m", "e2");
    const head = run("rev-parse", "HEAD");
    const proven = { base, head: provenHead };
    const current = { base, head };
    const since = gitChangedSince(repository, current, { [pairKey(proven)]: base, [pairKey(current)]: older });
    expect(since(proven)).toEqual(["p.txt"]);
    expect(gitChangedSince(repository, current, { [pairKey(current)]: older })(proven)).toBeNull();
    expect(gitChangedSince(repository, current, { [pairKey(proven)]: base, [pairKey(current)]: base })(proven)).toEqual([]);
  });
});

describe("the fetch of the ledger", () => {
  const OWN = "owner/repo";
  type Route = { status?: number; body: unknown };
  const fetcher = (routes: Record<string, Route>, calls: string[]) => async (url: string) => {
    calls.push(url);
    const route = routes[url];
    const status = route ? route.status ?? 200 : 404;
    return { ok: status < 400, status, json: async () => route?.body, arrayBuffer: async () => new TextEncoder().encode("zip").buffer };
  };
  const api = "https://api.test";
  const runs = (list: unknown[]) => ({ workflow_runs: list });
  const run = (id: number, overrides: Record<string, unknown> = {}) => ({ id, head_sha: String(id % 10).repeat(40), head_repository: { full_name: OWN }, pull_requests: [{ number: PR }], ...overrides });

  it("takes the latest earlier run of the same pull request and head repository that left a ledger", async () => {
    const out = temporary();
    const calls: string[] = [];
    const routes: Record<string, Route> = {
      [`${api}/repos/${OWN}/actions/runs/500`]: { body: { workflow_id: 9 } },
      [`${api}/repos/${OWN}/actions/workflows/9/runs?event=pull_request&branch=feat%2Fx&per_page=100`]: { body: runs([
        run(501), run(499, { pull_requests: [{ number: PR + 1 }] }), run(498, { head_repository: { full_name: "fork/repo" } }), run(497), run(496),
      ]) },
      [`${api}/repos/${OWN}/actions/runs/497/artifacts?name=army-critical-ledger&per_page=10`]: { body: { artifacts: [] } },
      [`${api}/repos/${OWN}/actions/runs/496/artifacts?name=army-critical-ledger&per_page=10`]: { body: { artifacts: [{ name: "army-critical-ledger", expired: false, archive_download_url: `${api}/zip/496` }] } },
      [`${api}/zip/496`]: { body: null },
      [`${api}/repos/${OWN}/actions/runs/497/artifacts?name=army-takeoff-ledger&per_page=10`]: { body: { artifacts: [{ name: "army-takeoff-ledger", expired: true, archive_download_url: `${api}/zip/497` }] } },
      [`${api}/repos/${OWN}/actions/runs/496/artifacts?name=army-takeoff-ledger&per_page=10`]: { body: { artifacts: [] } },
      [`${api}/repos/${OWN}/compare/${BASE}...${HEAD}?per_page=1`]: { body: { merge_base_commit: { sha: "8".repeat(40) } } },
      [`${api}/repos/${OWN}/compare/${PROVEN_BASE}...${PROVEN_HEAD}?per_page=1`]: { body: { merge_base_commit: { sha: "9".repeat(40) } } },
    };
    const result = await fetchLedgers({ api, repository: OWN, token: "t", runId: 500, pullRequest: PR, headRepository: OWN, headRef: "feat/x", out,
      current: { base: BASE, head: HEAD }, fetcher: fetcher(routes, calls), unzip: (_archive, directory) => {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "ledger.json"), JSON.stringify({ entries: [everyJourney()[0]] }));
      } });
    expect(result.runs).toEqual([{ id: 497, headSha: "7".repeat(40) }, { id: 496, headSha: "6".repeat(40) }]);
    expect(result.ledgers).toEqual({ critical: 496 });
    expect(JSON.parse(fs.readFileSync(path.join(out, SOURCES_FILE), "utf8"))).toEqual({ critical: 496 });
    // The merge bases of the current pair and of every entry's pair.
    expect(JSON.parse(fs.readFileSync(path.join(out, MERGE_BASES_FILE), "utf8"))).toEqual({
      [pairKey({ base: BASE, head: HEAD })]: "8".repeat(40), [pairKey({ base: PROVEN_BASE, head: PROVEN_HEAD })]: "9".repeat(40) });
    expect(JSON.parse(fs.readFileSync(path.join(out, RUNS_FILE), "utf8"))).toEqual(result.runs);
    expect(fs.existsSync(ledgerPath(out, "critical"))).toBe(true);
    expect(fs.existsSync(ledgerPath(out, "takeoff"))).toBe(false);
    // The expired archive is never downloaded, nor anything of the other pull request, the fork or the later run.
    expect(calls).not.toContain(`${api}/zip/497`);
    expect(calls.filter((url) => /runs\/(?:501|499|498)\//u.test(url))).toEqual([]);
  });

  it("throws on an API failure, which the step reports as nothing to carry", async () => {
    await expect(fetchLedgers({ api, repository: OWN, token: "t", runId: 500, pullRequest: PR, headRepository: OWN, headRef: "x", out: temporary(),
      current: { base: BASE, head: HEAD }, fetcher: fetcher({}, []) })).rejects.toThrow("answered 404");
  });
});

describe("the workflow around the ledger", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/e2e-army-critical.yml"), "utf8");

  it("reads the Actions API only in army-select, bounds the read in time and never fails the job on it", () => {
    expect(workflow.split("\n      actions: read\n").length - 1).toBe(1);
    const select = workflow.slice(workflow.indexOf("\n  army-select:"), workflow.indexOf("\n  army-build:"));
    expect(select).toContain("permissions:\n      contents: read\n      actions: read\n");
    const step = select.slice(select.indexOf("- name: Read the carry-over ledger"), select.indexOf("- name: Select the critical journeys"));
    expect(step).toContain("!contains(github.event.pull_request.labels.*.name, 'army-full')");
    expect(step).toContain("timeout 120 \\\n");
    expect(step).toMatch(/\|\| \{ rm -f [^\n]*; echo "::notice/u);
    expect(step).toContain("timeout-minutes: 4");
    for (const suite of ["critical", "takeoff"]) {
      expect(workflow).toContain(`\n          name: army-${suite}-ledger\n`);
    }
  });
});
