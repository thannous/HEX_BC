// Compile waves of the ChatGPT local development servers (e2e/army/local/chatgpt-server-support.ts).
//
// INTRETRY01 failed on both attempts in runs 45079686226, 45440210924, 45477586566 and 45480694457, and once in
// 45449886012: its first reclassification had not reached the database after 15 s. It is the first test of
// the former combined ChatGPT file to use the affaire's intake desk, and the desk's API routes compiled in its body,
// one after the other (upload, dossier read, plan reconciliation, then the preview and the transcription of the
// opened document). While Next compiles, every request waits for it, the reclassification's server action too.
// The "intake" wave compiles these routes before the tests, in a hook of its own.
import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  chatGptCompileRequests,
  clearWarmedChatGptRoutes,
  compileChatGptRoutes,
  compileRequestNeedsAuth,
} from "../../e2e/army/local/chatgpt-server-support";

const root = process.cwd();
const absent = "00000000-0000-4000-8000-000000000001";

describe("ChatGPT local compile waves", () => {
  it("warms the dashboard poll and the Next.js development error bundle before LOCAL01", () => {
    expect(chatGptCompileRequests("takeoff-launch-panel")).toEqual([
      { path: "/api/affaires/analysis-progress", method: "OPTIONS", expected: [204] },
      { path: "/_next/static/chunks/pages/_error.js", anonymous: true, expected: [200] },
    ]);
    const source = fs.readFileSync(path.join(root, "e2e/army/local/chatgpt-local-takeoff.e2e.ts"), "utf8");
    const hook = source.indexOf('beforeAll(() => compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-launch-panel"));');
    expect(hook).toBeGreaterThan(source.indexOf("await server.start()"));
    expect(hook).toBeLessThan(source.indexOf('test("LOCAL01'));
  });

  it("warms the activity-center reads before the decisions journeys and LOCAL07 open the takeoff dialog", () => {
    expect(chatGptCompileRequests("takeoff-activity")).toEqual([
      { path: "/api/takeoff/activity-center/requests", method: "OPTIONS", expected: [204] },
      { path: `/api/affaires/${absent}/takeoff/items`, method: "OPTIONS", expected: [204] },
    ]);
    // LOCAL07 opens the same dialog over the activity center (#723).
    for (const file of ["chatgpt-local-decisions.e2e.ts", "chatgpt-local-takeoff.e2e.ts"]) {
      const source = fs.readFileSync(path.join(root, "e2e/army/local", file), "utf8");
      const hook = source.indexOf('beforeAll(() => compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-activity"));');
      expect(hook, file).toBeGreaterThan(source.indexOf("await server.start()"));
      expect(hook, file).toBeLessThan(source.search(/^(?:if \([^\n]*\) )?test\(/m));
    }
  });

  it("compiles the reads of an item's detail before ASSIST09 opens the takeoff page, without running a handler", () => {
    const project = "src/app/api/affaires/[projectId]/takeoff";
    const routes = [
      "src/app/api/takeoff/activity-center/marker", "src/app/api/takeoff/activity-center/analysis-settings",
      `${project}/items/finds`, `${project}/items/[itemId]`, `${project}/items/[itemId]/history`, `${project}/item-detail/plan`,
      `${project}/count-marks`, `${project}/items/measures/[answerId]`, `${project}/items/remeasure`,
      "src/app/api/takeoff/jobs/[jobId]/vector-plans/[fileId]", `${project}/items/review`, "src/app/api/assistant/session/messages",
    ];
    expect(chatGptCompileRequests("takeoff-item-detail")).toEqual(routes.map((route) => ({
      path: route.replace("src/app", "").replace(/\[\w+\]/g, absent), method: "OPTIONS", expected: [204],
    })));
    for (const route of routes) expect(fs.existsSync(path.join(root, route, "route.ts")), route).toBe(true);
    const source = fs.readFileSync(path.join(root, "e2e/army/local/chatgpt-local-assistant.e2e.ts"), "utf8");
    const test = source.indexOf('test("ASSIST09');
    const wave = source.indexOf('await compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-item-detail");', test);
    expect(wave).toBeGreaterThan(test);
    expect(wave).toBeLessThan(source.indexOf("await ui.app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);", test));
  });

  it("compiles every intake route a cold affaire intake desk asks for, without running a handler", () => {
    const routes = ["", "/files", "/reconcile-plans", "/files/[documentId]/preview", "/files/[documentId]/transcription"];
    expect(chatGptCompileRequests("intake")).toEqual(routes.map((route) => ({
      path: `/api/affaires/${absent}/intake${route.replace("[documentId]", absent)}`, method: "OPTIONS", expected: [204],
    })));
    for (const route of routes) {
      expect(fs.existsSync(path.join(root, "src/app/api/affaires/[projectId]/intake", route, "route.ts")), route).toBe(true);
    }
  });

  it("warms the material request editor and the original photo upload without creating a request or file", () => {
    const base = `/api/affaires/${absent}/material-requests/${absent}`;
    const paths = [
      "/api/material-request-technicians", "/api/consultation-message-templates",
      ...["candidates", "supplier-proposals", "orders", "quotes", "files", "files/complete", `files/${absent}`]
        .map(suffix => `${base}/${suffix}`),
    ];
    expect(chatGptCompileRequests("material-request-original")).toEqual([
      { path: `/dashboard/affaires/${absent}/demandes-materiel/${absent}`, expected: [200, 404] },
      ...paths.map(path => ({ path, method: "OPTIONS", expected: [204] })),
    ]);
  });

  it.each(["confirmation", "documents", "recovery"])("warms the %s server before its first intake test", (family) => {
    const source = fs.readFileSync(path.join(root, `e2e/army/local/chatgpt-local-intake-${family}.e2e.ts`), "utf8");
    const start = source.indexOf("await server.start()");
    const hook = source.indexOf("beforeAll(() => server.compileIntakeRoutes());");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(hook).toBeGreaterThan(start);
    expect(hook).toBeLessThan(source.search(/^(?:if \([^\n]*\) )?test\(/m));
  });

  it("classifies anonymous and /api OPTIONS probes as unauthenticated while requiring auth for pages and GET APIs", () => {
    expect(compileRequestNeedsAuth({ path: "/api/imports", method: "OPTIONS", expected: [204] })).toBe(false);
    expect(compileRequestNeedsAuth({ path: "/login", anonymous: true, expected: [200] })).toBe(false);
    expect(compileRequestNeedsAuth({ path: "/dashboard", expected: [200] })).toBe(true);
    expect(compileRequestNeedsAuth({ path: `/api/estimates/${absent}`, expected: [404] })).toBe(true);
    expect(compileRequestNeedsAuth({ path: "/dashboard/profile", method: "OPTIONS", expected: [204] })).toBe(true);

    for (const wave of ["takeoff-jobs", "intake", "intake-dpgf", "takeoff-activity", "takeoff-launch-panel", "takeoff-item-detail"] as const) {
      expect(chatGptCompileRequests(wave).some(compileRequestNeedsAuth), wave).toBe(false);
    }
  });
});

describe("compileChatGptRoutes optimization and deduplication", () => {
  const artifactsToClean: string[] = [];

  afterEach(() => {
    clearWarmedChatGptRoutes();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    for (const file of artifactsToClean.splice(0)) {
      fs.rmSync(file, { force: true });
    }
  });

  it("skips Supabase auth for OPTIONS/anonymous-only waves, skips failed-route caching, and deduplicates warmed routes per origin", async () => {
    const port = 43991;
    const origin = `http://127.0.0.1:${port}`;
    const seen: Array<{ method: string; url: string; cookie: string | null }> = [];
    let failFirstImports = true;

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54399");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "unused-anon-key");
    vi.stubEnv("E2E_LOGIN_PASSWORD", "unused-password");

    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://127.0.0.1:54399")) {
        throw new Error(`Unexpected Supabase auth request: ${url}`);
      }
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const parsed = new URL(url);
      seen.push({ method, url: `${parsed.pathname}${parsed.search}`, cookie: headers.get("cookie") });
      if (parsed.pathname === "/api/imports" && failFirstImports) {
        failFirstImports = false;
        return new Response("boom", { status: 500 });
      }
      return method === "OPTIONS" ? new Response(null, { status: 204 }) : new Response("ok", { status: 200 });
    });

    artifactsToClean.push(
      path.resolve(".e2e/army/critical/artifacts", `chatgpt-readiness-${port}-intake-dpgf.json`),
      path.resolve(".e2e/army/critical/artifacts", `chatgpt-readiness-${port}-takeoff-launch-panel.json`),
    );

    // First attempt fails on /api/imports (500): the failed route must NOT be marked warmed, while the sibling succeeds.
    await expect(compileChatGptRoutes(origin, "fixture@example.test", "intake-dpgf"))
      .rejects.toThrow("ChatGPT readiness failed for OPTIONS /api/imports: 500.");
    expect(seen.every((entry) => entry.cookie === null)).toBe(true);

    // Second attempt retries ONLY /api/imports (the already-warmed sibling is skipped).
    seen.length = 0;
    await compileChatGptRoutes(origin, "fixture@example.test", "intake-dpgf");
    expect(seen).toEqual([{ method: "OPTIONS", url: "/api/imports", cookie: null }]);

    // Third attempt skips both warmed routes completely.
    seen.length = 0;
    await compileChatGptRoutes(origin, "fixture@example.test", "intake-dpgf");
    expect(seen).toEqual([]);

    // After clearing warmed routes for this origin, both routes are requested again.
    clearWarmedChatGptRoutes(origin);
    seen.length = 0;
    await compileChatGptRoutes(origin, "fixture@example.test", "intake-dpgf");
    expect(seen.map((entry) => `${entry.method} ${entry.url}`).sort()).toEqual([
      `OPTIONS /api/affaires/${absent}/intake/files/${absent}`,
      "OPTIONS /api/imports",
    ]);

    // Anonymous + OPTIONS mixed wave also skips Supabase auth cleanly.
    seen.length = 0;
    await compileChatGptRoutes(origin, "fixture@example.test", "takeoff-launch-panel");
    expect(seen.map((entry) => `${entry.method} ${entry.url}`).sort()).toEqual([
      "GET /_next/static/chunks/pages/_error.js",
      "OPTIONS /api/affaires/analysis-progress",
    ]);
    expect(seen.every((entry) => entry.cookie === null)).toBe(true);
  });

  it("skips duplicate /plans and /takeoff SSR compiles in takeoff-editor after journeys warmed them", async () => {
    const port = 43992;
    const origin = `http://127.0.0.1:${port}`;
    const seen: Array<{ method: string; url: string; cookie: string | null }> = [];

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54399");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "unused-anon-key");
    vi.stubEnv("E2E_LOGIN_PASSWORD", "unused-password");

    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const parsed = new URL(url);
      if (url.startsWith("http://127.0.0.1:54399")) {
        if (parsed.pathname.includes("/token")) {
          return new Response(JSON.stringify({
            access_token: "test-access-token",
            refresh_token: "test-refresh-token",
            token_type: "bearer",
            expires_in: 3600,
            user: { id: absent, email: "fixture@example.test" },
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }
      const headers = new Headers(init?.headers);
      seen.push({ method, url: `${parsed.pathname}${parsed.search}`, cookie: headers.get("cookie") });
      if (parsed.pathname === "/auth/chatgpt/callback") return new Response("", { status: 302 });
      if (parsed.pathname === `/api/estimates/${absent}`) return new Response("", { status: 404 });
      if (parsed.pathname.endsWith("/suggestion-learning")) {
        return new Response(JSON.stringify({ ok: true, data: { config: { enabled: false }, proposals: [] } }),
          { status: 200, headers: { "content-type": "application/json" } });
      }
      if (parsed.pathname.startsWith("/api/takeoff/plan-sets/")) return new Response("", { status: 404 });
      return method === "OPTIONS" ? new Response(null, { status: 204 }) : new Response("ok", { status: 200 });
    });

    artifactsToClean.push(
      path.resolve(".e2e/army/critical/artifacts", `chatgpt-readiness-${port}-journeys.json`),
      path.resolve(".e2e/army/critical/artifacts", `chatgpt-readiness-${port}-takeoff-editor.json`),
    );

    await compileChatGptRoutes(origin, "fixture@example.test", "journeys");
    expect(seen.map((entry) => entry.url)).toEqual(expect.arrayContaining([
      `/dashboard/affaires/${absent}/plans`,
      `/dashboard/affaires/${absent}/takeoff`,
    ]));

    seen.length = 0;
    await compileChatGptRoutes(origin, "fixture@example.test", "takeoff-editor");
    const urls = seen.map((entry) => entry.url);
    expect(urls).toContain(`/dashboard/affaires/${absent}`);
    expect(urls).toContain("/login");
    expect(urls).not.toContain(`/dashboard/affaires/${absent}/plans`);
    expect(urls).not.toContain(`/dashboard/affaires/${absent}/takeoff`);
    // Authenticated dashboard page sends cookies; anonymous /login and /api OPTIONS probes do not.
    expect(seen.find((entry) => entry.url === `/dashboard/affaires/${absent}`)?.cookie).toBeTruthy();
    expect(seen.find((entry) => entry.url === "/login")?.cookie).toBeNull();
    expect(seen.filter((entry) => entry.method === "OPTIONS").every((entry) => entry.cookie === null)).toBe(true);
  });
});
