// Impact-based selection of the TesterArmy critical journeys for one change.
// Runs with plain Node (type stripping, no npm install): node builtins only and
// erasable TypeScript syntax. Contract and fail-safe rules:
// docs/testing/tester-army-ci.md, sections "Sélection par impact des parcours critical" and "Report des parcours prouvés".
//
// Decision, per changed path (git diff --name-only --no-renames base...head):
// 1. docs globs skip both events, except fixtures explicitly used by a journey. On push, anything
//    else runs the full suite;
// 2. full globs, or a file the critical runner itself imports: full suite; on a pull request, package.json and
//    this map unless their base version proves the change inert (selection-data-diff.ts);
// 3. otherwise the reverse closure of the path (files that import it, and for
//    an API route the files whose code names its /api/... path) is walked:
//    - a member under a full glob (outside escalationExcluded): full suite;
//    - every rule a member matches adds its journeys, a journey adds itself;
//    - an entry point of the closure (nothing loads it) that no rule, full or
//      nonRuntime glob covers: full suite, since nothing maps its impact;
// 4. no rule hit and only nonRuntime entry points: nothing (pull request).
// Any git or map error, an empty diff or an unknown event also gives "full",
// and so does a journey of the CI critical suite (journey-selections.mjs) that
// no rule of the map reaches: no source change would ever select it.
//
// Full-only journeys (the takeoff journeys, which only the full selection of
// journey-selections.mjs runs) are a second set, run by the army-takeoff
// job of e2e-army-critical.yml: on a pull request, those its paths reach; all
// of them whenever the critical decision is "full" (unsure, forced, other
// event), listed from the working tree so an unlisted one still runs; none on
// a push, whose own check stays the critical suite (the full campaign of main
// that follows the push, and the nightly one, run them: e2e-army-full.yml).
// They are split into their own shards (army-shards.json
// suite "takeoff"), one army-takeoff-shard job each, at 1 worker as in the full
// suite where they are qualified.
//
// Parallel jobs (army-shards.json, docs/testing/tester-army-ci.md, "Jobs
// parallèles"): the critical files, or the whole critical suite listed from
// journey-selections.mjs, are split into disjoint shards, each with the login
// setup and an authenticated journey, by longest measured duration first;
// `--plan full` splits the nightly full selection the same way. A file is
// never cut. A list the runner would refuse or that cannot be established is
// one unsharded shard running the runner's own whole suite.
import { spawnSync } from "node:child_process";
import { createHash, hash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CRITICAL_JOURNEY_FILE, FULL_JOURNEY_FILE, FULL_ONLY_JOURNEY_FILE } from "./journey-files.mjs";
import { selectionDataChanges, type DataChange } from "./selection-data-diff.ts";
import { durationWarnings } from "./file-durations.ts";
import { FULL_SELECTION, LOCAL_BUSINESS_SUITE, LOGIN_SETUP, TAKEOFF_JOURNEYS } from "./journey-selections.mjs";
import {
  LEDGER_SUITES, MERGE_BASES_FILE, RUNS_FILE, RUNTIME, SOURCES_FILE, ledgerPath, pairKey, readLedger, trustedEntries, type EarlierRun, type LedgerEntry, type LedgerSuite,
} from "./carry-ledger.ts";

export type ImpactRule = { id: string; note?: string; paths: string[]; journeys: string[] };
/** army-impact-map.json as stored: the roles of a few journeys and the hand-curated globs and rules, never the journey lists. */
export type StoredImpactMap = Omit<ImpactMap, "suite" | "fullOnly"> & {
  suite: Pick<ImpactMap["suite"], "anchor" | "anonymous">;
  fullOnly: Pick<ImpactMap["fullOnly"], "note">;
};
/** The map with the journeys journey-selections.mjs selects in a tree (withSuiteJourneys). */
export type ImpactMap = {
  schemaVersion: number;
  /** The journeys of the CI critical suite (its local business selection), its login setup, anchor and anonymous journeys. */
  suite: { journeys: string[]; setup: string; anchor: string; anonymous: string[] };
  /** The takeoff journeys, which only the full selection runs. */
  fullOnly: { note?: string; journeys: string[] };
  docs: string[];
  nonRuntime: string[];
  full: string[];
  runnerEntries: string[];
  graph: {
    sourceRoots: string[];
    extraFiles: string[];
    apiRouteRoot: string;
    apiCallers: string[];
    apiCallersExcluded: string[];
    importersExcluded: string[];
    escalationExcluded: string[];
  };
  groups: Record<string, string[]>;
  rules: ImpactRule[];
};
export type PathClass = "docs" | "full" | "journeys" | "known-unexercised" | "non-runtime" | "unmapped";
export type PathDecision = { path: string; class: PathClass; reason: string; journeys?: string[]; rules?: string[] };
export type FullOnlySelection = {
  /** "all" and "files" both list their files explicitly, login setup included. */
  mode: "none" | "all" | "files";
  reason: string;
  files: string[];
};
export type ShardSuite = "critical" | "full" | "takeoff";
/** scripts/tester-army/army-shards.json: measured seconds per journey file and each suite's limits. */
export type ShardDurations = {
  schemaVersion: number;
  note?: string;
  measured?: string[];
  defaultSeconds: number;
  /**
   * Groups of journey files that never share a shard, whatever their durations: each file starts its own cold
   * development server, and the workers of one shard would compile two of them at once on one runner.
   */
  neverTogether?: string[][];
  /** Journey files that compile a private Next dev server; report any that share a shard. */
  coldServers?: string[];
  /**
   * Journey files that switch a database-wide setting on while their journeys run (activateOwnedPlanDispatch: the
   * takeoff's automatic start and one analysis per plan). Where the shards of a suite run several workers, each of
   * them has a shard of its own: a journey of another file running beside it would read a setting it did not set.
   */
  aloneInShard?: string[];
  suites: Record<ShardSuite, { maxShards: number; secondsPerShard: number; partialSecondsPerShard?: number; workers: number }>;
  seconds: Record<string, number>;
};
export type PlannedShard = { shard: number; total: number; files: string[]; seconds: number; costSeconds?: number; scenarios?: string[] };
export type ShardPlan = {
  schemaVersion: "army-shard-plan-1";
  suite: ShardSuite;
  reason: string;
  /** Every file the shards run together, login setup included; empty: one shard runs the runner's own whole suite. */
  files: string[];
  /** E2E_ARMY_WORKERS of every shard; null when the durations file is unreadable. */
  workers: number | null;
  durationsSha256: string | null;
  shards: PlannedShard[];
  /** The partial PR budget split a selection that fits one shard at the full campaign budget. */
  fitsSingleCampaignShard?: true;
  warnings?: string[];
  /** Full suite only: its development phase in its own job, on the single shard's stack, or not at all (--grep). */
  development?: "separate" | "in-shard" | "none";
};
export type Selection = {
  schemaVersion: "army-impact-selection-4";
  event: string;
  base: string | null;
  head: string | null;
  mapSha256: string | null;
  /** Critical journeys (army-critical shard jobs). */
  mode: "none" | "full" | "files";
  reason: string;
  files: string[];
  /** Full-only journeys (army-takeoff job). */
  fullOnly: FullOnlySelection;
  /** The critical journeys split into parallel jobs (empty for "none"). */
  shards: ShardPlan;
  /** Files whose complete native declarations are verified by the Calc journeys receipt. */
  shared?: string[];
  /** The full-only journeys split into parallel army-takeoff-shard jobs (empty for "none"). */
  takeoffShards: ShardPlan;
  changedPaths: PathDecision[];
  /** Present when the army-select job asked the decision model (--decision): what it left out, or why it was not applied. */
  decision?: AppliedDecision;
  /**
   * A pull request's run (--pr-head): the head its ledger records, and whether the ledger of an earlier run of the
   * pull request (--carry) removed journeys from this selection. The check jobs write their ledger from it.
   */
  carryOver?: CarryOver;
  /** The journey files proven earlier on this pull request that nothing changed since reaches: they do not run. */
  carried?: CarriedJourney[];
};
export type CarriedJourney = { file: string; suite: LedgerSuite; provenAt: Omit<LedgerEntry, "file" | "suite"> };
export type CarryOver = {
  /** The pull request head the merge commit tested (its second parent): the head of this run's ledger entries. */
  head: string;
  /** The tree this run tests (the army-select checkout's): the tree of this run's ledger entries. */
  tree?: string;
  /** The runner the shards of this run use (--runtime): the runtime of this run's ledger entries. */
  runtime?: string;
  pullRequest: number | null;
  /** False: nothing was carried, and `reason` says why. */
  applied: boolean;
  reason: string;
  /** Ledger entries refused, one line each (another head, a commit that cannot be fetched, a shared path since). */
  dropped: string[];
  /**
   * True when the selection holds the anchor and no valid proof of it was carried: it runs, even alone, through
   * every later removal (the decision model's included).
   */
  anchorStays?: boolean;
};
/** One suite of scripts/tester-army/decision-listing.ts: the journey files the decision model left out entirely. */
export type DecisionSuite = {
  judged: number;
  leftOut: Array<{ file: string; reason: string }>;
  notes: string[];
  /** Why the decision filter did not answer (its warning, or no account of it in the listing); null when it did. */
  failure: string | null;
};
/** What decision-listing.ts writes for --decision. */
export type DecisionListing = {
  schemaVersion: "army-decision-1";
  model: string;
  minPercent: number;
  /** The commit the change was measured from: it must be the selection's base. */
  base: string;
  critical: DecisionSuite | null;
  takeoff: DecisionSuite | null;
};
export type AppliedDecision = {
  model: string | null;
  minPercent: number | null;
  /** False: the selection by impact stands unchanged, and `reason` says why. */
  applied: boolean;
  reason: string;
  leftOut: Array<{ suite: "critical" | "takeoff"; file: string; reason: string }>;
  notes: string[];
};
export type SourceGraph = {
  files: Set<string>;
  /** What each source file imports: the forward edges, for the closure of a runner's entries. */
  imports: Map<string, Set<string>>;
  importers: Map<string, Set<string>>;
  apiCallers: Map<string, Set<string>>;
  /** Modules no browser loads: API handlers, server actions and `server-only` files. */
  serverModules: Set<string>;
  /** Naming a handler can explain its impact. Merely watching an API family cannot. */
  namedApiRoutes: Set<string>;
  runnerClosure: Set<string>;
};

export const MAP_PATH = "scripts/tester-army/army-impact-map.json";
export const SHARDS_PATH = "scripts/tester-army/army-shards.json";
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".css"];
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css",
  "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs"];

// Cache only pure compiled patterns. Repository files, source contents and
// selection decisions must still be read afresh for each invocation.
const globCache = new Map<string, RegExp>();

/** Glob with literal brackets (Next route segments): ** for directories, * within a segment, {a,b}. */
export function globToRegExp(glob: string): RegExp {
  let pattern = globCache.get(glob);
  if (!pattern) {
    pattern = new RegExp(`^${globSource(glob)}$`);
    globCache.set(glob, pattern);
  }
  return pattern;
}

function globSource(glob: string): string {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      const atSegmentStart = index === 0 || glob[index - 1] === "/";
      const next = glob[index + 2];
      if (!atSegmentStart || (next !== undefined && next !== "/")) throw new Error(`Unsupported "**" in glob ${glob}`);
      source += next === "/" ? "(?:[^/]*/)*" : ".*";
      index += next === "/" ? 2 : 1;
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "{") {
      const end = glob.indexOf("}", index);
      if (end === -1 || glob.slice(index + 1, end).includes("{")) throw new Error(`Unbalanced braces in glob ${glob}`);
      source += `(?:${glob.slice(index + 1, end).split(",").map(globSource).join("|")})`;
      index = end;
    } else {
      source += char.replace(/[\\^$.|+()[\]{}]/g, "\\$&");
    }
  }
  return source;
}

export function matchesAny(file: string, globs: readonly string[]): boolean {
  return globs.some((glob) => globToRegExp(glob).test(file));
}

