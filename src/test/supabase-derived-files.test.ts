// Regression cover for `npm run supabase:migrations:sync`, developer tooling no journey reaches. Ways it can fail:
// 1. the merge of two sound branches is refused (another conflict of the merge included), or leaves the files invalid,
//    unstaged or without one of the sides;
// 2. it accepts types that no text merge can give: both sides change the same lines, a side added a migration without
//    regenerating its types, a migration changed since either side generated them, a side changed or deleted a
//    migration both had when it generated them, even if it is restored since, both sides added a migration of the same
//    name with different contents, one side changes an entry the generator copies into one of the other side, both
//    sides change one function (even lines Git merges alone, even to the same text), one states again a function the
//    other changes, an overload renames the files of the other side, or a restamped migration is merged twice;
// 3. a refusal leaves something written, or prints commands that do not lead out of it;
// 4. a rename afterwards asks for a database again, or vouches for a function text that its new order changes.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FUNCTIONS_DIRECTORY, readFunctionFiles, writeFunctionFiles } from "@/test/database-functions";
import { renderDatabaseTypes, TYPE_FILE, verifiedDatabaseTypesBody } from "@/test/database-types";
import { runSupabaseMigrationSyncCli } from "@/test/supabase-derived-files";
import { runSupabaseMigrationGitGuard } from "@/test/supabase-migration-git-guard";
import { runSupabaseMigrationRestamp } from "@/test/supabase-migration-restamp";
import { computeSupabaseMigrationHashes, MANIFEST_PATH, serializeMigrationManifest } from "@/test/supabase-migrations";

const EXISTING = "20260808204122_existing.sql";
const TOMBSTONE = "20260718014058_protect_takeoff_replace_with_recovery.sql";
const OURS = "20260809100000_ours.sql";
const THEIRS = "20260809090000_theirs.sql";
const SHARED = "supabase/tests/shared.sql";
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function runGit(root: string, ...args: string[]) {
  return spawnSync("git", [
    // Git 2.54 repacks in the background after a commit, while the next command or the clean-up works in the same folder.
    "-c", "maintenance.auto=false", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "user.name=Sync Harness", "-c", "user.email=harness@example.invalid", ...args,
  ], { cwd: root, encoding: "utf8" });
}

function git(root: string, ...args: string[]) {
  const result = runGit(root, ...args);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

const read = (root: string, file: string) => fs.readFileSync(path.join(root, file), "utf8");
function write(root: string, file: string, contents: string) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), contents);
}

function commit(root: string, message: string) {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--no-verify", "-m", message);
}

const types = (...tables: string[]) =>
  `export type Json = string;\n\nexport type Database = {\n${tables.map((name) => `  ${name}: { id: string };\n`).join("")}};\n`;

/** The real layout, where a function that returns the rows of a table holds a copy of its columns. */
function publicTypes({ lineColumns = ["id"], tables = "", views = "", functions = "" }: { lineColumns?: string[]; tables?: string; views?: string; functions?: string } = {}) {
  return `export type Json = string;

export type Database = {
  public: {
    Tables: {
      "lines": {
        Row: {
          ${lineColumns.map((name) => `"${name}": string`).join("\n          ")}
        }
        Relationships: []
      }${tables}
    }
    Views: {
      "open_lines": { Row: { "id": string | null } }${views}
    }
    Functions: {
      "count_lines": { Args: never; Returns: number }${functions}
    }
  }
}
`;
}
const readLines = (...columns: string[]) => `
      "read_lines": { Args: never; Returns: {${columns.map((name) => ` "${name}": string`).join(",")} }[]
        SetofOptions: { from: "*"; to: "lines"; isOneToOne: false; isSetofReturn: true } }`;

/** What a migration does to the function files: their new text, or `null` for a dropped function. */
type FunctionChanges = Record<string, string | null>;
const PATCH = "select replace(pg_get_functiondef('private.total()'::regprocedure), 'a', 'b');";
const TOTAL = Array.from({ length: 12 }, (_, line) => `line ${line}\n`).join("");

