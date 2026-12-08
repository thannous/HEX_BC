import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

// The hand measures by mouse, pen and finger, and the selection tools on a vector plan: the stroke-selection index
// wired into « Suivre un trait » (the next run, the way between two taps, every run of a pen, a two-face pipe's axis),
// what the tip is caught on, the end of a stroke on its last point, the undo of the last point, a tracé chosen on the
// plan, the scale first, and the entry into the tool. Fictional strokes on a page of 1000 × 500 points at 1/50.

import { HandMeasuresStart } from "@/components/takeoff/hand-measures/HandMeasuresStart";
import { PALM_CONTACT_PX } from "@/lib/takeoff/plan-pointer-arbitration";
import { strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";

import {
  ITEM, OTHER_ITEM, SIZE, at, card, double, frame, mount, openPanel, page, pointerEvent, setUpHandMeasuresTests, tap, trace,
} from "./HandMeasures.test-utils";

setUpHandMeasuresTests();

// A main (100,100)→(400,100)→(400,300) with a branch up from (250,100) to (250,30), and a separate run (600,60)→(900,60),
// all in one blue pen; a grey line 4 points under the main's first stretch; a red pipe drawn by its two faces 6 points
// apart from x 500 to 900; a green ladder of two posts and three rails.
const MAIN: Pt[] = [[100, 100], [400, 100], [400, 300]];
function network(): DrawnStrokes {
  return { ...strokesOf(
    { lines: [MAIN, [[250, 100], [250, 30]], [[600, 60], [900, 60]]] },
    { lines: [[[100, 104], [240, 104]]], style: { color: "#8c8c8c", width: 2.5 } },
    { lines: [[[500, 400], [900, 400]], [[500, 406], [900, 406]]], style: { color: "#d93a2b" } },
    { lines: [[[600, 150], [600, 300]], [[900, 150], [900, 300]], [[600, 150], [900, 150]], [[600, 220], [900, 220]], [[600, 270], [900, 270]]],
      style: { color: "#1f8a3c" } },
  ), pageSize: SIZE };
}
const networkFrame = () => frame({}, { status: "read", strokes: network() });
const toolbar = () => within(screen.getByRole("toolbar", { name: "Outils du plan" }));
const surface = () => screen.getByTestId("mesures-main-surface");

async function startTool(name: "Tracer une longueur" | "Suivre un trait du plan") {
  fireEvent.click(await toolbar().findByRole("button", { name }));
}

describe("each device", () => {
  it("lets a pen press, slide to aim and lay its point where it lifts, the frame not panning under it", async () => {
    mount(double({ pages: [page()] }).client);
    await startTool("Tracer une longueur");
    pointerEvent(surface(), "pointerdown", { pointerId: 2, pointerType: "pen", clientX: 100, clientY: 200 });
    pointerEvent(surface(), "pointermove", { pointerId: 2, pointerType: "pen", clientX: 160, clientY: 200 });
    // While it aims, the point is not laid.
    expect(card()).not.toHaveTextContent("1 point");
    pointerEvent(surface(), "pointerup", { pointerId: 2, pointerType: "pen", clientX: 300, clientY: 200 });
    expect(card()).toHaveTextContent("1 point");
    pointerEvent(surface(), "pointerdown", { pointerId: 2, pointerType: "pen", clientX: 500, clientY: 200 });
    pointerEvent(surface(), "pointerup", { pointerId: 2, pointerType: "pen", clientX: 500, clientY: 200 });
    // 200 points from the lift to the next point: 3,53 m.
    expect(card()).toHaveTextContent("2 points · 3,53 m");
  });

  it("previews under a hovering pen", async () => {
    mount(double({ pages: [page()] }).client);
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    pointerEvent(surface(), "pointermove", { pointerId: 2, pointerType: "pen", clientX: 250, clientY: 102, buttons: 0 });
    expect(await within(screen.getByTestId("mesures-main-calque")).findByText("8,82 m")).toBeInTheDocument();
  });

  it("lays a finger's tap until a pen is seen, then lets fingers only navigate", async () => {
    mount(double({ pages: [page()] }).client);
    await startTool("Tracer une longueur");
    tap(100, 200, "touch");
    expect(card()).toHaveTextContent("1 point");
    // The pen hovers once: from now on a finger lays nothing.
    pointerEvent(surface(), "pointermove", { pointerId: 2, pointerType: "pen", clientX: 700, clientY: 200, buttons: 0 });
    tap(300, 200, "touch");
    expect(card()).toHaveTextContent("1 point");
  });

  it("ignores a palm beside the pen and a pinch of two fingers", async () => {
    mount(double({ pages: [page()] }).client);
    await startTool("Tracer une longueur");
    // Two fingers: a pinch, no point.
    pointerEvent(surface(), "pointerdown", { pointerId: 20, pointerType: "touch", clientX: 100, clientY: 200 });
    pointerEvent(surface(), "pointerdown", { pointerId: 21, pointerType: "touch", clientX: 300, clientY: 200 });
    pointerEvent(surface(), "pointerup", { pointerId: 21, pointerType: "touch", clientX: 300, clientY: 200 });
    pointerEvent(surface(), "pointerup", { pointerId: 20, pointerType: "touch", clientX: 100, clientY: 200 });
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    // The pen down, the palm lands wide beside it: only the pen's point is laid.
    pointerEvent(surface(), "pointerdown", { pointerId: 2, pointerType: "pen", clientX: 100, clientY: 200 });
    pointerEvent(surface(), "pointerdown", { pointerId: 30, pointerType: "touch", clientX: 160, clientY: 260, width: PALM_CONTACT_PX + 10 });
    pointerEvent(surface(), "pointerup", { pointerId: 30, pointerType: "touch", clientX: 170, clientY: 270 });
    pointerEvent(surface(), "pointerup", { pointerId: 2, pointerType: "pen", clientX: 100, clientY: 200 });
    expect(card()).toHaveTextContent("1 point");
  });
});

describe("laying and taking back points", () => {
  it("says what the tip is caught on: an end, a junction, a turn, the stroke", async () => {
    mount(double({ pages: [page()] }).client, { frame: networkFrame() });
    await startTool("Tracer une longueur");
    await waitFor(() => expect(card()).not.toHaveTextContent("Lecture des traits"));
    const hover = async (x: number, y: number, kind: string, words: string) => {
      fireEvent.pointerMove(surface(), { clientX: x, clientY: y, pointerType: "mouse", buttons: 0 });
      await waitFor(() => expect(screen.getByTestId("mesures-main-accroche")).toHaveAttribute("data-kind", kind));
      expect(card()).toHaveTextContent(words);
    };
    await hover(102, 98, "end", "Accroché à une extrémité");
    await hover(252, 98, "junction", "Accroché à un embranchement");
    await hover(398, 102, "turn", "Accroché à un angle");
    await hover(400, 200, "on-stroke", "Accroché au trait");
  });

  it("ends the stroke on a tap of its last point, which lays nothing on a single point", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    await startTool("Tracer une longueur");
    tap(100, 200, "touch");
    tap(104, 203, "touch");
    expect(card()).toHaveTextContent("1 point");
    tap(300, 200, "touch");
    tap(305, 196, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(100, 200), at(300, 200)] });
  });

  it("takes the last point back by Ctrl or ⌘ + Z and by « Annuler le dernier point »", async () => {
    mount(double({ pages: [page()] }).client);
    await startTool("Tracer une longueur");
    tap(100, 200);
    tap(300, 200);
    tap(300, 400);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(card()).toHaveTextContent("2 points");
    fireEvent.keyDown(surface(), { key: "z", metaKey: true });
    expect(card()).toHaveTextContent("1 point");
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler le dernier point" }));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
  });
});

