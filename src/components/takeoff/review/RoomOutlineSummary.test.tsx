import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { downloadBlobMock } = vi.hoisted(() => ({ downloadBlobMock: vi.fn() }));
vi.mock("@/lib/browser-download", () => ({ downloadBlob: downloadBlobMock }));

import { EntryDialog } from "@/components/takeoff/item-table/EntryDialog";
import { QuantityEntryDialog } from "@/components/takeoff/review/QuantityEntryDialog";
import { RoomOutlineSummary } from "@/components/takeoff/review/RoomOutlineSummary";
import { buildRoomOutlineSummary } from "@/lib/takeoff/vectors/room-outline-summary";

const SUMMARY = buildRoomOutlineSummary([
  {
    itemId: "item-1",
    designation: "Bureau 101",
    finishTag: "LVT-1",
    areaM2: 12.5,
    pageNumber: 1,
    sheetName: "A9.1-sols.pdf",
    sheetRevision: "B",
    polygonM: [0, 0, 5, 0, 5, 2.5, 0, 2.5],
  },
  {
    itemId: "item-2",
    designation: "Bureau 102",
    finishTag: "LVT-1",
    areaM2: 16,
    pageNumber: 1,
    sheetName: "A9.1-sols.pdf",
    sheetRevision: "B",
    polygonM: [5, 0, 9, 0, 9, 4, 5, 4],
  },
  {
    itemId: "item-3",
    designation: "Couloir",
    finishTag: null,
    areaM2: 8.25,
    pageNumber: 1,
    sheetName: "A9.1-sols.pdf",
    sheetRevision: "B",
    polygonM: [0, 4, 5.5, 4, 5.5, 5.5, 0, 5.5],
  },
]);

afterEach(() => {
  cleanup();
  downloadBlobMock.mockReset();
});

