import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { nextEnvironment, parseDeviceArguments, proxyConfiguration, supabaseBrowserRoutes } from "../../scripts/dev-devices.mjs";

const command = fileURLToPath(new URL("../../scripts/dev-devices.mjs", import.meta.url));
const origin = "https://poste.exemple.ts.net";
const originRule = /--origin doit être une seule origine HTTPS/;

describe("dev:devices arguments", () => {
  it("serves one HTTPS name with Next on 3000 and the proxy on 3080, buttons closed by default", () => {
    const options = parseDeviceArguments(["--origin", "https://Poste.Exemple.ts.net/"], {});
    expect(options).toEqual({ origin, hostname: "poste.exemple.ts.net", quickLogin: false, nextPort: 3000, proxyPort: 3080 });
    expect(nextEnvironment(options)).toEqual({
      MERGEONE_DEV_HOSTS: "poste.exemple.ts.net", MERGEONE_DEV_HTTPS_ORIGINS: origin, MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "",
    });
  });

  it("opens the profile buttons on that origin only with --quick-login", () => {
    const options = parseDeviceArguments(["--origin", origin, "--quick-login", "--port", "3001", "--proxy-port", "3443"], {});
    expect(options).toMatchObject({ quickLogin: true, nextPort: 3001, proxyPort: 3443 });
    expect(nextEnvironment(options).MERGEONE_DEV_QUICK_LOGIN_ORIGINS).toBe(origin);
  });

  it.each([
    ["no origin", [], /Usage/],
    ["an http origin", ["--origin", "http://poste.exemple.ts.net"], originRule],
    ["a loopback address", ["--origin", "https://127.0.0.1"], originRule],
    ["a loopback name", ["--origin", "https://localhost"], originRule],
    ["a name under localhost", ["--origin", "https://poste.localhost"], originRule],
    ["a short form that URL turns into an IP address", ["--origin", "https://1.2.3"], originRule],
    ["an IPv4 address", ["--origin", "https://192.0.2.10"], originRule],
    ["an IPv6 address", ["--origin", "https://[2001:db8::1]"], originRule],
    ["a port", ["--origin", `${origin}:8443`], originRule],
    ["two origins", ["--origin", `${origin},https://autre.exemple.ts.net`], originRule],
    ["a path", ["--origin", `${origin}/app`], originRule],
    ["a name a Caddyfile would read as a placeholder", ["--origin", "https://{env.HOME}.exemple.ts.net"], originRule],
    ["a repeated origin", ["--origin", "https://autre.exemple.ts.net", "--origin", origin], /qu’une fois/],
    ["a repeated flag", ["--origin", origin, "--quick-login", "--quick-login"], /qu’une fois/],
    ["the same port twice", ["--origin", origin, "--port", "3080"], /doivent différer/],
    ["an invalid port", ["--origin", origin, "--proxy-port", "80000"], /numéro de port/],
    ["an unknown option", ["--origin", origin, "--hostname", "0.0.0.0"], /Usage/],
  ])("refuses %s", (_case, args, message) => {
    expect(() => parseDeviceArguments(args, {})).toThrow(message);
  });

  it("refuses a TesterArmy run", () => {
    expect(() => parseDeviceArguments(["--origin", origin], { E2E_ARMY: "1" })).toThrow(/TesterArmy/);
  });
});

