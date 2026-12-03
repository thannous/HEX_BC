import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEstimateClipboard } from "../hooks/useEstimateClipboard";
import { PastePreviewDialog } from "../PastePreviewDialog";
import { PasteProposalContext, type PasteProposal } from "./proposal-context";

afterEach(cleanup);

it("abandonne la proposition de collage ou insère les lignes confirmées sous la section choisie", async () => {
  const proposal: { current: PasteProposal | null } = { current: null };
  const save = vi.fn().mockResolvedValue(undefined);
  function Grid() {
    const clipboard = useEstimateClipboard({
      isReadOnly: false, tableCardRef: { current: null }, insertionAnchorItemIdRef: { current: null },
      items: [], selectedLineIdList: [], hasSelectedLines: false, mergedUnitDrafts: {},
      supplyTypeById: new Map(), onPasteRows: save,
    });
    return clipboard.isPastePreviewOpen && <PastePreviewDialog isOpen
      detectedFormat={clipboard.detectedClipboardFormatForDialog} mapping={clipboard.pasteMappingEntries}
      rows={clipboard.pasteDialogRows} errors={clipboard.pasteErrors} onMappingChange={clipboard.handlePasteMappingChange}
      onToggleRow={clipboard.handleTogglePasteRow} onConfirm={clipboard.handleConfirmPastePreview} onClose={clipboard.closePastePreview} />;
  }
  render(<PasteProposalContext value={proposal}><Grid /></PasteProposalContext>);
  const open = () => act(() => proposal.current!({
    headers: ["Désignation", "Quantité", "Unité"], rows: [["Tube fictif", "2", "m"]], columnCount: 3,
  }, "section"));
  open();
  expect(screen.getAllByText("Tube fictif").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByTestId("paste-preview-dialog-cancel-button"));
  expect(screen.queryByText("Tube fictif")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  open();
  await act(async () => { fireEvent.click(screen.getByTestId("paste-preview-dialog-confirm-button")); });
  expect(save).toHaveBeenCalledWith({ anchorRowId: "section", rows: [
    expect.objectContaining({ designation: "Tube fictif", quantity: 2, unit: "m", unit_price_ht: null }),
  ] });
});
