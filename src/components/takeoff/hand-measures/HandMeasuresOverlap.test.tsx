import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

// A tracé about to be kept over one already kept on its page, for any poste: the warning that names the poste and the
// common part, shown on the plan, and the member's choices. Fictional geometry on the harness's page (1000 × 500 points
// at 1/50: 5 cm is 1 mm of paper, 2,83 points; 100 points are 1,76 m). Ways it could mislead:
// - a warning for two pipes side by side, or where two runs cross (a flood the member learns to ignore);
// - a tracé kept twice without a word, or kept « quand même » with no reason for another poste;
// - « Retirer la partie commune » keeping too much or too little;
// - a zone filled over its own poste's surface kept after all.

import { lengthInPoints } from "@/lib/takeoff/plan-traces/geometry";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

import {
  ITEM, OTHER_ITEM, OTHER_ITEM_LABEL, SIZE, at, card, double, frame, mount, page, setUpHandMeasuresTests, surfaceTarget, tap, trace,
} from "./HandMeasures.test-utils";

setUpHandMeasuresTests();

/** One millimetre of paper, in page points (the harness's sheet: a point is a pixel). */
const MM = 1 / MM_PER_POINT;
const choice = () => screen.findByRole("group", { name: "Chevauchement avec un tracé déjà retenu" });
const lengthTool = async () => fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
/** A run traced by hand from point to point, ended with « Terminer ». */
const traceRun = (...points: Array<[number, number]>) => {
  for (const [x, y] of points) tap(x, y);
  fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
};
const added = (command: { gestures: Array<{ type: string }> }) => command.gestures.flatMap((gesture) =>
  (gesture.type === "add" ? [gesture as { type: "add"; id: string; item_id: string; points: Array<{ x: number; y: number }> }] : []));

// Runs at y = 400, far from the harness's printed stroke, so no vertex snaps.
const otherRun = trace(9, [at(200, 400), at(800, 400)], { itemId: OTHER_ITEM });

