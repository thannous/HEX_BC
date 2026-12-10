import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import {
  double,
  frame,
  openPanel,
  page,
  PLAN,
  pointerEvent,
  PROJECT,
  setUpHandMeasuresTests,
  target,
  trace,
  at,
} from "@/components/takeoff/hand-measures/HandMeasures.test-utils";
import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresPanel } from "@/components/takeoff/hand-measures/HandMeasuresPanel";
import { HandMeasuresScope, type HandMeasuresRetain } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { ItemDetailActionsMenu } from "@/components/takeoff/item-detail/ItemDetailActionsMenu";
import { WorkspaceToolbar } from "@/components/workspace";
import type { PlanTracesClient } from "@/lib/takeoff/plan-traces/client";
import { sharedBandSheetKey } from "@/lib/takeoff/shared-bands/bands";
import { rectangleOutline } from "@/lib/takeoff/shared-bands/geometry";
import { readSharedBands, writeSharedBands } from "@/lib/takeoff/shared-bands/store";

import { SharedBandsBar } from "./SharedBandsBar";
import { SharedBandsLayer } from "./SharedBandsLayer";
import { SharedBandsScope } from "./SharedBandsScope";
import { useVectorOfferBand } from "./useVectorOfferBand";

// The poste's run on a fictional 1000 × 500 point page at 1/50: from x = 100 to x = 900 at mid-height, 800 points of paper
// (14,11 m). A band from x = 400 to x = 600 holds 200 of them: 3,53 m.
const RUN = [at(100, 250), at(900, 250)];
// Another copy of a plan: the other sheet of the level (a fictional digest).
const OTHER_PLAN = { ...PLAN, contentSha256: "d".repeat(64) };

setUpHandMeasuresTests();
afterEach(() => window.localStorage.clear());

function mount(client: PlanTracesClient, options: { plan?: typeof PLAN; retain?: HandMeasuresRetain | null; marks?: CountMarksContextValue;
  unit?: string } = {}) {
  const plan = options.plan ?? PLAN;
  const pageFrame = frame();
  const content = (
    <div data-workspace="">
      <SharedBandsScope projectId={PROJECT} sheet={{ planContentSha256: plan.contentSha256, page: 1 }}
        suggestedName={plan === PLAN ? "Plan PLB niveau 1 zone 2" : "Plan PLB niveau 1 zone 1"} canEdit>
        <HandMeasuresScope projectId={PROJECT} target={{ ...target, plan, unit: options.unit ?? target.unit }} page={1} client={client} retain={options.retain ?? null}
          showPage={() => undefined}>
          <WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /><ItemDetailActionsMenu shown /></WorkspaceToolbar>
          <HandMeasuresLayer frame={pageFrame} />
          <SharedBandsLayer frame={pageFrame} />
          <HandMeasuresPanel />
          <SharedBandsBar />
        </HandMeasuresScope>
      </SharedBandsScope>
    </div>
  );
  return render(options.marks ? <CountMarksContext.Provider value={options.marks}>{content}</CountMarksContext.Provider> : content);
}

