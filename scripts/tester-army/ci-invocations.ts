// What a CI job can run, read from the text of what it runs: the npm scripts it invokes and the files it loads or
// names. Plain Node type stripping, node builtins only, as the selectors that use it (select-journeys.ts,
// select-calc-v3.ts). Contract: docs/testing/tester-army-ci.md, "Sélection par impact des parcours critical".
//
// A corpus starts from files that run without anything naming them (workflows, runners, journeys, the application),
// then grows to a fixed point: an npm script invoked by its text joins with its command line, a file its text names
// or imports joins with its own text. Over-approximation is the safe direction: a name that only looks like an
// invocation still counts. What no text names (a path computed at run time) is the limit it shares with the import
// graph of the selectors.
import fs from "node:fs";
import path from "node:path";

import { matchesAny, SELECTION_DATA, type ImpactMap, type SourceGraph } from "./select-journeys.ts";

export type InvocationCorpus = {
  /** Every file the corpus runs, loads or names, with the first file or script that brought it in. */
  files: Map<string, string>;
  /** Every package.json script the corpus invokes, with the first file or script that invokes it. */
  scripts: Map<string, string>;
};

/**
 * Scripts npm or the platforms run without a name in any command line: `npm ci` and `npm install` run the install
 * hooks, and Vercel runs `vercel-build`, else `build`.
 */