describe("a length over a tracé already kept", () => {
  it("warns before keeping it: the other poste named with the length in common, the common part on the plan", async () => {
    const { state, client } = double({ pages: [page({ traces: [otherRun] })] });
    mount(client);
    await lengthTool();
    traceRun([300, 400], [600, 400]);
    const warning = await choice();
    expect(warning).toHaveTextContent("Ce tracé recouvre 5,29 m déjà retenus sur cette page.");
    expect(within(warning).getByTestId("mesures-main-chevauchement-poste")).toHaveTextContent(`${OTHER_ITEM_LABEL} · 5,29 m en commun`);
    expect(screen.getByTestId("mesures-main-chevauchement")).toBeInTheDocument();
    expect(screen.getAllByTestId("mesures-main-chevauchement-part")).toHaveLength(1);
    expect(state.commands).toEqual([]);
    // « Annuler »: nothing kept, the stroke still there to change or end again.
    fireEvent.click(within(warning).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("group", { name: "Chevauchement avec un tracé déjà retenu" })).not.toBeInTheDocument();
    expect(card()).toHaveTextContent("2 points");
    expect(state.commands).toEqual([]);
  });

  it("is kept « quand même » only with a reason when another poste is concerned, the reason sent with it", async () => {
    const { state, client } = double({ pages: [page({ traces: [otherRun] })] });
    mount(client);
    await lengthTool();
    traceRun([300, 400], [600, 400]);
    const warning = await choice();
    const keep = within(warning).getByRole("button", { name: "Retenir quand même" });
    expect(keep).toBeDisabled();
    fireEvent.click(within(warning).getByRole("button", { name: "Autre lot" }));
    fireEvent.click(keep);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const [add] = added(state.commands[0]!);
    expect(state.commands[0]!.overlaps_accepted).toEqual([{ id: add!.id, reason: "autre_lot" }]);
    await waitFor(() => expect(state.pages[0]!.traces).toHaveLength(2));
  });

  it("does not warn for a pipe 5 cm beside it at 1/50, nor for a run that crosses it", async () => {
    const { state, client } = double({ pages: [page({ traces: [otherRun] })] });
    mount(client);
    await lengthTool();
    traceRun([300, 400 + MM], [700, 400 + MM]);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]!.overlaps_accepted).toBeUndefined();
    await waitFor(() => expect(state.pages[0]!.traces).toHaveLength(2));
    traceRun([500, 300], [500, 480]);
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(screen.queryByRole("group", { name: "Chevauchement avec un tracé déjà retenu" })).not.toBeInTheDocument();
    await waitFor(() => expect(state.pages[0]!.traces).toHaveLength(3));
  });

  it("« Retirer la partie commune » keeps what the other tracé does not measure, as many tracés as pieces", async () => {
    const inside = trace(8, [at(400, 400), at(600, 400)], { itemId: OTHER_ITEM });
    const { state, client } = double({ pages: [page({ traces: [inside] })] });
    mount(client);
    await lengthTool();
    traceRun([100, 400], [900, 400]);
    const warning = await choice();
    // 800 points less 200 in common: 600 points, 10,58 m at 1/50.
    expect(within(warning).getByTestId("mesures-main-chevauchement-reste")).toHaveTextContent("Sans la partie commune, il reste 10,58 m.");
    fireEvent.click(within(warning).getByRole("button", { name: "Retirer la partie commune" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const pieces = added(state.commands[0]!);
    expect(pieces).toHaveLength(2);
    expect(pieces.reduce((sum, piece) => sum + lengthInPoints(piece.points, SIZE), 0)).toBeCloseTo(600, 3);
    expect(state.commands[0]!.overlaps_accepted).toBeUndefined();
    await waitFor(() => expect(state.pages[0]!.traces).toHaveLength(3));
  });

  it("checks the pieces of a cut again: a run that doubles back leaves pieces over each other, said before anything is sent", async () => {
    // Another poste's run from 15 to 25 mm of paper; this one goes 0 → 40 mm and comes back to 0.
    const middle = trace(6, [at(200 + 15 * MM, 400), at(200 + 25 * MM, 400)], { itemId: OTHER_ITEM });
    const { state, client } = double({ pages: [page({ traces: [middle] })] });
    mount(client);
    await lengthTool();
    traceRun([200, 400], [200 + 40 * MM, 400], [200, 400]);
    fireEvent.click(within(await choice()).getByRole("button", { name: "Retirer la partie commune" }));
    // The way back's first piece (15 → 0 mm) lies over the way out's (0 → 15 mm): this poste, 0,75 m at 1/50.
    await waitFor(() => expect(screen.getByTestId("mesures-main-chevauchement-poste")).toHaveTextContent("Ce poste · 0,75 m en commun"));
    expect(state.commands).toEqual([]);
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
  });

  it("warns of a run traced twice for this poste, kept without a reason", async () => {
    const own = trace(7, [at(200, 400), at(800, 400)]);
    const { state, client } = double({ pages: [page({ traces: [own] })] });
    mount(client);
    await lengthTool();
    traceRun([300, 400], [600, 400]);
    const warning = await choice();
    expect(within(warning).getByTestId("mesures-main-chevauchement-poste")).toHaveTextContent("Ce poste · 5,29 m en commun");
    expect(within(warning).queryByRole("group", { name: "Pourquoi le retenir quand même ?" })).not.toBeInTheDocument();
    // Nothing left once the common part is taken out: not offered.
    expect(within(warning).queryByRole("button", { name: "Retirer la partie commune" })).not.toBeInTheDocument();
    fireEvent.click(within(warning).getByRole("button", { name: "Retenir quand même" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]!.overlaps_accepted).toEqual([{ id: added(state.commands[0]!)[0]!.id, reason: null }]);
    expect(added(state.commands[0]!)[0]!.item_id).toBe(ITEM);
  });

  it("is let go by Escape, the stroke kept", async () => {
    const { state, client } = double({ pages: [page({ traces: [otherRun] })] });
    mount(client);
    await lengthTool();
    traceRun([300, 400], [600, 400]);
    await choice();
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Chevauchement avec un tracé déjà retenu" })).not.toBeInTheDocument();
    expect(card()).toHaveTextContent("2 points");
    expect(state.commands).toEqual([]);
  });

  it("says so when a tracé kept meanwhile makes the server answer « overlap », nothing written, the stroke kept", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    // Another member keeps a run there between this screen's read and its command.
    state.answer = async (command) => {
      state.pages[0]!.traces.push(otherRun);
      state.answer = null;
      return apply(command);
    };
    mount(client);
    await lengthTool();
    traceRun([300, 400], [600, 400]);
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(SAY.overlapMeanwhile));
    expect(state.pages[0]!.traces).toEqual([otherRun]);
    expect(card()).toHaveTextContent("2 points");
    // Ended again, on the page read again: the warning.
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await choice()).toHaveTextContent(OTHER_ITEM_LABEL);
  });
});

