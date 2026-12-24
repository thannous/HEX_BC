import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, expect } from "vitest";

import criticalCoverageTests from "../../config/critical-coverage-tests.json";

// A pull request runs the Node tests that import what it changes. A test that opens a file of the repository instead
// is not among them: the pull request is green, then main is red. This setup notes what each test file opens or lists
// and fails it unless config/repository-tests.json says when to run it. A new test always runs on the pull request
// that adds it, so it is refused there. What a process or a worker started by the test loads is not seen:
// list such a test by hand.
const root = process.cwd();
// Read, not imported: the journey selection would take a new entry of this list for a change of what CI runs.
const repositoryTests = JSON.parse(fs.readFileSync(path.join(root, "config/repository-tests.json"), "utf8")) as {
  always: string[]; whenChanged: Record<string, string[]>; unaffected: Record<string, string>;
};
const testFile = path.relative(root, expect.getState().testPath ?? "").split(path.sep).join("/");
const GUARDED = /^(?:src|e2e|supabase|public)(?:\/|$)|^openapi\.json$/u;
const missed = new Set<string>();

// Integration tests run in full with the database CI; the critical ones in their own step.
const runElsewhere = testFile.endsWith(".integration.test.ts") || criticalCoverageTests.includes(testFile);
const decided = runElsewhere || repositoryTests.always.includes(testFile) || testFile in repositoryTests.unaffected;

function note(target: unknown) {
  const name = target instanceof URL ? fileURLToPath(target) : String(target);
  const file = path.relative(root, path.resolve(name)).split(path.sep).join("/");
  // A fixture changes with the test that owns it, and Vitest itself looks for the snapshots of every test; a .mjs of
  // src runs every Node test (scripts/ci-vitest-plan.mjs).
  if (!GUARDED.test(file) || /(?:^|\/)(?:fixtures|__snapshots__)(?:\/|$)|^src\/.+\.mjs$/u.test(file)) return;
  const listed = Object.entries(repositoryTests.whenChanged)
    .some(([prefix, tests]) => `${file}/`.startsWith(prefix) && tests.includes(testFile));
  if (!listed) missed.add(file);
}

function watch<Name extends string>(module: Record<Name, unknown>, names: Name[], before: (...args: unknown[]) => void) {
  for (const name of names) {
    const original = module[name] as (...args: unknown[]) => unknown;
    const watched = function (this: unknown, ...args: unknown[]) {
      before(...args);
      return Reflect.apply(original, this, args);
    };
    module[name] = Object.defineProperties(watched, Object.getOwnPropertyDescriptors(original));
  }
}

if (!decided) {
  watch(fs, ["copyFile", "copyFileSync", "cp", "cpSync", "createReadStream", "existsSync", "open", "openSync", "opendirSync",
    "readFile", "readFileSync", "readdir", "readdirSync", "stat", "statSync"], note);
  watch(fs.promises, ["copyFile", "cp", "open", "opendir", "readFile", "readdir", "stat"], note);
  watch(childProcess, ["execFileSync", "spawnSync"], (command, args, options) => {
    const cwd = path.resolve(String((options as { cwd?: string | URL } | undefined)?.cwd ?? root));
    if (command === "git" && Array.isArray(args) && args.includes("ls-files") && cwd === root) missed.add("git ls-files");
  });
  syncBuiltinESMExports();

  afterAll(() => {
    if (missed.size === 0) return;
    const files = [...missed].sort();
    throw new Error(
      `${testFile} reads ${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""} from disk: ` +
        "a pull request that changes them would not run it, and main would turn red. Add it to config/repository-tests.json: " +
        "\"always\" when it reads the whole tree, \"whenChanged\" for one folder, \"unaffected\" with the reason when their content cannot change its result.",
    );
  });
}
