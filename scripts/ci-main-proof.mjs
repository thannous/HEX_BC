// Cryptographic main-proof reuse for heavy CI jobs (plain Node, zero dependencies).
// Runs BEFORE `npm ci` on pull requests so untouched checks finish in seconds
// without weakening any required check or security boundary.
//
// Security contract (matching scripts/typecheck-ci.mjs):
// - Only a completed, successful `push` workflow run on protected `main` of
//   thannous/HEX_BC on the exact same github-hosted runner image (ImageOS +
//   ImageVersion) can issue a reusable verified-inputs digest.
// - On a pull request, HEAD must match GITHUB_SHA and be the 2-parent merge
//   commit whose second parent is github.event.pull_request.head.sha.
// - Every file in the scope's input closure (including toolchain, lockfile,
//   workflow YAML, this script, and transitive static imports) is hashed with
//   SHA-256. Any symlink, unresolved local import, dynamic non-literal import,
//   API error, or single-byte mismatch fails closed (`reused=false`).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPOSITORY = "thannous/HEX_BC";
export const PROOF_SCHEMA = 1;
const API = `https://api.github.com/repos/${REPOSITORY}/actions`;
const SHA = /^[0-9a-f]{40}$/u;
const HEX64 = /^[0-9a-f]{64}$/u;
const SHARD_PATTERN = /^[1-9]\d*\/[1-9]\d*$/u;

const COMMON_FILES = [
  ".nvmrc",
  ".npmrc",
  "package.json",
  "package-lock.json",
  "scripts/ci-main-proof.mjs",
];

const COMMON_DIRECTORIES = ["tools"];

const NON_TEST_EXCLUDED_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SOURCE_CODE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function isIgnoredDirName(name) {
  return name === ".git" || name === "node_modules" || name === ".next" || name === ".build" ||
    name === ".e2e" || name === "coverage" || name === "outputs" || name === ".private";
}

function toPosix(relativePath) {
  return relativePath.split(path.sep).join("/");
}