describe("dev:devices proxy configuration", () => {
  it("routes the documented browser set to Supabase", () => {
    expect(supabaseBrowserRoutes).toEqual([
      "/auth/v1/token", "/auth/v1/user", "/auth/v1/logout", "/auth/v1/signup", "/auth/v1/resend",
      "/auth/v1/recover", "/auth/v1/verify", "/auth/v1/.well-known/jwks.json",
      "/rest/v1/*", "/storage/v1/*", "/realtime/v1/*",
    ]);
  });

  it("listens on loopback for the device's name only: Supabase without cookies, Next told HTTPS, 404 otherwise", () => {
    expect(proxyConfiguration({ hostname: "poste.exemple.ts.net", proxyPort: 3080, nextPort: 3000, supabasePort: 54321 })).toBe(`{
\tadmin off
\tauto_https off
\tpersist_config off
}

http://:3080 {
\tbind 127.0.0.1
\t@device host poste.exemple.ts.net
\thandle @device {
\t\t@supabase path ${supabaseBrowserRoutes.join(" ")}
\t\thandle @supabase {
\t\t\treverse_proxy 127.0.0.1:54321 {
\t\t\t\theader_up -Cookie
\t\t\t}
\t\t}
\t\thandle {
\t\t\treverse_proxy 127.0.0.1:3000 {
\t\t\t\theader_up X-Forwarded-Proto https
\t\t\t\theader_up -X-Forwarded-Port
\t\t\t}
\t\t}
\t}
\thandle {
\t\trespond 404
\t}
}
`);
  });
});

// Stubs stand in for npm, Caddy and the Next launcher: they log their arguments
// and each signal, and take a moment to exit so that a second signal would show.
const stubLog = `const log = (entry) => fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ who: process.env.STUB_NAME ?? NAME, pid: process.pid, ...entry }) + "\\n");
const serve = () => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
    log({ signal });
    if (signal !== "SIGHUP") setTimeout(() => process.exit(0), 300);
  });
  setInterval(() => {}, 1000);
};`;
const executable = (name: string, body: string) =>
  `#!${process.execPath}\nconst fs = require("node:fs");\nconst NAME = ${JSON.stringify(name)};\n${stubLog}\n${body}\n`;
const stubs = {
  "bin/npm": executable("npm", `log({ args: process.argv.slice(2) }); process.exit(process.env.STUB_NPM_FAIL ? 1 : 0);`),
  "bin/caddy": executable("caddy", `const [action] = process.argv.slice(2);
if (action === "version") process.exit(0);
if (action === "validate") { log({ args: process.argv.slice(2) }); process.exit(0); }
serve();
log({ ready: true });
// Exit on its own once the launcher listens for signals.
const exitLater = () => fs.readFileSync(process.env.STUB_LOG, "utf8").includes('"who":"launcher"')
  ? process.exit(Number(process.env.STUB_CADDY_EXIT)) : setTimeout(exitLater, 20);
if (process.env.STUB_CADDY_EXIT) exitLater();`),
  "cwd/scripts/dev-chatgpt-local.mjs": `import fs from "node:fs";\nconst NAME = "launcher";\n${stubLog}
serve();
log({ ready: true, args: process.argv.slice(2), quickLogin: process.env.MERGEONE_DEV_QUICK_LOGIN_ORIGINS, hosts: process.env.MERGEONE_DEV_HOSTS });\n`,
  "cwd/.env.supabase.local": "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nNEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-public-local\n",
};

type Entry = { who: string; pid: number; ready?: boolean; signal?: string; args?: string[]; quickLogin?: string; hosts?: string };
let root = "";
const held: Server[] = [];

