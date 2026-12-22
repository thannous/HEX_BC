import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const launch = promisify(execFile);
const launcher = fileURLToPath(new URL("../../scripts/dev-local.mjs", import.meta.url));
const chatgpt = fileURLToPath(new URL("../../scripts/dev-chatgpt-local.mjs", import.meta.url));
const packageJson = new URL("../../package.json", import.meta.url);
const scripts = fileURLToPath(new URL("../../scripts", import.meta.url));
const productionPublic = [
  "NEXT_PUBLIC_SUPABASE_URL=https://project-fixture.supabase.co",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-public-production",
].join("\n");
const production = `${productionPublic}\nSUPABASE_SERVICE_ROLE_KEY=fixture-service-production`;
const local = [
  "NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-public-local",
].join("\n");
const featureVariables = [
  "TAKEOFF_MODULE_FORCE_ENABLED", "MERGEONE_ATELIER_UI_SDK", "MERGEONE_WEBMCP", "MERGEONE_UI_AGENT", "MERGEONE_ASSISTANT",
  "MERGEONE_OPENAI_DECISIONS", "MERGEONE_INTAKE_DECISIONS", "MERGEONE_TAKEOFF_DECISIONS", "MERGEONE_TAKEOFF_VECTOR_GROUPS_AI",
  "MERGEONE_ASSISTANT_CCTP_DECISIONS", "MERGEONE_GOOGLE_DRIVE_ENABLED",
];

