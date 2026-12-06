import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const launch = promisify(execFile);
const launcher = fileURLToPath(new URL("../../scripts/dev-chatgpt-local.mjs", import.meta.url));
const proxyOrigin = "https://mergeone.dev.test";
const signals = ["MERGEONE_DEV_QUICK_LOGIN", "MERGEONE_DEV_QUICK_LOGIN_ORIGINS", "NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS"];

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "mergeone-quick-login-"));
  const nextDir = join(cwd, "node_modules/next/dist/bin");
  await mkdir(nextDir, { recursive: true });
  await writeFile(join(nextDir, "next"), `
    console.log("next " + JSON.stringify(Object.fromEntries(${JSON.stringify(signals)}.map((name) => [name, process.env[name]]))));
  `);
  await writeFile(join(cwd, ".env.supabase.local"), [
    "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-public-local",
  ].join("\n"));
  await writeFile(join(cwd, ".env.supabase.production.local"), [
    "NEXT_PUBLIC_SUPABASE_URL=https://project-fixture.supabase.co",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-public-production",
    "SUPABASE_SERVICE_ROLE_KEY=fixture-service-production",
  ].join("\n"));
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

async function start(variables: Record<string, string>, args = ["--supabase=local"]) {
  const env = { ...process.env, ...variables };
  for (const key of ["E2E_ARMY", "MERGEONE_DEV_HTTPS_ORIGINS", "MERGEONE_DEV_HOSTS", ...signals]) {
    if (!(key in variables)) delete env[key];
  }
  try {
    const result = await launch(process.execPath, [launcher, ...args], { cwd, env, timeout: 4000 });
    return { ...result, code: 0 };
  } catch (error) {
    return error as { code: number | null; stdout: string; stderr: string };
  }
}

function nextEnvironment(stdout: string) {
  const line = stdout.split("\n").find((entry) => entry.startsWith("next "));
  return line ? JSON.parse(line.slice("next ".length)) : null;
}

describe("test-account buttons behind an HTTPS proxy", () => {
  it("keeps loopback sign-in and leaves the proxy closed without the variable", async () => {
    expect(nextEnvironment((await start({})).stdout)).toEqual({
      MERGEONE_DEV_QUICK_LOGIN: "1", MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "", NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: "",
    });
    expect(nextEnvironment((await start({ MERGEONE_DEV_HTTPS_ORIGINS: proxyOrigin })).stdout)).toEqual({
      MERGEONE_DEV_QUICK_LOGIN: "0", MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "", NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: proxyOrigin,
    });
  });

  it("hands the opted-in proxy origin to the server, and only it", async () => {
    const result = await start({
      MERGEONE_DEV_HTTPS_ORIGINS: `${proxyOrigin},https://other.dev.test`,
      MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "https://MergeOne.dev.test/",
    });
    expect(nextEnvironment(result.stdout)).toEqual({
      MERGEONE_DEV_QUICK_LOGIN: "0",
      MERGEONE_DEV_QUICK_LOGIN_ORIGINS: proxyOrigin,
      NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: `${proxyOrigin},https://other.dev.test`,
    });
  });

  it.each([
    ["an origin the proxy does not serve", { MERGEONE_DEV_HTTPS_ORIGINS: proxyOrigin, MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "https://other.dev.test" }, "local"],
    ["an origin without any proxy", { MERGEONE_DEV_QUICK_LOGIN_ORIGINS: proxyOrigin }, "local"],
    ["an http origin", { MERGEONE_DEV_HTTPS_ORIGINS: proxyOrigin, MERGEONE_DEV_QUICK_LOGIN_ORIGINS: "http://mergeone.dev.test" }, "local"],
    ["hosted Supabase", { MERGEONE_DEV_HTTPS_ORIGINS: proxyOrigin, MERGEONE_DEV_QUICK_LOGIN_ORIGINS: proxyOrigin }, "production-full"],
    ["a TesterArmy run", { MERGEONE_DEV_HTTPS_ORIGINS: proxyOrigin, MERGEONE_DEV_QUICK_LOGIN_ORIGINS: proxyOrigin, E2E_ARMY: "1" }, "local"],
  ])("refuses to start with %s", async (_case, variables, target) => {
    const result = await start(variables, [`--supabase=${target}`]);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/MERGEONE_DEV_QUICK_LOGIN_ORIGINS|HTTPS proxy origins/);
    expect(nextEnvironment(result.stdout)).toBeNull();
  });
});
