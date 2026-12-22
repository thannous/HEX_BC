// The second production build of a TesterArmy run: MergeOne local, as `npm run serve:local` builds it
// (NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME=1), in a directory of its own, for the ChatGPT journeys. Each of them used to start
// and compile its own `next dev`. The first build keeps the hosted behaviour the other journeys check.
//
// node scripts/tester-army/local-runtime-build.mjs   (environment of the owned stack)
import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LOCAL_RUNTIME_DIRECTORY = ".build/tester-army/local";
export const LOCAL_RUNTIME_DIST = `${LOCAL_RUNTIME_DIRECTORY}/next`;
export const LOCAL_RUNTIME_ACTIONS = `${LOCAL_RUNTIME_DIST}/server/server-reference-manifest.json`;

/** Markers MergeOne local refuses to start under (src/lib/local-runtime.ts, next.config.ts). */
const REFUSED = ["NODE_ENV", "CI", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_TARGET_ENV", "NEXT_PUBLIC_VERCEL_ENV", "E2E_ARMY"];

/** The campaign's environment as MergeOne local, for its build and its servers: the owned loopback stack only. */
export function localRuntimeEnvironment(source) {
  const backend = URL.parse(source.NEXT_PUBLIC_SUPABASE_URL ?? "");
  if (backend?.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(backend.hostname) || !backend.port) {
    throw new Error("MergeOne local requires the campaign's own loopback stack.");
  }
  const env = { ...source, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${backend.port}`, MERGEONE_LOCAL_RUNTIME: "1", NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "1",
    MERGEONE_LOCAL_BUILD_OWNER: "tester-army", MERGEONE_CHATGPT_LOCAL: "", NEXT_TELEMETRY_DISABLED: "1" };
  for (const name of REFUSED) delete env[name];
  return env;
}

/** Whether one of these journey files (none: the whole selection) starts chatGptLocalServer, itself or through its support. */
export function needsLocalRuntime(files = []) {
  return (files.length ? files : globSync("e2e/army/*/*.e2e.ts", { cwd: root }))
    .some((file) => /chatgpt-local-(?:journey|intake)-support/u.test(readFileSync(path.join(root, file), "utf8")));
}

export function buildLocalRuntime(source = process.env) {
  mkdirSync(path.join(root, LOCAL_RUNTIME_DIRECTORY), { recursive: true });
  // Read by next.config.ts. Types are the quality gate's: this build skips them.
  writeFileSync(path.join(root, LOCAL_RUNTIME_DIRECTORY, "tsconfig.json"), `${JSON.stringify({
    extends: "../../../tsconfig.json", compilerOptions: { paths: { "@/*": ["../../../src/*"] } },
    include: ["../../../next-env.d.ts", "../../../src/**/*.ts", "../../../src/**/*.tsx", "next/types/**/*.ts"],
    exclude: ["../../../node_modules", "../../../src/**/*.test.ts", "../../../src/**/*.test.tsx"],
  }, null, 2)}\n`);
  const result = spawnSync(process.execPath, ["scripts/next-build.mjs", "--turbopack"], { cwd: root, stdio: "inherit",
    env: { ...localRuntimeEnvironment(source), MERGEONE_SKIP_BUILD_TYPECHECK: "1" } });
  if (result.status !== 0 || !existsSync(path.join(root, LOCAL_RUNTIME_DIST, "BUILD_ID"))) throw new Error("The MergeOne local build failed.");
}

if (import.meta.main) buildLocalRuntime();