async function withDevFixture(
  run: (start: (args?: string[], options?: { script?: string; npmScript?: string; env?: Partial<NodeJS.ProcessEnv> }) => Promise<{
    code: number | null; stdout: string; stderr: string;
  }>, cwd: string) => Promise<void>,
) {
  const cwd = await mkdtemp(join(tmpdir(), "mergeone-dev-target-"));
  try {
    const nextDir = join(cwd, "node_modules/next/dist/bin");
    await mkdir(nextDir, { recursive: true });
    await writeFile(join(nextDir, "next"), `
      console.log(JSON.stringify({
        args: process.argv.slice(2),
        url: process.env.NEXT_PUBLIC_SUPABASE_URL,
        publicKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
        serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
        target: process.env.MERGEONE_DEV_SUPABASE_TARGET,
        planLimit: process.env.NEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT || undefined,
        chatgpt: process.env.MERGEONE_CHATGPT_LOCAL,
      }));
      console.log("features " + JSON.stringify(Object.fromEntries(${JSON.stringify(featureVariables)}.map((name) => [name, process.env[name]]))));
    `);
    await writeFile(join(cwd, ".env.local"), production);
    const env = { ...process.env };
    for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "SUPABASE_SERVICE_ROLE_KEY", "E2E_ARMY", "MERGEONE_CHATGPT_LOCAL", "MERGEONE_DEV_SUPABASE_TARGET",
      "MERGEONE_ATELIER_WEBMCP", ...featureVariables]) delete env[key];
    const start = async (args: string[] = [], options: { script?: string; npmScript?: string; env?: Partial<NodeJS.ProcessEnv> } = {}) => {
      if (options.npmScript) {
        await copyFile(packageJson, join(cwd, "package.json"));
        await symlink(scripts, join(cwd, "scripts"));
      }
      try {
        const [command, commandArgs] = options.npmScript
          ? ["npm", ["run", options.npmScript, "--", ...args]]
          : [process.execPath, [options.script ?? launcher, ...args]];
        const result = await launch(command, commandArgs, { cwd, env: { ...env, ...options.env }, timeout: 25_000 });
        return { ...result, code: 0 };
      } catch (error) {
        return error as { code: number | null; stdout: string; stderr: string };
      }
    };
    await run(start, cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function childSettings(stdout: string) {
  return JSON.parse(stdout.split("\n").find((line) => line.startsWith("{")) ?? "null");
}

/** The feature variables Next received from the launcher; one the launcher left alone is absent. */
function childFeatures(stdout: string) {
  return JSON.parse(stdout.split("\n").find((line) => line.startsWith("features "))?.slice("features ".length) ?? "null");
}

describe("features of a development server", () => {
  it("enables 50 plans only after the persistent native stack reports the matching limit", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      expect(childSettings((await start()).stdout)).not.toHaveProperty("planLimit");
      await writeFile(join(cwd, ".env.supabase.local"), local + "\nNEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT=50");
      expect(childSettings((await start()).stdout)).toMatchObject({ planLimit: "50" });
    });
  });

  it("turns on what is free on local Supabase and lists every feature with its variable", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      // An empty line copied from .env.example sets nothing.
      await writeFile(join(cwd, ".env.local"), `${production}\nMERGEONE_ATELIER_UI_SDK=`);
      const result = await start(["--port", "3001"]);
      expect(childFeatures(result.stdout)).toEqual({
        TAKEOFF_MODULE_FORCE_ENABLED: "1", MERGEONE_ATELIER_UI_SDK: "1", MERGEONE_WEBMCP: "1", MERGEONE_ASSISTANT: "1",
      });
      const lines = result.stdout.split("\n").map((line) => line.trim().split(/\s{2,}/));
      expect(lines).toContainEqual(["sdk", "Atelier pilot mode", "MERGEONE_ATELIER_UI_SDK=1 (local default)"]);
      expect(lines).toContainEqual(["on", "WebMCP tools for takeoff and quotes (except the Atelier SDK)", "MERGEONE_WEBMCP=1 (local default)"]);
      expect(lines).toContainEqual(["on", "Costing assistant", "MERGEONE_ASSISTANT=1 (local default)"]);
      expect(lines).toContainEqual(["off", "AI suggestions (intake, preparation, cockpit)",
        "MERGEONE_OPENAI_DECISIONS=1 to turn on (billed OpenAI API, with OPENAI_DECISIONS_API_KEY)"]);
      expect(lines).toContainEqual(["on", "UI SDK tools of the quote editor", "MERGEONE_UI_AGENT=0 to turn off"]);
    });
  });

  it("leaves a feature the shell or .env.local already sets, and the Atelier mode a developer chose", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      await writeFile(join(cwd, ".env.local"), `${production}\nTAKEOFF_MODULE_FORCE_ENABLED=0\nMERGEONE_ASSISTANT=0`);
      const result = await start(["--port", "3001"], { env: { MERGEONE_WEBMCP: "0", MERGEONE_ATELIER_WEBMCP: "1" } });
      // Next reads .env.local itself: the launcher passes nothing for a variable set there.
      expect(childFeatures(result.stdout)).toEqual({ MERGEONE_WEBMCP: "0" });
      const lines = result.stdout.split("\n").map((line) => line.trim().split(/\s{2,}/));
      expect(lines).toContainEqual(["off", "Costing assistant", "MERGEONE_ASSISTANT=0"]);
      expect(lines).toContainEqual(["off", "Takeoff module", "TAKEOFF_MODULE_FORCE_ENABLED=0"]);
      expect(lines).toContainEqual(["native", "Atelier pilot mode", "MERGEONE_ATELIER_WEBMCP=1 (tools off, needs MERGEONE_WEBMCP=1)"]);
      expect(lines).toContainEqual(["off", "WebMCP tools for takeoff and quotes (except the Atelier SDK)", "MERGEONE_WEBMCP=0"]);
    });
  });

  it("uses the same assistant defaults on dev and dev:chatgpt", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      const result = await start(["--port", "3001"], { script: chatgpt });
      expect(childFeatures(result.stdout)).toEqual(childFeatures((await start(["--port", "3018"])).stdout));
      expect(childFeatures(result.stdout)).toMatchObject({ MERGEONE_ASSISTANT: "1" });
      expect(result.stdout).toMatch(/on\s+Costing assistant\s+MERGEONE_ASSISTANT=1 \(local default\)/);
    });
  });

  it("adds and prints nothing in a TesterArmy run", async () => {
    await withDevFixture(async (start) => {
      const result = await start(["--port", "3120"], {
        script: chatgpt,
        env: { E2E_ARMY: "1", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:51234", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-public-army" },
      });
      expect(childFeatures(result.stdout)).toEqual({});
      expect(result.stdout).not.toContain("Features of this server");
    });
  });
});

