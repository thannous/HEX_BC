// Serves the local development app to the developer's own tablet or phone: local
// Supabase, Next on loopback and a Caddy proxy on loopback, which a front with a
// certificate the device trusts (Tailscale Serve, for example) serves over HTTPS.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { httpsOrigins, supabaseDevEnvironment } from "./dev-supabase-env.mjs";

const usage = "Usage : npm run dev:devices -- --origin https://<nom> [--quick-login] [--port 3000] [--proxy-port 3080]";
const originRule = "--origin doit être une seule origine HTTPS, sans port, avec un nom DNS, par exemple https://poste.exemple.ts.net.";
const stopSignals = ["SIGINT", "SIGTERM", "SIGHUP"];

/** The Supabase routes the browser calls; everything else of the API stays on loopback. */
export const supabaseBrowserRoutes = [
  "/auth/v1/token", "/auth/v1/user", "/auth/v1/logout", "/auth/v1/signup", "/auth/v1/resend",
  "/auth/v1/recover", "/auth/v1/verify", "/auth/v1/.well-known/jwks.json",
  "/rest/v1/*", "/storage/v1/*", "/realtime/v1/*",
];

function port(value, name) {
  if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(`${name} doit être un numéro de port.`);
  }
  return Number(value);
}

/** A DNS name the Caddyfile can carry as a token: no IP literal, no loopback name, no placeholder. */
function deviceHostname(value) {
  let url;
  try {
    const origins = httpsOrigins(value);
    url = origins.length === 1 ? new URL(origins[0]) : undefined;
  } catch {
    // Same rules as the launcher's proxy origins; the message below names them.
  }
  const labels = url?.hostname.split(".") ?? [];
  if (!url || url.port || labels.length < 2 || /^\d+$/.test(labels.at(-1)) || labels.at(-1) === "localhost" ||
    labels.some((label) => !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label))) {
    throw new Error(originRule);
  }
  return url;
}

export function parseDeviceArguments(args, environment) {
  let parsed;
  try {
    parsed = parseArgs({
      args, strict: true, allowPositionals: false, tokens: true,
      options: {
        origin: { type: "string" }, "quick-login": { type: "boolean" },
        port: { type: "string" }, "proxy-port": { type: "string" },
      },
    });
  } catch {
    throw new Error(usage);
  }
  const names = parsed.tokens.filter((token) => token.kind === "option").map((token) => token.name);
  if (new Set(names).size !== names.length) throw new Error(`Chaque option ne se donne qu’une fois. ${usage}`);
  const { values } = parsed;
  if (!values.origin) throw new Error(usage);
  if (environment.E2E_ARMY === "1") throw new Error("dev:devices ne démarre pas dans une campagne TesterArmy.");
  const url = deviceHostname(values.origin);
  const nextPort = port(values.port ?? "3000", "--port");
  const proxyPort = port(values["proxy-port"] ?? "3080", "--proxy-port");
  if (nextPort === proxyPort) throw new Error("--port et --proxy-port doivent différer.");
  return { origin: url.origin, hostname: url.hostname, quickLogin: Boolean(values["quick-login"]), nextPort, proxyPort };
}

/** What Next receives on top of its environment; the opt-in is always written, empty without --quick-login. */
export function nextEnvironment({ origin, hostname, quickLogin }) {
  return {
    MERGEONE_DEV_HOSTS: hostname,
    MERGEONE_DEV_HTTPS_ORIGINS: origin,
    MERGEONE_DEV_QUICK_LOGIN_ORIGINS: quickLogin ? origin : "",
  };
}

/**
 * Caddyfile: loopback only, the device's name only, cookies kept from Supabase, HTTPS told to Next.
 * Caddy keeps Host and replaces a client's X-Forwarded-Host with it; a client's port claim is dropped.
 */
export function proxyConfiguration({ hostname, proxyPort, nextPort, supabasePort }) {
  return `{
\tadmin off
\tauto_https off
\tpersist_config off
}

http://:${proxyPort} {
\tbind 127.0.0.1
\t@device host ${hostname}
\thandle @device {
\t\t@supabase path ${supabaseBrowserRoutes.join(" ")}
\t\thandle @supabase {
\t\t\treverse_proxy 127.0.0.1:${supabasePort} {
\t\t\t\theader_up -Cookie
\t\t\t}
\t\t}
\t\thandle {
\t\t\treverse_proxy 127.0.0.1:${nextPort} {
\t\t\t\theader_up X-Forwarded-Proto https
\t\t\t\theader_up -X-Forwarded-Port
\t\t\t}
\t\t}
\t}
\thandle {
\t\trespond 404
\t}
}
`;
}

