import { afterEach, expect, it, vi } from "vitest";

import { localInstanceHeaders } from "./local-instance";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("keeps the same route across restarts without sharing the checkout path", () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("PORT", "3001");
  const cwd = vi.spyOn(process, "cwd").mockReturnValue("/example/one");
  const first = localInstanceHeaders();
  expect(first["x-mergeone-instance"]).toMatch(/^[a-f0-9]{64}$/);
  vi.stubEnv("PORT", "3002");
  expect(localInstanceHeaders()).not.toEqual(first);
  vi.stubEnv("PORT", "3001");
  cwd.mockReturnValue("/example/two");
  expect(localInstanceHeaders()).not.toEqual(first);
  cwd.mockReturnValue("/example/one");
  expect(localInstanceHeaders()).toEqual(first);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  expect(localInstanceHeaders()).toEqual({});
});

it("routes the server's dispatch RPC through PostgREST with the local instance header", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fictional-test-key");
  vi.stubEnv("PORT", "3001");
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json([]));
  vi.stubGlobal("fetch", request);
  const { createServiceRoleClient } = await import("./service-role");
  const { error } = await createServiceRoleClient().rpc("dispatch_next_takeoff_host_job", { p_host_id: "fictional" });
  expect(error).toBeNull();
  const [url, options] = request.mock.calls[0];
  expect(String(url)).toContain("/rest/v1/rpc/dispatch_next_takeoff_host_job");
  expect(new Headers(options?.headers).get("x-mergeone-instance")).toBe(localInstanceHeaders()["x-mergeone-instance"]);
});
