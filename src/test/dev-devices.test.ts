import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { nextEnvironment, parseDeviceArguments, proxyConfiguration, supabaseBrowserRoutes } from "../../scripts/dev-devices.mjs";

const launch = promisify(execFile);
const command = fileURLToPath(new URL("../../scripts/dev-devices.mjs", import.meta.url));
const origin = "https://mergeone.dev.test";

/** The Caddyfile block that a matcher line opens, up to its closing brace. */
function block(config: string, opening: string) {
  const lines = config.split("\n");
  const start = lines.findIndex((line) => line.trim() === opening);
  const indent = lines[start].match(/^\t*/)?.[0] ?? "";
  const end = lines.findIndex((line, index) => index > start && line === `${indent}}`);
  return lines.slice(start, end + 1).join("\n");
}

describe("dev:devices arguments", () => {
  it("serves one HTTPS name with Next on 3000 and the proxy on 3080, buttons closed by default", () => {
    const options = parseDeviceArguments(["--origin", "https://MergeOne.dev.test/"], {});
    expect(options).toEqual({ origin, hostname: "mergeone.dev.test", quickLogin: false, nextPort: 3000, proxyPort: 3080 });
    expect(nextEnvironment(options)).toEqual({
      MERGEONE_DEV_HOSTS: "mergeone.dev.test", MERGEONE_DEV_HTTPS_ORIGINS: origin, MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "",
    });
  });

  it("opens the profile buttons on that origin only with --quick-login", () => {
    const options = parseDeviceArguments(["--origin", origin, "--quick-login", "--port", "3001", "--proxy-port", "3443"], {});
    expect(options).toMatchObject({ quickLogin: true, nextPort: 3001, proxyPort: 3443 });
    expect(nextEnvironment(options).MERGEONE_DEV_QUICK_LOGIN_ORIGINS).toBe(origin);
  });

  it.each([
    ["no origin", []],
    ["an http origin", ["--origin", "http://mergeone.dev.test"]],
    ["a loopback origin", ["--origin", "https://localhost"]],
    ["two origins", ["--origin", `${origin},https://other.dev.test`]],
    ["a path", ["--origin", `${origin}/app`]],
    ["a name a Caddyfile would read as a placeholder", ["--origin", "https://{env.HOME}.dev.test"]],
    ["the same port twice", ["--origin", origin, "--port", "3080"]],
    ["an invalid port", ["--origin", origin, "--proxy-port", "80000"]],
    ["an unknown option", ["--origin", origin, "--hostname", "0.0.0.0"]],
  ])("refuses %s", (_case, args) => {
    expect(() => parseDeviceArguments(args, {})).toThrow();
  });

  it("refuses a TesterArmy run", () => {
    expect(() => parseDeviceArguments(["--origin", origin], { E2E_ARMY: "1" })).toThrow(/TesterArmy/);
  });
});

describe("dev:devices proxy configuration", () => {
  const config = proxyConfiguration({ hostname: "mergeone.dev.test", proxyPort: 3080, nextPort: 3000, supabasePort: 54321 });

  it("listens on loopback only, without admin endpoint or automatic certificates", () => {
    expect(config).toMatch(/^\tbind 127\.0\.0\.1$/m);
    expect(config).toMatch(/^http:\/\/:3080 \{$/m);
    expect(config).toMatch(/^\tadmin off$/m);
    expect(config).toMatch(/^\tauto_https off$/m);
  });

  it("sends the browser's Supabase routes to Supabase without cookies", () => {
    expect(config).toContain(`@supabase path ${supabaseBrowserRoutes.join(" ")}`);
    expect(supabaseBrowserRoutes).not.toContainEqual(expect.stringMatching(/admin/));
    const supabase = block(config, "handle @supabase {");
    expect(supabase).toContain("reverse_proxy 127.0.0.1:54321 {");
    expect(supabase).toContain("header_up -Cookie");
  });

  it("sends the rest of the device's name to Next with HTTPS forwarded", () => {
    const device = block(config, "handle @device {");
    expect(config).toMatch(/^\t@device host mergeone\.dev\.test$/m);
    const next = device.slice(device.indexOf("reverse_proxy 127.0.0.1:3000"));
    expect(next).toContain("header_up X-Forwarded-Proto https");
    expect(next).not.toContain("-Cookie");
  });

  it("answers 404 to any other host", () => {
    const lines = config.trimEnd().split("\n");
    expect(lines.slice(-4)).toEqual(["\thandle {", "\t\trespond 404", "\t}", "}"]);
  });
});

describe("dev:devices command", () => {
  it.each([
    ["without Caddy on the PATH", ["--origin", origin], /Caddy est introuvable/],
    ["with an http origin", ["--origin", "http://mergeone.dev.test"], /--origin doit être une seule origine HTTPS/],
  ])("stops before starting anything %s", async (_case, args, message) => {
    // An empty PATH and an empty folder: neither npm nor Caddy could start from here.
    const cwd = await mkdtemp(join(tmpdir(), "mergeone-dev-devices-"));
    try {
      const result = await launch(process.execPath, [command, ...args], { cwd, env: { PATH: cwd, NODE_ENV: "test" }, timeout: 4000 })
        .then(() => ({ code: 0, stderr: "" }), (error: { code: number; stderr: string }) => error);
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(message);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