describe("a surface over a surface already kept", () => {
  /** A room of 200 × 100 points drawn by its four walls, for « Remplir une zone ». */
  const room: DrawnStrokes = { pageSize: SIZE, count: 4, segments: new Float32Array([500, 100, 700, 100, 700, 100, 700, 200, 700, 200, 500, 200,
    500, 200, 500, 100]), styleOf: new Uint32Array(4), subpathOf: Uint32Array.from([0, 1, 2, 3]),
  styles: [{ color: "#000000", width: 0.5, dashed: false, layer: null }] };
  const fillAt = async (x: number, y: number) => {
    fireEvent.click(await screen.findByRole("button", { name: "Remplir une zone" }));
    await waitFor(() => expect(card()).toHaveTextContent(SAY.fillHelp));
    tap(x, y);
  };

  it("refuses a zone filled over this poste's own surface, as before", async () => {
    const own = trace(6, [at(520, 120), at(680, 120), at(680, 180), at(520, 180)], { kind: "surface" });
    const { state, client } = double({ pages: [page({ traces: [own] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, { status: "read", strokes: room }) });
    await fillAt(510, 110);
    expect(card()).toHaveTextContent(SAY.fillOverlap);
    expect(within(card()).getByRole("button", { name: "Enregistrer la zone" })).toBeDisabled();
    expect(screen.queryByRole("group", { name: "Chevauchement avec un tracé déjà retenu" })).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("refuses a surface traced by hand over this poste's own surface, as a zone filled there, the outline kept", async () => {
    const own = trace(4, [at(100, 300), at(300, 300), at(300, 450), at(100, 450)], { kind: "surface" });
    const { state, client } = double({ pages: [page({ traces: [own] })] });
    mount(client, { target: surfaceTarget });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une surface" }));
    traceRun([150, 320], [280, 320], [280, 430], [150, 430]);
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent(SAY.fillOverlap));
    // No « quand même »: no warning to choose from, nothing sent, the outline still there to change.
    expect(screen.queryByRole("group", { name: "Chevauchement avec un tracé déjà retenu" })).not.toBeInTheDocument();
    expect(card()).toHaveTextContent("4 points");
    expect(state.commands).toEqual([]);
  });

  it("warns of a zone over another poste's surface, and cuts it to what that one does not measure", async () => {
    const half = trace(5, [at(500, 100), at(600, 100), at(600, 200), at(500, 200)], { kind: "surface", itemId: OTHER_ITEM });
    const { state, client } = double({ pages: [page({ traces: [half] })] });
    mount(client, { target: surfaceTarget, frame: frame({}, { status: "read", strokes: room }) });
    await fillAt(650, 150);
    fireEvent.click(within(card()).getByRole("button", { name: "Enregistrer la zone" }));
    const warning = await choice();
    expect(warning).toHaveTextContent("Cette surface recouvre 3,11 m² déjà retenus sur cette page.");
    expect(within(warning).getByTestId("mesures-main-chevauchement-poste")).toHaveTextContent(`${OTHER_ITEM_LABEL} · 3,11 m² en commun`);
    fireEvent.click(within(warning).getByRole("button", { name: "Retirer la partie commune" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const [piece] = added(state.commands[0]!);
    // The room's other half: 100 × 100 points.
    expect(piece!.points.map((point) => [Math.round(point.x * SIZE.width), Math.round(point.y * SIZE.height)]).sort())
      .toEqual([[600, 100], [600, 200], [700, 100], [700, 200]]);
  });
});
