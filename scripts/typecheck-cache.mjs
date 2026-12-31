import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ciTypecheckContext, publishTypecheckProof, QUALITY_WORKFLOW_PATH, readMainTypecheckProof } from "./typecheck-ci.mjs";

const SCHEMA = 1;
const NATIVE_VERSION = "7.0.2";

function programFile(path, actual = realpathSync.native(path)) {
  // On macOS and Windows the manifest can use different case from --listFiles.
  // Both the lexical path and the filesystem-resolved target identify the input.
  const lexical = process.platform === "darwin" || process.platform === "win32" ? path.toLowerCase() : path;
  return JSON.stringify([lexical, actual]);
}

function identifyProgram(path, compiler, config, toolchain, runnerImage) {
  const info = JSON.parse(readFileSync(path, "utf8"));
  if (info.version !== NATIVE_VERSION || !Array.isArray(info.fileNames) || info.fileNames.length === 0 ||
      !Array.isArray(info.fileInfos) || info.fileInfos.length !== info.fileNames.length) {
    throw new Error("Unrecognized TypeScript input manifest");
  }
  function findFile(name) {
    // The native compiler writes its standard library paths next to the executable.
    const base = /^lib\.[\w.-]+\.d\.ts$/u.test(name) ? dirname(compiler) : dirname(path);
    return resolve(base, name);
  }
  const fileNames = info.fileNames.map(findFile);
  const manifests = (info.packageJsons ?? []).map(findFile).sort();
  const missing = (info.missingPackageJsons ?? []).map(findFile).sort();
  const fileVersions = info.fileInfos.map((file) => typeof file === "string" ? { version: file } : {
    version: file.version, affectsGlobalScope: file.affectsGlobalScope, impliedFormat: file.impliedFormat,
  });
  const content = createHash("sha256").update(JSON.stringify({
    schema: SCHEMA, cwd: process.cwd(), config, fileNames, fileVersions, manifests, missing,
    root: info.root, references: info.referencedMap, fileIdsList: info.fileIdsList,
    platform: process.platform, arch: process.arch, osRelease: release(), node: process.version, runnerImage,
  }));
  const revision = createHash("sha256");
  const observedPaths = new Map();
  const programs = new Map();
  const root = process.cwd();
  function recordRevision(path) {
    const recorded = observedPaths.get(path);
    if (recorded) return recorded;
    const parent = dirname(path);
    if (parent !== path) recordRevision(parent);
    const stat = lstatSync(path, { bigint: true });
    // The full compiler may traverse an intermediate link that is absent
    // from its program listing. Use a fresh check for paths through links.
    if (stat.isSymbolicLink()) throw new Error("Untracked symbolic-link resolution");
    // Unrelated activity in an ancestor (notably HOME) must not invalidate a successful check.
    // Keep its identity, and still track every input file, including external dependencies.
    const ancestor = stat.isDirectory() && path !== root && root.startsWith(path.endsWith(sep) ? path : path + sep);
    revision.update(JSON.stringify([path, String(stat.dev), String(stat.ino), ancestor ? null : String(stat.ctimeNs)]));
    observedPaths.set(path, stat);
    return stat;
  }
  for (const file of new Set([...fileNames, ...manifests, ...toolchain])) {
    const actual = realpathSync.native(file);
    programs.set(file, programFile(file, actual));
    recordRevision(file);
    const before = recordRevision(actual);
    const bytes = readFileSync(actual);
    const after = statSync(actual, { bigint: true });
    if (before.ctimeNs !== after.ctimeNs || before.ino !== after.ino || realpathSync.native(file) !== actual) {
      throw new Error("TypeScript input changed while reading");
    }
    content.update(JSON.stringify([file, actual])).update(createHash("sha256").update(bytes).digest());
  }
  for (const file of missing) {
    try {
      lstatSync(file);
      throw new Error("A package manifest found by TypeScript has changed");
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
    // A package manifest that briefly appears and disappears still changes
    // the containing directory's change timestamp.
    let directory = dirname(file);
    for (;;) {
      try {
        const stat = recordRevision(directory);
        revision.update(JSON.stringify([directory, String(stat.ctimeNs)]));
        break;
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
        const parent = dirname(directory);
        if (parent === directory) throw error;
        directory = parent;
      }
    }
  }
  return { digest: content.digest("hex"), revision: revision.digest("hex"),
    sourcePaths: fileNames.map((file) => programs.get(file)).sort() };
}

function readReceipt(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { return null; }
}

function saveReceipt(path, digest) {
  const temporary = `${path}.${randomUUID()}`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporary, JSON.stringify({ schema: SCHEMA, digest, verifiedAt: new Date().toISOString() }), { mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Reuse a successful whole-program typecheck only for identical compiler inputs. */
export async function typecheckWithCache({ tsc, manifest, env, extraArgs = [], nextBuild = false }) {
  const configArgs = ["-p", "tsconfig.json", "--noEmit", ...extraArgs];
  // Building and running the ordinary check in turn must not evict each other's proof.
  const receiptPath = nextBuild ? ".next/cache/typecheck/verified-build-inputs.json" : ".next/cache/typecheck/verified-inputs.json";
  const inCI = env.MERGEONE_TYPECHECK_CI === "1";
  const ci = inCI ? ciTypecheckContext(env) : null;
  if (inCI && !ci) return null;
  const packageInfo = readReceipt(manifest);
  const tsconfig = readReceipt("tsconfig.json");
  if (packageInfo?.version !== NATIVE_VERSION || !tsconfig ||
      Object.hasOwn(tsconfig, "extends") || Object.hasOwn(tsconfig, "references") ||
      tsconfig.compilerOptions?.noCheck) {
    return null;
  }
  // Resolve the remote result first so the final input scan stays synchronous.
  const proof = ci?.base ? await readMainTypecheckProof(ci.base) : null;
  if (ci?.base && !proof) return null;
  const resolver = join(dirname(tsc), "getExePath.js");
  let directory;
  try {
    const { default: executable } = await import(pathToFileURL(resolver).href);
    const compiler = executable();
    directory = mkdtempSync(join(tmpdir(), "mergeone-typecheck-"));
    const pending = join(directory, "inputs.tsbuildinfo");
    const toolchain = [tsc, manifest, resolver, compiler, process.execPath, fileURLToPath(import.meta.url),
      fileURLToPath(new URL("./typecheck-ci.mjs", import.meta.url)), resolve("scripts/typecheck.mjs"),
      resolve("tsconfig.json"), resolve("package.json"), resolve("package-lock.json")];
    if (ci) toolchain.push(resolve(QUALITY_WORKFLOW_PATH));
    function readInputs() {
      const current = readReceipt("tsconfig.json");
      if (!current || Object.hasOwn(current, "extends") || Object.hasOwn(current, "references") ||
          current.compilerOptions?.noCheck) {
        throw new Error("Unrecognized TypeScript project configuration");
      }
      const parsed = spawnSync(process.execPath, [tsc, ...configArgs, "--incremental", "false", "--showConfig"], {
        encoding: "utf8", env, maxBuffer: 8 * 1024 * 1024,
      });
      if (parsed.status !== 0 || !parsed.stdout) throw new Error("Unavailable compiler configuration");
      // This file is used only to describe inputs and starts absent each time.
      rmSync(pending, { force: true });
      const described = spawnSync(process.execPath, [
        tsc, ...configArgs, "--incremental", "--noCheck", "--tsBuildInfoFile", pending,
      ], { env });
      if (described.status !== 0) throw new Error("Unavailable compiler inputs");
      return identifyProgram(pending, compiler, parsed.stdout, toolchain, ci?.runnerImage);
    }
    const inputs = readInputs();
    if (proof) {
      if (proof.digest !== inputs.digest) return null;
      console.log(`Typecheck reused for identical compiler inputs (main workflow run ${proof.run}).`);
      return 0;
    }
    if (!ci) {
      const receipt = readReceipt(receiptPath);
      if (receipt?.schema === SCHEMA && receipt.digest === inputs.digest && typeof receipt.verifiedAt === "string") {
        console.log(`Typecheck reused for identical compiler inputs (verified ${receipt.verifiedAt}).`);
        return 0;
      }
    }
    const result = spawnSync(process.execPath, [tsc, ...configArgs, "--incremental", "false", "--listFiles"], {
      encoding: "utf8", stdio: ["inherit", "pipe", "inherit"], env, maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    const listed = [];
    const diagnostics = [];
    for (const line of result.stdout.split(/\r?\n/u)) {
      if (isAbsolute(line) && existsSync(line)) {
        listed.push(resolve(line));
        continue;
      }
      diagnostics.push(line);
    }
    if (diagnostics.some(Boolean)) process.stdout.write(diagnostics.join("\n"));
    if (result.status === 0) {
      try {
        const verified = readInputs();
        const actualPathsMatch = JSON.stringify(listed.map((file) => programFile(file)).sort()) === JSON.stringify(verified.sourcePaths);
        if (actualPathsMatch && verified.digest === inputs.digest && verified.revision === inputs.revision) {
          if (ci) publishTypecheckProof(ci, verified.digest);
          else saveReceipt(receiptPath, verified.digest);
        }
      } catch {
        // A missing receipt leaves the next check fresh.
      }
    }
    return result.status ?? 1;
  } catch {
    return null;
  } finally {
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
}