function walkFiles(root, relativeDir, filter = () => true, out = []) {
  const fullDir = path.join(root, relativeDir);
  if (!existsSync(fullDir)) return out;
  const dirStat = lstatSync(fullDir);
  if (dirStat.isSymbolicLink()) throw new Error(`Symlink directory not allowed in proof scope: ${relativeDir}`);
  if (!dirStat.isDirectory()) return out;
  const entries = readdirSync(fullDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
  for (const entry of entries) {
    if (isIgnoredDirName(entry.name)) continue;
    const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    const full = path.join(root, rel);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new Error(`Symlink not allowed in proof scope: ${rel}`);
    if (st.isDirectory()) {
      walkFiles(root, rel, filter, out);
    } else if (st.isFile() && filter(rel)) {
      out.push(rel);
    }
  }
  return out;
}

// Words that may stand right before an expression, or right after one, on the same line of code.
const BEFORE_EXPRESSION = new Set(["await", "case", "default", "delete", "do", "else", "extends", "in", "instanceof", "of", "return",
  "throw", "typeof", "void", "yield"]);
const AFTER_EXPRESSION = new Set(["as", "in", "instanceof", "of", "satisfies"]);

/**
 * JSX text such as « 2 import(s) à reprendre »: no code puts a plain word or a number beside a call on the same line, so
 * these parentheses cannot run. Anything else, `{count} import(s)` alone on its line included, stays refused.
 */
function isProse(text, start, end) {
  const before = /([\p{L}\p{N}_$]+)[ \t]+$/u.exec(text.slice(Math.max(0, start - 80), start))?.[1];
  const after = /^[ \t]+([\p{L}\p{N}_$]+)/u.exec(text.slice(end, end + 80))?.[1];
  return Boolean(before && !BEFORE_EXPRESSION.has(before)) || Boolean(after && !AFTER_EXPRESSION.has(after));
}

/**
 * Strips comments while preserving string/template literals and scans for
 * local module specifiers. Fails closed on dynamic non-literal import()/require().
 */
export function scanModuleSpecifiers(source, filePath) {
  const specifiers = new Set();
  const strings = [];
  // Replace comments with spaces and string/template literals with indexed tokens
  // so prose inside strings or comments never matches import()/require() syntax.
  let clean = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i += 1;
      clean += " ";
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      const from = i;
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      // A comment over several lines ends a statement as a line break does: isProse must still see it.
      clean += /[\n\r\u2028\u2029]/.test(source.slice(from, i)) ? "\n" : " ";
      continue;
    }
    // Single or double quoted string (JS/TS single/double strings cannot span unescaped newlines;
    // stopping at \n ensures an apostrophe in JSX text like `L'affaire` never swallows later code).
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < n && source[j] !== quote && source[j] !== "\n") {
        if (source[j] === "\\") j += 2;
        else j += 1;
      }
      if (j < n && source[j] === quote) {
        const value = source.slice(i + 1, j);
        const id = strings.length;
        strings.push(value);
        clean += `__STR_${id}__`;
        i = j + 1;
        continue;
      }
      // Unclosed quote on this line (e.g. apostrophe in JSX text): keep character as-is.
      clean += ch;
      i += 1;
      continue;
    }
    // Template literal (preserve as opaque placeholder; track nested ${...} braces)
    if (ch === "`") {
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        if (source[j] === "\\") { j += 2; continue; }
        if (source[j] === "$" && source[j + 1] === "{") { depth += 1; j += 2; continue; }
        if (depth > 0 && source[j] === "}") { depth -= 1; j += 1; continue; }
        if (depth === 0 && source[j] === "`") { j += 1; break; }
        j += 1;
      }
      clean += "__TPL__";
      i = j;
      continue;
    }
    clean += ch;
    i += 1;
  }

  const readString = (token) => {
    const m = /^__STR_(\d+)__$/u.exec(token.trim());
    return m ? strings[Number(m[1])] : null;
  };

  // 1. Static import/export ... from "__STR_n__" or side-effect import "__STR_n__"
  for (const match of clean.matchAll(/\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?(__STR_\d+__)/gu)) {
    const value = readString(match[1]);
    if (value !== null) specifiers.add(value);
  }
  // 2. Dynamic import(...) — allow string literals, fail closed on non-literal expressions.
  for (const match of clean.matchAll(/(?<![.\w$])import\s*\(([^)]*)\)/gu)) {
    const firstArg = match[1].split(",")[0].trim();
    const value = readString(firstArg);
    if (value === null && isProse(clean, match.index, match.index + match[0].length)) continue;
    if (value === null) throw new Error(`Dynamic non-literal import() in ${filePath}: import(${match[1].trim().slice(0, 60)})`);
    specifiers.add(value);
  }
  // 3. require(...) — allow string literals, fail closed on non-literal expressions.
  for (const match of clean.matchAll(/(?<![.\w$])require\s*\(([^)]*)\)/gu)) {
    const arg = match[1].trim();
    const value = readString(arg);
    if (value === null) throw new Error(`Dynamic non-literal require() in ${filePath}: require(${arg.slice(0, 60)})`);
    specifiers.add(value);
  }
  // 4. Vitest vi.mock / vi.doMock / vi.importActual / vi.importMock with literal specifiers.
  for (const match of clean.matchAll(/\bvi\.(?:mock|doMock|importActual|importMock)\s*(?:<[^>]*>)?\s*\(\s*(__STR_\d+__)/gu)) {
    const value = readString(match[1]);
    if (value !== null) specifiers.add(value);
  }

  return [...specifiers];
}

function isLocalSpecifier(specifier) {
  return specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("@/");
}

