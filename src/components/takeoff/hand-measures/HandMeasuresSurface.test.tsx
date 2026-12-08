import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The hand measures of a poste in m²: « Tracer une surface » over the same reader double and page frame as a length's.
// Ways it could mislead, written with the screen:
// - an outline sent open, with the tap that closes it laid as a point, or closed under three points;
// - an outline that crosses itself sent and refused far from the gesture, or dropped without a word;
// - a value in metres, a total that adds lengths to surfaces, a quantity retained in the wrong measure;
// - « Suivre un trait du plan » offered, or spoken of, where a printed run can be no surface (« Remplir une zone », the
//   other gesture of a poste in m², has its own tests in HandMeasuresFill.test.tsx);
// - a tracé of the other measure hidden, counted, or blocking « Retenir »;
// - a corner laid twice from the keyboard, then refused as an outline that crosses itself;
// - points laid for a length sent as a surface once the poste's unit changed under the stroke;
// - a poste in metres changed by any of it.
// What a tap inside a saved surface reaches is a browser's hit-testing, which jsdom has not: the edge and the label are
// pressed here, the inside in HandMeasuresPlanFrame.test.tsx as far as jsdom goes, and for real by the journey MAIN03.

import { PosteObtainTools, usePosteObtain } from "@/components/takeoff/item-detail/ItemDetailObtainQuantity";
import { PLAN_TRACE_SHAPE_REFUSALS } from "@/lib/takeoff/plan-traces/geometry";

import {
  ITEM, at, double, mount, tap, page, trace, card, openPanel, pointerEvent, surfaceTarget, target as lengthTarget, setUpHandMeasuresTests,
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
      .toEqual(["Tracer une surface", "Remplir une zone", "Mesures à la main"]);
    expect(within(set).getByRole("button", { name: "Tracer une surface" })).toHaveTextContent("Tracer");
    // The way in names the two gestures of a surface, with how each goes; nothing speaks of a printed line.
    const way = within(screen.getByRole("region", { name: "Poste" })).getByRole("region", { name: "Obtenir la quantité" });
    expect(within(way).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Tracer une surface", "Remplir une zone"]);
    expect(way).toHaveTextContent("Touchez le plan point par point autour de la surface, ou l’intérieur d’une pièce dessinée.");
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

  it("stay a length's on a poste in metres: both gestures, their names and their keys", async () => {
    mount(double({ pages: [page()] }).client);
    const set = await screen.findByRole("group", { name: "Mesure à la main" });
    expect(within(set).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["Tracer une longueur", "Suivre un trait du plan", "Mesures à la main"]);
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
    expect(label).toHaveStyle({ left: "600px", top: "150px" });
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
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Sans échelle : L’échelle du cartouche n’est contrôlée par aucune cote");
  });
});