/** One migration as a pull request delivers it; `body: null` forgets to regenerate the types and the function files. */
function migrate(root: string, name: string, body: string | null, functions: FunctionChanges = {}, sql = "select 1;") {
  write(root, `supabase/migrations/${name}`, `-- ${name}\n${sql}\n`);
  write(root, MANIFEST_PATH, serializeMigrationManifest(computeSupabaseMigrationHashes(root)));
  // An ordinary conflict of the merge, which is not the business of the command.
  write(root, SHARED, `-- ${name}\n`);
  if (body !== null) {
    const files = Object.entries({ ...Object.fromEntries(readFunctionFiles(root)), ...functions }).filter((entry): entry is [string, string] => entry[1] !== null);
    writeFunctionFiles(new Map(files), root);
    write(root, TYPE_FILE, renderDatabaseTypes(body, root));
  }
  commit(root, name);
}

/** Edits (or deletes, with `null`) a migration both branches have; the next `migrate` generates its types from that. */
function tamper(root: string, contents: string | null) {
  const file = path.join(root, "supabase/migrations", EXISTING);
  if (contents === null) fs.rmSync(file);
  else fs.writeFileSync(file, contents);
}

/** The merge as main guarantees it: the shared migration is back as deployed, the types are not generated again. */
function restored(root: string) {
  git(root, "checkout", "main~1", "--", `supabase/migrations/${EXISTING}`);
  return root;
}

/** `feature` and `main` each add a migration, then `feature` merges `main` and stops on the conflict. */
function mergedBranches({ base = types("alpha", "beta", "omega"), ours = types("alpha", "beta", "gamma", "omega"), theirs = types("aardvark", "alpha", "beta", "omega"), theirName = THEIRS,
  baseFunctions = {}, ourFunctions = {}, theirFunctions = {}, ourSql, theirSql, onFeature, onMain }:
  { base?: string; ours?: string | null; theirs?: string; theirName?: string;
    baseFunctions?: FunctionChanges; ourFunctions?: FunctionChanges; theirFunctions?: FunctionChanges; ourSql?: string; theirSql?: string; onFeature?: (root: string) => void; onMain?: (root: string) => void } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "supabase-sync-"));
  directories.push(root);
  git(root, "init", "-q", "--initial-branch=main");
  write(root, "supabase/config.toml", "[db.seed]\nenabled = false\n");
  write(root, `supabase/migrations/${TOMBSTONE}`, "");
  migrate(root, EXISTING, base, { "private/total.sql": TOTAL, "private/margin.sql": "margin\n", "public/old.sql": "old\n", ...baseFunctions });
  git(root, "checkout", "-q", "-b", "feature");
  onFeature?.(root);
  migrate(root, OURS, ours, ourFunctions, ourSql);
  git(root, "checkout", "-q", "main");
  onMain?.(root);
  migrate(root, theirName, theirs, theirFunctions, theirSql);
  git(root, "checkout", "-q", "feature");
  runGit(root, "merge", "-q", "--no-ff", "main");
  return root;
}

