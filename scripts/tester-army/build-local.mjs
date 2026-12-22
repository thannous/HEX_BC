// Production build recipe extracted from the qualified local campaign helper.
// Outputs remain ignored; no database, server or browser is started here.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { readFile, writeFile, copyFile, readdir, realpath, readlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { withNextBuildHeap } from "../next-build-env.mjs";
import { assertRecipeHost, buildCommands, buildSourceEvidence, loopbackOrigin, newEvidenceDirectory, prepareArmyTypeScriptConfig, redactOutput, relativePath, repositoryRoot as root, requireValue, sha256 } from "./local-recipe-common.mjs";

/** Entries of the dist directory that are not runtime inputs: the output closure and a prebuilt artifact leave them out. */
export const IGNORED_OUTPUT_ENTRIES = Object.freeze(["cache", "dev", "diagnostics", "types", "trace", "trace-build"]);

const ARMY_DIST = ".build/tester-army/next";

/** Turbopack gives external packages a hashed alias. Derive its only allowed target locally, from the lockfile. */
export function externalPackageLink(project, outputFile, distDir = ARMY_DIST) {
  const modules = path.join(project, distDir, "node_modules");
  const alias = path.relative(modules, outputFile).split(path.sep).join("/");
  const name = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)-[a-f0-9]{16}$/u.exec(alias)?.[1];
  requireValue(name, "Unexpected symbolic link in the Army build.");
  const location = `node_modules/${name}`;
  const lock = JSON.parse(readFileSync(path.join(project, "package-lock.json"), "utf8"));
  const target = path.join(realpathSync(project), location);
  const lockedVersion = lock.packages?.[location]?.version;
  requireValue(typeof lockedVersion === "string" && realpathSync(target) === target && statSync(target).isDirectory(),
    "An Army build alias must resolve to its installed locked package.");
  const manifest = path.join(target, "package.json");
  requireValue(realpathSync(manifest) === manifest, "An Army build package manifest must not be redirected.");
  const installed = JSON.parse(readFileSync(manifest, "utf8"));
  requireValue(installed.version === lockedVersion, "The installed Army build package version differs from the lockfile.");
  return path.relative(path.dirname(outputFile), path.join(project, location));
}

/** Immutable production output; dev, cache and compiler diagnostics are not runtime inputs. */
export async function buildOutputEvidence(project = root, distDir = ARMY_DIST) {
  const directory = path.join(project, distDir);
  requireValue(path.relative(directory, await realpath(directory)) === "", "Production build directory must not be redirected.");
  const ignored = new Set(IGNORED_OUTPUT_ENTRIES);
  const inputs = [], files = [];
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (folder === directory && ignored.has(entry.name)) continue;
      // Next writes response-cache HTML/RSC here after next start serves a route.
      if (folder === path.join(directory, "server") && entry.name === "route-cache") continue;
      const file = path.join(folder, entry.name);
      const outputPath = path.relative(project, file).split(path.sep).join("/");
      if (entry.isSymbolicLink()) {
        const link = externalPackageLink(project, file, distDir);
        requireValue(await readlink(file) === link, "Unexpected target of an Army build package alias.");
        inputs.push({ path: outputPath, link });
      } else if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) {
        files.push({ path: outputPath, file });
      }
    }
  }
  await visit(directory);
  // Bound open descriptors and memory even when a chunk is large. The digest
  // is over the sorted inputs and never depends on completion order.
  for (let i = 0; i < files.length; i += 8) {
    inputs.push(...await Promise.all(files.slice(i, i + 8).map(async ({ path, file }) => {
      const bytes = await readFile(file);
      return { path, bytes: bytes.length, sha256: sha256(bytes) };
    })));
  }
  inputs.sort((left, right) => left.path.localeCompare(right.path, "en"));
  requireValue(["BUILD_ID", "required-server-files.json", "build-manifest.json"].every((name) =>
    inputs.some((input) => input.path === `${distDir}/${name}`)) &&
    ["server/", "static/"].every((prefix) => inputs.some((input) => input.path.startsWith(`${distDir}/${prefix}`))),
  "Complete production server/static output is required.");
  return { distDir, inputs, digest: sha256(JSON.stringify(inputs)) };
}

/**
 * Environment for the Army production build steps.
 * In CI (`CI === "1"` or `CI === "true"`), skip Next's slow JS TypeScript 6 `tsc`
 * pass (`MERGEONE_SKIP_BUILD_TYPECHECK=1`) unless the caller explicitly set
 * `MERGEONE_SKIP_BUILD_TYPECHECK` (e.g. `"0"` to opt out): `quality-gate` already
 * checks `tsconfig.json` and generated route types with TS7 on the exact same commit.
 * @param {Readonly<Record<string, string | undefined>>} [source]
 */