afterEach(async () => {
  // The children run in their own process group: never leave one behind.
  for (const entry of root ? entries() : []) {
    try { process.kill(entry.pid, "SIGKILL"); } catch { /* already gone */ }
  }
  await Promise.all(held.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

function entries(): Entry[] {
  const file = join(root, "log.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
}

const signalsTo = (who: string) => entries().filter((entry) => entry.who === who && entry.signal).map((entry) => entry.signal);
const temporaryFolders = () => readdirSync(join(root, "tmp")).filter((name) => name.startsWith("mergeone-devices-"));

async function prepare() {
  root = await mkdtemp(join(tmpdir(), "mergeone-dev-devices-"));
  for (const folder of ["bin", "cwd/scripts", "tmp"]) await mkdir(join(root, folder), { recursive: true });
  for (const [file, text] of Object.entries(stubs)) await writeFile(join(root, file), text, { mode: 0o755 });
  // Ports the system just handed out, so no other program holds them.
  const servers = await Promise.all([0, 1].map(() => new Promise<Server>((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => resolve(server));
  })));
  const [nextPort, proxyPort] = servers.map((server) => (server.address() as { port: number }).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return { nextPort, proxyPort };
}

function launch(args: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [command, ...args], {
    cwd: join(root, "cwd"),
    env: { PATH: join(root, "bin"), NODE_ENV: "test", TMPDIR: join(root, "tmp"), STUB_LOG: join(root, "log.jsonl"), ...env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done };
}

async function start(args: string[], env: Record<string, string> = {}) {
  const ports = await prepare();
  return { ...launch([...args, "--port", String(ports.nextPort), "--proxy-port", String(ports.proxyPort)], env), ...ports };
}

async function bothReady() {
  for (let waited = 0; !["launcher", "caddy"].every((who) => entries().some((entry) => entry.who === who && entry.ready)); waited += 25) {
    if (waited > 5000) throw new Error("The children did not start.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("dev:devices command", () => {
  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("stops both children once on %s, removes its folder and exits 0", async (signal) => {
    const run = await start(["--origin", origin], { MERGEONE_DEV_QUICK_LOGIN_ORIGINS: origin });
    await bothReady();
    expect(entries().find((entry) => entry.who === "npm")?.args).toEqual(["run", "supabase:local", "--", "start"]);
    expect(entries().find((entry) => entry.who === "launcher")).toMatchObject({
      args: ["--supabase=local", "--port", String(run.nextPort)], quickLogin: "", hosts: "poste.exemple.ts.net",
    });
    expect(temporaryFolders()).toHaveLength(1);

    run.child.kill(signal);
    run.child.kill(signal);
    run.child.kill("SIGHUP");
    const result = await run.done;
    expect(result.code).toBe(0);
    expect(signalsTo("launcher")).toEqual(["SIGTERM"]);
    expect(signalsTo("caddy")).toEqual(["SIGTERM"]);
    expect(temporaryFolders()).toEqual([]);
    expect(result.stdout).toContain("détient toute la base locale");
    expect(result.stdout).toContain("un membre connecté peut aussi y saisir ou remplacer sa clé API");
    expect(result.stdout).toContain("pas de Tailscale Funnel");
    expect(result.stdout).toContain(`\`tailscale serve ${run.proxyPort}\``);
    expect(result.stdout).not.toContain("sans mot de passe");
  });

  it("hands the origin to the launcher and says anyone enters without a password with --quick-login", async () => {
    const run = await start(["--origin", origin, "--quick-login"]);
    await bothReady();
    expect(entries().find((entry) => entry.who === "launcher")?.quickLogin).toBe(origin);
    run.child.kill("SIGTERM");
    expect((await run.done).stdout).toContain("(les clés locales sont publiques) et entre sans mot de passe");
  });

  it("stops the other child and exits 1 when one exits on its own", async () => {
    const run = await start(["--origin", origin], { STUB_CADDY_EXIT: "0" });
    expect((await run.done).code).toBe(1);
    expect(signalsTo("launcher")).toEqual(["SIGTERM"]);
    expect(temporaryFolders()).toEqual([]);
  });

  it("starts nothing when a port is busy", async () => {
    const { nextPort, proxyPort } = await prepare();
    const blocker = createServer();
    held.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(proxyPort, "127.0.0.1", resolve));
    const result = await launch(["--origin", origin, "--port", String(nextPort), "--proxy-port", String(proxyPort)]).done;
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`Le port ${proxyPort} est déjà pris sur 127.0.0.1 : en choisir un autre avec --proxy-port.`);
    expect(entries()).toEqual([]);
  });

  it("starts nothing when local Supabase does not start", async () => {
    const run = await start(["--origin", origin], { STUB_NPM_FAIL: "1" });
    const result = await run.done;
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Supabase local n’a pas démarré");
    expect(entries().map((entry) => entry.who)).toEqual(["npm"]);
    expect(temporaryFolders()).toEqual([]);
  });

  it("asks for Caddy before starting anything when it is not on the PATH", async () => {
    await prepare();
    await rm(join(root, "bin", "caddy"));
    const result = await launch(["--origin", origin]).done;
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Caddy est introuvable");
    expect(entries()).toEqual([]);
  });
});
