import fs from "node:fs";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

import lintBaselines from "../../config/lint-baselines.json";

// The convention rules of scripts/eslint/mergeone-rules.mjs replace sentences of AGENTS.md. A rule that
// no longer fires would bring the convention back to nobody's attention: these tests lint virtual sources
// with the repository's real configuration.
const eslint = new ESLint({ cwd: process.cwd() });

async function reported(code: string, filePath: string, rule: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((message) => message.ruleId === `mergeone/${rule}`).map((message) => message.message);
}

describe("convention lint rules", () => {
  it("refuses a snapshot assertion in a test", async () => {
    const code = 'import { expect, it } from "vitest";\nit("x", () => { expect({ a: 1 }).toMatchInlineSnapshot(); });\n';
    expect(await reported(code, "src/lib/probe.test.ts", "no-snapshot-assertion")).toHaveLength(1);
  }, 60_000);

  it.each([
    ["a promised timer", "export async function settle() { await new Promise((resolve) => setTimeout(resolve, 500)); }"],
    ["a promised timer with a block body", "export async function settle() { await new Promise<void>((done) => { window.setTimeout(done, 1_500); }); }"],
    ["a named sleep helper", "declare function pause(ms: number): Promise<void>;\nexport async function settle() { await pause(3_000); }"],
    ["Playwright's waitForTimeout", "export async function settle(page: { waitForTimeout(ms: number): Promise<void> }) { await page.waitForTimeout(250); }"],
  ])("refuses a fixed delay written as %s", async (_form, code) => {
    expect(await reported(code, "e2e/army/local/probe.e2e.ts", "no-fixed-delay")).toHaveLength(1);
  }, 60_000);

  it.each([
    ["the interval of a poll", "export async function until(ready: () => boolean) { while (!ready()) await new Promise((resolve) => setTimeout(resolve, 50)); }"],
    ["a task-queue flush", "export async function flush() { await new Promise((resolve) => setTimeout(resolve, 0)); }"],
    ["a deadline racing the awaited result", 'export const deadline = () => new Promise<string>((resolve) => setTimeout(() => resolve("late"), 2_000));'],
  ])("accepts %s", async (_form, code) => {
    expect(await reported(code, "src/lib/probe.test.ts", "no-fixed-delay")).toEqual([]);
  }, 60_000);

  it("names each legacy button and form class of a screen", async () => {
    const code = 'export const Probe = ({ on }: { on: boolean }) => <a className={`btn btn-primary ${on ? "form-input" : "rounded"}`}>x</a>;\n';
    const messages = await reported(code, "src/components/probe/Probe.tsx", "no-legacy-class");
    expect(messages.map((message) => /'([^']+)'/u.exec(message)?.[1])).toEqual(["btn", "btn-primary", "form-input"]);
  }, 60_000);

  it("refuses raw form elements in a screen and names the component to use", async () => {
    const code = "export const Probe = () => <form><button>ok</button><input /><input type=\"email\" /><select /><textarea /></form>;\n";
    const messages = await reported(code, "src/components/probe/Probe.tsx", "no-raw-primitive");
    expect(messages.map((message) => /^Use (.+) from/u.exec(message)?.[1])).toEqual([
      "Button or IconButton", "Input", "Input", "NativeSelect or Combobox", "Textarea",
    ]);
  }, 60_000);

  it("accepts the inputs that have no component, and raw elements inside the component library", async () => {
    const inputs = 'export const Probe = () => <p><input type="checkbox" /><input type="file" hidden /><input type="radio" /></p>;\n';
    expect(await reported(inputs, "src/components/probe/Probe.tsx", "no-raw-primitive")).toEqual([]);
    const library = "export const Button = () => <button>ok</button>;\n";
    expect(await reported(library, "src/components/ui/probe.tsx", "no-raw-primitive")).toEqual([]);
  }, 60_000);
});

describe("convention lint baselines", () => {
  const rules = Object.keys(lintBaselines).filter((rule) => rule.startsWith("mergeone/")) as Array<keyof typeof lintBaselines>;

  // An entry whose file complies must leave the list, otherwise the file could regress unseen.
  it.each(rules)("lists under %s only files that still break the rule", async (rule) => {
    const files: string[] = lintBaselines[rule];
    expect(files.filter((file) => !fs.existsSync(file))).toEqual([]);
    const baselineOff = new ESLint({
      cwd: process.cwd(),
      ruleFilter: ({ ruleId }) => ruleId === rule,
      overrideConfig: [{ files, rules: { [rule]: "error" } }],
    });
    const results = await baselineOff.lintFiles(files);
    const compliant = results
      .filter((result) => !result.messages.some((message) => message.ruleId === rule))
      .map((result) => result.filePath.slice(process.cwd().length + 1));
    expect(compliant).toEqual([]);
  }, 180_000);
});
