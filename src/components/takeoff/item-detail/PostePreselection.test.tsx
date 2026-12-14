import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HandMeasuresContext, type HandMeasuresContextValue } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { PostePreselection, type PreselectionDecision } from "@/components/takeoff/item-detail/PostePreselection";
import type { ItemDetailLine } from "@/lib/takeoff/item-detail";
import { PRESELECTION_LABEL_BLOCKS } from "@/lib/takeoff/poste-preselection";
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

function show(value: HandMeasuresContextValue, decision: PreselectionDecision | null = null, list: readonly ItemDetailLine[] = lines) {
  const onChoose = vi.fn();
  const onReveal = vi.fn();
  const onClear = vi.fn();
  render(
    <HandMeasuresContext.Provider value={value}>
      <PostePreselection lines={list} itemId="p-ef" planName="Plomberie" decision={decision} onChoose={onChoose} onClear={onClear}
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

  it("carries a run chosen among several by « Trait suivant » from inside it, not from the junction it shares", async () => {
    // Tapped on the junction of two runs, the second one chosen: it runs from (120, 100) up to (120, 40).
    const value = hand({ polylines: [[at(120, 100), at(120, 40)]], anchor: at(120, 100) });
    Object.assign((value as unknown as { follow: { shown: Record<string, unknown> } }).follow.shown, { candidates: 2, candidate: 1 });
    const { onChoose } = show(value);
    fireEvent.click(await screen.findByTestId("poste-preselectionne"));
    // Inside it, the farthest from the junction of its quarter, half and three-quarter points.
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ carry: { page: 2, tool: "follow", anchor: at(120, 55), points: [] } }));
  });

  it("never carries a path between two taps or the runs of one style as a single run: the poste opens without them, and says so", async () => {
    for (const kind of ["path", "style"] as const) {
      const value = hand({ polylines: [[at(50, 100), at(300, 100)], [at(300, 100), at(300, 300)]], anchor: at(120, 100) });
      Object.assign((value as unknown as { follow: { shown: Record<string, unknown> } }).follow.shown, { kind, paths: kind === "path" ? 2 : 0 });
      const { onChoose } = show(value);
      const group = await screen.findByRole("region", { name: "Postes compatibles" });
      expect(within(group).getByText(/ne se reportent pas/)).toHaveTextContent(
        "Un chemin entre deux points ou des traits de même style ne se reportent pas : refaites la sélection dans le poste.");
      fireEvent.click(await screen.findByTestId("poste-preselectionne"));
      expect(onChoose).toHaveBeenCalledWith({ itemId: "p-eu100", label: "Tube PVC EU Ø100", reasons: "EU Ø100 · PVC · ml · R+1",
        source: "« EU - PVC Ø100 » près du trait sélectionné, page 2", carry: null,
        note: "Un chemin entre deux points ou des traits de même style ne se reportent pas : refaites la sélection dans le poste." });
      cleanup();
    }
  });

  it("reads nothing in labels printed over each other: a tap on them says so, a run reads the others", async () => {
    const overlapping = [...texts, { str: "EU - PVC Ø100", x: 400, y: 250, width: 60, height: 3, angle: 0 },
      { str: "EF - Cuivre 20/22", x: 404, y: 250, width: 60, height: 3, angle: 0 }];
    const reader = vi.fn(async () => ({ status: "read" as const, labels: readLabelBlocks(overlapping), lines: overlapping.map(({ str }) => str) }));
    show({ tool: "follow", page: 2, measure: "length", laid: 0, draft: [], frame: { page: 2, size: SIZE, printedLabels: reader },
      follow: { shown: null, tappedAt: at(420, 249) } } as unknown as HandMeasuresContextValue);
    expect(await screen.findByRole("status")).toHaveTextContent("Libellés superposés à cet endroit, illisibles : la liste reste dans son ordre.");
    expect(screen.queryByTestId("poste-preselectionne")).toBeNull();
    cleanup();
    // A run along y = 250 under them: only the legible label far away is out of reach, so nothing ranks.
    show({ tool: "follow", page: 2, measure: "length", laid: 0, draft: [], frame: { page: 2, size: SIZE, printedLabels: reader },
      follow: { shown: { kind: "run", polylines: [[at(380, 252), at(480, 252)]], anchor: at(420, 252), candidates: 1, candidate: 0, axis: null,
        paths: 0, path: 0, reading: false }, tappedAt: null } } as unknown as HandMeasuresContextValue);
    expect(await screen.findByRole("status")).toHaveTextContent("Aucun libellé de réseau ou de diamètre lisible près du trait sélectionné");
  });

  it("chooses the preselected poste with O, never while typing in a field", async () => {
    // The label read is asynchronous. Let React attach the shortcut before sending each key once.
    const { onChoose } = await act(async () => show(hand({ polylines: [[at(50, 100), at(300, 100)]], anchor: at(120, 100) })));
    await screen.findByTestId("poste-preselectionne");
    const field = document.createElement("input");
    document.body.append(field);
    fireEvent.keyDown(field, { key: "o" });
    expect(onChoose).not.toHaveBeenCalled();
    field.remove();
    fireEvent.keyDown(document.body, { key: "o" });
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ itemId: "p-eu100" }));
  });

  it("never gives a size the network of another label: printed over it, on a pipe beside, or at the run's other end", async () => {
    const reading = (printed: typeof texts) => vi.fn(async () => ({ status: "read" as const, labels: readLabelBlocks(printed, PRESELECTION_LABEL_BLOCKS),
      lines: printed.map(({ str }) => str) }));
    const run = { kind: "run", polylines: [[at(50, 100), at(300, 100)]], anchor: at(120, 100), candidates: 1, candidate: 0, axis: null, paths: 0,
      path: 0, reading: false };
    const size = { str: "20/22", x: 100, y: 94, width: 25, height: 3, angle: 0 };
    // « EF » stacked under the size, then on a pipe running beside it, then at the run's other end.
    for (const network of [{ str: "EF", x: 100, y: 97.6 }, { str: "EF", x: 103.75, y: 99.6 }, { str: "EF", x: 270, y: 96 }]) {
      const printedLabels = reading([size, { ...network, width: 10, height: 3, angle: 0 }]);
      show({ tool: "follow", page: 2, measure: "length", laid: 0, draft: [], frame: { page: 2, size: SIZE, printedLabels },
        follow: { shown: run, tappedAt: null } } as unknown as HandMeasuresContextValue);
      expect(await screen.findByRole("status")).toHaveTextContent("Aucun libellé de réseau ou de diamètre lisible près du trait sélectionné");
      expect(screen.queryByTestId("poste-preselectionne")).toBeNull();
      cleanup();
      // A tap on the size: the postes of that size, its network unread, none preselected.
      show({ tool: "follow", page: 2, measure: "length", laid: 0, draft: [], frame: { page: 2, size: SIZE, printedLabels },
        follow: { shown: null, tappedAt: at(105, 93) } } as unknown as HandMeasuresContextValue);
      const group = await screen.findByRole("region", { name: "Postes compatibles" });
      await waitFor(() => expect(within(group).getAllByRole("button")[0]).toHaveTextContent("Tube cuivre EF 20/2220/22 · ml"));
      expect(screen.queryByTestId("poste-preselectionne")).toBeNull();
      cleanup();
    }
  });

  it("preselects nothing without clear evidence: O opens nothing and says to choose in the list", async () => {
    const run = { kind: "run", polylines: [[at(50, 100), at(300, 100)]], anchor: at(120, 100), candidates: 1, candidate: 0, axis: null, paths: 0,
      path: 0, reading: false };
    const showLabel = (str: string, list: ItemDetailLine[]) => {
      const printed = [{ str, x: 100, y: 96, width: 60, height: 3, angle: 0 }];
      const printedLabels = vi.fn(async () => ({ status: "read" as const, labels: readLabelBlocks(printed, PRESELECTION_LABEL_BLOCKS),
        lines: printed.map(({ str: text }) => text) }));
      return show({ tool: "follow", page: 2, measure: "length", laid: 0, draft: [], frame: { page: 2, size: SIZE, printedLabels },
        follow: { shown: run, tappedAt: null } } as unknown as HandMeasuresContextValue, null, list);
    };
    // A supply and its return printed together, in either order of the list: a tie, none preselected.
    const supply = line("p-egd", "Tube acier EG-D DN50", "ml", ["CVC"]);
    const back = line("p-egr", "Tube acier EG-R DN50", "ml", ["CVC"]);
    for (const list of [[supply, back], [back, supply]]) {
      const { onChoose } = await act(async () => showLabel("EG-D / EG-R DN50", list));
      const group = await screen.findByRole("region", { name: "Postes compatibles" });
      await waitFor(() => expect(within(group).getAllByRole("button")).toHaveLength(2));
      expect(screen.queryByTestId("poste-preselectionne")).toBeNull();
      fireEvent.keyDown(document.body, { key: "o" });
      expect(onChoose).not.toHaveBeenCalled();
      expect(screen.getByTestId("postes-compatibles-a-choisir")).toHaveTextContent("Plusieurs postes conviennent : choisissez-en un dans la liste.");
      cleanup();
    }
    // A landscape plan: « 12/14 » beside an edging run proposes the copper tube without preselecting it.
    const { onChoose } = await act(async () => showLabel("12/14", [line("p-bordure", "Bordure béton", "ml", ["Espaces verts"]),
      line("p-cu14", "Tube cuivre EF 12/14", "ml")]));
    const group = await screen.findByRole("region", { name: "Postes compatibles" });
    await waitFor(() => expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual(["Tube cuivre EF 12/1412/14 · ml"]));
    expect(screen.queryByTestId("poste-preselectionne")).toBeNull();
    fireEvent.keyDown(document.body, { key: "o" });
    expect(onChoose).not.toHaveBeenCalled();
    expect(screen.getByTestId("postes-compatibles-a-choisir")).toHaveTextContent("Le plan n'en dit pas assez pour présélectionner");
    fireEvent.click(within(group).getByRole("button"));
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ itemId: "p-cu14" }));
  });

  it("reads two complete labels of pipes running side by side each on its own: a tap on EF preselects EF alone", async () => {
    const side = [{ str: "EF - Cuivre Ø22", x: 100, y: 94, width: 60, height: 3, angle: 0 },
      { str: "ECS - Cuivre Ø22", x: 100, y: 98.5, width: 60, height: 3, angle: 0 }];
    const printedLabels = vi.fn(async () => ({ status: "read" as const, labels: readLabelBlocks(side, PRESELECTION_LABEL_BLOCKS), lines: side.map(({ str }) => str) }));
    show({ tool: "follow", page: 2, measure: "length", laid: 0, draft: [], frame: { page: 2, size: SIZE, printedLabels },
      follow: { shown: null, tappedAt: at(110, 93) } } as unknown as HandMeasuresContextValue, null,
    [line("p-ecs22", "Tube cuivre ECS Ø22", "ml"), line("p-ef22", "Tube cuivre EF Ø22", "ml")]);
    expect(await screen.findByTestId("poste-preselectionne")).toHaveTextContent("Tube cuivre EF Ø22");
    expect(within(screen.getByRole("region", { name: "Postes compatibles" })).getAllByRole("button")).toHaveLength(1);
  });

  it("leaves the list as it is, and says so, when no label is printed beside the run", async () => {
    const { onReveal } = show(hand({ polylines: [[at(50, 250), at(300, 250)]], anchor: at(120, 250) }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(
      "Aucun libellé de réseau ou de diamètre lisible près du trait sélectionné : la liste reste dans son ordre."));
    expect(screen.queryByTestId("poste-preselectionne")).toBeNull();
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("carries the face of a two-face pipe as the member chose it (« Prendre le bord »), not its axis", async () => {
    const value = hand({ polylines: [[at(50, 100), at(300, 100)]], anchor: at(120, 100) });
    const follow = (value as unknown as { follow: { shown: { axis: unknown } } }).follow;
    follow.shown.axis = { taken: false, widthPt: 4 };
    const { onChoose } = show(value);
    fireEvent.click(await screen.findByTestId("poste-preselectionne"));
    expect(onChoose).toHaveBeenCalledWith(expect.objectContaining({ carry: expect.objectContaining({ tool: "follow", useAxis: false }) }));
  });

  it("ranks again when the list is read again with the same postes but another unit, designation or section", async () => {
    const value = hand({ polylines: [[at(50, 100), at(300, 100)]], anchor: at(120, 100) });
    const view = (list: readonly ItemDetailLine[]) => (
      <HandMeasuresContext.Provider value={value}>
        <PostePreselection lines={list} itemId="p-ef" planName="Plomberie" decision={null} onChoose={vi.fn()} onClear={vi.fn()} />
      </HandMeasuresContext.Provider>
    );
    const { rerender } = render(view(lines));
    expect(await screen.findByTestId("poste-preselectionne")).toHaveTextContent("Tube PVC EU Ø100");
    // The same ids: « p-eu100 » is now counted in units, « p-eu100-nu » a PVC tube.
    rerender(view(lines.map((entry) => entry.itemId === "p-eu100" ? line("p-eu100", "Tube PVC EU Ø100", "u", ["Plomberie", "R+1"])
      : entry.itemId === "p-eu100-nu" ? line("p-eu100-nu", "Tube PVC EU Ø100 neuf", "ml") : entry)));
    await waitFor(() => expect(screen.getByTestId("poste-preselectionne")).toHaveTextContent("Tube PVC EU Ø100 neuf"));
    expect(within(screen.getByRole("region", { name: "Postes compatibles" })).queryByText("EU Ø100 · PVC · ml · R+1")).toBeNull();
  });

  it("says why a tap on a page without readable text ranks nothing, and stays silent on an empty spot of a page read", async () => {
    const tapped = (reader: () => Promise<unknown>) => ({
      tool: "follow", page: 2, measure: "length", laid: 0, draft: [],
      frame: { page: 2, size: SIZE, printedLabels: reader },
      follow: { shown: null, tappedAt: at(400, 250) },
    }) as unknown as HandMeasuresContextValue;
    show(tapped(async () => ({ status: "none", reason: "no_text" })));
    expect(await screen.findByRole("status")).toHaveTextContent("Aucun texte lisible sur cette page : la liste reste dans son ordre.");
    cleanup();
    show(tapped(async () => { throw new Error("pdf"); }));
    expect(await screen.findByRole("status")).toHaveTextContent("Libellés du plan non lus : la liste reste dans son ordre.");
    cleanup();
    const read = vi.fn(printedLabels);
    show(tapped(read));
    await waitFor(() => expect(read).toHaveBeenCalled());
    await read.mock.results[0]!.value;
    await waitFor(() => expect(screen.queryByTestId("postes-compatibles")).toBeNull());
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
