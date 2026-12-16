import "server-only";

import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

import { isLocalRuntime, isLocalSupabaseOrigin } from "@/lib/local-runtime";

const entry = (file: string) => lstatSync(file, { throwIfNoEntry: false });

/** A launcher-owned local worker has no Next request. Keep its explicit opt-in and local stack checks. */
export function localProfileRuntime() {
  const env = process.env;
  return isLocalRuntime() || (env.NODE_ENV === undefined && env.MERGEONE_CHATGPT_LOCAL === "1" &&
    env.MERGEONE_DEV_SUPABASE_TARGET === "local" && isLocalSupabaseOrigin(env.NEXT_PUBLIC_SUPABASE_URL) &&
    !env.VITEST && !env.NODE_TEST_CONTEXT && !env.E2E_ARMY && !env.CI && !env.VERCEL &&
    !env.VERCEL_ENV && !env.VERCEL_URL && !env.VERCEL_TARGET_ENV && !env.NEXT_PUBLIC_VERCEL_ENV);
}

function localLaunch() {
  const env = process.env;
  const ci = env.CI?.trim().toLowerCase();
  return localProfileRuntime() && env.MERGEONE_DEV_SUPABASE_TARGET === "local" &&
    env.MERGEONE_DEV_QUICK_LOGIN === "1" && !env.MERGEONE_DEV_HOSTS?.trim() && !process.env.NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS &&
    env.MERGEONE_CHATGPT_LOCAL !== "0" && !env.VITEST && !env.NODE_TEST_CONTEXT && !env.E2E_ARMY &&
    !env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_URL && !env.VERCEL_TARGET_ENV && !process.env.NEXT_PUBLIC_VERCEL_ENV &&
    (!ci || ci === "0" || ci === "false");
}

// Derive the checkout from the reciprocal Git links. An environment variable alone cannot nominate a directory.
function mainCheckout(cwd: string) {
  try {
    const link = path.join(/* turbopackIgnore: true */ cwd, ".git");
    if (!entry(link)?.isFile()) return;
    const target = /^gitdir: (.+)$/.exec(readFileSync(link, "utf8").trimEnd())?.[1];
    if (!target) return;
    const admin = path.resolve(/* turbopackIgnore: true */ cwd, target);
    const main = path.dirname(path.dirname(path.dirname(admin)));
    if (process.env.MERGEONE_LOCAL_AI_STACK !== JSON.stringify([process.env.NEXT_PUBLIC_SUPABASE_URL, cwd, main]) ||
      path.dirname(admin) !== path.join(/* turbopackIgnore: true */ main, ".git", "worktrees") || realpathSync(admin) !== admin) return;
    const back = path.join(admin, "gitdir");
    const common = path.join(admin, "commondir");
    if (!entry(back)?.isFile() || !entry(common)?.isFile() ||
      path.resolve(/* turbopackIgnore: true */ admin, readFileSync(back, "utf8").trimEnd()) !== link ||
      path.resolve(/* turbopackIgnore: true */ admin, readFileSync(common, "utf8").trimEnd()) !== path.join(/* turbopackIgnore: true */ main, ".git")) return;
    return main;
  } catch {
    return;
  }
}

function safeRoot(checkout: string) {
  const root = path.join(/* turbopackIgnore: true */ checkout, ".private");
  const key = path.join(/* turbopackIgnore: true */ root, "ai-access");
  const plan = path.join(/* turbopackIgnore: true */ root, "chatgpt-local");
  for (const dir of [root, key, plan]) {
    const stat = entry(dir);
    if (stat && !stat.isDirectory()) throw new Error("Dossier local des profils IA non sécurisé.");
  }
  // Private profile directories are provisioned at runtime and must never be traced into the server bundle.
  for (const dir of [key, plan]) {
    if (entry(dir) && readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true }).some(file => file.isSymbolicLink())) {
      throw new Error("Lien interdit dans les profils IA locaux.");
    }
  }
  return root;
}

// Locks, metadata and the host identity must use the same installation for the entire server lifetime.
// Check the Git links and filesystem again before each use, but never switch roots after a failed check.
const installations = new Map<string, string>();
export function localProfileRoot() {
  const cwd = process.cwd();
  const checkout = process.env.MERGEONE_LOCAL_AI_STACK ? localLaunch() && mainCheckout(cwd) : cwd;
  const previous = installations.get(cwd);
  if (!checkout || (previous && checkout !== previous)) {
    throw new Error("La source des profils IA locaux ne peut plus être vérifiée. Redémarrez MergeOne local.");
  }
  const root = safeRoot(checkout);
  installations.set(cwd, checkout);
  return root;
}