function resolveLocalSpecifier(fromFile, specifier, root) {
  let base;
  if (specifier.startsWith("@/")) {
    base = path.join(root, "src", specifier.slice(2));
  } else {
    base = path.resolve(path.dirname(path.join(root, fromFile)), specifier);
  }
  const candidates = [];
  // TypeScript ESM allows importing .ts via .js extension (e.g. "./foo.js" -> "./foo.ts").
  if (/\.(?:mjs|cjs|js)$/u.test(base)) {
    const stem = base.replace(/\.(?:mjs|cjs|js)$/u, "");
    candidates.push(base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  } else {
    candidates.push(base);
    for (const ext of SOURCE_CODE_EXTENSIONS) candidates.push(`${base}${ext}`);
    for (const ext of SOURCE_CODE_EXTENSIONS) candidates.push(path.join(base, `index${ext}`));
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const st = lstatSync(candidate);
    if (st.isSymbolicLink()) throw new Error(`Symlink target in import closure: ${candidate}`);
    if (st.isFile()) {
      const rel = toPosix(path.relative(root, candidate));
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error(`Import escapes repository root: ${specifier} from ${fromFile}`);
      }
      return rel;
    }
  }
  throw new Error(`Unresolved local specifier "${specifier}" in ${fromFile}`);
}

