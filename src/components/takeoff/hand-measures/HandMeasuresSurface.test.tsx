import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The hand measures of a poste in m²: « Tracer une surface » over the same reader double and page frame as a length's.
// Ways it could mislead, written with the screen:
// - an outline sent open, with the tap that closes it laid as a point, or closed under three points;
// - an outline that crosses itself sent and refused far from the gesture, or dropped without a word;
// - a value in metres, a total that adds lengths to surfaces, a quantity retained in the wrong measure;
// - « Suivre un trait du plan » offered, or spoken of, where a printed run can be no surface;
// - a tracé of the other measure hidden, counted, or blocking « Retenir »;
// - a corner laid twice from the keyboard, then refused as an outline that crosses itself;
// - points laid for a length sent as a surface once the poste's unit changed under the stroke;
// - a poste in metres changed by any of it;
// - « Remplir une zone » saving what it found without the member seeing it first (a zone leaked through an open door),
//   saving the same zone twice, failing without a word or a way to trace by hand, or offered to a length or a reader.
// What a tap inside a saved surface reaches is a browser's hit-testing, which jsdom has not: the edge and the label are
// pressed here, the inside in HandMeasuresPlanFrame.test.tsx as far as jsdom goes, and for real by the journey MAIN03.

import { PosteObtainTools, usePosteObtain } from "@/components/takeoff/item-detail/ItemDetailObtainQuantity";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { DrawnStrokes, DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { DRAWN_SURFACE_REFUSALS } from "@/lib/takeoff/plan-traces/drawn-surface";
import { PLAN_TRACE_SHAPE_REFUSALS } from "@/lib/takeoff/plan-traces/geometry";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";

import {
  COLLEAGUE, ITEM, SIZE, at, double, frame, mount, tap, page, trace, card, openPanel, pointerEvent, surfaceTarget, target as lengthTarget,
  setUpHandMeasuresTests,
} from "./HandMeasures.test-utils";

setUpHandMeasuresTests();

// A fictional room of 200 × 100 points of paper, clear of the frame's printed run: 3,53 m × 1,76 m at 1/50, 6,22 m².
const ROOM = [at(500, 100), at(700, 100), at(700, 200), at(500, 200)];
const room = (id: number, values: Parameters<typeof trace>[2] = {}) => trace(id, ROOM, { kind: "surface", ...values });
const toolbar = () => within(screen.getByRole("toolbar", { name: "Outils du plan" }));
const announced = () => screen.getByTestId("mesures-main-annonce");
const corners = (points: ReadonlyArray<readonly [number, number]>, pointer = "mouse") => {
  for (const [x, y] of points) tap(x, y, pointer);
};

/** The way in of the poste's window (ItemDetailObtainQuantity): its row of tools, without the entry. */
function PosteWayIn({ unit }: { unit: string }) {
  return <PosteObtainTools obtain={usePosteObtain(unit)} onEnter={null} />;
}

describe("the tools of a poste in m²", () => {
  it("are « Tracer une surface » and « Remplir une zone »: no « Suivre un trait du plan », no U, in the toolbar or on the way in", async () => {
    mount(double({ pages: [page()] }).client, { target: surfaceTarget,
      children: <section aria-label="Poste"><PosteWayIn unit="m²" /></section> });
    const set = await screen.findByRole("group", { name: "Mesure à la main" });
    expect(within(set).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["Tracer une surface", "Remplir une zone", "Tracer puis choisir", "Mesures à la main"]);
    expect(within(set).getByRole("button", { name: "Tracer une surface" })).toHaveTextContent("Tracer");
    expect(within(set).getByRole("button", { name: "Remplir une zone" })).toHaveTextContent("Remplir");
    // The way in names the two gestures; nothing speaks of a printed line.
    const way = within(screen.getByRole("region", { name: "Poste" })).getByRole("region", { name: "Obtenir la quantité" });
    expect(within(way).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Tracer une surface", "Remplir une zone"]);
    expect(way).toHaveTextContent("Touchez le plan point par point autour de la surface, ou l’intérieur d’une pièce fermée pour la remplir.");
    expect(document.body).not.toHaveTextContent(/Suivre un trait|trait dessiné|Tracer une longueur/);
    // U is no key of this poste; L is.
    fireEvent.keyDown(document.body, { key: "u" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "l" });
    const surface = screen.getByTestId("mesures-main-surface");
    expect(surface).toHaveAccessibleName("Tracé d’une surface, page 1 : 0 point posé");
    expect(surface).toHaveAccessibleDescription(/Entrée : fermer la surface/);
    expect(surface).not.toHaveAccessibleDescription(/trait|sélection/);
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point du contour ; touchez le premier point, ou « Terminer », pour fermer la surface.");
    expect(within(card()).queryByRole("button", { name: /Suivre|Prendre|Trait/ })).not.toBeInTheDocument();
  });

  it("stay a length's on a poste in metres: both gestures, their names and their keys; no zone to fill, Z does nothing", async () => {
    mount(double({ pages: [page()] }).client);
    const set = await screen.findByRole("group", { name: "Mesure à la main" });
    expect(within(set).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["Tracer une longueur", "Suivre un trait du plan", "Tracer puis choisir", "Mesures à la main"]);
    fireEvent.keyDown(document.body, { key: "z" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Remplir/);
    fireEvent.keyDown(document.body, { key: "u" });
    expect(toolbar().getByRole("button", { name: "Suivre un trait du plan" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(document.body, { key: "l" });
    expect(screen.getByTestId("mesures-main-surface")).toHaveAccessibleName("Tracé d’une longueur, page 1 : 0 point posé");
    expect(screen.getByTestId("mesures-main-surface")).toHaveAccessibleDescription(/Tab : trait suivant/);
  });
});

describe("tracing a surface", () => {
  it("lays a corner per tap, reads the area as soon as there is one, and saves the outline when ended", async () => {
    const onRetain = vi.fn();
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, retain: { refusal: null, entry: null, affaireEntry: false, onRetain } });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    corners([[500, 100], [700, 100]]);
    // Two points enclose nothing: no value, and « Terminer » waits for a third.
    expect(card()).toHaveTextContent(/^2 points/);
    expect(card()).not.toHaveTextContent(/m²|Sans échelle/);
    expect(within(card()).getByRole("button", { name: "Terminer" })).toBeDisabled();
    // The mouse over the plan closes a triangle with them: its area follows the tip, and it is no point.
    fireEvent.pointerMove(screen.getByTestId("mesures-main-surface"), { clientX: 700, clientY: 200, pointerType: "mouse", buttons: 0 });
    await waitFor(() => expect(card()).toHaveTextContent("2 points · 3,11 m²"));
    corners([[700, 200], [500, 200]], "pen");
    expect(card()).toHaveTextContent("4 points · 6,22 m²");
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]).toMatchObject({ seen_revision: 2, gestures: [{ type: "add", item_id: ITEM, kind: "surface", origin: "hand", points: ROOM }] });
    // Read again: the surface is listed and totalled in m², the tool still on for the next room.
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    await openPanel();
    expect(screen.getByTestId("mesures-main-trace")).toHaveTextContent("16,22 m²à la mainRetirer");
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("6,22m²1 tracé compté");
    expect(screen.getByRole("button", { name: "Tracer une surface" })).toHaveAttribute("aria-pressed", "true");
    // « Retenir » opens the entry with the area, the poste's unit and the tool's note; nothing more is sent.
    fireEvent.click(screen.getByRole("button", { name: "Retenir 6,22 m² pour ce poste" }));
    expect(onRetain).toHaveBeenCalledWith({ quantity: "6,22", unit: "m²",
      note: "Mesuré à la main sur le plan : 1 tracé, page 1, page vérifiée (1/50)." });
    expect(state.commands).toHaveLength(1);
  });

  it("reads the outline as it would be saved while the mouse rests on the corner just laid, or over the first one", async () => {
    const { client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    const surface = screen.getByTestId("mesures-main-surface");
    const rest = async (x: number, y: number) => {
      fireEvent.pointerMove(surface, { clientX: x, clientY: y, pointerType: "mouse", buttons: 0 });
      await act(async () => { await new Promise(requestAnimationFrame); });
    };
    // A mouse moves to a corner, clicks, and stays there: that point is laid once, not counted again as the tip.
    for (const [x, y] of [[500, 100], [700, 100], [700, 200]] as const) {
      await rest(x, y);
      tap(x, y);
    }
    expect(card()).toHaveTextContent("3 points · 3,11 m²");
    // Over the first point, where a click closes: the triangle, not an outline folded back on its start.
    await rest(502, 103);
    expect(card()).toHaveTextContent("3 points · 3,11 m²");
    // Away from both, the tip is the next corner.
    await rest(500, 200);
    expect(card()).toHaveTextContent("3 points · 6,22 m²");
  });

  it("reads the outline as lifting would close it under a pen within its own reach of the first point, wider than a mouse's", async () => {
    const { client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    corners([[500, 100], [700, 100], [700, 200]]);
    const surface = screen.getByTestId("mesures-main-surface");
    // 9 pixels from the first point: within a pen's 10, beyond a mouse's 8.
    const near = { clientX: 506.4, clientY: 106.4 };
    pointerEvent(surface, "pointermove", { pointerId: 2, pointerType: "pen", ...near, buttons: 0 });
    // Lifting the pen there would close the triangle: that is what is read, not a fourth corner.
    await waitFor(() => expect(card()).toHaveTextContent("3 points · 3,11 m²"));
    // A mouse at the same place would lay a corner there: its preview counts it.
    fireEvent.pointerMove(surface, { ...near, pointerType: "mouse", buttons: 0 });
    await waitFor(() => expect(card()).toHaveTextContent("3 points · 3,21 m²"));
  });

  it("follows a tap's rule from the keyboard: Space where a point stands lays none, says « trop court », then closes on the first", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    const surface = screen.getByTestId("mesures-main-surface");
    const key = (name: string, shiftKey = false) => fireEvent.keyDown(surface, { key: name, shiftKey });
    // The pointer starts at the middle of the frame. Space twice without moving: one corner, and the sentence.
    key(" ");
    key(" ");
    expect(card()).toHaveTextContent(/^1 point(?!s)/);
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Posez au moins trois points pour fermer la surface.");
    // One step of the page away is another point, whatever the zoom: a second corner, then a third.
    key("ArrowRight");
    key(" ");
    expect(card()).toHaveTextContent("2 points");
    key("ArrowDown", true);
    key(" ");
    key(" ");
    // Space again on the corner just laid ends, as a tap on the last point does: the triangle is sent, no corner twice.
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ kind: "surface", points: [at(500, 250), at(501, 250), at(501, 260)] });
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    // Three corners again, then the pointer brought back onto the first: Space closes there, the first corner not laid again.
    key("ArrowDown", true);
    key(" ");
    key("ArrowRight", true);
    key(" ");
    key("ArrowDown", true);
    key(" ");
    key("ArrowUp", true);
    key("ArrowLeft", true);
    key(" ");
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ kind: "surface", points: [at(501, 270), at(511, 270), at(511, 280)] });
  });

  it("lays no point twice from the keyboard on a poste in metres either: Space on the last point ends the length, as a tap does", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    const surface = screen.getByTestId("mesures-main-surface");
    const key = (name: string, shiftKey = false) => fireEvent.keyDown(surface, { key: name, shiftKey });
    // A single point pressed again stays a single point, without a word, as under a tap.
    key(" ");
    key(" ");
    expect(card()).toHaveTextContent(/^1 point(?!s)/);
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    key("ArrowRight", true);
    key(" ");
    expect(card()).toHaveTextContent(/^2 points/);
    key(" ");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ kind: "length", points: [at(500, 250), at(510, 250)] });
  });

  it("gives up the stroke, the tool and a scale declined when the poste's unit changes of measure under it", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    const { update } = mount(client);
    // A page without a scale: the length is traced without one, on the member's word.
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer sans échelle" }));
    corners([[500, 100], [700, 100], [700, 200]]);
    expect(card()).toHaveTextContent(/^3 points/);
    // The poste's unit becomes the square metre: three points of a length are no outline.
    update({ target: surfaceTarget });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mesures-main-trait")).not.toBeInTheDocument();
    const trace = await screen.findByRole("button", { name: "Tracer une surface" });
    expect(trace).toHaveAttribute("aria-pressed", "false");
    // Nothing of it is kept: the tool asked again starts from no point, and the scale is asked first again.
    fireEvent.click(trace);
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.");
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer sans échelle" }));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point du contour");
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    expect(state.commands).toEqual([]);
    // And back: a surface's corners are no length's points.
    corners([[500, 100], [700, 100]]);
    update({ target: lengthTarget });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable");
    expect(state.commands).toEqual([]);
  });

  it("closes the outline by a tap on its first point, which lays no point of its own", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    corners([[500, 100], [700, 100], [700, 200], [500, 200], [503, 104]]);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ kind: "surface", points: ROOM });
  });

  it("closes it by a tap on its last point too, a finger's double tap, and by Enter from the keyboard", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    corners([[500, 100], [700, 100], [700, 200], [705, 210]], "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ kind: "surface", points: ROOM.slice(0, 3) });
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    // The keyboard alone: the pointer starts at the middle of the frame, Space lays, Enter closes.
    const surface = screen.getByTestId("mesures-main-surface");
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ kind: "surface", points: [at(500, 250), at(510, 250), at(510, 260)] });
  });

  it("does not close under three points: it says how many it takes, and keeps what is laid", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    corners([[500, 100], [700, 100]]);
    // On the first point, on the last, by Enter: the same sentence, nothing laid, nothing sent.
    for (const end of [() => tap(502, 101), () => tap(699, 102), () => fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" })]) {
      end();
      const notice = screen.getByTestId("mesures-main-avis");
      expect(notice).toHaveTextContent("Posez au moins trois points pour fermer la surface.");
      expect(card()).toHaveTextContent("2 points");
      fireEvent.click(within(notice).getByRole("button", { name: "Fermer" }));
      expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    }
    tap(502, 101);
    expect(announced()).toHaveTextContent("Posez au moins trois points pour fermer la surface.");
    expect(state.commands).toEqual([]);
    // The third point laid, the sentence about the stroke as it stood goes.
    tap(700, 200);
    expect(card()).toHaveTextContent("3 points · 3,11 m²");
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
  });

  it("refuses an outline that crosses itself before sending it, in the contract's sentence, the stroke kept to be taken up", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    // A bow tie: the last corner is laid across the first edge's side.
    corners([[500, 100], [700, 200], [700, 100], [500, 200]]);
    // No surface to read: the card shows no value, and none that would read « Sans échelle ».
    expect(card()).toHaveTextContent(/^4 points/);
    expect(card()).not.toHaveTextContent(/m²|Sans échelle/);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(PLAN_TRACE_SHAPE_REFUSALS.crossingSurface);
    expect(announced()).toHaveTextContent("Le contour de cette surface se croise : redessinez-le sans le recouper.");
    expect(state.commands).toEqual([]);
    expect(card()).toHaveTextContent("4 points");
    // The last point taken back and laid again where it closes a triangle: saved.
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler le dernier point" }));
    expect(card()).toHaveTextContent("3 points · 3,11 m²");
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ kind: "surface", points: [at(500, 100), at(700, 200), at(700, 100)] });
  });

  it("takes the last point back by Backspace and by Ctrl + Z, cancels the outline, then leaves the tool by Escape", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    corners([[500, 100], [700, 100], [700, 200], [500, 200]]);
    const surface = screen.getByTestId("mesures-main-surface");
    fireEvent.keyDown(surface, { key: "Backspace" });
    expect(card()).toHaveTextContent("3 points");
    fireEvent.keyDown(surface, { key: "z", ctrlKey: true });
    expect(card()).toHaveTextContent("2 points");
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point du contour");
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("snaps a corner onto the printed stroke, as a length's point", async () => {
    const { state, client } = double({ pages: [page()] });
    const { pageFrame } = mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    await waitFor(() => expect(pageFrame.drawnStrokes).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(card()).not.toHaveTextContent("Lecture des traits du plan"));
    // The frame's printed run turns at (400, 100): the first two corners are caught on it.
    corners([[150, 104], [398, 97], [300, 250]]);
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(150, 100), at(400, 100), at(300, 250)] });
  });

  it("asks for the scale first on a page without one, and goes on tracing the surface once it is posed", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.");
    expect(within(card()).getByRole("button", { name: "Tracer sans échelle" })).toBeInTheDocument();
    corners([[100, 400], [300, 400]]);
    fireEvent.change(await screen.findByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tracer une surface" })).toHaveAttribute("aria-pressed", "true"));
    corners([[500, 100], [700, 100], [700, 200], [500, 200]]);
    // 3,53 m typed for 200 points of paper is 1/50,03: the same room reads 6,23 m² at the posed scale.
    expect(card()).toHaveTextContent("4 points · 6,23 m²");
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    // On the plan, the chip names the scale it rests on.
    await waitFor(() => expect(within(screen.getByTestId("mesures-main-calque")).getByText("6,23 m²").parentElement)
      .toHaveTextContent("6,23 m² · échelle posée"));
  });
});

