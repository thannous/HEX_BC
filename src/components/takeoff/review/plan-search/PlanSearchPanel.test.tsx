import { createRef } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { indexPlanSheet, searchPlanSheets, type PlanSearchSheet } from "@/lib/takeoff/plan-search";

import { PlanSearchPanel } from "./PlanSearchPanel";

// Fictional sheets of one takeoff, each with a hit for « DN 125 ».
const SHEETS: PlanSearchSheet[] = [{ id: "s1", name: "Feuille fictive 1", level: null }, { id: "s2", name: "Feuille fictive 2", level: null }];
const text = (str: string, x: number) => ({ str, x, y: 100, width: str.length * 5, height: 8, angle: 0 });
const indexes = new Map(SHEETS.map((sheet, at) => [sheet.id, indexPlanSheet(sheet.id, [text("EU DN 125", 100 + at * 200)], { width: 1000, height: 700 })]));
const groups = searchPlanSheets(SHEETS, indexes, "DN 125");
const hits = groups.flatMap((group) => group.hits);

function panel(blocked: { pageId: string | null; reason: string } | null, back: { name: string; go: () => void } | null = null) {
  const go = vi.fn(), step = vi.fn();
  render(<PlanSearchPanel inputRef={createRef()} query="DN 125" setQuery={() => undefined} groups={groups} hits={hits} current={null}
    index={{ indexes, failed: new Set(), total: 2, running: false, ms: 10 }} sheets={SHEETS} go={go} step={step} back={back} blocked={blocked} />);
  return { go, step };
}

describe("PlanSearchPanel while a room is in progress", () => {
  it("opens every hit when nothing blocks the sheet", () => {
    const { go } = panel(null);
    fireEvent.click(within(screen.getByRole("region", { name: "Feuille fictive 2" })).getByRole("button", { name: /DN 125/ }));
    expect(go).toHaveBeenCalledWith(hits[1]);
    expect(screen.queryByText(/pièce en cours/)).toBeNull();
  });

  it("keeps to the sheet shown: the other sheet's hits and « Revenir à » are disabled, and it says why", () => {
    const back = { name: "Feuille fictive 1", go: vi.fn() };
    const { go } = panel({ pageId: "s1", reason: "Terminez ou annulez la pièce en cours pour ouvrir un résultat sur une autre feuille." }, back);
    const other = within(screen.getByRole("region", { name: "Feuille fictive 2" })).getByRole("button", { name: /DN 125/ });
    expect(other).toBeDisabled();
    fireEvent.click(other);
    expect(go).not.toHaveBeenCalled();
    expect(within(screen.getByRole("region", { name: "Feuille fictive 1" })).getByRole("button", { name: /DN 125/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Revenir à Feuille fictive 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Suivant/ })).toBeEnabled();
    expect(screen.getByText("Terminez ou annulez la pièce en cours pour ouvrir un résultat sur une autre feuille.")).toBeInTheDocument();
  });

  it("disables « Précédent » and « Suivant » when no hit is on the sheet shown", () => {
    panel({ pageId: "s3", reason: "Terminez la pièce." });
    expect(screen.getByRole("button", { name: /Précédent/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Suivant/ })).toBeDisabled();
  });
});
