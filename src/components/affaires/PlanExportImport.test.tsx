import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { readDaluxFileList } from "@/lib/affaires/dalux-file-list";
import { PlanExportImport } from "./PlanExportImport";

vi.mock("@/lib/affaires/dalux-file-list", async original => ({
  ...await original<typeof import("@/lib/affaires/dalux-file-list")>(), readDaluxFileList: vi.fn(),
}));

it("searches ambiguous register rows for the selected file and sends the chosen version", async () => {
  const rows = Array.from({ length: 85 }, (_, i) => ({ name: "RDC.dwg", folder: "Zone " + i, daluxVersion: String(i) }));
  vi.mocked(readDaluxFileList).mockResolvedValue(rows);
  const onImport = vi.fn(async () => true);
  render(<PlanExportImport disabled={false} onImport={onImport} />);
  fireEvent.click(screen.getByText("Importer des plans CAO ou Dalux"));
  fireEvent.change(screen.getByLabelText("Origine des plans"), { target: { value: "dalux_sync" } });
  const drawing = new File(["CAD"], "RDC.dwg");
  fireEvent.change(screen.getByLabelText("Fichiers ou archive ZIP"), { target: { files: [drawing] } });
  const file = await screen.findByRole("checkbox", { name: "RDC.dwg" });
  fireEvent.change(screen.getByLabelText(/Liste Excel des fichiers/), { target: { files: [new File(["xlsx"], "Liste.xlsx")] } });
  await screen.findByRole("button", { name: "Continuer sans liste" });
  expect(screen.queryByLabelText(/Ligne de la liste à associer/)).toBeNull();
  fireEvent.click(file);
  const select = screen.getByLabelText(/Ligne de la liste à associer/);
  expect(within(select).getAllByRole("option")).toHaveLength(27);
  expect(screen.getByRole("button", { name: "Importer 1 plan" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Rechercher un chemin ou une version"), { target: { value: "Zone 84" } });
  fireEvent.change(select, { target: { value: "84" } });
  fireEvent.click(screen.getByRole("button", { name: "Importer 1 plan" }));
  await vi.waitFor(() => expect(onImport).toHaveBeenCalledWith([drawing], new Map([[drawing, expect.objectContaining({
    source: "dalux_sync", relativePath: "RDC.dwg", daluxVersion: "84",
  })]])));
});
