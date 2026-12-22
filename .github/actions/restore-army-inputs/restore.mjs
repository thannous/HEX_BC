// Invoke the same actions/cache/restore distribution as the sequential
// steps, one process per independent directory. A missing receipt leaves
// the ordinary action in charge. Never restore a production build here.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expand } from "./expand.mjs";

const revision = "55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const checksum = "8522c6be9a4650a3b1571f7222293f262cc4c4708fbe061d8ed04654d476cf16";
const services = ["postgres", "postgrest", "auth", "storage", "realtime", "mailpit", "edge-runtime"];

/** @typedef {{name: string, files: string, key: string, prefix?: string, main?: string, restoreKeys?: string}} CacheRequest */

/** @returns {CacheRequest[]} */
export function requests(env) {
  const { INPUT_MODULES: modules, INPUT_SERVICES: stack, INPUT_COMPILER: compiler, GITHUB_SHA: sha } = env;
  if (env.GITHUB_EVENT_NAME !== "pull_request" || env.RUNNER_OS !== "Linux" || env.RUNNER_ARCH !== "X64" ||
      !/^[a-f0-9]{40}$/u.test(sha) || !/^[a-f0-9]{64}$/u.test(modules)) return [];
  const dependencies = { name: "modules", files: "node_modules", key: `node-modules-Linux-X64-${modules}` };
  const { INPUT_PRODUCTION: production, INPUT_PR: pr, INPUT_BASE: base } = env;
  if (production) {
    // Match the quality job's existing search order. No native services,
    // Army compiler cache or partial checkout for the production smoke.
    if (stack || compiler || env.INPUT_DEPTH || !/^[1-9]\d*$/u.test(pr) || !/^[a-f0-9]{40}$/u.test(base) ||
        !/^[a-f0-9]{64}$/u.test(production)) return [];
    const prefix = `production-next-turbopack-pr-${pr}-Linux-X64-${production}-`;
    const main = `production-next-turbopack-Linux-X64-${production}-`;
    return [dependencies, { name: "production", files: ".next/cache/turbopack", key: prefix + sha, prefix, main,
      restoreKeys: [prefix, main + base, main].join("\n") }];
  }
  if (!/^[a-f0-9]{64}$/u.test(stack)) return [];
  /** @type {CacheRequest[]} */
  const inputs = [
    dependencies,
    { name: "services", files: services.map(name => `~/.supabase/cache/stack/slim-services/${name}`).join("\n"),
      key: `supabase-stack-app-Linux-X64-${stack}` },
  ];
  if (/^[a-f0-9]{64}$/u.test(compiler)) {
    const prefix = `army-next-turbopack-Linux-${compiler}-`;
    // The hosted build's cache and MergeOne local's (scripts/tester-army/local-runtime-build.mjs), saved together.
    inputs.push({ name: "compiler", files: [".build/tester-army/next/cache/turbopack", ".build/tester-army/local/next/cache/turbopack"].join("\n"),
      key: prefix + sha, prefix });
  }
  return inputs;
}

// @actions/core writes even a one-line output as a delimited field.
/** @param {CacheRequest} request */
export function restored(raw, request) {
  const { key, prefix } = request;
  const values = new Map();
  const lines = raw.replaceAll("\r\n", "\n").trimEnd().split("\n");
  for (let i = 0; i < lines.length; i += 3) {
    const field = /^(cache-hit|cache-matched-key|cache-primary-key)<<(ghadelimiter_[a-f0-9-]+)$/u.exec(lines[i]);
    if (!field || field[2] !== lines[i + 2] || values.has(field[1])) return false;
    values.set(field[1], lines[i + 1]);
  }
  const actual = values.get("cache-matched-key");
  if (values.get("cache-primary-key") !== key || !actual) return false;
  if (actual === key) return values.get("cache-hit") === "true";
  return values.get("cache-hit") === "false" &&
    [prefix, request.main].some(start => start && actual.startsWith(start) && /^[a-f0-9]{40}$/u.test(actual.slice(start.length)));
}

export async function distribution(directory, request = fetch) {
  const response = await request(`https://raw.githubusercontent.com/actions/cache/${revision}/dist/restore-only/index.js`,
    { redirect: "error", signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error("Missing distribution");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== checksum) throw new Error("Invalid distribution");
  const script = path.join(directory, "restore-only.mjs");
  await writeFile(script, bytes, { flag: "wx", mode: 0o600 });
  return script;
}

/** @param {CacheRequest[]} inputs */
export async function parallel(script, inputs, env) {
  const results = await Promise.allSettled(inputs.map(async input => {
    const began = Date.now();
    const output = path.join(path.dirname(script), input.name + ".out");
    await writeFile(output, "", { flag: "wx", mode: 0o600 });
    const ok = await new Promise(resolve => {
      const job = spawn(process.execPath, [script], { stdio: ["ignore", "inherit", "inherit"],
        env: { ...env, INPUT_KEY: input.key, INPUT_PATH: input.files, "INPUT_RESTORE-KEYS": input.restoreKeys ?? input.prefix ?? "",
          "INPUT_LOOKUP-ONLY": "false", "INPUT_FAIL-ON-CACHE-MISS": "false", INPUT_ENABLECROSSOSARCHIVE: "false",
          GITHUB_OUTPUT: output } });
      job.once("error", () => resolve(false));
      job.once("close", code => resolve(code === 0));
    });
    const hit = ok && restored(await readFile(output, "utf8"), input);
    console.log(`Army cache ${input.name}: ${hit ? "restored" : "fallback"} in ${Date.now() - began} ms`);
    return hit;
  }));
  return results.flatMap((result, index) =>
    result.status === "fulfilled" && result.value ? [inputs[index].name + "=true"] : []);
}

// Hold back cache outputs until the whole public checkout is proven.
// An incomplete checkout must cause the ordinary checkout and cache
// actions to run, even if a concurrent cache restore succeeded.
export async function restoreInputs(env, checkout = expand, restore = restoreCaches) {
  const started = Date.now();
  const [source, cache] = await Promise.allSettled([
    env.INPUT_DEPTH ? checkout(env) : true,
    restore(env),
  ]);
  if (source.status !== "fulfilled" || !source.value) {
    console.log("Retrying the complete checkout and ordinary cache actions.");
    return;
  }
  const lines = cache.status === "fulfilled" ? cache.value : [];
  if (env.INPUT_DEPTH) {
    console.log(`Army full checkout and cache inputs joined in ${Date.now() - started} ms`);
    lines.push("expanded=true");
  }
  if (lines.length) await appendFile(env.GITHUB_OUTPUT, lines.join("\n") + "\n");
}

async function restoreCaches(env) {
  const inputs = requests(env);
  if (!inputs.length) return [];
  const directory = await mkdtemp(path.join(env.RUNNER_TEMP, "army-restores-"));
  return parallel(await distribution(directory), inputs, env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  restoreInputs(process.env).catch(() => console.log("Using the standard cache actions."));
}
