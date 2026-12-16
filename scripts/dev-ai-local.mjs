import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { isLoopback } from "./dev-supabase-env.mjs";

const require = createRequire(import.meta.url);

function isolated(values) {
  const ci = values.CI?.trim().toLowerCase();
  return values.NODE_ENV === "test" || values.VITEST || values.NODE_TEST_CONTEXT || values.E2E_ARMY ||
    values.VERCEL || values.VERCEL_ENV || values.VERCEL_URL || values.VERCEL_TARGET_ENV || values.NEXT_PUBLIC_VERCEL_ENV ||
    (ci && ci !== "0" && ci !== "false");
}

// Decide once, before the server starts. A profile, transaction or lock owned by this worktree
// keeps it independent. An automatically generated host id alone does not configure a profile.
function ownInstallation(cwd) {
  const root = join(cwd, ".private");
  for (const dir of [root, join(root, "ai-access"), join(root, "chatgpt-local")]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isDirectory()) return true;
    if (dir === root) continue;
    if (readdirSync(dir, { withFileTypes: true }).some(file =>
      !file.isFile() || (file.name !== ".DS_Store" && !(file.name === "host.json" && dir === join(root, "chatgpt-local"))))) return true;
  }
  return false;
}

// An internal launch marker, never a path override. Neither the primary checkout's environment nor profile
// contents are loaded. Only the local stack manager's non-credential ownership record identifies its API port.
export function localAiStack(backend, environment, files, home = homedir()) {
  if (isolated(environment) || isolated(files) || backend.MERGEONE_DEV_SUPABASE_TARGET !== "local" ||
    backend.MERGEONE_DEV_QUICK_LOGIN !== "1" || backend.NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS ||
    (environment.MERGEONE_DEV_HOSTS ?? files.MERGEONE_DEV_HOSTS)?.trim() ||
    (environment.MERGEONE_CHATGPT_LOCAL ?? files.MERGEONE_CHATGPT_LOCAL) === "0") return "";
  const url = URL.parse(backend.NEXT_PUBLIC_SUPABASE_URL);
  if (!url || !isLoopback(url.hostname) || url.protocol !== "http:" || !url.port || url.origin !== backend.NEXT_PUBLIC_SUPABASE_URL) return "";
  try {
    const cwd = process.cwd();
    if (!lstatSync(join(cwd, ".git"), { throwIfNoEntry: false })?.isFile()) return "";
    const { localDevStackDirectory, privateDirectory, readOwner } = require("../src/test/local-dev-supabase-owner.ts");
    const base = localDevStackDirectory(realpathSync(home));
    const active = join(base, "active");
    if (realpathSync(active) !== active) return "";
    privateDirectory(base);
    privateDirectory(active);
    if (readOwner(join(active, "owner.json")).ports[54321] !== Number(url.port)) return "";

    // Ask Git for registered worktrees, ignoring a caller's GIT_DIR, GIT_WORK_TREE or repository overrides.
    const entries = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
      cwd, env: { PATH: process.env.PATH }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000,
    }).split("\0");
    if (!entries[0]?.startsWith("worktree ") || !entries.includes("worktree " + cwd)) return "";
    const main = entries[0].slice("worktree ".length);
    return main !== cwd && !ownInstallation(cwd) ? JSON.stringify([url.origin, cwd, main]) : "";
  } catch {
    // An ordinary checkout, an unregistered copy or a missing local stack keeps its own installation.
    return "";
  }
}
