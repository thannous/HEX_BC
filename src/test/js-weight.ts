import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import {
  clientChunkPath,
  parseClientReferenceManifest,
  type PerformanceBudget,
} from "./performance-budgets";

/**
 * Informative JS weight delta of check:performance: the client-component JS of every budgeted and dashboard page, measured
 * with the ceilings' rule (the deduplicated JS chunks of the page's client reference manifest, gzip), compared with
 * the same measurement on main. It never fails the check: the ceilings in config/performance-budgets.json stay the
 * only blocking part.
 *
 * A change is attributed at chunk level, for the pages that moved by a kilobyte or more: the chunks added and removed
 * on the same pages form one change, named with the client entries of the manifests (the layouts' and the page's
 * client components) that load them on all those pages, so a layout's change shows once with its page count.
 * Module-level attribution needs `next build --analyze`, which costs about ten seconds of compilation even with a
 * warm cache and writes some 200 MB of analyzer data; `npx next analyze` gives it locally when the chunks are not enough.
 */

/** A page that grew by this much on main's measurement asks its author to explain it in the PR template. */
export const JS_WEIGHT_EXPLAIN_THRESHOLD_BYTES = 10_000;
/** Below this change, an unbudgeted page is not listed and a page's chunks are not attributed. */
export const JS_WEIGHT_NOISE_BYTES = 1_000;
const LISTED_PAGES = 15;
const LISTED_CHANGES = 8;
const LISTED_CHUNKS = 3;
const LISTED_ENTRIES = 3;

export type JsWeightPage = {
  rawBytes: number;
  gzipBytes: number;
  /** Chunk path -> index in `groups` of the client entries that load it on this page. */
  chunks: Record<string, number>;
};

export type JsWeightSnapshot = {
  version: 1;
  commit: string | null;
  chunks: Record<string, { rawBytes: number; gzipBytes: number }>;
  groups: string[][];
  pages: Record<string, JsWeightPage>;
};

export type JsWeightPageDelta = {
  route: string;
  budget: string | null;
  maxGzipBytes: number | null;
  baselineBytes: number | null;
  currentBytes: number;
};

/** Chunks added or removed together on the same pages, and the client entries that load them on all those pages. */
export type JsWeightChange = {
  pages: string[];
  deltaBytes: number;
  entries: string[];
  added: { chunk: string; gzipBytes: number }[];
  removed: { chunk: string; gzipBytes: number }[];
};

export type JsWeightComparison = {
  baselineCommit: string | null;
  baseCommit: string | null;
  pages: JsWeightPageDelta[];
  changes: JsWeightChange[];
};

function routeOf(manifest: string) {
  const directory = path.posix.dirname(manifest);
  return "/" + path.posix.relative("server/app", directory);
}

/** The budgeted manifests and every dashboard page manifest of the build, by route. */
export function listMeasuredManifests(buildDirectory: string, budgets: readonly PerformanceBudget[]) {
  const manifests = new Set(budgets.map((budget) => budget.manifest));
  const visit = (relative: string) => {
    const absolute = path.join(buildDirectory, ...relative.split("/"));
    if (!fs.existsSync(absolute)) return;
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(child);
      else if (entry.name === "page_client-reference-manifest.js") manifests.add(child);
    }
  };
  visit("server/app/dashboard");
  return [...manifests].sort();
}