function tapBand(x: number, y: number) {
  const surface = screen.getByTestId("bande-commune-surface");
  pointerEvent(surface, "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: x, clientY: y });
  pointerEvent(surface, "pointerup", { pointerId: 1, pointerType: "mouse", clientX: x, clientY: y });
}

/** « Déclarer une bande commune », from the screen's « Actions » (the end rail from 64rem, the plan's toolbar under it). */
async function startDeclaring() {
  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Déclarer une bande commune" }));
}

async function declareBand(other: string, countedOn: "other" | "here") {
  await startDeclaring();
  tapBand(400, 5);
  tapBand(600, 495);
  const form = await screen.findByTestId("bande-commune-declaration");
  fireEvent.change(within(form).getByLabelText("Cette feuille"), { target: { value: "Z2" } });
  fireEvent.change(within(form).getByLabelText("Autre feuille du niveau qui dessine aussi cette partie"), { target: { value: other } });
  fireEvent.change(within(form).getByLabelText("La bande est comptée sur"), { target: { value: countedOn } });
  fireEvent.click(within(form).getByRole("button", { name: "Enregistrer la bande" }));
}

// The owner's remark (2026-12-10): the note « Déclarer une bande commune » over the plan crowded it. The gesture is an item
// of the screen's « Actions »; the bar over the plan says only what the bands do there.
describe("« Déclarer une bande commune » in « Actions »", () => {
  it("is offered from « Actions », not over the plan, and leaves the menu while a band is drawn", async () => {
    const { client } = double({ pages: [page({ traces: [] })] });
    mount(client);
    expect(await screen.findByRole("button", { name: "Actions" })).toBeInTheDocument();
    expect(screen.queryByTestId("bandes-communes-barre")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Déclarer une bande commune" })).not.toBeInTheDocument();
    await startDeclaring();
    const drawing = await screen.findByTestId("bande-commune-trace");
    expect(screen.queryByRole("button", { name: "Actions" })).not.toBeInTheDocument();
    fireEvent.click(within(drawing).getByRole("button", { name: "Annuler" }));
    expect(await screen.findByRole("button", { name: "Actions" })).toBeInTheDocument();
  });
});

describe("one tool on the plan at a time, on a poste counted in units", () => {
  it("turns « Tracer puis choisir » off when a band is drawn, and the band off when « Tracer puis choisir » is armed", async () => {
    const { client } = double({ pages: [page({ traces: [] })] });
    mount(client, { unit: "u" });
    const pick = await screen.findByRole("button", { name: "Tracer puis choisir" });
    fireEvent.click(pick);
    await waitFor(() => expect(pick).toHaveAttribute("aria-pressed", "true"));
    // A band started: the tracé tool is turned off, the band's surface alone takes the taps.
    await startDeclaring();
    expect(await screen.findByTestId("bande-commune-surface")).toBeInTheDocument();
    await waitFor(() => expect(pick).toHaveAttribute("aria-pressed", "false"));
    // « Tracer puis choisir » armed again: the band being drawn ends.
    fireEvent.click(pick);
    await waitFor(() => expect(pick).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(screen.queryByTestId("bande-commune-surface")).not.toBeInTheDocument());
  });
});

describe("a shared band on the sheet that does not count it", () => {
  it("leaves out of the poste's total the part of its run inside the band, says it, and writes it in the note of « Retenir »", async () => {
    const onRetain = vi.fn();
    const { client } = double({ pages: [page({ traces: [trace(1, RUN)] })] });
    mount(client, { retain: { refusal: null, entry: null, affaireEntry: false, onRetain } });
    await openPanel();
    expect(await screen.findByRole("button", { name: "Retenir 14,11 m pour ce poste" })).toBeInTheDocument();

    await declareBand("Z1", "other");

    expect(await screen.findByRole("button", { name: "Bande commune avec Z1 : comptée sur Z1" })).toBeInTheDocument();
    expect(screen.getByTestId("mesures-main-bande-exclue")).toHaveTextContent("3,53 m exclus : bande commune comptée sur Z1.");
    // The tracé stays as it was: one tracé, its whole value, the part inside the band drawn over it.
    expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1);
    expect(screen.getAllByTestId("bande-commune-part-exclue")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Retenir 10,58 m pour ce poste" }));
    expect(onRetain).toHaveBeenCalledWith(expect.objectContaining({ quantity: "10,58", unit: "m",
      note: expect.stringContaining("3,53 m exclus : bande commune comptée sur Z1.") }));
    expect(readSharedBands(PROJECT).sheetNames).toEqual({ [`${PLAN.contentSha256}#1`]: "Z2" });
  });

  it("counts the band here when this sheet counts it, and turns it to the other sheet in one gesture", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, RUN)] })] });
    mount(client);
    await openPanel();
    await declareBand("Z1", "here");
    const label = await screen.findByRole("button", { name: "Bande commune avec Z1 : comptée ici" });
    expect(screen.queryByTestId("mesures-main-bande-exclue")).not.toBeInTheDocument();
    fireEvent.click(label);
    fireEvent.click(screen.getByRole("button", { name: "Compter sur Z1" }));
    expect(await screen.findByTestId("mesures-main-bande-exclue")).toHaveTextContent("3,53 m exclus");
    // Still chosen, its commands at hand: it now offers to count the band here again.
    expect(screen.getByRole("button", { name: "Compter ici" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retirer la bande" }));
    await waitFor(() => expect(screen.queryByTestId("mesures-main-bande-exclue")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Rétablir" }));
    expect(await screen.findByTestId("mesures-main-bande-exclue")).toBeInTheDocument();
  });

  it("refuses two sheets of the same name", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, RUN)] })] });
    mount(client);
    await declareBand("z2", "other");
    expect(await screen.findByRole("alert")).toHaveTextContent("L’autre feuille doit porter un autre nom que celle-ci.");
    expect(readSharedBands(PROJECT).bands).toEqual([]);
  });

  it("offers the poste's counted marks inside the band to be removed as duplicates, by the member's gesture, in one batch", async () => {
    const removeLegendMarks = vi.fn(() => true);
    const shown = [{ markId: "m-in", x: 0.5, y: 0.5 }, { markId: "m-out", x: 0.1, y: 0.5 }]
      .map((mark) => ({ ...mark, state: "retained" as const, origin: "machine" as const, mark: {} as never, unsaved: false }));
    const setPanel = vi.fn();
    const marks = { status: "ready", canEdit: true, shown, removeLegendMarks, mode: { kind: "idle" }, panel: { set: setPanel } } as unknown as CountMarksContextValue;
    const { client } = double({ pages: [page({ traces: [] })] });
    mount(client, { marks });
    await declareBand("Z1", "other");
    const said = await screen.findByTestId("bande-commune-reperes");
    expect(said).toHaveTextContent("1 repère du poste est dans la bande comptée sur Z1.");
    fireEvent.click(within(said).getByRole("button", { name: "Retirer ce repère" }));
    // The batch is the marks' own (refused whole past one save's limit, CountMarksScope); its panel opens either way.
    expect(removeLegendMarks).toHaveBeenCalledWith(["m-in"], { reason: "duplicate", note: "Bande commune : compté sur Z1." });
    expect(removeLegendMarks).toHaveBeenCalledTimes(1);
    expect(setPanel).toHaveBeenCalledWith(true);
  });
});

