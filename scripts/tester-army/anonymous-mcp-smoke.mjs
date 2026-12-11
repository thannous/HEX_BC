import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { assertInstalledDependencies } from "./installed-dependencies.mjs";
import { prepareArmyTypeScriptConfig } from "./local-recipe-common.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const runner = new URL("../../node_modules/e2e/dist/cli/bin.js", import.meta.url);
const origin = URL.parse(process.env.E2E_ARMY_BASE_URL ?? "http://localhost:3107");
assert(origin?.hostname === "localhost" && origin.port && origin.port !== "0" && origin.href === `http://localhost:${origin.port}/`,
  "MCP smoke requires a fixed localhost HTTP origin.");
assert(!(await readdir(root)).some((name) => /^\.env(?:$|\.(?!example$))/u.test(name)),
  "Run MCP smoke from a checkout without active .env files.");
const { packages } = assertInstalledDependencies(root);
const ownedApp = process.argv[2] === "--owned-app";
if (!ownedApp) await prepareArmyTypeScriptConfig(root);

// The probe issues only fixed MCP requests. Its server reads the same anonymous
// app target as smoke and receives no project credentials or model keys.
const child = spawn(process.execPath, [fileURLToPath(runner), "mcp", "--target", "chromium-desktop", "--max-sessions", "1"], {
  cwd: root,
  env: {
    ...Object.fromEntries(["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP", "PLAYWRIGHT_BROWSERS_PATH"]
      .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])),
    E2E_ARMY_BASE_URL: origin.origin,
    ...(ownedApp ? { E2E_ARMY_SUITE: "anonymous", E2E_ARMY_SERVER_MODE: "owned-anonymous" } : {}),
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "army-anonymous-smoke-no-auth",
    E2E_TELEMETRY_DISABLED: "1",
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: ["pipe", "pipe", "inherit"],
});
const closed = new Promise((resolve) => child.once("close", resolve));
const interrupt = () => child.kill("SIGINT");
const terminate = () => child.kill("SIGTERM");
process.once("SIGINT", interrupt);
process.once("SIGTERM", terminate);
const deadline = setTimeout(terminate, 115_000);
const forceShutdown = setTimeout(() => child.kill("SIGKILL"), 120_000);
const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
// Server errors are reported through the request being awaited below.
child.stdin.on("error", () => child.stdout.destroy());
child.on("error", () => child.stdout.destroy());
let lastId = 0;
function send(message) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}
async function request(method, params) {
  const id = ++lastId;
  send({ id, method, params });
  for (;;) {
    const { value, done } = await replies.next();
    assert(!done, `MCP closed while awaiting ${method}.`);
    const reply = JSON.parse(value);
    if (reply.id !== id) continue;
    assert(!reply.error && reply.result, `MCP request ${method} failed.`);
    return reply.result;
  }
}
async function tool(name, args) {
  const result = await request("tools/call", { name, arguments: args });
  assert(!result.isError, `MCP tool ${name}/${args.tool ?? "session"} failed.`);
  return result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
}

const loginLocator = 'screen.getByRole("heading", "Connexion", { exact: true })';
let serverExitCode;
try {
  const hello = await request("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "mergeone-anonymous-smoke", version: "1.0.0" },
  });
  assert.equal(hello.serverInfo.version, packages.e2e.version);
  send({ method: "notifications/initialized" });
  await tool("open_session", { path: "/login" });
  try {
    assert(/heading "Connexion"/u.test(await tool("call", { tool: "observe" })), "MCP observation did not show the login heading.");
    await tool("call", { tool: "run_code", args: { code: `await expect(browser).toHaveURL("/login");\nawait expect(${loginLocator}).toBeVisible();` } });
    const lines = await tool("call", { tool: "test_lines" });
    assert(/await expect\(screen\.getByRole\(.*Connexion.*\)\)\.toBeVisible\(\)/u.test(lines), "MCP did not retain the verified locator assertion.");
  } finally {
    await tool("close_session", {});
  }
} finally {
  child.stdin.end();
  serverExitCode = await closed;
  clearTimeout(deadline);
  clearTimeout(forceShutdown);
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", terminate);
}
assert.equal(serverExitCode, 0, "MCP server did not shut down cleanly.");
const receipt = JSON.stringify({ runner: packages.e2e.version, target: "chromium-desktop", path: "/login", locator: loginLocator,
  checkpoints: ["observe", "run_code", "test_lines", "close_session"], status: "passed" });
if (ownedApp) await writeFile(new URL("../../.e2e/army/mcp-smoke.json", import.meta.url), `${receipt}\n`, { flag: "wx" });
console.log(receipt);
