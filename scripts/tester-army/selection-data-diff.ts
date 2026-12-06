// package.json and the impact map are shared inputs: a change to either runs every journey and every calc-v3 phase,
// unless its base and head versions prove the change inert. Plain Node type stripping, as the selectors that use it
// (select-journeys.ts, select-calc-v3.ts). Contract: docs/testing/tester-army-ci.md, "Sélection par impact des
// parcours critical".
//
// - package.json: only `scripts` entries differ, and no name among them, removed, renamed or added, is invoked by
//   what CI runs (ci-invocations.ts, ciCorpus: the workflows, the runners, the journeys, the application, and what
//   they invoke in turn), nor is an install, pack, publish or version hook npm runs on its own.
// - The impact map: only entries are added to `nonRuntime` or `docs`, each the literal path of a file under scripts/,
//   with an extension a text can name it by, that no rule or `full` glob covers, that nothing imports, and that
//   nothing CI runs loads or names.
// Anything else, an unreadable base or head, or an error: the change stays a shared input.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { ciCorpus, NAMEABLE_FILE, type InvocationCorpus } from "./ci-invocations.ts";
import { MAP_PATH, matchesAny, type ImpactMap, type SourceGraph } from "./select-journeys.ts";

export const PACKAGE_JSON = "package.json";
/** inert: the change alters nothing a journey or a calc-v3 phase can observe; reason says why, or why not. */
export type DataChange = { inert: boolean; reason: string };

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const plain = (value: unknown): value is Record<string, Json> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Equal JSON values, object keys in any order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
  }
  if (plain(a) || plain(b)) {
    if (!plain(a) || !plain(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
  }
  return a === b;
}

const differingKeys = (base: Record<string, Json>, head: Record<string, Json>, except: readonly string[]) =>
  [...new Set([...Object.keys(base), ...Object.keys(head)])].filter((key) => !except.includes(key) && !sameJson(base[key], head[key])).sort();

const parse = (text: string | null): unknown => {
  try { return text === null ? undefined : JSON.parse(text); } catch { return undefined; }
};

/** A package.json change made only of scripts that nothing CI runs invokes. */
export function packageJsonChange(baseText: string | null, headText: string | null, corpus: () => InvocationCorpus): DataChange {
  const base = parse(baseText), head = parse(headText);
  if (!plain(base) || !plain(head)) return { inert: false, reason: "package.json: its base or head version cannot be read" };
  const beyond = differingKeys(base, head, ["scripts"]);
  if (beyond.length) return { inert: false, reason: `package.json: ${beyond.join(", ")} changed` };
  const scripts = (value: Json | undefined) => value === undefined ? {} : plain(value) && Object.values(value).every((command) => typeof command === "string") ? value : null;
  const before = scripts(base.scripts), after = scripts(head.scripts);
  if (!before || !after) return { inert: false, reason: "package.json: scripts is not a list of command lines" };
  const changed = differingKeys(before, after, []);
  if (!changed.length) return { inert: true, reason: "package.json: only its layout or key order changed" };
  // A removed or renamed script counts as well: what CI still invokes by its old name, a hook of it, an install hook.
  const { invokes } = corpus();
  const run = changed.find((name) => invokes(name) !== null);
  if (run) return { inert: false, reason: `package.json: the script ${run} is run in CI (${invokes(run)})` };
  return { inert: true, reason: `package.json: only scripts no CI job runs changed (${changed.join(", ")})` };
}

/** An impact map change made only of nonRuntime or docs entries for inert scripts. */
export function impactMapChange(baseText: string | null, headText: string | null, context: {
  map: ImpactMap; graph: SourceGraph; repositoryFiles: readonly string[]; corpus: () => InvocationCorpus;
}): DataChange {
  const base = parse(baseText), head = parse(headText);
  const refuse = (why: string): DataChange => ({ inert: false, reason: `${MAP_PATH}: ${why}` });
  if (!plain(base) || !plain(head)) return refuse("its base or head version cannot be read");
  const beyond = differingKeys(base, head, ["nonRuntime", "docs"]);
  if (beyond.length) return refuse(`${beyond.join(", ")} changed`);
  const added: string[] = [];
  for (const key of ["nonRuntime", "docs"] as const) {
    const before = base[key], after = head[key];
    if (!Array.isArray(before) || !Array.isArray(after) || ![...before, ...after].every((entry) => typeof entry === "string")) return refuse(`${key} is not a list of paths`);
    const removed = before.find((entry) => !after.includes(entry));
    if (removed !== undefined) return refuse(`${key} loses ${removed}`);
    added.push(...(after as string[]).filter((entry) => !before.includes(entry)));
  }
  if (!added.length) return { inert: true, reason: `${MAP_PATH}: no entry added, the rest equal as JSON (layout, order of entries or keys)` };
  const { map, graph } = context;
  const present = new Set(context.repositoryFiles);
  for (const entry of added) {
    const why = (reason: string) => refuse(`the added entry ${entry} ${reason}`);
    if (/[*?{}]/u.test(entry)) return why("is a glob: only a literal path can be proven");
    if (!entry.startsWith("scripts/")) return why("is not under scripts/, where a file runs only when something names or imports it");
    // A text names a file to the scan only with one of these extensions (namedFiles): another one (base.txt read
    // through path.join pieces) could be read by CI unseen.
    if (!NAMEABLE_FILE.test(entry)) return why(`has an extension the CI scan cannot find a name with (${path.posix.extname(entry) || "none"})`);
    if (!present.has(entry)) return why("is not a file of the tree");
    if (matchesAny(entry, map.full)) return why("is a shared input (full)");
    const rule = map.rules.find((candidate) => matchesAny(entry, candidate.paths));
    if (rule) return why(`is covered by the rule ${rule.id}`);
    const importer = [...graph.importers.get(entry) ?? []][0];
    if (importer) return why(`is imported by ${importer}`);
    if (graph.runnerClosure.has(entry)) return why("is loaded by the critical runner");
    const named = context.corpus().files.get(entry);
    if (named) return why(`is run, loaded or named in CI (${named})`);
  }
  return { inert: true, reason: `${MAP_PATH}: only adds scripts no CI job runs, loads or names (${added.join(", ")})` };
}

/** A file as a revision has it; null when git cannot give it. */
export function fileAtRevision(root: string, revision: string, file: string): string | null {
  if (!revision || revision.startsWith("-")) return null;
  const result = spawnSync("git", ["-c", "safe.directory=*", "show", `${revision}:${file}`], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
}

/**
 * The changed package.json and impact map of a pull request, each compared with the version of `base`: whether it
 * is inert, and why. Only those two paths are answered; any error leaves them shared inputs.
 */
export function selectionDataChanges(input: {
  root: string; base: string | null; paths: readonly string[]; map: ImpactMap; graph: SourceGraph; repositoryFiles: readonly string[];
  corpus?: () => InvocationCorpus;
}): Map<string, DataChange> {
  const changes = new Map<string, DataChange>();
  const data = input.paths.filter((file) => file === PACKAGE_JSON || file === MAP_PATH);
  if (!data.length) return changes;
  let built: InvocationCorpus | undefined;
  const corpus = input.corpus ?? (() => (built ??= ciCorpus(input.root, input.map, input.graph, input.repositoryFiles)));
  for (const file of data) {
    try {
      if (!input.base) throw new Error("no base revision to compare with");
      const baseText = fileAtRevision(input.root, input.base, file);
      let headText: string | null = null;
      try { headText = fs.readFileSync(path.join(input.root, file), "utf8"); } catch { /* deleted: unreadable head */ }
      changes.set(file, file === PACKAGE_JSON
        ? packageJsonChange(baseText, headText, corpus)
        : impactMapChange(baseText, headText, { ...input, corpus }));
    } catch (error) {
      changes.set(file, { inert: false, reason: `${file}: cannot be compared with its base (${(error as Error).message})` });
    }
  }
  return changes;
}