export function armyBuildEnvironment(source = process.env) {
  const explicitSkip = source.MERGEONE_SKIP_BUILD_TYPECHECK?.trim();
  const ci = source.CI?.trim().toLowerCase();
  const base = {
    ...source,
    E2E_ARMY: "1",
    PERFORMANCE_BUILD_DIR: ".build/tester-army/next",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  if (explicitSkip) {
    base.MERGEONE_SKIP_BUILD_TYPECHECK = explicitSkip;
  } else if (ci === "1" || ci === "true") {
    base.MERGEONE_SKIP_BUILD_TYPECHECK = "1";
  } else {
    delete base.MERGEONE_SKIP_BUILD_TYPECHECK;
  }
  return withNextBuildHeap(base);
}

/** Offer startup configuration is additional to the shared application build closure. */
export async function offerBuildProfileEvidence() {
  return Promise.all([".nvmrc", "e2e.offer.config.ts", "e2e/army/local/offer-emission.config.ts"].map(async (file) =>
    ({ path: file, sha256: sha256(await readFile(path.join(root, file))) })));
}

function executeBuildStep(args, env) {
  const started = Date.now();
  return new Promise(resolve => {
    execFile(process.execPath, args, { cwd: root, env, windowsHide: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({
        step: { args, exitCode: error ? (typeof error.code === "number" && error.code !== 0 ? error.code : 1) : 0,
          signal: error?.signal ?? null, durationMs: Date.now() - started },
        log: redactOutput(`${stdout ?? ""}\n${stderr ?? ""}`, env),
      }));
  });
}

// The OpenAPI check only reads sources. The other three checks read Next's
// completed output. Join each wave, including failures, in the recipe order.
export async function runBuildRecipe(execute, parallel) {
  const waves = parallel ? [buildCommands.slice(0, 2), buildCommands.slice(2)] : buildCommands.map(args => [args]);
  const steps = [];
  let log = "";
  for (const wave of waves) {
    const results = await Promise.all(wave.map(args => execute(args)));
    for (const result of results) {
      steps.push(result.step);
      log += result.log;
    }
    const failed = steps.find(step => step.exitCode !== 0);
    if (failed) return { steps, log, exitCode: failed.exitCode };
  }
  return { steps, log, exitCode: 0 };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.join() === "--help") {
    console.log("node --env-file=<explicit-local-backend.env> scripts/tester-army/build-local.mjs --execute | --validate-only. OpenAPI, isolated Turbopack build and existing performance budgets; output is ignored.");
    return;
  }
  assertRecipeHost();
  requireValue(args.length === 1 && ["--execute", "--validate-only"].includes(args[0]), "Explicit --execute or --validate-only is required.");
  const backend = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
  requireValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() && process.env.E2E_ALLOWED_SUPABASE_HOST === backend.hostname,
    "Explicit local backend env and allowed host are required; no env-file fallback.");
  const source = await buildSourceEvidence(), inputs = source.inputs;
  const offerProfileInputs = await offerBuildProfileEvidence();
  if (args[0] === "--validate-only") {
    console.log(JSON.stringify({ status: "validated-offline", backend: backend.origin, inputCount: inputs.length, buildExecuted: false }));
    return;
  }
  const directory = await newEvidenceDirectory("army/recipes/builds", `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`);
  await prepareArmyTypeScriptConfig(root);
  const manifest = { schemaVersion: "army-local-build-1", startedAt: new Date().toISOString(),
    revision: source.revision, diffSha256: source.diffSha256,
    command: { executable: process.execPath, args: process.argv.slice(1) }, inputs, offerProfileInputs, backend: backend.origin,
    node: process.version, platform: process.platform, steps: [] };
  // buildCommands stays the recorded contract. Its heap argument sizes the next
  // process only: Next's TypeScript CLI child (tsc) gets a limit from NODE_OPTIONS.
  const env = armyBuildEnvironment(process.env);
  manifest.nodeOptions = redactOutput(env.NODE_OPTIONS, env);
  const { log, exitCode, steps } = await runBuildRecipe(args => executeBuildStep(args, env), env.ARMY_PARALLEL_BUILD === "1");
  manifest.steps = steps;
  manifest.finishedAt = new Date().toISOString();
  const sourceAfter = await buildSourceEvidence();
  manifest.inputsAfter = sourceAfter.inputs;
  manifest.offerProfileInputsAfter = await offerBuildProfileEvidence();
  manifest.sourceChangedDuringBuild = !isDeepStrictEqual(source, sourceAfter) ||
    !isDeepStrictEqual(offerProfileInputs, manifest.offerProfileInputsAfter);
  manifest.logSha256 = sha256(log);
  if (exitCode === 0) {
    manifest.buildId = (await readFile(path.join(root, ".build/tester-army/next/BUILD_ID"), "utf8")).trim();
    manifest.compiledOutput = await buildOutputEvidence();
  }
  await writeFile(path.join(directory, "build.log"), log, { flag: "wx" });
  await copyFile(fileURLToPath(import.meta.url), path.join(directory, "build-local.mjs"));
  await copyFile(path.join(root, "scripts/tester-army/local-recipe-common.mjs"), path.join(directory, "local-recipe-common.mjs"));
  await copyFile(path.join(root, "scripts/next-build-env.mjs"), path.join(directory, "next-build-env.mjs"));
  const bytes = JSON.stringify(manifest, null, 2) + "\n";
  await writeFile(path.join(directory, "manifest.json"), bytes, { flag: "wx" });
  console.log(JSON.stringify({ status: exitCode === 0 && !manifest.sourceChangedDuringBuild ? "built" : "failed",
    manifest: relativePath(path.join(directory, "manifest.json")), sha256: sha256(bytes), buildId: manifest.buildId,
    exitCode, sourceChangedDuringBuild: manifest.sourceChangedDuringBuild }));
  process.exitCode = manifest.sourceChangedDuringBuild ? 1 : exitCode;
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(redactOutput(error.message)); process.exitCode = 3; });
}
