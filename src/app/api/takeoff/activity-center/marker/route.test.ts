import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forbidden, mapSupabaseError, unauthorized } from "@/lib/http/api-response";

const PROJECT = "00000000-0000-4000-8000-000000000004";
const marker = vi.hoisted(() => ({ read: vi.fn() }));
const auth = vi.hoisted(() => ({ answer: { user: null as { id: string } | null, error: null as unknown } }));
vi.mock("@/lib/takeoff/activity-marker-server", () => ({ readTakeoffActivityMarkerForMember: marker.read }));
vi.mock("@/lib/auth/tenant-context", () => ({ readAuthenticatedUser: async () => auth.answer }));

import { GET } from "./route";

const get = (projectId: string | null = PROJECT) =>
  GET(new Request(`http://localhost/api/takeoff/activity-center/marker${projectId === null ? "" : `?project_id=${projectId}`}`));

beforeEach(() => {
  marker.read.mockReset();
  auth.answer = { user: null, error: null };
});

describe("GET /api/takeoff/activity-center/marker", () => {
  it("answers the member's marker and pace, never from a cache", async () => {
    const answer = { marker: "marker-fictif", pace: "reading", viewer: { tenantId: "t", userId: "u" } };
    marker.read.mockResolvedValue(answer);
    const response = await get(PROJECT.toUpperCase());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, data: answer });
    expect(marker.read).toHaveBeenCalledWith(PROJECT);
  });

  it("refuses a missing or malformed affaire without reading anything", async () => {
    for (const projectId of [null, "affaire-fictive"]) {
      expect((await get(projectId)).status).toBe(400);
    }
    expect(marker.read).not.toHaveBeenCalled();
  });

  it("answers a statement timeout and an Auth service that did not answer as a check to try again", async () => {
    marker.read.mockRejectedValue(mapSupabaseError({ code: "57014", message: "canceling statement due to statement timeout" }, "x"));
    const timeout = await get();
    expect(timeout.status).toBe(503);
    expect(await timeout.json()).toMatchObject({ ok: false, error: { retryable: true } });
    marker.read.mockRejectedValue(unauthorized());
    auth.answer = { user: null, error: new AuthRetryableFetchError("fetch failed", 0) };
    expect((await get()).status).toBe(503);
  });

  it("answers a refusal as a refusal", async () => {
    marker.read.mockRejectedValue(unauthorized());
    expect((await get()).status).toBe(401);
    marker.read.mockRejectedValue(forbidden("Accès refusé à cette affaire."));
    expect((await get()).status).toBe(403);
  });
});
