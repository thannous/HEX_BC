import { execFileSync } from "node:child_process";
import fs from "node:fs";

import { buildCalculationReference, CALCULATION_REFERENCE_PATH, ENGINE_BROKEN } from "./calculation-reference";
import { buildDocumentReference, DOCUMENT_REFERENCE_PATH } from "./document-reference";

/**
 * Records the engine 3 references that src/lib/estimates/engine-v3/reference.test.ts reads:
 *
 *   npm run engine:v3:reference -- --write [--force]
 *
 * An amount that moves is explained before the reference is recorded again, never absorbed by --force. Recording is
 * refused while production code differs from HEAD, so a reference always describes a committed engine.
 */
async function main(argv: string[]) {
  if (!argv.includes("--write") || argv.some((argument) => argument !== "--write" && argument !== "--force")) {
    throw new Error("Usage: npm run engine:v3:reference -- --write [--force]");
  }
  const paths = [CALCULATION_REFERENCE_PATH, DOCUMENT_REFERENCE_PATH];
  const existing = paths.filter((file) => fs.existsSync(file));
  if (existing.length > 0 && !argv.includes("--force")) throw new Error(`Already recorded: ${existing.join(", ")}.`);
  const changed = execFileSync("git", ["status", "--porcelain", "--", "src", ":!src/test", ":!src/**/*.test.ts", ":!src/**/*.test.tsx"], { encoding: "utf8" });
  if (changed.trim()) throw new Error(`Production code differs from HEAD:\n${changed}`);
  const { estimates, ...header } = buildCalculationReference();
  const broken = Object.entries(estimates).find(([, estimate]) => "refused" in estimate && estimate.refused.startsWith(ENGINE_BROKEN));
  if (broken) throw new Error(`${broken[0]}: ${JSON.stringify(broken[1])}`);
  // One estimate per line: a diff shows which ones moved.
  const rows = Object.entries(estimates).map(([label, estimate]) => `    ${JSON.stringify(label)}: ${JSON.stringify(estimate)}`);
  fs.writeFileSync(CALCULATION_REFERENCE_PATH,
    `${JSON.stringify(header, null, 2).slice(0, -2)},\n  "estimates": {\n${rows.join(",\n")}\n  }\n}\n`);
  // The cells of a row stay on one line.
  const documents = JSON.stringify(await buildDocumentReference(), null, 2).replace(/\{[^{}[\]]*\}/g, (row) => row.replace(/\n\s*/g, " "));
  fs.writeFileSync(DOCUMENT_REFERENCE_PATH, `${documents}\n`);
  for (const file of paths) console.log(`${file}: ${fs.statSync(file).size} bytes`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
