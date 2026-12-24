import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

// src/test/vitest.repository-reads.ts is what keeps config/repository-tests.json complete. If it stopped seeing a
// read, nothing else would tell: these probes run it for real, in a small project that borrows the configuration.
const root = process.cwd();
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function runProbes(probes: Record<string, string>) {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "repository-reads-")));
  directories.push(project);
  for (const name of ["config", "node_modules", "scripts", "tsconfig.json", "package.json"]) fs.symlinkSync(path.join(root, name), path.join(project, name));
  fs.mkdirSync(path.join(project, "src/test/fixtures"), { recursive: true });
  for (const name of ["vitest.wait.ts", "vitest.repository-reads.ts"]) fs.symlinkSync(path.join(root, "src/test", name), path.join(project, "src/test", name));
  fs.copyFileSync(path.join(root, "vitest.config.ts"), path.join(project, "vitest.config.ts"));
  fs.writeFileSync(path.join(project, "src/imported.ts"), "export const value = 1;\n");
  fs.writeFileSync(path.join(project, "src/test/fixtures/data.json"), "{}");
  fs.mkdirSync(path.join(project, "e2e"));
  for (const file of ["src/command.mjs", "e2e/journey.mjs"]) fs.writeFileSync(path.join(project, file), "export {};\n");
  for (const [name, body] of Object.entries(probes)) {
    fs.writeFileSync(path.join(project, `src/test/${name}.test.ts`), `import { expect, it } from "vitest";\n${body}\n`);
  }
  spawnSync("git", ["init", "-q"], { cwd: project });
  const report = path.join(project, "report.json");
  const result = spawnSync(process.execPath, [
    path.join(root, "node_modules/vitest/vitest.mjs"), "run", "--project=node", "--maxWorkers=2", "--reporter=json", `--outputFile=${report}`,
  ], { cwd: project, encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME } });
  if (!fs.existsSync(report)) throw new Error(result.stderr || result.stdout);
  const { testResults } = JSON.parse(fs.readFileSync(report, "utf8")) as { testResults: { name: string; status: string; message: string }[] };
  return Object.fromEntries(testResults.map(({ name, status, message }) => [path.basename(name, ".test.ts"), { status, message }]));
}

it("refuses a test that opens or lists the sources without being listed for them", () => {
  const passes = 'it("passes", () => { expect(true).toBe(true); });';
  const results = runProbes({
    imports: `import { value } from "../imported";\nit("reads what it imports", () => { expect(value).toBe(1); });`,
    fixture: `import { readFileSync } from "node:fs";\nit("reads a fixture", () => { expect(readFileSync("src/test/fixtures/data.json", "utf8")).toBe("{}"); });`,
    // Only the .mjs of src run every Node test when they change.
    command: `import { readFileSync } from "node:fs";\nreadFileSync("src/command.mjs", "utf8");\n${passes}`,
    journey: `import { readFileSync } from "node:fs";\nreadFileSync("e2e/journey.mjs", "utf8");\n${passes}`,
    // Read while the module loads, by a named import: the watch is in place before the test file is evaluated.
    sync: `import { readFileSync } from "node:fs";\nreadFileSync("src/imported.ts", "utf8");\n${passes}`,
    promise: `import { readdir } from "node:fs/promises";\nit("lists", async () => { expect(await readdir("src")).toContain("imported.ts"); });`,
    copy: `import { copyFileSync } from "node:fs";\ncopyFileSync("src/imported.ts", "copied.ts");\n${passes}`,
    exists: `import { existsSync } from "node:fs";\nit("checks", () => { expect(existsSync("src/imported.ts")).toBe(true); });`,
    stat: `import { stat } from "node:fs/promises";\nit("checks", async () => { expect((await stat("src")).isDirectory()).toBe(true); });`,
    git: `import { spawnSync } from "node:child_process";\nspawnSync("git", ["ls-files"], { cwd: process.cwd() });\n${passes}`,
    // A listed test, by its name.
    "ci-main-proof": `import { readdirSync } from "node:fs";\nreaddirSync("src");\n${passes}`,
  });
  expect(Object.fromEntries(Object.entries(results).map(([name, { status }]) => [name, status]))).toEqual({
    imports: "passed", fixture: "passed", command: "passed", "ci-main-proof": "passed", journey: "failed", sync: "failed", promise: "failed",
    copy: "failed", exists: "failed", stat: "failed", git: "failed",
  });
  // Refused by the watch, not by a mistake in the probe.
  for (const [name, { status, message }] of Object.entries(results)) if (status === "failed") expect(message, name).toContain(" from disk: ");
  expect(results.sync.message).toContain("src/test/sync.test.ts reads src/imported.ts from disk");
  expect(results.sync.message).toContain("config/repository-tests.json");
});