describe("npm run shortcuts", () => {
  it.each([
    { npmScript: "dev", args: [], portEnv: undefined, port: undefined },
    { npmScript: "dev", args: ["--port", "4200"], portEnv: undefined, port: "4200" },
    { npmScript: "start:local", args: [], portEnv: "4200", port: "3001" },
  ])("starts the development server on local Supabase with $npmScript $args", async ({ npmScript, args, portEnv, port }) => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      const result = await start(args, { npmScript, env: { PORT: portEnv } });
      expect(result.code, result.stderr).toBe(0);
      expect(childSettings(result.stdout)).toMatchObject({
        args: ["dev", "--hostname", "127.0.0.1", ...(port ? ["--port", port] : [])],
        url: "http://localhost:54321",
        publicKey: "fixture-public-local",
        serviceKey: "",
        target: "local",
      });
    });
  });
});

describe("development Supabase target", () => {
  it("blocks a hosted .env.local on the default launcher before Next starts", async () => {
    await withDevFixture(async (start) => {
      const result = await start(["--port", "3001"]);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("local Supabase stack");
      expect(result.stderr).not.toContain("fixture-service-production");
    });
  });

  it.each([
    { script: undefined, args: ["--supabase=production"] },
    { script: chatgpt, args: ["--supabase=production-full"] },
    { script: chatgpt, args: ["--supabase"] },
  ])("refuses $args before Next starts: only the hosted application reaches production", async ({ script, args }) => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      const result = await start([...args, "--port", "3001"], { script });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("--supabase accepts only local");
    });
  });

  it("still accepts the explicit --supabase=local spelling", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      const result = await start(["--supabase=local", "--port", "3001"], { script: chatgpt });
      expect(result.code, result.stderr).toBe(0);
      expect(childSettings(result.stdout)).toMatchObject({ args: ["dev", "--hostname", "127.0.0.1", "--port", "3001"], target: "local", chatgpt: "1" });
    });
  });

  it("uses a dedicated loopback configuration without inheriting the production service key", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      const result = await start(["--port", "3001"]);
      expect(result.code).toBe(0);
      expect(childSettings(result.stdout)).toEqual({
        args: ["dev", "--hostname", "127.0.0.1", "--port", "3001"],
        url: "http://localhost:54321",
        publicKey: "fixture-public-local",
        serviceKey: "",
        target: "local",
        chatgpt: "1",
      });
    });
  });

  it("requires its own public key even when the hosted configuration has one", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), "NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321");
      const result = await start();
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    });
  });

  it("preserves the owned TesterArmy setup for the ChatGPT launcher", async () => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      const result = await start(["--webpack", "--port", "3120"], {
        script: chatgpt,
        env: {
          E2E_ARMY: "1", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:51234",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-public-army", SUPABASE_SERVICE_ROLE_KEY: "fixture-service-army",
        },
      });
      expect(result.code).toBe(0);
      expect(childSettings(result.stdout)).toMatchObject({
        args: ["dev", "--hostname", "127.0.0.1", "--webpack", "--port", "3120"],
        url: "http://127.0.0.1:51234",
        publicKey: "fixture-public-army",
        serviceKey: "fixture-service-army",
        chatgpt: "1",
      });
    });
  });

  it("keeps Next help available with no database configuration", async () => {
    await withDevFixture(async (start, cwd) => {
      await rm(join(cwd, ".env.local"));
      const result = await start(["--help"]);
      expect(result.code).toBe(0);
      expect(childSettings(result.stdout)).toMatchObject({ args: ["dev", "--hostname", "127.0.0.1", "--help"] });
    });
  });

  it.each([".env.local", ".env"])("warns once when %s would give a direct next dev or next start production service rights", async (file) => {
    await withDevFixture(async (start, cwd) => {
      await writeFile(join(cwd, ".env.supabase.local"), local);
      await rm(join(cwd, ".env.local"));
      await writeFile(join(cwd, file), production);
      if (file === ".env.local") await writeFile(join(cwd, ".env"), production);

      const result = await start();
      expect(result.code, result.stderr).toBe(0);
      const warnings = result.stderr.split("\n").filter((line) => line.includes("Direct next dev"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("would hold production's service rights");
      expect(warnings[0]).toContain(`from ${file}.`);
      expect(warnings[0]).toContain("npm run serve:local");
      expect(result.stderr).not.toContain("fixture-service-production");
      expect(result.stderr).not.toContain("project-fixture.supabase.co");
      expect(childSettings(result.stdout)).toMatchObject({ url: "http://localhost:54321", serviceKey: "" });
    });
  });
});
