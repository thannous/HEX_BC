import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isLocalSupabaseOrigin } from "@/lib/local-runtime";
import { localCommands } from "../../scripts/start-local.mjs";

import {
  bakedDigest, buildDirectory, isLocalStackOrigin, parseServeArguments, readMatchingStamp, serveEnvironment, stampFile,
} from "../../scripts/serve-local.mjs";

const localStack = [
  "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-public-local",
  "SUPABASE_SERVICE_ROLE_KEY=fixture-service-local",
].join("\n");
const origin = "https://poste.exemple.ts.net:8443";
const defaults = { port: 3000, origin: "", quickLogin: false };

it("keeps local help and version queries independent of Supabase", () => {
  for (const arg of ["-h", "--help", "-v", "--version"]) {
    expect(localCommands("dev", ["--supabase=local", arg])).toEqual([["run", "dev:chatgpt", "--", arg]]);
  }
  expect(localCommands("production", ["--help"])).toEqual([]);
});

it("starts the owned stack first and respects explicit port and proxy options", () => {
  const stack = ["run", "supabase:local", "--", "start"];
  expect(localCommands("dev", [])).toEqual([stack, ["run", "dev:chatgpt", "--", "--supabase=local", "--port", "3001"]]);
  expect(localCommands("production", [])).toEqual([stack, ["run", "serve:local", "--", "--port", "3001"]]);
  const options = ["--port", "4201", "--origin", origin, "--quick-login"];
  expect(localCommands("production", options)).toEqual([stack, ["run", "serve:local", "--", ...options]]);
  expect(() => localCommands("production", ["--quick-login"])).toThrow("--origin");
  expect(() => localCommands("dev", ["--supabase=production"])).toThrow("local");
});

describe("npm run serve:local options", () => {
  it("serves on 127.0.0.1:3000 by default and takes a port, an HTTPS origin with its port, the test accounts and an existing build", () => {
    expect(parseServeArguments([])).toEqual({ ...defaults, skipBuild: false });
    expect(parseServeArguments(["--port", "3100", "--origin", `${origin}/`, "--quick-login", "--skip-build"]))
      .toEqual({ port: 3100, origin, quickLogin: true, skipBuild: true });
  });

  it.each([
    ["an unknown option", ["--hostname", "0.0.0.0"], "Usage"],
    ["a positional argument", ["build"], "Usage"],
    ["an option given twice", ["--port", "3100", "--port", "3101"], "une fois"],
    ["a privileged port", ["--port", "80"], "--port"],
    ["a port out of range", ["--port", "70000"], "--port"],
    ["an http origin", ["--origin", "http://poste.exemple.ts.net"], "--origin"],
    ["an origin with a path", ["--origin", "https://poste.exemple.ts.net/login"], "--origin"],
    ["a loopback origin", ["--origin", "https://127.0.0.1:8443"], "--origin"],
    ["two origins", ["--origin", `${origin},https://autre.exemple.ts.net`], "--origin"],
    ["test accounts without an origin", ["--quick-login"], "--origin"],
  ])("refuses %s", (_case, args, message) => {
    expect(() => parseServeArguments(args)).toThrow(message);
  });
});

describe("the local stack the launcher builds against", () => {
  it.each([
    "http://127.0.0.1:54321", "http://127.0.0.1:54321/", "http://localhost:54321", "http://127.0.0.1",
    "https://127.0.0.1:54321", "http://127.0.0.1:54321/rest/v1", "https://project-fixture.supabase.co", "",
  ])("judges %s as the running server will", (url) => {
    expect(isLocalStackOrigin(url)).toBe(isLocalSupabaseOrigin(url));
  });
});

