// What a CI job can run, read from the text of what it runs: the npm scripts it invokes and the files it loads or
// names. Plain Node type stripping, node builtins only, as the selectors that use it (select-journeys.ts,
// select-calc-v3.ts). Contract: docs/testing/tester-army-ci.md, "Sélection par impact des parcours critical".
//
// A corpus starts from files that run without anything naming them (workflows, runners, journeys, the application),
// then grows to a fixed point: an npm script invoked by its text joins with its command line, a file its text names
// or imports joins with its own text. Over-approximation is the safe direction: a name that only looks like an
// invocation still counts, and a script name the text computes counts for every word of the corpus, or for every
// script when the names come from package.json itself. What no text names (a path or a name assembled from pieces
// at run time) is the limit it shares with the import graph of the selectors.
import fs from "node:fs";
import path from "node:path";

import { matchesAny, SELECTION_DATA, type ImpactMap, type SourceGraph } from "./select-journeys.ts";

export type InvocationCorpus = {
  /** Every file the corpus runs, loads or names, with the first file or script that brought it in. */
  files: Map<string, string>;
  /** Every script of package.json the corpus runs, with the first file or script that invokes it. */
  scripts: Map<string, string>;
  /**
   * Whether the corpus may run a script of this name, defined in this package.json or not (a removed or renamed
   * one): the file or rule that runs it, or null.
   */
  invokes: (name: string) => string | null;
};

/**
 * Scripts npm and the platforms run with no name on a command line, for npm 11 (Node 26, .nvmrc), docs/content/
 * using-npm/scripts.md: `npm ci` and `npm install` run preinstall, install, postinstall, prepublish, preprepare, prepare
 * and postprepare; dependencies runs after any change to node_modules; pack and publish run prepublishOnly, prepack,
 * postpack, publish and postpublish; version runs its own. Vercel runs vercel-build, else build.
 */
const INSTALL = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare", "dependencies"];
const IMPLICIT_SCRIPTS = [...INSTALL, "prepublishOnly", "prepack", "postpack", "publish", "postpublish", "preversion", "version", "postversion",
  "build", "vercel-build"];
