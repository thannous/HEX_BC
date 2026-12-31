import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vitest";

// The hand measures of a length poste on its plan: the tools, the layer, the stroke's controls and the panel over a
// tracés' reader double and a page frame whose printed strokes are a small synthetic set. Ways they could mislead,
// written with the screen:
// - a stroke lost by a stale page, a refusal or a network failure, or sent again under another intention key;
// - a value shown for the stroke in progress where the page has no usable scale, or no way to pose one;
// - a tap through to the marks swallowed while no hand tool is on; a key acting in a field;
// - « retenir » sending anything, or prefilled where the entry is not offered; an entry contradicting the tracés unsaid;
// - a member who may only read, or a poste sent to the estimate, offered a tool.

import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresPanel } from "@/components/takeoff/hand-measures/HandMeasuresPanel";
import { useHandTip } from "./handMeasuresContext";
import { HandMeasuresScope, useHandMeasures } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import type { CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { Workspace, WorkspaceToolbar } from "@/components/workspace";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { readLabelBlocks } from "@/lib/takeoff/vectors/labels";
import { planTraceCommandSchema } from "@/lib/takeoff/plan-traces/api-contracts";
import type { DrawnStrokes, DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";

import {
  PROJECT, ITEM, OTHER_ITEM, VIEWER, COLLEAGUE, PLAN, target, at, double, strokes, frame, mount, tap, page, trace, card, openPanel, verified,
  setUpHandMeasuresTests,
} from "./HandMeasures.test-utils";

setUpHandMeasuresTests();

describe("« Créer et mesurer »", () => {
  it.each([["m", "Tracer une longueur"], ["m²", "Tracer une surface"]])("arms %s without writing a quantity", async (unit, name) => {
    const { state, client } = double({ pages: [page()] });
    const onTraceArmed = vi.fn();
    mount(client, { target: { ...target, unit }, armTrace: true, onTraceArmed });
    await waitFor(() => expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true"));
    expect(state.commands).toHaveLength(0);
    expect(onTraceArmed).toHaveBeenCalled();
  });

  it("asks for the scale before starting a trace on an unscaled page", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    mount(client, { armTrace: true });
    expect(await screen.findByRole("button", { name: "Tracer sans échelle" })).toBeEnabled();
    expect(state.commands).toHaveLength(0);
  });
});

describe("tracing a length", () => {
  function Pause() {
    const hand = useHandMeasures()!;
    return <button onClick={() => hand.setTool(null, "annotations")}>Annoter</button>;
  }

  it("suspends for an annotation and resumes the same vertices, without saving a partial length", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { children: <Pause /> });
    const trace = await screen.findByRole("button", { name: "Tracer une longueur" });
    fireEvent.click(trace);
    tap(100, 100);
    tap(300, 100, "pen");
    fireEvent.click(screen.getByRole("button", { name: "Annoter" }));
    expect(trace).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("mesures-main-trait")).toBeNull();
    fireEvent.keyDown(document.body, { key: "l" });
    expect(card()).toHaveTextContent("2 points - 3,53 m");
    expect(state.commands).toHaveLength(0);
    tap(400, 100);
    expect(card()).toHaveTextContent("3 points");
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler le tracé" }));
    fireEvent.click(screen.getByRole("button", { name: "Annoter" }));
    fireEvent.click(trace);
    expect(card()).toHaveTextContent("poser chaque point");
  });

  it("only resumes the points of « Tracer puis choisir » in that same tool", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client, { children: <Pause /> });
    const pick = await screen.findByRole("button", { name: "Tracer puis choisir" });
    const annotate = screen.getByRole("button", { name: "Annoter" });
    fireEvent.click(pick);
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(annotate);
    fireEvent.click(pick);
    expect(card()).toHaveTextContent("2 points - 3,53 m");
    fireEvent.click(annotate);
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent("poser chaque point");
    expect(state.commands).toEqual([]);
  });

  it("drops suspended points on a page switch even when returning to the original page", async () => {
    const { client } = double({ pages: [page()] });
    const { update } = mount(client, { children: <Pause /> });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    fireEvent.click(screen.getByRole("button", { name: "Annoter" }));
    update({ page: 2, frame: frame({ page: 2 }) });
    update({ page: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent("poser chaque point");
  });

  it("discards paused vertices if the unit changes while annotating", async () => {
    const { state, client } = double({ pages: [page()] });
    const { update } = mount(client, { children: <Pause /> });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(screen.getByRole("button", { name: "Annoter" }));
    update({ target: { ...target, unit: "m²" } });
    update({ target });
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent("poser chaque point");
    expect(state.commands).toEqual([]);
  });

  it("lays a vertex per tap, shows the stroke's value, and saves it at once when ended; the tool stays on", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    tap(100, 100);
    tap(300, 100, "pen");
    expect(card()).toHaveTextContent("2 points - 3,53 m");
    expect(screen.getAllByText("3,53 m").length).toBeGreaterThan(0);
    // A mouse over the plan: the stroke's next segment follows it, its value with it, and it is no vertex.
    fireEvent.pointerMove(screen.getByTestId("mesures-main-surface"), { clientX: 500, clientY: 100, pointerType: "mouse", buttons: 0 });
    await waitFor(() => expect(card()).toHaveTextContent("2 points - 7,06 m"));
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const [command] = state.commands;
    expect(command).toMatchObject({ command_version: 1, seen_revision: 2, page: { plan_logical_id: PLAN.logicalId, plan_file_id: PLAN.planFileId,
      plan_content_sha256: PLAN.contentSha256, page: 1 }, gestures: [{ type: "add", item_id: ITEM, kind: "length", origin: "hand",
      points: [at(100, 100), at(300, 100)] }] });
    // Read again: the tracé is listed with its value, and the next stroke may start.
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(state.reads).toBe(2);
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: /Mesures à la main/ })).toBeInTheDocument();
  });

  it("ends a stroke by a double tap, which lays no vertex of its own", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100, "touch");
    tap(300, 100, "touch");
    tap(302, 101, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(100, 100), at(300, 100)] });
  });

  it("takes the last vertex back, cancels the stroke, then leaves the tool with Escape", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    tap(300, 300);
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler le dernier point" }));
    expect(card()).toHaveTextContent("2 points");
    const surface = screen.getByTestId("mesures-main-surface");
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("is drawn by the keyboard alone: L, the arrows, Space to lay, Enter to end", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    await screen.findByRole("button", { name: "Tracer une longueur" });
    fireEvent.keyDown(document.body, { key: "l" });
    const surface = screen.getByTestId("mesures-main-surface");
    expect(surface).toHaveFocus();
    expect(surface).toHaveAccessibleDescription(/Espace : poser un point/);
    // The pointer starts at the middle of what the frame shows: (500, 250).
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(surface, { key: "ArrowRight" });
    fireEvent.keyDown(surface, { key: "ArrowDown" });
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(500, 250), at(511, 251)] });
  });

  it("snaps a vertex onto the printed stroke within a few pixels, and not once snapping is off", async () => {
    const { state, client } = double({ pages: [page()] });
    const { pageFrame } = mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    await waitFor(() => expect(pageFrame.drawnStrokes).toHaveBeenCalledTimes(1));
    await openPanel();
    await waitFor(() => expect(card()).not.toHaveTextContent("Lecture des traits du plan"));
    tap(150, 104);
    tap(250, 120);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(150, 100), at(250, 120)] });
    fireEvent.click(screen.getByRole("checkbox", { name: "Accrocher aux traits du plan" }));
    tap(150, 104);
    tap(250, 104);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ points: [at(150, 104), at(250, 104)] });
  });

  it("lets the pointer through to the counted marks while no hand tool is on", async () => {
    const { client } = double({ pages: [page()] });
    mount(client);
    await screen.findByRole("button", { name: "Tracer une longueur" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(screen.getByTestId("mesures-main-calque").className).toContain("pointer-events-none");
  });
});

