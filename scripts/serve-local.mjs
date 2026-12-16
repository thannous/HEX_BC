// MergeOne local as a production build: `next build` with the local stack's public settings and the MergeOne local
// opt-in baked in (src/lib/local-runtime.ts), then `next start` on loopback. Same features as the development server
// (local ChatGPT plan, takeoff and intake workers, test-account buttons, HTTPS proxy origin), served faster to a
// tablet. Only the hosted application reaches production Supabase; this command never does.
//
// The build has its own directory, .build/local/next (next.config.ts chooses it when the opt-in is baked): another
// `next build` of the checkout (npm run build, verify:pr) cleans .next, never this one, and a development server keeps
// .next/dev. Only a new serve:local build replaces it, and the stamp written beside it lets --skip-build serve nothing
// else.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { localAiStack } from "./dev-ai-local.mjs";
import { devFeatureEnvironment, readDevelopmentFiles } from "./dev-features.mjs";
import { httpsOrigins, productionFiles, supabaseDevEnvironment } from "./dev-supabase-env.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const usage = "Usage : npm run serve:local -- [--port 3000] [--origin https://<nom>[:<port>]] [--quick-login] [--skip-build]";
/** The local build's directory and TypeScript configuration, as next.config.ts names them under the opt-in. */
export const buildDirectory = path.join(".build", "local", "next");
const typeScriptConfig = path.join(".build", "local", "tsconfig.json");
/** Written into the build directory once a build succeeds; the next build deletes it. */
export const stampFile = path.join(buildDirectory, "mergeone-serve-local.json");
/** Markers of a hosted, CI or TesterArmy process: MergeOne local refuses to start under any of them. */
const refusedMarkers = ["VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_TARGET_ENV", "NEXT_PUBLIC_VERCEL_ENV", "E2E_ARMY"];
const relayedSignals = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * The local stack's API as MergeOne local requires it at run time (isLocalSupabaseOrigin in src/lib/local-runtime.ts,
 * which serve-local.test.ts compares with this one): exactly http://127.0.0.1:<port>. Checked here before a build.
 */
export function isLocalStackOrigin(value) {
  const url = URL.parse(value ?? "");
  return Boolean(url && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port &&
    `${url.origin}/` === url.href && value.replace(/\/$/, "") === url.origin);
}

function ciMarked(value) {
  const ci = value?.trim().toLowerCase();
  return Boolean(ci && ci !== "0" && ci !== "false");
}

/** The command's options; every rule that does not need the disk or the network. */
export function parseServeArguments(args) {
  let parsed;
  try {
    parsed = parseArgs({
      args, strict: true, allowPositionals: false, tokens: true,
      options: {
        port: { type: "string" }, origin: { type: "string" },
        "quick-login": { type: "boolean" }, "skip-build": { type: "boolean" },
      },
    });
  } catch {
    throw new Error(usage);
  }
  const names = parsed.tokens.filter((token) => token.kind === "option").map((token) => token.name);
  if (new Set(names).size !== names.length) throw new Error(`Chaque option ne se donne qu’une fois. ${usage}`);
  const { values } = parsed;
  const portText = values.port ?? "3000";
  if (!/^\d{1,5}$/.test(portText) || Number(portText) < 1024 || Number(portText) > 65535) {
    throw new Error("--port doit être un numéro de port entre 1024 et 65535.");
  }
  let origin = "";
  if (values.origin !== undefined) {
    let origins;
    try {
      origins = httpsOrigins(values.origin, "--origin");
    } catch {
      origins = [];
    }
    if (origins.length !== 1) {
      throw new Error("--origin doit être une seule origine HTTPS exacte, sans chemin, par exemple https://poste.exemple.ts.net ou https://poste.exemple.ts.net:8443.");
    }
    [origin] = origins;
  }
  if (values["quick-login"] && !origin) {
    throw new Error("--quick-login ouvre aussi les comptes de test sur l’origine HTTPS : donner --origin. En boucle locale, ils sont toujours ouverts.");
  }
  return { port: Number(portText), origin, quickLogin: Boolean(values["quick-login"]), skipBuild: Boolean(values["skip-build"]) };
}

/** Refuses a hosted, CI or TesterArmy context, from the shell or from an .env file Next loads for a production build. */
export function assertLocalContext(environment, files) {
  for (const [source, values] of [["l’environnement", environment], ["les fichiers .env", files]]) {
    const marker = refusedMarkers.find((name) => values[name]) ?? (ciMarked(values.CI) ? "CI" : undefined);
    if (marker) {
      throw new Error(`MergeOne local ne démarre pas avec ${marker} dans ${source} : cette variable marque l’hébergement, la CI ou une campagne TesterArmy.`);
    }
  }
}

/**
 * The environment of the build and of the server: the local stack (validated by dev-supabase-env.mjs, then required
 * on exactly http://127.0.0.1:<port>), the opt-in on both sides, the features a local launch turns on, the local
 * ChatGPT plan, and the proxy origin with its test-account opt-in when given.
 */
export function serveEnvironment({ port, origin, quickLogin }, environment, files) {
  assertLocalContext(environment, files);
  const backend = supabaseDevEnvironment(["127.0.0.1"], {
    ...environment,
    // The command's options decide; a value left in the shell or an .env file opts nothing in.
    MERGEONE_DEV_HTTPS_ORIGINS: origin,
    MERGEONE_DEV_QUICK_LOGIN_ORIGINS: quickLogin ? origin : "",
  });
  if (!isLocalStackOrigin(backend.NEXT_PUBLIC_SUPABASE_URL)) {
    throw new Error("L’API Supabase locale doit écouter sur http://127.0.0.1:<port> : relancer npm run supabase:local -- start, qui réécrit .env.supabase.local.");
  }
  const features = devFeatureEnvironment({ environment, files });
  const env = { ...environment, ...features.defaults, ...backend };
  // Next sets NODE_ENV itself (production) for build and start.
  delete env.NODE_ENV;
  // The proxy's name joins the hosts MergeOne local answers to, as dev:devices does (chatgpt-local-auth.ts).
  if (origin) env.MERGEONE_DEV_HOSTS = new URL(origin).hostname;
  Object.assign(env, {
    MERGEONE_DEV_HTTPS_ORIGINS: origin,
    MERGEONE_LOCAL_AI_STACK: localAiStack(backend, environment, files),
    MERGEONE_LOCAL_RUNTIME: "1",
    NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "1",
    PORT: String(port),
  });
  return { env, lines: features.lines };
}