const IMPLICIT_SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "dependencies", "build", "vercel-build"];
const LIFECYCLE: Record<string, string[]> = {
  test: ["test"], t: ["test"], tst: ["test"], start: ["start"], stop: ["stop"], restart: ["restart", "stop", "start"],
  ci: IMPLICIT_SCRIPTS, install: IMPLICIT_SCRIPTS, i: IMPLICIT_SCRIPTS, "install-test": [...IMPLICIT_SCRIPTS, "test"],
  it: [...IMPLICIT_SCRIPTS, "test"], "install-ci-test": [...IMPLICIT_SCRIPTS, "test"], cit: [...IMPLICIT_SCRIPTS, "test"],
};
const FLAGS = String.raw`(?:\s+--?[\w-]+(?:=\S*)?)*`;
/** `npm run name`, `npm run-script --silent name`, on one line. */
const NPM_RUN = new RegExp(String.raw`\bnpm\b[^\n]*?\brun(?:-script)?\b${FLAGS}\s+([\w@:./-]+)`, "gu");
/** `npm test`, `npm ci`, `npm start`... */
const NPM_LIFECYCLE = new RegExp(String.raw`\bnpm\b${FLAGS}\s+(${Object.keys(LIFECYCLE).join("|")})(?![\w:-])`, "gu");
/** spawn("npm", ["run", "name"]) and ["npm", "run", "name"], in a file that mentions npm. */
const ARRAY_RUN = String.raw`(?:\[|["'\x60]npm["'\x60]\s*,)\s*["'\x60]run(?:-script)?["'\x60]\s*,\s*`;
const RUN_ARRAY = new RegExp(String.raw`${ARRAY_RUN}(?:["'\x60]--?[\w-]+["'\x60]\s*,\s*)*["'\x60]([^"'\x60$\s]+)["'\x60]`, "gu");
/** concurrently "npm:name". */
const NPM_COLON = /\bnpm:([\w@:./-]+)/gu;
/** A script name the file computes: every word of the file may be one. */
const DYNAMIC_RUN = new RegExp(String.raw`${ARRAY_RUN}(?:\.\.\.)?[A-Za-z_$]|\bnpm\s+run(?:-script)?\s+(?:--?[\w-]+\s+)*["'\x60]?\$`, "u");
/** Every word of the file, quoted or not (an object key, a YAML matrix value). */
const TOKEN = /[\w@:./-]+/gu;
const READS_SCRIPTS = /\.scripts\b(?![/\w-])|\[\s*["'`]scripts["'`]\s*\]/u;
/** A file name with an extension, alone or at the end of a path. */
const FILE_TOKEN = /[\w@.[\]()-]+\.(?:[cm]?[jt]sx?|py|sh|sql|json|ya?ml|toml|csv)(?![\w-])/gu;
const RELATIVE_PATH = /(?:[\w@.[\]()-]+\/)+[\w@.[\]()-]+\.\w+/gu;
/** Run by name, not imported: under scripts/ any file, elsewhere what an interpreter runs. */
const EXECUTABLE = /\.(?:[cm]?js|py|sh|sql)$/u;
const TEXT = /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|sh|py|sql)$/u;
const SCRIPT_COMMENT = /\.(?:ya?ml|toml|sh|py)$/u;
const JOURNEY = /\.e2e\.[cm]?[jt]sx?$/u;
const UNIT_TEST = /\.test\.[cm]?[jt]sx?$/u;

/**
 * The text that can run: whole-line comments removed (// and block comments of code, -- of SQL, # of YAML, TOML, shell and
 * Python), which name files and scripts without running them. A comment after code stays: reading it is only wider.
 */
export function executableText(file: string, text: string): string {
  if (SCRIPT_COMMENT.test(file)) return text.replace(/^[ \t]*#.*$/gmu, "");
  if (file.endsWith(".sql")) return text.replace(/^[ \t]*--.*$/gmu, "");
  if (!/\.[cm]?[jt]sx?$/u.test(file)) return text;
  return text.replace(/^[ \t]*\/\*[\s\S]*?\*\//gmu, "").replace(/^[ \t]*\/\/.*$/gmu, "");
}

/** The package.json scripts of a tree: name to command line; empty when unreadable. */
export function packageScripts(root: string): Map<string, string> {
  try {
    const scripts = (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: unknown }).scripts;
    if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return new Map();
    return new Map(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return new Map();
  }
}

/** The npm script names a text invokes (only names the package defines count). */
export function invokedScriptNames(text: string, defined: ReadonlyMap<string, string>): string[] {
  const names = new Set<string>();
  const add = (name: string) => { if (defined.has(name)) names.add(name); };
  for (const match of text.matchAll(NPM_RUN)) add(match[1]);
  for (const match of text.matchAll(NPM_LIFECYCLE)) LIFECYCLE[match[1]].forEach(add);
  for (const match of text.matchAll(NPM_COLON)) add(match[1]);
  if (/\bnpm\b/u.test(text)) {
    for (const match of text.matchAll(RUN_ARRAY)) add(match[1]);
    if (DYNAMIC_RUN.test(text)) {
      // Names read from package.json itself: any script may be the one it runs.
      if (READS_SCRIPTS.test(text)) return [...defined.keys()];
      for (const match of text.matchAll(TOKEN)) [match[0], match[0].replace(/[:./-]+$/u, "")].forEach(add);
    }
  }
  return [...names];
}

/**
 * Grows a corpus from its roots to a fixed point. `byBasename` lists the files a text may run by name: under
 * scripts/ every file, elsewhere what an interpreter runs (.mjs, .js, .py, .sh, .sql); a repository path written in
 * full brings in any file. A file's imports (graph) join with it. Selection data (the impact map, the shard
 * durations) and package.json are lists, not command lines: never part of the text.
 */
export function buildInvocationCorpus(input: {
  root: string; repositoryFiles: readonly string[]; graph: SourceGraph; roots: Iterable<string>; scripts: ReadonlyMap<string, string>;
}): InvocationCorpus {
  const { root, graph, scripts } = input;
  const present = new Set(input.repositoryFiles);
  const byBasename = new Map<string, string[]>();
  for (const file of input.repositoryFiles) {
    // A workflow runs on its own triggers: naming it runs nothing.
    if (file.startsWith(".github/") || (!file.startsWith("scripts/") && !EXECUTABLE.test(file))) continue;
    const name = path.posix.basename(file);
    byBasename.set(name, [...(byBasename.get(name) ?? []), file]);
  }
  const files = new Map<string, string>();
  const invoked = new Map<string, string>();
  const pending: Array<{ text: string; source: string }> = [];
  const skip = new Set(["package.json", "package-lock.json", ...SELECTION_DATA]);
  const join = (file: string, source: string, named = false) => {
    if (files.has(file) || !present.has(file)) return;
    // The e2e runner runs a journey from its configuration's selection, never because a text names it: journey
    // lists shared by every job (journey-selections.mjs) do not bring other suites' journeys in.
    if (named && JOURNEY.test(file)) return;
    // A unit test runs in the quality gate of every pull request, whatever the selection: what it runs is proven
    // there, and no journey observes it. A workflow naming one (ci-guardrails.test.ts) does not bring it in.
    if (UNIT_TEST.test(file)) return;
    files.set(file, source);
    if (!skip.has(file) && TEXT.test(file)) {
      try { pending.push({ text: executableText(file, fs.readFileSync(path.join(root, file), "utf8")), source: file }); } catch { /* unreadable: its name still counts */ }
    }
    for (const target of graph.imports.get(file) ?? []) join(target, file);
  };
  const invoke = (name: string, source: string) => {
    for (const hook of [name, `pre${name}`, `post${name}`]) {
      if (invoked.has(hook) || !scripts.has(hook)) continue;
      invoked.set(hook, source);
      pending.push({ text: scripts.get(hook)!, source: `package.json scripts.${hook}` });
    }
  };
  for (const name of IMPLICIT_SCRIPTS) invoke(name, "npm and the platforms, without a command line");
  for (const file of input.roots) join(file, "root");
  while (pending.length) {
    const { text, source } = pending.pop()!;
    for (const name of invokedScriptNames(text, scripts)) invoke(name, source);
    for (const match of text.matchAll(FILE_TOKEN)) for (const file of byBasename.get(path.posix.basename(match[0])) ?? []) join(file, source, true);
    for (const match of text.matchAll(RELATIVE_PATH)) {
      const file = match[0].replace(/^\.\//u, "");
      if (!file.startsWith(".github/")) join(file, source, true);
    }
  }
  return { files, scripts: invoked };
}

const ROOT_CONFIG = /^[^/]+\.(?:[cm]?[jt]s|json|ya?ml|toml)$/u;
const ROOT_DATA = new Set(["package.json", "package-lock.json", "openapi.json"]);
/** The application: what the production build serves to every journey (the map's non-runtime files left out). */
const applicationFiles = (map: ImpactMap, files: readonly string[]) =>
  files.filter((file) => file.startsWith("src/") && !matchesAny(file, map.nonRuntime));
const rootConfigs = (files: readonly string[]) => files.filter((file) => ROOT_CONFIG.test(file) && !ROOT_DATA.has(file));
const runners = (files: readonly string[]) => files.filter((file) => file.startsWith("scripts/tester-army/") || file.startsWith("scripts/run-tester-army"));

/**
 * Everything the CI of the repository can run: every workflow, the runners, every journey and its fixtures, the root
 * configurations, the lint plugin and the application, then what they invoke or name. Unit tests are left out: the
 * quality gate runs them on every pull request whatever the selection, and no journey observes what they run.
 */
export function ciCorpus(root: string, map: ImpactMap, graph: SourceGraph, repositoryFiles: readonly string[]): InvocationCorpus {
  const roots = [
    ...repositoryFiles.filter((file) => file.startsWith(".github/") || file.startsWith("e2e/") || file.startsWith("tools/")),
    ...rootConfigs(repositoryFiles), ...runners(repositoryFiles), ...graph.runnerClosure, ...applicationFiles(map, repositoryFiles),
  ];
  return buildInvocationCorpus({ root, repositoryFiles, graph, roots, scripts: packageScripts(root) });
}

/**
 * What a calc-v3 job can run: its workflow, the runners and the campaign, the phases' journeys and what they import,
 * calc-v3's own inputs, the root configurations and the application it builds and serves, then what they invoke or
 * name. The journeys of the other suites are not in it: no calc-v3 job runs them.
 */
export function calcV3JobCorpus(input: {
  root: string; map: ImpactMap; graph: SourceGraph; repositoryFiles: readonly string[]; runner: Iterable<string>; phaseFiles: Iterable<string>; ownInputs: readonly string[];
}): InvocationCorpus {
  const { root, map, graph, repositoryFiles } = input;
  const roots = [".github/workflows/e2e-army-calc-v3.yml", ...rootConfigs(repositoryFiles), ...runners(repositoryFiles), ...graph.runnerClosure,
    ...input.runner, ...input.phaseFiles, ...input.ownInputs, ...applicationFiles(map, repositoryFiles)];
  return buildInvocationCorpus({ root, repositoryFiles, graph, roots, scripts: packageScripts(root) });
}