/** What the command prints once its children are started. */
export function startNotice({ origin, hostname, quickLogin, proxyPort }) {
  return [
    `Quiconque joint ce proxy détient toute la base locale (les clés locales sont publiques)${quickLogin ? " et entre sans mot de passe dans tout profil de test, administrateur compris" : ""} : garder le frontal HTTPS sur ses propres appareils, jamais publié sur Internet (pas de Tailscale Funnel).`,
    `Dans un second terminal, servir http://127.0.0.1:${proxyPort} en HTTPS sous ${hostname}, par exemple \`tailscale serve ${proxyPort}\` (certificats HTTPS du tailnet activés, Tailscale ouvert sur l’appareil ; sans --bg, qui survit à cette commande).`,
    `Sur l’appareil, ouvrir ${origin}/login ; un membre connecté peut aussi y saisir ou remplacer sa clé API. Supabase local reste démarré après l’arrêt.`,
  ].join("\n");
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error?.code === "ENOENT") return { missing: true };
  return { ok: result.status === 0 };
}

function portFree(value) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port: value, host: "127.0.0.1", exclusive: true }, () => server.close(() => resolve(true)));
  });
}

async function startDevices() {
  const options = parseDeviceArguments(process.argv.slice(2), process.env);
  // The terminal, npm and a parent may each deliver a signal: the first stops everything, the rest are ignored.
  let requested = false;
  let stopChildren = () => {};
  for (const signal of stopSignals) process.on(signal, () => { if (!requested) { requested = true; stopChildren(); } });

  if (run("caddy", ["version"], { stdio: "ignore" }).missing) {
    throw new Error("Caddy est introuvable dans le PATH. L’installer avec le gestionnaire de paquets du poste (par exemple `brew install caddy`), puis relancer.");
  }
  for (const [name, value] of [["--port", options.nextPort], ["--proxy-port", options.proxyPort]]) {
    if (!(await portFree(value))) throw new Error(`Le port ${value} est déjà pris sur 127.0.0.1 : en choisir un autre avec ${name}.`);
  }
  if (requested) return;
  // From here to the children's start the code is synchronous: a signal that
  // arrives meanwhile is handled once stopChildren can reach them.
  if (!run("npm", ["run", "supabase:local", "--", "start"]).ok) throw new Error("Supabase local n’a pas démarré.");

  const env = { ...process.env, ...nextEnvironment(options) };
  const supabase = new URL(supabaseDevEnvironment("local", [], env).NEXT_PUBLIC_SUPABASE_URL);
  if (supabase.protocol !== "http:" || supabase.hostname !== "127.0.0.1" || !supabase.port) {
    throw new Error("L’API Supabase locale doit écouter sur http://127.0.0.1:<port>/.");
  }
  const directory = mkdtempSync(join(tmpdir(), "mergeone-devices-"));
  const removeDirectory = () => rmSync(directory, { recursive: true, force: true });
  const config = join(directory, "Caddyfile");
  writeFileSync(config, proxyConfiguration({ ...options, supabasePort: Number(supabase.port) }), { mode: 0o600 });
  const caddyArgs = ["--config", config, "--adapter", "caddyfile"];
  if (!run("caddy", ["validate", ...caddyArgs]).ok) {
    removeDirectory();
    throw new Error("Caddy refuse la configuration générée.");
  }

  // Their own process group: only this command signals them, once.
  const spawnOptions = { stdio: ["ignore", "inherit", "inherit"], detached: true };
  const children = [
    spawn(process.execPath, ["scripts/dev-chatgpt-local.mjs", "--supabase=local", "--port", String(options.nextPort)], { ...spawnOptions, env }),
    spawn("caddy", ["run", ...caddyArgs], spawnOptions),
  ];
  const signalled = new Set();
  const finished = new Set();
  let failed = false;
  stopChildren = () => {
    for (const child of children) {
      if (finished.has(child) || signalled.has(child)) continue;
      signalled.add(child);
      child.kill("SIGTERM");
    }
  };
  const finish = (child) => {
    if (finished.has(child)) return;
    finished.add(child);
    stopChildren();
    if (finished.size < children.length) return;
    removeDirectory();
    process.exitCode = requested && !failed ? 0 : 1;
  };
  for (const child of children) {
    child.on("error", () => { failed = true; finish(child); });
    child.on("close", () => finish(child));
  }
  console.log(startNotice(options));
}

if (import.meta.main) {
  startDevices().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
