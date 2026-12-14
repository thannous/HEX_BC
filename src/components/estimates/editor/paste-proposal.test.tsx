import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useAutoSave } from "@/hooks/useAutoSave";
import userEvent from "@testing-library/user-event";
import { registerEstimateEditorMutations } from "@/lib/estimates/editor-mutations";
import { batchEstimateOperations } from "@/lib/estimates/batch-operations-client";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";
import { afterEach, expect, it, vi } from "vitest";
import { useEstimateClipboard } from "../hooks/useEstimateClipboard";
import { PastePreviewDialog } from "../PastePreviewDialog";
import { PasteProposalContext, type PasteSession, type PasteProposal } from "./proposal-context";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("copie les unités des lignes sélectionnées dans leur ordre, même après attribution d’un identifiant", async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  const old = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    const line = {
      id: "stored", _clientKey: "tmp:a", item_type: "line", title: "Boîte", description: "ml",
      unit_code: "u", pricing_status: "priced", quantity: 1, k_fo: 1, k_mo: 1,
    } as EstimateItem & { _clientKey: string };
    const { result, rerender } = renderHook((v3: boolean) => useEstimateClipboard({
      isReadOnly: true, tableCardRef: { current: null }, insertionAnchorItemIdRef: { current: null },
      itemNumberById: {}, items: [line, { ...line, id: "b", _clientKey: "b", pricing_status: "out_of_scope" }],
      selectedLineIdList: ["b", "stored"], hasSelectedLines: true, unitDrafts: { "tmp:a": "m2" },
      supplyTypeById: new Map(), v3LaborRoles: v3 ? [] : null, onPasteRows: vi.fn(),
    }), { initialProps: false });
    await result.current.copySelectedRowsToClipboard();
    rerender(true);
    await result.current.copySelectedRowsToClipboard();
    const units = writeText.mock.calls.map(([text]) =>
      text.trimEnd().split(/\r?\n/).slice(1).map((row) => row.split("\t")[2])
    );
    expect(units).toEqual([["ml", "m2"], ["Hors lot", "u"]]);
  } finally {
    if (old) Object.defineProperty(navigator, "clipboard", old);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("abandonne la proposition de collage ou insère les lignes confirmées sous la section choisie", async () => {
  const user = userEvent.setup();
  const proposal: { current: PasteProposal | null } = { current: null };
  const save = vi.fn().mockResolvedValue(undefined);
  const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  const saveThroughShortcut = async () => {
    await fetch("/api/estimates/fixture", { method: "PATCH" });
    return "saved" as const;
  };
  let readOnly = false;
  function Grid() {
    useAutoSave({ enabled: true, hasPendingChanges: false, allowManualSaveWithoutChanges: true, onSave: saveThroughShortcut });
    const clipboard = useEstimateClipboard({
      isReadOnly: readOnly, tableCardRef: { current: null }, insertionAnchorItemIdRef: { current: null },
      itemNumberById: { section: "02.1", autre: "01.1" },
      items: [{ id: "autre", item_type: "section", title: "Plomberie" } as EstimateItem, { id: "section", item_type: "section", title: "Plomberie" } as EstimateItem], selectedLineIdList: [], hasSelectedLines: false, unitDrafts: {},
      supplyTypeById: new Map(), onPasteRows: save,
    });
    return clipboard.isPastePreviewOpen && <PastePreviewDialog isOpen
      proposalDestination={clipboard.proposalDestination} detectedFormat={clipboard.detectedClipboardFormatForDialog} mapping={clipboard.pasteMappingEntries}
      rows={clipboard.pasteDialogRows} errors={clipboard.pasteErrors} onMappingChange={clipboard.handlePasteMappingChange}
      onToggleRow={clipboard.handleTogglePasteRow} onConfirm={clipboard.handleConfirmPastePreview} onClose={clipboard.closePastePreview} />;
  }
  const grid = () => <PasteProposalContext value={proposal}><Grid /></PasteProposalContext>;
  const mount = render(grid());
  const open = (extra = false) => act(() => proposal.current!({
    headers: ["Désignation", "Quantité", "Unité", ...(extra ? ["Prix unitaire HT"] : [])],
    rows: [["Tube fictif", "2", "m", ...(extra ? ["42"] : [])]], columnCount: extra ? 4 : 3,
  }, "section", { signal: new AbortController().signal, token: "v1", valid: () => true, finish: vi.fn(), beforeSend: vi.fn(), settled: vi.fn() }));
  open();
  expect(screen.getByText("Destination : 02.1 Plomberie")).toBeTruthy();
  expect(screen.getAllByTestId("paste-preview-mapping-select").every(select => (select as HTMLSelectElement).disabled)).toBe(true);
  screen.getByTestId("paste-preview-dialog-confirm-button").focus();
  expect(request).not.toHaveBeenCalled();
  await user.keyboard("{Control>}s{/Control}");
  await user.keyboard("{Enter}");
  expect(save).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  readOnly = true;
  mount.rerender(grid());
  expect(screen.queryByText("Tube fictif")).toBeNull();
  await user.keyboard("{Control>}s{/Control}");
  expect(request).toHaveBeenCalledOnce();
  readOnly = false;
  mount.rerender(grid());
  open();
  expect(screen.getAllByText("Tube fictif").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByTestId("paste-preview-dialog-cancel-button"));
  expect(screen.queryByText("Tube fictif")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  open(true);
  await act(async () => { fireEvent.click(screen.getByTestId("paste-preview-dialog-confirm-button")); });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("paste-preview-dialog-cancel-button"));
  open();
  await act(async () => { fireEvent.click(screen.getByTestId("paste-preview-dialog-confirm-button")); });
  expect(save).toHaveBeenCalledWith({ anchorRowId: "section", proposal: { token: "v1", signal: expect.anything(), beforeSend: expect.any(Function) }, rows: [
    expect.objectContaining({ designation: "Tube fictif", quantity: 2, unit: "m", unit_price_ht: null }),
  ] });
});

it.each(["interruption", "refus"])("annule avant le POST et laisse intact l’aperçu suivant après un retour de type %s", async outcome => {
  const version = "11111111-1111-4111-8111-111111111111";
  const token = "2026-10-28T10:00:00.000001Z";
  const unregister = registerEstimateEditorMutations(version, {
    getToken: () => token,
    getIdentity: () => ({ versionId: version, actorId: "33333333-3333-4333-8333-333333333333", tenantId: "44444444-4444-4444-8444-444444444444" }),
    onCommit: vi.fn(), onPendingChange: vi.fn(),
  });
  const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("requête inattendue"));
  const proposal: { current: PasteProposal | null } = { current: null };
  const returning = Promise.withResolvers<void>();
  function Grid() {
    const clipboard = useEstimateClipboard({
      isReadOnly: false, tableCardRef: { current: null }, insertionAnchorItemIdRef: { current: null },
      itemNumberById: {}, items: [], selectedLineIdList: [], hasSelectedLines: false, unitDrafts: {}, supplyTypeById: new Map(),
      onPasteRows: async input => {
        try {
          await batchEstimateOperations(version, token, input.rows.map(row => ({ op: "create", data: { version_id: version, item_type: "line", position: 1, title: row.designation!, quantity: row.quantity } })),
            { beforeSend: input.proposal!.beforeSend });
        } catch (error) {
          if (outcome === "refus") throw error;
        } finally { returning.resolve(); }
      },
    });
    return clipboard.isPastePreviewOpen && <PastePreviewDialog isOpen proposalDestination={clipboard.proposalDestination}
      detectedFormat={clipboard.detectedClipboardFormatForDialog} mapping={clipboard.pasteMappingEntries}
      rows={clipboard.pasteDialogRows} errors={clipboard.pasteErrors} onMappingChange={clipboard.handlePasteMappingChange}
      onToggleRow={clipboard.handleTogglePasteRow} onConfirm={clipboard.handleConfirmPastePreview} onClose={clipboard.closePastePreview} />;
  }
  function open(title: string) {
    const controller = new AbortController();
    const session: PasteSession = { token, signal: controller.signal, valid: () => !controller.signal.aborted,
      beforeSend: () => controller.signal.throwIfAborted(), finish: () => controller.abort(), settled: vi.fn() };
    act(() => proposal.current!({ headers: ["Désignation", "Quantité", "Unité"], rows: [[title, "2", "m"]], columnCount: 3 }, null, session));
  }
  try {
    render(<PasteProposalContext value={proposal}><Grid /></PasteProposalContext>);
    open("Tube");
    fireEvent.click(screen.getByTestId("paste-preview-dialog-confirm-button"));
    fireEvent.click(screen.getByTestId("paste-preview-dialog-cancel-button"));
    open("Manchon");
    await act(async () => { await returning.promise; });
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByText("Manchon")).toBeTruthy();
    expect((screen.getByTestId("paste-preview-dialog-confirm-button") as HTMLButtonElement).disabled).toBe(false);
  } finally { unregister(); fetcher.mockRestore(); }
});
