import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import postcss from "postcss";

import { designTokenProblems, offScaleClassValues, offScaleDeclarations } from "./design-token-check.mjs";

// Conventions that ESLint cannot see (SQL, CSS, Markdown). Each one was a sentence of AGENTS.md or of a
// guide; it is a check here, so the sentence is gone. Every message names what to do instead.

const STRUCTURAL_PGTAP =
  /\b(?:has|hasnt)_(?:table|column|view|materialized_view|index|sequence|schema|type|pk|fk|trigger|function|role|extension)\s*\(|\bcol_(?:type_is|not_null|is_null|has_default|hasnt_default|default_is|is_pk|is_fk|is_unique)\s*\(/giu;

const withoutCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//gu, "");
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** pgTAP assertions on the shape of the schema: the migration already states it, the test would restate it. */
export function structuralPgtapAssertions(sql) {
  // Comments are blanked, not removed, so that the reported line is the line of the file.
  const code = sql.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/gu, (comment) => comment.replace(/[^\n]/gu, " "));
  return [...code.matchAll(STRUCTURAL_PGTAP)].map((match) => ({
    line: lineOf(code, match.index),
    assertion: match[0].replace(/\s*\($/u, "").toLowerCase(),
  }));
}

/**
 * What to say about one SQL test file. `allowed` is the number of assertions that predate the rule
 * (config/lint-baselines.json): the file is silent at exactly that number, which only goes down.
 */
export function structuralPgtapProblems(file, sql, allowed = 0) {
  const found = structuralPgtapAssertions(sql);
  if (found.length < allowed) {
    const action = found.length === 0 ? "Remove its entry." : `Lower its entry to ${found.length}.`;
    return [`${file}: ${found.length} assertions on the shape of the schema, fewer than the ${allowed} of config/lint-baselines.json. ${action}`];
  }
  if (found.length === allowed) return [];
  const problems = found.map(({ line, assertion }) =>
    `${file}:${line}: ${assertion} asserts the shape of the schema, which the migration already states. ` +
      "Assert what a role can read or write, or what a function returns.");
  if (allowed > 0) {
    problems.push(`${file}: ${found.length} such assertions and ${allowed} predate the rule (config/lint-baselines.json). Remove the new ones: an entry never grows.`);
  }
  return problems;
}

/** True when the stylesheet opens a cascade layer of its own. */
export function declaresCascadeLayer(css) {
  return /@layer\b/u.test(withoutCssComments(css));
}

/** True when the entry stylesheet imports `file` into a cascade layer. */
export function importsIntoLayer(entryCss, file) {
  const imports = withoutCssComments(entryCss).match(/@import[^;]+;/gu) ?? [];
  return imports.some((rule) => rule.includes(file) && /\blayer\b/u.test(rule));
}

/** Custom properties of the shadcn bridge that carry a value of their own instead of pointing at a token. */
export function ownValueDeclarations(css, allowed = []) {
  const declarations = [];
  postcss.parse(css).walkDecls(/^--/u, ({ prop, value }) => {
    if (!/^var\(--[\w-]+\)$/u.test(value.trim()) && !allowed.includes(prop)) declarations.push(`${prop}: ${value.trim()}`);
  });
  return declarations;
}

/** The anchor GitHub gives a heading. */
export function headingAnchors(markdown) {
  const seen = new Map();
  const anchors = new Set();
  let fenced = false;
  for (const line of markdown.split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~)/u.test(line)) { fenced = !fenced; continue; }
    const heading = fenced ? null : /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/u.exec(line);
    if (!heading) continue;
    const text = heading[1].replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/[`*]/gu, "");
    const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /gu, "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

/** Relative link targets of a Markdown text, outside code: inline links and reference definitions. */
export function markdownLinks(markdown) {
  const links = [];
  let fenced = false;
  markdown.split(/\r?\n/u).forEach((raw, index) => {
    if (/^\s*(?:```|~~~)/u.test(raw)) { fenced = !fenced; return; }
    if (fenced) return;
    const line = raw.replace(/`[^`]*`/gu, "");
    const targets = [...line.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/gu)].map((match) => match[1]);
    // `[label]: target`; a footnote, `[^1]: text`, is not a link.
    const definition = /^ {0,3}\[(?!\^)[^\]]+\]:\s*<?([^\s>]+)>?/u.exec(line);
    if (definition) targets.push(definition[1]);
    for (const target of targets) {
      if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("/")) continue;
      links.push({ line: index + 1, target });
    }
  });
  return links;
}

/**
 * Links of `file` that lead nowhere. `read(relativePath)` returns the text of a repository file, or null
 * when it does not exist; a folder reads as "".
 */
export function brokenMarkdownLinks(file, markdown, read) {
  const problems = [];
  for (const { line, target } of markdownLinks(markdown)) {
    const [rawPath, rawFragment] = target.split("#");
    let targetPath;
    let fragment;
    try {
      targetPath = rawPath ? path.posix.normalize(path.posix.join(path.posix.dirname(file), decodeURIComponent(rawPath))) : file;
      fragment = rawFragment === undefined ? undefined : decodeURIComponent(rawFragment);
    } catch {
      problems.push(`${file}:${line}: malformed link ${target}`);
      continue;
    }
    const text = targetPath === file ? markdown : read(targetPath);
    if (text === null) {
      problems.push(`${file}:${line}: ${target} — no such file`);
    } else if (fragment && targetPath.endsWith(".md") && !headingAnchors(text).has(fragment.toLowerCase())) {
      problems.push(`${file}:${line}: ${target} — no such heading in ${targetPath}`);
    }
  }
  return problems;
}

/** Bytes of a text as committed with LF: a checkout that converts line endings must not change a verdict. */
export const lfBytes = (text) => Buffer.byteLength(text.replace(/\r\n/gu, "\n"));

export function replaysStorageMigration(migration, regression) {
  const statements = migration.replace(/^--[^\n]*\n/gmu, "").trim().replaceAll("\r\n", "\n");
  const replay = regression.match(/^drop policy [^\r\n]+/gimu) ?? [];
  return statements.length > 0 && replay.join("\n") === statements;
}

export function isAgentText(file) {
  return /\.(?:md|mdc|mdx|markdown|rst|adoc)$/iu.test(file) ||
    /(?:^|\/)(?:\.cursorrules|\.windsurfrules|\.clinerules|AGENTS|CLAUDE|llms(?:-full)?\.txt)$/iu.test(file) ||
    /(?:^|\/)(?:\.(?:cursor|claude|windsurf|codex)\/rules|\.clinerules|\.github\/instructions)\//iu.test(file) ||
    /(?:^|\/)(?:docs|skills)\/.*\.txt$/iu.test(file);
}

/**
 * Size budget of the prose that agents and contributors read. A budget tells when a document grew; it does not set
 * its size: useful text is never shortened to fit. A budget is raised in the pull request that needs it, where the
 * reviewer sees it; a file without a budget is a new document nobody decided to keep. Deleting a document asks for
 * nothing: the budget of an absent file is ignored.
 */
export function textBudgetProblems(budgets, sizes) {
  const problems = [];
  const unbudgeted = new Set(budgets.unbudgeted ?? []);
  for (const [file, bytes] of Object.entries(sizes)) {
    if (unbudgeted.has(file)) continue;
    const budget = budgets.maxBytes[file];
    if (budget === undefined) {
      problems.push(
        `${file}: no budget in config/agent-text-budgets.json. Prefer a check, a type or a test to a new document; ` +
          "when the text is a decision that code cannot carry, add its budget.",
      );
    } else if (bytes > budget) {
      problems.push(
        `${file}: ${bytes} bytes, budget ${budget}. Delete what restates code or what a check already enforces; ` +
          "for a rule, a decision or a limit the code does not carry, raise the budget in this pull request and say why. " +
          "Never shorten useful text to fit.",
      );
    }
  }
  return problems;
}

/** Files named like a test that the include patterns of Vitest (config/vitest-include.json) leave out. */
export function unrunTestFiles(files, include) {
  return files.filter((file) =>
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file) && !include.some((pattern) => path.matchesGlob(file, pattern)));
}

/** Entries of config/lint-baselines.json whose file is gone: no lint would ever ask to remove them. */
export function staleBaselineEntries(baselines, files) {
  const known = new Set(files);
  return Object.entries(baselines).flatMap(([rule, entries]) =>
    Object.keys(entries).filter((file) => !known.has(file)).map((file) => `${rule}: ${file}`));
}

/** Tests of config/repository-tests.json that are gone: the pull requests they protect would run nothing in their place. */
export function staleRepositoryTests({ always, whenChanged, unaffected }, files) {
  const known = new Set(files);
  return [...new Set([...always, ...Object.values(whenChanged).flat(), ...Object.keys(unaffected)])].filter((file) => !known.has(file));
}

/** Lines of legacy.css kept on the business-document theme: from the A4 page rule to the table filter bar. */
function documentRegion(css) {
  const lines = css.split("\n");
  const start = lines.findIndex((line) => line.startsWith("/* A4 Document page dimensions */"));
  const end = lines.findIndex((line, index) => index > start && line.startsWith(".table-filter-bar {"));
  return start < 0 || end < 0 ? null : [start + 1, end + 1];
}

/** Values outside the design tokens in the interface sources (src/, tests and token definitions apart). */
export function designTokenChecks(files, read, baseline) {
  const problems = [];
  for (const file of files) {
    if (!file.startsWith("src/") || /\.test(?:-utils)?\.[jt]sx?$/u.test(file) || DESIGN_TOKEN_SOURCES.has(file) ||
        DOCUMENT_THEME_FILES.test(file) || PLAN_FIXTURE_FILES.test(file)) continue;
    let found;
    if (/\.(?:tsx?|jsx?)$/u.test(file)) {
      found = offScaleClassValues(read(file));
    } else if (file.endsWith(".css")) {
      const css = read(file);
      const region = file === "src/styles/legacy.css" ? documentRegion(css) : null;
      found = offScaleDeclarations(postcss.parse(css), (decl) => {
        const line = decl.source?.start?.line ?? 0;
        return region !== null && line >= region[0] && line < region[1];
      });
    } else {
      continue;
    }
    problems.push(...designTokenProblems(file, found, baseline[file]));
  }
  return problems;
}

// Business documents (estimate, purchase order, their PDF, ZIP and print styles) follow their own A4 theme,
// src/lib/documents/document-theme.ts, so that the screen, the print and the PDF sent to a client match.
const DOCUMENT_THEME_FILES =
  /^src\/(?:components\/(?:EstimateDocument|PurchaseOrderDocument)\.tsx|components\/(?:estimate-document|documents)\/|styles\/print\.css|lib\/estimates\/pdf-generator\.tsx|lib\/purchase-orders\/send-document\.tsx|app\/api\/purchase-orders\/\[id\]\/zip\/)/u;
// The fictional plans of the takeoff bench draw PDF fixtures: their colours are plan data, not interface.
const PLAN_FIXTURE_FILES = /^src\/lib\/takeoff\/bench\/fictional-plans\//u;
// Where the values are defined, so where literals belong.
const DESIGN_TOKEN_SOURCES = new Set(["src/styles/tokens.css", "src/styles/shadcn-bridge.css", "src/lib/design-tokens.ts", "src/lib/documents/document-theme.ts"]);
const BRIDGE_OWN_VALUES = ["--sidebar-foreground", "--sidebar-primary-foreground", "--sidebar-accent-foreground"];
const MARKDOWN_WITHOUT_LINK_CHECK = /^CHANGELOG\.md$|^docs\/audit-independant-[^/]+\/reproductions\//u;

export function runConventionChecks(root = process.cwd()) {
  const files = [...new Set(
    execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
      cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    }).split("\0").filter((file) => file && fs.existsSync(path.join(root, file))),
  )].sort();
  const read = (file) => {
    const absolute = path.join(root, file);
    if (!fs.existsSync(absolute)) return null;
    return fs.statSync(absolute).isDirectory() ? "" : fs.readFileSync(absolute, "utf8");
  };
  const problems = [];
  // Files that predate a convention, with the number of places that break it. A number only goes down.
  const baselines = JSON.parse(read("config/lint-baselines.json"));
  for (const entry of staleBaselineEntries(baselines, files)) {
    problems.push(`config/lint-baselines.json: ${entry} no longer exists. Remove its entry.`);
  }

  const sqlTests = files.filter((name) =>
    name.startsWith("supabase/") && name.endsWith(".sql") && !/^supabase\/(?:migrations|current)\//u.test(name));
  const regression = "supabase/tests/database/devis-storage-isolation.test.sql";
  const migration = "supabase/migrations/20261113195311_drop_broad_devis_storage_policies.sql";
  if (!replaysStorageMigration(read(migration) ?? "", read(regression) ?? "")) {
    problems.push(`${regression}: replay the exact policy statements from ${migration}.`);
  }
  for (const file of sqlTests) {
    problems.push(...structuralPgtapProblems(file, read(file), baselines["conventions/structural-pgtap"][file]));
  }

  if (declaresCascadeLayer(read("src/styles/estimate-frozen.css")) ||
      importsIntoLayer(read("src/app/globals.css"), "estimate-frozen.css")) {
    problems.push(
      "src/styles/estimate-frozen.css: the frozen estimate grid stays outside every @layer, " +
        "otherwise the legacy layer wins over it. Remove the layer.",
    );
  }
  for (const declaration of ownValueDeclarations(read("src/styles/shadcn-bridge.css"), BRIDGE_OWN_VALUES)) {
    problems.push(
      `src/styles/shadcn-bridge.css: ${declaration} — the bridge only aliases tokens. ` +
        "Define the value in src/styles/tokens.css and point at it with var().",
    );
  }

  problems.push(...designTokenChecks(files, read, baselines["conventions/design-tokens"] ?? {}));

  const include = JSON.parse(read("config/vitest-include.json"));
  for (const file of unrunTestFiles(files, include)) {
    problems.push(`${file}: no command runs this test. Vitest collects ${include.join(" and ")}: rename it, move it or delete it.`);
  }

  for (const file of staleRepositoryTests(JSON.parse(read("config/repository-tests.json")), files)) {
    problems.push(`config/repository-tests.json: ${file} no longer exists. Rename or remove its entry.`);
  }

  const prose = files.filter(isAgentText);
  const markdown = prose.filter((file) => /\.(?:md|mdc|mdx|markdown)$/iu.test(file));
  for (const file of markdown.filter((name) => !MARKDOWN_WITHOUT_LINK_CHECK.test(name))) {
    problems.push(...brokenMarkdownLinks(file, read(file), read));
  }
  const budgets = JSON.parse(read("config/agent-text-budgets.json"));
  problems.push(...textBudgetProblems(
    budgets,
    Object.fromEntries(prose.map((file) => [file, lfBytes(read(file))])),
  ));

  return { problems, markdownFiles: markdown.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { problems, markdownFiles } = runConventionChecks();
  if (problems.length) {
    console.error(`Conventions failed (${problems.length}):\n${problems.join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log(`Conventions passed (SQL tests, frozen stylesheet, token bridge, design tokens, ${markdownFiles} Markdown files).`);
  }
}
