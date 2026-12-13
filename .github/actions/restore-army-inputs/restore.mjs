// Invoke the same actions/cache/restore distribution as the sequential
// steps, one process per independent directory. A missing receipt leaves
// the ordinary action in charge. Never restore a production build here.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const revision = "55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const checksum = "8522c6be9a4650a3b1571f7222293f262cc4c4708fbe061d8ed04654d476cf16";
const services = ["postgres", "postgrest", "auth", "storage", "realtime", "mailpit", "edge-runtime"];

/** @typedef {{name: string, files: string, key: string, prefix?: string}} CacheRequest */

export function requests(env) {
  const { INPUT_MODULES: modules, INPUT_SERVICES: stack, INPUT_COMPILER: compiler, GITHUB_SHA: sha } = env;
  if (env.GITHUB_EVENT_NAME !== "pull_request" || env.RUNNER_OS !== "Linux" || env.RUNNER_ARCH !== "X64" ||
      !/^[a-f0-9]{40}$/u.test(sha) || ![modules, stack].every(key => /^[a-f0-9]{64}$/u.test(key))) return [];
  /** @type {CacheRequest[]} */
  const inputs = [
    { name: "modules", files: "node_modules", key: `node-modules-Linux-X64-${modules}` },
    { name: "services", files: services.map(name => `~/.supabase/cache/stack/slim-services/${name}`).join("\n"),
      key: `supabase-stack-app-Linux-X64-${stack}` },
  ];
  if (/^[a-f0-9]{64}$/u.test(compiler)) {
    const prefix = `army-next-turbopack-Linux-${compiler}-`;
    inputs.push({ name: "compiler", files: ".build/tester-army/next/cache/turbopack", key: prefix + sha, prefix });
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
    Boolean(prefix && actual.startsWith(prefix) && /^[a-f0-9]{40}$/u.test(actual.slice(prefix.length)));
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
        env: { ...env, INPUT_KEY: input.key, INPUT_PATH: input.files, "INPUT_RESTORE-KEYS": input.prefix ?? "",
          "INPUT_LOOKUP-ONLY": "false", "INPUT_FAIL-ON-CACHE-MISS": "false", INPUT_ENABLECROSSOSARCHIVE: "false",
          GITHUB_OUTPUT: output } });
      job.once("error", () => resolve(false));
      job.once("close", code => resolve(code === 0));
    });
    const hit = ok && restored(await readFile(output, "utf8"), input);
    console.log(`Army cache ${input.name}: ${hit ? "restored" : "fallback"} in ${Date.now() - began} ms`);
    return hit;
  }));
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled" && result.value) await appendFile(env.GITHUB_OUTPUT, inputs[index].name + "=true\n");
  }
}

async function main(env) {
  const inputs = requests(env);
  if (!inputs.length) return;
  const directory = await mkdtemp(path.join(env.RUNNER_TEMP, "army-restores-"));
  await parallel(await distribution(directory), inputs, env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(() => console.log("Using the standard cache actions."));
}
