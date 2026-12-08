import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EntryDialog } from "@/components/takeoff/item-table/EntryDialog";
import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading } from "@/lib/takeoff/item-table.test-fixtures";

// « Enregistrer les quantités saisies » started by the member's own tool (the hand measures' « Retenir »): its plan,
// « Calcul documenté » and its note prefilled, every one still the member's, nothing sent before the confirmation.
// Fictional postes and plans.

const line = fixtureItemTable({
  items: [fixturePoste(1, "Réseau eau froide", { expectedUnit: "m" })],
  readings: [fixtureReading(1, "plan-rdc", fixtureAnswer("uncertain", null)), fixtureReading(1, "plan-r1", fixtureAnswer("not_found", null))],
}).page.lines[0]!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("an entry started by the member's own tool", () => {
  it("starts on its plan, its category and its note, all editable, and sends nothing before the confirmation", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<EntryDialog projectId="11111111-1111-4111-8111-111111111111" viewScope={{ kind: "affaire" }}
      values={[{ line, quantity: 20.5, unit: "m" }]} onClose={vi.fn()} onRefused={() => false} onFinished={vi.fn()}
      initial={{ planKey: "plan-r1", category: "documented_calculation", note: "Mesuré à la main sur le plan : 3 tracés, page 1." }} />);
    expect(screen.getByLabelText("Portée de la saisie")).toHaveValue("plan-r1");
    expect(screen.getByLabelText("Source de la quantité")).toHaveValue("documented_calculation");
    const note = screen.getByLabelText("Note (facultative)");
    expect(note).toHaveValue("Mesuré à la main sur le plan : 3 tracés, page 1.");
    fireEvent.change(note, { target: { value: "Relu sur place." } });
    expect(note).toHaveValue("Relu sur place.");
    fireEvent.change(screen.getByLabelText("Portée de la saisie"), { target: { value: "plan-rdc" } });
    expect(screen.getByLabelText("Portée de la saisie")).toHaveValue("plan-rdc");
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeEnabled();
  });

  it("keeps its plan where the whole affaire would be preferred, and prefers the affaire as on main without it", () => {
    const props = { projectId: "11111111-1111-4111-8111-111111111111", viewScope: { kind: "affaire" as const },
      values: [{ line, quantity: 20.5, unit: "m" }], onClose: vi.fn(), onRefused: () => false, onFinished: vi.fn(), preferWholeEntry: true };
    const { unmount } = render(<EntryDialog {...props} initial={{ planKey: "plan-r1", category: "documented_calculation" }} />);
    expect(screen.getByLabelText("Portée de la saisie")).toHaveValue("plan-r1");
    unmount();
    render(<EntryDialog {...props} />);
    expect(screen.getByLabelText("Portée de la saisie")).toHaveValue("affaire");
    expect(screen.getByLabelText("Source de la quantité")).toHaveValue("");
  });

    it("does not choose a plan that cannot receive the entry", () => {
    render(<EntryDialog projectId="11111111-1111-4111-8111-111111111111" viewScope={{ kind: "affaire" }}
      values={[{ line, quantity: 20.5, unit: "m" }]} onClose={vi.fn()} onRefused={() => false} onFinished={vi.fn()}
      initial={{ planKey: "plan-inconnu", category: "documented_calculation" }} />);
    expect(screen.getByLabelText("Portée de la saisie")).toHaveValue("");
  });
});
