import { createClient } from "@supabase/supabase-js";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));

import { runInRequestScope } from "@/test/react-request-cache";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import type { Database } from "@/types/database";
import type { EstimateV3LineRecord } from "./v3-persistence";
import { ESTIMATE_VERSION_CONFLICT_MESSAGE } from "@/lib/estimates/constants";
import { conflict } from "@/lib/http/api-response";
import {
  assertEstimateVersionUnchanged, loadedEstimateItemsReceipt, readAllEstimateItems,
  readLoadedEstimateOutline, readEstimateGatingItems, readUnchangedEstimateVersion,
} from "./read-all-items-server";

function fixture(options: {
  size?: number;
  failAt?: number;
  changedAt?: number;
  duplicateAt?: number;
  cap?: number;
  origin?: unknown;
  statusReason?: unknown;
  offerChoice?: unknown;
} = {}) {
  const rows = Array.from({ length: options.size ?? 2501 }, (_, index) => ({
    id: String(index).padStart(5, "0"), tenant_id: "tenant", version_id: "version",
    position: Math.floor(index / 2), item_type: "line", parent_id: "section",
    ...(Object.hasOwn(options, "origin") ? { fo_price_origin: options.origin } : {}),
    ...(Object.hasOwn(options, "statusReason") ? { status_reason: options.statusReason } : {}),
    ...(Object.hasOwn(options, "offerChoice") ? { offer_choice: options.offerChoice } : {}),
  }));
  const requests: URL[] = [];
  const completed: number[] = [];
  const pending: { offset: number; resolve: () => void }[] = [];
  let flush: ReturnType<typeof setTimeout> | undefined;
  let active = 0; let peak = 0;
  const supabase = createClient<Database>("https://example.test", "test-anon", { global: { fetch: async input => {
    const url = new URL(String(input)); requests.push(url);
    if (url.pathname.endsWith("/estimate_versions")) return new Response(JSON.stringify({
      id: "version", tenant_id: "tenant", project_id: "project", status: "draft",
      updated_at: "2026-10-20T00:00:00Z", content_revision: 2,
    }), { headers: { "content-type": "application/json" } });
    const offset = Number(url.searchParams.get("offset") ?? 0);
    active++; peak = Math.max(peak, active);
    if (offset > 0) await new Promise<void>(resolve => {
      pending.push({ offset, resolve });
      flush ??= setTimeout(() => {
        flush = undefined;
        for (const page of pending.splice(0).sort((a, b) => b.offset - a.offset)) page.resolve();
      }, 0);
    });
    active--; completed.push(offset);
    if (offset === options.failAt) return new Response(JSON.stringify({ code: "XX001", message: "page failed" }), { status: 500 });
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 1000), options.cap ?? 1000);
    const page = rows.slice(offset, offset + limit);
    if (offset === options.duplicateAt && page.length) page[0] = rows[0];
    const count = rows.length + (offset === options.changedAt ? 1 : 0);
    return new Response(JSON.stringify(page), { headers: {
      "content-type": "application/json", "content-range": `${offset}-${offset + page.length - 1}/${count}`,
    } });
  } } });
  return { input: { supabase, tenantId: "tenant", versionId: "version" }, rows, requests, completed, peak: () => peak };
}

