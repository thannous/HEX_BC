import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bulkUpdateEstimateItems,
  createEstimateItem,
  updateEstimateItem,
} from "@/lib/estimates/items-client";
import { saveEstimateVersion } from "@/lib/estimates/version-settings-client";
import { updateEstimateStatus } from "@/lib/estimates/version-lifecycle-client";
import { recoverEstimateEditorRead, registerEstimateEditorMutations } from "@/lib/estimates/editor-mutations";
import { buildEstimateV3ItemInsertPayload } from "@/lib/estimates/v3-editor";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

const fixture = createEstimateEditorResponseFixture();
const { version, items: [item] } = fixture;
const other = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const token = { id: version.id, updated_at: version.updated_at, content_revision: version.content_revision };
const createInput = { version_id: version.id, item_type: "line" as const, title: "Tube", position: 1 };
const cleanup: Array<() => void> = [];
function response(data: unknown, status = 200) {
  return Response.json({ ok: status < 400, ...(status < 400 ? { data } : { error: data }) }, { status });
}
function editor() {
  const onCommit = vi.fn();
  const onReadRequiredChange = vi.fn();
  cleanup.push(registerEstimateEditorMutations(version.id, {
    getToken: () => version.updated_at, getRevision: () => version.content_revision,
    onCommit, onReadRequiredChange, onPendingChange: vi.fn(),
  }));
  return { onCommit, onReadRequiredChange };
}
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  vi.unstubAllGlobals();
});
const writes = [
  { name: "settings", run: () => saveEstimateVersion(version.id, { title: "Réglages" }, version.updated_at, version.content_revision), data: { version, items: [item] }, invalid: { version: { ...version, total_ttc_cents: 1 }, items: [item] } },
  { name: "bulk", run: () => bulkUpdateEstimateItems(version.id, version.updated_at, [{ id: item.id, updates: { title: "Tube" } }]), data: { updated_count: 1, version: token }, invalid: { updated_count: 1, version: token, totals: { total_ht_cents: 100, total_tax_cents: 20, total_ttc_cents: 121 } } },
  { name: "create item", run: () => createEstimateItem(version.id, createInput), data: { item, version: token }, invalid: { item: { ...item, version_id: other }, version: token } },
  { name: "update item", run: () => updateEstimateItem(version.id, item.id, { title: "Tube" }), data: { item, version: token }, invalid: { item: { ...item, id: other }, version: token } },
  { name: "status", run: () => updateEstimateStatus(version.id, "sent", version.updated_at), data: { version: { ...version, status: "sent" } }, invalid: { version: { ...version, status: "draft" } } },
];

