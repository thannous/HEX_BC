// Regression cover for the function files of `npm run supabase:types`, developer tooling no journey reaches. Ways it can fail:
// 1. a function has no file, two share one, or the text depends on the order the database answers in;
// 2. a lost grant, comment or owner does not show;
// 3. the check accepts a file edited, deleted or left over, or a migration whose files were not generated again;
// 4. the functions of a database other than an owned disposable one are read, or a failure to read them is taken for
//    files to generate again, or names the database.
// The text itself is compared with a migrated database by `npm run db:ci:local`, and the merge of two branches is in
// supabase-derived-files.test.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type DatabaseFunction, functionFileDifferences, functionFilesDigest, FUNCTIONS_DIRECTORY, readLocalFunctionFiles, renderFunctionFiles,
} from "@/test/database-functions";
import { databaseTypesBody, renderDatabaseTypes, TYPE_FILE, verifiedDatabaseTypesBody, writeDatabaseFiles } from "@/test/database-types";
import * as tools from "@/test/native-database-tools";
import { SafeDiagnosticError } from "@/test/safe-diagnostic-error";
import * as cli from "@/test/supabase-cli";
import { computeSupabaseMigrationHashes, MANIFEST_PATH, serializeMigrationManifest } from "@/test/supabase-migrations";

function databaseFunction(name: string, argumentTypes: string[] = [], other: Partial<DatabaseFunction> = {}): DatabaseFunction {
  const signature = `private.${name}(${argumentTypes.join(",")})`;
  return {
    schema: "private", name, arguments: argumentTypes, signature, owner: "postgres", rebuilt: false, comment: null, grants: [],
    definition: `CREATE OR REPLACE FUNCTION ${signature}\n RETURNS integer\n LANGUAGE sql\nAS $function$ select 1 $function$\n`, ...other,
  };
}

/** The Vitest setup names a project, which the guard refuses before it looks at the command. */
function withoutConfiguredProject() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
}

describe("function files", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("gives each function one file, named by its argument types only when others share its name", () => {
    const long = Array.from({ length: 40 }, () => "timestamptz");
    const functions = [
      databaseFunction("total"), databaseFunction("Total"), databaseFunction("copy"), databaseFunction("copy", ["uuid", "_text"]),
      databaseFunction("wide", long), databaseFunction("wide", [...long, "uuid"]),
    ];
    const files = renderFunctionFiles(functions);
    const names = [...files.keys()];
    expect(names).toEqual(expect.arrayContaining(["private/total.sql", "private/%54otal.sql", "private/copy.no-arguments.sql", "private/copy.uuid-_text.sql"]));
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(functions.length);
    expect(names.every((name) => name.length <= 255)).toBe(true);
    expect([...renderFunctionFiles(functions.toReversed())]).toEqual([...files]);
    expect(functionFilesDigest(new Map([...files].reverse()))).toBe(functionFilesDigest(files));
  });

  it("states who may call the function, its comment and an unusual owner after its definition", () => {
    const text = renderFunctionFiles([databaseFunction("total", ["uuid"], {
      comment: "'The client''s total'", owner: "auditor", grants: [{ role: "service_role", grantable: false }, { role: "authenticated", grantable: true }],
    })]).get("private/total.sql");
    expect(text?.split("\n").slice(4)).toEqual([
      "AS $function$ select 1 $function$;",
      "",
      "ALTER FUNCTION private.total(uuid) OWNER TO auditor;",
      "COMMENT ON FUNCTION private.total(uuid) IS 'The client''s total';",
      "REVOKE ALL ON FUNCTION private.total(uuid) FROM PUBLIC, anon, authenticated, service_role;",
      "GRANT EXECUTE ON FUNCTION private.total(uuid) TO authenticated WITH GRANT OPTION;",
      "GRANT EXECUTE ON FUNCTION private.total(uuid) TO service_role;",
      "",
    ]);
  });

  it("warns, under the header, of a body that Postgres rebuilt", () => {
    const [plain, rebuilt] = [false, true].map((value) => renderFunctionFiles([databaseFunction("total", [], { rebuilt: value })]).get("private/total.sql")!.split("\n"));
    expect(rebuilt[1]).toContain("Copy the last migration that creates it, not this file");
    expect(rebuilt.toSpliced(1, 1)).toEqual(plain);
  });

  it("names each file that differs from the database", () => {
    const expected = new Map([["private/a.sql", "a"], ["private/b.sql", "b"], ["private/c.sql", "c"]]);
    expect(functionFileDifferences(expected, expected)).toEqual([]);
    expect(functionFileDifferences(expected, new Map([["private/a.sql", "a"], ["private/b.sql", "older"], ["private/dropped.sql", "d"]]))).toEqual([
      `${FUNCTIONS_DIRECTORY}/private/b.sql: different text`,
      `${FUNCTIONS_DIRECTORY}/private/c.sql: missing`,
      `${FUNCTIONS_DIRECTORY}/private/dropped.sql: the database has no such function`,
    ]);
  });

  it("reads only an owned disposable stack", () => {
    withoutConfiguredProject();
    expect(() => readLocalFunctionFiles(process.cwd())).toThrow("not allowlisted");
    expect(() => readLocalFunctionFiles("postgresql://postgres:secret@db.example.test:5432/postgres")).toThrow("not allowlisted");
  });
});

