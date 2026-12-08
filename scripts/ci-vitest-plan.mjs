import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const common = /^(?:\.nvmrc|\.npmrc|package(?:-lock)?\.json|vitest(?:\.[^/]+)?\.config\.[^/]+|tsconfig(?:\.[^/]+)?\.json|src\/test\/vitest\.setup\.ts)$/u;
// The catalogue test reads its inputs from disk, out of the import graph that `--changed` follows.
const { CATALOGUE_TEST, isCatalogueInput } = createRequire(import.meta.url)("./i18n/catalogue-inputs.cjs");
const nodeInputs = /^(?:\.github\/|scripts\/|docs\/test-fixtures\/|\.githooks\/|config\/|tools\/|docs\/testing\/(?:tester-army-ci\.md|shared-supabase-applications\.json)$)/u;

export function planVitest(env = process.env, cwd = process.cwd()) {
  const full = { node: [1, 2], jsdom: "full", jsdomFiles: [] };
  if (env.EVENT_NAME !== "pull_request" || env.ARMY_FULL_LABEL === "true" || !/^[0-9a-f]{40}$/u.test(env.PR_HEAD_SHA ?? "")) return full;
  const git = (...args) => spawnSync("git", args, { cwd, encoding: "utf8", env });
  const head = git("rev-parse", "--verify", "HEAD^2");
  if (head.status !== 0 || head.stdout.trim() !== env.PR_HEAD_SHA) return full;
  const diff = git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD");
  if (diff.status !== 0) return full;
  const files = diff.stdout.split("\0").filter(Boolean);
  if (!files.length || files.some((file) => common.test(file))) return full;
  return {
    node: files.some((file) => nodeInputs.test(file)) ? [1, 2] : [1],
    jsdom: "changed",
    jsdomFiles: files.some(isCatalogueInput) ? [CATALOGUE_TEST] : [],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = planVitest();
  appendFileSync(process.env.GITHUB_OUTPUT, `node=${JSON.stringify(plan.node)}\njsdom=${plan.jsdom}\njsdom_files=${plan.jsdomFiles.join(" ")}\n`);
}