const MODULE_PATTERNS = [
  /\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"'\r\n]+)["']/g,
  /\bimport\s*["']([^"'\r\n]+)["']/g,
  /\bimport\s*\(\s*["'`]([^"'`$\r\n]+)["'`]\s*\)/g,
  /\brequire\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g,
  /\bnew\s+URL\s*\(\s*["'`]([^"'`$\r\n]+)["'`]\s*,\s*import\.meta\.url/g,
  /@import\s+(?:url\(\s*)?["']([^"'\r\n]+)["']/g,
];

/** Module specifiers a file may load: static, side-effect, dynamic, require, worker URL and CSS @import. */
export function scanModuleSpecifiers(text: string): string[] {
  const specifiers = new Set<string>();
  for (const pattern of MODULE_PATTERNS) {
    for (const match of text.matchAll(pattern)) specifiers.add(match[1]);
  }
  return [...specifiers];
}

/** Inferred references may be base URLs: when no handler matches, look for descendants. */
export type ApiReference = { segments: string[]; scope: "endpoint" | "family" | "inferred" };

/** Rooted literal network arguments identify a handler. Globs and computed suffixes only identify a family. */
function browserApiReference(text: string, index: number): ApiReference | null {
  const call = /\bbrowser\s*\.\s*(?:route|unroute|waitForRequest|waitForResponse)\s*\(\s*(["'`])(\*\*)?$/u
    .exec(text.slice(Math.max(0, index - 100), index));
  if (!call) return null;
  const end = text.indexOf(call[1], index);
  if (end < 0) return null;
  const literal = text.slice(index + "/api/".length, end);
  const tail = text.slice(end + 1).trimStart();
  const closed = tail.startsWith(",") || tail.startsWith(")");
  // A method such as replace() can change even the first segment.
  if (!closed && !tail.startsWith("+")) return { segments: [], scope: "family" };
  // Interpolations use the selector's existing URL-parameter rules.
  if (call[1] === "`" && literal.includes("${")) return null;
  const pathname = literal.split(/[?#]/u, 1)[0];
  const parts = pathname.split("/");
  if (literal.includes("\\") || parts.includes("..") || parts.includes(".")) return { segments: [], scope: "family" };
  // A concatenation may complete the final segment.
  if (!closed && pathname === literal) parts.pop();
  const segments: string[] = [];
  for (const part of parts) {
    // The SDK applies the glob to the whole URL: even a single * can consume a query delimiter.
    if (!/^[\w~-][\w.~-]*$/u.test(part)) return { segments, scope: "family" };
    segments.push(part);
  }
  if (!closed) return { segments, scope: "family" };
  // A leading origin glob does not make /api/estimates match its child routes.
  return { segments, scope: call[2] ? "inferred" : "endpoint" };
}

type SourceSyntax = { specifiers: string[]; server: boolean; apiReferences?: ApiReference[] };
const sourceSyntax = new Map<string, SourceSyntax>();

function readSourceSyntax(text: string): SourceSyntax {
  const digest = hash("sha256", text, "base64url");
  let syntax = sourceSyntax.get(digest);
  if (!syntax) {
    // Keep only parsed facts. File contents and the available paths are read
    // again when the selector builds a graph for the current checkout.
    if (sourceSyntax.size >= 8_192) sourceSyntax.clear();
    syntax = { specifiers: scanModuleSpecifiers(text), server: /^\s*(?:import\s+["']server-only["']|["']use server["'])/mu.test(text) };
    sourceSyntax.set(digest, syntax);
  }
  return syntax;
}

/**
 * /api/... paths named in code: ${...}, {param}, [param] and :param are
 * one-segment wildcards. A trailing ${...} may hide a sub-path (a base URL
 * completed elsewhere), so it matches every route below, unless the literal
 * is a direct call argument that ends (or starts its query) right after it. `marker` "/" reads page paths too
 * (calc-v3-outside.ts): the segments then start with the top-level one.
 */
export function scanApiReferences(text: string, marker = "/api/"): ApiReference[] {
  const references: ApiReference[] = [];
  for (let index = text.indexOf(marker); index !== -1; index = text.indexOf(marker, index + marker.length)) {
    // src/app/api/... or http://host/api/... is a file or an absolute URL, not a call path.
    if (index > 0 && /[A-Za-z0-9_$./-]/.test(text[index - 1])) continue;
    if (marker === "/api/") {
      const network = browserApiReference(text, index);
      if (network) {
        references.push(network);
        continue;
      }
    }
    const quote = index > 0 && ["`", "\"", "'"].includes(text[index - 1]) ? text[index - 1] : "";
    let before = index - 2;
    while (before >= 0 && /\s/.test(text[before])) before -= 1;
    const callArgument = quote !== "" && before >= 0 && (text[before] === "(" || text[before] === ",");
    const segments: string[] = [];
    let current = "";
    let wildcard = false;
    let trailing: "interpolation" | "param" | "rest" = "interpolation";
    let cursor = index + marker.length;
    for (; cursor < text.length; cursor += 1) {
      const char = text[cursor];
      if (char === "$" && text[cursor + 1] === "{") {
        let depth = 0;
        for (cursor += 1; cursor < text.length; cursor += 1) {
          if (text[cursor] === "{") depth += 1;
          else if (text[cursor] === "}" && --depth === 0) break;
        }
        wildcard = true;
        trailing = "interpolation";
      } else if (char === "/") {
        if (!current && !wildcard) break;
        segments.push(wildcard ? "*" : current);
        current = "";
        wildcard = false;
      } else if (/[A-Za-z0-9_.~-]/.test(char)) {
        current += char;
      } else if ((char === "[" || char === "{" || char === ":") && !current) {
        const close = char === "[" ? "]" : char === "{" ? "}" : "";
        const end = close ? text.indexOf(close, cursor) : cursor;
        if (close && (end === -1 || end - cursor > 64)) break;
        trailing = char === "[" && text.startsWith("...", cursor + 1) ? "rest" : "param";
        if (!close) {
          while (cursor + 1 < text.length && /[A-Za-z0-9_]/.test(text[cursor + 1])) cursor += 1;
        } else cursor = end;
        wildcard = true;
      } else break;
    }
    const trailingSlash = !current && !wildcard;
    if (current || wildcard) segments.push(wildcard ? "*" : current);
    // The API family is always literal in this repository; /api/${id}/... is a
    // third-party URL (the Sentry store endpoint), not one of our routes.
    if (segments.length === 0 || segments[0] === "*") continue;
    const closed = callArgument && (text[cursor] === quote || text[cursor] === "?");
    const oneSegment = wildcard && (trailing === "param" || (trailing === "interpolation" && closed));
    // [collection, ...children] may be joined into a URL even when the collection itself has a handler.
    const arrayBase = marker === "/api/" && quote !== "" && text[before] === "[" && text[cursor] === quote
      && /^\s*,\s*\.\.\./u.test(text.slice(cursor + 1));
    const family = trailingSlash || arrayBase || (segments.at(-1) === "*" && !oneSegment);
    references.push({ segments, scope: family ? "family" : "inferred" });
  }
  return references;
}

function routeSegments(file: string, apiRouteRoot: string): string[] | undefined {
  const match = new RegExp(`^${apiRouteRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(.+)/route\\.(?:ts|tsx|js|mjs)$`).exec(file);
  return match ? match[1].split("/") : undefined;
}

export function referenceMatchesRoute(reference: ApiReference, route: string[], asPrefix: boolean): boolean {
  for (let index = 0; index < reference.segments.length; index += 1) {
    const segment = route[index];
    if (segment === undefined) return false;
    if (segment.startsWith("[...") || segment.startsWith("[[...")) return true;
    const wanted = reference.segments[index];
    if (wanted !== "*" && !segment.startsWith("[") && segment !== wanted) return false;
  }
  if (asPrefix || reference.scope === "family") return true;
  const rest = route.slice(reference.segments.length);
  return rest.length === 0 || (rest.length === 1 && rest[0].startsWith("[[..."));
}

function git(root: string, args: string[], timeout?: number) {
  return spawnSync("git", ["-c", "safe.directory=*", ...args], {
    cwd: root, encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true, ...(timeout ? { timeout } : {}),
  });
}

/** Tracked and untracked (not ignored) files of the working tree, POSIX paths. */
export function listRepositoryFiles(root: string): string[] {
  const result = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (result.status !== 0) throw new Error("git ls-files failed.");
  return result.stdout.toString("utf8").split("\0").filter((file) => file && fs.existsSync(path.join(root, file)));
}

function resolveSpecifier(from: string, specifier: string, files: Set<string>): string | undefined {
  let base: string;
  if (specifier.startsWith("@/")) base = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith("./") || specifier.startsWith("../")) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  else return undefined;
  base = base.replace(/[?#].*$/, "");
  for (const suffix of RESOLVE_SUFFIXES) if (files.has(`${base}${suffix}`)) return `${base}${suffix}`;
  const typescript = base.replace(/\.(m|c)?js$/, ".$1ts");
  for (const candidate of [typescript, `${base.replace(/\.js$/, "")}.tsx`]) if (files.has(candidate)) return candidate;
  return undefined;
}

export function buildSourceGraph(root: string, map: ImpactMap, repositoryFiles = listRepositoryFiles(root)): SourceGraph {
  const files = new Set(repositoryFiles);
  const sources = repositoryFiles.filter((file) =>
    SOURCE_EXTENSIONS.includes(path.posix.extname(file)) &&
    (map.graph.extraFiles.includes(file) || map.graph.sourceRoots.some((sourceRoot) => file.startsWith(`${sourceRoot}/`))));
  const routes = repositoryFiles.flatMap((file) => {
    const segments = routeSegments(file, map.graph.apiRouteRoot);
    return segments ? [{ file, segments }] : [];
  });
  const imports = new Map<string, Set<string>>();
  const importers = new Map<string, Set<string>>();
  const apiCallers = new Map<string, Set<string>>();
  const serverModules = new Set(routes.map(route => route.file));
  const namedApiRoutes = new Set<string>();
  const link = (edges: Map<string, Set<string>>, key: string, value: string) => {
    let set = edges.get(key);
    if (!set) edges.set(key, set = new Set());
    set.add(value);
  };
  for (const file of sources) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const syntax = readSourceSyntax(text);
    if (syntax.server) serverModules.add(file);
    for (const specifier of syntax.specifiers) {
      const target = resolveSpecifier(file, specifier, files);
      if (!target || target === file) continue;
      link(imports, file, target);
      if (!matchesAny(file, map.graph.importersExcluded)) link(importers, target, file);
    }
    if (path.posix.extname(file) === ".css" || !matchesAny(file, map.graph.apiCallers) ||
      matchesAny(file, map.graph.apiCallersExcluded)) continue;
    for (const reference of (syntax.apiReferences ??= scanApiReferences(text))) {
      let matched = routes.filter((route) => referenceMatchesRoute(reference, route.segments, false));
      const named = reference.scope !== "family" && matched.length > 0;
      // A base constant ("/api/takeoff") followed by a computed suffix.
      if (matched.length === 0 && reference.scope === "inferred") {
        matched = routes.filter((route) => referenceMatchesRoute(reference, route.segments, true));
      }
      for (const route of matched) {
        if (route.file === file) continue;
        link(apiCallers, route.file, file);
        if (named && reference.segments.every((part, i) => part !== "*" || route.segments[i]?.startsWith("["))) {
          namedApiRoutes.add(route.file);
        }
      }
    }
  }
  const runnerClosure = new Set<string>();
  const pending = map.runnerEntries.filter((file) => files.has(file));
  while (pending.length) {
    const file = pending.pop()!;
    if (runnerClosure.has(file)) continue;
    runnerClosure.add(file);
    for (const target of imports.get(file) ?? []) pending.push(target);
  }
  return { files, imports, importers, apiCallers, serverModules, namedApiRoutes, runnerClosure };
}

/**
 * The file and every file that loads it or names its API route, transitively.
 * A shared module that names a route (a contract, a link) answers for the browser code that calls it. The server
 * modules importing that contract never call the route, so a change behind the route stops there: followed as if they
 * did, 840 product files reached the login setup, and with it the whole suite, through up to thirty modules.
 */
export function reverseClosure(graph: SourceGraph, file: string): Set<string> {
  const closure = new Set<string>();
  const browserOnly = new Set<string>();
  const pending: [string, boolean][] = [[file, false]];
  while (pending.length) {
    const [current, browser] = pending.pop()!;
    if (closure.has(current) || (browser && browserOnly.has(current))) continue;
    (browser ? browserOnly : closure).add(current);
    for (const next of graph.importers.get(current) ?? []) {
      if (!browser || !graph.serverModules.has(next)) pending.push([next, browser]);
    }
    for (const next of graph.apiCallers.get(current) ?? []) pending.push([next, !graph.serverModules.has(next)]);
  }
  return new Set([...closure, ...browserOnly]);
}

/** Group, anchor and wildcard references expanded to journey files; "*" is every critical and full-only journey. */
export function expandJourneys(map: ImpactMap, references: readonly string[], seen = new Set<string>()): string[] {
  const journeys = new Set<string>();
  for (const reference of references) {
    if (reference === "*") [...map.suite.journeys, ...map.fullOnly.journeys].forEach((journey) => journeys.add(journey));
    else if (reference === "@anchor") journeys.add(map.suite.anchor);
    else if (reference.startsWith("@")) {
      const name = reference.slice(1);
      const group = map.groups[name];
      if (!group) throw new Error(`Unknown journey group ${reference}.`);
      if (seen.has(name)) throw new Error(`Recursive journey group ${reference}.`);
      expandJourneys(map, group, new Set([...seen, name])).forEach((journey) => journeys.add(journey));
    } else journeys.add(reference);
  }
  return [...journeys];
}

/** The journey files of a tree that a list of journey-selections.mjs runs, sorted. */
export function selectionJourneys(globs: readonly string[], repositoryFiles: readonly string[]): string[] {
  return repositoryFiles.filter((file) => matchesAny(file, globs)).sort();
}

/**
 * The stored map with the journeys of a tree: the CI critical suite (the CI stack is loopback) and the takeoff
 * journeys. A list stored in the map is refused: it would be ignored, and go stale while it still looks authoritative.
 */
export function withSuiteJourneys(stored: StoredImpactMap, repositoryFiles: readonly string[]): ImpactMap {
  const lists = [...["journeys", "setup"].filter((key) => key in stored.suite).map((key) => `suite.${key}`),
    ...["journeys", "globs"].filter((key) => key in stored.fullOnly).map((key) => `fullOnly.${key}`)];
  if (lists.length) throw new Error(`${MAP_PATH} stores ${lists.join(", ")}: journey-selections.mjs and the tree give them.`);
  return {
    ...stored,
    suite: { ...stored.suite, setup: LOGIN_SETUP, journeys: selectionJourneys(LOCAL_BUSINESS_SUITE, repositoryFiles) },
    fullOnly: { ...stored.fullOnly, journeys: selectionJourneys([TAKEOFF_JOURNEYS], repositoryFiles) },
  };
}

/**
 * Problems that make the map unusable, including a journey of the critical
 * suite or a takeoff journey that no rule reaches (a "*" rule aside): only an
 * edit of that journey file would select it.
 */
export function validateImpactMap(map: ImpactMap, exists: (file: string) => boolean): string[] {
  const problems: string[] = [];
  const suite = new Set(map.suite.journeys);
  const known = new Set([...suite, ...map.fullOnly.journeys]);
  if (map.schemaVersion !== 1) problems.push(`Unsupported map schemaVersion ${map.schemaVersion}.`);
  for (const journey of map.fullOnly.journeys) {
    if (suite.has(journey)) problems.push(`${journey} is both a critical and a full-only journey.`);
    // The army-takeoff job hands these paths to the runner's full --files.
    if (!FULL_ONLY_JOURNEY_FILE.test(journey)) problems.push(`The runner's full --files refuses the full-only journey ${journey}.`);
  }
  if (!FULL_ONLY_JOURNEY_FILE.test(map.suite.setup)) problems.push(`The runner's full --files refuses the login setup ${map.suite.setup}.`);
  for (const file of [map.suite.setup, map.suite.anchor, ...map.suite.anonymous, ...map.runnerEntries]) {
    if (!exists(file)) problems.push(`Map points to a missing file: ${file}.`);
  }
  for (const file of [map.suite.setup, map.suite.anchor, ...map.suite.anonymous]) {
    if (!suite.has(file)) problems.push(`${file} is not a suite journey.`);
  }
  if (map.suite.anonymous.includes(map.suite.anchor)) problems.push("The anchor journey must be authenticated.");
  const globs = [...map.docs, ...map.nonRuntime, ...map.full, ...map.rules.flatMap((rule) => rule.paths),
    ...map.graph.apiCallers, ...map.graph.apiCallersExcluded, ...map.graph.importersExcluded, ...map.graph.escalationExcluded];
  for (const glob of globs) {
    try { globToRegExp(glob); } catch (error) { problems.push((error as Error).message); }
  }
  const ids = new Set<string>();
  const reached = new Set<string>();
  for (const rule of map.rules) {
    if (ids.has(rule.id)) problems.push(`Duplicate rule id ${rule.id}.`);
    ids.add(rule.id);
    try {
      for (const journey of expandJourneys(map, rule.journeys)) {
        if (!known.has(journey)) problems.push(`Rule ${rule.id} points to ${journey}, which is not a suite journey.`);
        if (!rule.journeys.includes("*")) reached.add(journey);
      }
    } catch (error) { problems.push(`Rule ${rule.id}: ${(error as Error).message}`); }
  }
  for (const journey of known) {
    if (journey !== map.suite.setup && !reached.has(journey)) problems.push(`No rule of the map reaches the journey ${journey}.`);
  }
  for (const [name, members] of Object.entries(map.groups)) {
    try { expandJourneys(map, [`@${name}`]); } catch (error) { problems.push((error as Error).message); }
    for (const member of members) if (!member.startsWith("@") && !known.has(member)) problems.push(`Group ${name} lists ${member}, which is not a suite journey.`);
  }
  return problems;
}

type FileImpact = { rules: string[]; journeys: string[] };

/**
 * Rules a single file matches, and their journeys; a critical or full-only
 * journey file selects itself. A nonRuntime file (a colocated test under a
 * mapped route folder, for example) matches no rule: the app never loads it,
 * its importers still count.
 */
function fileImpact(map: ImpactMap, file: string, cache: Map<string, FileImpact>): FileImpact {
  let impact = cache.get(file);
  if (!impact) {
    const self = map.suite.journeys.includes(file) || map.fullOnly.journeys.includes(file);
    const rules = self || !matchesAny(file, map.nonRuntime) ? map.rules.filter((rule) => matchesAny(file, rule.paths)) : [];
    impact = {
      rules: [...(self ? ["journey-file"] : []), ...rules.map((rule) => rule.id)],
      journeys: [...(self ? [file] : []), ...expandJourneys(map, rules.flatMap((rule) => rule.journeys))],
    };
    cache.set(file, impact);
  }
  return impact;
}

/** An entry point of the graph: nothing (but tests) loads it and no code names its API route. */
export function isEntryPoint(graph: SourceGraph, file: string): boolean {
  return !graph.importers.get(file)?.size && !graph.namedApiRoutes.has(file);
}

/** Why a path named by a `full` glob of the map, or loaded by the runner itself, runs every journey. */
export const SHARED_CORE_REASON = "shared core (full glob)";
export const RUNNER_REASON = "imported by the critical runner";
/** Data of the selection itself: a change to it runs every journey by impact and is no reason to keep the model out. */
export const SELECTION_DATA = ["scripts/tester-army/army-impact-map.json", "scripts/tester-army/army-shards.json"];

// The preview is a leaf of the estimate editor. Re-audit the mapping when it gains a consumer.
export const PASTE_TABLE = "src/components/estimates/PastePreviewRowsTable.tsx";
export const PASTE_REGRESSION = "e2e/army/local/legacy-clipboard-parity.e2e.ts";
export const PASTE_JOURNEYS = [
  PASTE_REGRESSION, "e2e/army/critical/numeric-entry.e2e.ts", "e2e/army/critical/numeric-entry-v3.e2e.ts",
  "e2e/army/local/engine-v3-editor-actions.e2e.ts", "e2e/army/local/engine-v3-import-optima.e2e.ts",
  "e2e/army/local/estimate-batch-client.e2e.ts",
];
const previewDialog = "src/components/estimates/PastePreviewDialog.tsx";
const editorTable = "src/components/estimates/EstimateEditorTable.tsx";
const editorPage = "src/components/estimates/editor/EstimateEditorPage.tsx";
const editorRoute = "src/app/dashboard/estimates/[versionId]/edit/page.tsx";
const polishFixture = "e2e/fixtures/ui-polish.tsx";
const previewConsumers: Record<string, string[]> = {
  [PASTE_TABLE]: [previewDialog], [previewDialog]: [editorTable, PASTE_TABLE],
  [editorTable]: [editorPage, polishFixture], [editorPage]: [editorRoute], [editorRoute]: [], [polishFixture]: [],
};

export function hasAuditedPasteConsumers(graph: SourceGraph, file: string): boolean {
  if (file !== PASTE_TABLE || !PASTE_JOURNEYS.every((journey) => graph.files.has(journey))) return false;
  return Object.entries(previewConsumers).every(([member, expected]) => {
    const importers = graph.importers.get(member);
    return graph.files.has(member) && !graph.apiCallers.get(member)?.size && (importers?.size ?? 0) === expected.length &&
      expected.every((consumer) => importers?.has(consumer));
  });
}

export function classifyPath(map: ImpactMap, graph: SourceGraph, file: string, event: string,
  cache = new Map<string, FileImpact>()): PathDecision {
  const journeyFixture = file.startsWith("docs/test-fixtures/") && fileImpact(map, file, cache).journeys.length > 0;
  if (!journeyFixture && matchesAny(file, map.docs)) return { path: file, class: "docs", reason: "documentation" };
  if (event !== "pull_request") return { path: file, class: "full", reason: "push: only a documentation change skips the suite" };
  if (matchesAny(file, map.full)) return { path: file, class: "full", reason: SHARED_CORE_REASON };
  if (graph.runnerClosure.has(file)) return { path: file, class: "full", reason: RUNNER_REASON };
  if (hasAuditedPasteConsumers(graph, file)) {
    const journeys = PASTE_JOURNEYS.filter((journey) => map.suite.journeys.includes(journey) || map.fullOnly.journeys.includes(journey));
    if (journeys.includes(PASTE_REGRESSION)) return { path: file, class: "journeys", reason: "audited paste preview consumers", journeys };
  }
  const closure = graph.files.has(file) ? reverseClosure(graph, file) : new Set([file]);
  const journeys = new Set<string>();
  const rules = new Set<string>();
  const unmappedEntries: string[] = [];
  for (const member of [...closure].sort()) {
    // A dependency of the shared core (root layout, proxy, auth, calculation
    // engine, journey fixtures) changes every journey. Build tools under
    // escalationExcluded run only their own step and are entry points below.
    if (member !== file && matchesAny(member, map.full) && !matchesAny(member, map.graph.escalationExcluded)) {
      return { path: file, class: "full", reason: `loaded by the shared core ${member}` };
    }
    const impact = fileImpact(map, member, cache);
    impact.rules.forEach((rule) => rules.add(rule));
    impact.journeys.forEach((journey) => journeys.add(journey));
    // Impact stops at entry points (routes, pages, journeys, scripts): each one
    // the change reaches must be known to the map, else nothing proves it.
    if (!impact.rules.length && isEntryPoint(graph, member) &&
      !matchesAny(member, map.nonRuntime) && !matchesAny(member, map.full)) unmappedEntries.push(member);
  }
  if (unmappedEntries.length) {
    return { path: file, class: "unmapped", reason: unmappedReason(unmappedEntries, file, graph) };
  }
  if (!rules.size) return { path: file, class: "non-runtime", reason: "only non-runtime entry points load it" };
  const sorted = [...journeys].sort();
  return sorted.length
    ? { path: file, class: "journeys", reason: `${closure.size} file(s) in its impact closure`, journeys: sorted, rules: [...rules].sort() }
    : { path: file, class: "known-unexercised", reason: "no critical or full-only journey reaches it", rules: [...rules].sort() };
}

function unmappedReason(unmappedEntries: string[], file: string, graph: SourceGraph): string {
  if (unmappedEntries[0] === file) return graph.files.has(file) ? "no map rule covers this entry point" : "deleted or unknown path without a map rule";
  return `reaches the unmapped entry point ${unmappedEntries[0]}${unmappedEntries.length > 1 ? ` (+${unmappedEntries.length - 1})` : ""}`;
}

const PUSH_FULL_ONLY: FullOnlySelection = {
  mode: "none", reason: "push: the post-merge check is the critical suite; the nightly full suite runs the full-only journeys", files: [],
};

/** Problems that make army-shards.json unusable; with the suites' journeys, also the files no suite runs. */
export function validateShardDurations(durations: ShardDurations, journeys?: readonly string[]): string[] {
  const problems: string[] = [];
  if (durations?.schemaVersion !== 1) return [`Unsupported army-shards.json schemaVersion ${durations?.schemaVersion}.`];
  const positive = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
  const integer = (value: unknown, low: number, high: number) => Number.isInteger(value) && (value as number) >= low && (value as number) <= high;
  if (!positive(durations.defaultSeconds)) problems.push("army-shards.json defaultSeconds must be a positive number of seconds.");
  for (const suite of ["critical", "full", "takeoff"] as const) {
    const settings = durations.suites?.[suite];
    if (settings?.partialSecondsPerShard !== undefined && !positive(settings.partialSecondsPerShard)) {
      problems.push(`army-shards.json suite ${suite} needs partialSecondsPerShard above 0 when provided.`);
    }
    if (!integer(settings?.maxShards, 1, 20) || !positive(settings?.secondsPerShard) || !integer(settings?.workers, 1, 4)) {
      problems.push(`army-shards.json suite ${suite} needs maxShards from 1 to 20, secondsPerShard above 0 and workers from 1 to 4.`);
    }
  }
  const known = journeys ? new Set(journeys) : undefined;
  const cold = durations.coldServers ?? [];
  if (!Array.isArray(cold) || cold.some((file) => typeof file !== "string" || !FULL_JOURNEY_FILE.test(file)) || new Set(cold).size !== cold.length) {
    problems.push("army-shards.json coldServers must be a list of distinct journey paths.");
  } else if (known) {
    for (const file of cold) if (!known.has(file)) problems.push(`army-shards.json coldServers lists ${file}, which no suite runs.`);
  }
  const alone = durations.aloneInShard ?? [];
  if (!Array.isArray(alone) || alone.some((file) => typeof file !== "string" || !FULL_JOURNEY_FILE.test(file)) || new Set(alone).size !== alone.length) {
    problems.push("army-shards.json aloneInShard must be a list of distinct journey paths.");
  } else {
    if (known) for (const file of alone) if (!known.has(file)) problems.push(`army-shards.json aloneInShard lists ${file}, which no suite runs.`);
    for (const suite of ["critical", "full", "takeoff"] as const) {
      const settings = durations.suites?.[suite];
      if (settings?.workers > 1 && alone.length >= settings.maxShards) {
        problems.push(`army-shards.json aloneInShard leaves no shard of suite ${suite} to the other journeys: ${alone.length} file(s), ${settings.maxShards} shard(s) at most.`);
      }
    }
  }
  for (const [file, seconds] of Object.entries(durations.seconds ?? {})) {
    if (!positive(seconds)) problems.push(`army-shards.json times ${file} with ${seconds}, not a positive number of seconds.`);
    if (known && !known.has(file)) problems.push(`army-shards.json times ${file}, which no suite runs.`);
  }
  const groups = durations.neverTogether ?? [];
  // The critical and full suites run the local journeys: a group they cannot spread over their shards is refused.
  const spread = Math.min(durations.suites?.critical?.maxShards ?? 1, durations.suites?.full?.maxShards ?? 1);
  if (!Array.isArray(groups) || groups.some((group) => !Array.isArray(group) || group.some((file) => typeof file !== "string"))) {
    return [...problems, "army-shards.json neverTogether must be a list of groups of journey files."];
  }
  const grouped = new Set<string>();
  for (const group of groups) {
    if (group.length < 2 || group.length > spread) {
      problems.push(`army-shards.json neverTogether needs groups of 2 to ${spread} files, one per shard; received ${group.length}.`);
    }
    for (const file of group) {
      if (grouped.has(file)) problems.push(`army-shards.json neverTogether lists ${file} twice.`);
      grouped.add(file);
      if (known && !known.has(file)) problems.push(`army-shards.json neverTogether lists ${file}, which no suite runs.`);
    }
  }
  return problems;
}

/** The neverTogether groups of a usable army-shards.json; none when it cannot be used, as for the shard plans. */
export function neverTogetherGroups(root: string): string[][] {
  return usableShardDurations(root).durations?.neverTogether ?? [];
}

/** The aloneInShard files of a usable army-shards.json; none when it cannot be used, as for the shard plans. */
export function aloneInShardFiles(root: string): string[] {
  return usableShardDurations(root).durations?.aloneInShard ?? [];
}

/** The neverTogether group of each file that has one, by its index in the list. */
function shardGroups(durations: ShardDurations | null): Map<string, number> {
  const groups = new Map<string, number>();
  (durations?.neverTogether ?? []).forEach((group, index) => group.forEach((file) => groups.set(file, index)));
  return groups;
}

export function loadShardDurations(root: string): { durations: ShardDurations; sha256: string } {
  const bytes = fs.readFileSync(path.join(root, SHARDS_PATH));
  return { durations: JSON.parse(bytes.toString("utf8")) as ShardDurations, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** The durations file when it is readable and valid; null otherwise (every plan is then one shard). */
export function usableShardDurations(root: string): { durations: ShardDurations | null; sha256: string | null } {
  try {
    const loaded = loadShardDurations(root);
    return validateShardDurations(loaded.durations).length ? { durations: null, sha256: loaded.sha256 } : loaded;
  } catch {
    return { durations: null, sha256: null };
  }
}

/**
 * Splits a selection into disjoint shards, each with login and an authenticated
 * journey. Place the longest files first on the least-loaded eligible shard,
 * authenticated journeys before anonymous ones.
 * A file is never cut, so an SDK serial group stays whole. The files of a neverTogether
 * group go to different shards: there are at least as many shards as the
 * selection holds files of one group, and a file skips the shards that hold
 * another file of its group. Where the suite runs several workers, a file of aloneInShard
 * has a shard of its own, and the other files share the shards left. A one-shard plan for the whole suite or an unusable
 * file list delegates the selection to the runner. Unusable durations also give one shard.
 */
export function planShards(input: {
  suite: ShardSuite;
  /** The files to run, login setup included. */
  files: readonly string[];
  /** The files are the suite's whole listing: a single shard then runs the runner's own selection instead. */
  wholeSuite: boolean;
  /** Use the shorter budget for a partial pull request selection. */
  partialSelection?: boolean;
  setup: string;
  anonymous: readonly string[];
  /** The runner's --files pattern. */
  accepts: RegExp;
  durations: ShardDurations | null;
  durationsSha256?: string | null;
}): ShardPlan {
  const settings = input.durations?.suites?.[input.suite];
  const plan = (reason: string, shards: string[][], seconds: number[], costs?: number[]): ShardPlan => ({
    schemaVersion: "army-shard-plan-1", suite: input.suite, reason, files: [...new Set(shards.flat())].sort(),
    workers: settings?.workers ?? null, durationsSha256: input.durationsSha256 ?? null,
    shards: shards.map((files, index) => ({ shard: index + 1, total: shards.length, files: [...files].sort(), seconds: seconds[index],
      ...(costs && { costSeconds: costs[index] }) })),
  });
  const whole = (why: string) => plan(`one shard, the runner's own whole suite: ${why}`, [[]], [0]);
  const files = [...new Set(input.files)].sort();
  if (files.length === 0) return whole("no list of its journeys");
  const refused = files.find((file) => !input.accepts.test(file));
  if (refused) return whole(`the runner's --files refuses ${refused}`);
  if (!files.includes(input.setup)) return whole(`the list lacks the login setup ${input.setup}`);
  const business = files.filter((file) => file !== input.setup);
  if (!settings || !input.durations) {
    const why = "no usable measured durations (army-shards.json)";
    return input.wholeSuite ? whole(why) : plan(`one shard: ${why}`, [files], [0]);
  }
  const { defaultSeconds, seconds } = input.durations;
  const weight = (file: string) => seconds[file] ?? defaultSeconds;
  const total = business.reduce((sum, file) => sum + weight(file), 0);
  const anonymous = new Set(input.anonymous);
  // One worker runs a file after another: only several workers put a journey beside a file that switches a setting.
  const switching = new Set(settings.workers > 1 ? input.durations.aloneInShard : []);
  const alone = business.filter((file) => switching.has(file));
  const shared = business.filter((file) => !switching.has(file));
  const authenticated = shared.filter((file) => !anonymous.has(file));
  const groups = shardGroups(input.durations);
  const groupSizes = new Map<number, number>();
  for (const file of shared) {
    const group = groups.get(file);
    if (group !== undefined) groupSizes.set(group, (groupSizes.get(group) ?? 0) + 1);
  }
  const apart = Math.max(1, ...groupSizes.values());
  const secondsPerShard = input.partialSelection ? settings.partialSecondsPerShard ?? settings.secondsPerShard : settings.secondsPerShard;
  const measuredCount = Math.max(1, Math.ceil(shared.reduce((sum, file) => sum + weight(file), 0) / secondsPerShard));
  const sharedCount = shared.length
    ? Math.min(settings.maxShards - alone.length, Math.max(1, authenticated.length), Math.max(measuredCount, apart)) : 0;
  if (shared.length && sharedCount < 1) throw new Error(`No shard is left beside the ${alone.length} file(s) alone in their shard.`);
  const count = sharedCount + alone.length;
  const longestFirst = (list: string[]) => [...list].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
  const bins = Array.from({ length: sharedCount }, () => ({ load: 0, files: [input.setup], groups: new Set<number>() }));
  for (const file of [...longestFirst(authenticated), ...longestFirst(shared.filter((entry) => anonymous.has(entry)))]) {
    const group = groups.get(file);
    const free = bins.filter((bin) => group === undefined || !bin.groups.has(group));
    if (!free.length) throw new Error(`No shard can separate ${file} from its neverTogether group.`);
    let target = free[0];
    for (const bin of free) if (bin.load < target.load) target = bin;
    target.load += weight(file);
    target.files.push(file);
    if (group !== undefined) target.groups.add(group);
  }
  for (const file of longestFirst(alone)) bins.push({ load: weight(file), files: [input.setup, file], groups: new Set<number>() });

  // Start the longest serial journeys on the first prepared runners, without changing file placement.
  const cost = (bin: typeof bins[number]) => Math.max(bin.load / settings.workers, ...bin.files.filter((file) => file !== input.setup).map(weight));
  if (input.wholeSuite && input.suite === "critical") bins.sort((a, b) => cost(b) - cost(a));
  const costs = bins.map(cost);
  const reason = `${count} shard(s), ${total} worker-seconds, ${secondsPerShard} s per shard, at most ${settings.maxShards}` +
    (sharedCount > measuredCount ? `, ${apart} journeys that never share a shard` : "") +
    (alone.length ? `, ${alone.length} journey file(s) alone in their shard` : "") +
    `, peak cost ${Math.max(...costs)} s = max(largest file, total / workers) per shard`;
  const result = plan(reason, count === 1 && input.wholeSuite ? [[]] : bins.map((bin) => bin.files), bins.map((bin) => bin.load), costs);
  // Splitting purely for latency must not change which small PRs ask the decision model to narrow their journeys.
  if (count > 1 && alone.length === 0 && apart === 1 && total <= Math.min(settings.secondsPerShard, DECISION_SKIP_MAX_SECONDS)) {
    result.fitsSingleCampaignShard = true;
  }
  const coldServers = new Set(input.durations.coldServers);
  const warnings = bins.flatMap((bin, index) => {
    const cold = bin.files.filter((file) => coldServers.has(file)).sort();
    return cold.length < 2 ? [] : [`⚠ ${input.suite} shard ${index + 1}/${count} shares ${cold.length} cold Next dev servers: ${cold.join(", ")}.`];
  });
  if (warnings.length) result.warnings = warnings;
  return result;
}

/** One GitHub matrix entry per shard; the files comma-joined (the selector refuses a path with a comma). */
export function shardMatrix(plan: ShardPlan): Array<{ shard: number; total: number; files: string; scenarios?: string }> {
  return plan.shards.map(({ shard, total, files, scenarios }) => ({ shard, total, files: files.join(","),
    ...(scenarios && { scenarios: scenarios.join(",") }) }));
}

type ShardInput = { suiteJourneys: readonly string[] | null; durations: ShardDurations | null; durationsSha256: string | null };

function criticalShards(map: ImpactMap, mode: Selection["mode"], files: string[], input: ShardInput | undefined): ShardPlan {
  const base = { suite: "critical" as const, setup: map.suite.setup, anonymous: map.suite.anonymous, accepts: CRITICAL_JOURNEY_FILE,
    durations: input?.durations ?? null, durationsSha256: input?.durationsSha256 ?? null };
  if (mode === "none") {
    return { schemaVersion: "army-shard-plan-1", suite: "critical", reason: "no critical journey to run", files: [],
      workers: base.durations?.suites?.critical?.workers ?? null, durationsSha256: base.durationsSha256, shards: [] };
  }
  return mode === "files"
    ? planShards({ ...base, files, wholeSuite: false, partialSelection: true })
    : planShards({ ...base, files: input?.suiteJourneys ?? [], wholeSuite: true });
}

/**
 * The full-only journeys split into shards, each a runner full --files run of
 * its files and the login setup. An empty list (fail-safe) is one shard of the
 * runner's own whole full selection, as the unsharded army-takeoff job ran it.
 */
function takeoffShards(setup: string, fullOnly: FullOnlySelection, input: ShardInput | undefined): ShardPlan {
  const durations = input?.durations ?? null;
  if (fullOnly.mode === "none") {
    return { schemaVersion: "army-shard-plan-1", suite: "takeoff", reason: "no full-only journey to run", files: [],
      workers: durations?.suites?.takeoff?.workers ?? null, durationsSha256: input?.durationsSha256 ?? null, shards: [] };
  }
  return planShards({ suite: "takeoff", files: fullOnly.files, wholeSuite: false, partialSelection: fullOnly.mode === "files", setup, anonymous: [], accepts: FULL_ONLY_JOURNEY_FILE,
    durations, durationsSha256: input?.durationsSha256 ?? null });
}

/**
 * The nightly full selection split into shards: listed from its globs
 * (journey-selections.mjs) and the working tree (an unregistered journey is
 * listed too), the development phase in its own job. Filtered (--grep), or a
 * list that cannot be established: one shard of the runner's own selection,
 * which then runs no development phase (--grep) or both phases on its stack.
 */
export function planFullSuite(root: string, options: { repositoryFiles?: string[]; unsharded?: string } = {}): ShardPlan {
  const { durations, sha256 } = usableShardDurations(root);
  const unsharded = (reason: string, development: "in-shard" | "none"): ShardPlan => ({
    schemaVersion: "army-shard-plan-1", suite: "full", reason, files: [], workers: durations?.suites?.full?.workers ?? null,
    durationsSha256: sha256, development, shards: [{ shard: 1, total: 1, files: [], seconds: 0 }],
  });
  if (options.unsharded) return unsharded(`one shard, the runner's own selection: ${options.unsharded}`, "none");
  try {
    const repositoryFiles = options.repositoryFiles ?? listRepositoryFiles(root);
    const { map } = loadImpactMap(root, repositoryFiles);
    const files = repositoryFiles.filter((file) => matchesAny(file, FULL_SELECTION));
    const plan = planShards({ suite: "full", files, wholeSuite: true, setup: map.suite.setup, anonymous: map.suite.anonymous,
      accepts: FULL_JOURNEY_FILE, durations, durationsSha256: sha256 });
    return { ...plan, development: plan.files.length ? "separate" : "in-shard" };
  } catch (error) {
    return unsharded(`fail-safe: ${(error as Error).message}`, "in-shard");
  }
}

export function selectJourneys(input: {
  map: ImpactMap;
  graph: SourceGraph;
  event: string;
  paths: string[];
  /** Why the full suite is forced (army-full label, unverifiable checkout); empty or absent: not forced. */
  forceFull?: string | null;
  base?: string | null;
  head?: string | null;
  mapSha256?: string | null;
  /** The critical suite listing and the measured durations; absent, every plan is one shard. */
  shards?: ShardInput;
  /** package.json and the impact map compared with the base (selection-data-diff.ts); a pull request's only. */
  dataChanges?: ReadonlyMap<string, DataChange>;
}): Selection {
  const { map, graph, event } = input;
  // When the critical decision is unsure, every full-only journey runs too.
  const everyFullOnly = (why: string): FullOnlySelection => event === "push"
    ? PUSH_FULL_ONLY
    : { mode: "all", reason: `every full-only journey: ${why}`, files: [map.suite.setup, ...map.fullOnly.journeys].sort() };
  const selection = (mode: Selection["mode"], reason: string, files: string[], changedPaths: PathDecision[],
    fullOnly: FullOnlySelection = everyFullOnly(reason)): Selection => ({
    schemaVersion: "army-impact-selection-4", event, base: input.base ?? null, head: input.head ?? null,
    mapSha256: input.mapSha256 ?? null, mode, reason, files, fullOnly,
    shards: criticalShards(map, mode, files, input.shards), takeoffShards: takeoffShards(map.suite.setup, fullOnly, input.shards), changedPaths,
  });
  if (input.forceFull) return selection("full", `full suite forced: ${input.forceFull}`, [], []);
  if (event !== "pull_request" && event !== "push") return selection("full", `event ${event || "unknown"} always runs the full suite`, [], []);
  const paths = [...new Set(input.paths)].sort();
  if (paths.length === 0) return selection("full", "no changed path could be determined", [], []);
  const cache = new Map<string, FileImpact>();
  const decisions = paths.map((file): PathDecision => {
    const data = event === "pull_request" ? input.dataChanges?.get(file) : undefined;
    return data ? { path: file, class: data.inert ? "non-runtime" : "full", reason: data.reason } : classifyPath(map, graph, file, event, cache);
  });
  const blocking = decisions.filter((decision) => decision.class === "full" || decision.class === "unmapped");
  if (blocking.length) return selection("full", `${blocking.length} path(s) require the full suite, first: ${blocking[0].path} (${blocking[0].reason})`, [], decisions);
  const reached = new Set(decisions.flatMap((decision) => decision.journeys ?? []));
  const fullOnlyJourneys = new Set(map.fullOnly.journeys);
  const fullOnlyReached = [...reached].filter((journey) => fullOnlyJourneys.has(journey));
  const fullOnly: FullOnlySelection = event === "push"
    ? PUSH_FULL_ONLY
    : fullOnlyReached.length === 0
      ? { mode: "none", reason: "no full-only journey is affected", files: [] }
      : {
        mode: fullOnlyReached.length === fullOnlyJourneys.size ? "all" : "files",
        reason: `${fullOnlyReached.length} of ${fullOnlyJourneys.size} full-only journey files selected`,
        files: [map.suite.setup, ...fullOnlyReached].sort(),
      };
  const journeys = new Set([...reached].filter((journey) => !fullOnlyJourneys.has(journey)));
  if (journeys.size === 0) return selection("none", "no critical journey is affected", [], decisions, fullOnly);
  const anonymous = new Set(map.suite.anonymous);
  journeys.add(map.suite.setup);
  // The runner refuses a run without an authenticated business journey.
  if (![...journeys].some((journey) => journey !== map.suite.setup && !anonymous.has(journey))) journeys.add(map.suite.anchor);
  // A full critical selection runs every takeoff journey too, as any other full one.
  if (map.suite.journeys.every((journey) => journeys.has(journey))) return selection("full", "every critical journey is affected", [], decisions);
  return selection("files", `${journeys.size} of ${map.suite.journeys.length} journey files selected`, [...journeys].sort(), decisions, fullOnly);
}

/**
 * Fail-safe full-only selection: every takeoff journey of the working tree,
 * so one no rule reaches still runs. Nothing listable (unreadable map), or a
 * path the runner's full --files would refuse: empty "all", which the
 * army-takeoff job runs as the whole full selection.
 */
function fullOnlyFailSafe(event: string, map: ImpactMap | undefined, repositoryFiles: readonly string[] | undefined): FullOnlySelection {
  if (event === "push") return PUSH_FULL_ONLY;
  try {
    const journeys = map!.fullOnly.journeys;
    const setup = repositoryFiles!.includes(map!.suite.setup) ? [map!.suite.setup] : [];
    const listed = [...setup, ...journeys].sort();
    if (journeys.length && listed.every((file) => FULL_ONLY_JOURNEY_FILE.test(file))) {
      return { mode: "all", reason: "fail-safe: every full-only journey of the working tree", files: listed };
    }
  } catch { /* nothing listable */ }
  return { mode: "all", reason: "fail-safe: the full-only journeys cannot be listed for the runner; the whole full selection runs", files: [] };
}

/**
 * Maximum combined measured duration (worker-seconds across critical and takeoff)
 * for which a selection already fitting in at most one critical shard and at most
 * one takeoff shard skips the LLM decision model: installing dependencies and
 * waiting for the model costs more wall time than running those journeys directly.
 */
export const DECISION_SKIP_MAX_SECONDS = 250;

/** Why the decision model does not narrow this selection, or null when it may. */
export function decisionSkipped(selection: Selection): string | null {
  if (selection.schemaVersion !== "army-impact-selection-4") return "the selection is unreadable";
  if (selection.event !== "pull_request") return `event ${selection.event || "unknown"}: only a pull request is narrowed`;
  if (!selection.base) return "the selection has no base commit";
  if (/^(?:full suite forced|fail-safe)/u.test(selection.reason)) return selection.reason;
  if (selection.mode === "none" && selection.fullOnly.mode === "none") return "no journey is selected";
  // A path that runs every journey by impact (the shared core, what the runner or the shared core loads) or that
  // the map does not know: a model reading its diff cannot tell which journey it reaches. Only the selection's own
  // data may change beside what the model judges (the filter refuses map edits beyond its rules).
  const core = selection.changedPaths.find((decision) => (decision.class === "full" || decision.class === "unmapped")
    && !SELECTION_DATA.includes(decision.path));
  if (core) return `${core.path} runs every journey (${core.reason})`;
  // The model's small-selection gate uses the campaign budget regardless of how many jobs execute the selection.
  // Never skip a "full" selection or a plan without measured durations (whole-suite / unusable army-shards.json).
  if (selection.mode !== "full") {
    const criticalShardsCount = selection.shards.shards.length;
    const takeoffShardsCount = selection.takeoffShards.shards.length;
    const criticalMeasured = criticalShardsCount === 0
      || (selection.shards.durationsSha256 !== null && selection.shards.shards.every((shard) => shard.files.length > 0));
    const takeoffMeasured = takeoffShardsCount === 0
      || (selection.takeoffShards.durationsSha256 !== null && selection.takeoffShards.shards.every((shard) => shard.files.length > 0));
    const fits = (plan: ShardPlan) => plan.shards.length <= 1 || plan.fitsSingleCampaignShard;
    if (fits(selection.shards) && fits(selection.takeoffShards) && criticalMeasured && takeoffMeasured) {
      const totalSeconds = selection.shards.shards.reduce((sum, shard) => sum + shard.seconds, 0)
        + selection.takeoffShards.shards.reduce((sum, shard) => sum + shard.seconds, 0);
      if (totalSeconds <= DECISION_SKIP_MAX_SECONDS) {
        return `selection already small (${criticalShardsCount} critical shard(s), ${takeoffShardsCount} takeoff shard(s), ${totalSeconds} s <= ${DECISION_SKIP_MAX_SECONDS} s)`;
      }
    }
  }
  return null;
}

/**
 * The keys of the impact map an edit changes besides its rules (and its note), sorted. A change to the shared
 * core, the non-runtime or documentation globs, the suites, groups or graph settings decides what the guards of
 * the decision filter see: the model does not judge such a pull request.
 */
export function mapChangesBeyondRules(before: ImpactMap, after: ImpactMap): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => key !== "rules" && key !== "note"
    && JSON.stringify((before as Record<string, unknown>)[key]) !== JSON.stringify((after as Record<string, unknown>)[key])).sort();
}

function readDecisionSuite(value: unknown): DecisionSuite | null {
  if (value === null) return null;
  const suite = value as Partial<DecisionSuite> | undefined;
  if (!suite || typeof suite.judged !== "number" || !Array.isArray(suite.leftOut) || !Array.isArray(suite.notes) ||
    !(suite.failure === null || typeof suite.failure === "string") ||
    !suite.leftOut.every((entry) => entry && typeof entry.file === "string" && typeof entry.reason === "string") ||
    !suite.notes.every((note) => typeof note === "string")) throw new Error("a suite of the decision listing is unreadable");
  return suite as DecisionSuite;
}

/**
 * The selection less some journey files, by suite (the decision model's exclusions, the carried journeys). It only
 * removes: a file the selection did not hold is ignored, the login setup always stays, and the remaining
 * journeys keep the rules of selectJourneys: the anchor beside anonymous journeys only, no critical journey at
 * all when nothing is left but an anchor the change does not reach itself (and `anchorStays` does not keep). `phrase` words the reasons:
 * `all` when every selected journey of a suite was removed, `some` otherwise. The caller re-plans the shards.
 */
function withoutJourneys(map: ImpactMap, selection: Selection, critical: ReadonlySet<string>, takeoff: ReadonlySet<string>,
  phrase: { all: (count: number) => string; some: (count: number) => string }, anchorStays = false) {
  const setup = map.suite.setup;
  let { mode, reason, files } = selection;
  // A full selection holds every journey of the suite.
  const candidates = selection.mode === "files" ? selection.files : selection.mode === "full" ? map.suite.journeys : [];
  // In the caller's order: the decision model's exclusions are listed as it gave them.
  const removed = [...critical].filter((file) => file !== setup && candidates.includes(file));
  if (removed.length) {
    const removedSet = new Set(removed);
    const journeys = candidates.filter((file) => file !== setup && !removedSet.has(file));
    const anonymous = new Set(map.suite.anonymous);
    // The anchor alone proves nothing the change asked for: it only accompanies other journeys, unless the change
    // itself reaches it or the caller keeps it (a carry-over that found no valid proof of it).
    const anchorReached = anchorStays || selection.changedPaths.some((decision) => decision.journeys?.includes(map.suite.anchor));
    if (journeys.length === 0 || (journeys.every((journey) => journey === map.suite.anchor) && !anchorReached)) {
      mode = "none";
      files = [];
      reason = `no critical journey runs: ${phrase.all(removed.length)} (${selection.reason})`;
    } else {
      // As in selectJourneys: the login setup, and the anchor when no authenticated business journey remains.
      const kept = new Set([...journeys, setup]);
      if (!journeys.some((journey) => !anonymous.has(journey))) kept.add(map.suite.anchor);
      mode = "files";
      files = [...kept].sort();
      reason = `${files.length} of ${map.suite.journeys.length} journey files selected: ${phrase.some(removed.length)} (by impact: ${selection.reason})`;
    }
  }
  // Full-only journeys: an explicit list only (a fail-safe "all" without one is the whole full selection).
  let fullOnly = selection.fullOnly;
  const removedFullOnly = fullOnly.mode === "none" ? [] : [...takeoff].filter((file) => file !== setup && fullOnly.files.includes(file));
  if (removedFullOnly.length) {
    const journeys = fullOnly.files.filter((file) => file !== setup && !removedFullOnly.includes(file));
    fullOnly = journeys.length === 0
      ? { mode: "none", reason: `no full-only journey runs: ${phrase.all(removedFullOnly.length)} (${fullOnly.reason})`, files: [] }
      : { mode: "files", reason: `${journeys.length} full-only journey files selected: ${phrase.some(removedFullOnly.length)} (by impact: ${fullOnly.reason})`,
        files: [setup, ...journeys].sort() };
  }
  return { mode, reason, files, fullOnly, critical: removed, takeoff: removedFullOnly };
}

/**
 * The selection by impact, less the journey files the decision model left out (decision-listing.ts). It only
 * removes: a file the selection did not hold is ignored, the login setup always stays, and the remaining
 * journeys keep the rules of selectJourneys (setup, anchor). An unreadable listing, another base, a forced or
 * fail-safe selection: the selection stands unchanged and `decision.applied` is false.
 */
export function narrowSelection(input: { map: ImpactMap; selection: Selection; listing: unknown; shards?: ShardInput }): Selection {
  const { map, selection } = input;
  const unchanged = (reason: string, listing?: Partial<DecisionListing>): Selection => ({ ...selection, decision: {
    model: typeof listing?.model === "string" ? listing.model : null, minPercent: typeof listing?.minPercent === "number" ? listing.minPercent : null,
    applied: false, reason, leftOut: [], notes: [] } });
  const skipped = decisionSkipped(selection);
  if (skipped) return unchanged(skipped);
  const listing = input.listing as Partial<DecisionListing> | null | undefined;
  let critical: DecisionSuite | null;
  let takeoff: DecisionSuite | null;
  try {
    if (!listing || listing.schemaVersion !== "army-decision-1" || typeof listing.model !== "string" || typeof listing.minPercent !== "number") {
      throw new Error("the decision listing is unreadable");
    }
    if (listing.base !== selection.base) throw new Error(`the decision listing judged the change since ${String(listing.base)}, not since ${selection.base}`);
    critical = readDecisionSuite(listing.critical);
    takeoff = readDecisionSuite(listing.takeoff);
    // A model that did not answer left nothing out; say so instead of "nothing to leave out".
    const failure = critical?.failure ?? takeoff?.failure;
    if (failure) throw new Error(`the decision model did not answer: ${failure}`);
  } catch (error) {
    return unchanged((error as Error).message, listing ?? undefined);
  }
  const setup = map.suite.setup;
  // The anchor stays with the setup: a selection without an authenticated business journey is refused by the
  // runner before any stack, and some journeys of the suite (the hub's fresh start) use no session of their own.
  const pinned = new Set([setup, map.suite.anchor]);
  // An empty diff runs the full suite; carried over to a list, it keeps the same pin.
  if (selection.changedPaths.some((change) => change.path === PASTE_TABLE) ||
      selection.changedPaths.length === 0 && (selection.mode === "full" || selection.carryOver?.applied === true)) pinned.add(PASTE_REGRESSION);
  // An anchor whose proof the changes since an earlier run invalidated runs even alone: the model judges the pull
  // request's diff, not those changes.
  const anchorStays = selection.carryOver?.anchorStays === true;
  const dropped = new Map((critical?.leftOut ?? []).filter((entry) => !pinned.has(entry.file)).map((entry) => [entry.file, entry.reason]));
  const droppedFullOnly = new Map((takeoff?.leftOut ?? []).filter((entry) => entry.file !== setup).map((entry) => [entry.file, entry.reason]));
  const removal = withoutJourneys(map, selection, new Set(dropped.keys()), new Set(droppedFullOnly.keys()), {
    all: (count) => `the decision model left out the ${count} selected by impact`, some: (count) => `the decision model left out ${count}`,
  }, anchorStays);
  const { mode, reason, files, fullOnly } = removal;
  const leftOut: AppliedDecision["leftOut"] = [
    ...removal.critical.map((file) => ({ suite: "critical" as const, file, reason: dropped.get(file)! })),
    ...removal.takeoff.map((file) => ({ suite: "takeoff" as const, file, reason: droppedFullOnly.get(file)! })),
  ];
  const decision: AppliedDecision = { model: listing!.model!, minPercent: listing!.minPercent!, applied: true,
    reason: leftOut.length ? `${leftOut.length} journey file(s) left out` : "the decision model left out no journey file",
    leftOut, notes: [...(critical?.notes ?? []), ...(takeoff?.notes ?? [])] };
  if (!leftOut.length) return { ...selection, decision };
  return { ...selection, mode, reason, files, fullOnly, shards: criticalShards(map, mode, files, input.shards),
    takeoffShards: takeoffShards(setup, fullOnly, input.shards), decision };
}

/** The paths whose content differs between the tree a proof tested and the tree tested now; null when not verifiable. */
export type ChangedSince = (entry: { base: string; head: string; tree: string }) => string[] | null;

/**
 * The selection less the journey files an earlier run of this pull request proved and that nothing changed since
 * reaches (docs/testing/tester-army-ci.md, "Report des parcours prouvés"). The paths changed since each proof are
 * classified as the pull request's own paths are: a shared path, an unknown one, or a change to the selection,
 * the runner or this workflow carries nothing proven before it; otherwise an entry is carried unless a changed
 * path reaches its journey file. Only a pull request's selection by impact is reduced: a forced or fail-safe
 * selection, another event or no base keeps everything. The selection always records `carryOver` (the head the
 * check jobs write in their ledger) and the carried files, which its shards no longer run.
 */
export function carryOver(input: {
  map: ImpactMap;
  graph: SourceGraph;
  selection: Selection;
  /** The pull request head the merge commit tested. */
  head: string;
  pullRequest: number | null;
  /** The trusted entries of the earlier run's ledgers (carry-ledger.ts trustedEntries). */
  entries: readonly LedgerEntry[];
  /** Why no ledger can be used; null when one was read. */
  unavailable?: string | null;
  /** Entries already refused while reading the ledgers. */
  dropped?: readonly string[];
  /** The runner this run's shards use (--runtime); null when unknown, which carries nothing. */
  runtime: string | null;
  changedSince: ChangedSince;
  shards?: ShardInput;
}): Selection {
  const { map, selection } = input;
  const dropped = [...(input.dropped ?? [])];
  const record = (applied: boolean, reason: string): CarryOver => ({ head: input.head, pullRequest: input.pullRequest, applied, reason, dropped });
  const stand = (reason: string): Selection => ({ ...selection, carryOver: record(false, reason), carried: [] });
  if (selection.event !== "pull_request") return stand(`event ${selection.event || "unknown"}: only a pull request carries proven journeys`);
  if (!selection.base) return stand("the selection has no base commit");
  if (/^(?:full suite forced|fail-safe)/u.test(selection.reason)) return stand(selection.reason);
  if (input.unavailable) return stand(input.unavailable);
  if (!input.runtime) return stand("the runtime of this run is unknown");
  if (!input.entries.length) return stand("no proven journey file to carry");
  const cache = new Map<string, FileImpact>();
  const groups = new Map<string, LedgerEntry[]>();
  for (const entry of input.entries) {
    // Another runner is another environment: the same tree proves nothing there.
    if (entry.runtime !== input.runtime) {
      dropped.push(`${entry.file}: proven on runtime ${entry.runtime}, this run uses ${input.runtime}`);
      continue;
    }
    const key = `${entry.base} ${entry.head} ${entry.tree}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const carried: CarriedJourney[] = [];
  for (const group of groups.values()) {
    const { base, head, tree } = group[0];
    const where = `${group.length} file(s) proven at head ${head.slice(0, 12)} on base ${base.slice(0, 12)}`;
    const paths = input.changedSince({ base, head, tree });
    if (paths === null) {
      dropped.push(`${where}: its tested tree cannot be rebuilt and verified`);
      continue;
    }
    const decisions = [...new Set(paths)].sort().map((file) => classifyPath(map, input.graph, file, "pull_request", cache));
    const blocking = decisions.find((decision) => decision.class === "full" || decision.class === "unmapped");
    if (blocking) {
      dropped.push(`${where}: ${blocking.path} changed since (${blocking.reason})`);
      continue;
    }
    const reached = new Set(decisions.flatMap((decision) => decision.journeys ?? []));
    for (const entry of group) {
      const journeys = entry.suite === "critical" ? map.suite.journeys : map.fullOnly.journeys;
      if (entry.file === map.suite.setup || !journeys.includes(entry.file)) dropped.push(`${entry.file}: not a ${entry.suite} journey of this tree`);
      else if (!reached.has(entry.file)) carried.push({ file: entry.file, suite: entry.suite, provenAt: { base, head, runId: entry.runId, runAttempt: entry.runAttempt, tree, runtime: entry.runtime } });
    }
  }
  const of = (suite: LedgerSuite) => new Set(carried.filter((entry) => entry.suite === suite).map((entry) => entry.file));
  // An anchor the selection holds and that is not carried has no valid proof: it runs, even alone.
  const anchorStays = selection.mode !== "none" && !of("critical").has(map.suite.anchor) &&
    (selection.mode === "full" || selection.files.includes(map.suite.anchor));
  const removal = withoutJourneys(map, selection, of("critical"), of("takeoff"), {
    all: (count) => `the ${count} selected were proven earlier on this pull request and nothing changed since reaches them`,
    some: (count) => `${count} carried over, proven earlier on this pull request and not reached since`,
  }, anchorStays);
  // The anchor may come back beside anonymous journeys: what runs is not carried.
  const running = new Set([...removal.files, ...removal.fullOnly.files]);
  const kept = carried.filter((entry) => !running.has(entry.file)).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const removed = removal.critical.length + removal.takeoff.length;
  const reason = kept.length
    ? `${kept.length} journey file(s) proven earlier on this pull request and not reached since; ${removed} of them would have run`
    : "no journey file proven earlier on this pull request is left unreached";
  const result: Selection = { ...selection, carryOver: { ...record(kept.length > 0, reason), ...(anchorStays ? { anchorStays } : {}) }, carried: kept };
  if (!removed) return result;
  return { ...result, mode: removal.mode, reason: removal.reason, files: removal.files, fullOnly: removal.fullOnly,
    shards: criticalShards(map, removal.mode, removal.files, input.shards), takeoffShards: takeoffShards(map.suite.setup, removal.fullOnly, input.shards) };
}

const COMMIT = /^[0-9a-f]{40}$/u;

/**
 * ChangedSince on this checkout, mergeBases by pairKey: the paths whose content differs between the tree a proof
 * tested and the tree this run tests, so that a merge of the base branch into the pull request counts only what it
 * changed in the tested tree. `git merge-tree` rebuilds both from their base, head and merge base. A rebuild is
 * trusted only when it reproduces a tree that was tested: this checkout's (the merge commit GitHub built for this
 * run) and the one the proof's ledger entry records. GitHub may merge otherwise (several merge bases, another merge
 * engine), and no diff of bases and heads can stand in for the tested trees: a rename on one side moves the other
 * side's change to another path. Unverified, the proof carries nothing (null).
 *
 * What the checkout lacks is fetched from origin, one commit deep. Every git command, fetch or not, ends by
 * `deadline` (epoch ms): the selection is run twice (before and after the decision model), and one deadline bounds
 * both. A command it cuts short, or one it leaves no time for, verifies nothing.
 */
export function gitChangedSince(root: string, current: { base: string; head: string }, mergeBases: Readonly<Record<string, string>>,
  deadline = Date.now() + 60_000): ChangedSince {
  // status null: not run, or stopped at its timeout.
  const local = (args: string[], limit = 15_000) => {
    const left = deadline - Date.now();
    return left > 0 ? git(root, args, Math.min(limit, left)) : { status: null, stdout: Buffer.alloc(0) };
  };
  const present = (revision: string) => local(["rev-parse", "--verify", "--quiet", `${revision}^{commit}`]).status === 0;
  const tree = (mergeBase: string, base: string, head: string) => {
    const result = local(["merge-tree", "--write-tree", "--no-messages", `--merge-base=${mergeBase}`, base, head]);
    const written = result.status === 0 ? result.stdout.toString("utf8").trim() : "";
    return COMMIT.test(written) ? written : null;
  };
  let currentTree: string | null | undefined;
  const testedTree = (currentMergeBase: string) => {
    if (currentTree === undefined) {
      const rebuilt = tree(currentMergeBase, current.base, current.head);
      const checkedOut = local(["rev-parse", "--verify", "--quiet", "HEAD^{tree}"]);
      currentTree = rebuilt !== null && checkedOut.status === 0 && checkedOut.stdout.toString("utf8").trim() === rebuilt ? rebuilt : null;
    }
    return currentTree;
  };
  return (entry) => {
    const provenMergeBase = mergeBases[pairKey(entry)];
    const currentMergeBase = mergeBases[pairKey(current)];
    if (provenMergeBase === undefined || currentMergeBase === undefined || !COMMIT.test(entry.tree)) return null;
    const commits = [entry.base, entry.head, current.base, current.head, provenMergeBase, currentMergeBase];
    if (!commits.every((commit) => COMMIT.test(commit))) return null;
    const missing = [...new Set(commits.filter((commit) => !present(commit)))];
    if (missing.length) local(["fetch", "--quiet", "--no-tags", "--depth=1", "origin", ...missing], 60_000);
    if (!commits.every(present)) return null;
    const tested = testedTree(currentMergeBase);
    if (tested === null || tree(provenMergeBase, entry.base, entry.head) !== entry.tree) return null;
    const result = local(["diff", "--name-only", "--no-renames", "-z", entry.tree, tested]);
    return result.status === 0 ? result.stdout.toString("utf8").split("\0").filter(Boolean) : null;
  };
}

/**
 * The ledgers `carry-ledger.ts fetch` left in a directory: their trusted entries, the entries refused, or why
 * none can be used. Never throws: an unreadable ledger carries nothing.
 */
export function loadCarryLedgers(directory: string, pullRequest: number | null): {
  entries: LedgerEntry[]; dropped: string[]; unavailable: string | null; mergeBases: Record<string, string>;
} {
  const none = (why: string) => ({ entries: [], dropped: [], unavailable: why, mergeBases: {} });
  if (pullRequest === null) return none("no pull request number");
  let runs: EarlierRun[];
  try {
    const value: unknown = JSON.parse(fs.readFileSync(path.join(directory, RUNS_FILE), "utf8"));
    if (!Array.isArray(value) || !value.every((run) => Number.isSafeInteger(run?.id) && typeof run?.headSha === "string" && Number.isSafeInteger(run?.attempt))) throw new Error("unreadable");
    runs = value as EarlierRun[];
  } catch {
    return none("the earlier runs of this pull request could not be listed");
  }
  const readObject = (file: string): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    } catch { return {}; }
  };
  const sources = readObject(SOURCES_FILE);
  const mergeBases = Object.fromEntries(Object.entries(readObject(MERGE_BASES_FILE)).filter((pair): pair is [string, string] =>
    typeof pair[1] === "string" && COMMIT.test(pair[1])));
  const entries: LedgerEntry[] = [];
  const dropped: string[] = [];
  let read = 0;
  for (const suite of LEDGER_SUITES) {
    const file = ledgerPath(directory, suite);
    if (!fs.existsSync(file)) continue;
    read += 1;
    try {
      const ledger = readLedger(JSON.parse(fs.readFileSync(file, "utf8")), suite, pullRequest);
      if (ledger.runId !== sources[suite]) throw new Error(`it names run ${ledger.runId}, downloaded from run ${String(sources[suite])}`);
      const trusted = trustedEntries(ledger, runs);
      entries.push(...trusted.entries);
      dropped.push(...trusted.dropped);
    } catch (error) {
      dropped.push(`${suite} ledger refused: ${(error as Error).message}`);
    }
  }
  return { entries, dropped, unavailable: read ? null : "no earlier run of this pull request left a ledger", mergeBases };
}

/** The stored map with the journeys of the tree (withSuiteJourneys); sha256 identifies the stored file. */
export function loadImpactMap(root: string, repositoryFiles: readonly string[] = listRepositoryFiles(root)): { map: ImpactMap; sha256: string } {
  const bytes = fs.readFileSync(path.join(root, MAP_PATH));
  return { map: withSuiteJourneys(JSON.parse(bytes.toString("utf8")) as StoredImpactMap, repositoryFiles),
    sha256: createHash("sha256").update(bytes).digest("hex") };
}

function changedPathsFromGit(root: string, base: string, head: string): string[] {
  for (const revision of [base, head]) {
    if (!revision || /^0+$/.test(revision) || git(root, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`]).status !== 0) {
      throw new Error(`Revision ${revision || "(empty)"} is not available in this checkout.`);
    }
  }
  const result = git(root, ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`]);
  if (result.status !== 0) throw new Error(`git diff ${base}...${head} failed.`);
  return result.stdout.toString("utf8").split("\0").filter(Boolean);
}

export type SelectionRequest = {
  event: string;
  base?: string | null;
  head?: string;
  /** Changed paths; absent, read from pathsFile, else git diff base...head. */
  paths?: string[];
  pathsFile?: string;
  forceFull?: string | null;
  /** The working tree's files; absent, git ls-files lists them. */
  repositoryFiles?: string[];
  /** The decision listing of decision-listing.ts: narrows a pull request's selection, never widens it. */
  decisionFile?: string;
  /** A pull request's head (the merge commit's second parent): the selection then records carryOver for the ledgers. */
  prHead?: string | null;
  pullRequest?: number | null;
  /** The directory of carry-ledger.ts fetch: the journeys proven earlier on the pull request and not reached since do not run. */
  carryDirectory?: string;
  /** The runner the shards use (CI_LARGE_RUNNER or its default): a proof made on another runner is not carried. */
  runtime?: string | null;
  /** Epoch ms by which every git command of the carry-over ends (gitChangedSince); past it, nothing is carried. */
  carryDeadline?: number;
  /** Tests: what changed since an entry, instead of git. */
  changedSince?: ChangedSince;
};

/** The command line decision: map checked against the working tree, then selection; any error selects the full suite. */
export function selectFromRepository(root: string, request: SelectionRequest): Selection {
  const { event } = request;
  const base = request.base ?? null;
  const head = request.head ?? "HEAD";
  const givenPaths = request.paths !== undefined || request.pathsFile !== undefined;
  let loadedMap: ImpactMap | undefined;
  let repositoryFiles = request.repositoryFiles;
  try {
    repositoryFiles ??= listRepositoryFiles(root);
    const { map, sha256 } = loadImpactMap(root, repositoryFiles);
    loadedMap = map;
    const present = new Set(repositoryFiles);
    const problems = validateImpactMap(map, (file) => present.has(file));
    if (problems.length) {
      throw new Error(`Invalid impact map: ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}`);
    }
    const forceFull = request.forceFull ?? null;
    const paths = forceFull || (event !== "pull_request" && event !== "push")
      ? []
      : request.paths ?? (request.pathsFile
        ? fs.readFileSync(request.pathsFile, "utf8").split(/[\0\r\n]+/).map((file) => file.trim()).filter(Boolean)
        : changedPathsFromGit(root, base ?? "", head));
    const durations = usableShardDurations(root);
    const shards = { suiteJourneys: map.suite.journeys, durations: durations.durations, durationsSha256: durations.sha256 };
    const graph = buildSourceGraph(root, map, repositoryFiles);
    const dataChanges = event === "pull_request" ? selectionDataChanges({ root, base, paths, map, graph, repositoryFiles }) : undefined;
    let selection = selectJourneys({ map, graph, event, paths, forceFull, base, head: givenPaths ? null : head, mapSha256: sha256, shards, dataChanges });
    if (request.prHead) {
      // Before the decision model, which is then not asked about the carried journeys.
      const pullRequest = request.pullRequest ?? null;
      const ledgers = request.carryDirectory === undefined
        ? { entries: [], dropped: [], unavailable: "no ledger was read (label army-full, or not asked)", mergeBases: {} }
        : loadCarryLedgers(request.carryDirectory, pullRequest);
      const { mergeBases, ...read } = ledgers;
      const byImpact = selection;
      // This run's own tested tree, recorded for its ledger even when the carry-over fails: a local read, bounded on
      // its own so it never holds the selection past its deadline by much.
      const checkedOut = git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"], 5_000);
      const testedTree = checkedOut.status === 0 ? checkedOut.stdout.toString("utf8").trim() : "";
      const runtime = request.runtime ?? null;
      const withTestedTree = (chosen: Selection): Selection => COMMIT.test(testedTree) && chosen.carryOver
        ? { ...chosen, carryOver: { ...chosen.carryOver, tree: testedTree, ...(runtime ? { runtime } : {}) } } : chosen;
      try {
        selection = carryOver({ map, graph, selection, head: request.prHead, pullRequest, ...read, shards, runtime,
          changedSince: request.changedSince ?? gitChangedSince(root, { base: base ?? "", head: request.prHead }, mergeBases, request.carryDeadline) });
        // Past the deadline the carry-over is abandoned whole, whatever it verified before.
        if (request.carryDeadline !== undefined && Date.now() > request.carryDeadline) throw new Error("its deadline passed");
        selection = withTestedTree(selection);
      } catch (error) {
        // The selection by impact stands, and still records the head for the ledgers.
        selection = { ...byImpact, carried: [], carryOver: { head: request.prHead, pullRequest, applied: false,
          reason: `carry-over failed: ${(error as Error).message}`, dropped: [] } };
        selection = withTestedTree(selection);
      }
    }
    if (request.decisionFile === undefined) return selection;
    // An unreadable file is no reason to run the full suite: the selection by impact stands.
    let listing: unknown = null;
    try { listing = JSON.parse(fs.readFileSync(request.decisionFile, "utf8")); } catch { /* narrowSelection reports it */ }
    return narrowSelection({ map, selection, listing, shards });
  } catch (error) {
    const reason = `fail-safe: ${(error as Error).message}`;
    // Unsure of the map: one shard of the runner's own whole suite, as before shards existed.
    const shards: ShardPlan = { schemaVersion: "army-shard-plan-1", suite: "critical",
      reason: `one shard, the runner's own whole suite: ${reason}`, files: [], workers: usableShardDurations(root).durations?.suites.critical.workers ?? null,
      durationsSha256: null, shards: [{ shard: 1, total: 1, files: [], seconds: 0 }] };
    const fullOnly = fullOnlyFailSafe(event, loadedMap, repositoryFiles);
    // Unsure too: the fail-safe full-only list in one shard, unsplit.
    const takeoff: ShardPlan = { schemaVersion: "army-shard-plan-1", suite: "takeoff", reason: fullOnly.mode === "none"
      ? "no full-only journey to run" : fullOnly.files.length ? `one shard: ${reason}` : `one shard, the runner's own whole suite: ${reason}`,
      files: fullOnly.files, workers: usableShardDurations(root).durations?.suites.takeoff.workers ?? null, durationsSha256: null,
      shards: fullOnly.mode === "none" ? [] : [{ shard: 1, total: 1, files: fullOnly.files, seconds: 0 }] };
    return { schemaVersion: "army-impact-selection-4", event, base, head, mapSha256: null, mode: "full",
      reason, files: [], fullOnly, shards, takeoffShards: takeoff, changedPaths: [] };
  }
}

function summary(selection: Selection): string {
  const title = selection.mode === "none"
    ? `Aucun parcours TesterArmy critical ${selection.decision?.leftOut.length ? "retenu après le filtre par modèle"
      : selection.carried?.some((entry) => entry.suite === "critical") ? "à relancer" : "concerné"} : étape des parcours ignorée (succès explicite).`
    : selection.mode === "full"
      ? "Suite TesterArmy critical complète."
      : `Parcours TesterArmy critical sélectionnés par impact (exécution enregistrée « filtered-critical ») : ${selection.files.length} fichiers.`;
  // The army-select job publishes the selection by impact, then this one when the decision model was asked.
  const lines = [selection.decision ? "### Sélection TesterArmy critical : plan final, après le filtre par modèle" : "### Sélection TesterArmy critical",
    "", ...(selection.decision ? ["Ce plan remplace la sélection par impact publiée au-dessus.", ""] : []), title, "", `Motif : ${selection.reason}.`, ""];
  if (selection.files.length) lines.push(...selection.files.map((file) => `- \`${file}\``), "");
  const fullOnly = selection.fullOnly;
  lines.push("#### Parcours du métré (job army-takeoff)", "", fullOnly.mode === "none"
    ? `Aucun parcours du métré ${selection.carried?.some((entry) => entry.suite === "takeoff") ? "à relancer" : "concerné"} : job ignoré (succès explicite).`
    : fullOnly.files.length
      ? `Exécution enregistrée « filtered-full » : ${fullOnly.files.length} fichiers (${fullOnly.mode === "all" ? "tous" : "sélection par impact"}).`
      : "Liste indisponible : sélection full complète.", "", `Motif : ${fullOnly.reason}.`, "");
  if (fullOnly.files.length) lines.push(...fullOnly.files.map((file) => `- \`${file}\``), "");
  if (fullOnly.mode !== "none") lines.push("#### Jobs parallèles (army-takeoff shard)", "", ...shardLines(selection.takeoffShards));
  if (selection.mode !== "none") lines.push("#### Jobs parallèles (army-critical shard)", "", ...shardLines(selection.shards));
  if (selection.carryOver) lines.push(...carryLines(selection));
  const decision = selection.decision;
  if (decision) {
    lines.push("#### Filtre par modèle de décision", "", decision.applied
      ? `Modèle ${decision.model}, seuil ${decision.minPercent} % : ${decision.leftOut.length} fichier(s) de parcours écarté(s). La suite complète tourne sur \`main\` ; le label \`army-full\` la force sur cette PR.`
      : `Non appliqué : ${decision.reason}. La sélection par impact est conservée.`, "");
    for (const note of decision.notes) lines.push(`- ${note}`);
    if (decision.notes.length) lines.push("");
    if (decision.leftOut.length) {
      lines.push("<details><summary>Parcours écartés par le modèle</summary>", "", "| Parcours | Suite | Avis du modèle |", "| --- | --- | --- |");
      for (const entry of decision.leftOut) lines.push(`| \`${entry.file}\` | ${entry.suite} | ${entry.reason.replaceAll("|", "/")} |`);
      lines.push("", "</details>", "");
    }
  }
  if (selection.changedPaths.length) {
    lines.push("<details><summary>Chemins modifiés</summary>", "", "| Chemin | Classe | Parcours |", "| --- | --- | --- |");
    for (const decision of selection.changedPaths.slice(0, 300)) {
      lines.push(`| \`${decision.path}\` | ${decision.class} | ${decision.journeys?.length ?? 0} |`);
    }
    lines.push("", "</details>", "");
  }
  return `${lines.join("\n")}\n`;
}

function carryLines(selection: Selection): string[] {
  const carry = selection.carryOver!;
  const carried = selection.carried ?? [];
  const server = process.env.GITHUB_SERVER_URL;
  const repository = process.env.GITHUB_REPOSITORY;
  const run = (id: number) => (server && repository ? `[run ${id}](${server}/${repository}/actions/runs/${id})` : `run ${id}`);
  const lines = ["#### Parcours reportés (déjà prouvés sur cette PR, non atteints depuis)", ""];
  if (!carried.length) lines.push(`Aucun parcours reporté : ${carry.reason}.`, "");
  else {
    lines.push(`${carried.length} fichier(s) de parcours non relancé(s) : un run précédent de cette PR les a prouvés et aucun chemin modifié depuis ne les atteint. ` +
      "La suite complète tourne sur `main` après la fusion ; le label `army-full` la force sur cette PR.", "",
    "| Parcours | Suite | Prouvé au head | Base | Run |", "| --- | --- | --- | --- | --- |");
    for (const entry of carried) {
      lines.push(`| \`${entry.file}\` | ${entry.suite} | \`${entry.provenAt.head.slice(0, 12)}\` | \`${entry.provenAt.base.slice(0, 12)}\` | ${run(entry.provenAt.runId)} |`);
    }
    lines.push("");
  }
  if (carry.dropped.length) {
    lines.push("<details><summary>Preuves antérieures non reportées</summary>", "");
    for (const line of carry.dropped.slice(0, 100)) lines.push(`- ${line}`);
    lines.push("", "</details>", "");
  }
  return lines;
}

function shardLines(plan: ShardPlan): string[] {
  const lines = [`${plan.shards.length} job(s) à ${plan.workers ?? "?"} worker(s). Motif : ${plan.reason}.`, ""];
  for (const shard of plan.shards) {
    lines.push(`- shard ${shard.shard}/${shard.total} : ${shard.files.length ? `${shard.files.length} fichiers, ${shard.seconds} s cumulées` : "suite entière du runner"}${shard.costSeconds === undefined ? "" : `, coût estimé ${shard.costSeconds} s`}`);
  }
  return [...lines, ""];
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

/** Writes the JSON report, the GitHub outputs and the job summary; a path that could split or inject an output is refused. */
function publish(args: string[], result: Selection | ShardPlan, files: string[], outputs: string, markdown: string) {
  if (files.some((file) => /[\r\n,]/u.test(file))) throw new Error("A selected journey path contains a comma or a line break.");
  const warnings = durationWarnings(usableShardDurations(process.cwd()).durations?.seconds ?? {});
  const plans = result.schemaVersion === "army-shard-plan-1" ? [result] : [result.shards, result.takeoffShards];
  for (const plan of plans) warnings.push(...plan.warnings ?? []);
  for (const warning of warnings) console.error(warning);
  if (warnings.length) markdown += `\n${warnings.join("\n\n")}\n`;
  const json = `${JSON.stringify(result, null, 2)}\n`;
  const report = option(args, "--report");
  if (report) {
    fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
    fs.writeFileSync(report, json);
  }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  process.stdout.write(json);
}

function main() {
  const args = process.argv.slice(2);
  const known = new Set(["--event", "--base", "--head", "--paths-file", "--report", "--force-full", "--plan", "--unsharded", "--decision",
    "--pr-head", "--pull-request", "--carry", "--runtime"]);
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index += 1) {
    if (!known.has(args[index]) || seen.has(args[index])) throw new Error(`Unknown or repeated argument ${args[index]}.`);
    seen.add(args[index]);
    if (!args[index + 1] || known.has(args[index + 1])) throw new Error(`${args[index]} requires a value.`);
    index += 1;
  }
  const usage = "Usage: node scripts/tester-army/select-journeys.ts --event pull_request|push|<other> " +
    "[--base REV --head REV | --paths-file FILE] [--force-full REASON] [--pr-head SHA --pull-request N [--runtime RUNNER] [--carry DIR]] [--decision FILE] [--report FILE]" +
    " | --plan full [--unsharded REASON] [--report FILE]";
  const planned = option(args, "--plan");
  if (planned !== undefined) {
    // The nightly full suite: no impact selection, only its shards.
    if (planned !== "full" || ["--event", "--base", "--head", "--paths-file", "--force-full", "--decision", "--pr-head", "--pull-request", "--carry", "--runtime"]
      .some((name) => seen.has(name))) throw new Error(usage);
    const plan = planFullSuite(process.cwd(), { unsharded: option(args, "--unsharded") });
    publish(args, plan, plan.files, `shards=${JSON.stringify(shardMatrix(plan))}\ndevelopment=${plan.development}\n`,
      ["### Suite TesterArmy full : jobs parallèles", "", ...shardLines(plan),
        `Phase développement : ${plan.development === "separate" ? "job army-full-development" : plan.development === "in-shard" ? "sur la pile du shard unique" : "non lancée (exécution filtrée)"}.`, ""].join("\n"));
    return;
  }
  const event = option(args, "--event");
  const prHead = option(args, "--pr-head");
  const pullRequest = option(args, "--pull-request");
  const runtime = option(args, "--runtime");
  // The deadline of the whole carry-over (seconds since the epoch), set once for the job by the step that reads the ledgers.
  const deadline = Number(process.env.ARMY_CARRY_DEADLINE);
  if (!event || seen.has("--unsharded") || (prHead !== undefined) !== (pullRequest !== undefined) ||
    ((seen.has("--carry") || seen.has("--runtime")) && prHead === undefined) || (runtime !== undefined && !RUNTIME.test(runtime)) ||
    (prHead !== undefined && !COMMIT.test(prHead)) || (pullRequest !== undefined && !/^[1-9]\d{0,9}$/u.test(pullRequest))) throw new Error(usage);
  const result = selectFromRepository(process.cwd(), {
    event,
    base: option(args, "--base") ?? null,
    head: option(args, "--head") ?? "HEAD",
    pathsFile: option(args, "--paths-file"),
    forceFull: option(args, "--force-full") ?? null,
    decisionFile: option(args, "--decision"),
    prHead: prHead ?? null,
    pullRequest: pullRequest === undefined ? null : Number(pullRequest),
    carryDirectory: option(args, "--carry"),
    runtime: runtime ?? null,
    ...(Number.isFinite(deadline) && deadline > 0 ? { carryDeadline: deadline * 1000 } : {}),
  });
  publish(args, result, [...result.files, ...result.fullOnly.files, ...result.shards.files, ...result.takeoffShards.files],
    `mode=${result.mode}\nfiles=${result.files.join(",")}\n` +
    `full_only_mode=${result.fullOnly.mode}\nfull_only_files=${result.fullOnly.files.join(",")}\n` +
    `critical_shards=${JSON.stringify(shardMatrix(result.shards))}\n` +
    `takeoff_shards=${JSON.stringify(shardMatrix(result.takeoffShards))}\n` +
    // Whether the decision model may narrow this selection: the army-select job installs and asks it only then.
    `decision=${decisionSkipped(result) === null ? "ask" : "skip"}\n`, summary(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