describe("request-local estimate outline", () => {
  const before = {
    id: "version", tenant_id: "tenant", project_id: "project", status: "draft" as const,
    updated_at: "2026-10-20T00:00:00Z", content_revision: 1,
  };
  const verify = (scope: Parameters<typeof loadedEstimateItemsReceipt>[0]) => ({
    before, after: Promise.resolve({ version: before, receipt: loadedEstimateItemsReceipt(scope) }),
  });

  it("never starts or joins a load and never crosses a request, client, scope, revision or invalidation", async () => {
    const { input, requests } = fixture({ size: 2 });
    const scope = { ...input, projectId: before.project_id };
    await runInRequestScope(async () => {
      expect(await readLoadedEstimateOutline(scope, verify(scope))).toBeNull();
      const pending = readAllEstimateItems({ ...input, revision: before });
      expect(await readLoadedEstimateOutline(scope, verify(scope))).toBeNull();
      await pending;
      const check = verify(scope);
      const outline = () => readLoadedEstimateOutline(scope, check);
      const rows = await outline();
      expect(rows?.map(row => row.id)).toEqual(["00000", "00001"]);
      expect(Object.keys(rows![0]).sort()).toEqual(["id", "item_type", "parent_id", "position", "source_provider", "title"]);
      expect(await outline()).toBe(rows);
      expect(await runInRequestScope(outline)).toBeNull();
      expect(await withSupabaseReadClient(input.supabase, outline)).toBeNull();
      for (const mismatch of [{ supabase: fixture().input.supabase }, { tenantId: "other" }, { projectId: "other" }, { versionId: "other" }]) {
        expect(await readLoadedEstimateOutline({ ...scope, ...mismatch }, check)).toBeNull();
      }
      for (const mismatch of [{ id: "other" }, { tenant_id: "other" }, { project_id: "other" },
        { status: "accepted" as const }, { updated_at: "later" }, { content_revision: 2 }]) {
        const after = Promise.resolve({ version: { ...before, ...mismatch }, receipt: loadedEstimateItemsReceipt(input) });
        expect(await readLoadedEstimateOutline(scope, { before, after })).toBeNull();
      }
      expect(await readLoadedEstimateOutline(scope, { before, after: Promise.resolve(null) })).toBeNull();
      expect(requests).toHaveLength(1);
      await expect(assertEstimateVersionUnchanged({ supabase: scope.supabase, version: before }))
        .rejects.toMatchObject({ code: "VERSION_CONFLICT" });
      expect(await outline()).toBeNull();
    });
  });

  it.each([false, true])("rejects a read completed or replaced while the version check is in flight (replacement %s)", async replace => {
    await runInRequestScope(async () => {
      const { input, requests } = fixture({ size: 2 });
      const scope = { ...input, projectId: before.project_id };
      if (replace) await readAllEstimateItems({ ...input, revision: before });
      const receipt = loadedEstimateItemsReceipt(input);
      const { promise, resolve } = Promise.withResolvers<{ version: typeof before; receipt: symbol | null }>();
      const outline = readLoadedEstimateOutline(scope, { before, after: promise });
      if (replace) await readAllEstimateItems({ ...input, revision: { ...before, content_revision: 2 } });
      await readAllEstimateItems({ ...input, revision: before });
      resolve({ version: before, receipt });
      expect(await outline).toBeNull();
      expect(await readLoadedEstimateOutline(scope, verify(scope))).toHaveLength(2);
      expect(requests).toHaveLength(replace ? 3 : 1);
    });
  });

  it("discards failed and superseded reads", async () => {
    await runInRequestScope(async () => {
      const { input } = fixture({ size: 1, changedAt: 0 });
      await expect(readAllEstimateItems({ ...input, revision: before })).rejects.toThrow();
      expect(await readLoadedEstimateOutline({ ...input, projectId: "project" }, verify(input))).toBeNull();
      const fresh = fixture({ size: 0 }).input;
      await readAllEstimateItems({ ...fresh, revision: before });
      const check = verify(fresh);
      expect(await readLoadedEstimateOutline({ ...fresh, projectId: "project" }, check)).toEqual([]);
      await readAllEstimateItems({ ...fresh, revision: { ...before, content_revision: 2 } });
      expect(await readLoadedEstimateOutline({ ...fresh, projectId: "project" }, check)).toBeNull();
    });
  });
});