describe("validated receipts before editor publication", () => {
  for (const write of writes) {
    it.each(["malformed data", "HTML 200", "ok:false 200"])(`${write.name}: %s blocks publication and another write until a verified GET`, async (kind) => {
      const session = editor();
      const invalidResponse = kind === "HTML 200" ? new Response("<html>Login</html>")
        : kind === "ok:false 200" ? Response.json({ ok: false, data: write.data }) : response(write.invalid);
      const fetch = vi.fn().mockResolvedValueOnce(invalidResponse)
        .mockResolvedValueOnce(Response.json({ ok: false, data: fixture }))
        .mockResolvedValueOnce(response(fixture));
      vi.stubGlobal("fetch", fetch);
      await expect(write.run()).rejects.toMatchObject({ code: "ESTIMATE_EDITOR_READ_REQUIRED" });
      expect(session.onCommit).not.toHaveBeenCalled();
      expect(session.onReadRequiredChange).toHaveBeenCalledWith(expect.any(String));
      await expect(updateEstimateItem(version.id, item.id, { title: "Second write" })).rejects.toMatchObject({ code: "ESTIMATE_EDITOR_READ_REQUIRED" });
      expect(fetch).toHaveBeenCalledTimes(1);
      await expect(recoverEstimateEditorRead(version.id)).rejects.toThrow();
      expect(session.onCommit).not.toHaveBeenCalled();
      await expect(write.run()).rejects.toMatchObject({ code: "ESTIMATE_EDITOR_READ_REQUIRED" });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(await recoverEstimateEditorRead(version.id)).toBe(true);
      expect(session.onCommit).toHaveBeenCalledTimes(1);
      expect(session.onCommit).toHaveBeenLastCalledWith(expect.objectContaining({ needsReload: true }));
      expect(fetch.mock.calls.slice(1).map(([, init]) => init.method)).toEqual(["GET", "GET"]);
    });
  }

  it.each([400, 403, 422])("preserves deterministic %s refusals without requiring a recovery read", async (status) => {
    const session = editor();
    const fetch = vi.fn().mockResolvedValueOnce(response({ message: "Refus déterministe", code: "VALIDATION_ERROR" }, status))
      .mockResolvedValueOnce(response({ item, version: token }));
    vi.stubGlobal("fetch", fetch);
    await expect(updateEstimateItem(version.id, item.id, { title: "Refus" })).rejects.toMatchObject({ status, code: "VALIDATION_ERROR" });
    expect(session.onReadRequiredChange).not.toHaveBeenCalled();
    await updateEstimateItem(version.id, item.id, { title: "Valide" });
    expect(session.onCommit).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not enrich an acknowledged CREATE with an invalid timestamp from its complementary GET", async () => {
    const session = editor();
    const onVersionToken = vi.fn();
    const acknowledged = { id: version.id, updated_at: version.updated_at };
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ item, version: acknowledged }))
      .mockResolvedValueOnce(response({ version: { ...token, updated_at: "invalid", content_revision: 99 } }))
      .mockResolvedValueOnce(response({ version: { ...token, updated_at: "invalid", content_revision: 99 } }))
      .mockResolvedValueOnce(response({ version: token }));
    vi.stubGlobal("fetch", fetch);

    await expect(createEstimateItem(version.id, createInput, { documentOwnsReceipt: true, onVersionToken }))
      .resolves.toEqual(item);
    expect(onVersionToken).toHaveBeenCalledWith(acknowledged);
    expect(session.onCommit).toHaveBeenCalledWith(expect.objectContaining({
      version: acknowledged, deferVersionPublication: true,
    }));
    expect(session.onReadRequiredChange).toHaveBeenCalledWith(expect.any(String));
    await expect(updateEstimateItem(version.id, item.id, { title: "Second write" }))
      .rejects.toMatchObject({ code: "ESTIMATE_EDITOR_READ_REQUIRED" });
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(recoverEstimateEditorRead(version.id)).rejects.toThrow();
    expect(session.onCommit).toHaveBeenCalledTimes(1);
    await expect(recoverEstimateEditorRead(version.id)).resolves.toBe(true);
    expect(session.onCommit).toHaveBeenLastCalledWith(expect.objectContaining({ version: token, needsReload: true }));
    expect(fetch.mock.calls.slice(1).map(([, init]) => init.method)).toEqual(["GET", "GET", "GET"]);
  });

  it("enriches a legacy receipt using a token-only GET with UUID aliases and microseconds", async () => {
    const onCommit = vi.fn();
    const onVersionToken = vi.fn();
    const onReadRequiredChange = vi.fn();
    cleanup.push(registerEstimateEditorMutations(other, {
      getToken: () => version.updated_at, onCommit, onPendingChange: vi.fn(), onReadRequiredChange,
    }));
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ item: { ...item, version_id: other }, version: { id: other, updated_at: version.updated_at } }))
      .mockResolvedValueOnce(response({ versionToken: { ...token, id: other.toUpperCase(), updated_at: version.updated_at } }));
    vi.stubGlobal("fetch", fetch);
    await createEstimateItem(other, { ...createInput, version_id: other }, { documentOwnsReceipt: true, onVersionToken });
    expect(onVersionToken).toHaveBeenCalledWith({ ...token, id: other });
    expect(onCommit).toHaveBeenCalledWith(expect.objectContaining({ version: { ...token, id: other }, deferVersionPublication: true }));
    expect(onReadRequiredChange).not.toHaveBeenCalled();
  });

  it("never calls the document receipt callback for an invalid CREATE", async () => {
    const session = editor();
    const onVersionToken = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ item: { ...item, line_total_ttc_cents: 1 }, version: token })));
    await expect(createEstimateItem(version.id, createInput, { documentOwnsReceipt: true, onVersionToken })).rejects.toThrow();
    expect(onVersionToken).not.toHaveBeenCalled();
    expect(session.onCommit).not.toHaveBeenCalled();
  });
});

// TI-682, lot C (review of #222): undoing the deletion of a line recreates it through the single-item creation
// (useEstimateEditorItemsController: buildInsertPayload, then createEstimateItem). That route refuses status_reason by
// name (ESTIMATE_STATUS_REASON_BATCH_ONLY); the body never carries it, so the undo recreates the line without its
// internal columns instead of failing (the limit documented in docs/metier/cycle-de-vie.md).
describe("the single-item creation body (undo of a deletion)", () => {
  it("never carries the internal columns of a deleted v3 line, and keeps its v3 inputs", async () => {
    const deleted = { ...item, item_type: "line" as const, pricing_status: "out_of_scope" as const, unit_code: "u",
      h_mo_per_unit: 0.5, was_not_priced: true, status_reason: { code: "other_trade" as const, note: "Lot CVC du marché" } };
    const payload = buildEstimateV3ItemInsertPayload(version.id, deleted);
    const fetch = vi.fn().mockResolvedValueOnce(response({ item, version: token }));
    vi.stubGlobal("fetch", fetch);
    await createEstimateItem(version.id, payload);
    const body = JSON.parse(String(fetch.mock.calls[0][1].body)) as Record<string, unknown>;
    expect(["status_reason", "was_not_priced"].filter((key) => key in body)).toEqual([]);
    expect({ status: body.pricing_status, unit: body.unit_code, hours: body.h_mo_per_unit })
      .toEqual({ status: "out_of_scope", unit: "u", hours: 0.5 });
  });

  // PU imposé (revue 1) : la ligne recréée vend au même PU, jamais au PU calculé.
  it("keeps the imposed PU of a deleted v3 line", async () => {
    const deleted = { ...item, item_type: "line" as const, pricing_status: "priced" as const, unit_code: "ml",
      h_mo_per_unit: 0, imposed_pu_ht_cents: 5666 };
    const fetch = vi.fn().mockResolvedValueOnce(response({ item, version: token }));
    vi.stubGlobal("fetch", fetch);
    await createEstimateItem(version.id, buildEstimateV3ItemInsertPayload(version.id, deleted));
    const body = JSON.parse(String(fetch.mock.calls[0][1].body)) as Record<string, unknown>;
    expect(body.imposed_pu_ht_cents).toBe(5666);
  });
});
