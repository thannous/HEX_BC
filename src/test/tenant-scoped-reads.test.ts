import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Row policies show a member of several companies the rows of each (#620): a read that names neither its company nor
 * a parent record mixes them. This reads the source for `.from("<table with tenant_id>").select(...)` and asks that
 * the same chain filter on an identifier: tenant_id, id, or any column in « _id ». Inserts and `.match(scope)` are
 * left out, and a table named through a constant is not seen.
 */

const SOURCE = path.resolve(process.cwd(), "src");
const NOT_PRODUCT = /\.test\.|\.test-|^test\/|^types\//;
const IDENTIFIER_COLUMN = /^["'`](?:[\w.]*[._])?id["'`]/;

/** Reads that need no such filter, as « file: table ». An entry whose read is gone fails the test: remove it. */
const ALLOWED = [
  // One secret token, unique across companies; the visitor has no account.
  "app/portal/[token]/expired/load-issuer-contact.ts: portal_tokens",
  "lib/estimates/portal-offer.ts: portal_tokens",
  // Asks for no row: checks that the columns exist.
  "lib/ai/chatgpt-takeoff.ts: takeoff_jobs",
  // The local helper `scoped` adds the company, the affaire and the item.
  "lib/takeoff/item-table-server.ts: takeoff_item_review_events",
  "lib/takeoff/item-table-server.ts: takeoff_item_vertical_part_events",
  // The alert on e-mails given up asks whether one still waits, in any company, and shows nothing of it.
  "lib/estimates/assembly-review-email.ts: estimate_assemblies",
  "lib/takeoff/completion-email.ts: takeoff_completion_notifications",
  // The recovery worker serves every company.
  "lib/workflows/intake-launch-recovery.ts: affaire_intake_uploads",
];

function parse(file: string, text: string) {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

function tenantTables() {
  const source = parse("generated.ts", readFileSync(path.join(SOURCE, "types/database.generated.ts"), "utf8"));
  const tables = new Set<string>();
  const property = (type: ts.TypeNode | undefined, name: string) =>
    type && ts.isTypeLiteralNode(type)
      ? type.members.filter(ts.isPropertySignature).find((member) => member.name.getText(source).replaceAll('"', "") === name)?.type
      : undefined;
  (function visit(node: ts.Node) {
    if (ts.isPropertySignature(node) && node.name.getText(source) === "Tables" && node.type && ts.isTypeLiteralNode(node.type)) {
      for (const table of node.type.members.filter(ts.isPropertySignature)) {
        if (property(property(table.type, "Row"), "tenant_id")) tables.add(table.name.getText(source).replaceAll('"', ""));
      }
    }
    ts.forEachChild(node, visit);
  })(source);
  return tables;
}

function unscopedReads(file: string, text: string, tables: ReadonlySet<string>) {
  const source = parse(file, text);
  const found: string[] = [];
  (function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "from") {
      const [table] = node.arguments;
      if (table && ts.isStringLiteral(table) && tables.has(table.text)) {
        const calls: Array<{ method: string; argument: string }> = [];
        let call: ts.CallExpression = node;
        while (ts.isPropertyAccessExpression(call.parent) && ts.isCallExpression(call.parent.parent) && call.parent.parent.expression === call.parent) {
          const next = call.parent.parent;
          calls.push({ method: call.parent.name.text, argument: next.arguments[0]?.getText(source) ?? "" });
          call = next;
        }
        const scoped = calls.some(({ method, argument }) =>
          method === "match" || (["eq", "in"].includes(method) && IDENTIFIER_COLUMN.test(argument)));
        if (calls[0]?.method === "select" && !scoped) found.push(`${file}: ${table.text}`);
      }
    }
    ts.forEachChild(node, visit);
  })(source);
  return found;
}

describe("reads of company data", () => {
  const tables = tenantTables();

  // Parses every source file that reads a table: seconds on a busy machine.
  it("names a company or a record in every read", { timeout: 60_000 }, () => {
    const found = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
      .map((file) => file.split(path.sep).join("/"))
      .filter((file) => /\.tsx?$/.test(file) && !NOT_PRODUCT.test(file))
      .flatMap((file) => {
        const text = readFileSync(path.join(SOURCE, file), "utf8");
        return text.includes(".from(") ? unscopedReads(file, text, tables) : [];
      });

    expect([...new Set(found)].sort()).toEqual([...ALLOWED].sort());
  });

  it.each([
    ['db.from("suppliers").select("id, name").ilike("name", token).limit(5)', ["a.ts: suppliers"]],
    ['db.from("suppliers").select("id").eq("tenant_id", tenantId).ilike("name", token)', []],
    ['db.from("plan_files").select("id").eq("plan_sets.project_id", projectId)', []],
    ['db.from("suppliers").insert(payload).select("id").single()', []],
    ['db.from("suppliers").select("id").match(scope)', []],
  ])("reads %s", (code, expected) => {
    expect(unscopedReads("a.ts", code, tables)).toEqual(expected);
  });
});
