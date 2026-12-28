import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  PRODUCTION_POST_COMPILE_SCRIPTS,
  createLocalOnlyEnvironment,
  resolveNpmInvocation,
  runProductionBuildSmoke,
  type CommandSpec,
  type ManagedProcess,
  type ProductionBuildSmokeDependencies,
} from "@/test/production-build-smoke";

function neverExits(): Promise<never> {
  return new Promise(() => undefined);
}

function createHarness(
  overrides: Partial<ProductionBuildSmokeDependencies> = {}
) {
  const commands: CommandSpec[] = [];
  const requests: string[] = [];
  const terminate = vi.fn(async () => undefined);
  const closeAuthStub = vi.fn(async () => undefined);
  const process: ManagedProcess = {
    exit: neverExits(),
    terminate,
  };

  const dependencies: ProductionBuildSmokeDependencies = {
    cwd: "C:/workspace/miaouffrage",
    environment: {
      GEMINI_API_KEY: "remote-gemini-secret",
      NEXT_PUBLIC_SUPABASE_URL: "https://remote.supabase.co",
      PATH: "test-path",
      SUPABASE_SERVICE_ROLE_KEY: "remote-service-role-secret",
    },
    nextCliPath: "C:/workspace/miaouffrage/node_modules/next/dist/bin/next",
    nodeExecutable: "C:/Program Files/nodejs/node.exe",
    platform: "linux",
    allocatePort: vi.fn(async () => 43127),
    startLocalAuthStub: vi.fn(async () => ({
      url: "http://127.0.0.1:43126",
      close: closeAuthStub,
    })),
    runCommand: vi.fn(async (spec) => {
      commands.push(spec);
    }),
    startCommand: vi.fn((spec) => {
      commands.push(spec);
      return process;
    }),
    fetch: vi.fn(async (input) => {
      const url = String(input);
      requests.push(new URL(url).pathname);
      const path = new URL(url).pathname;
      if (path === "/") {
        return new Response(
          '<html>Vos affaires, du dossier au devis.<script src="/_next/static/chunks/app-build.js"></script></html>',
          {
          headers: { "content-type": "text/html; charset=utf-8" },
          status: 200,
          }
        );
      }
      const legalPages: Record<string, string> = {
        "/confidentialite": "Politique de confidentialité",
        "/conditions": "Conditions d&#x27;utilisation",
        "/suppression-des-donnees": "Supprimer vos données ou déconnecter Drive",
      };
      if (legalPages[path]) {
        return new Response(`<html>${legalPages[path]}</html>`, {
          headers: { "content-type": "text/html; charset=utf-8" },
          status: 200,
        });
      }
      if (path === "/login") {
        return new Response("<html>Connexion</html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
          status: 200,
        });
      }
      if (path === "/dashboard") {
        return new Response(null, {
          headers: { location: "http://127.0.0.1:43127/login" },
          status: 307,
        });
      }
      if (path === "/_next/static/chunks/app-build.js") {
        return new Response("self.__next_f = self.__next_f || [];", {
          headers: { "content-type": "application/javascript" },
          status: 200,
        });
      }
      throw new Error(`Unexpected request ${url}`);
    }),
    sleep: vi.fn(async () => undefined),
    now: vi.fn(() => 0),
    log: vi.fn(),
    ...overrides,
  };

  return {
    closeAuthStub,
    commands,
    dependencies,
    requests,
    terminate,
  };
}