/** Walks transitive local imports from entryFiles. Fails closed on dynamic or unresolved local imports. */
export function collectImportClosure(entryFiles, root = process.cwd()) {
  const visited = new Set();
  const queue = [...entryFiles].map((file) => toPosix(file));
  while (queue.length > 0) {
    const rel = queue.pop();
    if (visited.has(rel)) continue;
    const full = path.join(root, rel);
    if (!existsSync(full)) throw new Error(`Missing closure entry file: ${rel}`);
    const st = lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Invalid closure file: ${rel}`);
    visited.add(rel);
    if (!/\.[cm]?[jt]sx?$/u.test(rel)) continue;
    const source = readFileSync(full, "utf8");
    for (const specifier of scanModuleSpecifiers(source, rel)) {
      if (!isLocalSpecifier(specifier)) continue;
      const resolved = resolveLocalSpecifier(rel, specifier, root);
      if (!visited.has(resolved)) queue.push(resolved);
    }
  }
  return [...visited].sort((a, b) => a.localeCompare(b, "en"));
}

function readTestInventory(root, file, pattern) {
  const tests = JSON.parse(readFileSync(path.join(root, file), "utf8"));
  if (!Array.isArray(tests) || tests.length === 0 || tests.some((test) =>
    typeof test !== "string" || !pattern.test(test) || test.split("/").includes("..")) || new Set(tests).size !== tests.length) {
    throw new Error(`Invalid test inventory: ${file}`);
  }
  return tests;
}

export const SCOPES = {
  "rls-matrix": {
    workflowPath: ".github/workflows/e2e-rls-matrix.yml",
    workflowFile: "e2e-rls-matrix.yml",
    jobName: () => "rls-matrix",
    checkSteps: ["Enforce append-only migration history", "Validate and test the local database"],
    markerPrefix: "RLS verified inputs",
    collectFiles(root) {
      const files = new Set([
        ...COMMON_FILES,
        ".github/workflows/e2e-rls-matrix.yml",
        "tsconfig.json",
        "vitest.config.ts",
        "src/types/database.ts",
        "src/types/database.generated.ts",
        "scripts/tester-army/installed-dependencies.mjs",
        "e2e/fixtures/business/optima-hydraulique-fictif.xlsx",
        "e2e/fixtures/business/manifest.json",
      ]);
      for (const dir of [...COMMON_DIRECTORIES, "supabase"]) {
        for (const f of walkFiles(root, dir)) files.add(f);
      }
      const inventory = "config/database-integration-tests.json";
      files.add(inventory);
      const integrationTests = readTestInventory(root, inventory, /^src\/.+\.integration\.test\.[cm]?[jt]sx?$/u);
      const entries = [
        "vitest.config.ts",
        "scripts/run-local-supabase-ci.ts",
        "scripts/guard-supabase-migrations.ts",
        "src/lib/estimates/rls.e2e.test.ts",
        "src/test/large-estimate-workbook.ts",
        ...integrationTests,
      ];
      for (const f of collectImportClosure(entries, root)) files.add(f);
      return [...files];
    },
  },
  build: {
    workflowPath: ".github/workflows/quality-gate.yml",
    workflowFile: "quality-gate.yml",
    jobName: () => "Build",
    checkSteps: ["Production Turbopack build and smoke"],
    markerPrefix: "Build verified inputs",
    collectFiles(root) {
      const files = new Set([
        ...COMMON_FILES,
        ".github/workflows/quality-gate.yml",
        "next.config.ts",
        "postcss.config.mjs",
        "tsconfig.json",
        "openapi.json",
        "e2e/fixtures/takeoff/army-chatgpt-plan.pdf",
        "docs/test-fixtures/fake-plan-lot-archi.pdf",
        "scripts/verify-production-build.ts",
        "scripts/next-build.mjs",
        "scripts/next-build-env.mjs",
        "scripts/validate-openapi-runner.mjs",
        "scripts/validate-openapi.ts",
        "scripts/check-performance-budgets.ts",
        "scripts/check-pdf-runtime.mjs",
        "scripts/check-xlsx-runtime.mjs",
        "scripts/check-word-runtime.mjs",
        "scripts/typecheck.mjs",
        "scripts/typecheck-cache.mjs",
        "scripts/typecheck-ci.mjs",
      ]);
      for (const dir of [...COMMON_DIRECTORIES, "public", "config", ".github/actions/restore-army-inputs"]) {
        for (const f of walkFiles(root, dir)) files.add(f);
      }
      // Every non-test source file in src/, plus production-build-smoke.ts and all build/post-compile script closures.
      for (const f of walkFiles(root, "src", (rel) => !NON_TEST_EXCLUDED_PATTERN.test(rel))) {
        files.add(f);
      }
      // scripts/typecheck{,-cache,-ci}.mjs are listed explicitly above; typecheck-cache.mjs
      // dynamically imports typescript-native's getExePath.js from node_modules (covered by package-lock.json).
      const buildEntries = [
        "scripts/verify-production-build.ts",
        "src/test/production-build-smoke.ts",
        "scripts/next-build.mjs",
        "scripts/validate-openapi-runner.mjs",
        "scripts/validate-openapi.ts",
        "scripts/check-performance-budgets.ts",
        "scripts/check-pdf-runtime.mjs",
        "scripts/check-xlsx-runtime.mjs",
        "scripts/check-word-runtime.mjs",
      ];
      for (const f of collectImportClosure(buildEntries, root)) {
        files.add(f);
      }
      return [...files];
    },
  },
  smoke: {
    workflowPath: ".github/workflows/e2e-army-smoke.yml",
    workflowFile: "e2e-army-smoke.yml",
    jobName: () => "smoke",
    checkSteps: ["Run the native smoke shards and MCP session on one anonymous app"],
    markerPrefix: "Smoke verified inputs",
    collectFiles(root) {
      const files = new Set([
        ...COMMON_FILES,
        ".github/workflows/e2e-army-smoke.yml",
        "e2e.config.ts",
        "next.config.ts",
        "postcss.config.mjs",
        "tsconfig.json",
        "docs/test-fixtures/fake-plan-lot-archi.pdf",
        "scripts/run-tester-army.mjs",
      ]);
      for (const dir of [...COMMON_DIRECTORIES, "public", "config", "e2e", "scripts/tester-army"]) {
        for (const f of walkFiles(root, dir)) files.add(f);
      }
      for (const f of walkFiles(root, "src", (rel) => !NON_TEST_EXCLUDED_PATTERN.test(rel))) {
        files.add(f);
      }
      return [...files];
    },
  },
  "tests-jsdom": {
    workflowPath: ".github/workflows/quality-gate.yml",
    workflowFile: "quality-gate.yml",
    jobName: () => "Tests jsdom",
    checkSteps: ["Unit tests (jsdom)", "Critical boundary coverage"],
    markerPrefix: "Tests jsdom verified inputs",
    collectFiles(root) {
      const files = new Set([
        ...COMMON_FILES,
        ".github/workflows/quality-gate.yml",
        "tsconfig.json",
        "vitest.config.ts",
        "vitest.critical.config.ts",
        "scripts/tester-army/installed-dependencies.mjs",
      ]);
      for (const dir of COMMON_DIRECTORIES) {
        for (const f of walkFiles(root, dir)) files.add(f);
      }
      const isJsdomTest = (rel) =>
        /^src\/(?:components|hooks)\/.*\.test\.tsx?$/u.test(rel) ||
        /^src\/test\/.*\.test\.tsx$/u.test(rel);
      const jsdomTests = walkFiles(root, "src", isJsdomTest);
      const inventory = "config/critical-coverage-tests.json";
      files.add(inventory);
      const criticalEntries = [
        "vitest.config.ts",
        "vitest.critical.config.ts",
        "src/test/vitest.setup.ts",
        ...readTestInventory(root, inventory, /^src\/.+\.test\.tsx?$/u),
        "src/lib/auth/tenant-context.ts",
        "src/lib/auth/session-check.ts",
        "src/lib/supabase/service-role.ts",
        "src/test/required-environment.ts",
      ];
      for (const f of collectImportClosure([...jsdomTests, ...criticalEntries], root)) {
        files.add(f);
      }
      // src/lib/auth/session-check.test.ts lists these to refuse a route outside the sign-in proxy: a new one must run it.
      for (const f of walkFiles(root, "src/app", (rel) => /\/(?:route\.ts|page\.tsx)$/u.test(rel))) files.add(f);
      return [...files];
    },
  },
  "tests-node": {
    workflowPath: ".github/workflows/quality-gate.yml",
    workflowFile: "quality-gate.yml",
    jobName: (env) => {
      const shard = env.SHARD ?? "";
      if (!SHARD_PATTERN.test(shard)) throw new Error(`Invalid SHARD for tests-node: "${shard}"`);
      return `Tests Node (${shard})`;
    },
    checkSteps: ["Unit tests (Node)"],
    markerPrefix: "Tests Node verified inputs",
    collectFiles(root) {
      // Node tests include ci-guardrails, army tests, architecture/OpenAPI tests, etc.
      // Exclude only docs/** and markdown files so docs-only PRs skip cleanly while any code/CI/script edit runs.
      const files = new Set([
        ...COMMON_FILES,
        "tsconfig.json",
        "vitest.config.ts",
        "vitest.critical.config.ts",
        "next.config.ts",
        "postcss.config.mjs",
        "eslint.config.mjs",
        "e2e.config.ts",
        "vercel.json",
        ".gitignore",
        "openapi.json",
        // Named by army-impact-map.json, which army-impact-map.test.ts checks: deleting one must run it.
        ".env.example",
        ".release-please-manifest.json",
        "components.json",
        "e2e.calc-v3.config.ts",
        "e2e.offer.config.ts",
        "release-please-config.json",
        "skills-lock.json",
        "docs/testing/shared-supabase-applications.json",
      ]);
      for (const dir of [...COMMON_DIRECTORIES, ".github", ".githooks", "config", "e2e", "public", "scripts", "src", "supabase"]) {
        for (const f of walkFiles(root, dir, (rel) => !rel.endsWith(".md"))) files.add(f);
      }
      for (const f of walkFiles(root, "docs/test-fixtures")) files.add(f);
      return [...files];
    },
  },
};

// A green full main shard proves its receipt-independent tests too. The receipt consumer tests
// have their own mandatory step on an append-only receipt PR (quality-gate.yml).
SCOPES["tests-node-code"] = {
  ...SCOPES["tests-node"],
  markerPrefix: "Tests Node receipt-independent inputs",
  collectFiles(root) {
    return SCOPES["tests-node"].collectFiles(root).filter((file) => file !== "docs/testing/shared-supabase-applications.json");
  },
};

function gitText(root, env, ...args) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd: root, env, encoding: "utf8", timeout: 2_000, maxBuffer: 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : "";
}

function testedPullRequestBase(root, env) {
  const merge = env.GITHUB_SHA ?? "";
  const head = env.PR_HEAD_SHA ?? "";
  if (!SHA.test(merge) || !SHA.test(head)) return null;
  if (gitText(root, env, "rev-parse", "--verify", "HEAD").trim() !== merge) return null;
  const [header] = gitText(root, env, "cat-file", "commit", merge).split("\n\n", 1);
  const parents = header
    .split("\n")
    .filter((line) => line.startsWith("parent "))
    .map((line) => line.slice(7));
  return parents.length === 2 && SHA.test(parents[0]) && parents[1] === head ? parents[0] : null;
}

/**
 * @param {string} scopeName
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [root]
 */
export function ciProofContext(scopeName, env = process.env, root = process.cwd()) {
  const scope = SCOPES[scopeName];
  if (!scope) return null;
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    env.GITHUB_REPOSITORY !== REPOSITORY ||
    !env.ImageOS ||
    !env.ImageVersion ||
    !env.GITHUB_WORKFLOW_REF?.startsWith(`${REPOSITORY}/${scope.workflowPath}@`)
  ) {
    return null;
  }
  const runnerImage = [env.ImageOS, env.ImageVersion];
  if (env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/heads/main") {
    return { mode: "publish", runnerImage };
  }
  if (env.GITHUB_EVENT_NAME === "pull_request" && /^refs\/pull\/\d+\/merge$/u.test(env.GITHUB_REF ?? "")) {
    const base = testedPullRequestBase(root, env);
    if (base) return { mode: "verify", runnerImage, base };
  }
  return null;
}

/**
 * @param {string} scopeName
 * @param {{ root?: string, runnerImage?: readonly string[] | null, env?: Record<string, string | undefined> }} [options]
 */
export function computeScopeDigest(scopeName, { root = process.cwd(), runnerImage = null, env = process.env } = {}) {
  const scope = SCOPES[scopeName];
  if (!scope) throw new Error(`Unknown proof scope: ${scopeName}`);
  const jobName = scope.jobName(env);
  const rawFiles = scope.collectFiles(root);
  const uniqueFiles = [...new Set(rawFiles.map(toPosix))].sort((a, b) => a.localeCompare(b, "en"));
  const rootReal = realpathSync.native(root);
  const hash = createHash("sha256");
  hash.update(JSON.stringify({
    schema: PROOF_SCHEMA,
    scope: scopeName,
    jobName,
    platform: process.platform,
    arch: process.arch,
    runnerImage: runnerImage ?? null,
    fileCount: uniqueFiles.length,
  }));
  for (const rel of uniqueFiles) {
    const full = path.join(root, rel);
    if (!existsSync(full)) throw new Error(`Missing required proof input: ${rel}`);
    const st = lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`Non-regular file in proof scope: ${rel}`);
    const actual = realpathSync.native(full);
    if (!actual.startsWith(`${rootReal}${path.sep}`)) {
      throw new Error(`Proof input escapes repository root: ${rel}`);
    }
    const bytes = readFileSync(actual);
    const fileDigest = createHash("sha256").update(bytes).digest("hex");
    hash.update(JSON.stringify([rel, bytes.length, fileDigest]));
  }
  return { digest: hash.digest("hex"), fileCount: uniqueFiles.length, jobName };
}

function isAncestorOrUnknown(root, env, candidateSha, baseSha) {
  if (candidateSha === baseSha) return true;
  // If local git has both commits (e.g. fetch-depth: 0), enforce ancestry strictly.
  const hasCandidate = spawnSync("git", ["--no-replace-objects", "cat-file", "-e", `${candidateSha}^{commit}`], {
    cwd: root, env, timeout: 1_000,
  });
  if (hasCandidate.status !== 0) return true;
  const check = spawnSync("git", ["--no-replace-objects", "merge-base", "--is-ancestor", candidateSha, baseSha], {
    cwd: root, env, timeout: 1_000,
  });
  return check.status === 0;
}

export async function readMainProof({
  scopeName,
  base,
  expectedDigest,
  jobName,
  root = process.cwd(),
  env = process.env,
  request = fetch,
}) {
  const scope = SCOPES[scopeName];
  if (!scope || !SHA.test(base) || !HEX64.test(expectedDigest)) return null;
  const timeout = AbortSignal.timeout(4_000);
  const headers = { Accept: "application/vnd.github+json" };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;

  async function get(url) {
    if (!url.startsWith(`${API}/`)) throw new Error("Unexpected GitHub API URL");
    const response = await request(url, { headers, signal: timeout, redirect: "error" });
    if (!response.ok) throw new Error(`GitHub Actions API HTTP ${response.status}`);
    return response.json();
  }

  const validRun = (entry) =>
    entry.event === "push" &&
    entry.head_branch === "main" &&
    SHA.test(entry.head_sha ?? "") &&
    entry.status === "completed" &&
    entry.conclusion === "success" &&
    entry.head_repository?.full_name === REPOSITORY &&
    entry.path?.replace(/@(?:refs\/heads\/)?main$/u, "") === scope.workflowPath &&
    Number.isSafeInteger(entry.id) && entry.id > 0 &&
    Number.isSafeInteger(entry.run_attempt) && entry.run_attempt > 0;

  const markerRegex = new RegExp(`^${scope.markerPrefix.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} ([0-9a-f]{64})$`, "u");
  const verifiedStep = (step) => step.status === "completed" && step.conclusion === "success";

  async function inspectRun(run) {
    if (!isAncestorOrUnknown(root, env, run.head_sha, base)) return null;
    const { jobs = [] } = await get(`${API}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=30`);
    const job = jobs.find(
      (entry) =>
        entry.name === jobName &&
        entry.head_sha === run.head_sha &&
        entry.status === "completed" &&
        entry.conclusion === "success" &&
        entry.run_id === run.id
    );
    if (!job || !Array.isArray(job.steps)) return null;
    let maxCheckStepNumber = -1;
    for (const checkName of scope.checkSteps) {
      const found = job.steps.find((step) => step.name === checkName && verifiedStep(step));
      if (!found) return null;
      if (found.number > maxCheckStepNumber) maxCheckStepNumber = found.number;
    }
    const markers = job.steps.filter(
      (step) => verifiedStep(step) && step.number > maxCheckStepNumber && markerRegex.test(step.name)
    );
    if (markers.length !== 1) return null;
    const digest = markerRegex.exec(markers[0].name)[1];
    return digest === expectedDigest ? { run: run.id, headSha: run.head_sha, digest } : null;
  }

  try {
    // 1. Exact base commit on main first (fast path, 1 API call).
    // Query without status=success so a failed/in-progress run on base NEVER falls back to an older green run.
    const exactParams = new URLSearchParams({
      event: "push", branch: "main", head_sha: base, per_page: "5",
    });
    const exact = await get(`${API}/workflows/${scope.workflowFile}/runs?${exactParams}`);
    const baseRuns = (exact.workflow_runs ?? []).filter(
      (entry) =>
        entry.event === "push" &&
        entry.head_branch === "main" &&
        entry.head_sha === base &&
        entry.head_repository?.full_name === REPOSITORY &&
        entry.path?.replace(/@(?:refs\/heads\/)?main$/u, "") === scope.workflowPath
    );
    if (baseRuns.length > 0) {
      for (const run of baseRuns.filter(validRun)) {
        const match = await inspectRun(run);
        if (match) return match;
      }
      // Base commit triggered this workflow, and none of its green runs matched: fail closed.
      return null;
    }

    // A receipt-only PR requires the precise baseline; a newer main run cannot replace it.
    if (scopeName === "tests-node-code") return null;

    // 2. Base commit had no push run at all (e.g. docs-only main tip skipped by paths-ignore):
    // inspect the latest completed push run on protected main (never skip over a failing main tip).
    const recentParams = new URLSearchParams({
      event: "push", branch: "main", per_page: "5",
    });
    const recent = await get(`${API}/workflows/${scope.workflowFile}/runs?${recentParams}`);
    const recentRuns = (recent.workflow_runs ?? []).filter(
      (entry) =>
        entry.event === "push" &&
        entry.head_branch === "main" &&
        entry.status === "completed" &&
        entry.conclusion !== "cancelled" &&
        entry.head_repository?.full_name === REPOSITORY &&
        entry.path?.replace(/@(?:refs\/heads\/)?main$/u, "") === scope.workflowPath
    );
    for (const run of recentRuns) {
      if (!validRun(run)) {
        // Most recent non-cancelled completed run on main failed: fail closed.
        return null;
      }
      const match = await inspectRun(run);
      if (match) return match;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * @param {string} scopeName
 * @param {{ root?: string, env?: Record<string, string | undefined>, request?: typeof fetch }} [options]
 */
export async function evaluateMainProof(scopeName, { root = process.cwd(), env = process.env, request = fetch } = {}) {
  const context = ciProofContext(scopeName, env, root);
  if (!context) return { reused: false, digest: "", reason: "not in eligible CI context" };
  // The lean job covers affected tests from either full shard. Require both main proofs from one run.
  if (scopeName === "tests-node" && context.mode === "verify" && env.SHARD === "1/1") {
    const halves = await Promise.all(["1/2", "2/2"].map((SHARD) =>
      evaluateMainProof(scopeName, { root, env: { ...env, SHARD }, request })));
    if (halves.every((half) => half.reused && half.run === halves[0].run)) return halves[0];
    return { reused: false, digest: "", reason: "no complete pair of verified main shards" };
  }
  let computed;
  try {
    computed = computeScopeDigest(scopeName, { root, runnerImage: context.runnerImage, env });
  } catch (error) {
    return { reused: false, digest: "", reason: `digest unavailable: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (context.mode === "publish") {
    return { reused: false, digest: computed.digest, fileCount: computed.fileCount, reason: "push to main (will publish on success)" };
  }
  const proof = await readMainProof({
    scopeName,
    base: context.base,
    expectedDigest: computed.digest,
    jobName: computed.jobName,
    root,
    env,
    request,
  });
  if (proof) {
    return {
      reused: true,
      digest: computed.digest,
      fileCount: computed.fileCount,
      run: proof.run,
      reason: `identical inputs verified on main workflow run ${proof.run}`,
    };
  }
  return {
    reused: false,
    digest: computed.digest,
    fileCount: computed.fileCount,
    reason: "no matching verified main proof",
  };
}

async function main() {
  const scopeName = process.argv[2];
  if (!scopeName || !Object.hasOwn(SCOPES, scopeName)) {
    console.error(`Usage: node scripts/ci-main-proof.mjs <${Object.keys(SCOPES).join("|")}>`);
    process.exitCode = 2;
    return;
  }
  const result = await evaluateMainProof(scopeName);
  const output = process.env.GITHUB_OUTPUT;
  if (output && path.isAbsolute(output)) {
    appendFileSync(output, `reused=${result.reused ? "true" : "false"}\n`);
    if (result.digest) appendFileSync(output, `digest=${result.digest}\n`);
  }
  const summary = result.digest ? `${result.digest.slice(0, 12)} (${result.fileCount ?? 0} files)` : "none";
  console.log(`[ci-main-proof] ${scopeName}: reused=${result.reused} digest=${summary} — ${result.reason}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.log(`[ci-main-proof] failing closed: ${error instanceof Error ? error.message : String(error)}`);
    const output = process.env.GITHUB_OUTPUT;
    if (output && path.isAbsolute(output)) appendFileSync(output, "reused=false\n");
  });
}
