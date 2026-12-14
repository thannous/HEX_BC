import { afterEach, expect, it, vi } from "vitest";

import { fetchTakeoffActivityCenter, reconcileProjectPlanDossier } from "./activity-client";
import { TakeoffApiError } from "./client-http";

// The affaire can check a plan set before any editing tools have loaded.
vi.mock("@/lib/takeoff/client", () => { throw new Error("Unrelated editor client"); });
vi.mock("@/lib/takeoff/item-redistribution-contracts", () => { throw new Error("Unexpected redistribution schema"); });

afterEach(() => vi.unstubAllGlobals());

it("keeps all activity filters and the authenticated transport on the light client", async () => {
  const page = { jobs: [], total: 0 };
  const request = vi.fn().mockResolvedValue(Response.json({ ok: true, data: page }));
  vi.stubGlobal("fetch", request);
  const filters = {
    versionId: "v1", lot: "Eau & gaz", planSetId: "s1", status: "done", level: "A", period: "all",
    jobId: "job", limit: 50, offset: 0, completionsOffset: 10, view: "tracking" as const,
  };
  await expect(fetchTakeoffActivityCenter("p1", filters)).resolves.toEqual(page);
  expect(request).toHaveBeenCalledOnce();
  const [path, init] = request.mock.calls[0];
  const url = new URL(path, "https://example.invalid/");
  expect(url.pathname).toBe("/api/takeoff/activity-center");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    project_id: "p1", ...filters, limit: "50", offset: "0", completionsOffset: "10",
  });
  expect(init).toMatchObject({ method: "GET", credentials: "same-origin", signal: expect.any(AbortSignal) });
});

it("posts one explicit sync and returns its changed flag", async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ ok: true, data: { changed: false } }));
  vi.stubGlobal("fetch", request);
  await expect(reconcileProjectPlanDossier("a/b")).resolves.toBe(false);
  expect(request).toHaveBeenCalledExactlyOnceWith("/api/affaires/a%2Fb/intake/reconcile-plans",
    expect.objectContaining({ method: "POST", credentials: "same-origin" }));
});

it("reports access errors with their original metadata without retrying", async () => {
  const request = vi.fn().mockResolvedValue(Response.json(
    { ok: false, error: { code: "DENIED", message: "Accès refusé", details: { job_id: "j1" } } }, { status: 403 },
  ));
  vi.stubGlobal("fetch", request);
  const failure = await fetchTakeoffActivityCenter("p1", {}).catch(error => error);
  expect(failure).toBeInstanceOf(TakeoffApiError);
  expect(failure).toMatchObject({ status: 403, message: "Accès refusé", code: "DENIED", jobId: "j1", retryable: false });
  expect(request).toHaveBeenCalledOnce();
});