/** The npm commands that run scripts of their own (each also runs its pre and post scripts). */
const LIFECYCLE: Record<string, string[]> = {
  test: ["test"], t: ["test"], tst: ["test"], start: ["start"], stop: ["stop"], restart: ["restart", "stop", "start"],
  ci: INSTALL, install: INSTALL, i: INSTALL, in: INSTALL, add: INSTALL, update: INSTALL, up: INSTALL, rebuild: INSTALL, dedupe: INSTALL,
  link: INSTALL, "install-test": [...INSTALL, "test"], it: [...INSTALL, "test"], "install-ci-test": [...INSTALL, "test"], cit: [...INSTALL, "test"],
  pack: ["prepack", "prepare", "postpack"], publish: ["prepublishOnly", "prepack", "prepare", "postpack", "publish", "postpublish"], version: ["version"],
};
/** A flag of npm or yarn that takes the next word as its value. */
const VALUE_FLAGS = new Set(["-w", "--workspace", "--prefix", "-C", "--cwd", "--filter", "-F", "--userconfig", "--cache"]);
const RUNNER = /\b(?:npm|yarn|pnpm|bun|npx|npm-run-all|run-s|run-p|concurrently)\b|\bnpm_execpath\b|\bnode\b[^\n]{0,200}--run\b/u;
/** npm as a shell word: `npm`, `npm.cmd`, `"npm"`, `${npm}`. */
const NPM = String.raw`\bnpm(?:\.cmd|\.exe)?["'\x60}]?`;
/** `npm run name`, `npm --silent run-script -w tools/x "name"`: run between spaces, on one (joined) line. */
const NPM_RUN = new RegExp(String.raw`${NPM}\s+(?:[^\n]{0,200}?\s)??run(?:-script)?\s+([^\n&|;\x60)]*)`, "gu");
const NPM_COMMAND = new RegExp(String.raw`${NPM}((?:\s+--?[\w-]+(?:=\S*)?)*)\s+(${Object.keys(LIFECYCLE).join("|")})(?![\w:-])`, "gu");
const NODE_RUN = /\bnode\b[^\n]{0,200}?--run(?:=|\s+)([^\n&|;`)]*)/gu;
const OTHER_MANAGER = /(?:^|[\s"'`(;&|])(?:yarn|pnpm|bun)\s+([^\n&|;`)]*)/gmu;
const RUN_ALL = /\b(?:npm-run-all|run-s|run-p)\s+([^\n&|;`)]*)/gu;
const NPM_COLON = /\bnpm:([^\s"'`]+)/gu;
/** The longest array literal read element by element (npm arguments are short). */
const ARRAY_LENGTH = 4_000;
/** spawn("npm", args) and the npm the shell resolved: arguments the text does not show. */
const OPAQUE_NPM = /["'`]npm["'`]\s*,\s*(?:\.\.\.)?[A-Za-z_$]|\bnpm_execpath\b/u;
const READS_SCRIPTS = /\.scripts\b(?![/\w-])|\[\s*["'`]scripts["'`]\s*\]/u;
const WORD = /[\w@:./-]+/gu;
/** The extensions a text can name a file by (FILE_EXTENSION): an entry the map declares with another one is invisible. */
export const NAMEABLE_FILE = /\.(?:[cm]?[jt]sx?|py|sh|sql|json|ya?ml|toml|csv)$/u;
const FILE_EXTENSION = /\.(?:[cm]?[jt]sx?|py|sh|sql|json|ya?ml|toml|csv)(?![\w-])/gu;
/** The characters of a path: one class, so that reading a long text stays linear. */
const PATH_CHARACTERS = /[\w@.[\]()/-]+/gu;
/** Run by name, not imported: under scripts/ any file, elsewhere what an interpreter runs. */
const EXECUTABLE = /\.(?:[cm]?js|py|sh|sql)$/u;
const TEXT = /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|sh|py|sql)$/u;
const SCRIPT_COMMENT = /\.(?:ya?ml|toml|sh|py)$/u;
const JOURNEY = /\.e2e\.[cm]?[jt]sx?$/u;
const UNIT_TEST = /\.test\.[cm]?[jt]sx?$/u;

/**
 * The text that can run: whole-line comments removed (// and block comments of code, -- of SQL, # of YAML, TOML,
 * shell and Python), which name files and scripts without running them, and shell line continuations joined. A comment
 * after code stays: reading it is only wider.
 */
export function executableText(file: string, text: string): string {
  // Comments first: a comment ending with a backslash (C:\cache\) must not swallow the line after it.
  const stripped = SCRIPT_COMMENT.test(file) ? text.replace(/^[ \t]*#.*$/gmu, "")
    : file.endsWith(".sql") ? text.replace(/^[ \t]*--.*$/gmu, "")
      : /\.[cm]?[jt]sx?$/u.test(file) ? text.replace(/^[ \t]*\/\*[\s\S]*?\*\//gmu, "").replace(/^[ \t]*\/\/.*$/gmu, "")
        : text;
  return stripped.replace(/\\\r?\n[ \t]*/gu, " ");
}

function packageScripts(root: string): Map<string, string> {
  try {
    const scripts = (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: unknown }).scripts;
    if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return new Map();
    return new Map(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return new Map();
  }
}

/**
 * How a text invokes scripts. `names`: every name it runs in a form read literally, defined or not. `computed`: it
 * runs a name it computes (an identifier, a shell variable, a template). `prefixes`: a computed name after a literal
 * start (`gen:${x}`, "test:ci:" + kind): every script with that start. `everything`: the names come from package.json
 * itself, a pattern (run-s "check:*") or a GitHub expression (npm run ${{ matrix.script }}).
 */
type Invocations = { names: Set<string>; computed: boolean; prefixes: Set<string>; everything: boolean };

/** A name position the text computes: its literal start (possibly empty), and whether a GitHub expression computes it. */
const COMPUTED_NAME = /^["'`]?([\w@:./-]*)(\$\{\{|\$\{|\$[A-Za-z_]|["'`]?\s*\+)/u;
function computedName(raw: string, into: Invocations): boolean {
  const match = COMPUTED_NAME.exec(raw);
  if (!match) return false;
  if (match[1]) into.prefixes.add(match[1]);
  else if (match[2] === "${{") into.everything = true;
  else into.computed = true;
  return true;
}

/**
 * The words after a command, up to the end of the command, each a name (flags and their values skipped). A name the
 * text computes sets `computed`, `prefixes` or `everything` (computedName); a pattern sets `everything`. For yarn,
 * pnpm and bun (`manager`), a first word `run` is skipped and an install or test command maps to its scripts.
 */
function commandWords(rest: string, into: Invocations, manager = false) {
  const command = rest.split(/&&|\|\||[;|`)]|\s--(?:\s|$)/u)[0];
  const words = command.trim().split(/\s+/u).filter(Boolean);
  let first = true;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word.startsWith("-")) {
      if (VALUE_FLAGS.has(word)) index += 1;
      continue;
    }
    if (first && computedName(words.slice(index).join(" "), into)) {
      first = false;
      continue;
    }
    const name = word.replace(/^["']|["',]+$/gu, "");
    if (!name || /[$*{}+]/u.test(word) || !/^[\w@:./-]+$/u.test(name)) {
      if (word.includes("*")) into.everything = true;
      else if (first) into.computed = true;
      first = false;
      continue;
    }
    if (manager && first && name === "run") continue;
    if (manager && first && name in LIFECYCLE) LIFECYCLE[name].forEach((hook) => into.names.add(hook));
    else into.names.add(name);
    first = false;
  }
  if (first && !manager) into.computed = true;
}

/** The scripts a text invokes (scan of one text, comments already removed). */
function scanInvocations(source: string): Invocations {
  const into: Invocations = { names: new Set(), computed: false, prefixes: new Set(), everything: false };
  const text = source.replace(/\\\r?\n[ \t]*/gu, " ");
  // An argument array names its script whatever the command variable is called (spawn(npmCommand, [..."run", x])).
  scanArrays(text, into);
  if (!RUNNER.test(text)) return into;
  for (const match of text.matchAll(NPM_RUN)) commandWords(match[1], into);
  for (const match of text.matchAll(NPM_COMMAND)) LIFECYCLE[match[2]].forEach((hook) => into.names.add(hook));
  for (const match of text.matchAll(NODE_RUN)) commandWords(match[1], into);
  for (const match of text.matchAll(OTHER_MANAGER)) commandWords(match[1], into, true);
  for (const match of text.matchAll(RUN_ALL)) commandWords(match[1], into);
  for (const match of text.matchAll(NPM_COLON)) {
    if (match[1].includes("*")) into.everything = true;
    else into.names.add(match[1]);
  }
  if (OPAQUE_NPM.test(text)) into.computed = true;
  if (into.computed && READS_SCRIPTS.test(text)) into.everything = true;
  return into;
}

/**
 * The array literals of a text, each as its top-level elements: one pass with a stack of open brackets (strings and
 * escapes skipped), so that nested arrays (`...(verbose ? ["--verbose"] : [])`, `argv[2]`) stay inside their element.
 * An array longer than ARRAY_LENGTH is not read.
 */
function arrayLiterals(text: string): Array<{ index: number; elements: string[] }> {
  const arrays: Array<{ index: number; elements: string[] }> = [];
  const open: number[] = [];
  let lineEnd = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") index += 1;
    else if (char === "\"" || char === "'" || char === "`") {
      if (lineEnd < index) {
        lineEnd = text.indexOf("\n", index);
        if (lineEnd === -1) lineEnd = text.length;
      }
      const end = text.indexOf(char, index + 1);
      // An unclosed quote on its line is an apostrophe or a regular expression, not a string.
      if (end !== -1 && (char === "`" || end < lineEnd)) index = end;
    } else if (char === "[") open.push(index);
    else if (char === "]" && open.length) {
      const start = open.pop()!;
      if (index - start <= ARRAY_LENGTH) arrays.push({ index: start, elements: topLevelElements(text.slice(start + 1, index)) });
    }
  }
  return arrays;
}

function topLevelElements(body: string): string[] {
  const elements: string[] = [];
  let depth = 0, from = 0;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === "\"" || char === "'" || char === "`") {
      const end = body.indexOf(char, index + 1);
      if (end !== -1) index = end;
    } else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (char === "," && depth === 0) {
      elements.push(body.slice(from, index).trim());
      from = index + 1;
    }
  }
  elements.push(body.slice(from).trim());
  return elements.filter(Boolean);
}

/** ["run", "name"] in an array of npm arguments; a computed name sets `computed`, `prefixes` or `everything`. */
function scanArrays(text: string, into: Invocations) {
  const literal = (element: string) => /^(["'`])([^"'`$]*)\1$/u.exec(element)?.[2];
  for (const { index, elements } of arrayLiterals(text)) {
    const run = elements.findIndex((element) => literal(element) === "run" || literal(element) === "run-script");
    // npm's arguments: before run, only spreads, flags or npm itself ([...npm.argsPrefix, "run", x], [npmCli, "run", x]);
    // [vitestEntry, "run", ...files] and [e2eBin, "run", "--config", ...] run another tool.
    const npmArguments = run !== -1 && elements.slice(0, run).every((element) =>
      element.startsWith("...") || literal(element)?.startsWith("-") || /npm/iu.test(element));
    if (npmArguments) {
      const after = elements.slice(run + 1).filter((element) => !literal(element)?.startsWith("-"));
      const name = after.length ? literal(after[0]) : undefined;
      if (name !== undefined) into.names.add(name);
      // A computed name counts only where a script runner is in sight: ["seed", "run"] alone is a list of words.
      else if (RUNNER.test(text) && !(after.length && computedName(after[0], into))) into.computed = true;
      continue;
    }
    // spawn("npm", ["test"]), spawn(npmCommand, [...prefix, "ci"]), ["npm", "start"]: an npm command as an argument of npm.
    const words = elements.filter((element) => !element.startsWith("...") && !literal(element)?.startsWith("-")).map(literal);
    const calledWithNpm = /npm[\w.]*["'`]?\s*,\s*$/iu.test(text.slice(Math.max(0, index - 40), index));
    const command = calledWithNpm ? words[0] : words[0] === "npm" ? words[1] : undefined;
    if (command && command in LIFECYCLE) LIFECYCLE[command].forEach((hook) => into.names.add(hook));
  }
}

/** The scripts of `defined` a text invokes on its own: its names, and, when it computes one, its own words. */
export function invokedScriptNames(text: string, defined: ReadonlyMap<string, string>): string[] {
  const found = scanInvocations(text);
  if (found.everything) return [...defined.keys()];
  const words = found.computed ? new Set(text.match(WORD)?.flatMap((word) => [word, word.replace(/[:./-]+$/u, "")]) ?? []) : new Set<string>();
  return [...defined.keys()].filter((name) => found.names.has(name) || words.has(name) || [...found.prefixes].some((start) => name.startsWith(start)));
}

/**
 * The files a text names: each file name with a known extension (FILE_EXTENSION), alone or ending a path, and each
 * repository path written in full, read through its last `depth` segments (the deepest path of the tree, for a
 * corpus). A word loses the punctuation that may close it (`calc-v3.config.ts)`, `sample.csv.`). Linear in the text:
 * one character class cuts it into words, each read from its separators only; a segment longer than a file name can
 * be (255) names nothing.
 */
export function namedFiles(text: string, depth = 32): { basenames: string[]; paths: string[] } {
  const basenames: string[] = [], paths: string[] = [];
  for (const [raw] of text.matchAll(PATH_CHARACTERS)) {
    const word = raw.replace(/^\(+|[)@.-]+$/gu, "");
    const slash = word.lastIndexOf("/");
    const last = word.slice(slash + 1);
    if (last.length > 255) continue;
    for (const match of last.matchAll(FILE_EXTENSION)) basenames.push(last.slice(0, match.index + match[0].length));
    if (slash === -1 || !/\.\w+$/u.test(last)) continue;
    const segments = word.split("/").slice(-depth);
    const long = segments.findLastIndex((segment) => segment.length > 255);
    for (let start = long + 1; start < segments.length - 1; start += 1) paths.push(segments.slice(start).join("/"));
  }
  return { basenames, paths };
}

/**
 * Grows a corpus from its roots to a fixed point. A text may run by name, under scripts/, any file, and elsewhere what
 * an interpreter runs (.mjs, .js, .py, .sh, .sql); a repository path written in full brings in any file. A file's
 * imports (graph) join with it. Selection data (the impact map, the shard durations) and package.json are lists, not
 * command lines: never part of the text.
 */
function buildInvocationCorpus(input: {
  root: string; repositoryFiles: readonly string[]; graph: SourceGraph; roots: Iterable<string>; scripts: ReadonlyMap<string, string>;
}): InvocationCorpus {
  const { root, graph, scripts } = input;
  const present = new Set(input.repositoryFiles);
  const depth = input.repositoryFiles.reduce((deepest, file) => Math.max(deepest, file.split("/").length), 1);
  const byBasename = new Map<string, string[]>();
  for (const file of input.repositoryFiles) {
    // A workflow runs on its own triggers: naming it runs nothing.
    if (file.startsWith(".github/") || (!file.startsWith("scripts/") && !EXECUTABLE.test(file))) continue;
    const name = path.posix.basename(file);
    byBasename.set(name, [...(byBasename.get(name) ?? []), file]);
  }
  const files = new Map<string, string>();
  const invoked = new Map<string, string>();
  const mentioned = new Map<string, string>();
  const texts: string[] = [];
  let computed: string | null = null, everything: string | null = null;
  const prefixes = new Map<string, string>();
  const prefixOf = (name: string) => [...prefixes].find(([start]) => name.startsWith(start));
  const pending: Array<{ text: string; source: string }> = [];
  const skip = new Set(["package.json", "package-lock.json", ...SELECTION_DATA]);
  const join = (file: string, source: string, named = false) => {
    if (files.has(file) || !present.has(file)) return;
    // The e2e runner runs a journey from its configuration's selection, never because a text names it: journey
    // lists shared by every job (journey-selections.mjs) do not bring other suites' journeys in.
    if (named && JOURNEY.test(file)) return;
    // No journey or phase observes what a unit test runs. For the changes this corpus decides (package.json, a
    // script under scripts/, the impact map), the quality gate runs every Node unit test (scripts/ci-vitest-plan.mjs).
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
  let words: Set<string> | undefined;
  const corpusWords = () => {
    words ??= new Set();
    for (const text of texts.splice(0)) for (const [word] of text.matchAll(WORD)) words.add(word).add(word.replace(/[:./-]+$/u, ""));
    return words;
  };
  for (const name of IMPLICIT_SCRIPTS) invoke(name, "npm and the platforms, without a command line");
  for (const file of input.roots) join(file, "root");
  for (;;) {
    while (pending.length) {
      const { text, source } = pending.pop()!;
      texts.push(text);
      const found = scanInvocations(text);
      computed ??= found.computed ? source : null;
      everything ??= found.everything ? source : null;
      for (const start of found.prefixes) if (!prefixes.has(start)) prefixes.set(start, source);
      for (const name of found.names) {
        if (!mentioned.has(name)) mentioned.set(name, source);
        invoke(name, source);
      }
      const named = namedFiles(text, depth);
      for (const name of named.basenames) for (const file of byBasename.get(name) ?? []) join(file, source, true);
      for (const file of named.paths) if (!file.startsWith(".github/")) join(file, source, true);
    }
    for (const name of scripts.keys()) {
      const start = prefixOf(name);
      if (start) invoke(name, `a name starting with ${start[0]}, computed in ${start[1]}`);
    }
    if (everything) for (const name of scripts.keys()) invoke(name, `every script: ${everything} runs names it does not show`);
    else if (computed) {
      const known = corpusWords();
      for (const name of scripts.keys()) if (known.has(name)) invoke(name, `a name computed in ${computed}, and written in the corpus`);
    }
    if (!pending.length) break;
  }
  const invokes = (name: string): string | null => {
    if (IMPLICIT_SCRIPTS.includes(name)) return "npm and the platforms, without a command line";
    const direct = invoked.get(name) ?? mentioned.get(name);
    if (direct) return direct;
    if (everything) return `every script: ${everything} runs names it does not show`;
    const start = prefixOf(name);
    if (start) return `a name starting with ${start[0]}, computed in ${start[1]}`;
    if (computed && corpusWords().has(name)) return `a name computed in ${computed}, and written in the corpus`;
    const hook = /^(?:pre|post)(.+)$/u.exec(name);
    const base = hook ? invokes(hook[1]) : null;
    return base && `a hook of ${hook![1]}, run in CI (${base})`;
  };
  return { files, scripts: invoked, invokes };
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
 * configurations, the lint plugin and the application, then what they invoke or name.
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
