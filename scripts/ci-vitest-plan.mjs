import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RECEIPT_PATH, receiptReadersCovered, validateReceiptAppend } from "./ci-migration-receipt.mjs";

const common = /^(?:\.nvmrc|\.npmrc|package(?:-lock)?\.json|vitest(?:\.[^/]+)?\.config\.[^/]+|tsconfig(?:\.[^/]+)?\.json|src\/test\/vitest\.setup\.ts)$/u;
// The .mjs of src are run by Node as files: no test imports most of them.
const nodeInputs = /^(?:\.github\/|scripts\/|docs\/test-fixtures\/|\.githooks\/|config\/|tools\/|docs\/testing\/(?:tester-army-ci\.md|shared-supabase-applications\.json)$|src\/.+\.mjs$)/u;
/** Root files that tests check without importing them. ci-main-proof.mjs hashes them too, or their run would be skipped. */
export const NODE_ROOT_INPUTS = [".gitignore", "e2e.config.ts", "eslint.config.mjs", "vercel.json"];

const repositoryTests = JSON.parse(readFileSync(new URL("../config/repository-tests.json", import.meta.url), "utf8"));

/**
 * Tests that `vitest --changed` cannot select, because it follows imports and they read the repository from disk.
 * src/test/vitest.repository-reads.ts fails a test that reads a file without being listed for it.
 */
export function repositoryTestsFor(files, tests = repositoryTests) {
  const affected = Object.entries(tests.whenChanged)
    .flatMap(([prefix, names]) => (files.some((file) => file.startsWith(prefix)) ? names : []));
  return [...new Set([...tests.always, ...affected])];
}

/** @returns {{ node: number[], nodeFiles: string[], jsdom: string, jsdomFiles: string[], receipt?: boolean }} */
export function planVitest(env = process.env, cwd = process.cwd()) {
  const full = { node: [1, 2], nodeFiles: [], jsdom: "full", jsdomFiles: [] };
  if (env.EVENT_NAME !== "pull_request" || !/^[0-9a-f]{40}$/u.test(env.PR_HEAD_SHA ?? "")) return full;
  const git = (...args) => spawnSync("git", args, { cwd, encoding: "utf8", env });
  const head = git("rev-parse", "--verify", "HEAD^2");
  if (head.status !== 0 || head.stdout.trim() !== env.PR_HEAD_SHA) return full;
  const diff = git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD");
  if (diff.status !== 0) return full;
  const files = diff.stdout.split("\0").filter(Boolean);
  if (files.length === 1 && files[0] === RECEIPT_PATH) {
    // Refuse type changes, additions and deletions. Read both versions from the tested Git trees.
    const mode = git("diff", "--raw", "--no-renames", "HEAD^1", "HEAD", "--", RECEIPT_PATH);
    if (mode.status !== 0 || !/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M\t/u.test(mode.stdout)) return full;
    const before = git("show", "HEAD^1:" + RECEIPT_PATH);
    const after = git("show", "HEAD:" + RECEIPT_PATH);
    if (before.status !== 0 || after.status !== 0) return full;
    const receipt = validateReceiptAppend(JSON.parse(before.stdout), JSON.parse(after.stdout), cwd);
    if (receipt && env.ARMY_FULL_LABEL !== "true") return { ...full, jsdom: "changed", receipt: receiptReadersCovered(git) };
    return env.ARMY_FULL_LABEL === "true" ? full : { ...full, jsdom: "changed" };
  }
  if (env.ARMY_FULL_LABEL === "true") return full;
  if (!files.length || files.some((file) => common.test(file))) return full;
  const everyNodeTest = files.some((file) => nodeInputs.test(file) || NODE_ROOT_INPUTS.includes(file));
  return {
    node: everyNodeTest ? [1, 2] : [1],
    nodeFiles: everyNodeTest ? [] : repositoryTestsFor(files),
    jsdom: "changed",
    jsdomFiles: [],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = planVitest();
  appendFileSync(process.env.GITHUB_OUTPUT, `node=${JSON.stringify(plan.node)}\nnode_files=${plan.nodeFiles.join(" ")}\njsdom=${plan.jsdom}\njsdom_files=${plan.jsdomFiles.join(" ")}\nreceipt=${plan.receipt === true}\n`);
}