describe("production build smoke", () => {
  it("compiles, runs independent post-compile checks and typecheck in parallel, starts on loopback, probes and cleans up", async () => {
    const inFlight = new Set<string>();
    let peakParallelPostCompile = 0;

    const harness = createHarness({
      runCommand: vi.fn(async (spec) => {
        harness.commands.push(spec);
        const script = spec.args[1];
        if (script === "build:compile") {
          expect(inFlight.size).toBe(0);
          return;
        }
        inFlight.add(script);
        peakParallelPostCompile = Math.max(peakParallelPostCompile, inFlight.size);
        // Yield one microtask so concurrent Promise.allSettled calls overlap while a serial regression fails immediately.
        await Promise.resolve();
        inFlight.delete(script);
      }),
    });

    await runProductionBuildSmoke(harness.dependencies);

    expect(peakParallelPostCompile).toBe(PRODUCTION_POST_COMPILE_SCRIPTS.length + 1);
    expect(harness.commands).toHaveLength(PRODUCTION_POST_COMPILE_SCRIPTS.length + 3);
    expect(harness.commands[0]).toMatchObject({
      command: "npm",
      args: ["run", "build:compile"],
      cwd: "C:/workspace/miaouffrage",
    });
    expect(harness.commands[0].environment).toMatchObject({
      GEMINI_API_KEY: "",
      MERGEONE_SKIP_BUILD_TYPECHECK: "1",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "production-smoke-local-anon-key",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:43126",
      PATH: "test-path",
      SUPABASE_SERVICE_ROLE_KEY: "",
    });

    const postCompileArgs = harness.commands
      .slice(1, 1 + PRODUCTION_POST_COMPILE_SCRIPTS.length + 1)
      .map((spec) => spec.args);
    expect(postCompileArgs).toEqual([
      ...PRODUCTION_POST_COMPILE_SCRIPTS.map((script) => ["run", script]),
      ["run", "typecheck", "--", "--declarationMap", "false", "--emitDeclarationOnly", "false"],
    ]);
    expect(harness.commands.at(-1)).toMatchObject({
      command: "C:/Program Files/nodejs/node.exe",
      args: [
        "C:/workspace/miaouffrage/node_modules/next/dist/bin/next",
        "start",
        "--hostname",
        "127.0.0.1",
        "--port",
        "43127",
      ],
    });
    expect(harness.requests).toEqual([
      "/",
      "/login",
      "/confidentialite",
      "/conditions",
      "/suppression-des-donnees",
      "/dashboard",
      "/_next/static/chunks/app-build.js",
    ]);
    expect(harness.terminate).toHaveBeenCalledOnce();
    expect(harness.closeAuthStub).toHaveBeenCalledOnce();
  });

  it("covers every step of the canonical package.json build script", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")
    ) as { scripts: Record<string, string> };
    const canonicalSteps = pkg.scripts.build
      .split("&&")
      .map((part) => part.trim())
      .map((part) => part.replace(/^npm run\s+/u, ""));
    expect(["build:compile", ...PRODUCTION_POST_COMPILE_SCRIPTS].sort()).toEqual(
      [...canonicalSteps].sort()
    );
  });

  it("fails the smoke before starting the server when generated route types are invalid", async () => {
    const invalidRoutes = new Error("Invalid Next.js route handler types");
    const harness = createHarness({
      runCommand: async (spec) => {
        if (spec.args[1] === "typecheck") throw invalidRoutes;
      },
    });

    await expect(runProductionBuildSmoke(harness.dependencies)).rejects.toBe(invalidRoutes);
    expect(harness.dependencies.startCommand).not.toHaveBeenCalled();
    expect(harness.closeAuthStub).toHaveBeenCalledOnce();
  });

  it("reports every failure without hiding sibling post-compile check errors", async () => {
    const perfError = new Error("Performance budget exceeded");
    const pdfError = new Error("Traced PDF runtime missing font");
    const ran: string[] = [];
    const harness = createHarness({
      runCommand: async (spec) => {
        ran.push(spec.args[1]);
        if (spec.args[1] === "check:performance") throw perfError;
        if (spec.args[1] === "check:pdf-runtime") throw pdfError;
      },
    });

    const caught = await runProductionBuildSmoke(harness.dependencies).catch(
      (error: unknown) => error
    );
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toEqual([perfError, pdfError]);
    expect((caught as AggregateError).message).toContain(perfError.message);
    expect((caught as AggregateError).message).toContain(pdfError.message);
    expect(ran).toContain("check:word-runtime");
    expect(ran).toContain("typecheck");
    expect(harness.dependencies.startCommand).not.toHaveBeenCalled();
    expect(harness.closeAuthStub).toHaveBeenCalledOnce();
  });

  it("omits native typecheck override when E2E_ARMY=1", async () => {
    const harness = createHarness({
      environment: {
        E2E_ARMY: "1",
        PATH: "test-path",
      },
    });

    await runProductionBuildSmoke(harness.dependencies);

    expect(harness.commands[0].environment.MERGEONE_SKIP_BUILD_TYPECHECK).toBeUndefined();
    expect(harness.commands.map((spec) => spec.args[1])).not.toContain("typecheck");
  });

  it("uses npm without a Windows shell and masks known remote credentials", () => {
    expect(
      resolveNpmInvocation("win32", {}, "C:/Program Files/nodejs/node.exe")
    ).toEqual({
      command: "C:/Program Files/nodejs/node.exe",
      argsPrefix: ["C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js"],
    });
    expect(resolveNpmInvocation("linux", {})).toEqual({
      command: "npm",
      argsPrefix: [],
    });

    expect(
      createLocalOnlyEnvironment(
        {
          E2E_LOGIN_PASSWORD: "remote-password",
          RESEND_API_KEY: "remote-resend-key",
          SUPABASE_DB_URL: "postgresql://remote",
        },
        "http://127.0.0.1:5555"
      )
    ).toMatchObject({
      E2E_LOGIN_PASSWORD: "",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:5555",
      RESEND_API_KEY: "",
      SUPABASE_DB_URL: "",
    });
  });
});
