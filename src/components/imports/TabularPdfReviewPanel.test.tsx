import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { ApprovedPdfTable, TabularPdfReviewPayload } from "@/hooks/useImportFlow";
import type { ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";

import { TabularPdfReviewPanel } from "./TabularPdfReviewPanel";

const zone: ReviewedDpgfZone = {
  page: 1, method: "text", box: { x: 0.1, y: 0.2, width: 0.7, height: 0.3 },
  headers: ["Désignation", "Quantité"], rows: [["Robinet fictif", "3"]],
};

vi.mock("./TabularPdfRegionEditor", () => ({
  TabularPdfRegionEditor: ({ onAccept }: { onAccept: (value: ReviewedDpgfZone) => void }) =>
    <button type="button" onClick={() => onAccept(zone)}>Ajouter une zone fictive</button>,
}));

const tables = [
  { source_page: 1, table_index: 3, title: "Natif plomberie", headers: zone.headers },
  { source_page: 1, table_index: 7, title: "Natif ventilation", headers: zone.headers },
  { source_page: 2, table_index: 0, title: "Natif page voisine", headers: zone.headers },
];
const review: TabularPdfReviewPayload = {
  source_file_name: "Lot fictif.pdf", source_document_id: null,
  tables: tables.map(({ source_page, table_index, title, headers }) => ({
    page: source_page, tableIndex: table_index, title, headers,
    rows: [{ rowIndex: 0, cells: ["Poste fictif", "2"] }],
  })),
  review: {
    import_filename: null, source_file_name: "Lot fictif.pdf", source_document_id: null,
    review_state: "light_validation", suggested_approved_tables: [],
    summary: { total_tables: 3, approvable_tables: 3, rejected_tables: 0, total_rows: 3, approvable_rows: 3 },
    tables: tables.map(table => ({ ...table, row_count: 1, sample_rows: [], decision: "approve", issues: [] })),
  },
};

function Fixture({ submit }: { submit: (zones?: ReviewedDpgfZone[]) => void }) {
  const [approved, setApproved] = useState<ApprovedPdfTable[]>([]);
  return (
    <TabularPdfReviewPanel fileName="Lot fictif.pdf" fileSizeLabel="20 Ko" pdfReview={review} approvedTables={approved}
      onClearFile={() => undefined} loadFile={async () => new File(["fictif"], "Lot fictif.pdf")}
      onSubmit={submit} isSubmitting={false} onToggleTable={table => setApproved(current => {
        const exists = (entry: ApprovedPdfTable) => entry.sourcePage === table.sourcePage && entry.tableIndex === table.tableIndex;
        return current.some(exists) ? current.filter(entry => !exists(entry)) : [...current, table];
      })} />
  );
}

afterEach(cleanup);

it("ne demande pas de placement si les tableaux retenus sont sur une autre page", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  render(<Fixture submit={submit} />);
  await user.click(screen.getByRole("button", { name: "Ajouter une zone fictive" }));
  await user.click(screen.getByRole("checkbox", { name: /Natif page voisine/ }));
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Valider les tableaux et lancer l'import" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith([zone]);
});

it("soumet le placement explicite et le redemande quand les tableaux de cette page changent", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  render(<Fixture submit={submit} />);
  await user.click(screen.getByRole("button", { name: "Ajouter une zone fictive" }));
  const validate = screen.getByRole("button", { name: "Valider les tableaux et lancer l'import" });
  await user.click(screen.getByRole("checkbox", { name: /Natif plomberie/ }));

  const order = screen.getByRole("combobox", { name: "Ordre de la zone 1, page 1" });
  expect(validate).toBeDisabled();
  await user.selectOptions(order, "before:3");
  await user.click(screen.getByRole("checkbox", { name: /Natif page voisine/ }));
  expect(order).toHaveValue("before:3");
  await user.click(validate);
  expect(submit).toHaveBeenCalledWith([{ ...zone, nativePlacement: { side: "before", tableIndex: 3 } }]);

  await user.click(screen.getByRole("checkbox", { name: /Natif ventilation/ }));
  expect(order).toHaveValue("");
  expect(validate).toBeDisabled();
  await user.selectOptions(order, "after:7");
  await user.click(validate);
  expect(submit).toHaveBeenLastCalledWith([{ ...zone, nativePlacement: { side: "after", tableIndex: 7 } }]);

  await user.click(screen.getByRole("checkbox", { name: /Natif ventilation/ }));
  expect(validate).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: /Natif plomberie/ }));
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  await user.click(validate);
  expect(submit).toHaveBeenLastCalledWith([zone]);
});
