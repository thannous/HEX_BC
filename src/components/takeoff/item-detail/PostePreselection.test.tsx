import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HandMeasuresContext, type HandMeasuresContextValue } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { PostePreselection, type PreselectionDecision } from "@/components/takeoff/item-detail/PostePreselection";
import type { ItemDetailLine } from "@/lib/takeoff/item-detail";
import { readLabelBlocks } from "@/lib/takeoff/vectors/labels";

// A fictional sheet of 1000 × 500 points: one run along y = 100, its label printed just above it, another label far away.
const SIZE = { width: 1000, height: 500 };
const at = (x: number, y: number) => ({ x: x / SIZE.width, y: y / SIZE.height });
const texts = [
  { str: "EU - PVC Ø100", x: 100, y: 96, width: 60, height: 3, angle: 0 },
  { str: "EF - Cuivre 20/22", x: 600, y: 400, width: 70, height: 3, angle: 0 },
  { str: "PLAN PLOMBERIE R+1", x: 800, y: 480, width: 90, height: 4, angle: 0 },
];
const printedLabels = vi.fn(async () => ({ status: "read" as const, labels: readLabelBlocks(texts), lines: texts.map(({ str }) => str) }));

const line = (itemId: string, label: string, expectedUnit: string, sectionPath: string[] = ["Plomberie"]) =>
  ({ itemId, label, expectedUnit, sectionPath }) as unknown as ItemDetailLine;
const lines = [
  line("p-ef", "Tube cuivre EF 20/22", "ml"),
  line("p-eu110", "Tube PVC EU Ø110", "ml"),
  line("p-eu100-r2", "Tube PVC EU Ø100", "ml", ["Plomberie", "R+2"]),
  line("p-eu100", "Tube PVC EU Ø100", "ml", ["Plomberie", "R+1"]),
  line("p-eu100-nu", "Canalisation EU Ø100", "ml"),
  line("p-coude", "Coude PVC EU Ø100", "u"),
];

function hand(follow: { polylines: Array<Array<{ x: number; y: number }>>; anchor: { x: number; y: number } } | null) {
  return {
    tool: "follow", page: 2, measure: "length", laid: 0, draft: [],
    frame: { page: 2, size: SIZE, printedLabels },
    follow: { shown: follow ? { kind: "run", polylines: follow.polylines, anchor: follow.anchor, candidates: 1, candidate: 0, axis: null, paths: 0,
      path: 0, reading: false } : null, tappedAt: null },
  } as unknown as HandMeasuresContextValue;
}

function show(value: HandMeasuresContextValue, decision: PreselectionDecision | null = null) {
  const onChoose = vi.fn();
  const onReveal = vi.fn();
  const onClear = vi.fn();
  render(
    <HandMeasuresContext.Provider value={value}>
      <PostePreselection lines={lines} itemId="p-ef" planName="Plomberie" decision={decision} onChoose={onChoose} onClear={onClear}
        onReveal={onReveal} />
    </HandMeasuresContext.Provider>,
  );
  return { onChoose, onReveal, onClear };
}

afterEach(cleanup);

describe("PostePreselection", () => {
  it("puts the postes of the run's label first, ranked with why, the first preselected; the click opens it with the run", async () => {
    // Tapped 6 points off the run (a finger): the run is selected again from its own nearest point.
    const { onChoose, onReveal } = show(hand({ polylines: [[at(50, 100), at(300, 100)]], anchor: at(120, 106) }));
    await screen.findByTestId("poste-preselectionne");
    const group = screen.getByRole("region", { name: "Postes compatibles" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Tube PVC EU Ø100EU Ø100 · PVC · ml · R+1PrésélectionnéO",
      "Canalisation EU Ø100EU Ø100 · ml",
    ]);
    expect(within(group).getByText(/lu près du trait sélectionné/)).toHaveTextContent("« EU - PVC Ø100 »");
    await waitFor(() => expect(onReveal).toHaveBeenCalledTimes(1));
    fireEvent.click(buttons[0]!);
    expect(onChoose).toHaveBeenCalledWith({ itemId: "p-eu100", label: "Tube PVC EU Ø100", reasons: "EU Ø100 · PVC · ml · R+1",
      source: "« EU - PVC Ø100 » près du trait sélectionné, page 2", carry: { page: 2, tool: "follow", anchor: at(120, 100), points: [] } });
  });

  it("chooses the preselected poste with O, never while typing in a field", async () => {
    const { onChoose } = show(hand({ polylines: [[at(50, 100), at(300, 100)]], anchor: at(120, 100) }));
    await screen.findByTestId("poste-preselectionne");
    const field = document.createElement("input");
    document.body.append(field);
    fireEvent.keyDown(field, { key: "o" });
    expect(onChoose).not.toHaveBeenCalled();
    field.remove();
    fireEvent.keyDown(document.body, { key: "o" });
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ itemId: "p-eu100" }));
  });

  it("leaves the list as it is, and says so, when no label is printed beside the run", async () => {
    const { onReveal } = show(hand({ polylines: [[at(50, 250), at(300, 250)]], anchor: at(120, 250) }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(
      "Aucun libellé de réseau ou de diamètre lisible près du trait sélectionné : la liste reste dans son ordre."));
    expect(screen.queryByTestId("poste-preselectionne")).toBeNull();
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("keeps the choice and its source in view on the next poste, until cleared", () => {
    const { onClear } = show(hand(null), { itemId: "p-eu100", label: "Tube PVC EU Ø100", reasons: "EU Ø100 · PVC · ml",
      source: "« EU - PVC Ø100 » près du trait sélectionné, page 2" });
    expect(screen.getByTestId("postes-compatibles-choix")).toHaveTextContent(
      "Choisi : Tube PVC EU Ø100 · EU Ø100 · PVC · ml · d’après « EU - PVC Ø100 » près du trait sélectionné, page 2");
    fireEvent.click(screen.getByRole("button", { name: "Effacer" }));
    expect(onClear).toHaveBeenCalled();
  });
});
