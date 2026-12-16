import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ headers: vi.fn(), user: vi.fn(), context: vi.fn() }));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/lib/auth/tenant-context", () => ({ readAuthenticatedUser: mocks.user }));
vi.mock("@/lib/auth/server", () => ({ getUserContext: mocks.context }));

import { LAB_LOCAL_ONLY, readTakeoffLabPageAccess, requireTakeoffLabWrite } from "./server";

const host = "example.test:8443";
const origin = `https://${host}`;
const write = (from = origin) => requireTakeoffLabWrite(new Request(`${origin}/api/admin/takeoff/lab/runs`, {
  method: "POST", headers: { origin: from, "content-type": "application/json" },
}), { json: true });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("PORT", "3019");
  vi.stubEnv("MERGEONE_DEV_HOSTS", "example.test");
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", origin);
  mocks.headers.mockResolvedValue(new Headers({ host, "x-forwarded-host": host, "x-forwarded-proto": "https" }));
  mocks.user.mockResolvedValue({ user: { id: "member" } });
  mocks.context.mockResolvedValue({ tenantId: "company", profile: { tenant_role: "admin" } });
});
afterEach(() => vi.unstubAllEnvs());

it("accepts the declared HTTPS proxy for the lab page and its own admin requests", async () => {
  const access = { owner: { userId: "member", tenantId: "company" }, email: null };
  await expect(readTakeoffLabPageAccess()).resolves.toEqual({ status: "allowed", access });
  await expect(write()).resolves.toEqual(access);
  await expect(write("https://example.test")).rejects.toMatchObject({ status: 403, code: "TAKEOFF_LAB_ORIGIN" });
});

it("keeps the proxy scheme, port and tenant admin checks independent", async () => {
  mocks.headers.mockResolvedValueOnce(new Headers({ host }));
  await expect(readTakeoffLabPageAccess()).resolves.toEqual({ status: "refused", message: LAB_LOCAL_ONLY });
  mocks.headers.mockResolvedValueOnce(new Headers({ host: "example.test:8444", "x-forwarded-proto": "https" }));
  await expect(write()).rejects.toMatchObject({ status: 403, code: "TAKEOFF_LAB_LOCAL_ONLY" });
  expect(mocks.user).not.toHaveBeenCalled();
  mocks.context.mockResolvedValue({ tenantId: "company", profile: { tenant_role: "engineer" } });
  await expect(write()).rejects.toMatchObject({ status: 403, code: "TAKEOFF_LAB_ADMIN_ONLY" });
});