describe("the environment of the serve:local build and server", () => {
  let cwd: string;
  let previous: string;

  beforeEach(async () => {
    previous = process.cwd();
    cwd = await mkdtemp(join(tmpdir(), "mergeone-serve-local-"));
    await writeFile(join(cwd, ".env.supabase.local"), localStack);
    process.chdir(cwd);
  });
  afterEach(async () => {
    process.chdir(previous);
    await rm(cwd, { recursive: true, force: true });
  });

  it("bakes the opt-in and the local stack, holds the local service key and turns every local feature on", () => {
    const { env, lines } = serveEnvironment(defaults, { NODE_ENV: "development", MERGEONE_DEV_HTTPS_ORIGINS: origin }, {});
    expect(env).toMatchObject({
      NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "1",
      MERGEONE_LOCAL_RUNTIME: "1",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-public-local",
      SUPABASE_SERVICE_ROLE_KEY: "fixture-service-local",
      MERGEONE_DEV_SUPABASE_TARGET: "local",
      MERGEONE_CHATGPT_LOCAL: "1",
      MERGEONE_ASSISTANT: "1",
      TAKEOFF_MODULE_FORCE_ENABLED: "1",
      // A proxy origin left in the shell opts nothing in: only --origin does.
      NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: "",
      MERGEONE_DEV_QUICK_LOGIN: "1",
      PORT: "3000",
    });
    expect(env).not.toHaveProperty("NODE_ENV");
    expect(lines.join("\n")).toMatch(/on\s+Costing assistant/);
  });

  it.each([
    ["sdk", { MERGEONE_WEBMCP: "0" }],
    ["sdk", { MERGEONE_ATELIER_UI_SDK: "1", MERGEONE_ATELIER_WEBMCP: "1" }],
    ["native", { MERGEONE_ATELIER_WEBMCP: "1" }],
    ["off", { MERGEONE_ATELIER_UI_SDK: "0" }],
  ])("reports Atelier mode %s independently of the general WebMCP tools", (mode, flags) => {
    const { lines } = serveEnvironment(defaults, flags, {});
    expect(lines.find(line => line.includes("Atelier pilot mode"))?.trim().split(/\s+/)[0]).toBe(mode);
    expect(lines.join("\n")).not.toContain("tools off");
  });

  it("can turn off profile sharing independently of the local assistant", () => {
    const { env, lines } = serveEnvironment(defaults, {}, { MERGEONE_CHATGPT_LOCAL: "0" });
    expect(env).toMatchObject({ MERGEONE_ASSISTANT: "1", MERGEONE_CHATGPT_LOCAL: "0", MERGEONE_LOCAL_AI_STACK: "" });
    expect(lines.join("\n")).toContain("MERGEONE_CHATGPT_LOCAL=0 disables profile sharing between worktrees. Local ChatGPT remains available.");
  });

  it("keeps explicit opt-outs, native WebMCP comparison and paid features off by default", () => {
    const { env } = serveEnvironment(defaults, { MERGEONE_ASSISTANT: "0", MERGEONE_ATELIER_WEBMCP: "1" }, { MERGEONE_CHATGPT_LOCAL: "0" });
    expect(env).toMatchObject({ MERGEONE_ASSISTANT: "0", MERGEONE_CHATGPT_LOCAL: "0", MERGEONE_LOCAL_AI_STACK: "" });
    expect(env).not.toHaveProperty("MERGEONE_ATELIER_UI_SDK");
    expect(env).not.toHaveProperty("MERGEONE_OPENAI_DECISIONS");
    expect(env).not.toHaveProperty("MERGEONE_TAKEOFF_VECTOR_GROUPS_AI");
  });

  it("declares the HTTPS origin, keeps the test accounts on loopback and adds them there only with --quick-login", () => {
    const closed = serveEnvironment({ ...defaults, origin }, {}, {}).env;
    expect(closed).toMatchObject({
      NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: origin, MERGEONE_DEV_HOSTS: "poste.exemple.ts.net",
      MERGEONE_DEV_QUICK_LOGIN: "1", MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "",
    });
    const open = serveEnvironment({ ...defaults, origin, quickLogin: true }, {}, {}).env;
    expect(open).toMatchObject({ MERGEONE_DEV_QUICK_LOGIN: "1", MERGEONE_DEV_QUICK_LOGIN_ORIGINS: origin });
  });

  it.each([
    ["a TesterArmy campaign", { E2E_ARMY: "1" }, {}],
    ["Vercel", { VERCEL: "1" }, {}],
    ["CI", { CI: "true" }, {}],
    ["a Vercel variable in an .env file", {}, { VERCEL_ENV: "production" }],
  ])("refuses to build under %s", (_case, environment, files) => {
    expect(() => serveEnvironment(defaults, environment, files)).toThrow("MergeOne local ne démarre pas");
  });

  it.each([
    ["the hosted project", "https://project-fixture.supabase.co", "loopback"],
    ["a loopback name", "http://localhost:54321", "http://127.0.0.1"],
  ])("refuses %s as its Supabase", async (_case, url, message) => {
    await writeFile(join(cwd, ".env.supabase.local"), localStack.replace("http://127.0.0.1:54321", url));
    expect(() => serveEnvironment(defaults, {}, {})).toThrow(message);
  });

  it("serves an existing build only when this command made it with the same baked settings", async () => {
    const env = serveEnvironment(defaults, {}, {}).env;
    const digest = bakedDigest(env, { NEXT_PUBLIC_ESTIMATE_PORTAL_BASE_URL: "https://portal.example.test" });
    expect(bakedDigest({ ...env, MERGEONE_WEBMCP: "0" }, { NEXT_PUBLIC_ESTIMATE_PORTAL_BASE_URL: "https://portal.example.test" })).toBe(digest);
    expect(bakedDigest(env, { NEXT_PUBLIC_ESTIMATE_PORTAL_BASE_URL: "https://other.example.test" })).not.toBe(digest);
    expect(bakedDigest({ ...env, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54400" }, {})).not.toBe(bakedDigest(env, {}));

    expect(readMatchingStamp(cwd, digest)).toBeNull();
    await mkdir(join(cwd, buildDirectory), { recursive: true });
    await writeFile(join(cwd, stampFile), JSON.stringify({ version: 1, baked: digest, commit: "a".repeat(40), branch: "main" }));
    // A stamp without a complete build: another `next build` started over it.
    expect(readMatchingStamp(cwd, digest)).toBeNull();
    await writeFile(join(cwd, buildDirectory, "BUILD_ID"), "fixture");
    expect(readMatchingStamp(cwd, digest)).toEqual({ commit: "a".repeat(40), branch: "main" });
    expect(readMatchingStamp(cwd, bakedDigest(env, {}))).toBeNull();
  });
});
