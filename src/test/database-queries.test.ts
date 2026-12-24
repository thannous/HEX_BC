import path from "node:path";

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

import { readDatabaseQueries } from "../../scripts/database-queries.mjs";

// One program reads every case: the schema is the real one, the queries are written here.
const REFUSED = {
  "a column whose rows go to unknown": 'parse(await client.from("plan_files").select("id, not_a_column"));',
  "a column of selectColumns": 'parse(await client.from("plan_files").select(selectColumns("id", "not_a_column")));',
  "a column of a shared constant": 'parse(await client.from("plan_files").select(SHARED));',
  "a column of a template": 'parse(await client.from("plan_files").select(`${GOOD}, not_a_column`));',
  "a column of one branch": 'parse(await client.from("plan_files").select(flag ? GOOD : "id, not_a_column"));',
  "a column of a list joined by hand": 'parse(await client.from("plan_files").select(["id", ...(flag ? ["not_a_column"] : [])].join(", ")));',
  "a column added for each item": 'parse(await client.from("plan_files").select(["id", ...KINDS.map((kind) => `${kind}_not_a_column`)].join(", ")));',
  "a column of a function's text": 'parse(await client.from("plan_files").select(textOf()));',
  "a column behind a cast": 'parse(await client.from("plan_files").select(("id, not_a_column") as "id"));',
  "an aliased column": 'parse(await client.from("plan_files").select("name:not_a_column"));',
  "a JSON path of a missing column": 'parse(await client.from("plan_files").select("kind:not_a_column->>kind"));',
  "a column of an embedded relation": 'parse(await client.from("plan_files").select("id, plan_sets!inner(id, not_a_column)"));',
  "a column of a relation named by its key": 'void (client.from("plan_files").select("id, set:plan_set_id(not_a_column)") as PromiseLike<unknown>);',
  "a relation that does not exist": 'parse(await client.from("plan_files").select("id, not_a_relation(id)"));',
  "a column returned by an insert": 'parse(await client.from("plan_sets").insert(row).select("id, not_a_column"));',
  "a column of a function's rows": 'parse(await client.rpc("read_takeoff_apply_items", args).select("id, not_a_column"));',
  "the list of another table": 'parse(await client.from("products").select(columnsOf<"plan_files">(["file_name"])));',
  "a list given to a parameter": 'void read("id, not_a_column");',
  "a list given to a property": 'void readWith({ columns: "id, not_a_column" });',
  "a list given to a property by its name": 'const columns = "id, not_a_column"; void readWith({ columns });',
  "a list given to a method": 'void reader.read("id, not_a_column");',
  "a list whose rows are cast": 'void (client.from("plan_files").select("id, not_a_column") as PromiseLike<{ data: Record<string, unknown>[] | null }>);',
  "a list that satisfies its table": 'parse("id, not_a_column" satisfies SelectList<"plan_files">);',
  "a list given to a type parameter": 'void readTyped("id, not_a_column");',
  ...Object.fromEntries([
    'eq("not_a_column.id", 1)', 'in("not_a_column", [])', 'is("not_a_column", null)', 'not("not_a_column", "is", null)',
    'filter("not_a_column", "eq", 1)', 'order("not_a_column")', 'in("plan_sets.not_a_column", [])', 'is("not_a_column->a", null)',
    'order("not_a_column", { referencedTable: "plan_sets" })', "match({ not_a_column: 1 })",
  ].map((filter) => [filter, `void client.from("plan_files").select("id, plan_sets!inner(id)").${filter};`])),
  "a filter on a request kept in a variable": 'const request = client.from("plan_files").select("id, set:plan_sets(id)"); void request.is("set.not_a_column", null);',
  "the columns of a conflict": 'void client.from("plan_sets").upsert(row, { onConflict: "id,not_a_column" });',
  "a filter behind a narrowed column": 'void client.from("plan_sets").select("id").not("description", "is", null).order("not_a_column");',
  "a list behind a narrowed column": 'parse(await client.from("plan_sets").update({}).not("description", "is", null).not("name", "is", null).select("id, not_a_column"));',
  "a relation named by its key, when a view shows its table": 'parse(await client.from("plan_sets").select(flag ? "id" : "id, project:project_id(id, plan_logical_id)"));',
  "a filter on a relation that is not selected": 'void client.from("plan_files").select("id").eq("plan_sets.id", "a");',
  "an order of a relation that is not selected": 'void client.from("plan_files").select("id").order("reference", { referencedTable: "products" });',
  "an order by a column of a relation": 'void client.from("plan_files").select("id, plan_sets(id)").order("plan_sets(not_a_column)");',
  "the columns of a conflict given by their name": 'const onConflict = "id,not_a_column"; void client.from("plan_sets").upsert(row, { onConflict });',
  "the columns of a conflict in a constant": 'const options = { onConflict: "not_a_column" }; void client.from("plan_sets").upsert(row, options);',
  "a client without its schema": 'void bare.from("plan_files").select("id");',
};
const UNREAD = {
  "a list known at run time": 'parse(await client.from("plan_files").select(anyText));',
  "a filter known at run time": 'void client.from("plan_files").select("id").in(anyText, []);',
  "a match known at run time": 'void client.from("plan_files").select("id").match(record);',
  "a match on a computed column": 'void client.from("plan_files").select("id").match({ [anyText]: "a" });',
  "a conflict known at run time": 'void client.from("plan_sets").upsert(row, { onConflict: anyText });',
  "options known at run time": 'void client.from("plan_sets").upsert(row, anyOptions);',
  "a relation known at run time": 'void client.from("plan_files").select("id").order("id", { referencedTable: anyText });',
  "a relation that a given list may hold": 'void ((columns: SelectList<"plan_files">) => client.from("plan_files").select(columns).eq("set.name", "a"));',
  "a run-time list given to a parameter": "void read(anyText);",
};
const ACCEPTED = {
  "a list, its relations and its aliases": 'parse(await client.from("plan_files").select("id, name:file_name, hash:metadata->>hash, *, set:plan_sets!inner(id, files:plan_files(count))").eq("set.id", "a").order("id", { referencedTable: "set.files" }));',
  "a relation named by its key": 'parse(await client.from("plan_files").select(flag ? "id, set:plan_set_id(id)" : "id"));',
  "a relation filtered by its name": 'void client.from("plan_files").select("id, set:plan_sets(id)").is("set", null);',
  "a relation named by its key, beside a view": 'parse(await client.from("plan_sets").select("id, project:project_id(id, reference)").eq("project.reference", "a").order("reference", { referencedTable: "project" }));',
  "a relation named by its constraint": 'parse(await client.from("plan_sets").select("id, project:plan_sets_project_id_fkey(id, reference)"));',
  "a relation filtered by its table's name": 'void client.from("plan_files").select("id, set:plan_sets(id)").eq("plan_sets.id", "a");',
  "an order by a column of a relation": 'void client.from("plan_files").select("id, set:plan_sets(name)").order("set(name)", { ascending: true });',
  "a relation given by its name": 'const referencedTable = "plan_sets"; void client.from("plan_files").select("id, plan_sets(name)").order("name", { referencedTable });',
  "options in a constant": 'const options = { referencedTable: "plan_sets", ascending: true }; void client.from("plan_files").select("id, plan_sets(name)").order("name", options);',
  "options without a relation": 'const options = { ascending: true }; void client.from("plan_files").select("id").order("id", options);',
  "a filter behind a narrowed column": 'void client.from("plan_sets").select("id").not("description", "is", null).order("name").is("name", null);',
  "a list of its table": 'parse(await client.from("plan_files").select(columnsOf<"plan_files">(["file_name"])));',
  "a list of the table a function returns": 'parse(await client.rpc("read_takeoff_apply_items", args).select(columnsOf<"takeoff_items">(["id"])));',
  "what is no query": 'void [1].filter(Boolean); void Array.from("not_a_column"); void view.select("not_a_column");',
};