describe("a surface saved", () => {
  it("is chosen by a tap on its edge, its value and « Retirer » at hand; removed, it can be laid again", async () => {
    const { state, client } = double({ pages: [page({ traces: [room(1)] })] });
    mount(client, { target: surfaceTarget });
    const edge = await screen.findByTestId("mesures-main-cible");
    // Its target is its outline as a line: no fill to press, the stroke alone takes the pointer, as along a length.
    expect(edge.tagName.toLowerCase()).toBe("polygon");
    expect(edge).toHaveAttribute("fill", "none");
    expect(edge).toHaveAttribute("pointer-events", "stroke");
    expect(edge).toHaveAttribute("stroke-width", "14");
    fireEvent.click(edge);
    const chosen = screen.getByRole("group", { name: "Tracé 1 sélectionné" });
    expect(chosen).toHaveTextContent("6,22 m² · à la main");
    fireEvent.click(within(chosen).getByRole("button", { name: "Retirer" }));
    const dialog = await screen.findByRole("dialog", { name: "Retirer le tracé 1" });
    expect(dialog).toHaveTextContent("6,22 m², page vérifiée · 1/50, à la main.");
    expect(state.commands).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé retiré · 6,22 m²"));
    expect(state.commands[0].gestures).toEqual([{ type: "remove", id: room(1).id }]);
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ type: "add", item_id: ITEM, kind: "surface", origin: "hand", points: ROOM });
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé rétabli."));
  });

  it("is chosen by a tap on the label of its value, which says what the chip under it says; none for a surface without a value", async () => {
    const { client } = double({ pages: [page({ scale: null, hand: null, traces: [room(1)] })] });
    mount(client, { target: surfaceTarget });
    // No scale on the page: the chip reads « Sans échelle », and so does the target over it.
    const label = await screen.findByTestId("mesures-main-etiquette");
    expect(label).toHaveTextContent(/^Sans échelle$/);
    expect(label).toHaveAttribute("aria-hidden", "true");
    // (600, 150) on the 1000 × 500 sheet, anchored to the same point as the sheet zooms.
    expect(label).toHaveStyle({ left: "60%", top: "30%" });
    fireEvent.click(label);
    expect(screen.getByRole("group", { name: "Tracé 1 sélectionné" })).toHaveTextContent("Sans échelle · à la main");
    // Pressed again, it lets go, as a line does.
    fireEvent.click(label);
    expect(screen.queryByTestId("mesures-main-trace-choisi")).not.toBeInTheDocument();
    // A tool on: the plan's presses are the tool's, no tracé is a target.
    fireEvent.click(screen.getByRole("button", { name: "Tracer une surface" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer sans échelle" }));
    expect(screen.queryByTestId("mesures-main-etiquette")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mesures-main-cible")).not.toBeInTheDocument();
  });

  it("is not chosen by a press on its edge or on its label that slid: the plan was moved under it", async () => {
    const { client } = double({ pages: [page({ traces: [room(1)] })] });
    mount(client, { target: surfaceTarget });
    for (const testId of ["mesures-main-cible", "mesures-main-etiquette"]) {
      const pressed = await screen.findByTestId(testId);
      if (testId === "mesures-main-etiquette") expect(pressed).toHaveTextContent(/^6,22 m²$/);
      // Pressed, slid 40 pixels, lifted: nothing is chosen.
      pointerEvent(pressed, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 600, clientY: 150 });
      fireEvent.click(pressed, { clientX: 640, clientY: 150 });
      expect(screen.queryByTestId("mesures-main-trace-choisi")).not.toBeInTheDocument();
      // Pressed and lifted in place: chosen; « Fermer » lets go.
      pointerEvent(pressed, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 600, clientY: 150 });
      fireEvent.click(pressed, { clientX: 601, clientY: 150 });
      fireEvent.click(within(screen.getByTestId("mesures-main-trace-choisi")).getByRole("button", { name: "Fermer" }));
    }
  });

  it("is listed in the panel, where choosing it centres the plan on it", async () => {
    const { client } = double({ pages: [page({ traces: [room(1), room(2, { points: [at(100, 300), at(200, 300), at(200, 400)] })] }),
      page({ page: 4, traces: [room(4)] })] });
    const showPage = vi.fn();
    const { pageFrame } = mount(client, { target: surfaceTarget, showPage });
    await openPanel();
    const rows = await screen.findAllByTestId("mesures-main-trace");
    expect(rows.map((row) => row.textContent)).toEqual(["16,22 m²à la mainRetirer", "21,56 m²à la mainRetirer"]);
    fireEvent.click(within(rows[0]!).getByRole("button", { name: /^Tracé 1 : 6,22 m², page vérifiée · 1\/50/ }));
    const [centred] = vi.mocked(pageFrame.centre).mock.calls.at(-1)!;
    expect(centred.x).toBeCloseTo(0.6, 9);
    expect(centred.y).toBeCloseTo(0.3, 9);
    // The total is the plan's, every page: 6,22 + 1,56 + 6,22.
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("14,00m²3 tracés comptés");
    expect(screen.getByRole("heading", { name: /Mesures à la main/ }).parentElement).toHaveTextContent("14,00 m²");
    fireEvent.click(screen.getByRole("button", { name: "Page 4 · 1 tracé" }));
    expect(showPage).toHaveBeenCalledWith(4);
    // The smaller surface is drawn over the larger: both stay reachable by a tap.
    expect(screen.getAllByTestId("mesures-main-cible").map((element) => element.getAttribute("data-trace"))).toEqual([room(1).id, room(2).id]);
  });

  it("compares the plan's entry with the total, in m², and offers to replace one that differs", async () => {
    const equal = double({ pages: [page({ traces: [room(1)] })] });
    const { unmount } = mount(equal.client, { target: surfaceTarget,
      retain: { refusal: null, entry: { quantity: 6.22, unit: "m2" }, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByText("La saisie correspond aux tracés.")).toBeInTheDocument();
    unmount();
    const onRetain = vi.fn();
    // The same figure in metres is another quantity.
    mount(double({ pages: [page({ traces: [room(1)] })] }).client, { target: surfaceTarget,
      retain: { refusal: null, entry: { quantity: 6.22, unit: "m" }, affaireEntry: false, onRetain } });
    await openPanel();
    expect(await screen.findByText("La saisie (6,22 m) ne correspond plus aux tracés (6,22 m²).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remplacer la saisie par 6,22 m²" }));
    expect(onRetain).toHaveBeenCalledWith(expect.objectContaining({ quantity: "6,22", unit: "m²" }));
  });

  it("is not retained while one of the poste's surfaces has no scale, nor by a member who may not", async () => {
    const { client } = double({ pages: [page({ traces: [room(1)] }), page({ page: 2, scale: null, traces: [room(2)] })] });
    const { unmount } = mount(client, { target: surfaceTarget, retain: { refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByTestId("mesures-main-retenir")).toHaveTextContent("1 tracé sans échelle : posez l’échelle de sa page avant de retenir.");
    unmount();
    mount(double({ pages: [page({ traces: [room(1)] })] }).client, { target: surfaceTarget,
      retain: { refusal: "Un opérateur du métré de l’affaire peut retenir ces tracés comme quantité.", entry: null, affaireEntry: false, onRetain: vi.fn() } });
    await openPanel();
    expect(await screen.findByText("Un opérateur du métré de l’affaire peut retenir ces tracés comme quantité.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
  });
});

describe("a tracé of the other measure", () => {
  // The poste was in metres when a run was traced for it; its unit is now the square metre.
  const run = trace(7, [at(100, 400), at(300, 400)]);

  it("stays on the plan and in the list with its value, out of the total, said in a sentence, and does not block « Retenir »", async () => {
    const onRetain = vi.fn();
    const { client } = double({ pages: [page({ traces: [run, room(1)] })] });
    mount(client, { target: surfaceTarget, retain: { refusal: null, entry: null, affaireEntry: false, onRetain } });
    await openPanel();
    const rows = await screen.findAllByTestId("mesures-main-trace");
    expect(rows.map((row) => row.textContent)).toEqual(["13,53 mà la main · hors totalRetirer", "26,22 m²à la mainRetirer"]);
    expect(within(screen.getByTestId("mesures-main-calque")).getByText("3,53 m")).toBeInTheDocument();
    const total = screen.getByRole("region", { name: "Total du poste sur ce plan" });
    expect(total).toHaveTextContent("6,22m²1 tracé compté");
    expect(within(total).getByTestId("mesures-main-hors-total"))
      .toHaveTextContent("1 longueur tracée pour ce poste n’est pas comptée : son unité attend une surface.");
    fireEvent.click(screen.getByRole("button", { name: "Retenir 6,22 m² pour ce poste" }));
    expect(onRetain).toHaveBeenCalledWith({ quantity: "6,22", unit: "m²",
      note: "Mesuré à la main sur le plan : 1 tracé, page 1, page vérifiée (1/50)." });
  });

  it("can be removed, and laid again as the length it was", async () => {
    const { state, client } = double({ pages: [page({ traces: [run, room(1)] })] });
    mount(client, { target: surfaceTarget });
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé retiré · 3,53 m"));
    expect(screen.queryByTestId("mesures-main-hors-total")).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ type: "add", kind: "length", origin: "hand", points: run.points });
  });

  it("alone on the plan, leaves the poste without a total rather than one in the wrong measure", async () => {
    const { client } = double({ pages: [page({ traces: [run] })] });
    mount(client, { target: surfaceTarget, retain: { refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn() } });
    await openPanel();
    const total = await screen.findByRole("region", { name: "Total du poste sur ce plan" });
    expect(await within(total).findByTestId("mesures-main-hors-total")).toBeInTheDocument();
    expect(total).not.toHaveTextContent("3,53");
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
  });

  it("is a surface on a poste in metres: listed in m², out of the total in m", async () => {
    const { client } = double({ pages: [page({ traces: [run, room(1)] })] });
    mount(client, { retain: { refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn() } });
    await openPanel();
    const rows = await screen.findAllByTestId("mesures-main-trace");
    expect(rows.map((row) => row.textContent)).toEqual(["13,53 mà la mainRetirer", "26,22 m²à la main · hors totalRetirer"]);
    const total = screen.getByRole("region", { name: "Total du poste sur ce plan" });
    expect(total).toHaveTextContent("3,53m1 tracé compté");
    expect(within(total).getByTestId("mesures-main-hors-total"))
      .toHaveTextContent("1 surface tracée pour ce poste n’est pas comptée : son unité attend une longueur.");
    expect(screen.getByRole("button", { name: "Retenir 3,53 m pour ce poste" })).toBeInTheDocument();
    // On the plan, a tap inside the surface chooses it there too.
    fireEvent.click(screen.getAllByTestId("mesures-main-cible")[0]!);
    expect(screen.getByRole("group", { name: "Tracé 2 sélectionné" })).toHaveTextContent("6,22 m² · à la main");
  });
});

describe("the scale of a page, for a poste in m²", () => {
  it("is the title block's own where no dimension checks it: it serves a surface, though no length", async () => {
    const format = { ...page().scale!, status: "format" as const };
    const surface = double({ pages: [page({ scale: format, traces: [room(1)] })] });
    const { unmount } = mount(surface.client, { target: surfaceTarget });
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : échelle du cartouche · 1/50");
    unmount();
    mount(double({ pages: [page({ scale: format, traces: [trace(1, [at(100, 400), at(300, 400)])] })] }).client);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent(/^Sans échelle$/);
    expect(screen.getByTestId("mesures-main-echelle-choix")).toHaveTextContent("Le cartouche indique 1/50, non vérifié par une cote.");
  });
});

// « Remplir une zone »: a click inside a room the drawing closes. The rooms are drawn by their walls, one segment each,
// as a CAD export draws them (drawnSurfaceAt finds the zone: drawn-surface.test.ts tests its geometry).
const walls = (...lines: Array<readonly [number, number, number, number]>): DrawnStrokes => ({
  pageSize: SIZE, count: lines.length, segments: new Float32Array(lines.flat()), styleOf: new Uint32Array(lines.length),
  subpathOf: Uint32Array.from(lines.keys()), styles: [{ color: "#000000", width: 0.5, dashed: false, layer: null }],
});
/** ROOM's four walls. */
const closedRoom = () => walls([500, 100, 700, 100], [700, 100, 700, 200], [700, 200, 500, 200], [500, 200, 500, 100]);
/** ROOM opened by a door of 40 points in its right wall onto a second room of the same size, closed. */
const openRoom = () => walls([500, 100, 900, 100], [900, 100, 900, 200], [900, 200, 500, 200], [500, 200, 500, 100],
  [700, 100, 700, 130], [700, 170, 700, 200]);
const read = (strokes: DrawnStrokes): DrawnStrokesReading => ({ status: "read", strokes });
const zone = () => screen.queryByTestId("mesures-main-zone");
const startFill = async () => {
  fireEvent.click(await toolbar().findByRole("button", { name: "Remplir une zone" }));
  await waitFor(() => expect(card()).toHaveTextContent(SAY.fillHelp));
};

describe("filling a zone", () => {
  it("shows the room round a tap, unsaved, with its area and what to check; saves it as a surface of the drawing only when asked", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    expect(screen.getByTestId("mesures-main-surface")).toHaveAccessibleName("Remplir une zone, page 1");
    expect(screen.getByTestId("mesures-main-surface")).toHaveAccessibleDescription(/Espace : trouver la zone au pointeur · Entrée : enregistrer la zone affichée/);
    tap(600, 150);
    // Drawn over the plan as not saved (dashed), its value and what to check on the card: nothing is sent yet.
    expect(zone()).toHaveAttribute("points", "500,100 700,100 700,200 500,200");
    expect(zone()).toHaveAttribute("stroke-dasharray", "7 6");
    expect(card()).toHaveTextContent("Zone détectée · 6,22 m²");
    expect(screen.getByTestId("mesures-main-zone-verifier")).toHaveTextContent(
      "Vérifiez le contour sur le plan : une porte ouverte ou un mur manquant fait déborder la zone dans la pièce voisine.");
    expect(announced()).toHaveTextContent("Zone détectée · 6,22 m² · Vérifiez le contour sur le plan");
    expect(state.commands).toEqual([]);
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]).toMatchObject({ seen_revision: 2,
      gestures: [{ type: "add", item_id: ITEM, kind: "surface", origin: "drawing", points: ROOM }] });
    // Read again: the surface is the poste's, the preview gone, the tool still on for the next room.
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(zone()).not.toBeInTheDocument();
    expect(announced()).toHaveTextContent("Zone enregistrée.");
    expect(toolbar().getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-pressed", "true");
    await openPanel();
    expect(screen.getByTestId("mesures-main-trace")).toHaveTextContent("16,22 m²");
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("6,22m²1 tracé compté");
  });

  it("does not save the same zone twice for the poste: it says so, « Enregistrer la zone » and Enter do nothing", async () => {
    const { state, client } = double({ pages: [page({ traces: [room(1, { origin: "drawing" })] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(650, 180);
    expect(card()).toHaveTextContent("Zone détectée · 6,22 m² · Cette zone est déjà mesurée pour ce poste.");
    // Said with the zone, to a screen reader too, and nothing left to check on a zone that may not be saved.
    expect(announced()).toHaveTextContent("Zone détectée · 6,22 m² · Cette zone est déjà mesurée pour ce poste.");
    expect(screen.queryByTestId("mesures-main-zone-verifier")).not.toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Cette zone est déjà mesurée pour ce poste.");
    expect(announced()).toHaveTextContent(SAY.fillTaken);
    expect(card()).not.toHaveTextContent("Ce point est dans une surface");
    expect(state.commands).toEqual([]);
  });

  it("does not save a zone tapped inside a room the poste has traced by hand: shown, said, « Enregistrer la zone » and Enter do nothing", async () => {
    // The room traced by hand a few points inside its walls: another outline than the zone the drawing closes.
    const traced = trace(1, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], { kind: "surface", origin: "hand" });
    const { state, client } = double({ pages: [page({ traces: [traced] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    // The zone found is shown, for the member to see what would have been taken, in the blocked state of a zone measured.
    expect(zone()).toHaveAttribute("points", "500,100 700,100 700,200 500,200");
    expect(card()).toHaveTextContent("Zone détectée · 6,22 m² · Ce point est dans une surface déjà mesurée pour ce poste.");
    expect(card()).not.toHaveTextContent(SAY.fillTaken);
    expect(announced()).toHaveTextContent("Zone détectée · 6,22 m² · Ce point est dans une surface déjà mesurée pour ce poste.");
    expect(screen.queryByTestId("mesures-main-zone-verifier")).not.toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Ce point est dans une surface déjà mesurée pour ce poste.");
    expect(announced()).toHaveTextContent("Ce point est dans une surface déjà mesurée pour ce poste.");
    // Let go as any zone shown: « Annuler », then Escape; « Tracer une surface » takes it away too.
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler" }));
    expect(zone()).not.toBeInTheDocument();
    tap(600, 150);
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Escape" });
    expect(zone()).not.toBeInTheDocument();
    tap(600, 150);
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une surface" }));
    expect(zone()).not.toBeInTheDocument();
    await act(async () => {});
    expect(state.commands).toEqual([]);
  });

  it("does not save a zone that covers a surface of the poste the tap is not in: shown, said, « Enregistrer la zone » and Enter do nothing", async () => {
    // A cupboard of 40 × 40 points traced by hand in the room's corner; the tap beside it.
    const cupboard = trace(1, [at(510, 110), at(550, 110), at(550, 150), at(510, 150)], { kind: "surface", origin: "hand" });
    const { state, client } = double({ pages: [page({ traces: [cupboard] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(650, 180);
    expect(zone()).toHaveAttribute("points", "500,100 700,100 700,200 500,200");
    expect(card()).toHaveTextContent("Zone détectée · 6,22 m² · Cette zone recouvre une surface déjà mesurée pour ce poste.");
    expect(announced()).toHaveTextContent("Zone détectée · 6,22 m² · Cette zone recouvre une surface déjà mesurée pour ce poste.");
    expect(screen.queryByTestId("mesures-main-zone-verifier")).not.toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(SAY.fillOverlap);
    expect(announced()).toHaveTextContent(SAY.fillOverlap);
    await act(async () => {});
    expect(state.commands).toEqual([]);
  });

  it("saves a zone beside a room the poste traced by hand a few points over their shared wall", async () => {
    // The neighbour traced from 300 to 503: 3 points over the wall into ROOM, 1,5 % of it.
    const neighbour = trace(1, [at(300, 100), at(503, 100), at(503, 200), at(300, 200)], { kind: "surface", origin: "hand" });
    const { state, client } = double({ pages: [page({ traces: [neighbour] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    expect(card()).not.toHaveTextContent("déjà mesurée");
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
  });

  it("saves a corridor beside a room the poste traced a few points over their wall: a thin band, however large a share of it", async () => {
    // A corridor 28 points wide (1 m at 1/100); the neighbour traced from 525, 3 points over: 10,7 % of the corridor.
    const corridor = walls([500, 100, 528, 100], [528, 100, 528, 400], [528, 400, 500, 400], [500, 400, 500, 100]);
    const neighbour = trace(1, [at(525, 100), at(800, 100), at(800, 400), at(525, 400)], { kind: "surface", origin: "hand" });
    const { state, client } = double({ pages: [page({ traces: [neighbour] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(corridor)) });
    await startFill();
    tap(510, 250);
    expect(zone()).toHaveAttribute("points", "500,100 528,100 528,400 500,400");
    expect(card()).not.toHaveTextContent("déjà mesurée");
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
  });

  it("saves a zone tapped in a room the poste has not measured: its surface elsewhere holds nothing, another poste's here warns", async () => {
    const elsewhere = trace(1, [at(100, 300), at(300, 300), at(300, 400), at(100, 400)], { kind: "surface", origin: "hand" });
    const another = trace(2, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)],
      { kind: "surface", origin: "hand", itemId: "e0000000-0000-4000-8000-000000000099" });
    const { state, client } = double({ pages: [page({ traces: [elsewhere, another] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    expect(card()).toHaveTextContent("Zone détectée · 6,22 m²");
    expect(card()).not.toHaveTextContent("déjà mesurée");
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    // Another poste's surface is no refusal: a warning, the common part on the plan, the member's choice.
    const choice = await screen.findByRole("group", { name: "Chevauchement avec un tracé déjà retenu" });
    expect(choice).toHaveTextContent(/Un autre poste · 5,\d\d m² en commun/);
    expect(screen.getAllByTestId("mesures-main-chevauchement-part").length).toBeGreaterThan(0);
    expect(state.commands).toEqual([]);
    fireEvent.click(within(choice).getByRole("button", { name: "Autre lot" }));
    fireEvent.click(within(choice).getByRole("button", { name: "Retenir quand même" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]!.gestures[0]).toMatchObject({ kind: "surface", origin: "drawing", points: ROOM });
    expect(state.commands[0]!.overlaps_accepted).toEqual([expect.objectContaining({ reason: "autre_lot" })]);
  });

  it("shows a zone leaked through an open door as found, for the member to let go: « Annuler », then Escape, then the tool left", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(openRoom())) });
    await startFill();
    // A tap in the first room: the zone runs through the door into the second, and is shown so, twice the room.
    tap(600, 150);
    expect(zone()).toHaveAttribute("points", "500,100 900,100 900,200 500,200");
    expect(card()).toHaveTextContent("Zone détectée · 12,45 m²");
    expect(screen.getByTestId("mesures-main-zone-verifier")).toHaveTextContent("une porte ouverte");
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler" }));
    expect(zone()).not.toBeInTheDocument();
    expect(card()).toHaveTextContent(SAY.fillHelp);
    // Found again, let go by Escape, which then leaves the tool; Backspace takes no point back from a zone.
    tap(600, 150);
    const surface = screen.getByTestId("mesures-main-surface");
    fireEvent.keyDown(surface, { key: "Backspace" });
    expect(zone()).toBeInTheDocument();
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(zone()).not.toBeInTheDocument();
    expect(announced()).toHaveTextContent("Zone annulée.");
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Escape" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("is used from the keyboard: Z turns it on, the arrows move the pointer, Space finds the zone, Enter saves it", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await screen.findByRole("button", { name: "Remplir une zone" });
    fireEvent.keyDown(document.body, { key: "z" });
    await waitFor(() => expect(card()).toHaveTextContent(SAY.fillHelp));
    const surface = screen.getByTestId("mesures-main-surface");
    // The pointer starts at the middle of the frame, (500, 250): ten steps of 10 points up and ten right, into the room.
    for (let step = 0; step < 10; step += 1) {
      fireEvent.keyDown(surface, { key: "ArrowUp", shiftKey: true });
      fireEvent.keyDown(surface, { key: "ArrowRight", shiftKey: true });
    }
    fireEvent.keyDown(surface, { key: " " });
    expect(card()).toHaveTextContent("Zone détectée · 6,22 m²");
    fireEvent.keyDown(surface, { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ kind: "surface", origin: "drawing", points: ROOM });
  });

  it("answers a tap where the drawing closes no zone by the engine's sentence, and offers to trace the outline by hand", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    // On a wall: which side was meant is not known.
    tap(500, 150);
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(DRAWN_SURFACE_REFUSALS.onStroke);
    // Outside every room.
    tap(200, 400);
    const notice = screen.getByTestId("mesures-main-avis");
    expect(notice).toHaveTextContent("Aucune zone fermée trouvée autour de ce point : cliquez à l’intérieur d’une pièce dont les murs se rejoignent, "
      + "ou tracez son contour à la main.");
    expect(announced()).toHaveTextContent(DRAWN_SURFACE_REFUSALS.noZone);
    expect(zone()).not.toBeInTheDocument();
    // « Tracer une surface » from the notice: the outline traced point by point, the notice let go.
    fireEvent.click(within(notice).getByRole("button", { name: "Tracer une surface" }));
    expect(toolbar().getByRole("button", { name: "Tracer une surface" })).toHaveAttribute("aria-pressed", "true");
    expect(toolbar().getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point du contour");
    expect(state.commands).toEqual([]);
  });

  it("takes a tap made while the page's strokes are read once they are, and says so meanwhile", async () => {
    let release: (() => void) | null = null;
    const held = frame({ drawnStrokes: () => new Promise((resolve) => { release = () => resolve(read(closedRoom())); }) });
    mount(double({ pages: [page()] }).client, { target: surfaceTarget, frame: held });
    fireEvent.click(await toolbar().findByRole("button", { name: "Remplir une zone" }));
    expect(await within(card()).findByText("Lecture des traits du plan…")).toBeInTheDocument();
    tap(600, 150);
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("votre pointage sera pris dès qu’elle se termine");
    await waitFor(() => expect(release).not.toBeNull());
    await act(async () => release!());
    expect(card()).toHaveTextContent("Zone détectée · 6,22 m²");
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
  });

  it("says on a page without a tracé yet that its area comes with the save, which reads the page's own scale", async () => {
    const { state, client } = double({ pages: [] });
    // Its probe lost: the page's scale is read with its first tracé.
    state.probeFails = true;
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    // « Poser l’échelle d’abord » is offered, beside the zone too, whose area is unknown until then.
    expect(within(card()).getByRole("button", { name: "Poser l’échelle d’abord" })).toBeInTheDocument();
    tap(600, 150);
    expect(card()).toHaveTextContent("Zone détectée · surface lue à l’enregistrement, avec l’échelle de la page");
    expect(card()).not.toHaveTextContent(/m²|Sans échelle/);
    expect(within(card()).getByRole("button", { name: "Poser l’échelle d’abord" })).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]).toMatchObject({ seen_revision: 0, gestures: [{ kind: "surface", origin: "drawing", points: ROOM }] });
    // The page read again carries no scale of its own here (none was proved): the tracé reads « Sans échelle ».
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
  });

  it("sends the very same zone again after a network failure from « Enregistrer la zone »", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async () => {
      throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
    };
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    expect(await screen.findByText(SAY.network)).toBeInTheDocument();
    expect(zone()).toBeInTheDocument();
    state.answer = apply;
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" })));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(zone()).not.toBeInTheDocument();
  });

  it("sends the very same zone again from « Réessayer » when the first was written but its answer lost: kept once", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      await apply(command);
      throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
    };
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    expect(await screen.findByText(SAY.network)).toBeInTheDocument();
    expect(zone()).toBeInTheDocument();
    state.answer = apply;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Réessayer" })));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(state.pages[0]!.traces).toHaveLength(1);
    expect(zone()).not.toBeInTheDocument();
  });

  it("lets a zone lost to the network go with its « Réessayer »: the page read again shows it was written, and it is not saved twice", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      await apply(command);
      throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
    };
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    expect(await screen.findByText(SAY.network)).toBeInTheDocument();
    // « Annuler »: the zone and its « Réessayer » go, and the page is read again: the zone was written after all.
    state.answer = null;
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler" }));
    expect(zone()).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    // The same room again is the zone the poste has: not saved a second time.
    tap(600, 150);
    expect(card()).toHaveTextContent(SAY.fillTaken);
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
    expect(state.commands).toHaveLength(1);
    expect(state.pages[0]!.traces).toHaveLength(1);
  });

  it("holds no « Réessayer » for a zone whose answer is lost after the member left it for another tool, and reads the page again", async () => {
    const { state, client } = double({ pages: [page()] });
    let fail: (() => void) | null = null;
    state.answer = () => new Promise((_, reject) => {
      fail = () => reject(new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null));
    });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(fail).not.toBeNull());
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une surface" }));
    const reads = state.reads;
    await act(async () => fail!());
    expect(await screen.findByText(SAY.network)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    await waitFor(() => expect(state.reads).toBe(reads + 1));
    // The outline traced now is its own stroke: nothing of the zone is sent from it.
    corners([[100, 300], [300, 300], [300, 400]]);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]!.gestures[0]).toMatchObject({ kind: "surface", origin: "hand" });
  });

  it("keeps another gesture's « Réessayer » while a zone is found: a removal lost to the network is sent again as it was", async () => {
    const other = trace(2, [at(100, 300), at(300, 300), at(300, 400)], { kind: "surface" });
    const { state, client, apply } = double({ pages: [page({ traces: [other] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    fireEvent.click(await screen.findByTestId("mesures-main-cible"));
    fireEvent.click(within(screen.getByRole("group", { name: "Tracé 1 sélectionné" })).getByRole("button", { name: "Retirer" }));
    state.answer = async () => {
      throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
    };
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    expect(await screen.findByText(SAY.network)).toBeInTheDocument();
    await startFill();
    tap(600, 150);
    expect(zone()).toBeInTheDocument();
    state.answer = apply;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Réessayer" })));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    expect(state.commands[1]!.gestures).toEqual([{ type: "remove", id: other.id }]);
    await waitFor(() => expect(state.pages[0]!.traces).toHaveLength(0));
  });

  // The zone written, its answer lost before the page turns (« Réessayer » let go with the page) or once turned (held
  // for none): the page read again lists it and counts it, and the same room is then blocked.
  it.each(["before", "after"] as const)("reads the page again when the answer of a zone saved is lost %s the page turns: listed once, never saved twice",
    async (lost) => {
      const { state, client, apply } = double({ pages: [page(), page({ page: 2 })] });
      let fail: () => void = () => undefined;
      state.answer = async (command) => {
        await apply(command);
        if (lost === "after") await new Promise<void>((resolve) => { fail = resolve; });
        throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
      };
      const { update, pageFrame } = mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
      await openPanel();
      await startFill();
      tap(600, 150);
      fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
      if (lost === "before") expect(await within(card()).findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
      else await waitFor(() => expect(state.commands).toHaveLength(1));
      expect(screen.queryAllByTestId("mesures-main-trace")).toHaveLength(0);
      state.answer = null;
      update({ page: 2, frame: { ...pageFrame, page: 2 } });
      if (lost === "after") await act(async () => fail());
      expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
      update({ page: 1, frame: pageFrame });
      await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
      expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("6,22m²1 tracé compté");
      // The tool went with the page (none while the page shown is not framed yet). Turned on again, the same room is the
      // zone the poste has.
      await startFill();
      tap(600, 150);
      expect(card()).toHaveTextContent(SAY.fillTaken);
      expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
      expect(state.commands).toHaveLength(1);
      expect(state.pages[0]!.traces).toHaveLength(1);
    });

  it("drops a zone saved again after a lost answer once the page read again shows it saved by this member", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      await apply(command);
      throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
    };
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await openPanel();
    await startFill();
    tap(600, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    expect(await within(card()).findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    state.answer = null;
    // « Annuler »: the zone and its « Réessayer » go, and the page is read again, slowly. Meanwhile the same room tapped
    // again is free on the page last read: saved, it is a new command on the revision seen before, answered « stale ».
    const real = vi.mocked(client.read).getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(client.read).mockImplementationOnce(async (...args) => {
      await held;
      return real(...args);
    });
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    tap(600, 150);
    expect(card()).not.toHaveTextContent("déjà mesurée");
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    // Read again, the surface is this member's, of these points: the zone shown is the one written, dropped and said so.
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(SAY.alreadySaved));
    expect(state.commands).toHaveLength(2);
    expect(state.commands[1]!.intent_key).not.toBe(state.commands[0]!.intent_key);
    expect(zone()).not.toBeInTheDocument();
    expect(announced()).toHaveTextContent(SAY.alreadySaved);
    expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1);
    // The slow read, answered last, changes nothing.
    await act(async () => release());
    expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("6,22m²1 tracé compté");
    expect(state.pages[0]!.traces).toHaveLength(1);
  });

  it("does not take a length of the same points for the zone saved when its command comes back stale", async () => {
    // A length the poste kept from when it was in metres, along the room's walls: out of the total, and no zone.
    const { state, client, apply } = double({ pages: [page({ traces: [trace(1, ROOM)] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    expect(card()).not.toHaveTextContent(SAY.fillTaken);
    state.answer = async () => ({ outcome: "stale", revision: 3 });
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    expect(await screen.findByText(SAY.stale)).toBeInTheDocument();
    await waitFor(() => expect(state.reads).toBeGreaterThan(1));
    // Read again: the zone is still shown, to be saved, and nothing says it already was.
    expect(zone()).toBeInTheDocument();
    expect(announced()).not.toHaveTextContent(SAY.alreadySaved);
    state.answer = apply;
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(state.pages[0]!.traces.map((saved) => saved.kind)).toEqual(["length", "surface"]));
  });

  // Another member (or tab) saves a surface on the same room while the zone is shown: the command, made at the revision
  // read, comes back « stale » and writes nothing (the database's rule, the double's); read again, the zone is blocked.
  it.each([
    ["the same outline", ROOM, SAY.fillTaken, 600, 150],
    ["the room traced by hand a few points off", [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], SAY.fillInside, 600, 150],
    ["a cupboard inside the room, the tap beside it", [at(510, 110), at(550, 110), at(550, 150), at(510, 150)], SAY.fillOverlap, 650, 180],
  ] as const)("shows the zone blocked once another member saved %s before « Enregistrer la zone »", async (_, points, reason, x, y) => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(x, y);
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeEnabled();
    // Camille's surface reaches the server first.
    state.pages[0]!.traces.push(trace(9, [...points], { kind: "surface", origin: points === ROOM ? "drawing" : "hand", createdBy: COLLEAGUE }));
    state.pages[0]!.revision += 1;
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(state.reads).toBeGreaterThan(1));
    // The button is already disabled during the read. Wait for the explanation produced after it finishes.
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(`${SAY.stale} ${reason}`));
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
    expect(state.commands).toHaveLength(1);
    expect(state.pages[0]!.traces).toHaveLength(1);
    // The zone still shown, blocked; why said on the card, after the stale sentence in the notice, and announced.
    expect(zone()).toBeInTheDocument();
    expect(card()).toHaveTextContent(reason);
    expect(announced()).toHaveTextContent(`${SAY.stale} ${reason}`);
    expect(announced()).not.toHaveTextContent(SAY.alreadySaved);
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await act(async () => {});
    expect(state.commands).toHaveLength(1);
    expect(state.pages[0]!.traces).toHaveLength(1);
  });

  // What a command applied wrote is kept for the screen until a read succeeds (justSaved). A read that fails after a
  // save, a removal or « Rétablir » stops the screen instead: no tracé drawn, no tool, no tap; read again, it is the
  // database's, so a surface removed never blocks and one restored always does. Each time a zone is shown when the read
  // fails: what is shown and said is looked at before any tap, which would replace a zone left behind.
  it("never blocks a zone by a surface removed, nor frees one restored, when the read after the command fails", async () => {
    const { state, client } = double({ pages: [page()] });
    const failRead = () => vi.mocked(client.read).mockRejectedValueOnce(new TakeoffApiError("Impossible de lire les tracés du plan.", 0, null, null));
    const zoneUnsaid = () => {
      for (const sentence of [SAY.fillFree, SAY.fillTaken, SAY.fillInside, SAY.fillOverlap]) expect(announced()).not.toHaveTextContent(sentence);
    };
    const stopped = () => {
      expect(screen.getByRole("alert")).toHaveTextContent(SAY.readFailed);
      expect(screen.queryAllByTestId("mesures-main-trace")).toHaveLength(0);
      expect(zone()).not.toBeInTheDocument();
      expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
      expect(toolbar().queryByRole("button", { name: "Remplir une zone" })).not.toBeInTheDocument();
      zoneUnsaid();
    };
    // Read again: the tracés listed, the tool off, no zone shown, saved or spoken of; turned on again, no zone until a tap
    // and Enter sends nothing.
    const readAgain = async (listed: number) => {
      fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Réessayer" }));
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
      await act(async () => {});
      expect(screen.queryAllByTestId("mesures-main-trace")).toHaveLength(listed);
      expect(toolbar().getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-pressed", "false");
      expect(zone()).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Enregistrer la zone" })).not.toBeInTheDocument();
      zoneUnsaid();
      const sent = state.commands.length;
      await startFill();
      await act(async () => {});
      expect(zone()).not.toBeInTheDocument();
      expect(within(card()).queryByRole("button", { name: "Enregistrer la zone" })).not.toBeInTheDocument();
      zoneUnsaid();
      fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
      await act(async () => {});
      expect(state.commands).toHaveLength(sent);
    };
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await openPanel();
    await startFill();
    // Saved, its read lost: the screen stops; read again, the surface is the poste's, once.
    tap(600, 150);
    failRead();
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    stopped();
    await readAgain(1);
    // The room shown blocked by it, then the surface removed, its read lost: stopped again; read again, gone, and the
    // room tapped again is free to fill.
    tap(600, 150);
    expect(card()).toHaveTextContent(SAY.fillTaken);
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    failRead();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    stopped();
    await readAgain(0);
    tap(600, 150);
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeEnabled();
    // Saved again and removed (read); the room shown free, then « Rétablir » whose read is lost: stopped; read again, the
    // room tapped again is blocked.
    const reads = state.reads;
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    await waitFor(() => expect(state.reads).toBe(reads + 1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Retirer le tracé 1" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rétablir" })).toBeEnabled());
    tap(600, 150);
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeEnabled();
    failRead();
    fireEvent.click(screen.getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    stopped();
    await readAgain(1);
    expect(state.pages[0]!.traces).toHaveLength(1);
    tap(600, 150);
    expect(card()).toHaveTextContent(SAY.fillTaken);
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
  });

  // A failed read turns the tool off without the member (no tool where the tracés are not read): the zone goes with it,
  // as when the member leaves the tool. Nothing is then said of a zone no longer shown, and the tool reopens without it.
  it("lets the zone go with its tool turned off by a failed read: unsaid once read again, the tool reopened with no zone", async () => {
    const traced = trace(1, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], { kind: "surface", origin: "hand" });
    const { state, client } = double({ pages: [page({ traces: [traced] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await openPanel();
    await startFill();
    tap(600, 150);
    expect(card()).toHaveTextContent(SAY.fillInside);
    vi.mocked(client.read).mockRejectedValueOnce(new TakeoffApiError("Impossible de lire les tracés du plan.", 0, null, null));
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(SAY.readFailed));
    expect(zone()).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await act(async () => {});
    expect(state.pages[0]!.traces).toHaveLength(0);
    expect(toolbar().getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-pressed", "false");
    expect(zone()).not.toBeInTheDocument();
    expect(announced()).not.toHaveTextContent(SAY.fillFree);
    // Reopened: no zone until a tap, nothing to save.
    await startFill();
    await act(async () => {});
    expect(zone()).not.toBeInTheDocument();
    expect(within(card()).queryByRole("button", { name: "Enregistrer la zone" })).not.toBeInTheDocument();
    expect(announced()).not.toHaveTextContent(SAY.fillFree);
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    await act(async () => {});
    expect(state.commands).toHaveLength(1);
  });

  it("says once when a surface removed, then restored, under the zone shown frees it, then blocks it again, after what the command said", async () => {
    const traced = trace(1, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], { kind: "surface", origin: "hand" });
    const { state, client } = double({ pages: [page({ traces: [traced] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    expect(announced()).toHaveTextContent(`Zone détectée · 6,22 m² · ${SAY.fillInside}`);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeEnabled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Rétablir" })).toBeEnabled());
    // The removal's own words first, then what it changed for the zone: one announcement, said once.
    // The buttons update in the command's render. The zone's reason follows in an effect.
    await waitFor(() => expect(announced().textContent).toMatch(/^Tracé retiré · \d+,\d\d m² · Cette zone peut maintenant être enregistrée\.$/));
    expect(zone()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled());
    await waitFor(() => expect(state.reads).toBe(3));
    await waitFor(() => expect(announced()).toHaveTextContent(`Tracé rétabli · ${SAY.fillInside}`));
    expect(announced().textContent).not.toMatch(/Tracé retiré|maintenant/);
    expect(card()).toHaveTextContent(SAY.fillInside);
  });

  it("keeps a command's words before the zone's new reason even when they repeat the last announcement", async () => {
    // Two surfaces of the same area: one elsewhere on the page, one holding the tap. Each removal says the same words.
    const elsewhere = trace(1, [at(100, 300), at(290, 300), at(290, 390), at(100, 390)], { kind: "surface", origin: "hand" });
    const traced = trace(2, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], { kind: "surface", origin: "hand" });
    const { client } = double({ pages: [page({ traces: [elsewhere, traced] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    await act(async () => {});
    const said = announced().textContent!;
    expect(said).toMatch(/^Tracé retiré · \d+,\d\d m²$/);
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeEnabled());
    await act(async () => {});
    expect(announced()).toHaveTextContent(`${said} · ${SAY.fillFree}`);
  });

  it("keeps « Rétablir »'s words before the zone's reason when a tap met the wait during the read after them", async () => {
    const traced = trace(1, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], { kind: "surface", origin: "hand" });
    const { client } = double({ pages: [page({ traces: [traced] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rétablir" })).toBeEnabled());
    // The read after « Rétablir » held until a tap has met the wait.
    const real = vi.mocked(client.read).getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(client.read).mockImplementationOnce(async (...args) => {
      await held;
      return real(...args);
    });
    fireEvent.click(screen.getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé rétabli."));
    tap(600, 150);
    expect(announced()).toHaveTextContent(SAY.busy);
    await act(async () => release());
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled());
    await act(async () => {});
    expect(announced().textContent).toBe(`Tracé rétabli · ${SAY.fillInside}`);
  });

  it("joins to the zone's new reason nothing a refused command did not say, not the wait a tap met meanwhile", async () => {
    const traced = trace(1, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], { kind: "surface", origin: "hand" });
    const { state, client } = double({ pages: [page({ traces: [traced] })] });
    let refuse: () => void = () => undefined;
    state.answer = () => new Promise((_, reject) => {
      refuse = () => reject(new TakeoffApiError("Ce tracé n’existe pas sur cette page.", 404, null, "TAKEOFF_TRACES_TRACE_NOT_FOUND"));
    });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    tap(600, 150);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    // A tap while the removal is under way: its wait is said.
    tap(600, 150);
    expect(announced()).toHaveTextContent(SAY.busy);
    // Removed meanwhile by Camille: the removal is refused (nothing said), the page read again frees the zone.
    state.pages[0]!.traces = [];
    state.pages[0]!.revision += 1;
    await act(async () => refuse());
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeEnabled());
    await act(async () => {});
    expect(announced().textContent).toBe(SAY.fillFree);
  });

  it("says nothing more when the zone's reason does not change, nor for a zone replaced by a tap or a page turned", async () => {
    // A surface elsewhere on the page: removing it leaves the zone as free as it was.
    const elsewhere = trace(1, [at(100, 300), at(300, 300), at(300, 400), at(100, 400)], { kind: "surface", origin: "hand" });
    const traced = trace(2, [at(505, 105), at(695, 105), at(695, 195), at(505, 195)], { kind: "surface", origin: "hand" });
    const { client } = double({ pages: [page({ traces: [elsewhere, traced] }), page({ page: 2, traces: [] })] });
    const { update, pageFrame } = mount(client, { target: surfaceTarget, frame: frame({}, read(openRoom())) });
    await startFill();
    // The leaked zone (500–900): blocked by the room traced by hand (an overlap, the tap beside it).
    tap(800, 150);
    expect(card()).toHaveTextContent(SAY.fillOverlap);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rétablir" })).toBeEnabled());
    await act(async () => {});
    expect(announced().textContent).toMatch(/^Tracé retiré · \d+,\d\d m²$/);
    expect(card()).toHaveTextContent(SAY.fillOverlap);
    // Another tap inside the traced room: its zone, said at the tap only.
    tap(600, 150);
    await act(async () => {});
    expect(announced()).toHaveTextContent(`Zone détectée · 12,45 m² · ${SAY.fillInside}`);
    expect(announced()).not.toHaveTextContent(SAY.fillOverlap);
    // The page turned: the zone goes with it, unsaid.
    update({ page: 2, frame: { ...pageFrame, page: 2 } });
    await act(async () => {});
    expect(zone()).not.toBeInTheDocument();
    expect(announced()).toHaveTextContent(`Zone détectée · 12,45 m² · ${SAY.fillInside}`);
  });

  it("saves from the keyboard only a zone already shown: Enter finds none, and a key held saves nothing it found", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    await startFill();
    const surface = screen.getByTestId("mesures-main-surface");
    for (let step = 0; step < 10; step += 1) {
      fireEvent.keyDown(surface, { key: "ArrowUp", shiftKey: true });
      fireEvent.keyDown(surface, { key: "ArrowRight", shiftKey: true });
    }
    // Enter with no zone shown looks for none; held, its repeats do not either.
    fireEvent.keyDown(surface, { key: "Enter" });
    fireEvent.keyDown(surface, { key: "Enter", repeat: true });
    expect(zone()).not.toBeInTheDocument();
    // Space finds it; a repeat of Enter held from before is no press that saves it.
    fireEvent.keyDown(surface, { key: " " });
    expect(zone()).toBeInTheDocument();
    fireEvent.keyDown(surface, { key: "Enter", repeat: true });
    expect(state.commands).toEqual([]);
    fireEvent.keyDown(surface, { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
  });

  it("comes back on once the scale asked first is posed, by « Réessayer » too; another tool asked meanwhile is the one that does", async () => {
    const { state, client, apply } = double({ pages: [page({ scale: null })] });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    fireEvent.click(await toolbar().findByRole("button", { name: "Remplir une zone" }));
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.");
    expect(within(card()).getByRole("button", { name: "Remplir sans échelle" })).toBeInTheDocument();
    // The scale meets a network failure: « Réessayer » writes it, and « Remplir une zone » goes on.
    state.answer = async () => {
      throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
    };
    corners([[100, 400], [300, 400]]);
    fireEvent.change(await screen.findByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    expect(await screen.findByText(SAY.network)).toBeInTheDocument();
    state.answer = apply;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Réessayer" })));
    await waitFor(() => expect(toolbar().getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-pressed", "true"));
    expect(card()).toHaveTextContent(SAY.fillHelp);
  });

  it("does not come back on when another tool was asked while the scale was saved: that one goes on", async () => {
    const { state, client, apply } = double({ pages: [page({ scale: null })] });
    let release: (() => void) | null = null;
    state.answer = (command) => new Promise((resolve) => {
      release = () => resolve(apply(command));
    });
    mount(client, { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    fireEvent.click(await toolbar().findByRole("button", { name: "Remplir une zone" }));
    corners([[100, 400], [300, 400]]);
    fireEvent.change(await screen.findByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    await waitFor(() => expect(release).not.toBeNull());
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une surface" }));
    await act(async () => release!());
    await waitFor(() => expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point du contour"));
    expect(toolbar().getByRole("button", { name: "Tracer une surface" })).toHaveAttribute("aria-pressed", "true");
    expect(toolbar().getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("« Remplir une zone » where it cannot serve", () => {
  it.each([
    ["too dense", { status: "too_dense", refusal: "Ce plan est trop chargé pour suivre ses traits d’un clic : tracez par-dessus.", limit: 10 },
      "Ce plan est trop chargé pour lire ses traits : tracez la surface à la main."],
    ["without a stroke", read(walls()), "Cette page n’a aucun trait dessiné : tracez la surface à la main."],
  ] as const)("is dimmed with its reason on a page %s, goes off saying it once the page is read, and offers the outline by hand",
    async (_, reading, reason) => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, reading as DrawnStrokesReading),
      children: <section aria-label="Poste"><PosteWayIn unit="m²" /></section> });
    // Not known before the page is read: the tool is offered, and turning it on reads the page; refused, it goes off, why
    // said on the card and to assistive tech.
    fireEvent.click(await toolbar().findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(reason));
    expect(screen.getByTestId("mesures-main-avis")).not.toHaveTextContent(/suivre|par-dessus/);
    expect(announced()).toHaveTextContent(reason);
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Tracer une surface" }));
    expect(toolbar().getByRole("button", { name: "Tracer une surface" })).toHaveAttribute("aria-pressed", "true");
    // Known now: dimmed, still focusable, its reason in its name (and tooltip); pressed or keyed, it says why and stays off.
    // (The tooltip names it once its observer has read the new words.)
    const fill = await waitFor(() => toolbar().getByRole("button", { name: `Remplir une zone · ${reason}` }));
    expect(fill).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "z" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(reason);
    expect(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Tracer une surface" })).toBeInTheDocument();
    // The poste's way in has it dimmed too, its line of how giving the reason.
    const way = within(screen.getByRole("region", { name: "Poste" })).getByRole("region", { name: "Obtenir la quantité" });
    const wayFill = within(way).getByRole("button", { name: "Remplir une zone" });
    expect(wayFill).toHaveAttribute("aria-disabled", "true");
    // The reason is said under the tools, as text a finger reads too, and describes it.
    expect(within(way).getByTestId("poste-obtenir-refus")).toHaveTextContent(reason);
    expect(wayFill).toHaveAccessibleDescription(expect.stringContaining(reason));
    fireEvent.click(wayFill);
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    // The measures' panel lists it dimmed, its sentence the reason.
    await openPanel();
    const start = screen.getByRole("region", { name: "Mesurer à la main" });
    const offered = within(start).getByRole("button", { name: "Remplir une zone" });
    expect(offered).toHaveAttribute("aria-disabled", "true");
    expect(offered).toHaveAccessibleDescription(reason);
    expect(within(start).getByRole("button", { name: "Tracer une surface" })).not.toHaveAttribute("aria-disabled");
    expect(state.commands).toEqual([]);
  });

  it("is no longer asked once the page is found unreadable while its scale is posed first: the scale is posed on its own", async () => {
    const reason = "Ce plan est trop chargé pour lire ses traits : tracez la surface à la main.";
    const dense = { status: "too_dense", refusal: "Ce plan est trop chargé pour suivre ses traits d’un clic : tracez par-dessus.", limit: 10 };
    mount(double({ pages: [page({ scale: null })] }).client, { target: surfaceTarget, frame: frame({}, dense as DrawnStrokesReading) });
    fireEvent.click(await toolbar().findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(reason));
    expect(announced()).toHaveTextContent(reason);
    expect(within(card()).queryByRole("button", { name: "Remplir sans échelle" })).not.toBeInTheDocument();
    expect(card()).toHaveTextContent(SAY.scaleHelp);
    const fill = await waitFor(() => toolbar().getByRole("button", { name: `Remplir une zone · ${reason}` }));
    expect(fill).toHaveAttribute("aria-pressed", "false");
    expect(fill).toHaveAttribute("aria-disabled", "true");
  });

  it("is not offered to a member who may only read, nor on a poste in metres", async () => {
    const { unmount } = mount(double({ pages: [page({ traces: [room(1)] })], edit: { allowed: false, reason: "forbidden" } }).client,
      { target: surfaceTarget, frame: frame({}, read(closedRoom())) });
    expect(await screen.findByTestId("mesures-main-cible")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remplir une zone" })).not.toBeInTheDocument();
    const dimmedFill = screen.getByRole("button", {
      name: /^Remplir une zone · Lecture seule : un opérateur du métré de l’affaire peut tracer sur ce plan\./,
    });
    expect(dimmedFill).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(dimmedFill);
    expect(announced()).toHaveTextContent("Lecture seule : un opérateur du métré de l’affaire peut tracer sur ce plan.");
    fireEvent.keyDown(document.body, { key: "z" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    unmount();
    mount(double({ pages: [page()] }).client, { frame: frame({}, read(closedRoom())) });
    await screen.findByRole("button", { name: "Tracer une longueur" });
    await openPanel();
    expect(screen.queryByRole("button", { name: /Remplir une zone/ })).not.toBeInTheDocument();
  });
});
