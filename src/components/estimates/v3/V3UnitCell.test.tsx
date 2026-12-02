import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { V3UnitCell } from "@/components/estimates/v3/V3LineCells";
import { useSpreadsheetNavigation } from "@/hooks/useSpreadsheetNavigation";
import { SENT_ENGINE_1_LINE } from "@/test/fixtures/sent-estimate";

it("keeps a status token out of the saved unit and commits a valid correction on blur", () => {
  const item = { ...SENT_ENGINE_1_LINE, title: "Tuyau", unit_code: "u" };
  const cell = { rowId: item.id, columnKey: "unit" };
  const rows = [{ rowId: item.id, columnKeys: [cell.columnKey] }];
  const save = vi.fn();
  function UnitEditor() {
    const navigation = useSpreadsheetNavigation({ rows });
    return <V3UnitCell item={item} cell={cell} navigation={navigation} cellProps={navigation.getCellProps(cell)}
      editorProps={navigation.getEditorProps<HTMLInputElement>(cell)} isReadOnly={false} onPatchItem={save} />;
  }
  render(<UnitEditor />);
  const input = screen.getByLabelText("Unité pour Tuyau");
  fireEvent.change(input, { target: { value: "HL" } });
  fireEvent.blur(input);
  expect(input).toHaveValue("HL");
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription("« HL » est un statut de ligne, pas une unité : choisissez-le dans la colonne Statut.");
  expect(save).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "ML" } });
  fireEvent.blur(input);
  expect(input).not.toHaveAttribute("aria-invalid");
  expect(save).toHaveBeenCalledExactlyOnceWith(item.id, { unit_code: "ml" }, { persist: true });
});
