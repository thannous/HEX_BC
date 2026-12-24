import { createHash } from "node:crypto";
import fs from "node:fs";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// The convention rules of scripts/eslint/mergeone-rules.mjs replace sentences of AGENTS.md. A rule that
// no longer fires would bring the convention back to nobody's attention: these tests lint virtual sources
// with the repository's real configuration.
const eslint = new ESLint({ cwd: process.cwd() });

async function reported(code: string, filePath: string, rule: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((message) => message.ruleId === `mergeone/${rule}`).map((message) => message.message);
}

describe("convention lint rules", () => {
  it("keeps the estimate plan independent of the server at runtime", async () => {
    const source = [
      'import { save } from "@/lib/estimates/server";',
      'export * from "./server-context";',
      'export { read } from "./copy-items-server.js";',
      'const dynamic = import("./server");',
      'const privileged = require("@/lib/supabase/service-role");',
      'import type { Row } from "./version-read-server";',
      'export { type Data } from "./server";',
      'import { plan } from "./price-reuse-plan";',
    ].join("\n");
    const rule = "no-plan-server-import";
    expect(await reported(source, "src/lib/estimates/probe-plan.ts", rule)).toHaveLength(5);
    expect(await reported(source, "src/lib/estimates/probe-server.ts", rule)).toEqual([]);
  });

  it("directs new disclosures to the shared component", async () => {
    const code = "export const Probe = () => <details><summary>Voir</summary></details>;";
    expect(await reported(code, "src/components/probe/Probe.tsx", "no-raw-disclosure"))
      .toEqual([expect.stringContaining("Use Disclosure")]);
  });
  // ESLint reuses a cached result while this identity is unchanged: it must follow the code of the rules.
  it("names the plugin by a digest of its rules in the configuration ESLint caches on", async () => {
    const digest = createHash("sha256").update(fs.readFileSync("scripts/eslint/mergeone-rules.mjs")).digest("hex").slice(0, 16);
    // The cache keys on the serialized configuration, where a plugin is its namespace, name and version.
    const serialized = JSON.parse(JSON.stringify(await eslint.calculateConfigForFile("src/lib/probe.test.ts")));
    expect(serialized.plugins).toContain(`mergeone:mergeone@${digest}`);
  });

  describe("the text of an error thrown by a server action", () => {
    const rule = "no-server-action-error-text";
    const ACTION = 'import { confirm } from "@/app/dashboard/affaires/_actions/import-flow";';
    const HELPER = 'import { accepted } from "@/lib/http/action-refusal"; import { userErrorMessage } from "@/lib/http/user-error-message";';
    const lint = (...lines: string[]) => reported(lines.join("\n"), "src/components/probe/Probe.tsx", rule);
    const shown = 'error instanceof Error ? error.message : "Erreur."';

    it.each([
      ["a catch around the call", [ACTION, `export async function run() { try { await confirm({}); } catch (error) { show(${shown}); } }`]],
      ["the catch of the call's promise", [ACTION, `export const run = () => confirm({}).then(show).catch((error) => show(${shown}));`]],
      ["the second function of then", [ACTION, `export const run = () => confirm({}).then(show, (error) => show(${shown}));`]],
      ["a cast", [ACTION, "export async function run() { try { await confirm({}); } catch (error) { show((error as Error).message); } }"]],
      ["a call nested in the try", [ACTION, `export async function run() { try { start(async () => show(await confirm({}))); } catch (error) { show(${shown}); } }`]],
      ["an action outside an _actions folder", ['import { readPriceGapBatchAction } from "@/lib/estimates/price-gap-actions";',
        `export async function run() { try { await readPriceGapBatchAction({}); } catch (error) { show(${shown}); } }`]],
    ])("is refused in %s", async (_name, lines) => {
      expect(await lint(...lines)).toEqual([expect.stringContaining("userErrorMessage")]);
    });

    it.each([
      ["userErrorMessage", [ACTION, HELPER,
        'export async function run() { try { accepted(await confirm({})); } catch (error) { show(userErrorMessage(error, "Erreur.")); } }']],
      ["a fetch, in a file that also calls an action", [ACTION,
        `export async function run() { await confirm({}); try { await fetch("/api/probe"); } catch (error) { show(${shown}); } }`]],
      ["a fetch, in a file without any action", [`export async function run() { try { await fetch("/api/probe"); } catch (error) { show(${shown}); } }`]],
      ["an action whose own catch comes first", [ACTION,
        `export async function run() { try { try { await confirm({}); } catch { retry(); } await fetch("/api/probe"); } catch (error) { show(${shown}); } }`]],
      ["the text of a class of ours", [ACTION, 'import { TakeoffActionError } from "@/lib/takeoff/action-result";',
        'export async function run() { try { await confirm({}); } catch (error) { show(error instanceof TakeoffActionError ? error.message : "Erreur."); } }']],
      ["a type imported from an action module", ['import type { confirm } from "@/app/dashboard/affaires/_actions/import-flow";',
        `export async function run(confirm: () => Promise<void>) { try { await confirm(); } catch (error) { show(${shown}); } }`]],
    ])("is left alone for %s", async (_name, lines) => {
      expect(await lint(...lines)).toEqual([]);
    });
  });

  describe("the arguments of a database call", () => {
    const lint = (code: string, path = "src/lib/probe/server.ts") => reported(code, path, "no-unchecked-query-argument");

    it.each([
      ["the table", 'supabase.from("products" as never)'],
      ["the function", 'supabase.rpc("read_role_policy" as never)'],
      ["the arguments of a function", 'supabase.rpc("read_role_policy", { p_tenant_id: tenantId } as never)'],
      ["one argument of a function", 'supabase.rpc("read_role_policy", { p_tenant_id: tenantId as never })'],
      ["the client", '(supabase as never).from("products")'],
      ["the builder", '(supabase.from("products") as any).select("id")'],
      ["the columns", 'supabase.from("products").select("id" as never)'],
      ["columns joined first", 'supabase.from("products").select(["id"].join(", ") as never)'],
      ["an inserted row", 'supabase.from("products").insert({ reference } as never)'],
      ["one column of a row", 'supabase.from("products").insert([{ reference: reference as never }])'],
      ["an update", 'supabase.from("products").update(patch as never)'],
      ["an upsert", 'supabase.from("products").upsert(row as any)'],
      ...["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is", "in", "contains", "containedBy", "overlaps",
        "likeAnyOf", "likeAllOf", "ilikeAnyOf", "ilikeAllOf", "regexMatch", "regexIMatch", "textSearch", "notIn", "isDistinct",
        "rangeGt", "rangeGte", "rangeLt", "rangeLte", "rangeAdjacent"].flatMap((name) => [
        [`the column of ${name}`, `query.${name}("id" as never, value)`], [`the value of ${name}`, `query.${name}("id", value as never)`]]),
      ["a match", "query.match({ id } as never)"],
      ["a negated filter", 'query.not("id" as never, "is", null)'],
      ["an or filter", "query.or(condition as never)"],
      ["a raw filter", 'query.filter("id", "eq", value as never)'],
      ["an order", 'query.order("id" as never, { ascending: true })'],
      ["a limit", "query.limit(count as never)"],
      ["a range", "query.range(from, to as never)"],
      ["a cast through unknown", 'query.eq("id", value as unknown as never)'],
      ["the schema", 'supabase.schema("private" as never)'],
      ["a list of any type", 'query.in("id", ids as never[])'],
      ["a list of any type, read only", 'query.in("id", ids as readonly any[])'],
      ["an update of a builder that a function returns", 'table().update(patch as never)'],
      ["an insert into a builder kept in a property", 'input.table.insert(row as never)'],
      ["a filter of a client kept in a property", 'input.query.in("id", ids as never)'],
      ["a filter further in the chain", 'supabase.from("products").select("id").filter("id", "eq", value as never)'],
    ])("are refused when a cast hides %s", async (_name, call) => {
      expect(await lint(`export const run = () => ${call};`)).toEqual([expect.stringContaining("Do not cast an argument of a database call")]);
    });

    it("are refused behind a function of the file that returns the query", async () => {
      expect(await lint('const rows = () => client.from("products").select("id");\nexport const run = () => rows().in("id", ids as never);')).toHaveLength(1);
      expect(await lint('function rows() { const from = 1; return client.from("products"); }\nexport const run = () => rows().select("id" as never);')).toHaveLength(1);
    });

    it("reports each cast of a chain once", async () => {
      expect(await lint('export const run = () => supabase.from("a" as never).select("id" as never).eq("id" as never, id as never);')).toHaveLength(4);
    });

    it("accept a named type, and code that is no argument of theirs", async () => {
      expect(await lint([
        'export const row = supabase.from("products").insert(payload as Insert).select(COLUMNS).eq("status", status as Status);',
        "export const kept = rows.filter((row) => accepts(row as never));",
        "export const other = accepts(value as never);",
        "export const copied = [Array.from(rows as never), Buffer.from(bytes as never), Readable.from(parts as never)];",
        'export const digest = createHash("sha256").update(bytes as never).digest("hex");',
        "export const running = this.hash.update(bytes as never);",
        "export const same = Object.is(left, right as never);",
        "export const built = build(value as never).filter(Boolean);",
        "export const found = text.match(pattern as never);",
        "export const either = z.string().or(schema as never);",
      ].join("\n"))).toEqual([]);
    });

    it("are free in a test, whose fakes are no client", async () => {
      expect(await lint('supabase.from("products" as never);', "src/lib/probe/server.test.ts")).toEqual([]);
    });
  });

  describe("a client of the database", () => {
    const lint = (...lines: string[]) => reported(lines.join("\n"), "src/lib/probe/server.ts", "no-untyped-database-client");

    it.each([
      ["by its name", 'import type { SupabaseClient } from "@supabase/supabase-js";', "SupabaseClient"],
      ["under another name", 'import { type SupabaseClient as Client } from "@supabase/supabase-js";', "Client"],
      ["inside another type", 'import type { SupabaseClient } from "@supabase/supabase-js";', 'Pick<SupabaseClient, "auth">'],
    ])("is refused without its schema, %s", async (_name, line, type) => {
      expect(await lint(line, `export function read(client: ${type}) { return client; }`)).toEqual([expect.stringContaining("SupabaseClient<Database>")]);
    });

    it("is accepted with its schema, or when the type is one of ours", async () => {
      expect(await lint('import type { SupabaseClient } from "@supabase/supabase-js";', 'import type { Database } from "@/types/database";',
        "export function read(client: SupabaseClient<Database>) { return client; }")).toEqual([]);
      expect(await lint("type SupabaseClient = { rows: string[] };", "export function read(client: SupabaseClient) { return client; }")).toEqual([]);
    });
  });

  it("refuses a snapshot assertion in a test", async () => {
    const code = 'import { expect, it } from "vitest";\nit("x", () => { expect({ a: 1 }).toMatchInlineSnapshot(); });\n';
    expect(await reported(code, "src/lib/probe.test.ts", "no-snapshot-assertion")).toHaveLength(1);
  });

  it("rejects copied layout and colour values in journey assertions", async () => {
    const assertions = [
      'expect(button).toHaveCSS("font-size", "14px");',
      'expect(button).not.toHaveCSS("background-color", "rgb(0, 0, 0)");',
      'expect(getComputedStyle(button).color).toBe("#112233");',
      'expect(box!.width).toBeGreaterThan(280);',
      'expect(box?.left).toBeCloseTo(-12, 1);',
      'expect(box.height >= 44).toBe(true);',
      'expect.poll(() => browser.evaluate(() => document.body.clientWidth)).toEqual(900);',
    ];
    const rule = "no-literal-layout-assertion";
    const code = assertions.join("\n");
    expect(await reported(code, "e2e/army/local/probe.e2e.ts", rule)).toHaveLength(assertions.length);
    expect(await reported(code, "src/lib/probe.test.ts", rule)).toEqual([]);
  });

  it("allows relative geometry, actions, measured breakpoints, visibility and performance budgets", async () => {
    const code = [
      "expect(box.width).toBeGreaterThan(0);",
      "expect(box.left >= 0 && box.right <= innerWidth).toBe(true);",
      "expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth + 1);",
      "expect(Math.abs(box.left - rail.right)).toBeLessThan(2);",
      "browser.click({ x: box.left + 12, y: box.top + 16 });",
      "browser.setViewport({ width: threshold - 1, height: 900 });",
      "expect(point.x).toBeCloseTo(0.5, 2);",
      'expect(button).toHaveCSS("display", "none");',
      'expect(button).toHaveCSS("width", measuredWidth);',
      'expect(row.label).toBe("16px");',
      "expect(sample.duration).toBeLessThan(250);",
    ].join("\n");
    expect(await reported(code, "e2e/army/performance/probe.e2e.ts", "no-literal-layout-assertion")).toEqual([]);
  });

  it.each([
    ["a promised timer", "export async function settle() { await new Promise((resolve) => setTimeout(resolve, 500)); }"],
    ["a promised timer with a block body", "export async function settle() { await new Promise<void>((done) => { window.setTimeout(done, 1_500); }); }"],
    ["a named sleep helper", "declare function pause(ms: number): Promise<void>;\nexport async function settle() { await pause(3_000); }"],
    ["Playwright's waitForTimeout", "export async function settle(page: { waitForTimeout(ms: number): Promise<void> }) { await page.waitForTimeout(250); }"],
    ["Node's promise timer", 'import { setTimeout as wait } from "node:timers/promises";\nexport async function settle() { await wait(1_000); }'],
    ["the promise timer of a namespace", 'import * as timers from "node:timers/promises";\nexport async function settle() { await timers.setTimeout(1_000); }'],
    ["a loop that only counts its turns", "declare function sleep(ms: number): Promise<void>;\nexport async function settle() { for (let turn = 0; turn < 5; turn += 1) await sleep(1_000); }"],
    ["a counted loop whose only exit belongs to a callback", "declare function sleep(ms: number): Promise<void>;\nexport async function settle(items: string[]) { for (const item of items) { items.filter((other) => { return other !== item; }); await sleep(1_000); } }"],
  ])("refuses a fixed delay written as %s", async (_form, code) => {
    expect(await reported(code, "e2e/army/local/probe.e2e.ts", "no-fixed-delay")).toHaveLength(1);
  });

  it.each([
    ["the interval of a poll", "export async function until(ready: () => boolean) { while (!ready()) await new Promise((resolve) => setTimeout(resolve, 50)); }"],
    ["a counted poll that stops on its condition", "declare function sleep(ms: number): Promise<void>;\nexport async function until(ready: () => boolean) { for (let turn = 0; turn < 200 && !ready(); turn += 1) await sleep(20); }"],
    ["a counted retry that leaves on success", "declare function sleep(ms: number): Promise<void>;\nexport async function retry(attempt: () => Promise<boolean>) { for (let turn = 0; turn < 5; turn += 1) { if (await attempt()) return; await sleep(250); } }"],
    ["a task-queue flush", "export async function flush() { await new Promise((resolve) => setTimeout(resolve, 0)); }"],
    ["a deadline racing the awaited result", 'export const deadline = () => new Promise<string>((resolve) => setTimeout(() => resolve("late"), 2_000));'],
  ])("accepts %s", async (_form, code) => {
    expect(await reported(code, "src/lib/probe.test.ts", "no-fixed-delay")).toEqual([]);
  });

  it("names each legacy button and form class of a screen", async () => {
    const code = 'export const Probe = ({ on }: { on: boolean }) => <a className={`btn btn-primary ${on ? "form-input" : "rounded"}`}>x</a>;\n';
    const messages = await reported(code, "src/components/probe/Probe.tsx", "no-legacy-class");
    expect(messages.map((message) => /'([^']+)'/u.exec(message)?.[1])).toEqual(["btn", "btn-primary", "form-input"]);
  });

  it("refuses raw form elements in a screen and names the component to use", async () => {
    const code = "export const Probe = () => <form><button>ok</button><input /><input type=\"email\" /><select /><textarea /></form>;\n";
    const messages = await reported(code, "src/components/probe/Probe.tsx", "no-raw-primitive");
    expect(messages.map((message) => /^Use (.+) from/u.exec(message)?.[1])).toEqual([
      "Button or IconButton", "Input", "Input", "NativeSelect or Combobox", "Textarea",
    ]);
  });

  it("accepts the inputs that have no component, and raw elements inside the component library", async () => {
    const inputs = 'export const Probe = () => <p><input type="checkbox" /><input type="file" hidden /><input type="radio" /></p>;\n';
    expect(await reported(inputs, "src/components/probe/Probe.tsx", "no-raw-primitive")).toEqual([]);
    const library = "export const Button = () => <button>ok</button>;\n";
    expect(await reported(library, "src/components/ui/probe.tsx", "no-raw-primitive")).toEqual([]);
  });
});