describe("the other sheet of the band", () => {
  it("places the band declared on Z2 and shows it counted here, leaving its total whole", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, RUN)] })] });
    const first = mount(client);
    await declareBand("Z1", "other");
    await screen.findByRole("button", { name: "Bande commune avec Z1 : comptée sur Z1" });
    first.unmount();

    const other = double({ pages: [page({ traces: [trace(1, RUN)] })] });
    mount(other.client, { plan: OTHER_PLAN });
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Placer ici : Bande de Z2 avec Z1, comptée sur Z1" }));
    tapBand(0, 0);
    tapBand(150, 500);
    const placing = await screen.findByTestId("bande-commune-placer");
    expect(placing).toHaveTextContent("comptée sur cette feuille (Z1)");
    fireEvent.click(within(placing).getByRole("button", { name: "Enregistrer la bande" }));
    expect(await screen.findByRole("button", { name: "Bande commune avec Z2 : comptée ici" })).toBeInTheDocument();
    expect(screen.queryByTestId("mesures-main-bande-exclue")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Placer ici/ })).not.toBeInTheDocument();
    expect(readSharedBands(PROJECT).bands[0]!.sides[1]).toMatchObject({ name: "Z1", key: `${OTHER_PLAN.contentSha256}#1` });
  });

  it("refuses to place a band another tab placed meanwhile, and keeps that placement", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, RUN)] })] });
    const first = mount(client);
    await declareBand("Z1", "other");
    await screen.findByRole("button", { name: "Bande commune avec Z1 : comptée sur Z1" });
    first.unmount();

    const other = double({ pages: [page({ traces: [trace(1, RUN)] })] });
    mount(other.client, { plan: OTHER_PLAN });
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Placer ici : Bande de Z2 avec Z1, comptée sur Z1" }));
    tapBand(0, 0);
    tapBand(150, 500);
    const placing = await screen.findByTestId("bande-commune-placer");
    // Another tab places it on another sheet while this one draws.
    const elsewhere = { name: "Z1", key: `${"e".repeat(64)}#1`, outline: rectangleOutline({ x: 0.2, y: 0 }, { x: 0.3, y: 1 }) };
    writeSharedBands(PROJECT, (state) => ({ ...state, bands: state.bands.map((band) => ({ ...band, sides: [band.sides[0], elsewhere] })) }));
    fireEvent.click(within(placing).getByRole("button", { name: "Enregistrer la bande" }));
    expect(await screen.findByText(/a déjà été placée sur Z1, dans un autre onglet : rien n’est remplacé/)).toBeInTheDocument();
    expect(readSharedBands(PROJECT).bands[0]!.sides[1]).toEqual(elsewhere);
  });
});

describe("« Retenir cette longueur » on a sheet that does not count the band", () => {
  const offer = { observationId: "o1", vectorItemId: "v1", page: 1, quantity: 24, unit: "m", metres: 24, evidence: null, doubts: [] };
  // The run crosses the page at mid-height; the band holds a third of it.
  const run = { status: "located" as const, label: "EF Ø20", doubts: [], size: { width: 1200, height: 600 },
    segments: [{ x0: 0.2, y0: 0.5, x1: 0.8, y1: 0.5 }] };

  it("prefills the length less the part inside the band, and says it", () => {
    writeSharedBands(PROJECT, (state) => ({ ...state, bands: [{ id: "6f1c1c55-4b7a-4a43-9a3c-2d3c3d4e5f60", counted: 1,
      createdAt: "2026-12-09T10:00:00.000Z", sides: [{ name: "Z2", key: sharedBandSheetKey(PLAN.contentSha256, 1),
        outline: rectangleOutline({ x: 0.4, y: 0 }, { x: 0.6, y: 1 }) }, { name: "Z1", key: null, outline: null }] }] }));
    const { result } = renderHook(() => useVectorOfferBand(PROJECT, PLAN.contentSha256, offer, run));
    expect(result.current).toMatchObject({ quantity: 16, sentence: "8,00 m exclus : bande commune comptée sur Z1" });
    expect(result.current?.said).toContain("« Retenir cette longueur » ouvrira la saisie à 16,00 m");
    // Another sheet, or a run not placed yet: the length as it is.
    expect(renderHook(() => useVectorOfferBand(PROJECT, OTHER_PLAN.contentSha256, offer, run)).result.current).toBeNull();
    expect(renderHook(() => useVectorOfferBand(PROJECT, PLAN.contentSha256, offer, { status: "reading" })).result.current).toBeNull();
  });
});