describe("complete estimate item transport", () => {
  it("uses the same authorized RPC, order and counts with wider pages without selecting the whole provenance", async () => {
    const f = fixture({ size: 5001 });
    const preview = await readEstimateGatingItems(f.input);
    // Include optional pricing inputs too. Omitting one would silently change an imposed price warning.
    expectTypeOf(preview[0]).toExtend<Record<Exclude<keyof EstimateV3LineRecord, "parent_id">, unknown>>();
    expect(preview.map(item => item.id)).toEqual(f.rows.map(row => row.id));
    expect(f.peak()).toBe(4);
    expect(f.requests).toHaveLength(6);
    for (const url of f.requests) {
      expect(url.pathname).toBe("/rest/v1/rpc/read_estimate_version_items");
      expect(url.searchParams.get("p_tenant_id")).toBe("tenant");
      expect(url.searchParams.get("p_version_id")).toBe("version");
      expect(url.searchParams.get("order")).toBe("position.asc,id.asc");
      expect(url.searchParams.get("limit")).toBe("1000");
      const fields = url.searchParams.get("select")?.split(",");
      expect(fields).toEqual(expect.arrayContaining(["position", "id", "fo_price_origin", "status_reason", "offer_choice", "line_nature",
        "unit_price_ht_cents", "h_mo_majoration", "h_mo_per_unit", "k_mo_atelier", "k_mo_chantier", "imposed_pu_ht_cents",
        "takeoff_provision:source_metadata->takeoff_provision"]));
      expect(fields).not.toContain("source_metadata");
      expect(fields).not.toContain("source_file_name");
    }
    const full = await readAllEstimateItems(f.input);
    expect(f.requests).toHaveLength(12);
    expect(f.requests.slice(6).every(url => !url.searchParams.has("select") && url.searchParams.get("limit") === "1000")).toBe(true);
    expect(full[0].tenant_id).toBe("tenant");
  });
  it.each([500, 750])("covers the same lines under a configured cap of %i", async cap => {
    const f = fixture({ cap });
    const preview = await readEstimateGatingItems(f.input);
    expect(preview.map(item => item.id)).toEqual(f.rows.map(row => row.id));
    expect(f.requests.slice(1).map(url => Number(url.searchParams.get("offset")))).toEqual(
      Array.from({ length: Math.ceil(f.rows.length / cap) - 1 }, (_, index) => (index + 1) * cap)
    );
  });
  it.each([{ cap: 200 }, { changedAt: 1000 }, { duplicateAt: 2000 }, { failAt: 1000 },
    { origin: { transport_mode: "included" } }, { statusReason: { not: "a reason" } }])(
    "also refuses a partial or malformed send preview: %j", async options => {
      await expect(readEstimateGatingItems(fixture(options).input)).rejects.toThrow();
    }
  );
  it.each([500, 750])("respects a cap of %i while keeping full pages bounded and ordered", async cap => {
    const f = fixture({ cap, size: 4501 });
    const full = await readAllEstimateItems(f.input);
    expect(full.map(item => item.id)).toEqual(f.rows.map(row => row.id));
    expect(f.requests).toHaveLength(Math.ceil(f.rows.length / cap));
    expect(f.peak()).toBe(Math.floor(2000 / cap));
    expect(f.requests.slice(1).every(url => url.searchParams.get("limit") === String(cap))).toBe(true);
  });

  it("assembles reversed pages in position/id order with at most 2,000 full rows in flight", async () => {
    const f = fixture();
    expect(await readAllEstimateItems(f.input)).toEqual(f.rows.map(row => ({ ...row, fo_price_origin: null, status_reason: null, offer_choice: null })));
    expect(f.peak()).toBe(2);
    expect(f.completed).toEqual([0, 2000, 1000]);
    expect(f.requests.every(url => url.pathname === "/rest/v1/rpc/read_estimate_version_items"
      && url.searchParams.get("p_tenant_id") === "tenant"
      && url.searchParams.get("p_version_id") === "version"
      && url.searchParams.get("order") === "position.asc,id.asc"
      && Number(url.searchParams.get("limit")) === 1000)).toBe(true);
  });
  it("normalizes an absent historical price origin to null but rejects malformed metadata", async () => {
    const historical = fixture({ size: 1 });
    expect((await readAllEstimateItems(historical.input))[0].fo_price_origin).toBeNull();
    const malformed = fixture({ size: 1, origin: { transport_mode: "included" } });
    await expect(readAllEstimateItems(malformed.input)).rejects.toThrow();
  });
  it.each([{ cap: 200 }, { changedAt: 1000 }, { duplicateAt: 2000 }, { failAt: 1000 }])("rejects a partial or changing version: %j", async options => {
    const f = fixture(options);
    await expect(readAllEstimateItems(f.input)).rejects.toThrow();
  });
  it("still rejects a content revision changed during the paginated read", async () => {
    const f = fixture();
    await readAllEstimateItems(f.input);
    await expect(assertEstimateVersionUnchanged({ supabase: f.input.supabase, version: {
      id: "version", tenant_id: "tenant", project_id: "project", status: "draft",
      updated_at: "2026-10-20T00:00:00Z", content_revision: 1,
    } })).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
  });

  it("validates valid supplier/site origins, status reasons and offer choices via fast structural path and flags unreadable choices", async () => {
    const selectionId = "11111111-1111-4111-8111-111111111111";
    const sourceId = "22222222-2222-4222-8222-222222222222";
    const actorId = "33333333-3333-4333-8333-333333333333";
    const supplierOrigin = {
      selection_id: selectionId,
      kind: "supplier",
      source_id: sourceId,
      transport_mode: "included",
    };
    const statusReason = { code: "client_supplied", note: "Fourni par le client" };
    const reserveChoice = {
      kind: "reserve",
      basis: "private_estimate",
      code: "pending_survey",
      note: null,
      decided_by: actorId,
      decided_at: "2026-10-20T00:00:00Z",
    };
    const validFixture = fixture({
      size: 1,
      origin: supplierOrigin,
      statusReason,
      offerChoice: reserveChoice,
    });
    const [validRow] = await readAllEstimateItems(validFixture.input);
    expect(validRow.fo_price_origin).toEqual(supplierOrigin);
    expect(validRow.status_reason).toEqual(statusReason);
    expect(validRow.offer_choice).toEqual(reserveChoice);

    const unreadableIds = new Set<string>();
    const unreadableFixture = fixture({
      size: 1,
      offerChoice: { kind: "future_unknown_kind", basis: "private_estimate" },
    });
    const [unreadableRow] = await readAllEstimateItems({
      ...unreadableFixture.input,
      unreadableOfferChoiceIds: unreadableIds,
    });
    expect(unreadableRow.offer_choice).toBeNull();
    expect(unreadableIds).toEqual(new Set(["00000"]));

    const malformedReason = fixture({ size: 1, statusReason: { code: "not_a_code", note: null } });
    await expect(readAllEstimateItems(malformedReason.input)).rejects.toThrow();
  });
});