describe("RoomOutlineSummary", () => {
  it("renders nothing when there are no measured rooms", () => {
    const { container } = render(
      <RoomOutlineSummary
        summary={buildRoomOutlineSummary([])}
        sheet={{ sheetName: "A9.1-sols.pdf", pageNumber: 1, pageHeightM: 20 }}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("displays grouped totals by finish_tag, exports CSV and DXF, and reports a group or total with geometric proof", async () => {
    const onReport = vi.fn();
    render(
      <RoomOutlineSummary
        summary={SUMMARY}
        sheet={{ sheetName: "A9.1-sols.pdf", revision: "B", pageNumber: 1, pageHeightM: 20 }}
        reportTarget={{
          posteLabel: "Sol souple PVC",
          unit: "m²",
          canReport: true,
          onReport,
        }}
      />,
    );

    const section = screen.getByRole("region", { name: "Synthèse des pièces par finition" });
    expect(section).toHaveTextContent("3 pièces · 36,75 m²");

    const lvtGroup = screen.getByRole("listitem", { name: "LVT-1" });
    expect(lvtGroup).toHaveTextContent("28,5 m²");
    expect(lvtGroup).toHaveTextContent("2 pièces");
    expect(lvtGroup).toHaveTextContent("Bureau 101");
    expect(lvtGroup).toHaveTextContent("Bureau 102");

    // Report single group -> prefills without saving
    fireEvent.click(within(lvtGroup).getByRole("button", { name: "Reporter dans le poste" }));
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenLastCalledWith({
      groupLabel: "LVT-1",
      areaM2: 28.5,
      roomCount: 2,
      proof: expect.stringContaining("Repère LVT-1 (2 pièces · 28,5 m²)"),
    });
    expect(onReport.mock.calls[0]![0].proof).toContain("Bureau 101 (12,5 m²), Bureau 102 (16 m²)");

    // Report grand total across groups
    fireEvent.click(screen.getByRole("button", { name: "Reporter le total dans le poste" }));
    expect(onReport).toHaveBeenCalledTimes(2);
    expect(onReport).toHaveBeenLastCalledWith({
      groupLabel: null,
      areaM2: 36.75,
      roomCount: 3,
      proof: expect.stringContaining("Total pièces mesurées (3 pièces · 36,75 m²)"),
    });

    // CSV export
    fireEvent.click(screen.getByRole("button", { name: "Exporter en CSV" }));
    expect(downloadBlobMock).toHaveBeenCalledTimes(1);
    expect(downloadBlobMock.mock.calls[0]![1]).toBe("A9.1-sols-ind-B-p1-pieces.csv");
    const csvBlob = downloadBlobMock.mock.calls[0]![0] as Blob;
    expect(csvBlob.type).toContain("text/csv");

    // DXF export
    fireEvent.click(screen.getByRole("button", { name: "Exporter en DXF" }));
    expect(downloadBlobMock).toHaveBeenCalledTimes(2);
    expect(downloadBlobMock.mock.calls[1]![1]).toBe("A9.1-sols-ind-B-p1-pieces.dxf");
    const dxfBlob = downloadBlobMock.mock.calls[1]![0] as Blob;
    expect(dxfBlob.type).toBe("application/dxf");
  });

  it("disables report buttons with a clear reason on incompatible units and disables DXF when scale is unavailable", () => {
    const onReport = vi.fn();
    render(
      <RoomOutlineSummary
        summary={SUMMARY}
        sheet={{ sheetName: "A9.1-sols.pdf", pageNumber: 1, pageHeightM: null }}
        reportTarget={{
          posteLabel: "Plinthe bois",
          unit: "ml",
          canReport: false,
          disabledReason: "Unité du poste incompatible (ml) : le report attend des m².",
          onReport,
        }}
      />,
    );

    expect(screen.getByText("Unité du poste incompatible (ml) : le report attend des m².")).toBeVisible();
    for (const button of screen.getAllByRole("button", { name: /Reporter.*dans le poste/ })) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Exporter en DXF" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Exporter en CSV" })).toBeEnabled();
  });

  it("prefills QuantityEntryDialog with category and geometric proof without auto-saving", () => {
    const onConfirm = vi.fn();
    render(
      <QuantityEntryDialog
        quantity={28.5}
        unit="m²"
        busy={false}
        initialCategory="documented_calculation"
        initialNote="Repère LVT-1 (2 pièces · 28,5 m²) — A9.1-sols.pdf (ind. B, p. 1) : Bureau 101 (12,5 m²), Bureau 102 (16 m²)."
        onClose={() => {}}
        onConfirm={onConfirm}
      />,
    );

    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Justification")).toHaveValue("documented_calculation");
    expect(screen.getByLabelText("Ce qui fonde la quantité")).toHaveValue(
      "Repère LVT-1 (2 pièces · 28,5 m²) — A9.1-sols.pdf (ind. B, p. 1) : Bureau 101 (12,5 m²), Bureau 102 (16 m²).",
    );
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer la quantité" }));
    expect(onConfirm).toHaveBeenCalledWith({
      category: "documented_calculation",
      note: "Repère LVT-1 (2 pièces · 28,5 m²) — A9.1-sols.pdf (ind. B, p. 1) : Bureau 101 (12,5 m²), Bureau 102 (16 m²).",
    });
  });

  it("prefills inline EntryDialog with category and geometric proof without auto-saving", () => {
    const onFinished = vi.fn();
    const line = {
      itemId: "item-poste-1",
      label: "Sol souple PVC",
      expectedUnit: "m²",
      entry: null,
      wholeEntry: null,
      readings: [],
      targets: { itemId: "item-poste-1", entryRevision: 0, answers: [] },
      eligibility: {
        enter_quantity: { eligible: true, reason: null },
        accept_measured: { eligible: false, reason: "no_measure" },
        set_aside: { eligible: false, reason: "no_measure" },
        reinstate: { eligible: false, reason: "not_set_aside" },
        include_entry: { eligible: false, reason: "no_entry" },
        remeasure: { eligible: false, reason: "no_plan" },
      },
    } as never;

    render(
      <EntryDialog
        projectId="11111111-1111-4111-8111-111111111111"
        viewScope={{ kind: "affaire" }}
        inline
        values={[{ line, quantity: 28.5, unit: "m²" }]}
        initial={{
          category: "documented_calculation",
          note: "Repère LVT-1 (2 pièces · 28,5 m²).",
        }}
        onRefused={() => false}
        onClose={() => {}}
        onFinished={onFinished}
      />,
    );

    expect(onFinished).not.toHaveBeenCalled();
    expect(screen.getByText("Justification de la quantité")).toBeVisible();
    expect(screen.getByLabelText("Source de la quantité")).toHaveValue("documented_calculation");
    expect(screen.getByLabelText("Note (facultative)")).toHaveValue("Repère LVT-1 (2 pièces · 28,5 m²).");
  });

  it("shows Modifier and Retirer buttons only on editable saved rooms", () => {
    const onEditRoom = vi.fn();
    const onRemoveRoom = vi.fn();
    const summary = buildRoomOutlineSummary([
      {
        itemId: "room-editable",
        designation: "Bureau 101",
        finishTag: "LVT-1",
        areaM2: 12,
        pageNumber: 1,
        sheetName: "A9.1-sols.pdf",
        polygonM: [0, 0, 4, 0, 4, 3, 0, 3],
        canEdit: true,
        updatedAt: "2026-12-08T10:00:00.123456+00:00",
        note: "Seuil alu",
      },
      {
        itemId: "room-readonly",
        designation: "Circulation",
        finishTag: "LVT-1",
        areaM2: 8,
        pageNumber: 1,
        sheetName: "A9.1-sols.pdf",
        polygonM: [4, 0, 8, 0, 8, 2, 4, 2],
        canEdit: false,
      },
    ]);

    render(
      <RoomOutlineSummary
        summary={summary}
        sheet={{ sheetName: "A9.1-sols.pdf", pageNumber: 1, pageHeightM: 20 }}
        onEditRoom={onEditRoom}
        onRemoveRoom={onRemoveRoom}
      />,
    );

    for (const group of screen.getAllByRole("button", { name: /^\d+ pièces?$/ })) fireEvent.click(group);
    const editBtn = screen.getByRole("button", { name: "Modifier Bureau 101" });
    const removeBtn = screen.getByRole("button", { name: "Retirer Bureau 101" });
    expect(screen.queryByRole("button", { name: "Modifier Circulation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retirer Circulation" })).toBeNull();

    fireEvent.click(editBtn);
    expect(onEditRoom).toHaveBeenCalledTimes(1);
    expect(onEditRoom.mock.calls[0]![0]).toMatchObject({
      itemId: "room-editable",
      designation: "Bureau 101",
      updatedAt: "2026-12-08T10:00:00.123456+00:00",
      note: "Seuil alu",
    });

    fireEvent.click(removeBtn);
    expect(onRemoveRoom).toHaveBeenCalledTimes(1);
    expect(onRemoveRoom.mock.calls[0]![0].itemId).toBe("room-editable");
  });
});
