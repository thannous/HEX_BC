import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/** The local stack's settings, written by `npm run supabase:local -- start`. MergeOne local never targets another stack. */
export const localSettingsFile = ".env.supabase.local";
/** The files Next loads in development, the first one that defines a variable winning. */
export const developmentFiles = [".env.development.local", ".env.local", ".env.development", ".env"];
/** The files Next loads for `next build` and `next start`, the first one that defines a variable winning. */
export const productionFiles = [".env.production.local", ".env.local", ".env.production", ".env"];
/** The files a plain `next dev` or `next start` would read hosted settings from. */
const sharedFiles = [".env.local", ".env"];

function readConfig(file) {
  try {
    return parseEnv(readFileSync(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw new Error(`Could not read Supabase settings from ${file}.`, { cause: error });
  }
}

function hasPublicSettings(config) {
  return config?.NEXT_PUBLIC_SUPABASE_URL !== undefined || config?.NEXT_PUBLIC_SUPABASE_ANON_KEY !== undefined;
}

export function isLoopback(host) {
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host?.toLowerCase());
}

export function parseDevArguments(args) {
  const modeArgs = args.filter((arg) => arg === "--supabase" || arg.startsWith("--supabase="));
  // --supabase=local stays accepted (older commands spell it); MergeOne local has no other target.
  if (modeArgs.some((arg) => arg !== "--supabase=local")) {
    throw new Error("MergeOne local always uses the local Supabase stack: --supabase accepts only local. Only the hosted application reaches production Supabase.");
  }
  const forwarded = args.filter((arg) => !modeArgs.includes(arg));
  const hostnames = forwarded.flatMap((arg, index) => {
    if (arg === "--hostname" || arg === "-H") return [forwarded[index + 1]];
    if (arg.startsWith("--hostname=")) return [arg.slice("--hostname=".length)];
    if (arg.startsWith("-H") && arg.length > 2) return [arg.slice(2).replace(/^=/, "")];
    return [];
  });
  return { forwarded, hostnames };
}

function readSupabaseSettings(environment) {
  if (environment.E2E_ARMY === "1") return environment;
  const dedicated = readConfig(localSettingsFile);
  if (dedicated) return dedicated;
  if (hasPublicSettings(environment)) return environment;
  // Keep the project URL and key from the same source.
  for (const file of developmentFiles) {
    const config = readConfig(file);
    if (hasPublicSettings(config)) return config;
  }
  return environment;
}

/** A plain `next dev` or `next start` (not through a launcher) would load these files' service key for a hosted project. */
export function warnIfDirectNextLoadsServiceKey() {
  for (const file of sharedFiles) {
    let config;
    try {
      config = readConfig(file);
    } catch {
      // This advisory check must not block a launch using another file.
      continue;
    }
    if (!config?.SUPABASE_SERVICE_ROLE_KEY?.trim()) continue;
    const url = URL.parse(config.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "");
    if (url && ["http:", "https:"].includes(url.protocol) && !isLoopback(url.hostname)) {
      console.warn(`Direct next dev or next start would hold production's service rights from ${file}. Launch MergeOne local through npm run dev or npm run serve:local, which select the local stack; only the hosted application reaches production Supabase.`);
      return;
    }
  }
}

function isPrivilegedKey(key) {
  if (key.startsWith("sb_secret_")) return true;
  const [, payload, signature] = key.split(".");
  if (!payload || !signature) return false;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).role === "service_role";
  } catch {
    return false;
  }
}

export function httpsOrigins(value, name = "MERGEONE_DEV_HTTPS_ORIGINS") {
  if (!value?.trim()) return [];
  return [...new Set(value.split(",").map((entry) => {
    const url = URL.parse(entry.trim());
    if (!url || url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || isLoopback(url.hostname)) {
      throw new Error(`${name} must contain exact HTTPS origins.`);
    }
    return url.origin;
  }))];
}

/** Proxy origins on which the test-account buttons are opted in; each must be a browser proxy origin. */
function quickLoginOrigins(value, proxyOrigins) {
  const origins = httpsOrigins(value, "MERGEONE_DEV_QUICK_LOGIN_ORIGINS");
  if (origins.some((origin) => !proxyOrigins.includes(origin))) {
    throw new Error("MERGEONE_DEV_QUICK_LOGIN_ORIGINS may list only origins that MERGEONE_DEV_HTTPS_ORIGINS also lists.");
  }
  return origins;
}

/** The local stack's settings and the proxy and test-account options a MergeOne local launch passes to Next. */
export function supabaseDevEnvironment(hostnames, environment) {
  const proxyOrigins = httpsOrigins(environment.MERGEONE_DEV_HTTPS_ORIGINS);
  const quickProxyOrigins = quickLoginOrigins(environment.MERGEONE_DEV_QUICK_LOGIN_ORIGINS, proxyOrigins);
  if (proxyOrigins.length && (environment.E2E_ARMY === "1" || hostnames.some((host) => !isLoopback(host)))) {
    throw new Error("HTTPS proxy origins require a loopback Next server outside TesterArmy.");
  }
  const config = readSupabaseSettings(environment);
  const url = config.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = config.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const service = config.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (!url || !key) {
    throw new Error(`Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY together in ${localSettingsFile} (npm run supabase:local -- start writes it).`);
  }
  let backend;
  try {
    backend = new URL(url);
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL must be a valid Supabase origin.");
  }
  if (backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash ||
    (backend.protocol !== "http:" && backend.protocol !== "https:")) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL must be a valid Supabase origin.");
  }
  if (!isLoopback(backend.hostname)) {
    throw new Error(`MergeOne local requires the local Supabase stack's loopback URL. Run npm run supabase:local -- start, which writes ${localSettingsFile}; only the hosted application reaches production Supabase.`);
  }
  if (isPrivilegedKey(key) || key === service) {
    throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY must be a public Supabase key.");
  }
  return {
    MERGEONE_DEV_SUPABASE_TARGET: "local",
    NEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT: environment.E2E_ARMY !== "1" && config.NEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT === "50" ? "50" : "",
    // Loopback always offers the test accounts to a browser on this machine, with or without a proxy origin.
    MERGEONE_DEV_QUICK_LOGIN: environment.E2E_ARMY !== "1" && hostnames.every(isLoopback) ? "1" : "0",
    // Always set, even empty, so neither the shell nor a .env file opts a proxy origin in unchecked.
    MERGEONE_DEV_QUICK_LOGIN_ORIGINS: quickProxyOrigins.join(","),
    NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: proxyOrigins.join(","),
    NEXT_PUBLIC_SUPABASE_URL: backend.origin,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: key,
    // Always set, even empty, so Next never fills in a hosted service key from .env.local.
    SUPABASE_SERVICE_ROLE_KEY: service,
  };
}