describe("a tracé chosen on the plan", () => {
  it("is selected by a tap on it, « Retirer » at hand, the removal asked first", async () => {
    const { state, client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    const line = await screen.findByTestId("mesures-main-cible");
    fireEvent.click(line);
    const chosen = screen.getByRole("group", { name: "Tracé 1 sélectionné" });
    expect(chosen).toHaveTextContent("3,53 m · à la main");
    fireEvent.click(within(chosen).getByRole("button", { name: "Retirer" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "remove", id: trace(1, []).id }]);
  });
});

describe("following the drawing", () => {
  it("steps to the next run under the tap, by « Trait suivant » or Tab", async () => {
    mount(double({ pages: [page()] }).client, { frame: networkFrame() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour le sélectionner."));
    tap(200, 102);
    expect(card()).toHaveTextContent("(1 sur 2 sous ce point)");
    fireEvent.click(within(card()).getByRole("button", { name: "Trait suivant" }));
    expect(card()).toHaveTextContent("(2 sur 2 sous ce point)");
    fireEvent.keyDown(surface(), { key: "Tab" });
    expect(card()).toHaveTextContent("(1 sur 2 sous ce point)");
  });

  it("takes the way between two taps along the network, and steps through the other ways", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: networkFrame() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(175, 97);
    tap(402, 250, "touch");
    // 225 + 150 points: 6,61 m.
    expect(card()).toHaveTextContent("Chemin entre les deux points · 6,61 m");
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce chemin" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const taken = state.commands[0].gestures[0] as { points: Array<{ x: number; y: number }> };
    expect(taken.points.map(({ x, y }) => [Math.round(x * SIZE.width), Math.round(y * SIZE.height)])).toEqual([[175, 100], [400, 100], [400, 250]]);
    // Round a ladder, three ways from post to post.
    // (A tap on the run already selected takes it: the second tap is on the other post's own run.)
    tap(602, 250);
    tap(898, 250);
    expect(card()).toHaveTextContent("(1 sur 3)");
    fireEvent.click(within(card()).getByRole("button", { name: "Autre chemin" }));
    expect(card()).toHaveTextContent("(2 sur 3)");
  });

  it("keeps a tap made while the page's strokes are read, says so, and selects under it once they are", async () => {
    let release: (() => void) | null = null;
    const held = frame({ drawnStrokes: () => new Promise((resolve) => {
      release = () => resolve({ status: "read", strokes: network() });
    }) });
    mount(double({ pages: [page()] }).client, { frame: held });
    await startTool("Suivre un trait du plan");
    expect(await within(card()).findByText("Lecture des traits du plan…")).toBeInTheDocument();
    tap(700, 403, "pen");
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("votre pointage sera pris dès qu’elle se termine");
    await waitFor(() => expect(release).not.toBeNull());
    release!();
    expect(await within(card()).findByText(/^Axe d’un tuyau à deux bords · 7,06 m/)).toBeInTheDocument();
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
  });

  it("answers a tap made while a command is saved, never dropping it without a word", async () => {
    const { state, client } = double({ pages: [page()] });
    let answer: (() => void) | null = null;
    state.answer = (command) => new Promise((resolve) => {
      answer = () => resolve({ outcome: "applied", revision: command.seen_revision + 1 });
    });
    mount(client, { frame: networkFrame() });
    await startTool("Tracer une longueur");
    tap(120, 200);
    tap(300, 200);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    tap(500, 250);
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Une modification est en cours d’enregistrement");
    answer!();
    await waitFor(() => expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point"));
  });

  it("takes a two-face pipe's axis by default, its face on demand, and says which", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: networkFrame() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(700, 403);
    expect(card()).toHaveTextContent("Axe d’un tuyau à deux bords · 7,06 m");
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre le bord" }));
    expect(card()).toHaveTextContent("Trait sélectionné");
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre l’axe" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const taken = state.commands[0].gestures[0] as { points: Array<{ x: number; y: number }> };
    expect(taken.points.every(({ y }) => Math.abs(y * SIZE.height - 403) < 0.01)).toBe(true);
  });

  it("takes every run of a pen as tracés of their own, their count and total said first, one « Annuler » for all", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: networkFrame() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(700, 62);
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    // 150 + 350 + 70 + 300 points of the blue pen: 15,35 m.
    expect(await within(card()).findByText(/^4 traits de ce style · 15,35 m/)).toBeInTheDocument();
    expect(state.commands).toEqual([]);
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre les 4 traits" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures.map((gesture) => gesture.type)).toEqual(["add", "add", "add", "add"]);
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("4 parcours ajoutés · 15,35 m");
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures.map((gesture) => gesture.type)).toEqual(["remove", "remove", "remove", "remove"]);
  });
});

