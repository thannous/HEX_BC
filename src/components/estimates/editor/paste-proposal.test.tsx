import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EstimateItem } from "@/lib/estimates/editor-read-client";
import { afterEach, expect, it, vi } from "vitest";
import { useEstimateClipboard } from "../hooks/useEstimateClipboard";
import { PastePreviewDialog } from "../PastePreviewDialog";
import { PasteProposalContext, type PasteProposal } from "./proposal-context";

afterEach(cleanup);

it("abandonne la proposition de collage ou insère les lignes confirmées sous la section choisie", async () => {
  const proposal: { current: PasteProposal | null } = { current: null };
  const save = vi.fn().mockResolvedValue(undefined);
  let readOnly = false;
  function Grid() {
    const clipboard = useEstimateClipboard({
      isReadOnly: readOnly, tableCardRef: { current: null }, insertionAnchorItemIdRef: { current: null },
      items: [{ id: "section", item_type: "section", title: "Plomberie" } as EstimateItem], selectedLineIdList: [], hasSelectedLines: false, mergedUnitDrafts: {},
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
  }, "section", { signal: new AbortController().signal, token: "v1", valid: () => true, finish: vi.fn() }));
  open();
  expect(screen.getByText("Destination : Plomberie")).toBeTruthy();
  expect(screen.getAllByTestId("paste-preview-mapping-select").every(select => (select as HTMLSelectElement).disabled)).toBe(true);
  screen.getByTestId("paste-preview-dialog-confirm-button").focus();
  await userEvent.setup().keyboard("{Enter}{Control>}s{/Control}");
  expect(save).not.toHaveBeenCalled();
  readOnly = true;
  mount.rerender(grid());
  expect(screen.queryByText("Tube fictif")).toBeNull();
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
  expect(save).toHaveBeenCalledWith({ anchorRowId: "section", proposal: { token: "v1", signal: expect.anything() }, rows: [
    expect.objectContaining({ designation: "Tube fictif", quantity: 2, unit: "m", unit_price_ht: null }),
  ] });
});
