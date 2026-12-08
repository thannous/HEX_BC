import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// « Remplir une zone » on a poste in m²: a tap inside a room drawn on a vector plan shows the zone the drawing closes
// and its surface, a second tap takes it as a surface of the poste. Over the same reader double and page frame as the
// other gestures, the real engine (drawn-surface.ts) on a small fictional plan. Ways it could mislead, written with the
// screen:
// - a zone saved by the first tap, or shown without its surface, or taken where the engine refused;
// - a refusal reworded or lost, a tap made while the strokes are read dropped, a scan left without a word;
// - a room already measured for the poste taken again, or another poste's surface standing in the way;
// - a zone sent to a page that cannot hold it, or sent twice after a lost answer;
// - the engine asked while the pointer moves;
// - the tool offered on a poste in metres.
// What a press inside a saved surface reaches is a browser's hit-testing, which jsdom has not: here the tool's surface is
// pressed, in HandMeasuresPlanFrame.test.tsx it is in the plan's real frame, and the journey MAIN04 presses for real.

vi.mock("@/lib/takeoff/plan-traces/drawn-surface", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/takeoff/plan-traces/drawn-surface")>();
  return { ...actual, drawnSurfaceAt: vi.fn(actual.drawnSurfaceAt) };
});

import { PosteObtainTools, usePosteObtain } from "@/components/takeoff/item-detail/ItemDetailObtainQuantity";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";
import type { DrawnStrokes, DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { DRAWN_SURFACE_REFUSALS, drawnSurfaceAt } from "@/lib/takeoff/plan-traces/drawn-surface";
import { FILL_TAKE_DELAY_MS } from "@/lib/takeoff/plan-traces/hand-fill";

import {
  ITEM, OTHER_ITEM, SIZE, at, card, double, frame, mount, openPanel, page, pointerEvent, setUpHandMeasuresTests, surfaceTarget, tap,
  target as lengthTarget, trace,
} from "./HandMeasures.test-utils";
import { fillClock } from "./useHandFill";

setUpHandMeasuresTests();
beforeEach(() => vi.mocked(drawnSurfaceAt).mockClear());

// A fictional floor on the page of 1000 × 500 points at 1/50. Room A (500..700 × 100..200: 6,22 m²) and room B
// (700..900 × 100..250: 9,33 m²) share a wall. Room C (100..250 × 300..450) opens by a door onto the closed room D
// (250..400 × 300..450): the zone under a tap in C is both, 14,00 m².
const ROOM_A = [at(500, 100), at(700, 100), at(700, 200), at(500, 200)];
const ROOM_B = [at(700, 100), at(900, 100), at(900, 250), at(700, 250)];
const ROOMS_CD = [at(100, 300), at(400, 300), at(400, 450), at(100, 450)];
const WALLS: Pt[][] = [
  [[500, 100], [700, 100], [700, 200], [500, 200], [500, 100]],
  [[700, 100], [900, 100], [900, 250], [700, 250], [700, 200]],
  [[250, 300], [100, 300], [100, 450], [250, 450]], [[250, 300], [250, 350]], [[250, 400], [250, 450]],
  [[250, 300], [400, 300], [400, 450], [250, 450]],
];
const floor = (): DrawnStrokes => ({ ...strokesOf({ lines: WALLS }), pageSize: SIZE });
const floorFrame = (values: Parameters<typeof frame>[0] = {}) => frame(values, { status: "read", strokes: floor() });

const toolbar = () => within(screen.getByRole("toolbar", { name: "Outils du plan" }));
const fillButton = () => toolbar().getByRole("button", { name: "Remplir une zone" });
const announced = () => screen.getByTestId("mesures-main-annonce");
const notice = () => screen.getByTestId("mesures-main-avis");
const zones = () => screen.queryAllByTestId("mesures-main-zone");
const surface = () => screen.getByTestId("mesures-main-surface");
/** The corners of the zone drawn on the plan, in page points (the sheet is the page at scale 1). */
const zoneCorners = () => zones()[0]!.getAttribute("points")!.split(" ").map((pair) => pair.split(",").map((value) => Math.round(Number(value))));
const cornersOf = (points: ReadonlyArray<{ x: number; y: number }>) => points.map((point) => [Math.round(point.x * SIZE.width), Math.round(point.y * SIZE.height)]);

/** The way in of the poste's window (ItemDetailObtainQuantity): its row of tools, without the entry. */
function PosteWayIn({ unit }: { unit: string }) {
  return <PosteObtainTools obtain={usePosteObtain(unit)} onEnter={null} />;
}

/** The tool turned on over the fictional floor, its strokes read. */
async function startFill(options: Parameters<typeof mount>[1] = {}, client = double({ pages: [page()] })) {
  const mounted = mount(client.client, { target: surfaceTarget, frame: floorFrame(), ...options });
  fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
  await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
  return { ...client, ...mounted };
}

describe("the tool « Remplir une zone »", () => {
  it("is offered on a poste in m² after « Tracer une surface », in the toolbar and on the way in, with the key O", async () => {
    mount(double({ pages: [page()] }).client, { target: surfaceTarget, frame: floorFrame(),
      children: <section aria-label="Poste"><PosteWayIn unit="m²" /></section> });
    const set = await screen.findByRole("group", { name: "Mesure à la main" });
    expect(within(set).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["Tracer une surface", "Remplir une zone", "Mesures à la main"]);
    expect(fillButton()).toHaveTextContent("Remplir");
    // The measures' panel of an empty page says how the gesture goes; the poste's window gives way to it while it is open.
    await openPanel();
    expect(await screen.findByRole("region", { name: "Mesurer à la main" }))
      .toHaveTextContent("Touchez l’intérieur d’une pièce dessinée, vérifiez la zone montrée et sa surface, puis touchez-la de nouveau pour la prendre.");
    fireEvent.click(toolbar().getByRole("button", { name: "Mesures à la main" }));
    const way = within(screen.getByRole("region", { name: "Poste" })).getByRole("region", { name: "Obtenir la quantité" });
    expect(way).toHaveTextContent("ou l’intérieur d’une pièce dessinée.");
    // The way in starts it, its key shown; O leaves it, and turns it on again.
    expect(within(way).getByRole("button", { name: "Remplir une zone" })).toHaveAttribute("aria-keyshortcuts", "O");
    fireEvent.click(within(way).getByRole("button", { name: "Remplir une zone" }));
    expect(fillButton()).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(document.body, { key: "o" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "O" });
    expect(fillButton()).toHaveAttribute("aria-pressed", "true");
    expect(surface()).toHaveAccessibleName("Remplir une zone, page 1");
    expect(surface()).toHaveAccessibleDescription(/Espace : chercher la zone sous le pointeur.*Entrée : prendre la zone montrée.*Échap : désélectionner la zone/);
    expect(surface()).not.toHaveAccessibleDescription(/poser un point|fermer la surface/);
  });

  it("is never offered on a poste in metres: no tool, no way in, and O is no key there", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: lengthTarget, frame: floorFrame(), children: <section aria-label="Poste"><PosteWayIn unit="ml" /></section> });
    const set = await screen.findByRole("group", { name: "Mesure à la main" });
    expect(within(set).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["Tracer une longueur", "Suivre un trait du plan", "Mesures à la main"]);
    expect(document.body).not.toHaveTextContent(/Remplir|pièce dessinée/);
    fireEvent.keyDown(document.body, { key: "o" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    // « Suivre un trait » is what it was: a wall of the floor is a printed run, selected then taken as a length.
    fireEvent.keyDown(document.body, { key: "u" });
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour le sélectionner."));
    tap(300, 300);
    expect(card()).toHaveTextContent(/^Trait sélectionné/);
    expect(zones()).toHaveLength(0);
    tap(300, 300);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ type: "add", kind: "length", origin: "drawing" });
    expect(vi.mocked(drawnSurfaceAt)).not.toHaveBeenCalled();
  });
});