describe("the scale first", () => {
  it("leads a tool asked on a page without a usable scale to posing it, the member free to decline", async () => {
    mount(double({ pages: [page({ scale: null })] }).client);
    await startTool("Tracer une longueur");
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.");
    expect(toolbar().getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer sans échelle" }));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    // Declined on this page: asked again, the tool starts at once.
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une longueur" }));
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
  });

  it("goes on with the tool asked once the scale is posed", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    mount(client);
    await startTool("Tracer une longueur");
    tap(100, 400);
    tap(300, 400);
    fireEvent.change(await screen.findByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point"));
    expect(toolbar().getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
  });

  it("offers to pose the scale first on a page whose own scale is not known yet", async () => {
    mount(double().client);
    await startTool("Tracer une longueur");
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    fireEvent.click(within(card()).getByRole("button", { name: "Poser l’échelle d’abord" }));
    expect(card()).toHaveTextContent("Pointez les deux extrémités d’une cote imprimée sur le plan.");
  });
});

describe("the way in", () => {
  it("names the two gestures in a poste's panel, and in the measures' panel of an empty page once it is open, said once", async () => {
    mount(double({ pages: [page({ traces: [trace(9, [at(100, 200), at(300, 200)], { itemId: OTHER_ITEM })] })] }).client,
      { children: <section aria-label="Poste"><HandMeasuresStart besidePanel /></section> });
    const poste = await screen.findByRole("region", { name: "Mesurer à la main" });
    expect(within(poste).getByText(/^Touchez le plan point par point/)).toBeInTheDocument();
    await openPanel();
    // The panel says it now: the poste's copy gives way.
    const ways = screen.getAllByRole("region", { name: "Mesurer à la main" });
    expect(ways).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Poste" })).queryByRole("region", { name: "Mesurer à la main" })).not.toBeInTheDocument();
    fireEvent.click(within(ways[0]!).getByRole("button", { name: "Suivre un trait du plan" }));
    expect(toolbar().getByRole("button", { name: "Suivre un trait du plan" })).toHaveAttribute("aria-pressed", "true");
    void ITEM;
  });

  it("is worded in the toolbar where it fits, one set apart from the zoom", async () => {
    mount(double({ pages: [page()] }).client);
    const set = await screen.findByRole("group", { name: "Mesure à la main" });
    expect(within(set).getByRole("button", { name: "Tracer une longueur" })).toHaveTextContent("Tracer");
    expect(within(set).getByRole("button", { name: "Suivre un trait du plan" })).toHaveTextContent("Suivre un trait");
    expect(within(set).getByRole("button", { name: "Mesures à la main" })).toHaveTextContent("Mesures");
    void render;
  });
});