function clientEntry(key: string) {
  return key.replace(/^\[project\]\//, "").split(" ")[0];
}

/** The project's components first, then its route files (error boundaries list the shared chunks too), then packages. */
function byRelevance(left: string, right: string) {
  const rank = (entry: string) =>
    !entry.startsWith("src/") ? 2 : /\/(?:error|global-error|loading|not-found|template|layout|page)\.[jt]sx?$/u.test(entry) ? 1 : 0;
  return rank(left) - rank(right) || left.localeCompare(right);
}

export function measureJsWeight(input: {
  buildDirectory: string;
  manifests: readonly string[];
  commit: string | null;
}): JsWeightSnapshot {
  const snapshot: JsWeightSnapshot = { version: 1, commit: input.commit, chunks: {}, groups: [], pages: {} };
  const groupIndex = new Map<string, number>();
  for (const manifest of input.manifests) {
    const manifestPath = path.join(input.buildDirectory, ...manifest.split("/"));
    const parsed = parseClientReferenceManifest(fs.readFileSync(manifestPath, "utf8"), manifestPath);
    const entriesByChunk = new Map<string, Set<string>>();
    for (const [key, module] of Object.entries(parsed.clientModules)) {
      for (const chunk of module.chunks) {
        const chunkPath = clientChunkPath(chunk);
        if (!chunkPath) continue;
        const entries = entriesByChunk.get(chunkPath) ?? new Set<string>();
        entries.add(clientEntry(key));
        entriesByChunk.set(chunkPath, entries);
      }
    }
    const page: JsWeightPage = { rawBytes: 0, gzipBytes: 0, chunks: {} };
    for (const [chunkPath, entries] of [...entriesByChunk].sort(([left], [right]) => left.localeCompare(right))) {
      let sizes = snapshot.chunks[chunkPath];
      if (!sizes) {
        const content = fs.readFileSync(path.join(input.buildDirectory, chunkPath));
        sizes = { rawBytes: content.byteLength, gzipBytes: gzipSync(content).byteLength };
        snapshot.chunks[chunkPath] = sizes;
      }
      const group = [...entries].sort(byRelevance);
      const key = group.join("\n");
      let index = groupIndex.get(key);
      if (index === undefined) {
        index = snapshot.groups.push(group) - 1;
        groupIndex.set(key, index);
      }
      page.chunks[chunkPath] = index;
      page.rawBytes += sizes.rawBytes;
      page.gzipBytes += sizes.gzipBytes;
    }
    snapshot.pages[routeOf(manifest)] = page;
  }
  return snapshot;
}

export function parseJsWeightSnapshot(value: unknown): JsWeightSnapshot {
  const candidate = value as Partial<JsWeightSnapshot> | null;
  if (
    !candidate || candidate.version !== 1 || typeof candidate.pages !== "object" || candidate.pages === null ||
    typeof candidate.chunks !== "object" || candidate.chunks === null || !Array.isArray(candidate.groups)
  ) {
    throw new Error("unreadable JS weight snapshot");
  }
  return candidate as JsWeightSnapshot;
}

export function compareJsWeight(input: {
  baseline: JsWeightSnapshot;
  current: JsWeightSnapshot;
  budgets: readonly PerformanceBudget[];
  baseCommit?: string | null;
}): JsWeightComparison {
  const budgetByRoute = new Map(input.budgets.map((budget) => [routeOf(budget.manifest), budget]));
  const pages = Object.entries(input.current.pages).map(([route, page]): JsWeightPageDelta => ({
    route,
    budget: budgetByRoute.get(route)?.name ?? null,
    maxGzipBytes: budgetByRoute.get(route)?.maxGzipBytes ?? null,
    baselineBytes: input.baseline.pages[route]?.gzipBytes ?? null,
    currentBytes: page.gzipBytes,
  }));

  // Each chunk added or removed on a page that changed, with the pages it changed on and the entries loading it there.
  const chunkChanges = new Map<string, {
    kind: "added" | "removed"; chunk: string; gzipBytes: number; pages: string[]; entries: Set<string>;
  }>();
  const record = (kind: "added" | "removed", snapshot: JsWeightSnapshot, page: JsWeightPage, other: JsWeightPage, route: string) => {
    for (const [chunk, group] of Object.entries(page.chunks)) {
      if (chunk in other.chunks) continue;
      const entries = snapshot.groups[group] ?? [];
      const change = chunkChanges.get(`${kind} ${chunk}`);
      if (change) {
        change.pages.push(route);
        for (const entry of change.entries) if (!entries.includes(entry)) change.entries.delete(entry);
      } else {
        chunkChanges.set(`${kind} ${chunk}`, {
          kind, chunk, gzipBytes: snapshot.chunks[chunk]?.gzipBytes ?? 0, pages: [route], entries: new Set(entries),
        });
      }
    }
  };
  for (const page of pages) {
    const before = input.baseline.pages[page.route];
    if (!before || Math.abs(page.currentBytes - before.gzipBytes) < JS_WEIGHT_NOISE_BYTES) continue;
    const after = input.current.pages[page.route];
    record("added", input.current, after, before, page.route);
    record("removed", input.baseline, before, after, page.route);
  }

  // Chunks that changed on exactly the same pages form one change: a layout's change shows once for all its pages.
  const changes = new Map<string, JsWeightChange>();
  for (const { kind, chunk, gzipBytes, pages: changedPages, entries } of chunkChanges.values()) {
    const key = changedPages.join("\n");
    const change = changes.get(key) ?? { pages: changedPages, deltaBytes: 0, entries: [], added: [], removed: [] };
    change[kind].push({ chunk, gzipBytes });
    change.deltaBytes += kind === "added" ? gzipBytes : -gzipBytes;
    change.entries = [...new Set([...change.entries, ...entries])].sort(byRelevance);
    changes.set(key, change);
  }

  return {
    baselineCommit: input.baseline.commit,
    baseCommit: input.baseCommit ?? null,
    pages,
    changes: [...changes.values()]
      .filter((change) => change.deltaBytes !== 0)
      .sort((left, right) => Math.abs(right.deltaBytes) - Math.abs(left.deltaBytes) || right.pages.length - left.pages.length),
  };
}

const kB = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
const signedKB = (bytes: number) => `${bytes > 0 ? "+" : bytes < 0 ? "-" : "±"}${kB(Math.abs(bytes))}`;
const shortCommit = (commit: string | null) => commit?.slice(0, 7) ?? "unknown commit";

function entriesLabel(entries: readonly string[]) {
  if (entries.length === 0) return "client entries that differ from page to page";
  const shown = entries.slice(0, LISTED_ENTRIES).join(", ");
  return entries.length > LISTED_ENTRIES ? `${shown} +${entries.length - LISTED_ENTRIES} more` : shown;
}

function chunkList(label: string, chunks: JsWeightChange["added"]) {
  if (chunks.length === 0) return null;
  const sorted = [...chunks].sort((left, right) => right.gzipBytes - left.gzipBytes);
  const shown = sorted.slice(0, LISTED_CHUNKS).map(({ chunk, gzipBytes }) => `${path.posix.basename(chunk)} ${kB(gzipBytes)}`);
  return `${label} ${shown.join(", ")}${sorted.length > LISTED_CHUNKS ? ` +${sorted.length - LISTED_CHUNKS} more` : ""}`;
}

export function formatJsWeightReport(comparison: JsWeightComparison, format: "text" | "markdown") {
  const markdown = format === "markdown";
  const lines: string[] = [];
  const delta = (page: JsWeightPageDelta) =>
    page.baselineBytes === null ? "new page" : signedKB(page.currentBytes - page.baselineBytes);
  const before = (page: JsWeightPageDelta) => (page.baselineBytes === null ? "-" : kB(page.baselineBytes));
  const drift = comparison.baseCommit && comparison.baselineCommit && comparison.baseCommit !== comparison.baselineCommit
    ? ` The baseline is not the PR base (${shortCommit(comparison.baseCommit)}): the delta includes main's changes since.`
    : "";
  const title = `JS weight vs main ${shortCommit(comparison.baselineCommit)} (client-component JS, gzip; informative, only the ceilings block).${drift}`;
  lines.push(markdown ? `### ${title}` : title);

  const budgeted = comparison.pages.filter((page) => page.budget !== null).sort((left, right) => left.route.localeCompare(right.route));
  if (markdown) lines.push("", "| Page | main | this build | delta | ceiling |", "| --- | ---: | ---: | ---: | ---: |");
  for (const page of budgeted) {
    const ceiling = page.maxGzipBytes === null ? "-" : kB(page.maxGzipBytes);
    lines.push(markdown
      ? `| ${page.budget} \`${page.route}\` | ${before(page)} | ${kB(page.currentBytes)} | ${delta(page)} | ${ceiling} |`
      : `  ${page.budget} ${page.route}: ${before(page)} -> ${kB(page.currentBytes)} (${delta(page)}; ceiling ${ceiling})`);
  }

  const changed = comparison.pages
    .filter((page) => page.budget === null && (page.baselineBytes === null || Math.abs(page.currentBytes - page.baselineBytes) >= JS_WEIGHT_NOISE_BYTES))
    .sort((left, right) => Math.abs(right.currentBytes - (right.baselineBytes ?? 0)) - Math.abs(left.currentBytes - (left.baselineBytes ?? 0)));
  const unbudgeted = comparison.pages.filter((page) => page.budget === null).length;
  if (changed.length > 0) {
    lines.push("", `Unbudgeted dashboard pages changed by ${kB(JS_WEIGHT_NOISE_BYTES)} or more: ${changed.length} of ${unbudgeted}.`);
    for (const page of changed.slice(0, LISTED_PAGES)) {
      lines.push(`${markdown ? "-" : " "} ${page.route}: ${before(page)} -> ${kB(page.currentBytes)} (${delta(page)})`);
    }
    if (changed.length > LISTED_PAGES) lines.push(`${markdown ? "-" : " "} +${changed.length - LISTED_PAGES} more`);
  } else {
    lines.push("", `No unbudgeted dashboard page (${unbudgeted}) changed by ${kB(JS_WEIGHT_NOISE_BYTES)} or more.`);
  }

  if (comparison.changes.length > 0) {
    lines.push("", "Where it changed (chunks added or removed, with the client entries that load them; `npx next analyze` for modules):");
    for (const change of comparison.changes.slice(0, LISTED_CHANGES)) {
      const pages = change.pages.length === 1 ? change.pages[0] : `${change.pages.length} pages`;
      lines.push(`${markdown ? "-" : " "} ${signedKB(change.deltaBytes)} on ${pages}, loaded by ${entriesLabel(change.entries)}`);
      for (const list of [chunkList("added", change.added), chunkList("removed", change.removed)]) {
        if (list) lines.push(markdown ? `  - ${list}` : `      ${list}`);
      }
    }
    if (comparison.changes.length > LISTED_CHANGES) {
      lines.push(`${markdown ? "-" : " "} +${comparison.changes.length - LISTED_CHANGES} more changes`);
    }
  }

  const grown = comparison.pages.filter((page) =>
    page.baselineBytes !== null && page.currentBytes - page.baselineBytes >= JS_WEIGHT_EXPLAIN_THRESHOLD_BYTES);
  if (grown.length > 0) {
    const largest = grown.reduce((top, page) =>
      page.currentBytes - (page.baselineBytes ?? 0) > top.currentBytes - (top.baselineBytes ?? 0) ? page : top);
    lines.push("", `${markdown ? "**" : ""}${grown.length} page(s) grew by ${kB(JS_WEIGHT_EXPLAIN_THRESHOLD_BYTES)} or more ` +
      `(largest ${largest.route}, ${delta(largest)}): fill the PR template line « Poids JS : +N kB, pourquoi ».${markdown ? "**" : ""}`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Measures the pages, writes the measurement to `<build>/cache/js-weight/current.json`, and prints the delta against
 * the main baseline (`JS_WEIGHT_BASELINE`, by default `<build>/cache/js-weight/main.json`), also to the GitHub step
 * summary when `GITHUB_STEP_SUMMARY` is set. With `JS_WEIGHT_RECORD_BASELINE=1` (main's Build job) it records the
 * measurement as that baseline instead. Never throws: any problem is one line of the log.
 */
export function reportJsWeight(input: {
  buildDirectory: string;
  budgets: readonly PerformanceBudget[];
  environment: Readonly<Record<string, string | undefined>>;
  log: (message: string) => void;
}) {
  const environment = input.environment;
  const directory = path.join(input.buildDirectory, "cache", "js-weight");
  const baselinePath = environment.JS_WEIGHT_BASELINE?.trim() || path.join(directory, "main.json");
  try {
    const current = measureJsWeight({
      buildDirectory: input.buildDirectory,
      manifests: listMeasuredManifests(input.buildDirectory, input.budgets),
      commit: environment.GITHUB_SHA?.trim() || null,
    });
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "current.json"), JSON.stringify(current));
    if (environment.JS_WEIGHT_RECORD_BASELINE === "1") {
      fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
      fs.writeFileSync(baselinePath, JSON.stringify(current));
      input.log(`JS weight: recorded the main baseline of ${Object.keys(current.pages).length} pages at ${baselinePath}.`);
      return;
    }
    if (!fs.existsSync(baselinePath)) {
      input.log(`JS weight: no main baseline at ${baselinePath}; delta skipped.`);
      return;
    }
    const comparison = compareJsWeight({
      baseline: parseJsWeightSnapshot(JSON.parse(fs.readFileSync(baselinePath, "utf8"))),
      current,
      budgets: input.budgets,
      baseCommit: environment.JS_WEIGHT_BASE_SHA?.trim() || null,
    });
    input.log(formatJsWeightReport(comparison, "text").trimEnd());
    const summary = environment.GITHUB_STEP_SUMMARY?.trim();
    if (summary) fs.appendFileSync(summary, formatJsWeightReport(comparison, "markdown"));
  } catch (error) {
    input.log(`JS weight: delta unavailable (${error instanceof Error ? error.message : String(error)}); the ceilings still apply.`);
  }
}
