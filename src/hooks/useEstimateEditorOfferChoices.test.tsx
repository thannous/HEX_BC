import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useEstimateEditorOfferChoices } from "@/hooks/useEstimateEditorOfferChoices";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import type { EstimateEditorItemPatch } from "@/hooks/useEstimateEditorItemsController";
import { parseEstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import { prepareEstimateEditorRead } from "@/lib/estimates/editor-read-snapshot";
import { createEstimateEditorResponseFixture } from "@/test/fixtures/estimate-editor-response";

it("reloads a flagged line missing from the editor before saving its internal reason", async () => {
  const response = createEstimateEditorResponseFixture();
  const prepared = prepareEstimateEditorRead(parseEstimateEditorData(response, response.version.id), false);
  const scope = {
    actorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    tenantId: prepared.confirmed.version.tenant_id,
    versionId: prepared.confirmed.version.id,
  };
  const editorDocument = new EstimateEditorDocument(scope);
  const itemId = prepared.confirmed.items[0].id;
  const reason = { code: "other_trade", note: null } as const;
  const reloadItems = vi.fn(async () => { editorDocument.acceptRead(prepared); });
  const flushBufferedItemUpdates = vi.fn(async () => "saved" as const);
  const recheckSend = vi.fn(async () => {});
  const options = {
    profile: null, isReadOnly: false, isConflictLocked: false, isViewerReadOnly: false,
    editorDocument, documentScope: editorDocument.captureScope(),
    versionRef: { current: prepared.confirmed.version }, resolvedVersionId: scope.versionId,
    isV3: true, items: [], sendGating: null, flushBufferedItemUpdates,
    handlePatchItem: async (id: string, patch: EstimateEditorItemPatch) => {
      editorDocument.setDraftItems((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item));
    },
    reloadItems, recheckSend, closeSendGatingDialog: vi.fn(), handleOpenSettingsDrawer: vi.fn(),
  };
  const { result } = renderHook(() => useEstimateEditorOfferChoices(options));

  await act(() => result.current.saveStatusReasonFromSendDialog(itemId, reason));

  expect(editorDocument.getSnapshot().items.find((item) => item.id === itemId)?.status_reason).toEqual(reason);
  expect(reloadItems).toHaveBeenCalledOnce();
  expect(flushBufferedItemUpdates).toHaveBeenCalledOnce();
  expect(recheckSend).toHaveBeenCalledOnce();
});
