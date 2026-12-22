import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { WorkshopColumnsHiddenContext } from "@/components/estimates/context/EstimateColumnOrderContext";
import { SENT_ENGINE_1_LINE } from "@/test/fixtures/sent-estimate";
import { LaborSplitCells } from "./LaborSplitCells";
import type { EstimateItem } from "./shared";

afterEach(cleanup);

type Props = ComponentProps<typeof LaborSplitCells>;
const cell: Props["kMoAtelierCell"] = { rowId: "line", columnKey: "k_mo" };
const cellProps = {} as Props["kMoAtelierCellProps"];
const editorProps = { ref: () => {} } as unknown as Props["kMoAtelierEditorProps"];
const split = { h_mo_atelier: 2, k_mo_atelier: 1.2, labor_role_atelier_id: "role", h_mo_chantier: 3, k_mo_chantier: 1.3, labor_role_chantier_id: "role" };
const standard = { h_mo_atelier: 0, k_mo_atelier: 1, labor_role_atelier_id: null, h_mo_chantier: 0, k_mo_chantier: 1, labor_role_chantier_id: null };

function show(fields: typeof split | typeof standard, standardOnly = false) {
  const save = vi.fn();
  const item = { ...SENT_ENGINE_1_LINE, ...fields, id: "line", title: "Dalle", h_mo: 4, k_mo: 1.4, labor_role_id: "role" } as EstimateItem;
  render(<WorkshopColumnsHiddenContext.Provider value={standardOnly}>
    <LaborSplitCells item={item} splitFields={fields} qualityFlags={[]} laborRoles={[]} isReadOnly={false} onPatchItem={save}
      navigation={{ isCellActive: () => false, isCellEditing: () => false } as unknown as Props["navigation"]}
      hMoAtelierCell={cell} hMoAtelierCellProps={cellProps} hMoAtelierEditorProps={editorProps}
      laborRoleAtelierCell={cell} laborRoleAtelierCellProps={cellProps} laborRoleAtelierEditorProps={editorProps}
      kMoAtelierCell={cell} kMoAtelierCellProps={cellProps} kMoAtelierEditorProps={editorProps}
      hMoChantierCell={cell} hMoChantierCellProps={cellProps} hMoChantierEditorProps={editorProps}
      laborRoleChantierCell={cell} laborRoleChantierCellProps={cellProps} laborRoleChantierEditorProps={editorProps}
      kMoChantierCell={cell} kMoChantierCellProps={cellProps} kMoChantierEditorProps={editorProps} />
  </WorkshopColumnsHiddenContext.Provider>);
  return (name: string, value: string) => {
    const input = screen.getByRole("textbox", { name });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    return save.mock.lastCall;
  };
}

// An emptied coefficient is neutral, as on the phone and with « Suppr »: 0 would sell the labor for nothing.
it.each([
  ["Coefficient de main-d’œuvre en atelier pour Dalle", "k_mo_atelier", split, false],
  ["Coefficient de main-d’œuvre sur chantier pour Dalle", "k_mo_chantier", split, false],
  ["Coefficient de main-d’œuvre pour Dalle", "k_mo", standard, true],
] as const)("saves 1 when « %s » is emptied, and still 0 when 0 is typed", (name, field, fields, standardOnly) => {
  const type = show(fields, standardOnly);
  expect(type(name, "")).toEqual(["line", { [field]: 1 }, { persist: true }]);
  expect(type(name, "0")).toEqual(["line", { [field]: 0 }, { persist: true }]);
});

it("keeps 0 for emptied hours", () => {
  const type = show(split);
  expect(type("Heures de main-d’œuvre en atelier pour Dalle", "")).toEqual(["line", { h_mo_atelier: 0 }, { persist: true }]);
  expect(type("Heures de main-d’œuvre sur chantier pour Dalle", "")).toEqual(["line", { h_mo_chantier: 0 }, { persist: true }]);
});
