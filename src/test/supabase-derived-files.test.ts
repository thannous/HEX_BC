// Regression cover for `npm run supabase:migrations:sync`, developer tooling no journey reaches. Ways it can fail:
// 1. the merge of two sound branches is refused (another conflict of the merge included), or leaves the files invalid,
//    unstaged or without one of the sides;
// 2. it accepts types that no text merge can give: both sides change the same lines, a side added a migration without
//    regenerating its types, a migration changed since either side generated them, a side changed or deleted a
//    migration both had when it generated them, even if it is restored since, both sides added a migration of the same
//    name with different contents, one side changes an entry the generator copies into one of the other side;
// 3. a refusal leaves something written, or a rename afterwards asks for a database again.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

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
    "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "user.name=Sync Harness", "-c", "user.email=harness@example.invalid", ...args,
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

/** One migration as a pull request delivers it; `body: null` forgets to regenerate the types. */
function migrate(root: string, name: string, body: string | null) {
  write(root, `supabase/migrations/${name}`, `-- ${name}\nselect 1;\n`);
  write(root, MANIFEST_PATH, serializeMigrationManifest(computeSupabaseMigrationHashes(root)));
  // An ordinary conflict of the merge, which is not the business of the command.
  write(root, SHARED, `-- ${name}\n`);
  if (body !== null) write(root, TYPE_FILE, renderDatabaseTypes(body, root));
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
function mergedBranches({ base = types("alpha", "beta", "omega"), ours = types("alpha", "beta", "gamma", "omega"), theirs = types("aardvark", "alpha", "beta", "omega"), theirName = THEIRS, onFeature, onMain }:
  { base?: string; ours?: string | null; theirs?: string; theirName?: string; onFeature?: (root: string) => void; onMain?: (root: string) => void } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "supabase-sync-"));
  directories.push(root);
  git(root, "init", "-q", "--initial-branch=main");
  write(root, "supabase/config.toml", "[db.seed]\nenabled = false\n");
  write(root, `supabase/migrations/${TOMBSTONE}`, "");
  migrate(root, EXISTING, base);
  git(root, "checkout", "-q", "-b", "feature");
  onFeature?.(root);
  migrate(root, OURS, ours);
  git(root, "checkout", "-q", "main");
  onMain?.(root);
  migrate(root, theirName, theirs);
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

function expectBothSides(root: string) {
  expect(verifiedDatabaseTypesBody(root)).toBe(types("aardvark", "alpha", "beta", "gamma", "omega"));
  expect(read(root, MANIFEST_PATH)).toBe(serializeMigrationManifest(computeSupabaseMigrationHashes(root)));
}

describe("supabase:migrations:sync", () => {
  it("puts both files back after two branches each added a migration", () => {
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

  it("repairs a merge committed with the files of one side", () => {
    const root = mergedBranches();
    git(root, "checkout", "--theirs", "--", MANIFEST_PATH, TYPE_FILE);
    commit(root, "merge, one side kept");
    expect(sync(root).status).toBe(0);
    expectBothSides(root);
  });

  it("sends an overtaken migration to the restamp, which renames it without a database", () => {
    const root = mergedBranches({ theirName: "20260809110000_theirs.sql" });
    const { status, output } = sync(root);
    expect(status).toBe(0);
    expect(output).toContain("must be newer than base 20260809110000");
    expect(output).toContain("supabase:migrations:restamp");
    commit(root, "merge");

    expect(runSupabaseMigrationRestamp([OURS, "--base", "main", "--at", "20260809120000"], { rootDirectory: root }))
      .toMatchObject({ ok: true, checks: { types: [] } });
    expect(fs.existsSync(path.join(root, "supabase/migrations/20260809120000_ours.sql"))).toBe(true);
    expectBothSides(root);

    // The renamed file is of this branch alone: main can move on and be merged again.
    commit(root, "restamp");
    git(root, "checkout", "-q", "main");
    migrate(root, "20260809115000_later.sql", types("aardvark", "abacus", "alpha", "beta", "omega"));
    git(root, "checkout", "-q", "feature");
    runGit(root, "merge", "-q", "--no-ff", "main");
    expect(sync(root)).toEqual({ status: 0, output: expect.stringContaining("newer than those merged") });
    expect(verifiedDatabaseTypesBody(root)).toBe(types("aardvark", "abacus", "alpha", "beta", "gamma", "omega"));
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
      expected: "the generated types of this branch are not those of its migrations",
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
      expected: "neither side know these migrations as they are now: 20260809130000_later.sql",
    },
  ])("refuses and asks for a real generation when $name", ({ root: prepare, expected }) => {
    const root = prepare();
    const before = [MANIFEST_PATH, TYPE_FILE].map((file) => read(root, file));
    const { status, output } = sync(root);
    expect(output).toContain(expected);
    expect(output).toContain("run npm run supabase:types");
    expect(status).toBe(1);
    expect([MANIFEST_PATH, TYPE_FILE].map((file) => read(root, file))).toEqual(before);
  });
});