const PRELUDE = `
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { columnsOf, selectColumns, type SelectList } from "@/lib/supabase/select-columns";
declare const client: SupabaseClient<Database>;
declare const bare: SupabaseClient;
declare const view: { select(id: string): void };
declare const flag: boolean;
declare const anyText: string;
declare const record: Record<string, string>;
declare const anyOptions: { onConflict?: string };
declare const row: Database["public"]["Tables"]["plan_sets"]["Insert"];
declare const args: Database["public"]["Functions"]["read_takeoff_apply_items"]["Args"];
declare function parse(value: unknown): void;
const GOOD = "id, file_name";
const SHARED = "id, not_a_column";
const KINDS = ["a", "b"] as const;
const textOf = () => "id" + ", not_a_column";
function read(columns: SelectList<"plan_files">) { return client.from("plan_files").select(columns); }
function readWith(query: { columns?: SelectList<"plan_files"> }) { return client.from("plan_files").select(query.columns!); }
const reader = { read(columns: SelectList<"plan_files">) { return client.from("plan_files").select(columns); } };
function readTyped<Columns extends SelectList<"plan_files">>(columns: Columns) { return client.from("plan_files").select(columns); }
`;

describe("the queries read against the schema", () => {
  const cases = [...Object.values(REFUSED), ...Object.values(UNREAD), ...Object.values(ACCEPTED)];
  const firstLine = PRELUDE.split("\n").length;
  let found: ReturnType<typeof readDatabaseQueries>["findings"] = [];
  const of = (code: string) => found.filter(({ line }) => line === firstLine + cases.indexOf(code));

  beforeAll(() => {
    const root = process.cwd();
    const probe = path.join(root, "src/lib/supabase/database-queries-probe.ts");
    const text = `${PRELUDE}${cases.map((code) => `export async function probe${cases.indexOf(code)}() { ${code} }`).join("\n")}\n`;
    const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile).config,
      { ...ts.sys, readDirectory: () => [] }, root, { noEmit: true, incremental: false });
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists, readFile } = host;
    host.fileExists = (file) => file === probe || fileExists(file);
    host.readFile = (file) => file === probe ? text : readFile(file);
    host.getSourceFile = (file, ...rest) => file === probe ? ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) : getSourceFile(file, ...rest);
    found = readDatabaseQueries(ts.createProgram([probe], options, host), [probe], path.join(root, "src/types/database.ts")).findings;
  }, 60_000);

  it.each(Object.entries(REFUSED))("refuses %s", (_name, code) => {
    expect(of(code)).not.toEqual([]);
    expect(of(code).every(({ unreadable }) => !unreadable)).toBe(true);
  });

  it.each(Object.entries(UNREAD))("says that it cannot read %s", (_name, code) => {
    expect(of(code)).toEqual([expect.objectContaining({ unreadable: true })]);
  });

  it.each(Object.entries(ACCEPTED))("accepts %s", (_name, code) => {
    expect(of(code)).toEqual([]);
  });

  it("names the relation of a column that does not exist", () => {
    expect(of(REFUSED["a relation named by its key, when a view shows its table"])).toEqual([
      expect.objectContaining({ message: "column 'plan_logical_id' does not exist on 'estimate_projects'" })]);
  });

  it("reports nothing outside the cases", () => {
    expect(found.filter(({ line }) => line < firstLine)).toEqual([]);
  });
});