describe("the scale of the page", () => {
  it("shows « Sans échelle » and lets the member pose one on a printed dimension", async () => {
    const { state, client } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    await openPanel();
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent(
      "Sans échelle : Ce plan n'a pas d'échelle lue : posez l'échelle à la main sur une cote connue.");
    expect(screen.getAllByText("Sans échelle").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Poser l'échelle" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.change(screen.getByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l'échelle" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "set_scale", from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" }]);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : échelle posée à la main - 1/50");
    expect(screen.getByRole("button", { name: "Reposer" })).toBeInTheDocument();
    expect(screen.getByText("3,53 m", { selector: "td" })).toBeInTheDocument();
    // The chip names the scale as a scale, not as the way the tracé was laid.
    expect(within(screen.getByTestId("mesures-main-calque")).getByText("3,53 m").parentElement).toHaveTextContent("3,53 m - échelle posée");
  });

  it("asks before removing the hand scale, saying what it does to the values", async () => {
    const hand = { from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" as const, setBy: VIEWER, setAt: "2026-12-08T09:00:00Z" };
    const { state, client } = double({ pages: [page({ scale: null, hand, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Retirer" }));
    const dialog = await screen.findByRole("dialog", { name: "Retirer l'échelle posée à la main" });
    expect(dialog).toHaveTextContent("Les valeurs de cette page qui reposent sur elle passent « Sans échelle », et une saisie retenue d'après elles ne correspondra plus aux tracés.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(state.commands).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Retirer" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer l'échelle" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "clear_scale" }]);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Sans échelle");
  });

    it("says a typed dimension's refusal before anything is sent", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    mount(client);
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Poser l'échelle" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.change(screen.getByLabelText("Longueur réelle de la cote"), { target: { value: "90000" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l'échelle" }));
    expect(await screen.findByText("L'échelle obtenue n'est pas plausible : vérifiez la longueur saisie et son unité.")).toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("offers no hand scale where the page's own is usable", async () => {
    const usable = double({ pages: [page()] });
    mount(usable.client);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : page vérifiée - 1/50");
    // The panel open: a hidden button would pass a query that ignores hidden content.
    await openPanel();
    expect(screen.queryByRole("button", { name: "Poser l'échelle" })).not.toBeInTheDocument();
  });

  it("reads the own scale of a page with no tracé yet before any stroke, and the stroke laid there has its value", async () => {
    const { state, client } = double();
    mount(client);
    await waitFor(() => expect(screen.getByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : page vérifiée - 1/50"));
    expect(state.probes).toEqual([1]);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    // 200 points of paper at 1/50, before anything is saved.
    expect(card()).toHaveTextContent("2 points - 3,53 m");
    expect(state.commands).toEqual([]);
    expect(state.probes).toEqual([1]);
  });

  it("reads it for a member who may only read too", async () => {
    const { state, client } = double({ edit: { allowed: false, reason: "forbidden" } });
    mount(client);
    await waitFor(() => expect(screen.getByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : page vérifiée - 1/50"));
    expect(state.probes).toEqual([1]);
  });

  it("offers the title block's ratio, or says why there is no scale, on a page with no tracé yet", async () => {
    const titleBlock = double();
    titleBlock.state.probeScale = { ...verified, status: "unverified", denominator: null, reason: "no_dimension_format_differs",
      cartouche: { denominator: 50, text: "1/50", labelled: true } };
    const { unmount } = mount(titleBlock.client);
    await openPanel();
    const panel = within(screen.getByTestId("mesures-main-panneau"));
    expect(await panel.findByText("Le cartouche indique 1/50, non vérifié par une cote.")).toBeInTheDocument();
    expect(panel.getByTestId("mesures-main-echelle")).toHaveTextContent("Sans échelle");
    // Posed in one gesture, its command registers the page, which then gives its scale itself.
    fireEvent.click(panel.getByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(panel.getByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : échelle posée à la main - 1/50"));
    expect(titleBlock.state.commands).toHaveLength(1);
    expect(titleBlock.state.commands[0]).toMatchObject({ seen_revision: 0, page: { page: 1 }, gestures: [{ type: "set_scale" }] });
    unmount();
    const none = double();
    none.state.probeScale = null;
    mount(none.client);
    await openPanel();
    await waitFor(() => expect(screen.getByTestId("mesures-main-echelle")).toHaveTextContent("Sans échelle"));
    expect(none.state.probes).toEqual([1]);
    expect(screen.getByRole("button", { name: "Poser l'échelle" })).toBeInTheDocument();
  });

  it("says a page without tracés gives its own scale with the first where it could not be read, and blocks nothing", async () => {
    const { state, client } = double();
    state.probeFails = true;
    mount(client);
    await waitFor(() => expect(state.reads).toBe(2));
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent(
      "L'échelle de cette page se lit avec son premier tracé : tracez, ou posez l'échelle sur une cote connue.");
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true"));
    // Asked once: no loop of readings.
    await act(async () => undefined);
    expect(state.probes).toEqual([1]);
    expect(state.reads).toBe(2);
  });
});

const SCALE_FIRST = "Cette page n'a pas d'échelle utilisable : posez-la d'abord sur une cote connue.";
const echelle = () => screen.getByTestId("mesures-main-echelle");
const heldPages = (state: ReturnType<typeof double>["state"]) => state.heldProbes.map((held) => held.page);

describe("the probe of a page with no tracé yet", () => {
  it("turns a tool asked while it reads on once it is answered, the scale asked first where the page has none", async () => {
    const { state, client } = double();
    // The first click can arrive as soon as the scale surface appears, before passive effects run.
    function FirstPoint() {
      const tool = useHandMeasures()?.tool;
      useLayoutEffect(() => {
        if (tool === "scale") tap(85, 400);
      }, [tool]);
      return null;
    }
    state.holdProbes = true;
    state.probeScale = null;
    mount(client, { children: <FirstPoint /> });
    await waitFor(() => expect(heldPages(state)).toEqual([1]));
    const traceTool = await screen.findByRole("button", { name: "Tracer une longueur" });
    fireEvent.click(traceTool);
    expect(traceTool).toHaveAttribute("aria-pressed", "false");
    await act(async () => state.heldProbes[0]!.release());
    await waitFor(() => expect(card()).toHaveTextContent(SCALE_FIRST));
    expect(within(card()).getByRole("button", { name: "Tracer sans échelle" })).toBeInTheDocument();
    expect(state.probes).toEqual([1]);
    tap(905, 400);
    expect(screen.getByLabelText("Longueur réelle de la cote")).toBeInTheDocument();
    expect(state.commands).toHaveLength(0);
  });

  it("lets a tool asked while it reads go on where it fails", async () => {
    const { state, client } = double();
    state.holdProbes = true;
    state.probeFails = true;
    mount(client);
    await waitFor(() => expect(heldPages(state)).toEqual([1]));
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    await act(async () => state.heldProbes[0]!.release());
    await waitFor(() => expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point"));
    expect(card()).not.toHaveTextContent(SCALE_FIRST);
  });

  it("asks the scale first on a page read without one, and not again once declined there", async () => {
    const { state, client } = double();
    state.probeScale = null;
    mount(client);
    await waitFor(() => expect(echelle()).toHaveTextContent("Sans échelle"));
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent(SCALE_FIRST);
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer sans échelle" }));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    fireEvent.click(screen.getByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour le sélectionner."));
    expect(card()).not.toHaveTextContent(SCALE_FIRST);
  });

  it("keeps each answer for its own page, whichever comes first", async () => {
    const { state, client } = double();
    state.holdProbes = true;
    const { update } = mount(client);
    await waitFor(() => expect(heldPages(state)).toEqual([1]));
    update({ page: 3, frame: frame({ page: 3 }) });
    await waitFor(() => expect(heldPages(state)).toEqual([1, 3]));
    await act(async () => state.heldProbes[1]!.release());
    await waitFor(() => expect(echelle()).toHaveTextContent("Échelle : page vérifiée - 1/50"));
    // Page 1's answer comes late, without a scale: page 3, shown, keeps its own.
    state.probeScale = null;
    await act(async () => state.heldProbes[0]!.release());
    expect(echelle()).toHaveTextContent("Échelle : page vérifiée - 1/50");
    // Back on page 1: its own answer, kept, and no reading again.
    update({ page: 1, frame: frame({ page: 1 }) });
    await waitFor(() => expect(echelle()).toHaveTextContent("Sans échelle"));
    expect(state.probes).toEqual([1, 3]);
  });

  it("lets the answer for the previous poste say nothing of the next one", async () => {
    const { state, client } = double();
    state.holdProbes = true;
    const { update } = mount(client);
    await waitFor(() => expect(heldPages(state)).toEqual([1]));
    update({ target: OTHER_TARGET });
    await waitFor(() => expect(heldPages(state)).toEqual([1, 1]));
    await act(async () => state.heldProbes[0]!.release());
    expect(echelle()).toHaveTextContent("L'échelle de cette page se lit avec son premier tracé");
    state.probeScale = null;
    await act(async () => state.heldProbes[1]!.release());
    await waitFor(() => expect(echelle()).toHaveTextContent("Sans échelle"));
  });

  it("gives way to the page a first command registered, whatever it answers later", async () => {
    const { state, client } = double();
    state.holdProbes = true;
    mount(client);
    await openPanel();
    await waitFor(() => expect(heldPages(state)).toEqual([1]));
    fireEvent.click(screen.getByRole("button", { name: "Poser l'échelle" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.change(screen.getByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l'échelle" }));
    await waitFor(() => expect(echelle()).toHaveTextContent("Échelle : échelle posée à la main - 1/50"));
    // Asked before the page was registered, it answers the plan's own reading: the registered page's scale stands.
    await act(async () => state.heldProbes[0]!.release());
    expect(echelle()).toHaveTextContent("Échelle : échelle posée à la main - 1/50");
    expect(echelle()).not.toHaveTextContent("page vérifiée");
  });

  it("is read again when « Tracer puis choisir » is asked after it failed, which never traces without a scale", async () => {
    const { state, client } = double();
    state.probeFails = true;
    mount(client);
    const pick = () => screen.getByRole("button", { name: "Tracer puis choisir" });
    await waitFor(() => expect(state.probes).toEqual([1]));
    await act(async () => undefined);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer puis choisir" }));
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent(
      "« Tracer puis choisir » demande une échelle sur cette page : L'échelle de cette page n'a pas pu être lue : réessayez.");
    expect(state.probes).toEqual([1, 1]);
    expect(pick()).toHaveAttribute("aria-pressed", "false");
    state.probeFails = false;
    fireEvent.click(pick());
    await waitFor(() => expect(pick()).toHaveAttribute("aria-pressed", "true"));
    expect(state.probes).toEqual([1, 1, 1]);
    tap(100, 100);
    tap(300, 100);
    expect(card()).toHaveTextContent("3,53 m");
  });
});

describe("following a printed line", () => {
  it("montre le raccord sous l’étiquette avant de prendre la longueur", async () => {
    const { state, client } = double({ pages: [page()] });
    const ink = { ...strokes(), segments: new Float32Array([100, 100, 232, 100, 268, 100, 400, 100]) };
    const labels = readLabelBlocks([{ x: 230, y: 103, angle: 0, height: 8, width: 40, str: "EF DN 22" }]);
    mount(client, { frame: frame({ printedLabels: async () => ({ status: "read", labels, lines: ["EF DN 22"] }) },
      { status: "read", strokes: ink }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(151, 100, "touch");
    expect(card()).toHaveTextContent("5,29 m");
    expect(card()).toHaveTextContent("1 passage sous texte");
    expect(screen.getByTestId("mesures-main-raccord")).toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("selects the run under a tap, takes it on a second tap there, with an « Annuler » that removes it", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour le sélectionner."));
    tap(250, 110, "touch");
    expect(card()).toHaveTextContent("Trait sélectionné - 8,82 m");
    expect(screen.getAllByTestId("mesures-main-selection")).toHaveLength(1);
    expect(state.commands).toEqual([]);
    tap(250, 104, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ type: "add", origin: "drawing",
      points: [at(100, 100), at(400, 100), at(400, 300)] });
    // 500 points of paper at 1/50.
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("Parcours ajouté - 8,82 m");
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toEqual([{ type: "remove", id: state.commands[0].gestures[0]!.type === "add"
      ? (state.commands[0].gestures[0] as { id: string }).id : "" }]);
  });

  it("refuses the same run taken again for this poste, shows its tracé and leaves the total as it was", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(250, 110, "touch");
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Parcours ajouté - 8,82 m"));
    // Taken again from its other leg.
    tap(400, 280, "touch");
    tap(400, 280, "touch");
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Ce parcours est déjà mesuré pour ce poste."));
    expect(state.commands).toHaveLength(1);
    await openPanel();
    expect(screen.getByTestId("mesures-main-trace")).toHaveAttribute("aria-current", "true");
    // The total is the one run's.
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("8,82m1 tracé compté");
    // Over it, a mouse previews nothing: one chip, the tracé's own.
    fireEvent.pointerMove(screen.getByTestId("mesures-main-surface"), { clientX: 250, clientY: 102, pointerType: "mouse", buttons: 0 });
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(within(screen.getByTestId("mesures-main-calque")).getAllByText("8,82 m")).toHaveLength(1);
  });

  it("takes for this poste a run another poste already has once the member keeps it, with a reason", async () => {
    const { state, client } = double({ pages: [page({ traces: [trace(9, [at(100, 100), at(400, 100), at(400, 300)],
      { itemId: OTHER_ITEM, origin: "drawing" })] })] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(250, 110, "touch");
    tap(250, 110, "touch");
    // Warned first: the other poste named, nothing sent.
    const choice = await screen.findByRole("group", { name: "Chevauchement avec un tracé déjà retenu" });
    expect(choice).toHaveTextContent("Réseau ECS fictif - 8,82 m en commun");
    expect(state.commands).toEqual([]);
    expect(within(choice).getByRole("button", { name: "Retenir quand même" })).toBeDisabled();
    fireEvent.click(within(choice).getByRole("button", { name: "Réseau différent superposé" }));
    fireEvent.click(within(choice).getByRole("button", { name: "Retenir quand même" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ type: "add", item_id: ITEM, origin: "drawing" });
    expect(state.commands[0].overlaps_accepted).toEqual([{ id: state.commands[0].gestures[0].type === "add" ? state.commands[0].gestures[0].id : "",
      reason: "reseau_superpose" }]);
    await waitFor(() => expect(state.pages[0].traces).toHaveLength(2));
  });

  it("previews the run under a mouse before the click", async () => {
    const { client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    fireEvent.pointerMove(screen.getByTestId("mesures-main-surface"), { clientX: 250, clientY: 102, pointerType: "mouse", buttons: 0 });
    expect(await screen.findByText("8,82 m")).toBeInTheDocument();
  });

  it("keeps a single preview for the same geometry and clears it when the pointer leaves", async () => {
    const { client } = double({ pages: [page()] });
    const renders: Array<string | undefined> = [];
    let move: ReturnType<typeof useHandTip>["hover"] | undefined;
    const Probe = () => {
      const tip = useHandTip();
      move = tip.hover;
      renders.push(tip.preview ? JSON.stringify(tip.preview.points) : undefined);
      return null;
    };
    mount(client, { children: <Probe /> });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    act(() => move!(at(240, 100)));
    expect(renders.at(-1)).toBeTruthy();
    renders.length = 0;
    for (const x of [241, 245, 248, 250]) act(() => move!(at(x, 100)));
    expect(renders).toEqual([]);
    act(() => move!(null));
    expect(renders).toEqual([undefined]);
  });

  it.each([false, true])("honours the last pointer while reading the strokes, leave=%s", async left => {
    const { client } = double({ pages: [page()] });
    const data = Promise.withResolvers<DrawnStrokesReading>();
    let move: ReturnType<typeof useHandTip>["hover"] | undefined;
    const Probe = () => {
      move = useHandTip().hover;
      return null;
    };
    mount(client, { frame: frame({ drawnStrokes: () => data.promise }), children: <Probe /> });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    act(() => move!(at(240, 100)));
    if (left) act(() => move!(null));
    await act(async () => data.resolve({ status: "read", strokes: strokes() }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    if (left) expect(screen.queryByText("8,82 m")).toBeNull();
    else expect(await screen.findByText("8,82 m")).toBeVisible();
  });

  it("uses the current reader if the first mouse frame runs after the index arrives", async () => {
    const { client } = double({ pages: [page()] });
    const data = Promise.withResolvers<DrawnStrokesReading>();
    let move: ReturnType<typeof useHandTip>["hover"] | undefined;
    const Probe = () => {
      move = useHandTip().hover;
      return null;
    };
    mount(client, { frame: frame({ drawnStrokes: () => data.promise }), children: <Probe /> });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    const queued = move!;
    await act(async () => data.resolve({ status: "read", strokes: strokes() }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    expect(move).toBe(queued);
    act(() => queued(at(240, 100)));
    expect(await screen.findByText("8,82 m")).toBeVisible();
  });

  it("uses the current zoom for both the follow preview and the tap", async () => {
    const { state, client } = double({ pages: [page()] });
    const sheet = frame();
    let zoom = 1;
    sheet.latest = () => ({ ...sheet, scale: zoom });
    mount(client, { frame: sheet });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    const surface = screen.getByTestId("mesures-main-surface");
    const move = (x: number) => fireEvent.pointerMove(surface, { clientX: x, clientY: 105, pointerType: "mouse", buttons: 0 });
    move(250);
    expect(await screen.findByText("8,82 m")).toBeInTheDocument();
    // Five page points are now ten screen pixels, outside the mouse's six-pixel tolerance.
    zoom = 2;
    move(251);
    await waitFor(() => expect(screen.queryByText("8,82 m")).not.toBeInTheDocument());
    tap(251, 105);
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("Aucun trait sous ce point.");
    expect(state.commands).toEqual([]);
  });

  it("says when a tap meets no stroke, a fine pointer needing to be close", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(250, 115, "mouse");
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("Aucun trait sous ce point.");
    expect(state.commands).toEqual([]);
  });

  it("says a page too dense or without strokes, and sends to tracing", async () => {
    const { client } = double({ pages: [page()] });
    mount(client, { frame: frame({}, { status: "too_dense", refusal: "Ce plan est trop chargé pour suivre ses traits d'un clic : tracez par-dessus.", limit: 10 }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    expect(await within(card()).findByText("Ce plan est trop chargé pour suivre ses traits d'un clic : tracez par-dessus.")).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer une longueur" }));
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    cleanup();
    mount(double({ pages: [page()] }).client, { frame: frame({}, { status: "read", strokes: { ...strokes(), count: 0,
      segments: new Float32Array(), styleOf: new Uint32Array(), subpathOf: new Uint32Array() } }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    expect(await within(card()).findByText("Cette page n'a aucun trait dessiné à suivre : tracez par-dessus.")).toBeInTheDocument();
  });
});

describe("the panel", () => {
  it("lists the poste's tracés of the page, centres one chosen, and asks before removing it", async () => {
    const { state, client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)]),
      trace(2, [at(100, 300), at(400, 300)], { origin: "drawing", createdBy: COLLEAGUE }),
      trace(3, [at(100, 400), at(200, 400)], { itemId: OTHER_ITEM })] }), page({ page: 4, traces: [trace(4, [at(1, 1), at(50, 1)])] })] });
    const showPage = vi.fn();
    const { pageFrame } = mount(client, { showPage });
    await openPanel();
    const rows = await screen.findAllByTestId("mesures-main-trace");
    expect(rows.map((row) => row.textContent)).toEqual(["13,53 mà la mainRetirer", "25,29 maccroché au trait - Camille MartinRetirer"]);
    fireEvent.click(within(rows[1]).getByRole("button", { name: /^Tracé 2 : 5,29 m/ }));
    const [centred] = vi.mocked(pageFrame.centre).mock.calls.at(-1)!;
    expect(centred.x).toBeCloseTo(0.25, 9);
    expect(centred.y).toBeCloseTo(0.6, 9);
    expect(rows[1]).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("button", { name: "Page 4 - 1 tracé" }));
    expect(showPage).toHaveBeenCalledWith(4);
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Retirer le tracé 1" }));
    const dialog = await screen.findByRole("dialog", { name: "Retirer le tracé 1" });
    expect(state.commands).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "remove", id: trace(1, []).id }]);
  });

  it("is read only for a member who may not draw, with the reason", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })],
      edit: { allowed: false, reason: "forbidden" } });
    mount(client);
    expect(await screen.findByTestId("mesures-main-lecture-seule")).toHaveTextContent(
      "Lecture seule : un opérateur du métré de l'affaire peut tracer sur ce plan.");
    expect(screen.queryByRole("button", { name: "Tracer une longueur" })).not.toBeInTheDocument();
    const dimmedTrace = screen.getByRole("button", {
      name: /^Tracer une longueur - Lecture seule : un opérateur du métré de l'affaire peut tracer sur ce plan\./,
    });
    expect(dimmedTrace).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(dimmedTrace);
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(announced()).toHaveTextContent("Lecture seule : un opérateur du métré de l'affaire peut tracer sur ce plan.");
    await openPanel();
    expect(screen.queryByRole("button", { name: "Retirer le tracé 1" })).not.toBeInTheDocument();
    expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1);
    fireEvent.keyDown(document.body, { key: "l" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
  });

  it("freezes a poste sent to the estimate", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })], sent: [ITEM],
      edit: { allowed: false, reason: "sent" } });
    mount(client, { retain: { refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByTestId("mesures-main-lecture-seule")).toHaveTextContent("Plan envoyé au devis : ces tracés ne changent plus.");
    await openPanel();
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Suivre un trait du plan" })).not.toBeInTheDocument();
    const dimmedFollow = screen.getByRole("button", {
      name: /^Suivre un trait du plan - Ce métré a été envoyé en devis : les tracés sur le plan sont verrouillés\./,
    });
    expect(dimmedFollow).toHaveAttribute("aria-disabled", "true");
  });

  it("opens the entry prefilled with the total, the poste's unit and the tool's note, and sends nothing", async () => {
    const onRetain = vi.fn();
    const { state, client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)]), trace(2, [at(100, 300), at(500, 300)])] })] });
    mount(client, { retain: { refusal: null, entry: null, affaireEntry: false, onRetain } });
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Retenir 10,58 m pour ce poste" }));
    expect(onRetain).toHaveBeenCalledWith({ quantity: "10,58", unit: "m",
      note: "Mesuré à la main sur le plan : 2 tracés, page 1, page vérifiée (1/50)." });
    expect(state.commands).toEqual([]);
  });

  it("says why the tracés cannot be retained, with no button", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client, { retain: { refusal: "Ce poste a déjà une mesure sur ce plan : les tracés la localisent, ils ne s'y ajoutent pas.",
      entry: null, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByText("Ce poste a déjà une mesure sur ce plan : les tracés la localisent, ils ne s'y ajoutent pas.")).toBeInTheDocument();
    await openPanel();
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
  });

  it("compares the plan's entry with the tracés' total", async () => {
    const traces = [trace(1, [at(100, 200), at(300, 200)])];
    const equal = double({ pages: [page({ traces })] });
    const { unmount } = mount(equal.client, { retain: { refusal: null, entry: { quantity: 3.53, unit: "ml" }, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByText("La saisie correspond aux tracés.")).toBeInTheDocument();
    await openPanel();
    expect(screen.queryByRole("button", { name: /Retenir|Remplacer/ })).not.toBeInTheDocument();
    unmount();
    const onRetain = vi.fn();
    mount(double({ pages: [page({ traces })] }).client, { retain: { refusal: null, entry: { quantity: 18, unit: "m" }, affaireEntry: false, onRetain } });
    await openPanel();
    expect(await screen.findByText("La saisie (18,00 m) ne correspond plus aux tracés (3,53 m).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remplacer la saisie par 3,53 m" }));
    expect(onRetain).toHaveBeenCalledWith(expect.objectContaining({ quantity: "3,53", unit: "m" }));
  });
});

describe("« Retenir » while the total is about to change", () => {
  const retain = () => ({ refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn() });
  const retainButton = () => screen.getByRole("button", { name: /^Retenir .* pour ce poste$/ });
  /** The double's edits held until released, and its reads held while `hold` is on. */
  const held = (made: ReturnType<typeof double>) => {
    const answers: Array<() => void> = [];
    made.state.answer = (command) => new Promise((resolve) => answers.push(() => resolve(made.apply(command))));
    let release: () => void = () => undefined;
    const hold = () => { made.state.holdRead = new Promise<void>((resolve) => { release = resolve; }); };
    const free = () => { made.state.holdRead = null; release(); };
    return { answers, hold, free };
  };

  it("is disabled from a stroke sent until the page is read again, then names the new total", async () => {
    const made = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)]), trace(2, [at(100, 300), at(500, 300)])] })] });
    const { answers, hold, free } = held(made);
    mount(made.client, { retain: retain() });
    await openPanel();
    expect(await screen.findByRole("button", { name: "Retenir 10,58 m pour ce poste" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(retainButton()).toBeDisabled();
    // The command applied, the page read again still under way: the old total is not offered.
    hold();
    const reads = made.state.reads;
    await act(async () => answers[0]!());
    await waitFor(() => expect(made.state.reads).toBe(reads + 1));
    expect(retainButton()).toBeDisabled();
    expect(retainButton()).toHaveTextContent("10,58 m");
    await act(async () => free());
    // 800 points of paper at 1/50.
    expect(await screen.findByRole("button", { name: "Retenir 14,11 m pour ce poste" })).toBeEnabled();
  });

  it("waits for the read a take makes after its command, then names the new total", async () => {
    const made = double({ pages: [page({ traces: [trace(1, [at(100, 450), at(300, 450)])] })] });
    const { answers, hold, free } = held(made);
    mount(made.client, { retain: retain() });
    await openPanel();
    expect(await screen.findByRole("button", { name: "Retenir 3,53 m pour ce poste" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour le sélectionner."));
    tap(250, 110, "touch");
    fireEvent.click(within(card()).getByRole("button", { name: "Prendre ce parcours" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(retainButton()).toBeDisabled();
    hold();
    const reads = made.state.reads;
    await act(async () => answers[0]!());
    await waitFor(() => expect(made.state.reads).toBe(reads + 1));
    expect(retainButton()).toBeDisabled();
    await act(async () => free());
    // 200 + 500 points of paper at 1/50.
    expect(await screen.findByRole("button", { name: "Retenir 12,35 m pour ce poste" })).toBeEnabled();
  });

  it("comes back after a command lost to the network, on the total as it was", async () => {
    const { state, client } = double({ pages: [page({ traces: [trace(1, [at(100, 450), at(300, 450)])] })] });
    let fail: () => void = () => undefined;
    state.answer = () => new Promise((_, reject) => { fail = () => reject(new TakeoffApiError("Impossible d'enregistrer les tracés du plan.", 0, null, null)); });
    mount(client, { retain: retain() });
    await openPanel();
    await screen.findByRole("button", { name: "Retenir 3,53 m pour ce poste" });
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(retainButton()).toBeDisabled();
    await act(async () => fail());
    expect(await screen.findByText("Le tracé n'a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retenir 3,53 m pour ce poste" })).toBeEnabled();
  });
});

describe("concurrency and failures", () => {
  it("keeps the stroke on a stale page, reads the page again and says so", async () => {
    const { state, client } = double({ pages: [page()] });
    state.answer = async () => ({ outcome: "stale", revision: 5 });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Les tracés de cette page ont changé : relisez-les avant de continuer.")).toBeInTheDocument();
    expect(state.reads).toBe(2);
    expect(card()).toHaveTextContent("2 points");
  });

  it("shows a refusal's sentence and keeps the stroke", async () => {
    const { state, client } = double({ pages: [page()] });
    state.answer = async () => {
      throw new TakeoffApiError("Ce tracé n'existe pas sur cette page.", 404, null, "TAKEOFF_TRACES_TRACE_NOT_FOUND");
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Ce tracé n'existe pas sur cette page.")).toBeInTheDocument();
    expect(card()).toHaveTextContent("2 points");
    expect(within(card()).queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
  });

  it("keeps the stroke after a network failure and retries with the same intention key", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async () => {
      throw new TakeoffApiError("Impossible d'enregistrer les tracés du plan.", 0, null, null);
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n'a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    expect(card()).toHaveTextContent("2 points");
    state.answer = apply;
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Réessayer" })));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
  });

  // A failed read turns the tool off without the member: the stroke and its lost command go with it, as by hand.
  it("lets the stroke and its « Réessayer » go with a tool turned off by a failed read: the next stroke is sent, not the lost one", async () => {
    const { state, client, apply } = double({ pages: [page({ traces: [trace(1, [at(100, 450), at(300, 450)])] })] });
    state.answer = async () => {
      throw new TakeoffApiError("Impossible d'enregistrer les tracés du plan.", 0, null, null);
    };
    const toolbar = () => within(screen.getByRole("toolbar", { name: "Outils du plan" }));
    mount(client);
    await openPanel();
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await within(card()).findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    state.answer = apply;
    vi.mocked(client.read).mockRejectedValueOnce(new TakeoffApiError("Impossible de lire les tracés du plan.", 0, null, null));
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    // Reopened, the tool starts with no stroke; the one ended now is the one sent, under its own intention key.
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    expect(card()).not.toHaveTextContent("2 points");
    // Enter with no point laid ends nothing: the lost command is not sent again from the tool reopened.
    fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key: "Enter" });
    await act(async () => {});
    expect(state.commands).toHaveLength(2);
    tap(100, 300);
    tap(400, 300);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(3));
    expect(state.commands[2]!.intent_key).not.toBe(state.commands[0]!.intent_key);
    expect(state.commands[2]!.gestures).toMatchObject([{ type: "add", points: [at(100, 300), at(400, 300)] }]);
  });
});

// Review round 2: what a page turned, a poste changed, a lost answer or a sent poste must not let slip.

const OTHER_TARGET = { itemId: OTHER_ITEM, unit: "m", plan: PLAN };
const lost = () => new TakeoffApiError("Impossible d'enregistrer les tracés du plan.", 0, null, null);
const announced = () => screen.getByTestId("mesures-main-annonce");

describe("a poste or a page changed while something is under way", () => {
  it("frees the tools of the next poste when a command of the previous one is still under way, which writes nothing there", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    let release: () => void = () => undefined;
    state.answer = (command) => new Promise((resolve) => { release = () => resolve(apply(command)); });
    const { update } = mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    update({ target: OTHER_TARGET });
    state.answer = null;
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 200);
    tap(300, 200);
    // The previous poste's answer arrives: it touches nothing of this one.
    await act(async () => release());
    expect(card()).toHaveTextContent("2 points");
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ item_id: OTHER_ITEM, points: [at(100, 200), at(300, 200)] });
  });

  it("drops a dimension pointed on another page: the scale is never written for the page shown with another page's points", async () => {
    const { state, client } = double({ pages: [page({ scale: null }), page({ page: 3, scale: null })] });
    const { update } = mount(client);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Poser l'échelle" }));
    tap(100, 400);
    tap(300, 400);
    expect(screen.getByText("Cote pointée sur la page 1 : saisissez sa longueur réelle.")).toBeInTheDocument();
    update({ page: 3, frame: frame({ page: 3 }) });
    expect(await screen.findByRole("heading", { name: "Échelle de la page 3" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Longueur réelle de la cote")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("clears a notice and its « Annuler » when the page turns, and draws a run just added on its own page only", async () => {
    const { state, client } = double({ pages: [page(), page({ page: 3 })] });
    const { update } = mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    // The page is not read again yet: the run is drawn from what was sent.
    let release: () => void = () => undefined;
    state.holdRead = new Promise((resolve) => { release = resolve; });
    tap(250, 110, "touch");
    tap(250, 110, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(within(screen.getByTestId("mesures-main-calque")).getAllByText(/8,82 m/).length).toBeGreaterThan(0));
    update({ page: 3, frame: frame({ page: 3 }) });
    expect(within(screen.getByTestId("mesures-main-calque")).queryByText(/8,82 m/)).not.toBeInTheDocument();
    await act(async () => release());
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    expect(state.commands).toHaveLength(1);
  });

  it("reads the page again when the page turns away from a removal whose answer was lost: applied after all, it is no longer listed", async () => {
    const { state, client, apply } = double({ pages: [page({ traces: [trace(1, [at(100, 450), at(300, 450)])] }), page({ page: 3 })] });
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    const { update } = mount(client);
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Retirer le tracé 1" })).getByRole("button", { name: "Retirer le tracé" }));
    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1);
    state.answer = null;
    // Its « Réessayer » goes with the page: the page read again shows the removal written.
    update({ page: 3, frame: frame({ page: 3 }) });
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    update({ page: 1, frame: frame() });
    await waitFor(() => expect(screen.queryAllByTestId("mesures-main-trace")).toHaveLength(0));
    expect(state.commands).toHaveLength(1);
  });
});

describe("an answer lost", () => {
  it("sends the very same command when the member ends the stroke again, which the server replays", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    // Applied by the server, its answer lost on the way back.
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n'a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    state.answer = null;
    // « Terminer » again, not « Réessayer »: the same tracé, the same intention key, replayed.
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    expect(await client.edit(state.commands[0])).toMatchObject({ outcome: "replayed" });
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
  });

  it("keeps the stroke's lost command through another command's answer", async () => {
    const { state, client, apply } = double({ pages: [page({ traces: [trace(1, [at(100, 300), at(300, 300)])] })] });
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n'a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    state.answer = null;
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Terminer" })).toBeEnabled());
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(3));
    expect(state.commands[2]).toEqual(state.commands[0]);
    // The stroke is on the page once, under the id its first command gave it.
    const laid = (state.commands[0].gestures[0] as { id: string }).id;
    expect(state.pages[0].traces.filter((entry) => entry.id === laid)).toHaveLength(1);
    expect(state.pages[0].traces.filter((entry) => entry.origin === "hand" && entry.points[0]!.y === at(100, 100).y)).toHaveLength(1);
  });

    it("drops a stroke laid again after a lost answer once the page read again shows it saved", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n'a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    state.answer = null;
    // The member takes the last point back and lays it again: a new command, on the revision seen before. The page is
    // not read again under the stroke still drawn (its dead « Réessayer » goes), so however long the member takes, the
    // same stroke ends « stale » and is recognised, never added again at a revision read meanwhile.
    const reads = state.reads;
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler le dernier point" }));
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(state.reads).toBe(reads);
    tap(300, 100, "mouse");
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].intent_key).not.toBe(state.commands[0].intent_key);
    expect(await screen.findByText("Ce tracé était déjà enregistré : il n'est pas posé une seconde fois.", { selector: "span" })).toBeInTheDocument();
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    expect(state.pages[0].traces).toHaveLength(1);
  });
});