// A file that predates a rule keeps its count in config/lint-baselines.json. The count is exact: the
// lint of every push, not a separate inventory, refuses one more place and asks to lower it at one fewer.
describe("convention lint baselines", () => {
  const file = "src/components/probe/Probe.tsx";
  const screen = (buttons: number) => `export const Probe = () => <p>${"<button>ok</button>".repeat(buttons)}</p>;\n`;
  const withBaseline = new ESLint({
    cwd: process.cwd(),
    overrideConfig: [{ files: [file], rules: { "mergeone/no-raw-primitive": ["error", { baseline: { [file]: 2 } }] } }],
  });
  const messageIds = async (buttons: number) => {
    const [result] = await withBaseline.lintText(screen(buttons), { filePath: file });
    return result.messages.filter((message) => message.ruleId === "mergeone/no-raw-primitive").map((message) => message.messageId);
  };

  it("stays silent on a file at exactly its count", async () => {
    expect(await messageIds(2)).toEqual([]);
  });

  it("reports every place of a file that breaks the rule once more than its count", async () => {
    // The summary sits on the first line, ahead of the places it counts.
    expect(await messageIds(3)).toEqual(["grown", "primitive", "primitive", "primitive"]);
  });

  it("asks to lower the count of a file that breaks the rule less often", async () => {
    const [result] = await withBaseline.lintText(screen(1), { filePath: file });
    expect(result.messages.map((message) => message.message)).toEqual([expect.stringContaining("Lower its entry to 1.")]);
    expect(await messageIds(0)).toEqual(["shrunk"]);
  });
});