describe("filling a zone", () => {
  it("shows the zone under a tap and its surface without saving it, takes it on a second tap inside, reads the total and offers « Annuler »", async () => {
    const onRetain = vi.fn();
    const { state } = await startFill({ retain: { refusal: null, entry: null, affaireEntry: false, onRetain } });
    tap(600, 150);
    // The zone is shown on the plan as a surface not saved yet, its value said on the card; nothing is sent.
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    expect(zoneCorners()).toEqual(cornersOf(ROOM_A));
    expect(zones()[0]).toHaveAttribute("stroke-dasharray", "7 6");
    expect(zones()[0]).toHaveAttribute("fill", "var(--trace-measure-tint)");
    expect(announced()).toHaveTextContent("Zone sélectionnée · 6,22 m². Touchez la zone de nouveau, ou « Prendre cette zone », pour la prendre");
    expect(within(card()).getByRole("button", { name: "Prendre cette zone" })).toBeEnabled();
    expect(within(card()).queryByRole("button", { name: "Quitter l’outil" })).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
    expect(screen.queryAllByTestId("mesures-main-trace")).toHaveLength(0);
    // The second tap, anywhere in the zone shown.
    tap(520, 190, "pen");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]).toMatchObject({ seen_revision: 2, gestures: [{ type: "add", item_id: ITEM, kind: "surface", origin: "drawing" }] });
    const added = state.commands[0].gestures[0] as { id: string; points: Array<{ x: number; y: number }> };
    expect(cornersOf(added.points)).toEqual(cornersOf(ROOM_A));
    // Read again: the surface added is said with « Annuler », the zone is a tracé of the poste, the tool still on.
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 6,22 m²"));
    expect(zones()).toHaveLength(0);
    expect(fillButton()).toHaveAttribute("aria-pressed", "true");
    await openPanel();
    expect(screen.getByTestId("mesures-main-trace")).toHaveTextContent("16,22 m²zone remplieRetirer");
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("6,22m²1 tracé compté");
    fireEvent.click(screen.getByRole("button", { name: "Retenir 6,22 m² pour ce poste" }));
    expect(onRetain).toHaveBeenCalledWith({ quantity: "6,22", unit: "m²", note: "Mesuré à la main sur le plan : 1 tracé, page 1, page vérifiée (1/50)." });
    // « Annuler » removes what was added, and says so.
    fireEvent.click(within(notice()).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toEqual([{ type: "remove", id: added.id }]);
    await waitFor(() => expect(announced()).toHaveTextContent("Zone retirée."));
    expect(screen.queryAllByTestId("mesures-main-trace")).toHaveLength(0);
  });

  it("does not take the zone under the second click of a double click: it stays shown, and is taken once it could be read", async () => {
    const { state } = await startFill();
    const clock = vi.mocked(fillClock.now);
    clock.mockReturnValue(10_000);
    tap(150, 350);
    // The room leaks through its door: what the member must read before taking it.
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 14,00 m²/);
    tap(150, 350);
    clock.mockReturnValue(10_000 + FILL_TAKE_DELAY_MS - 1);
    tap(300, 400);
    expect(zones()).toHaveLength(1);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 14,00 m²/);
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    expect(vi.mocked(drawnSurfaceAt)).toHaveBeenCalledTimes(1);
    expect(state.commands).toEqual([]);
    // Half a second after it was shown, a tap inside takes it.
    clock.mockReturnValue(10_000 + FILL_TAKE_DELAY_MS);
    tap(150, 350);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 14,00 m²"));
    // A quick tap elsewhere is a tap as any other; « Prendre cette zone » and Enter are the member's word at any time.
    clock.mockReturnValue(20_000);
    tap(600, 150);
    tap(800, 200);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 9,33 m²/);
    fireEvent.keyDown(surface(), { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(2));
  });

  it("shows the other zone in its place when the tap falls elsewhere, and takes it by « Prendre cette zone »", async () => {
    const { state } = await startFill();
    tap(600, 150);
    tap(800, 220, "touch");
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 9,33 m²/);
    expect(zones()).toHaveLength(1);
    expect(zoneCorners()).toEqual(cornersOf(ROOM_B));
    expect(state.commands).toEqual([]);
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre cette zone" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(cornersOf((state.commands[0].gestures[0] as { points: Array<{ x: number; y: number }> }).points)).toEqual(cornersOf(ROOM_B));
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 9,33 m²"));
  });

  it("does not bring a zone back with its page: the tool is left when the page turns, and the zone with it", async () => {
    const { update } = await startFill({}, double({ pages: [page(), page({ page: 2 })] }));
    tap(600, 150);
    expect(zones()).toHaveLength(1);
    update({ page: 2, frame: floorFrame({ page: 2 }) });
    await waitFor(() => expect(fillButton()).toHaveAttribute("aria-pressed", "false"));
    expect(zones()).toHaveLength(0);
    // The first page again, its strokes as they were read, and the tool turned on: no zone is there to take unread.
    update({ page: 1 });
    fireEvent.click(fillButton());
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    expect(zones()).toHaveLength(0);
    expect(within(card()).queryByRole("button", { name: "Prendre cette zone" })).not.toBeInTheDocument();
  });

  it("lets go of the zone by « Désélectionner » or Escape; Escape again leaves the tool", async () => {
    const { state } = await startFill();
    tap(600, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Désélectionner" }));
    expect(zones()).toHaveLength(0);
    expect(announced()).toHaveTextContent("Zone désélectionnée.");
    expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée");
    expect(within(card()).getByRole("button", { name: "Quitter l’outil" })).toBeInTheDocument();
    tap(600, 150);
    expect(zones()).toHaveLength(1);
    fireEvent.keyDown(surface(), { key: "Escape" });
    expect(zones()).toHaveLength(0);
    expect(fillButton()).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(surface(), { key: "Escape" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("asks the engine on a tap only: never while the pointer moves, nor for the tap that takes", async () => {
    const { state } = await startFill();
    for (const [x, y] of [[600, 150], [800, 200], [200, 400], [610, 160]] as const) {
      fireEvent.pointerMove(surface(), { clientX: x, clientY: y, pointerType: "mouse", buttons: 0 });
      await act(async () => { await new Promise(requestAnimationFrame); });
      pointerEvent(surface(), "pointermove", { pointerId: 2, pointerType: "pen", clientX: x, clientY: y, buttons: 0 });
    }
    expect(vi.mocked(drawnSurfaceAt)).not.toHaveBeenCalled();
    expect(zones()).toHaveLength(0);
    tap(600, 150);
    expect(vi.mocked(drawnSurfaceAt)).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(surface(), { clientX: 800, clientY: 200, pointerType: "mouse", buttons: 0 });
    await act(async () => { await new Promise(requestAnimationFrame); });
    tap(650, 180);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(vi.mocked(drawnSurfaceAt)).toHaveBeenCalledTimes(1);
  });

  it("gives up the zone when another gesture is taken, which works as it did: « Tracer une surface » by L", async () => {
    const { state } = await startFill();
    tap(600, 150);
    fireEvent.keyDown(document.body, { key: "l" });
    expect(zones()).toHaveLength(0);
    expect(surface()).toHaveAccessibleName("Tracé d’une surface, page 1 : 0 point posé");
    for (const [x, y] of [[100, 50], [300, 50], [300, 90]] as const) tap(x, y);
    expect(card()).toHaveTextContent("3 points · 1,24 m²");
    fireEvent.keyDown(surface(), { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ kind: "surface", origin: "hand", points: [at(100, 50), at(300, 50), at(300, 90)] });
    // Back on the tool: no zone comes back with it.
    fireEvent.keyDown(document.body, { key: "o" });
    expect(zones()).toHaveLength(0);
  });
});

describe("a refusal of the engine", () => {
  it.each([
    ["outside every room", [950, 450], DRAWN_SURFACE_REFUSALS.noZone],
    // A wall of room B, not of the zone shown: a tap on the edge of the zone shown is inside it, and takes it.
    ["on a wall", [900, 200], DRAWN_SURFACE_REFUSALS.onStroke],
  ] as const)("is said as it is, %s: nothing selected, nothing sent, the tool still on", async (_, [x, y], sentence) => {
    const { state } = await startFill();
    // A zone shown before does not stay under a refusal that is not about it.
    tap(600, 150);
    tap(x, y);
    expect(notice()).toHaveTextContent(sentence);
    expect(notice().querySelector("span")).toHaveTextContent(new RegExp(`^${sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
    expect(announced()).toHaveTextContent(sentence);
    expect(zones()).toHaveLength(0);
    expect(within(card()).queryByRole("button", { name: "Prendre cette zone" })).not.toBeInTheDocument();
    expect(fillButton()).toHaveAttribute("aria-pressed", "true");
    // Enter takes nothing either: at the keyboard's pointer, in the middle of the frame, it is another tap outside a room.
    fireEvent.keyDown(surface(), { key: "Enter" });
    expect(notice()).toHaveTextContent(DRAWN_SURFACE_REFUSALS.noZone);
    expect(state.commands).toEqual([]);
    // The next tap in a room finds it, and the refusal goes.
    tap(600, 150);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
  });
});

describe("the printed strokes of the page", () => {
  it("are read once for every tool; a tap made while they are read is said to wait, and finds its zone once they are", async () => {
    let release: (() => void) | null = null;
    const reader = vi.fn(() => new Promise<DrawnStrokesReading>((resolve) => {
      release = () => resolve({ status: "read", strokes: floor() });
    }));
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({ drawnStrokes: reader }) });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    expect(await within(card()).findByText("Lecture des traits du plan…")).toBeInTheDocument();
    tap(600, 150, "pen");
    expect(notice()).toHaveTextContent("Lecture des traits du plan : votre pointage sera pris dès qu’elle se termine.");
    expect(vi.mocked(drawnSurfaceAt)).not.toHaveBeenCalled();
    await waitFor(() => expect(release).not.toBeNull());
    release!();
    expect(await within(card()).findByText(/^Zone sélectionnée · 6,22 m²/)).toBeInTheDocument();
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    expect(zoneCorners()).toEqual(cornersOf(ROOM_A));
    expect(state.commands).toEqual([]);
    // Tracing with the catch on, then the tool again: the page is not read a second time.
    fireEvent.keyDown(document.body, { key: "l" });
    fireEvent.keyDown(document.body, { key: "o" });
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the tool is left", "tool"],
    ["the page turns", "page"],
  ] as const)("drop the tap kept during their reading when %s before it ends", async (_, change) => {
    let release: (() => void) | null = null;
    const held = frame({ drawnStrokes: () => new Promise((resolve) => {
      release = () => resolve({ status: "read", strokes: floor() });
    }) });
    const { update } = mount(double({ pages: [page(), page({ page: 2 })] }).client, { target: surfaceTarget, frame: held });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    expect(await within(card()).findByText("Lecture des traits du plan…")).toBeInTheDocument();
    tap(600, 150);
    if (change === "page") update({ page: 2, frame: floorFrame({ page: 2 }) });
    else fireEvent.click(fillButton());
    await waitFor(() => expect(release).not.toBeNull());
    release!();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(zones()).toHaveLength(0);
    expect(vi.mocked(drawnSurfaceAt)).not.toHaveBeenCalled();
  });

  it("say a page without a drawn stroke, a scan, and send to « Tracer une surface »", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: frame({}, { status: "read", strokes: { ...floor(), count: 0, segments: new Float32Array(),
      styleOf: new Uint32Array(), subpathOf: new Uint32Array() } }) });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    const sentence = "Cette page n’a aucun trait dessiné où chercher une zone (un plan scanné, par exemple) : utilisez « Tracer une surface ».";
    expect(await within(card()).findByText(sentence)).toBeInTheDocument();
    // A tap there is answered, not dropped.
    tap(600, 150);
    expect(notice()).toHaveTextContent(sentence);
    expect(zones()).toHaveLength(0);
    expect(state.commands).toEqual([]);
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer une surface" }));
    expect(toolbar().getByRole("button", { name: "Tracer une surface" })).toHaveAttribute("aria-pressed", "true");
    expect(fillButton()).toHaveAttribute("aria-pressed", "false");
  });

  it("say a page too dense with their own words for this tool", async () => {
    mount(double({ pages: [page()] }).client, { target: surfaceTarget,
      frame: frame({}, { status: "too_dense", refusal: "Ce plan est trop chargé pour suivre ses traits d’un clic : tracez par-dessus.", limit: 10 }) });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    expect(await within(card()).findByText("Ce plan est trop chargé pour y chercher une zone d’un clic : utilisez « Tracer une surface »."))
      .toBeInTheDocument();
    expect(card()).not.toHaveTextContent("suivre ses traits");
  });

  it("say a reading that failed, send to « Tracer une surface », and read the page again by « Réessayer »", async () => {
    const reader = vi.fn<() => Promise<DrawnStrokesReading>>().mockRejectedValueOnce(new Error("lecture"))
      .mockResolvedValue({ status: "read", strokes: floor() });
    mount(double({ pages: [page()] }).client, { target: surfaceTarget, frame: frame({ drawnStrokes: reader }) });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    expect(await within(card()).findByText("Les traits de cette page n’ont pas pu être lus : réessayez, ou utilisez « Tracer une surface »."))
      .toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "Tracer une surface" })).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    expect(reader).toHaveBeenCalledTimes(2);
    tap(600, 150);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
  });
});

describe("a zone already measured for the poste", () => {
  it("is not found again under a tap inside a surface of the poste, whatever laid it: the sentence, and that tracé shown", async () => {
    const hand = trace(1, ROOM_A, { kind: "surface" });
    const { state } = await startFill({}, double({ pages: [page({ traces: [hand] })] }));
    await openPanel();
    tap(600, 150);
    expect(notice()).toHaveTextContent(/^Ce point est dans une surface déjà mesurée pour ce poste\./);
    expect(announced()).toHaveTextContent("Ce point est dans une surface déjà mesurée pour ce poste.");
    expect(screen.getByTestId("mesures-main-trace")).toHaveAttribute("aria-current", "true");
    expect(zones()).toHaveLength(0);
    // Known without the engine; a refusal of the engine then leaves nothing shown, that tracé neither.
    expect(vi.mocked(drawnSurfaceAt)).not.toHaveBeenCalled();
    tap(950, 450);
    expect(notice()).toHaveTextContent(DRAWN_SURFACE_REFUSALS.noZone);
    expect(screen.getByTestId("mesures-main-trace")).not.toHaveAttribute("aria-current");
    // The neighbour room is still to take.
    tap(800, 200);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 9,33 m²/);
    expect(screen.getByTestId("mesures-main-trace")).not.toHaveAttribute("aria-current");
    expect(state.commands).toEqual([]);
  });

  it("is a zone just taken, tapped again: nothing is added, the total stays", async () => {
    const { state } = await startFill();
    tap(600, 150);
    tap(600, 150);
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 6,22 m²"));
    await openPanel();
    tap(550, 120);
    await waitFor(() => expect(notice()).toHaveTextContent("Ce point est dans une surface déjà mesurée pour ce poste."));
    expect(screen.getByTestId("mesures-main-trace")).toHaveAttribute("aria-current", "true");
    expect(state.commands).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("6,22m²1 tracé compté");
  });

  it("is a zone whose outline the poste traced by hand a hair inside the walls, tapped in the band between", async () => {
    const inner = trace(1, [at(501, 101), at(699, 101), at(699, 199), at(501, 199)], { kind: "surface" });
    const { state } = await startFill({}, double({ pages: [page({ traces: [inner] })] }));
    await openPanel();
    tap(500.5, 150);
    expect(notice()).toHaveTextContent("Cette zone est déjà mesurée pour ce poste.");
    expect(vi.mocked(drawnSurfaceAt)).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("mesures-main-trace")).toHaveAttribute("aria-current", "true");
    expect(zones()).toHaveLength(0);
    expect(state.commands).toEqual([]);
  });

  it("is not another poste's surface: this poste takes the same room", async () => {
    const theirs = trace(9, ROOM_A, { kind: "surface", origin: "drawing", itemId: OTHER_ITEM });
    const { state } = await startFill({}, double({ pages: [page({ traces: [theirs] })] }));
    tap(600, 150);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    tap(600, 150);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ type: "add", item_id: ITEM, kind: "surface", origin: "drawing" });
  });
});

describe("a page that cannot hold the zone", () => {
  it("says before anything is sent that it carries its last tracé, by the card, a second tap and Enter", async () => {
    const full = Array.from({ length: 300 }, (_, index) => trace(1000 + index, [at(10, 480), at(12, 480)], { itemId: OTHER_ITEM }));
    const { state } = await startFill({}, double({ pages: [page({ traces: full })] }));
    tap(600, 150);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    const reason = "Cette page porte déjà le nombre maximal de tracés : retirez-en avant de prendre cette zone.";
    expect(screen.getByTestId("mesures-main-place")).toHaveTextContent(reason);
    expect(within(card()).getByRole("button", { name: "Prendre cette zone" })).toBeDisabled();
    tap(600, 150);
    expect(notice()).toHaveTextContent(reason);
    fireEvent.click(within(notice()).getByRole("button", { name: "Fermer" }));
    fireEvent.keyDown(surface(), { key: "Enter" });
    expect(notice()).toHaveTextContent(reason);
    expect(state.commands).toEqual([]);
    expect(zones()).toHaveLength(1);
  });

  it("says that its points have no room left for the zone's outline", async () => {
    // Twenty runs of 1,000 points each: the page's 20,000 points are spent, though it holds few tracés.
    const long = Array.from({ length: 20 }, (_, row) => trace(2000 + row, Array.from({ length: 1000 }, (_, index) => at(10 + index * 0.9, 470 + row)),
      { itemId: OTHER_ITEM }));
    const { state } = await startFill({}, double({ pages: [page({ traces: long })] }));
    tap(600, 150);
    expect(screen.getByTestId("mesures-main-place"))
      .toHaveTextContent("Cette page n’a plus la place pour le contour de cette zone : retirez des tracés, ou tracez la zone à la main en moins de points.");
    fireEvent.keyDown(surface(), { key: "Enter" });
    expect(state.commands).toEqual([]);
  });
});

describe("by the keyboard, a pen and a finger", () => {
  it("moves a pointer with the arrows, finds the zone under it by Space and takes it by Enter", async () => {
    const { state, pageFrame } = await startFill();
    const key = (name: string, shiftKey = false) => fireEvent.keyDown(surface(), { key: name, shiftKey });
    // From the middle of the frame (500, 250), outside every room: up 100 points, right 11.
    for (let step = 0; step < 10; step += 1) key("ArrowUp", true);
    key("ArrowRight", true);
    key("ArrowRight");
    expect(screen.getByTestId("mesures-main-reticule")).toHaveStyle({ left: "51.1%", top: "30%" });
    expect(vi.mocked(pageFrame.centre)).toHaveBeenCalledTimes(12);
    expect(vi.mocked(drawnSurfaceAt)).not.toHaveBeenCalled();
    key(" ");
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    expect(state.commands).toEqual([]);
    key("Enter");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 6,22 m²"));
    // In the next room, Space twice: the first finds, the second, the pointer being in the zone shown, takes.
    for (let step = 0; step < 25; step += 1) key("ArrowRight", true);
    key(" ");
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 9,33 m²/);
    key(" ");
    await waitFor(() => expect(state.commands).toHaveLength(2));
    // Backspace takes nothing back here, and says nothing of a point.
    key("Backspace");
    expect(announced()).not.toHaveTextContent("point");
  });

  it("takes nothing by a key held down: the repeats of Space and of Enter find no zone and take none", async () => {
    const { state } = await startFill();
    const held = (name: string) => fireEvent.keyDown(surface(), { key: name, repeat: true });
    // The pointer in room A (511, 150), as above.
    for (let step = 0; step < 10; step += 1) fireEvent.keyDown(surface(), { key: "ArrowUp", shiftKey: true });
    fireEvent.keyDown(surface(), { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(surface(), { key: " " });
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    // Its repeats, however long the key is held (the harness's clock gives each a second), and Enter's.
    held(" ");
    held(" ");
    held("Enter");
    expect(zones()).toHaveLength(1);
    expect(state.commands).toEqual([]);
    // Enter held from a room without a zone shown finds it, and its repeats do not take it.
    fireEvent.keyDown(surface(), { key: "Escape" });
    fireEvent.keyDown(surface(), { key: "Enter" });
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    held("Enter");
    expect(state.commands).toEqual([]);
    // Pressed anew, it takes.
    fireEvent.keyDown(surface(), { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
  });

  it("takes a pen's and a finger's taps as a mouse's, and lets fingers only navigate once a pen is seen", async () => {
    const { state } = await startFill();
    tap(600, 150, "touch");
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    // The pen presses beside the room, slides into it and lifts there: where it lifts is the tap.
    pointerEvent(surface(), "pointerdown", { pointerId: 2, pointerType: "pen", clientX: 480, clientY: 150 });
    pointerEvent(surface(), "pointermove", { pointerId: 2, pointerType: "pen", clientX: 560, clientY: 150 });
    pointerEvent(surface(), "pointerup", { pointerId: 2, pointerType: "pen", clientX: 560, clientY: 150 });
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 6,22 m²"));
    // A finger now moves the plan: its tap finds nothing, and says why once.
    tap(800, 200, "touch");
    expect(zones()).toHaveLength(0);
    expect(notice()).toHaveTextContent("Le stylet est en service : le doigt déplace le plan");
    tap(800, 200, "pen");
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 9,33 m²/);
  });
});

describe("the scale of the page", () => {
  it("is posed first on a page without a usable one; declined, the zone reads « Sans échelle » before and after the take", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.");
    expect(fillButton()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(card()).getByRole("button", { name: "Remplir sans échelle" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · Sans échelle/);
    tap(600, 150);
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · Sans échelle"));
    expect(state.commands).toHaveLength(1);
    // Taken without a value: the page's scale is offered beside what was added, as for a run taken.
    expect(within(card()).getByRole("button", { name: "Poser l’échelle" })).toBeInTheDocument();
  });

  it("goes on with the tool once the scale is posed, the zone read at it", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    tap(500, 100);
    tap(700, 100);
    fireEvent.change(await screen.findByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    await waitFor(() => expect(fillButton()).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    // 3,53 m typed for 200 points of paper is 1/50,03.
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,23 m²/);
    expect(state.commands).toHaveLength(1);
  });

  it("is offered to be posed first on a page not read yet, where the zone's surface is said to come once taken", async () => {
    const { state, client } = double({ pages: [] });
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    expect(within(card()).getByRole("button", { name: "Poser l’échelle d’abord" })).toBeInTheDocument();
    tap(600, 150);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · surface lue une fois la zone prise/);
    expect(within(card()).queryByRole("button", { name: "Poser l’échelle d’abord" })).not.toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre cette zone" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].seen_revision).toBe(0);
    // The double's new page has no scale of its own: the surface taken says so.
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · Sans échelle"));
  });
});

describe("a room open by a door", () => {
  it("shows the zone it leaks into with its surface, both rooms, before anything is taken", async () => {
    const { state } = await startFill();
    tap(150, 350);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 14,00 m²/);
    expect(zoneCorners()).toEqual(cornersOf(ROOMS_CD));
    // The whole sheet is in view: nothing more to look at.
    expect(screen.queryByTestId("mesures-main-zone-hors-vue")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("says when the zone reaches beyond the part of the plan in view, without moving the plan, and still takes it on the member's word", async () => {
    // A frame 300 pixels wide over the sheet's left: room D reaches to x = 400.
    const narrow = floorFrame({ frame: { width: 300, height: 500 } });
    const { state } = await startFill({ frame: narrow });
    vi.mocked(narrow.centre).mockClear();
    tap(150, 350);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 14,00 m²/);
    expect(screen.getByTestId("mesures-main-zone-hors-vue"))
      .toHaveTextContent("Cette zone dépasse la partie visible du plan : dézoomez ou déplacez le plan pour la voir en entier avant de la prendre.");
    expect(narrow.centre).not.toHaveBeenCalled();
    // A room wholly in view says nothing of it.
    cleanup();
    await startFill({ frame: floorFrame({ frame: { width: 450, height: 500 } }) });
    tap(150, 350);
    expect(screen.queryByTestId("mesures-main-zone-hors-vue")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });
});

describe("a command that does not go through", () => {
  const lost = () => new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);

  it("keeps the zone after a lost answer, and a second tap sends the very same command, which the server replays", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    // The server applies the command; its answer is lost.
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    tap(600, 150);
    expect(await screen.findByText("Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    expect(zones()).toHaveLength(1);
    state.answer = null;
    tap(600, 150);
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 6,22 m²"));
    expect(state.pages[0].traces).toHaveLength(1);
    expect(zones()).toHaveLength(0);
  });

  it("sends the very same command by « Réessayer » of the notice after a lost answer", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async () => {
      throw lost();
    };
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    tap(600, 150);
    await waitFor(() => expect(notice()).toHaveTextContent("Le tracé n’a pas pu être enregistré"));
    state.answer = apply;
    fireEvent.click(within(notice()).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 6,22 m²"));
    expect(state.pages[0].traces).toHaveLength(1);
    expect(zones()).toHaveLength(0);
  });

  it("says a zone written under a lost answer already saved when it is let go then taken anew, and lets it go: the page read again carries it", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    // The server applies the command; its answer is lost.
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    tap(600, 150);
    await waitFor(() => expect(notice()).toHaveTextContent("Le tracé n’a pas pu être enregistré"));
    // Escape lets the zone go, and the command held with it: the next take is a new command, of the revision seen before.
    fireEvent.keyDown(surface(), { key: "Escape" });
    expect(zones()).toHaveLength(0);
    state.answer = null;
    tap(600, 150);
    expect(card()).toHaveTextContent(/^Zone sélectionnée · 6,22 m²/);
    tap(600, 150);
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].intent_key).not.toBe(state.commands[0].intent_key);
    // The server refuses it as stale; the page read again carries the room: said, the zone let go, nothing added.
    await waitFor(() => expect(notice()).toHaveTextContent("Ce tracé était déjà enregistré : il n’est pas posé une seconde fois."));
    expect(zones()).toHaveLength(0);
    expect(state.pages[0].traces).toHaveLength(1);
    // And the room, tapped again, is measured.
    tap(600, 150);
    expect(notice()).toHaveTextContent("Ce point est dans une surface déjà mesurée pour ce poste.");
    expect(state.commands).toHaveLength(2);
    await openPanel();
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("6,22m²1 tracé compté");
  });

  it("keeps the zone on a stale page and under a refusal, each said; taken again, it goes through", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async () => ({ outcome: "stale", revision: 2 });
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre cette zone" }));
    expect(await screen.findByText("Les tracés de cette page ont changé : relisez-les avant de continuer.")).toBeInTheDocument();
    expect(zones()).toHaveLength(1);
    state.answer = async () => {
      throw new TakeoffApiError("Cette page porte trop de tracés ou des tracés trop détaillés : supprimez-en ou simplifiez-les.", 400, null,
        "TAKEOFF_TRACES_LIMIT_EXCEEDED");
    };
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Prendre cette zone" })).toBeEnabled());
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre cette zone" }));
    expect(await screen.findByText("Cette page porte trop de tracés ou des tracés trop détaillés : supprimez-en ou simplifiez-les.")).toBeInTheDocument();
    expect(zones()).toHaveLength(1);
    state.answer = apply;
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Prendre cette zone" })).toBeEnabled());
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre cette zone" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Zone ajoutée · 6,22 m²"));
    expect(state.pages[0].traces).toHaveLength(1);
  });

  it("answers a tap, Enter and Escape made while the zone is saved: said, the zone as sent", async () => {
    const { state, client } = double({ pages: [page()] });
    let answer: (() => void) | null = null;
    state.answer = (command) => new Promise((resolve) => {
      answer = () => resolve({ outcome: "applied", revision: command.seen_revision + 1 });
    });
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    tap(600, 150);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    for (const again of [() => tap(800, 200), () => fireEvent.keyDown(surface(), { key: "Enter" }), () => fireEvent.keyDown(surface(), { key: "Escape" })]) {
      again();
      expect(notice()).toHaveTextContent("Une modification est en cours d’enregistrement : réessayez dans un instant.");
      fireEvent.click(within(notice()).getByRole("button", { name: "Fermer" }));
    }
    expect(zones()).toHaveLength(1);
    expect(fillButton()).toHaveAttribute("aria-pressed", "true");
    expect(state.commands).toHaveLength(1);
    await act(async () => answer!());
  });

  it("leaves no tool on after a read of the tracés that failed", async () => {
    const { client } = double({ pages: [page()] });
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    await openPanel();
    fireEvent.click(fillButton());
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    (client.read as unknown as { mockRejectedValueOnce: (error: Error) => void }).mockRejectedValueOnce(new Error("réseau"));
    tap(600, 150);
    fireEvent.click(await within(screen.getByTestId("mesures-main-panneau")).findByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(fillButton()).toHaveAttribute("aria-pressed", "false");
    expect(zones()).toHaveLength(0);
    // Turned on again, it answers: the room taken is measured.
    fireEvent.click(fillButton());
    await waitFor(() => expect(card()).toHaveTextContent("Touchez l’intérieur d’une pièce dessinée"));
    tap(600, 150);
    expect(notice()).toHaveTextContent("Ce point est dans une surface déjà mesurée pour ce poste.");
  });
});

describe("a zone taken", () => {
  it("is a surface as any other: chosen on the plan by its edge, said « zone remplie », removed and laid again as it was", async () => {
    const filled = trace(1, ROOM_A, { kind: "surface", origin: "drawing" });
    const { state, client } = double({ pages: [page({ traces: [filled] })] });
    mount(client, { target: surfaceTarget, frame: floorFrame() });
    fireEvent.click(await screen.findByTestId("mesures-main-cible"));
    const chosen = screen.getByRole("group", { name: "Tracé 1 sélectionné" });
    expect(chosen).toHaveTextContent("6,22 m² · zone remplie");
    fireEvent.click(within(chosen).getByRole("button", { name: "Retirer" }));
    const dialog = await screen.findByRole("dialog", { name: "Retirer le tracé 1" });
    expect(dialog).toHaveTextContent("6,22 m², page vérifiée · 1/50, zone remplie.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé retiré · 6,22 m²"));
    fireEvent.click(within(notice()).getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ type: "add", item_id: ITEM, kind: "surface", origin: "drawing", points: ROOM_A });
  });
});