describe("what the commands carry and what the screen says", () => {
  it("rounds a coordinate clipped at the page edge before it is sent", async () => {
    const clipped: DrawnStrokes = { ...strokes(), count: 1, segments: new Float32Array([1e-15, 100, 400, 100]),
      styleOf: new Uint32Array([0]), subpathOf: new Uint32Array([0]) };
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: frame({}, { status: "read", strokes: clipped }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(200, 101, "touch");
    tap(200, 101, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const added = state.commands[0].gestures[0] as { points: Array<{ x: number; y: number }> };
    expect(added.points[0]).toEqual({ x: 0, y: 0.2 });
    expect(planTraceCommandSchema.safeParse(state.commands[0]).success).toBe(true);
  });

  it("offers no hand scale change on a page where a sent poste has a tracé, and says why", async () => {
    const hand = { from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" as const, setBy: VIEWER, setAt: "2026-12-08T09:00:00Z" };
    const { client } = double({ pages: [page({ scale: null, hand, traces: [trace(1, [at(100, 200), at(300, 200)], { itemId: OTHER_ITEM })] })],
      sent: [OTHER_ITEM] });
    mount(client);
    await openPanel();
    expect(await screen.findByText("Un poste mesuré sur cette page est parti au devis : son échelle ne change plus.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reposer" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retirer" })).not.toBeInTheDocument();
    // The poste shown, itself not sent, still draws.
    expect(within(screen.getByRole("toolbar", { name: "Outils du plan" })).getByRole("button", { name: "Tracer une longueur" })).toBeInTheDocument();
  });

  it("keeps the dimension's form and says why when the scale cannot be sent now", async () => {
    const { state, client, apply } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    let said: string | null = null;
    const Pose = () => {
      const hand = useHandMeasures();
      return <button type="button" onClick={() => void hand?.setScale(3.53, "m").then((sentence) => { said = sentence; })}>Poser par la sonde</button>;
    };
    mount(client, { children: <Pose /> });
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Poser l'échelle" }));
    tap(100, 400);
    tap(300, 400);
    // A removal under way holds the commands.
    let release: () => void = () => undefined;
    state.answer = (command) => new Promise((resolve) => { release = () => resolve(apply(command)); });
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Poser par la sonde" }));
    await waitFor(() => expect(said).toBe("Une modification est en cours d'enregistrement : réessayez dans un instant."));
    expect(state.commands).toHaveLength(1);
    expect(screen.getByLabelText("Longueur réelle de la cote")).toBeInTheDocument();
    await act(async () => release());
  });

  it("announces what a gesture did with no tool on, and offers to lay a removed tracé again", async () => {
    const { state, client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)], { origin: "drawing" })] })] });
    mount(client);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé retiré - 3,53 m"));
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ type: "add", item_id: ITEM, origin: "drawing", points: [at(100, 200), at(300, 200)] });
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé rétabli."));
  });

  it("reads the strokes of a page again after a failed reading", async () => {
    const { client } = double({ pages: [page()] });
    const reader = vi.fn<() => Promise<DrawnStrokesReading>>().mockRejectedValueOnce(new Error("lecture"))
      .mockResolvedValue({ status: "read", strokes: strokes() });
    mount(client, { frame: frame({ drawnStrokes: reader }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    expect(await within(card()).findByText("Les traits de cette page n'ont pas pu être lus : tracez par-dessus.")).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour le sélectionner."));
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it("drops a hover that arrives once the tool is off", async () => {
    const { client } = double({ pages: [page()] });
    let hover: ((point: { x: number; y: number }) => void) | undefined;
    let draft = -1;
    const Probe = () => {
      const tip = useHandTip();
      hover = tip.hover;
      draft = tip.draft.length;
      return null;
    };
    mount(client, { children: <Probe /> });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100, "mouse");
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    act(() => hover?.(at(300, 100)));
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100, "mouse");
    // One vertex, no stale tip from the hover that came while the tool was off.
    expect(draft).toBe(1);
  });
});

describe("retaining the total", () => {
  it("is not offered while a tracé of the poste has no scale, said in the singular and in the plural", async () => {
    const onRetain = vi.fn();
    const retain = { refusal: null, entry: null, affaireEntry: false, onRetain };
    const { unmount } = mount(double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] }),
      page({ page: 4, scale: null, traces: [trace(2, [at(100, 200), at(300, 200)])] })] }).client, { retain });
    await openPanel();
    expect(await screen.findByText("1 tracé sans échelle : posez l'échelle de sa page avant de retenir.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
    unmount();
    mount(double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] }),
      page({ page: 4, scale: null, traces: [trace(2, [at(100, 200), at(300, 200)]), trace(3, [at(100, 300), at(300, 300)])] })] }).client, { retain });
    await openPanel();
    expect(await screen.findByText("2 tracés sans échelle : posez l'échelle de leur page avant de retenir.")).toBeInTheDocument();
  });

  it("says when the total adds scales of different provenance, and that a whole-affaire entry keeps its priority", async () => {
    const hand = { from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" as const, setBy: VIEWER, setAt: "2026-12-08T09:00:00Z" };
    mount(double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] }),
      page({ page: 4, scale: null, hand, traces: [trace(2, [at(100, 200), at(300, 200)])] })] }).client,
    { retain: { refusal: null, entry: null, affaireEntry: true, onRetain: vi.fn() } });
    await openPanel();
    expect(await screen.findByText(/^Somme de mesures à des échelles différentes : page vérifiée - 1\/50 ; échelle posée à la main - 1\/50/))
      .toBeInTheDocument();
    expect(screen.getByText("Ce poste a une saisie pour toute l'affaire : elle garde la priorité sur une saisie de ce plan tant qu'elle n'est pas rattachée à un plan ou retirée."))
      .toBeInTheDocument();
  });
});

