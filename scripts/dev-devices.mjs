// Serves the local development app to the developer's own tablet or phone: local
// Supabase, Next on loopback and a Caddy proxy on loopback, which a front with a
// certificate the device trusts (Tailscale Serve, for example) serves over HTTPS.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { httpsOrigins, supabaseDevEnvironment } from "./dev-supabase-env.mjs";

const usage = "Usage : npm run dev:devices -- --origin https://<nom> [--quick-login] [--port 3000] [--proxy-port 3080]";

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

export function parseDeviceArguments(args, environment) {
  let values;
  try {
    ({ values } = parseArgs({
      args, strict: true, allowPositionals: false,
      options: {
        origin: { type: "string" }, "quick-login": { type: "boolean" },
        port: { type: "string" }, "proxy-port": { type: "string" },
      },
    }));
  } catch {
    throw new Error(usage);
  }
  if (!values.origin) throw new Error(usage);
  if (environment.E2E_ARMY === "1") throw new Error("dev:devices ne démarre pas dans une campagne TesterArmy.");
  let url = null;
  try {
    const origins = httpsOrigins(values.origin);
    if (origins.length === 1) url = new URL(origins[0]);
  } catch {
    // Same rules as the launcher's proxy origins; the message below names them.
  }
  // Caddyfile tokens come from this name: a DNS name only, no placeholder or quote.
  if (!url || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(url.hostname)) {
    throw new Error("--origin doit être une seule origine HTTPS avec un nom DNS, par exemple https://mergeone.dev.test.");
  }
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
 * Caddy keeps Host and replaces a client's X-Forwarded-Host with it, port included.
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
\t\t\t}
\t\t}
\t}
\thandle {
\t\trespond 404
\t}
}
`;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error?.code === "ENOENT") return { missing: true };
  return { ok: result.status === 0 };
}

function startDevices() {
  const options = parseDeviceArguments(process.argv.slice(2), process.env);
  if (run("caddy", ["version"], { stdio: "ignore" }).missing) {
    throw new Error("Caddy est introuvable dans le PATH. L’installer avec le gestionnaire de paquets du poste (par exemple `brew install caddy`), puis relancer.");
  }
  if (!run("npm", ["run", "supabase:local", "--", "start"]).ok) throw new Error("Supabase local n’a pas démarré.");

  const env = { ...process.env, ...nextEnvironment(options) };
  const supabase = new URL(supabaseDevEnvironment("local", [], env).NEXT_PUBLIC_SUPABASE_URL);
  if (supabase.protocol !== "http:" || supabase.hostname !== "127.0.0.1" || !supabase.port) {
    throw new Error("L’API Supabase locale doit écouter sur http://127.0.0.1:<port>/.");
  }
  const directory = mkdtempSync(join(tmpdir(), "mergeone-devices-"));
  const config = join(directory, "Caddyfile");
  writeFileSync(config, proxyConfiguration({ ...options, supabasePort: Number(supabase.port) }), { mode: 0o600 });
  const caddyArgs = ["--config", config, "--adapter", "caddyfile"];
  if (!run("caddy", ["validate", ...caddyArgs]).ok) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error("Caddy refuse la configuration générée.");
  }

  const children = [
    spawn(process.execPath, ["scripts/dev-chatgpt-local.mjs", "--supabase=local", "--port", String(options.nextPort)], { stdio: "inherit", env }),
    spawn("caddy", ["run", ...caddyArgs], { stdio: "inherit" }),
  ];
  let running = children.length;
  const stop = (signal) => children.forEach((child) => child.exitCode === null && child.signalCode === null && child.kill(signal));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(signal));
  for (const child of children) {
    child.on("error", () => { process.exitCode = 1; stop("SIGTERM"); });
    child.on("close", (code) => {
      if (code) process.exitCode = code;
      stop("SIGTERM");
      if (--running === 0) rmSync(directory, { recursive: true, force: true });
    });
  }

  if (options.quickLogin) {
    console.log(`Boutons des comptes de test ouverts sur ${options.origin} : quiconque joint cette origine entre dans tout profil de test, administrateur compris, sans mot de passe.`);
  }
  console.log(`Sur l’appareil, ouvrir ${options.origin}/login.`);
  console.log(`Le proxy écoute sur http://127.0.0.1:${options.proxyPort} : le servir en HTTPS sous ${options.hostname} avec un certificat que l’appareil reconnaît, par exemple \`tailscale serve --bg ${options.proxyPort}\`.`);
}

if (import.meta.main) {
  try {
    startDevices();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