describe("a database that cannot be read", () => {
  let directory = "";
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "function-psql-"));
    withoutConfiguredProject();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function failure(psql: () => string): unknown {
    vi.spyOn(cli, "runSupabaseCli").mockReturnValue(`API_URL="http://127.0.0.1:54321"\nDB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"\nANON_KEY="sb_publishable_"\nSERVICE_ROLE_KEY="sb_secret_"\n`);
    vi.spyOn(tools, "resolveNativePostgresTools").mockImplementation(() => ({ bundle: "", pgDump: "", pgRestore: "", psql: psql() }));
    try { return readLocalFunctionFiles(directory); } catch (error) { return error; }
  }

  it.each([
    { name: "psql is missing", psql: () => { throw new Error("found 0 archives in /Users/someone"); }, reason: "exactly one psql" },
    { name: "the connection fails", script: `echo 'connection to server at "127.0.0.1", port 54322 failed' >&2; exit 2`, reason: "psql exited with 2." },
    { name: "the query fails", script: "echo 'ERROR:  42601' >&2; exit 3", reason: "psql exited with 3, SQLSTATE 42601." },
    { name: "the answer is empty", script: "echo '[]'", reason: "it holds none." },
  ])("says why when $name, and nothing of the address", ({ psql, script, reason }) => {
    const error = failure(psql ?? (() => {
      const file = path.join(directory, "psql");
      fs.writeFileSync(file, `#!/bin/sh\ncat > /dev/null\n${script}\n`, { mode: 0o755 });
      return file;
    }));
    expect(error).toBeInstanceOf(SafeDiagnosticError);
    expect((error as Error).message).toContain(reason);
    expect((error as Error).message).not.toMatch(/127\.0\.0\.1|54322|Users/u);
  });
});

describe("check of the function files", () => {
  let root = "";
  const file = (name: string) => path.join(root, FUNCTIONS_DIRECTORY, name);

  function migrate(name: string, contents: string) {
    fs.writeFileSync(path.join(root, "supabase/migrations", name), contents);
    fs.writeFileSync(path.join(root, MANIFEST_PATH), serializeMigrationManifest(computeSupabaseMigrationHashes(root)));
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "function-files-"));
    fs.mkdirSync(path.join(root, "supabase/migrations"), { recursive: true });
    fs.mkdirSync(path.join(root, path.dirname(TYPE_FILE)), { recursive: true });
    fs.writeFileSync(path.join(root, "supabase/config.toml"), "[db.seed]\nenabled = false\n");
    migrate("20260718014058_protect_takeoff_replace_with_recovery.sql", "");
    const functions = renderFunctionFiles([databaseFunction("total"), databaseFunction("margin")]);
    writeDatabaseFiles({ types: renderDatabaseTypes("export type Json = string;\nexport type Database = {};\n", root, functions), functions }, root);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each<{ name: string; change: () => void; expected: RegExp }>([
    { name: "a file edited by hand", change: () => fs.appendFileSync(file("private/total.sql"), "-- note\n"), expected: /edited, added or deleted.*npm run supabase:types/u },
    { name: "a deleted file", change: () => fs.rmSync(file("private/total.sql")), expected: /edited, added or deleted.*npm run supabase:types/u },
    { name: "a file left over from a dropped function", change: () => fs.writeFileSync(file("private/dropped.sql"), "select 1;\n"), expected: /edited, added or deleted.*npm run supabase:types/u },
    { name: "the copy a merge tool leaves", change: () => fs.writeFileSync(file("private/total.sql.orig"), "old\n"), expected: /edited, added or deleted.*npm run supabase:types/u },
    { name: "a migration without a new generation", change: () => migrate("20260809100000_total.sql", "select 1;\n"), expected: /differ from their schema.*npm run supabase:types/u },
  ])("refuses $name and says what to run", ({ change, expected }) => {
    expect(() => verifiedDatabaseTypesBody(root)).not.toThrow();
    change();
    expect(() => verifiedDatabaseTypesBody(root)).toThrow(expected);
  });

  it("removes the file of a dropped function and rewrites only what changed", () => {
    fs.writeFileSync(file("private/total.sql.orig"), "old\n");
    const untouched = fs.statSync(file("private/margin.sql")).mtimeMs;
    const functions = renderFunctionFiles([databaseFunction("margin"), databaseFunction("added")]);
    const body = databaseTypesBody(fs.readFileSync(path.join(root, TYPE_FILE), "utf8"));
    writeDatabaseFiles({ types: renderDatabaseTypes(body, root, functions), functions }, root);
    expect(fs.readdirSync(file("private")).sort()).toEqual(["added.sql", "margin.sql"]);
    expect(fs.statSync(file("private/margin.sql")).mtimeMs).toBe(untouched);
    expect(() => verifiedDatabaseTypesBody(root)).not.toThrow();
  });
});