describe("a snapshot read that a write crossed", () => {
  const crossed = () => conflict(ESTIMATE_VERSION_CONFLICT_MESSAGE, undefined, "VERSION_CONFLICT");

  it("is read again and answers the later, unchanged snapshot", async () => {
    const read = vi.fn<() => Promise<string>>().mockRejectedValueOnce(crossed()).mockResolvedValueOnce("after the write");
    await expect(readUnchangedEstimateVersion(read)).resolves.toBe("after the write");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("is read again on the conflict the check itself answers", async () => {
    // The stored version is at revision 2: the first read took revision 1 before a write, the second takes revision 2.
    const stored = fixture({ size: 1 });
    const { supabase } = stored.input;
    let revision = 1;
    const read = vi.fn(async () => {
      const version = { id: "version", tenant_id: "tenant", project_id: "project", status: "draft",
        updated_at: "2026-10-20T00:00:00Z", content_revision: revision++ };
      await assertEstimateVersionUnchanged({ supabase, version: version as never });
      return version.content_revision;
    });
    await expect(readUnchangedEstimateVersion(read)).resolves.toBe(2);
    expect(read).toHaveBeenCalledTimes(2);
    // Each check asked for this version of this tenant, and for nothing else.
    expect(stored.requests.map((url) => [url.pathname.split("/").at(-1), url.searchParams.get("tenant_id"), url.searchParams.get("id")]))
      .toEqual([["estimate_versions", "eq.tenant", "eq.version"], ["estimate_versions", "eq.tenant", "eq.version"]]);
  });

  it("answers the conflict once three reads in a row were crossed", async () => {
    const read = vi.fn<() => Promise<string>>().mockRejectedValue(crossed());
    await expect(readUnchangedEstimateVersion(read)).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["another conflict", conflict("Nom déjà utilisé.")],
    ["an unexpected failure", new Error("unexpected")],
  ])("leaves %s to its caller after one read", async (_label, failure) => {
    const read = vi.fn<() => Promise<string>>().mockRejectedValue(failure);
    await expect(readUnchangedEstimateVersion(read)).rejects.toBe(failure);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
