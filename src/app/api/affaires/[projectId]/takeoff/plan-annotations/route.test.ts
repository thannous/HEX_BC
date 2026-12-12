import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET, POST } from "@/app/api/affaires/[projectId]/takeoff/plan-annotations/route";
import { forbidden } from "@/lib/http/api-error";

const { access, rpc } = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: access }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ rpc }) }));

const projectId = crypto.randomUUID(), tenantId = crypto.randomUUID(), viewer = crypto.randomUUID();
const sheet = { plan: crypto.randomUUID(), file: crypto.randomUUID(), digest: "a".repeat(64), page: 1 };
const url = "https://app.test/api/affaires/" + projectId + "/takeoff/plan-annotations";
const route = { params: Promise.resolve({ projectId }) };
const write = (overrides = {}, origin = "https://app.test") =>
  POST(new Request(url, { method: "POST", headers: { host: "app.test", origin, "content-type": "application/json" },
    body: JSON.stringify({ sheet, marks: [], revision: 1, viewer, ...overrides }) }), route);

beforeEach(() => {
  rpc.mockReset();
  access.mockReset().mockResolvedValue({ context: { tenantId, userId: viewer }, project: { id: projectId } });
});

describe("personal plan annotations route", () => {
  it("uses only the authenticated identity and never caches another user's marks", async () => {
    const data = { viewer, revision: 0, marks: [], editable: false };
    rpc.mockResolvedValue({ data });
    const query = new URLSearchParams({ ...sheet, page: "1" });
    const response = await GET(new Request(url + "?" + query), route);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, data });
    expect(access).toHaveBeenCalledWith(projectId, "read");
    expect(rpc).toHaveBeenCalledWith("takeoff_personal_plan_annotations", {
      p_actor_id: viewer, p_tenant_id: tenantId, p_project_id: projectId, p_sheet: sheet, p_module_default: expect.any(Boolean),
    });
  });
  it("rejects foreign origins, bad marks, changed sessions and loss of project access before calling the RPC", async () => {
    expect((await write({}, "https://other.test")).status).toBe(403);
    expect((await write({ marks: [{ quantity: 3 }] })).status).toBe(422);
    expect(access).not.toHaveBeenCalled();
    expect((await write({ viewer: crypto.randomUUID() })).status).toBe(403);
    access.mockRejectedValueOnce(forbidden("Accès refusé."));
    expect((await write()).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("passes the exact revision and exposes a retryable stale write without returning private content", async () => {
    rpc.mockResolvedValueOnce({ error: { message: "ANNOTATIONS_STALE" } });
    const response = await write();
    expect(access).toHaveBeenCalledWith(projectId, "write");
    expect(rpc).toHaveBeenCalledWith("takeoff_personal_plan_annotations", expect.objectContaining({ p_seen: 1, p_marks: [] }));
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("ANNOTATIONS_STALE");
  });
});
