import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useHandMeasures } from "./handMeasuresContext";

// The hand measures by mouse, pen and finger, and the selection tools on a vector plan: the stroke-selection index
// wired into « Suivre un trait » (the next run, the way between two taps, every run of a pen, a two-face pipe's axis),
// what the tip is caught on, the end of a stroke on its last point, the undo of the last point, a tracé chosen on the
// plan, the scale first, and the entry into the tool. Fictional strokes on a page of 1000 × 500 points at 1/50.

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { PALM_CONTACT_PX } from "@/lib/takeoff/plan-pointer-arbitration";
import { strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";

import {
  ITEM, OTHER_ITEM, PLAN, SIZE, at, card, double, frame, mount, openPanel, page, pointerEvent, setUpHandMeasuresTests, tap, target, trace,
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
  it("updates the pen's preview without redrawing the poste's other readers until the point is laid", async () => {
    const read = vi.fn();
    function Reader() {
      read(useHandMeasures()?.laid);
      return null;
    }
    mount(double({ pages: [page()] }).client, { children: <Reader /> });
    await startTool("Tracer une longueur");
    tap(100, 200, "pen");
    const pen = { pointerId: 42, pointerType: "pen", clientY: 200 };
    pointerEvent(surface(), "pointerdown", { ...pen, clientX: 120 });
    await waitFor(() => expect(card()).not.toHaveTextContent("Lecture des traits"));
    read.mockClear();
    for (let x = 130; x <= 300; x += 10) pointerEvent(surface(), "pointermove", { ...pen, clientX: x });
    expect(card()).toHaveTextContent("1 point · 3,53 m");
    expect(read).not.toHaveBeenCalled();
    pointerEvent(surface(), "pointerup", { ...pen, clientX: 300 });
    expect(read).toHaveBeenLastCalledWith(2);
  });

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

  it("lays nothing when the system cancels a pen's press (a palm, a gesture of the system): the stroke goes on as it was", async () => {
    mount(double({ pages: [page()] }).client);
    await startTool("Tracer une longueur");
    pointerEvent(surface(), "pointerdown", { pointerId: 2, pointerType: "pen", clientX: 100, clientY: 200 });
    pointerEvent(surface(), "pointerup", { pointerId: 2, pointerType: "pen", clientX: 100, clientY: 200 });
    expect(card()).toHaveTextContent("1 point");
    pointerEvent(surface(), "pointerdown", { pointerId: 3, pointerType: "pen", clientX: 300, clientY: 200 });
    pointerEvent(surface(), "pointermove", { pointerId: 3, pointerType: "pen", clientX: 320, clientY: 200 });
    pointerEvent(surface(), "pointercancel", { pointerId: 3, pointerType: "pen", clientX: 320, clientY: 200, buttons: 0 });
    pointerEvent(surface(), "pointerup", { pointerId: 3, pointerType: "pen", clientX: 320, clientY: 200 });
    expect(card()).toHaveTextContent("1 point");
    expect(card()).not.toHaveTextContent("2 points");
    pointerEvent(surface(), "pointerdown", { pointerId: 4, pointerType: "pen", clientX: 500, clientY: 200 });
    pointerEvent(surface(), "pointerup", { pointerId: 4, pointerType: "pen", clientX: 500, clientY: 200 });
    expect(card()).toHaveTextContent("2 points · 7,06 m");
  });

  it("drops the mouse preview if the pointer leaves before the next frame", async () => {
    mount(double({ pages: [page()] }).client);
    await startTool("Tracer une longueur");
    await waitFor(() => expect(card()).not.toHaveTextContent("Lecture des traits"));
    fireEvent.pointerMove(surface(), { clientX: 100, clientY: 100, pointerType: "mouse", buttons: 0 });
    fireEvent.pointerOut(surface(), { pointerType: "mouse", relatedTarget: document.body });
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(screen.queryByTestId("mesures-main-accroche")).not.toBeInTheDocument();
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
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    tap(300, 200, "touch");
    expect(card()).toHaveTextContent("1 point");
    // The first finger tap that lays nothing says why, once.
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Le stylet est en service : le doigt déplace le plan");
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Fermer" }));
    tap(320, 200, "touch");
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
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

  it.each([
    ["the page turns", "page"],
    ["the poste changes", "poste"],
    ["the tool is left", "tool"],
  ] as const)("drops the tap kept during the read when %s before it ends: nothing is selected", async (_, change) => {
    let release: (() => void) | null = null;
    const held = frame({ drawnStrokes: () => new Promise((resolve) => {
      release = () => resolve({ status: "read", strokes: network() });
    }) });
    const { update } = mount(double({ pages: [page(), page({ page: 2 })] }).client, { frame: held });
    await startTool("Suivre un trait du plan");
    expect(await within(card()).findByText("Lecture des traits du plan…")).toBeInTheDocument();
    // A point on a printed run of both pages: taken on the page turned to, it would select there.
    tap(250, 100, "pen");
    if (change === "page") update({ page: 2, frame: frame({ page: 2 }) });
    else if (change === "poste") update({ target: { ...target, itemId: OTHER_ITEM } });
    else fireEvent.click(toolbar().getByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(release).not.toBeNull());
    release!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryAllByTestId("mesures-main-selection")).toHaveLength(0);
    expect(screen.queryByText(/^Trait sélectionné/)).not.toBeInTheDocument();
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
    // Every run of a face's pen, from the axis, would count the pipe twice: not offered there.
    expect(within(card()).queryByRole("button", { name: "Tous les traits de ce style" })).not.toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre le bord" }));
    expect(card()).toHaveTextContent("Trait sélectionné");
    expect(within(card()).getByRole("button", { name: "Tous les traits de ce style" })).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre l’axe" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const taken = state.commands[0].gestures[0] as { points: Array<{ x: number; y: number }> };
    expect(taken.points.every(({ y }) => Math.abs(y * SIZE.height - 403) < 0.01)).toBe(true);
  });

  it("shows a legend sample outside the total from either starting point and allows undo before saving", async () => {
    const { state, client } = double({ pages: [page()] });
    const m = 1000 * 72 / 25.4 / 50;
    const strokes = { ...strokesOf({ lines: [
      [[62, 57], [100, 57]], [[340 - 4*m, 226], [340, 226]], [[340, 226], [340, 226 - 2*m]],
      [[340, 226], [340 + 2.4*m, 226 + 1.8*m]],
    ] }), pageSize: SIZE };
    const plan = frame({ printedLabels: async () => ({ status: "read", labels: [], lines: ["LÉGENDE"],
      texts: [{ str: "LÉGENDE", x: 38, y: 33, height: 8, width: 40, angle: 0 }] }) }, { status: "read", strokes });
    mount(client, { frame: plan });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    const action = (name: string) => within(card()).getByRole("button", { name });
    tap(77, 57);
    expect(action("Prendre ce parcours")).toBeDisabled();
    tap(77, 57);
    expect(state.commands).toEqual([]);
    for (const [x, y] of [[77, 57], [220, 226], [340, 150], [408, 277]]) {
      tap(x, y);
      fireEvent.click(action("Tous les traits de ce style"));
      await waitFor(() => expect(card()).toHaveTextContent("3 traits de ce style · 9,00 m"));
      expect(card()).toHaveTextContent("Légende · 0,67 m · Hors total");
      expect(screen.getByTestId("mesures-main-exclu")).toBeInTheDocument();
      fireEvent.click(action("Voir"));
      expect(plan.centre).toHaveBeenCalled();
      fireEvent.click(action("Réintégrer"));
      expect(card()).toHaveTextContent("4 traits de ce style · 9,67 m");
      fireEvent.click(action("Exclure"));
      expect(action("Prendre les 3 traits")).toBeEnabled();
    }
    fireEvent.click(action("Prendre les 3 traits"));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toHaveLength(3);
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

describe("a run already measured", () => {
  it("is not taken again by every run of its pen once a path across it was taken", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: networkFrame() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    // The way from one end of the main to the other, across its two runs either side of the branch.
    tap(100, 100);
    tap(400, 300);
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce chemin" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Parcours ajouté"));
    tap(250, 40);
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    fireEvent.click(await within(card()).findByRole("button", { name: "Prendre les 4 traits" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toHaveLength(2);
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent(/^2 parcours ajoutés · .* · 2 déjà mesurés, non repris/);
  });
});

describe("while a command is saved", () => {
  const held = () => {
    const made = double({ pages: [page({ traces: [trace(1, [at(100, 400), at(300, 400)]), trace(2, [at(500, 400), at(700, 400)])] })] });
    const answers: Array<() => void> = [];
    made.state.answer = (command) => new Promise((resolve) => answers.push(() => resolve(made.apply(command))));
    return { ...made, answers };
  };

  it("keeps the stroke being saved as sent: Backspace, Ctrl + Z and Escape are said, not done", async () => {
    const { state, client, answers } = held();
    mount(client);
    await startTool("Tracer une longueur");
    tap(120, 200);
    tap(300, 200);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    for (const key of [{ key: "Backspace" }, { key: "z", ctrlKey: true }, { key: "Escape" }]) {
      fireEvent.keyDown(surface(), key);
      expect(card()).toHaveTextContent("2 points");
      expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Une modification est en cours d’enregistrement");
    }
    answers[0]!();
    await waitFor(() => expect(state.pages[0].traces).toHaveLength(3));
    expect(state.commands).toHaveLength(1);
  });

  it("says « Retirer » on a tracé of the plan cannot be done yet, rather than dropping it", async () => {
    const { state, client, answers } = held();
    mount(client);
    const [first, second] = await screen.findAllByTestId("mesures-main-cible");
    fireEvent.click(first!);
    fireEvent.click(within(screen.getByRole("group", { name: "Tracé 1 sélectionné" })).getByRole("button", { name: "Retirer" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    fireEvent.click(second!);
    fireEvent.click(within(screen.getByRole("group", { name: "Tracé 2 sélectionné" })).getByRole("button", { name: "Retirer" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 2" })).getByRole("button", { name: "Retirer le tracé" }));
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("Une modification est en cours d’enregistrement");
    answers[0]!();
    await waitFor(() => expect(state.pages[0].traces).toHaveLength(1));
    expect(state.commands).toHaveLength(1);
  });
});

describe("a read that fails with a tool on", () => {
  it("leaves no tool that looks on and lays nothing: once read again, the tool turned on lays its point", async () => {
    const { client } = double({ pages: [page()] });
    mount(client);
    await openPanel();
    await startTool("Tracer une longueur");
    tap(120, 200);
    tap(300, 200);
    (client.read as unknown as { mockRejectedValueOnce: (error: Error) => void }).mockRejectedValueOnce(new Error("réseau"));
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    const retry = await within(screen.getByTestId("mesures-main-panneau")).findByRole("button", { name: "Réessayer" });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    // The tool went off with the failed read: nothing pressed that would take no tap.
    expect(toolbar().getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false");
    await startTool("Tracer une longueur");
    tap(120, 300);
    expect(card()).toHaveTextContent("1 point");
  });
});

describe("a take that stops early", () => {
  // Sixty short runs of one pen, 50 points of paper each (0,88 m at 1/50), apart from one another.
  const many = () => frame({}, { status: "read", strokes: { ...strokesOf({ lines: Array.from({ length: 60 }, (_, index): Pt[] =>
    [[100 + (index % 10) * 80, 40 + Math.floor(index / 10) * 70], [150 + (index % 10) * 80, 40 + Math.floor(index / 10) * 70]]) }),
  pageSize: SIZE } });

  it("never reads as a success: taken out of how many, why it stopped, the rest not measured and still selected", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      if (state.commands.length > 1) throw new TakeoffApiError("Cette page porte déjà le nombre maximal de tracés.", 400, null, "TAKEOFF_TRACES_LIMIT_EXCEEDED");
      return apply(command);
    };
    mount(client, { frame: many() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(120, 40);
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    expect(await within(card()).findByText(/^60 traits de ce style/)).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre les 60 traits" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    const notice = await screen.findByTestId("mesures-main-avis");
    await waitFor(() => expect(notice).toHaveTextContent(
      "Prise arrêtée : 50 parcours pris sur 60 · 44,10 m ; le reste n’est pas mesuré. Cette page porte déjà le nombre maximal de tracés."));
    expect(notice).not.toHaveTextContent("parcours ajoutés");
    // The ten not taken stay selected, ready to be seen (and taken once the page has room).
    expect(card()).toHaveTextContent(/^10 traits de ce style/);
    expect(screen.getAllByTestId("mesures-main-selection")).toHaveLength(10);
    expect(state.pages[0].traces).toHaveLength(50);
  });

  it("says on the card, before the take, that the page cannot hold the whole selection", async () => {
    const full = Array.from({ length: 280 }, (_, index) => trace(1000 + index, [at(10, 480), at(12, 480)], { itemId: OTHER_ITEM }));
    mount(double({ pages: [page({ traces: full })] }).client, { frame: many() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(120, 40);
    expect(screen.queryByTestId("mesures-main-place")).not.toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    expect(await within(card()).findByText(/^60 traits de ce style/)).toBeInTheDocument();
    expect(screen.getByTestId("mesures-main-place")).toHaveTextContent("Cette page n’a plus la place pour toute cette sélection");
  });
});

describe("a take whose page is turned before it ends", () => {
  it("reads the plan again: the poste's total on the plan counts what it wrote", async () => {
    const { state, client, apply } = double({ pages: [page(), page({ page: 2 })] });
    const answers: Array<() => void> = [];
    state.answer = (command) => new Promise((resolve) => answers.push(() => resolve(apply(command))));
    const { update } = mount(client, { frame: networkFrame() });
    await openPanel();
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(700, 62);
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    update({ page: 2, frame: frame({ page: 2 }) });
    const reads = state.reads;
    answers[0]!();
    await waitFor(() => expect(state.reads).toBe(reads + 1));
    // 300 points of paper at 1/50, written on page 1: the total of the plan, shown from page 2, carries it.
    await waitFor(() => expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("5,29m1 tracé compté"));
    // What belongs to page 1 is not said on page 2.
    expect(screen.queryByText(/Parcours ajouté/)).not.toBeInTheDocument();
  });
});

describe("every run of a pen, while it is read", () => {
  it("ends when the estimator chooses another run: the newer choice stays, and « Prendre » takes it", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: networkFrame() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(700, 62);
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    // The answer of the reading is not in yet: a tap on the branch chooses it meanwhile.
    expect(card()).toHaveTextContent("Lecture des traits de ce style…");
    tap(250, 40);
    expect(card()).toHaveTextContent("Trait sélectionné · 1,23 m");
    // The reading's answer, settled: whatever it brings is applied by now.
    await act(async () => {});
    expect(card()).toHaveTextContent("Trait sélectionné · 1,23 m");
    expect(screen.getAllByTestId("mesures-main-selection")).toHaveLength(1);
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const taken = state.commands[0].gestures as Array<{ points: Array<{ x: number; y: number }> }>;
    expect(taken).toHaveLength(1);
    expect(taken[0]!.points.map(({ x, y }) => [Math.round(x * SIZE.width), Math.round(y * SIZE.height)]).sort())
      .toEqual([[250, 100], [250, 30]].sort());
  });
});

describe("a take retried after a lost answer", () => {
  const lost = () => new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
  // A hundred and twenty short runs of one pen, 50 points of paper each (0,88 m at 1/50), apart from one another.
  const many = () => frame({}, { status: "read", strokes: { ...strokesOf({ lines: Array.from({ length: 120 }, (_, index): Pt[] =>
    [[100 + (index % 10) * 80, 40 + Math.floor(index / 10) * 38], [150 + (index % 10) * 80, 40 + Math.floor(index / 10) * 38]]) }),
  pageSize: SIZE } });
  const notice = () => screen.getByTestId("mesures-main-avis");

  it("ends as a take that went through: totals read again, what was added said with « Annuler », the run let go", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      if (state.commands.length === 1) throw lost();
      return apply(command);
    };
    mount(client, { frame: networkFrame() });
    await openPanel();
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(700, 62);
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez."));
    expect(screen.getAllByTestId("mesures-main-selection")).toHaveLength(1);
    fireEvent.click(within(notice()).getByRole("button", { name: "Réessayer" }));
    // 300 points of paper at 1/50.
    await waitFor(() => expect(notice()).toHaveTextContent("Parcours ajouté · 5,29 m"));
    expect(state.commands[1]).toEqual(state.commands[0]);
    expect(screen.queryAllByTestId("mesures-main-selection")).toHaveLength(0);
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("5,29m1 tracé compté");
    fireEvent.click(within(notice()).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.commands).toHaveLength(3));
    expect(state.commands[2].gestures).toEqual([{ type: "remove", id: (state.commands[0].gestures[0] as { id: string }).id }]);
  });

  it("leaves selected what the estimator chose meanwhile", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      if (state.commands.length === 1) throw lost();
      return apply(command);
    };
    mount(client, { frame: networkFrame() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(700, 62);
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(within(notice()).getByRole("button", { name: "Réessayer" })).toBeInTheDocument());
    // Every run of its pen, the run whose take was lost among them.
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    expect(await within(card()).findByText(/^4 traits de ce style/)).toBeInTheDocument();
    fireEvent.click(within(notice()).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Parcours ajouté · 5,29 m"));
    // The run written leaves the selection; the other three stay, not measured.
    expect(card()).toHaveTextContent(/^3 traits de ce style · 10,05 m/);
    expect(screen.getAllByTestId("mesures-main-selection")).toHaveLength(3);
  });

  it("says, once the lost batch is written, how many were taken out of how many, the batches never sent still selected", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    let failures = 1;
    state.answer = async (command) => {
      if (state.commands.length === 2 && failures-- > 0) throw lost();
      return apply(command);
    };
    mount(client, { frame: many() });
    await openPanel();
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(120, 40);
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    fireEvent.click(await within(card()).findByRole("button", { name: "Prendre les 120 traits" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Prise arrêtée : 50 parcours pris sur 120 · 44,10 m ; le reste n’est pas mesuré. "
      + "Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez."));
    expect(screen.getAllByTestId("mesures-main-selection")).toHaveLength(70);
    fireEvent.click(within(notice()).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Prise arrêtée : 100 parcours pris sur 120 · 88,19 m ; le reste n’est pas mesuré."));
    expect(notice()).not.toHaveTextContent("réessayez");
    expect(within(notice()).queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    expect(state.commands).toHaveLength(3);
    expect(state.pages[0].traces).toHaveLength(100);
    // The twenty never sent stay selected, ready to be taken; the total is read again.
    expect(card()).toHaveTextContent(/^20 traits de ce style/);
    expect(screen.getAllByTestId("mesures-main-selection")).toHaveLength(20);
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("88,19m100 tracés comptés");
    // « Annuler » takes back all the take wrote, the first batch with the one retried.
    fireEvent.click(within(notice()).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.pages[0].traces).toHaveLength(0));
  });
});

describe("undoing a take across several batches", () => {
  const notice = () => within(screen.getByTestId("mesures-main-avis"));
  const undo = () => fireEvent.click(notice().getByRole("button", { name: "Annuler" }));
  const retry = () => fireEvent.click(notice().getByRole("button", { name: "Réessayer" }));
  async function take150() {
    const server = double({ pages: [page()] });
    const lines = Array.from({ length: 150 }, (_, index): Pt[] => {
      const x = 100 + (index % 12) * 75, y = 40 + Math.floor(index / 12) * 37;
      return [[x, y], [x + 50, y]];
    });
    const { update, pageFrame } = mount(server.client, { frame: frame({}, { status: "read", strokes: { ...strokesOf({ lines }), pageSize: SIZE } }) });
    await openPanel();
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(120, 40);
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    fireEvent.click(await within(card()).findByRole("button", { name: "Prendre les 150 traits" }));
    await screen.findByRole("button", { name: "Annuler" });
    return { ...server, update, pageFrame, ids: server.state.pages[0].traces.map(t => t.id) };
  }

  it.each([1, 2, 3])("only announces confirmed removals after a network failure on batch %i", async (batch) => {
    const { state, apply, ids } = await take150();
    let sent = 0;
    state.answer = async (command) => {
      if (++sent === batch) throw new TakeoffApiError("Connexion interrompue.", 0, null, null);
      return apply(command);
    };
    undo();
    await screen.findByRole("button", { name: "Réessayer" });
    expect(screen.queryByText("150 parcours retirés.")).toBeNull();
    const lost = state.commands.at(-1);
    retry();
    await waitFor(() => expect(state.pages[0].traces.map(t => t.id)).toEqual(ids.slice(batch * 50)));
    expect(state.commands.at(-1)).toEqual(lost);
    if (batch < 3) {
      await screen.findByRole("button", { name: "Annuler" });
      expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(`${batch * 50} parcours retirés sur 150`);
      expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent(`${150 - batch * 50} tracés comptés`);
      undo();
    }
    expect(await screen.findByText("150 parcours retirés.")).toBeInTheDocument();
    expect(state.pages[0].traces).toEqual([]);
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
  });

  it("replays the same intent after an acknowledgement was lost, even when the retry also fails", async () => {
    const { state, apply, ids } = await take150();
    let sent = 0;
    state.answer = async command => {
      if (++sent === 1) await apply(command);
      if (sent < 3) throw new TakeoffApiError("Réponse perdue.", 0, null, null);
      return apply(command);
    };
    undo();
    await screen.findByRole("button", { name: "Réessayer" });
    const lost = state.commands.at(-1);
    retry();
    await screen.findByRole("button", { name: "Réessayer" });
    retry();
    await screen.findByRole("button", { name: "Annuler" });
    expect(state.commands.slice(-3)).toEqual([lost, lost, lost]);
    expect(state.pages[0].traces.map(t => t.id)).toEqual(ids.slice(50));
    undo();
    await waitFor(() => expect(state.pages[0].traces).toEqual([]));
  });

  it("keeps the original count through two interrupted removals", async () => {
    const { state, apply, ids } = await take150();
    let sent = 0;
    state.answer = async command => {
      if ([1, 3].includes(++sent)) throw new TakeoffApiError("Réseau coupé.", 0, null, null);
      return apply(command);
    };
    for (const removed of [50, 100]) {
      undo();
      await screen.findByRole("button", { name: "Réessayer" });
      retry();
      await screen.findByRole("button", { name: "Annuler" });
      expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(`${removed} parcours retirés sur 150`);
      expect(state.pages[0].traces.map(t => t.id)).toEqual(ids.slice(removed));
    }
    undo();
    await screen.findByText("150 parcours retirés.");
  });

  it("does not claim the removals another screen made while a lost batch was awaiting replay", async () => {
    const { state, apply } = await take150();
    state.answer = async command => {
      state.answer = null;
      await apply(command);
      throw new TakeoffApiError("Réponse perdue.", 0, null, null);
    };
    undo();
    await screen.findByRole("button", { name: "Réessayer" });
    state.pages[0].traces = [];
    state.pages[0].revision++;
    retry();
    await screen.findByText("50 parcours retirés.");
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
    expect(state.commands).toHaveLength(5);
  });

  it("leaves a concurrent edit alone and offers to remove only the runs still present", async () => {
    const { state, apply, ids } = await take150();
    const other = { ...state.pages[0].traces[0], id: crypto.randomUUID() };
    state.answer = async command => {
      state.answer = null;
      state.pages[0].traces.splice(0, 1, other);
      state.pages[0].revision++;
      return apply(command);
    };
    undo();
    await waitFor(() => expect(state.commands).toHaveLength(4));
    await screen.findByRole("button", { name: "Annuler" });
    undo();
    await screen.findByText("149 parcours retirés.");
    expect(state.pages[0].traces).toEqual([other]);
    expect(state.commands.slice(4).flatMap(c => c.gestures)).toEqual(ids.slice(1).map(id => ({ type: "remove", id })));
  });

  it("finishes only on the originally requested page if the user turns the sheet during the first batch", async () => {
    const { state, apply, update, pageFrame } = await take150();
    const answer = Promise.withResolvers<void>();
    state.answer = async command => {
      await answer.promise;
      return apply(command);
    };
    undo();
    update({ page: 2, frame: { ...pageFrame, page: 2 } });
    await act(async () => answer.resolve());
    await waitFor(() => expect(state.pages[0].traces).toEqual([]));
    expect(state.commands.slice(3).map(c => c.page.page)).toEqual([1, 1, 1]);
    expect(screen.queryByText("150 parcours retirés.")).toBeNull();
  });

  it("waits for the original page and a fresh undo after an unconfirmed second batch", async () => {
    const { state, apply, ids, update, pageFrame } = await take150();
    state.answer = async command => {
      if (state.commands.length === 5) throw new TakeoffApiError("Réseau coupé.", 0, null, null);
      return apply(command);
    };
    undo();
    await screen.findByRole("button", { name: "Réessayer" });
    // Another screen removed one of the remaining strokes while this page was disconnected.
    state.pages[0].traces.shift();
    state.pages[0].revision++;
    update({ page: 2, frame: { ...pageFrame, page: 2 } });
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
    update({ page: 1, frame: pageFrame });
    await screen.findByRole("button", { name: "Annuler" });
    expect(state.commands).toHaveLength(5);
    undo();
    await screen.findByText("149 parcours retirés.");
    expect(state.commands.slice(5).flatMap(command => command.gestures)).toEqual(ids.slice(51).map(id => ({ type: "remove", id })));
    expect(state.pages[0].traces).toEqual([]);
  });

  it("resumes from a refreshed page even if the first read after a stale revision failed", async () => {
    const { state, apply, client, ids } = await take150();
    state.answer = async command => {
      if (state.commands.length === 5) {
        state.pages[0].revision++;
        vi.mocked(client.read).mockRejectedValueOnce(new Error("Panne de lecture."));
      }
      return apply(command);
    };
    undo();
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Réessayer" }));
    await screen.findByRole("button", { name: "Annuler" });
    expect(state.pages[0].traces.map(t => t.id)).toEqual(ids.slice(50));
    undo();
    await screen.findByText("150 parcours retirés.");
    expect(state.pages[0].traces).toEqual([]);
  });

  it("waits for a successful read after replay before offering to undo the rest", async () => {
    const { state, client, apply } = await take150();
    state.answer = async command => {
      state.answer = null;
      await apply(command);
      throw new TakeoffApiError("Réponse perdue.", 0, null, null);
    };
    undo();
    await screen.findByRole("button", { name: "Réessayer" });
    vi.mocked(client.read).mockRejectedValueOnce(new Error("Panne de lecture."));
    retry();
    await waitFor(() => expect(state.commands).toHaveLength(5));
    state.pages[0].traces = [];
    state.pages[0].revision++;
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
  });
});

describe("a printed line too detailed to be followed", () => {
  // A straight pipe, a shorter one, and a zigzag of 1,500 strokes 0.55 pt along and 6 pt across, in one pen.
  const zigzag = Array.from({ length: 1501 }, (_, index): Pt => [100 + index * 0.55, 300 + (index % 2) * 6]);
  const jagged = () => frame({}, { status: "read", strokes: { ...strokesOf({ lines: [[[100, 100], [400, 100]], [[100, 200], [300, 200]], zigzag] }),
    pageSize: SIZE } });

  it("is refused with its reason, never shortened, and left out of a pen's runs with their count said", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: jagged() });
    await startTool("Suivre un trait du plan");
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(100, 300);
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("Ce trait est trop détaillé pour être suivi d’un clic : tracez par-dessus.");
    expect(screen.queryAllByTestId("mesures-main-selection")).toHaveLength(0);
    tap(250, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Tous les traits de ce style" }));
    expect(await within(card()).findByText(/^2 traits de ce style/)).toBeInTheDocument();
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(
      "1 trait de ce style est trop détaillé pour être suivi d’un clic : il n’est pas sélectionné, tracez-le par-dessus.");
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre les 2 traits" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toHaveLength(2);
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

  it("asks again on another plan's page of the same number, and leaves nothing pressed once the page is turned", async () => {
    const { update } = mount(double({ pages: [page({ scale: null }), page({ page: 2, scale: null })] }).client);
    await startTool("Tracer une longueur");
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer sans échelle" }));
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une longueur" }));
    // Another plan: its page 1 was never declined.
    update({ target: { ...target, plan: { ...PLAN, logicalId: "a0000000-0000-4000-8000-000000000002", contentSha256: "d".repeat(64) } } });
    await startTool("Tracer une longueur");
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable");
    // The page turned while the scale is asked first: no tool, nothing pressed.
    update({ page: 2, frame: frame({ page: 2 }) });
    expect(await toolbar().findByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("mesures-main-trait")).not.toBeInTheDocument();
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
    const { state, client } = double();
    // Its probe lost: the page's own scale comes with its first command.
    state.probeFails = true;
    mount(client);
    await startTool("Tracer une longueur");
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    fireEvent.click(within(card()).getByRole("button", { name: "Poser l’échelle d’abord" }));
    expect(card()).toHaveTextContent("Pointez les deux extrémités d’une cote imprimée sur le plan.");
  });
});

describe("the way in", () => {
  it("names the two gestures in the measures' panel of an empty page once it is open, each starting its tool", async () => {
    mount(double({ pages: [page({ traces: [trace(9, [at(100, 200), at(300, 200)], { itemId: OTHER_ITEM })] })] }).client);
    await openPanel();
    const way = await screen.findByRole("region", { name: "Mesurer à la main" });
    expect(within(way).getByText(/^Touchez le plan point par point/)).toBeInTheDocument();
    fireEvent.click(within(way).getByRole("button", { name: "Suivre un trait du plan" }));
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
