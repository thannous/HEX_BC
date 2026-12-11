// @vitest-environment node

// The carry-over of a pull request's proven TesterArmy journeys (scripts/tester-army/carry-ledger.ts,
// select-journeys.ts carryOver; docs/testing/tester-army-ci.md, "Report des parcours prouvés").
//
// A later push of a pull request no longer runs the journeys an earlier run proved. What no campaign shows on
// demand, each pinned here, any of which would let a journey the change reaches go unrun:
// 1. a path changed since the proof (on the base or on the pull request) reaches a journey, and it is carried;
// 2. a shared path, an unknown path, or a change to the selection or the runner since the proof carries anything;
// 3. a commit that cannot be fetched, a tested tree that cannot be rebuilt and verified (a rename on the pull
//    request moves the base branch's change to another path), a ledger of another schema, suite, pull request or
//    job, a ledger or entry of a run rerun since (its later attempt may have failed it), an entry whose head is not
//    the head its run tested, made on another runner, or a file that is no journey of the tree is carried all the same;
// 4. a forced (army-full) or fail-safe selection, a push or a selection without a base is reduced;
// 5. the reduced plan loses the login setup, the anchor beside anonymous journeys or an anchor whose proof the
//    changes since invalidated, keeps a job for carried journeys, or runs a journey it also calls carried;
// 6. the decision model is asked about a carried journey, or its narrowing drops the carried list;
// 7. the fetch of the ledger takes another pull request's, a later run's or another head repository's run, or
//    reads past a rerun that left no ledger.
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
const PROVEN_TREE = "8".repeat(40);
const RUNTIME = "runner=ubuntu-24.04";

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
/** Where and how an entry was proven, beside its file and suite. */
const proof = { base: PROVEN_BASE, head: PROVEN_HEAD, runId: RUN, runAttempt: 1, tree: PROVEN_TREE, runtime: RUNTIME };
const everyJourney = (overrides: Partial<LedgerEntry> = {}): LedgerEntry[] => [
  ...map.suite.journeys.filter((file) => file !== setup).map((file) => ({ file, suite: "critical" as const, ...proof, ...overrides })),
  ...map.fullOnly.journeys.map((file) => ({ file, suite: "takeoff" as const, ...proof, ...overrides })),
];
type Since = string[] | null | ((entry: { base: string; head: string; tree: string }) => string[] | null);
const carry = (selection: Selection, entries: readonly LedgerEntry[], since: Since, runtime: string | null = RUNTIME) =>
  carryOver({ map, graph, selection, head: HEAD, pullRequest: PR, entries, shards, runtime, changedSince: typeof since === "function" ? since : () => since });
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
    expect(carried.carried?.[0]).toEqual({ file: carried.carried![0].file, suite: expect.any(String), provenAt: proof });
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
      ["an unverifiable tree", null, "its tested tree cannot be rebuilt and verified"],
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
    const tree = "9".repeat(40);
    const asked: Array<{ base: string; head: string; tree: string }> = [];
    const carried = carry(select([sharedPath]), [...everyJourney({ tree }).slice(0, 2), ...everyJourney().slice(2)],
      (entry) => { asked.push(entry); return []; });
    expect(asked).toEqual([{ base: PROVEN_BASE, head: PROVEN_HEAD, tree }, { base: PROVEN_BASE, head: PROVEN_HEAD, tree: PROVEN_TREE }]);
    expect(carried.carried?.filter((entry) => entry.provenAt.tree === tree)).toHaveLength(2);
  });

  it("carries nothing proven on another runner, nor anything when this run's runner is unknown", () => {
    const other = carry(select([sharedPath]), [...everyJourney({ runtime: "runner=large-16" }).slice(0, 2), ...everyJourney().slice(2)], []);
    expect(other.carried).toHaveLength(everyJourney().length - 2);
    expect(other.carryOver?.dropped).toEqual([expect.stringContaining("proven on runtime runner=large-16"), expect.stringContaining("runner=large-16")]);
    const unknown = carry(select([sharedPath]), everyJourney(), [], null);
    expect(unknown).toMatchObject({ mode: "full", carried: [], carryOver: { applied: false, reason: "the runtime of this run is unknown" } });
  });

  it("runs the anchor, alone if need be, when the paths changed since invalidate its proof", () => {
    // The pull request changed the lockfile (every journey) and the anchor, a run proved them all, then a push
    // reverted the anchor alone: the diff since names the anchor, the pull request's own diff only the lockfile.
    const selection = select(["package-lock.json"]);
    expect(selection.mode).toBe("full");
    const carried = carry(selection, everyJourney(), [anchor]);
    expect(carried.mode).toBe("files");
    expect(carried.files).toEqual([anchor, setup].sort());
    expect(carried.carried?.map((entry) => entry.file)).not.toContain(anchor);
    expect(covered(carried.shards)).toEqual(carried.files);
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
      { file: setup, suite: "critical", ...proof },
      { file: "e2e/army/critical/removed-since.e2e.ts", suite: "critical", ...proof },
      { file: map.suite.journeys.find((file) => file !== setup)!, suite: "takeoff", ...proof },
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

  it("keeps an anchor whose proof was invalidated through the decision model's narrowing, even alone", () => {
    // The anonymous journeys were never proven (they run, with the anchor beside them); the anchor's proof is
    // invalidated by the paths changed since. The model then leaves out every anonymous journey.
    const anonymous = new Set(map.suite.anonymous);
    // The pull request edits the anonymous journeys only: by impact, the anchor runs beside them.
    const selection = select([...anonymous]);
    expect(selection.files).toEqual([anchor, ...anonymous, setup].sort());
    const proven = carry(selection, everyJourney().filter((entry) => !anonymous.has(entry.file)), [anchor]);
    expect(proven.files).toEqual(selection.files);
    expect(proven.carryOver?.anchorStays).toBe(true);
    // A plan without measured durations is never too small for the model to be asked.
    const carried: Selection = { ...proven, shards: { ...proven.shards, durationsSha256: null } };
    expect(decisionSkipped(carried)).toBeNull();
    const listing = { schemaVersion: "army-decision-1", model: "m", minPercent: 20, base: BASE,
      critical: { judged: anonymous.size + 1, leftOut: [...anonymous].map((file) => ({ file, reason: "5%" })), notes: [], failure: null }, takeoff: null };
    const narrowed = narrowSelection({ map, selection: carried, listing, shards });
    expect(narrowed.decision?.leftOut.map((entry) => entry.file).sort()).toEqual([...anonymous].sort());
    expect(narrowed.mode).toBe("files");
    expect(narrowed.files).toEqual([anchor, setup].sort());
    expect(covered(narrowed.shards)).toEqual(narrowed.files);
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
    ({ schemaVersion: LEDGER_SCHEMA, suite: "critical", pullRequest: PR, runId: RUN, runAttempt: 1, job: "army-critical", entries, ...overrides });

  it("is refused whole for another schema, suite, pull request or job, or an unreadable entry", () => {
    const entry = everyJourney()[0];
    const refused: Array<[label: string, value: unknown, reason: string]> = [
      ["nothing", null, "not a army-carry-ledger-2"],
      ["another schema", ledger({ schemaVersion: "army-carry-ledger-1" as typeof LEDGER_SCHEMA }), "not a"],
      ["another job", ledger({ job: "army-takeoff" }), "written by job army-takeoff"],
      ["no attempt", ledger({ runAttempt: 0 }), "no run id, attempt"],
      ["another suite", ledger({ suite: "takeoff" }), "a takeoff ledger"],
      ["another pull request", ledger({ pullRequest: PR + 1 }), `pull request ${PR + 1}`],
      ["no run", ledger({ runId: 0 }), "no run id"],
      ["no tree", ledger({}, [{ ...entry, tree: undefined }]), "entry 1 is unreadable"],
      ["no runtime", ledger({}, [{ ...entry, runtime: "" }]), "entry 1 is unreadable"],
      ["no entry attempt", ledger({}, [{ ...entry, runAttempt: undefined }]), "entry 1 is unreadable"],
      ["a short head", ledger({}, [{ ...entry, head: "abc" }]), "entry 1 is unreadable"],
      ["a path outside the journeys", ledger({}, [{ ...entry, file: "e2e/army/../../etc/x.e2e.ts" }]), "unreadable"],
      ["another suite's entry", ledger({}, [{ ...entry, suite: "takeoff" }]), "unreadable"],
      ["a file twice", ledger({}, [entry, entry]), "twice"],
      ["a short tree", ledger({}, [{ ...entry, tree: "abc" }]), "entry 1 is unreadable"],
    ];
    for (const [label, value, reason] of refused) expect(() => readLedger(value, "critical", PR), label).toThrow(reason);
    expect(readLedger(ledger(), "critical", PR).entries).toHaveLength(map.suite.journeys.length - 1);
    expect(readLedger(ledger({}, [entry]), "critical", PR).entries).toEqual([entry]);
  });

  it("trusts an entry only when its run is an earlier run of the pull request that tested its head", () => {
    const [first, second] = everyJourney();
    const read = readLedger(ledger({}, [first, { ...second, head: "9".repeat(40) }]), "critical", PR);
    expect(trustedEntries(read, [{ id: RUN, headSha: PROVEN_HEAD, attempt: 1 }])).toEqual({ entries: [first], dropped: [expect.stringContaining(second.file)] });
    expect(trustedEntries(read, [{ id: RUN + 1, headSha: PROVEN_HEAD, attempt: 1 }]).entries).toEqual([]);
  });

  it("refuses a ledger or an entry whose run was rerun since: the later attempt may have failed what it lists", () => {
    // Attempt 1 passed and left the ledger; attempt 2 failed a journey and was cancelled before replacing it.
    const [first, second] = everyJourney();
    const read = readLedger(ledger({}, [first]), "critical", PR);
    expect(trustedEntries(read, [{ id: RUN, headSha: PROVEN_HEAD, attempt: 2 }]))
      .toEqual({ entries: [], dropped: [`the ledger comes from attempt 1 of run ${RUN}, which is at attempt 2`] });
    // A carried entry of an older run that was rerun since is dropped from a ledger otherwise current.
    const older = { ...second, runId: RUN - 1, head: "6".repeat(40) };
    const later = readLedger(ledger({ runId: RUN + 1 }, [first, older]), "critical", PR);
    expect(trustedEntries(later, [{ id: RUN + 1, headSha: "7".repeat(40), attempt: 1 }, { id: RUN, headSha: PROVEN_HEAD, attempt: 1 },
      { id: RUN - 1, headSha: "6".repeat(40), attempt: 3 }])).toEqual({ entries: [first], dropped: [expect.stringContaining("now at attempt 3")] });
  });

  it("records what the run proved at its own base and head, then the carried entries it did not run", () => {
    const [a, b, c] = everyJourney().filter((entry) => entry.suite === "critical").map((entry) => entry.file);
    const old = { suite: "critical" as const, ...proof };
    const written = ledgerFor({ suite: "critical", pullRequest: PR, runId: RUN + 5, runAttempt: 2, base: BASE, head: HEAD, tree: "5".repeat(40), runtime: RUNTIME,
      proven: [b], ran: [a, b], carried: [{ file: a, ...old }, { file: c, ...old }, { file: c, ...old, suite: "takeoff" }] });
    expect(written).toEqual({ schemaVersion: LEDGER_SCHEMA, suite: "critical", pullRequest: PR, runId: RUN + 5, runAttempt: 2, job: "army-critical", entries: [
      { file: b, suite: "critical", base: BASE, head: HEAD, runId: RUN + 5, runAttempt: 2, tree: "5".repeat(40), runtime: RUNTIME }, { file: c, ...old },
    ].sort((x, y) => x.file.localeCompare(y.file)) });
    // a ran and was not proven: neither its old proof nor a new one is kept.
    expect(written.entries.map((entry) => entry.file)).not.toContain(a);
  });

  it("is read from the fetch directory by the selector, and a refused ledger leaves the selection by impact as it is", () => {
    const directory = temporary();
    fs.writeFileSync(path.join(directory, RUNS_FILE), JSON.stringify([{ id: RUN, headSha: PROVEN_HEAD, attempt: 1 }]));
    fs.writeFileSync(path.join(directory, SOURCES_FILE), JSON.stringify({ critical: RUN, takeoff: RUN }));
    fs.writeFileSync(ledgerPath(directory, "critical"), JSON.stringify(ledger()));
    fs.writeFileSync(ledgerPath(directory, "takeoff"), JSON.stringify(ledger({ suite: "takeoff", job: "army-takeoff" }, everyJourney().filter((entry) => entry.suite === "takeoff"))));
    const request = { event: "pull_request", base: BASE, paths: [sharedPath], repositoryFiles, prHead: HEAD, pullRequest: PR, carryDirectory: directory,
      runtime: RUNTIME, changedSince: () => ["docs/README.md"] };
    const carried = selectFromRepository(root, request);
    expect(carried).toMatchObject({ mode: "none", fullOnly: { mode: "none" }, carryOver: { applied: true, pullRequest: PR } });
    expect(carried.carried).toHaveLength(everyJourney().length);
    // The tree this checkout tests goes with the selection, for the ledger entries of this run.
    expect(carried.carryOver?.tree).toBe(spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8" }).stdout.trim());
    expect(carried.carryOver?.runtime).toBe(RUNTIME);

    fs.writeFileSync(ledgerPath(directory, "critical"), JSON.stringify(ledger({ pullRequest: PR + 1 })));
    const partly = selectFromRepository(root, request);
    expect(partly.mode).toBe("full");
    expect(partly.fullOnly.mode).toBe("none");
    expect(partly.carryOver?.dropped).toEqual([expect.stringContaining("critical ledger refused")]);

    // A ledger that names another run than the one it was downloaded from is refused too.
    fs.writeFileSync(ledgerPath(directory, "critical"), JSON.stringify(ledger()));
    fs.writeFileSync(path.join(directory, SOURCES_FILE), JSON.stringify({ critical: RUN + 1, takeoff: RUN }));
    expect(selectFromRepository(root, request).carryOver?.dropped).toEqual([expect.stringContaining(`downloaded from run ${RUN + 1}`)]);

    // Past the deadline the carry-over is abandoned whole, even what it verified before.
    fs.writeFileSync(path.join(directory, SOURCES_FILE), JSON.stringify({ critical: RUN, takeoff: RUN }));
    expect(selectFromRepository(root, { ...request, carryDeadline: Date.now() - 1 })).toMatchObject({ mode: "full", carried: [],
      carryOver: { applied: false, reason: "carry-over failed: its deadline passed" } });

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
    // The checkout is the tree GitHub tests for the current pair (pr2 already contains m2).
    expect(gitChangedSince(repository, current, mergeBases)(proven)).toEqual(["a.txt"]);
    // Past the carry-over's deadline no git command runs, local ones included: nothing is verified.
    expect(gitChangedSince(repository, current, mergeBases, Date.now() - 1)(proven)).toBeNull();
    // A rebuild that is not the recorded tree (GitHub merged otherwise): not verified, nothing carried.
    expect(gitChangedSince(repository, current, mergeBases)({ ...proven, tree: run("rev-parse", "HEAD^{tree}") })).toBeNull();
    // No merge base for a pair: nothing carried.
    expect(gitChangedSince(repository, current, { [pairKey(current)]: m2 })(proven)).toBeNull();
    // A checkout that is not the tree tested now leaves the rebuild unverified too.
    run("checkout", "-q", "--detach", m1);
    expect(gitChangedSince(repository, current, mergeBases)(proven)).toBeNull();
  });

  it("names the path a rename on the pull request moves the base branch's change to", () => {
    // The pull request renames a.ts to b.ts; the base branch then changes a.ts. The merge applies that change to
    // b.ts: the tested trees differ at b.ts, while the diffs of bases and heads name only a.ts.
    const { repository, run } = repositoryWithGit();
    const lines = Array.from({ length: 20 }, (_, index) => `export const line${index} = ${index};`);
    write(repository, "a.ts", `${lines.join("\n")}\n`);
    run("add", ".");
    run("commit", "-q", "-m", "c0");
    const c0 = run("rev-parse", "HEAD");
    run("checkout", "-q", "-b", "pr");
    run("mv", "a.ts", "b.ts");
    run("commit", "-q", "-m", "rename");
    const pr1 = run("rev-parse", "HEAD");
    run("checkout", "-q", "main");
    write(repository, "a.ts", `${lines.map((line, index) => (index === 3 ? "export const line3 = 33;" : line)).join("\n")}\n`);
    run("commit", "-q", "-am", "main changes a");
    const m2 = run("rev-parse", "HEAD");
    // The merge commit GitHub tests now: m2 with the pull request's head, unchanged since the proof.
    run("checkout", "-q", "--detach", m2);
    run("merge", "-q", "--no-edit", pr1);
    expect(fs.readFileSync(path.join(repository, "b.ts"), "utf8")).toContain("line3 = 33");
    const proven = { base: c0, head: pr1, tree: run("rev-parse", `${pr1}^{tree}`) };
    const current = { base: m2, head: pr1 };
    const since = gitChangedSince(repository, current, { [pairKey(proven)]: c0, [pairKey(current)]: c0 });
    expect(since(proven)).toEqual(["b.ts"]);
    expect(run("diff", "--name-only", c0, m2)).toBe("a.ts");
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
  const jobs = (list: unknown[], total = list.length) => ({ total_count: total, jobs: list });
  const shardJob = (suite: string, conclusion: string, steps: unknown[]) => ({ name: `army-${suite} shard 1/2`, status: "completed", conclusion, steps });
  const ranStep = (conclusion: string) => ({ name: "Run the journeys", status: "completed", conclusion });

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
      // The later run left no ledger, and started no shard: it ran no journey, the search goes on past it.
      [`${api}/repos/${OWN}/actions/runs/497/jobs?filter=all&per_page=100`]: { body: jobs([shardJob("critical", "skipped", []),
        shardJob("takeoff", "cancelled", [])]) },
      [`${api}/repos/${OWN}/actions/runs/496/jobs?filter=all&per_page=100`]: { body: jobs([]) },
      [`${api}/repos/${OWN}/compare/${BASE}...${HEAD}?per_page=1`]: { body: { merge_base_commit: { sha: "8".repeat(40) } } },
      [`${api}/repos/${OWN}/compare/${PROVEN_BASE}...${PROVEN_HEAD}?per_page=1`]: { body: { merge_base_commit: { sha: "9".repeat(40) } } },
    };
    const result = await fetchLedgers({ api, repository: OWN, token: "t", runId: 500, pullRequest: PR, headRepository: OWN, headRef: "feat/x", out,
      current: { base: BASE, head: HEAD }, fetcher: fetcher(routes, calls), unzip: (_archive, directory) => {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "ledger.json"), JSON.stringify({ entries: [everyJourney()[0]] }));
      } });
    expect(result.runs).toEqual([{ id: 497, headSha: "7".repeat(40), attempt: 1 }, { id: 496, headSha: "6".repeat(40), attempt: 1 }]);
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

  it("reads nothing older than a later run that started shards and left no ledger", async () => {
    // Run 497 ran the journeys again, one failed, and its ledger upload failed: 496's older proof must not stand.
    const ledgerOf496 = { artifacts: [{ name: "army-critical-ledger", expired: false, archive_download_url: `${api}/zip/496` }] };
    const cases: Array<[label: string, listing: unknown, stops: boolean]> = [
      ["a red shard", jobs([shardJob("critical", "failure", [ranStep("failure")])]), true],
      ["a shard cancelled while its journeys ran", jobs([shardJob("critical", "cancelled", [ranStep("cancelled")])]), true],
      ["a shard still running", jobs([{ name: "army-critical shard 2/2", status: "in_progress", conclusion: null, steps: [] }]), true],
      ["a listing that is not complete", jobs([], 120), true],
      ["only another suite's shards", jobs([shardJob("takeoff", "failure", [ranStep("failure")])]), false],
      ["a shard cancelled before its first step", jobs([shardJob("critical", "cancelled", [])]), false],
    ];
    for (const [label, listing, stops] of cases) {
      const calls: string[] = [];
      const logged: string[] = [];
      const routes: Record<string, Route> = {
        [`${api}/repos/${OWN}/actions/runs/500`]: { body: { workflow_id: 9 } },
        [`${api}/repos/${OWN}/actions/workflows/9/runs?event=pull_request&branch=x&per_page=100`]: { body: runs([run(497), run(496)]) },
        [`${api}/repos/${OWN}/actions/runs/497/artifacts?name=army-critical-ledger&per_page=10`]: { body: { artifacts: [] } },
        [`${api}/repos/${OWN}/actions/runs/497/artifacts?name=army-takeoff-ledger&per_page=10`]: { body: { artifacts: [] } },
        [`${api}/repos/${OWN}/actions/runs/496/artifacts?name=army-critical-ledger&per_page=10`]: { body: ledgerOf496 },
        [`${api}/repos/${OWN}/actions/runs/496/artifacts?name=army-takeoff-ledger&per_page=10`]: { body: { artifacts: [] } },
        [`${api}/repos/${OWN}/actions/runs/497/jobs?filter=all&per_page=100`]: { body: listing },
        [`${api}/repos/${OWN}/actions/runs/496/jobs?filter=all&per_page=100`]: { body: jobs([]) },
        [`${api}/zip/496`]: { body: null },
        [`${api}/repos/${OWN}/compare/${BASE}...${HEAD}?per_page=1`]: { body: { merge_base_commit: { sha: "8".repeat(40) } } },
        [`${api}/repos/${OWN}/compare/${PROVEN_BASE}...${PROVEN_HEAD}?per_page=1`]: { body: { merge_base_commit: { sha: "9".repeat(40) } } },
      };
      const result = await fetchLedgers({ api, repository: OWN, token: "t", runId: 500, pullRequest: PR, headRepository: OWN, headRef: "x", out: temporary(),
        current: { base: BASE, head: HEAD }, fetcher: fetcher(routes, calls), log: (line) => logged.push(line), unzip: (_archive, directory) => {
          fs.mkdirSync(directory, { recursive: true });
          fs.writeFileSync(path.join(directory, "ledger.json"), JSON.stringify({ entries: [everyJourney()[0]] }));
        } });
      expect(result.ledgers, label).toEqual(stops ? {} : { critical: 496 });
      expect(calls.includes(`${api}/zip/496`), label).toBe(!stops);
      if (stops) expect(logged, label).toContain("critical: run 497 started critical shards and left no ledger; nothing older is read.");
    }
  });

  it("throws on an API failure, which the step reports as nothing to carry", async () => {
    await expect(fetchLedgers({ api, repository: OWN, token: "t", runId: 500, pullRequest: PR, headRepository: OWN, headRef: "x", out: temporary(),
      current: { base: BASE, head: HEAD }, fetcher: fetcher({}, []) })).rejects.toThrow("answered 404");
  });
});

describe("the workflow around the ledger", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/e2e-army-critical.yml"), "utf8");

  it("scopes Actions reads to the proof and selector and never carries an unverified draft into review", () => {
    expect(workflow.split("\n      actions: read\n").length - 1).toBe(2);
    expect(workflow.slice(workflow.indexOf("\n  proof:"), workflow.indexOf("\n  calc-pr:"))).toContain("actions: read");
    const select = workflow.slice(workflow.indexOf("\n  army-select:"), workflow.indexOf("\n  army-build:"));
    expect(select).toContain("permissions:\n      contents: read\n      actions: read\n");
    const step = select.slice(select.indexOf("- name: Read the carry-over ledger"), select.indexOf("- name: Select the critical journeys"));
    expect(step).toContain("github.event.action != 'ready_for_review'");
    expect(step).toContain("!contains(github.event.pull_request.labels.*.name, 'army-full')");
    expect(step).toContain("timeout 120 \\\n");
    expect(step).toMatch(/\|\| \{ rm -f [^\n]*; echo "::notice/u);
    expect(step).toContain("timeout-minutes: 4");
    expect(step).toContain('echo "ARMY_CARRY_DEADLINE=');
    for (const suite of ["critical", "takeoff"]) {
      expect(workflow).toContain(`\n          name: army-${suite}-ledger\n`);
    }
    // A ledger that cannot be uploaded costs the next push its carry-over, never this check its verdict.
    const uploads = workflow.split("- name: Retain the carry-over ledger\n").slice(1);
    expect(uploads).toHaveLength(2);
    for (const upload of uploads) expect(upload.slice(0, upload.indexOf("uses:"))).toContain("continue-on-error: true");
    // The runner the shards get is the runtime the selection and the ledgers record.
    expect(workflow).toContain("\nenv:\n  ARMY_RUNTIME: runner=${{ vars.CI_LARGE_RUNNER || 'ubuntu-24.04' }}\n");
    expect(workflow.match(/runs-on: \$\{\{ vars\.CI_LARGE_RUNNER \|\| 'ubuntu-24\.04' \}\}/gu)?.length).toBeGreaterThan(0);
    expect(workflow).not.toMatch(/runs-on: \$\{\{ vars\.(?!CI_LARGE_RUNNER \|\| 'ubuntu-24\.04' \}\})/u);
    expect(select).toContain('--runtime "$ARMY_RUNTIME"');
  });

  it("names the shard jobs whose evidence the aggregates accept as proof", async () => {
    const { SHARD_JOBS } = await import("../../scripts/tester-army/aggregate-shards");
    for (const job of Object.values(SHARD_JOBS).flat()) expect(workflow).toContain(`\n  ${job}:\n`);
  });
});