describe("beside the counted marks", () => {
  const marksIn = (kind: "idle" | "add", cancelMode = vi.fn()) => ({ mode: kind === "idle" ? { kind } : { kind, point: { x: 0.5, y: 0.5 } },
    cancelMode }) as unknown as CountMarksContextValue;

  it("turns the marks' pointing off when a hand tool turns on, and the hand tool off when the marks start pointing", async () => {
    const cancelMode = vi.fn();
    const { update } = mount(double({ pages: [page()] }).client, { marks: marksIn("add", cancelMode) });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    expect(cancelMode).toHaveBeenCalled();
    update({ marks: marksIn("idle") });
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    update({ marks: marksIn("add") });
    await waitFor(() => expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false"));
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
  });
});

describe("in « Plan seul »", () => {
  it("keeps the stroke's controls with the toolbar while the panels step aside", async () => {
    const user = userEvent.setup();
    const { client } = double({ pages: [page()] });
    const pageFrame = frame();
    render(
      <HandMeasuresScope projectId={PROJECT} target={target} page={1} client={client} showPage={() => undefined}>
        <Workspace canvasLabel="Plan" canvas={<HandMeasuresLayer frame={pageFrame} />} start={<HandMeasuresPanel />}
          bottom={<div><HandMeasuresStrokeCard /><WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /></WorkspaceToolbar></div>} />
      </HandMeasuresScope>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    await user.click(screen.getByRole("button", { name: "Plan seul" }));
    expect(screen.getByRole("button", { name: "Afficher l'interface" })).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "Annuler le dernier point" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Mesures à la main", hidden: true })).not.toBeVisible();
  });
});

describe("the scope around the screen", () => {
  it("keeps what it holds mounted while the poste's plan arrives and leaves, an open fold staying open", async () => {
    const { client } = double({ pages: [page()] });
    const scope = (shown: typeof target | null) => (
      <HandMeasuresScope projectId={PROJECT} target={shown} page={1} client={client} showPage={() => undefined}>
        <details data-testid="pli"><summary>Pourquoi la lecture n&apos;a rien trouvé</summary><p>Non trouvé.</p></details>
        {/* A second child, as the detail's screen holds « Tracer puis choisir » next to its plan. */}
        <p>Fenêtre fictive.</p>
      </HandMeasuresScope>
    );
    // Opened before the plan is resolved, as a member may open the detail's fold while the poste is read.
    const { rerender } = render(scope(null));
    const fold = screen.getByTestId("pli") as HTMLDetailsElement;
    fold.open = true;
    rerender(scope(target));
    await screen.findByTestId("mesures-main-annonce");
    expect(screen.getByTestId("pli")).toBe(fold);
    expect(fold.open).toBe(true);
    rerender(scope(null));
    expect(screen.getByTestId("pli")).toBe(fold);
    expect(fold.open).toBe(true);
  });
});
