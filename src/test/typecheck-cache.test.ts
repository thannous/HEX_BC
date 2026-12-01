import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, it } from "vitest";

it("reuses a verified typecheck through a documentation edit and rejects changed types", () => {
  const scratch = resolve(".next/cache");
  mkdirSync(scratch, { recursive: true });
  const root = realpathSync(mkdtempSync(join(scratch, "typecheck-receipt-")));
  try {
    mkdirSync(join(root, "scripts"));
    copyFileSync("scripts/typecheck.mjs", join(root, "scripts/typecheck.mjs"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(root, "package-lock.json"), "{}");
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: { module: "NodeNext", strict: true }, files: ["index.ts"],
    }));
    writeFileSync(join(root, "index.ts"), 'import { answer } from "./dependency.js";\nexport const actual: string = answer;\n');
    const dependency = join(root, "dependency.ts");
    writeFileSync(dependency, 'export const answer = "valid";\n');
    const manifest = createRequire(import.meta.url).resolve("typescript-native/package.json");
    const tsc = join(dirname(manifest), "lib", "tsc.js");
    const helper = pathToFileURL(resolve("scripts/typecheck-cache.mjs")).href;
    const command = [
      `import { typecheckWithCache } from ${JSON.stringify(helper)};`,
      `const result = await typecheckWithCache({ ...${JSON.stringify({ manifest, tsc })}, env: process.env });`,
      "process.exit(result ?? 2);",
    ].join("\n");
    const run = () => spawnSync(process.execPath, ["--input-type=module", "-e", command], { cwd: root, encoding: "utf8" });

    const first = run();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const receipt = join(root, ".next/cache/typecheck/verified-inputs.json");
    const verified = readFileSync(receipt, "utf8");

    writeFileSync(join(root, "README.md"), "# Documentation only\n");
    const repetition = run();
    expect(repetition.status, repetition.stdout + repetition.stderr).toBe(0);
    expect(repetition.stdout).toContain("Typecheck reused for identical compiler inputs");

    writeFileSync(dependency, "export const answer = 42;\n");
    const changed = run();
    expect(changed.status, changed.stdout + changed.stderr).toBe(1);
    expect(changed.stdout).toContain("TS2322");
    expect(readFileSync(receipt, "utf8")).toBe(verified);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