/**
 * The values `next build` inlines (NEXT_PUBLIC_*, the environment winning over the .env files as it does for Next):
 * a build serves only the settings it was made with.
 */
export function bakedDigest(env, files = {}) {
  const values = { ...files, ...env };
  const baked = Object.keys(values).filter((name) => name.startsWith("NEXT_PUBLIC_")).sort().map((name) => [name, values[name]]);
  return createHash("sha256").update(JSON.stringify(baked)).digest("hex");
}

/** The stamp of the local build when it was made by this command with these settings, else null. */
export function readMatchingStamp(root, digest) {
  try {
    const stamp = JSON.parse(readFileSync(path.join(root, stampFile), "utf8"));
    if (stamp?.version !== 1 || stamp.baked !== digest || !existsSync(path.join(root, buildDirectory, "BUILD_ID"))) return null;
    return { commit: typeof stamp.commit === "string" ? stamp.commit : "", branch: typeof stamp.branch === "string" ? stamp.branch : "" };
  } catch {
    return null;
  }
}

function git(args) {
  try {
    return execFileSync("git", args, { cwd: repositoryRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** Runs one child to its end, relaying a signal sent to this process alone (launchd, a parent); resolves its exit code. */
function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: repositoryRoot, env, stdio: "inherit" });
    const relay = (signal) => child.kill(signal);
    for (const signal of relayedSignals) process.on(signal, relay);
    const finish = (code) => {
      for (const signal of relayedSignals) process.off(signal, relay);
      resolve(code);
    };
    child.on("error", () => finish(1));
    child.on("exit", (code, signal) => finish(signal ? 128 + (os.constants.signals[signal] ?? 0) : code ?? 1));
  });
}

async function serveLocal() {
  const options = parseServeArguments(process.argv.slice(2));
  const files = readDevelopmentFiles(productionFiles);
  const { env, lines } = serveEnvironment(options, process.env, files);
  if (!(await portFree(options.port))) {
    throw new Error(`Le port ${options.port} est déjà pris sur 127.0.0.1 : en choisir un autre avec --port.`);
  }
  const digest = bakedDigest(env, files);
  let built;
  if (options.skipBuild) {
    built = readMatchingStamp(repositoryRoot, digest);
    if (!built) {
      throw new Error(`Aucun build de serve:local ne correspond à ces réglages dans ${buildDirectory} (pas encore construit, ou la base locale, l’origine ou une fonction a changé) : relancer sans --skip-build.`);
    }
  } else {
    if (lines.length) console.log(lines.join("\n"));
    const buildEnv = { ...env, MERGEONE_LOCAL_AI_STACK: "", MERGEONE_SKIP_BUILD_TYPECHECK: env.MERGEONE_SKIP_BUILD_TYPECHECK ?? "1" };
    built = { commit: git(["rev-parse", "HEAD"]), branch: git(["rev-parse", "--abbrev-ref", "HEAD"]) };
    // Like TesterArmy's: the build's route types stay out of the repository's tsconfig.json.
    mkdirSync(path.join(repositoryRoot, path.dirname(typeScriptConfig)), { recursive: true });
    writeFileSync(path.join(repositoryRoot, typeScriptConfig), `${JSON.stringify({
      extends: "../../tsconfig.json",
      compilerOptions: { paths: { "@/*": ["../../src/*"] } },
      include: ["../../next-env.d.ts", "../../src/**/*.ts", "../../src/**/*.tsx", "next/types/**/*.ts"],
      exclude: ["../../node_modules", "../../src/**/*.test.ts", "../../src/**/*.test.tsx"],
    }, null, 2)}\n`);
    const code = await run([path.join(repositoryRoot, "scripts/next-build.mjs"), "--turbopack"], buildEnv);
    if (code !== 0) {
      process.exitCode = code;
      return;
    }
    writeFileSync(path.join(repositoryRoot, stampFile), `${JSON.stringify({ version: 1, baked: digest, ...built })}\n`);
  }
  console.log([
    `MergeOne local (build de production, Supabase local) : http://127.0.0.1:${options.port}/login`,
    ...(options.origin ? [
      `Origine HTTPS déclarée : ${options.origin}${options.quickLogin ? ", avec les comptes de test" : ""}. Le frontal (Caddy et Tailscale Serve) se monte à part : docs/testing/development-https.md.`,
    ] : []),
  ].join("\n"));
  // A build takes minutes: the port may have been taken meanwhile.
  if (!(await portFree(options.port))) {
    throw new Error(`Le port ${options.port} a été pris pendant le build : relancer avec --skip-build et un autre --port.`);
  }
  const nextCli = createRequire(import.meta.url).resolve("next/dist/bin/next");
  process.exitCode = await run([nextCli, "start", "--hostname", "127.0.0.1", "--port", String(options.port)], {
    ...env, MERGEONE_LOCAL_BUILD_COMMIT: built.commit, MERGEONE_LOCAL_BUILD_BRANCH: built.branch,
  });
}

if (import.meta.main) {
  serveLocal().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
