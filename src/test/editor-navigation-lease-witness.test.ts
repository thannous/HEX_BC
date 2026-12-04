import { expect, it, vi } from "vitest";
import { leaveAfterLeaseRequest, type LeasePrepared, type LeaseUi } from "../../e2e/army/local/editor-navigation-lease-support";
import { createInMemoryRestApi } from "./in-memory-rest-api";

it("holds navigation through the previous document's row and forwards it once the requesting session owns the lease", async () => {
  const tenantId = "tenant", versionId = "version", session = "new-document";
  const row = { id: "lease", version_id: versionId, tenant_id: tenantId, session_id: "previous", expires_at: "renewed" };
  const { client, requests } = createInMemoryRestApi({ draft_locks: [row] });
  const prepared = { versionId, client, fixture: { owner: { tenantId } } } as LeasePrepared;
  type Intercept = (route: { request: { method: string; headers: Record<string, string> }; fallback: () => void }) => Promise<void>;
  const routes = new Map<RegExp, Intercept>();
  const ui = { browser: {
    route: (pattern: RegExp, callback: Intercept) => routes.set(pattern, callback),
    unroute: (pattern: RegExp) => routes.delete(pattern),
  } } as unknown as LeaseUi;
  const forward = vi.fn();
  const intercept = (url: string, method: string, fallback: () => void) => {
    const route = Array.from(routes).find(([pattern]) => pattern.test(url));
    if (!route) throw new Error("Missing route " + url);
    return route[1]({ request: { method, headers: { "x-estimate-draft-lock-session-id": session } }, fallback });
  };
  vi.useFakeTimers();
  try {
    await leaveAfterLeaseRequest(ui, prepared, "/next", "initial", async () => {
      const leaving = intercept("/next", "GET", forward);
      await intercept("/api/estimates/version/lock", "POST", () => {});
      await vi.advanceTimersByTimeAsync(500);
      expect(requests.length).toBeGreaterThan(0);
      expect(forward).not.toHaveBeenCalled();
      row.session_id = session;
      row.expires_at = "initial";
      await vi.advanceTimersByTimeAsync(50);
      expect(forward).not.toHaveBeenCalled();
      row.expires_at = "renewed";
      await vi.advanceTimersByTimeAsync(50);
      expect(forward).toHaveBeenCalledTimes(1);
      await leaving;
    });
  } finally { vi.useRealTimers(); }
});