const conflicts = (root: string) => git(root, "diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);

function sync(root: string) {
  const lines: string[] = [];
  const status = runSupabaseMigrationSyncCli(root, { log: (line) => lines.push(line), error: (line) => lines.push(line) });
  return { status, output: lines.join("\n") };
}

/** The commands a refusal prints, and those the tests expect. */
const steps = (output: string) => output.split("In this order:\n")[1]?.split("\n").map((line) => line.trim());
const checkout = (commit: string) => `git checkout ${commit} -- ${MANIFEST_PATH} ${TYPE_FILE} ${FUNCTIONS_DIRECTORY}`;
const ADD = "npm run supabase:manifest:add";
const FINISH = "settle any other conflict (git add), then commit the merge or continue the rebase";
const RESTAMP = `npm run supabase:migrations:restamp -- supabase/migrations/${OURS}`;
const GENERATE = ["npm run supabase:types", expect.stringContaining("a lost line shows as deleted")];

/** A branch stacked on another, which was restamped before it was merged. */
function restampedParent() {
  const parent = (name: string) => (root: string) => migrate(root, name, types("alpha", "beta", "omega"), {}, "create table public.parent ();");
  return mergedBranches({ onFeature: parent("20260808210000_parent.sql"), onMain: parent("20260808220000_parent.sql") });
}

function expectBothSides(root: string) {
  expect(verifiedDatabaseTypesBody(root)).toBe(types("aardvark", "alpha", "beta", "gamma", "omega"));
  expect(read(root, MANIFEST_PATH)).toBe(serializeMigrationManifest(computeSupabaseMigrationHashes(root)));
}

describe("supabase:migrations:sync", () => {
  it("puts the derived files back after two branches each added a migration", () => {
    const root = mergedBranches();
    // The conflict on the manifest is wanted: it is what stops a branch overtaken by main.
    expect(conflicts(root)).toEqual([TYPE_FILE, MANIFEST_PATH, SHARED]);

    const { status, output } = sync(root);
    expect(output).toContain("newer than those merged");
    expect(status).toBe(0);
    expect(conflicts(root)).toEqual([SHARED]);
    expectBothSides(root);

    commit(root, "merge");
    expect(() => runSupabaseMigrationGitGuard(["--base", git(root, "rev-parse", "main"), "--mode", "pull_request"], { environment: {}, rootDirectory: root })).not.toThrow();
    expect(sync(root)).toEqual({ status: 0, output: expect.stringContaining("already match") });
  });

  it("takes each function file from the side that changed, added or dropped it", () => {
    const root = mergedBranches({
      ourFunctions: { "private/total.sql": "ours\r\n", "private/added.sql": "added\n" },
      theirFunctions: { "private/margin.sql": "theirs \n", "public/old.sql": null, "public/new.sql": "new\n" },
    });
    // Edited and staged during the merge: what the commit would take is the index, not only the file.
    write(root, `${FUNCTIONS_DIRECTORY}/private/total.sql`, "edited while merging\n");
    write(root, `${FUNCTIONS_DIRECTORY}/private/margin.sql.orig`, "margin\n");
    git(root, "add", "--", FUNCTIONS_DIRECTORY);
    expect(sync(root)).toEqual({ status: 0, output: expect.stringContaining("newer than those merged") });
    expect(Object.fromEntries(readFunctionFiles(root))).toEqual({
      "private/added.sql": "added\n", "private/margin.sql": "theirs \n", "private/total.sql": "ours\r\n", "public/new.sql": "new\n",
    });
    expectBothSides(root);
    expect(git(root, "status", "--porcelain", "--", FUNCTIONS_DIRECTORY).split("\n").filter((line) => line[1] !== " ")).toEqual([]);
    expect(git(root, "ls-files", "--", FUNCTIONS_DIRECTORY).split("\n")).toEqual([...readFunctionFiles(root).keys()].map((file) => `${FUNCTIONS_DIRECTORY}/${file}`));
    expect(git(root, "show", `:${FUNCTIONS_DIRECTORY}/private/margin.sql`)).toBe("theirs");
    expect(git(root, "show", `:${FUNCTIONS_DIRECTORY}/private/total.sql`)).toBe("ours");
  });

  it("settles a branch stacked on a merged one, whose function change both sides then have", () => {
    const parent = (root: string) => migrate(root, "20260808210000_parent.sql", types("alpha", "beta", "omega"), { "private/total.sql": "parent\n" }, "create or replace function private.total() …");
    const squashed = (root: string) => {
      parent(root);
      git(root, "commit", "-q", "--amend", "-m", "another commit, as a squash merge makes");
    };
    const root = mergedBranches({ onFeature: parent, onMain: squashed, ourFunctions: { "private/added.sql": "added\n" }, theirFunctions: { "private/margin.sql": "theirs\n" } });
    expect(sync(root)).toEqual({ status: 0, output: expect.stringContaining("newer than those merged") });
    expect(Object.fromEntries(readFunctionFiles(root))).toMatchObject({ "private/total.sql": "parent\n", "private/added.sql": "added\n", "private/margin.sql": "theirs\n" });
  });

  it("lets a side call a function that the other changes", () => {
    const root = mergedBranches({
      ourSql: "create trigger t before insert on public.lines for each row execute function private.total();\nselect private.total();",
      theirFunctions: { "private/total.sql": "theirs\n" },
    });
    expect(sync(root).status).toBe(0);
  });

  it("repairs a merge committed with the files of one side", () => {
    const root = mergedBranches();
    git(root, "checkout", "--theirs", "--", MANIFEST_PATH, TYPE_FILE);
    write(root, `${FUNCTIONS_DIRECTORY}/private/total.sql`, "edited while merging\n");
    commit(root, "merge, one side kept");
    expect(sync(root).status).toBe(0);
    expect(readFunctionFiles(root).get("private/total.sql")).toBe(TOTAL);
    expectBothSides(root);
  });

  it("sends an overtaken migration to the restamp, which renames it without a database", () => {
    const root = mergedBranches({
      theirName: "20260809110000_theirs.sql", ourFunctions: { "private/total.sql": "ours\n" }, theirFunctions: { "private/margin.sql": "theirs\n" },
    });
    const { status, output } = sync(root);
    expect(status).toBe(0);
    expect(output).toContain("must be newer than base 20260809110000");
    expect(output).toContain("supabase:migrations:restamp");
    commit(root, "merge");

    expect(runSupabaseMigrationRestamp([OURS, "--base", "main", "--at", "20260809120000"], { rootDirectory: root }))
      .toMatchObject({ ok: true, checks: { types: [] } });
    expect(fs.existsSync(path.join(root, "supabase/migrations/20260809120000_ours.sql"))).toBe(true);
    expectBothSides(root);
    expect(Object.fromEntries(readFunctionFiles(root))).toMatchObject({ "private/total.sql": "ours\n", "private/margin.sql": "theirs\n" });

    // The renamed file is of this branch alone: main can move on and be merged again.
    commit(root, "restamp");
    git(root, "checkout", "-q", "main");
    migrate(root, "20260809115000_later.sql", types("aardvark", "abacus", "alpha", "beta", "omega"));
    git(root, "checkout", "-q", "feature");
    runGit(root, "merge", "-q", "--no-ff", "main");
    expect(sync(root)).toEqual({ status: 0, output: expect.stringContaining("newer than those merged") });
    expect(verifiedDatabaseTypesBody(root)).toBe(types("aardvark", "abacus", "alpha", "beta", "gamma", "omega"));
  });

  describe("commands of a refusal", () => {
    const both = { ourFunctions: { "private/total.sql": "ours\n" }, theirFunctions: { "private/total.sql": "theirs\n" } };

    it("starts with the migration to delete when it is already merged under another name", () => {
      expect(steps(sync(restampedParent()).output)).toEqual(["git rm -f supabase/migrations/20260808210000_parent.sql", checkout("MERGE_HEAD"), ADD, ...GENERATE]);
    });

    it("starts from the merged commit once the merge is committed", () => {
      const root = mergedBranches({ ...both, theirName: "20260809110000_theirs.sql" });
      commit(root, "merge, with its conflict markers");
      expect(steps(sync(root).output)).toEqual([checkout(git(root, "rev-parse", "main").slice(0, 12)), ADD, RESTAMP, ...GENERATE]);
    });

    it("records the migrations missing from a manifest settled with one side", () => {
      const root = mergedBranches(both);
      git(root, "checkout", "--theirs", "--", MANIFEST_PATH, TYPE_FILE);
      expect(steps(sync(root).output)).toEqual([ADD, ...GENERATE]);
    });

    it("starts from HEAD during a rebase, whatever older merge main holds", () => {
      const root = mergedBranches();
      sync(root);
      commit(root, "an older merge");
      git(root, "checkout", "-q", "-B", "main");
      migrate(root, "20260809120000_deployed.sql", types("aardvark", "alpha", "beta", "deployed", "gamma", "omega"));
      git(root, "checkout", "-q", "-b", "rebased", "main~1");
      migrate(root, "20260809115000_rebased.sql", types("aardvark", "alpha", "beta", "gamma", "omega", "rebased"));
      runGit(root, "rebase", "-q", "main");
      expect(conflicts(root)).toContain(MANIFEST_PATH);
      const { output } = sync(root);
      expect(output).toContain("no merge explains it");
      expect(steps(output)).toEqual([checkout("HEAD"), ADD, FINISH, RESTAMP.replace(OURS, "20260809115000_rebased.sql"), ...GENERATE]);
      git(root, ...checkout("HEAD").split(" ").slice(1));
      expect(conflicts(root)).toEqual([SHARED]);
    });
  });

  describe("restamp past a merged migration", () => {
    const LATER = "20260809110000_theirs.sql";
    const restamp = (root: string, at = "20260809120000") => runSupabaseMigrationRestamp([OURS, "--base", "main", "--at", at], { rootDirectory: root });
    const generate = (root: string, functions: FunctionChanges) => {
      git(root, "checkout", "MERGE_HEAD", "--", MANIFEST_PATH, TYPE_FILE, FUNCTIONS_DIRECTORY);
      write(root, MANIFEST_PATH, serializeMigrationManifest(computeSupabaseMigrationHashes(root)));
      writeFunctionFiles(new Map(Object.entries({ ...Object.fromEntries(readFunctionFiles(root)), ...functions }) as Array<[string, string]>), root);
      write(root, TYPE_FILE, renderDatabaseTypes(types("aardvark", "alpha", "beta", "gamma", "omega"), root));
      commit(root, "merge");
    };
    const expectStale = (root: string, reason: string) => {
      const result = restamp(root);
      expect(result).toMatchObject({ ok: false, checks: { guard: [], manifest: [], types: [expect.stringContaining(reason)] } });
      expect(result.checks?.types[0]).toContain("run npm run supabase:types");
      expect(() => verifiedDatabaseTypesBody(root)).toThrow("run npm run supabase:types");
    };

    it("leaves the files to a new generation when both sides replace one function", () => {
      const root = mergedBranches({ theirName: LATER, ourFunctions: { "private/total.sql": "ours\n" }, theirFunctions: { "private/total.sql": "theirs\n" } });
      const { output } = sync(root);
      expect(steps(output)).toEqual([checkout("MERGE_HEAD"), ADD, FINISH, RESTAMP, ...GENERATE]);
      // The generation run too early, where the merged migration comes last. Once restamped, that of the branch does.
      generate(root, { "private/total.sql": "theirs\n" });
      expect(() => verifiedDatabaseTypesBody(root)).not.toThrow();
      expectStale(root, "both sides change the same functions: private/total.sql");
    });

    it("leaves them too when an earlier merge brought the migration", () => {
      const root = mergedBranches({ theirName: LATER, ourFunctions: { "private/total.sql": "ours\n" }, theirFunctions: { "private/total.sql": "theirs\n" } });
      generate(root, { "private/total.sql": "theirs\n" });
      git(root, "checkout", "-q", "main");
      migrate(root, "20260809111000_later.sql", types("aardvark", "alpha", "beta", "omega"), { "private/margin.sql": "later\n" });
      git(root, "checkout", "-q", "feature");
      runGit(root, "merge", "-q", "--no-ff", "main");
      expect(sync(root).status).toBe(0);
      commit(root, "second merge");
      expectStale(root, `running after ${LATER}, which the last merge did not bring`);
    });

    it("refuses a migration already merged under another name", () => {
      const root = mergedBranches();
      git(root, "checkout", "--theirs", "--", MANIFEST_PATH, TYPE_FILE);
      git(root, "mv", `supabase/migrations/${OURS}`, "supabase/migrations/20260808210000_theirs.sql");
      write(root, "supabase/migrations/20260808210000_theirs.sql", read(root, `supabase/migrations/${THEIRS}`).replace("20260809090000", "20260808210000"));
      write(root, MANIFEST_PATH, serializeMigrationManifest(computeSupabaseMigrationHashes(root)));
      commit(root, "merge");
      expect(() => runSupabaseMigrationRestamp(["20260808210000_theirs.sql", "--base", "main", "--at", "20260809120000"], { rootDirectory: root }))
        .toThrow(`20260808210000_theirs.sql is already on main as ${THEIRS} and would run twice; delete it instead`);
    });

    it("leaves them too without a merge, as after a rebase", () => {
      const root = mergedBranches({ theirName: LATER });
      git(root, "merge", "--abort");
      git(root, "checkout", "-q", "-B", "feature", "main");
      migrate(root, OURS, types("aardvark", "alpha", "beta", "gamma", "omega"));
      expectStale(root, `running after ${LATER} may change a function`);
    });
  });

  it("puts together a table and the function that returns it when one side changes both, and a view of the other side", () => {
    const root = mergedBranches({
      base: publicTypes({ functions: readLines("id") }),
      ours: publicTypes({ lineColumns: ["id", "label"], functions: readLines("id", "label") }),
      theirs: publicTypes({ views: `\n      "late_lines": { Row: { "id": string | null } }`, functions: readLines("id") }),
    });
    expect(sync(root)).toEqual({ status: 0, output: expect.stringContaining("newer than those merged") });
  });

  it.each<{ name: string; root: () => string; expected: string }>([
    {
      name: "one side adds a column to a table that a new function of the other side returns",
      root: () => mergedBranches({ base: publicTypes(), ours: publicTypes({ lineColumns: ["id", "label"] }), theirs: publicTypes({ functions: readLines("id") }) }),
      expected: "one side changes the columns of lines, which a function of the other side returns",
    },
    {
      name: "one side adds a view and the other a relation between tables",
      root: () => mergedBranches({
        base: publicTypes(),
        ours: publicTypes({ tables: `\n      "sites": { Row: { "id": string }; Relationships: [{ referencedRelation: "lines" }] }` }),
        theirs: publicTypes({ views: `\n      "late_lines": { Row: { "id": string | null } }` }),
      }),
      expected: "one side changes a view and the other a relation between tables",
    },
    {
      name: "the generator writes the returned table in another way",
      root: () => mergedBranches({
        base: publicTypes(), ours: publicTypes({ lineColumns: ["id", "label"] }), theirs: publicTypes({ functions: readLines("id").replace(`to: "lines"`, `table: "lines"`) }),
      }),
      expected: "the generated types are written in a way this command does not know",
    },
    {
      name: "the branch edited a shared migration, generated its types from it, then restored it",
      root: () => restored(mergedBranches({ onFeature: (root) => tamper(root, "create table public.edited ();\n") })),
      expected: `this branch changed or deleted migrations both sides had: ${EXISTING}`,
    },
    {
      name: "the branch deleted a shared migration, generated its types without it, then restored it",
      root: () => restored(mergedBranches({ onFeature: (root) => tamper(root, null) })),
      expected: `this branch changed or deleted migrations both sides had: ${EXISTING}`,
    },
    {
      name: "the merged branch edited a shared migration",
      root: () => mergedBranches({ onMain: (root) => tamper(root, "create table public.edited ();\n") }),
      expected: `the merged branch changed or deleted migrations both sides had: ${EXISTING}`,
    },
    {
      name: "both sides change the same types",
      root: () => mergedBranches({ ours: types("alpha", "beta", "gamma", "omega"), theirs: types("alpha", "beta", "delta", "omega") }),
      expected: "both sides change the same generated types",
    },
    {
      name: "both sides change one function, in lines Git merges alone",
      root: () => mergedBranches({
        ourFunctions: { "private/total.sql": TOTAL.replace("line 0", "ours") }, theirFunctions: { "private/total.sql": TOTAL.replace("line 11", "theirs") },
      }),
      expected: "both sides change the same functions: private/total.sql",
    },
    {
      name: "one side drops a function that the other changes",
      root: () => mergedBranches({ ourFunctions: { "private/total.sql": null }, theirFunctions: { "private/total.sql": "theirs\n" } }),
      expected: "both sides change the same functions: private/total.sql",
    },
    {
      name: "both sides drop one function",
      root: () => mergedBranches({
        ourSql: "drop function private.total();", theirSql: "drop function private.total();", ourFunctions: { "private/total.sql": null }, theirFunctions: { "private/total.sql": null },
      }),
      expected: "both sides change the same functions: private/total.sql",
    },
    {
      name: "one side calls a function that the other drops",
      root: () => mergedBranches({ ourSql: "select private.total();", theirFunctions: { "private/total.sql": null } }),
      expected: "both sides change the same functions: private/total.sql",
    },
    {
      name: "both sides apply the same patch to one function",
      root: () => mergedBranches({ ourSql: PATCH, theirSql: PATCH, ourFunctions: { "private/total.sql": "patched\n" }, theirFunctions: { "private/total.sql": "patched\n" } }),
      expected: "both sides change the same functions: private/total.sql",
    },
    ...[
      { name: "patches", ourSql: PATCH },
      { name: "drops, in another style of writing, then creates", ourSql: "DROP FUNCTION IF EXISTS Private.\"total\"();" },
      { name: "names second in a list of rights", ourSql: "revoke execute on function private.margin(uuid, text),\n  private.total() from anon;" },
    ].map(({ name, ourSql }) => ({
      name: `one side ${name}, without changing its text, a function the other changes`,
      root: () => mergedBranches({ ourSql, theirFunctions: { "private/total.sql": "theirs\n" } }),
      expected: "both sides change the same functions: private/total.sql",
    })),
    {
      name: "the merged side states again a function the branch changes",
      root: () => mergedBranches({ theirSql: "create or replace function private.total() returns integer …", ourFunctions: { "private/total.sql": "ours\n" } }),
      expected: "both sides change the same functions: private/total.sql",
    },
    {
      name: "one side states again, with its former text, a function the other changes",
      root: () => mergedBranches({ ourSql: "Create or replace function private.total() returns integer …", theirFunctions: { "private/total.sql": "theirs\n" } }),
      expected: "both sides change the same functions: private/total.sql",
    },
    {
      name: "a branch is stacked on another that was restamped before it was merged",
      root: restampedParent,
      expected: "20260808210000_parent.sql is already merged as 20260808220000_parent.sql and would run twice",
    },
    {
      name: "the branch predates the function files",
      root: () => mergedBranches({ onMain: (root) => {
        git(root, "checkout", "-q", "feature");
        write(root, TYPE_FILE, read(root, TYPE_FILE).replace(`{"version":2`, `{"version":1`));
        commit(root, "receipt of an older generation");
        git(root, "checkout", "-q", "main");
      } }),
      expected: "These types predate the files of supabase/current/functions: nothing is wrong with them",
    },
    {
      name: "one side drops an overload, which renames the file of the other, and the other side adds one",
      root: () => mergedBranches({
        baseFunctions: { "private/copy.uuid.sql": "one\n", "private/copy.uuid-text.sql": "two\n" },
        ourFunctions: { "private/copy.uuid.sql": null, "private/copy.uuid-text.sql": null, "private/copy.sql": "one\n" },
        theirFunctions: { "private/copy.uuid-int4.sql": "three\n" },
      }),
      expected: "both sides change the same functions: private/copy.sql, private/copy.uuid-int4.sql",
    },
    {
      name: "a stacked branch carries a first version of a migration amended before it was merged",
      root: () => {
        const root = mergedBranches({
          onFeature: (branch) => {
            write(branch, `supabase/migrations/${THEIRS}`, "create table public.first ();\n");
            commit(branch, "first version, from the branch below");
          },
          ours: types("alpha", "beta", "first", "omega"),
        });
        git(root, "checkout", "--theirs", "--", `supabase/migrations/${THEIRS}`);
        git(root, "add", `supabase/migrations/${THEIRS}`);
        return root;
      },
      expected: `both sides added these migrations with different contents: ${THEIRS}`,
    },
    {
      name: "the branch added a migration without regenerating its types",
      root: () => mergedBranches({ ours: null }),
      expected: "the generated files of this branch cannot be merged as they are: Database types differ",
    },
    {
      name: "a migration changed during the merge",
      root: () => {
        const root = mergedBranches();
        write(root, `supabase/migrations/${OURS}`, "create table public.another ();\n");
        return root;
      },
      expected: `neither side know these migrations as they are now: ${OURS}`,
    },
    {
      name: "a migration added after the merge",
      root: () => {
        const root = mergedBranches();
        sync(root);
        commit(root, "merge");
        migrate(root, "20260809130000_later.sql", null);
        return root;
      },
      expected: "no merge explains it",
    },
  ])("refuses and asks for a real generation when $name", ({ root: prepare, expected }) => {
    const root = prepare();
    const before = [MANIFEST_PATH, TYPE_FILE].map((file) => read(root, file));
    const functions = readFunctionFiles(root);
    const { status, output } = sync(root);
    expect(output).toContain(expected);
    expect(output).toContain("run npm run supabase:types");
    expect(status).toBe(1);
    expect([MANIFEST_PATH, TYPE_FILE].map((file) => read(root, file))).toEqual(before);
    expect(readFunctionFiles(root)).toEqual(functions);
  });
});
