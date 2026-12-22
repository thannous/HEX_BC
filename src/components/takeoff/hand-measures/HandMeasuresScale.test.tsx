import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

// The page's scale where the member works: the title block's ratio posed in one gesture (after a tracé or a take saved
// without a value, during the scale asked first, in the panel), never where the page would contradict it or carry
// several scales, nor under a scale a sent poste froze; and the real length of a dimension pointed typed in the stroke
// card. Fictional page of 1000 × 500 points; its title block reads 1/50, which no dimension checked.

import { planTraceCommandSchema } from "@/lib/takeoff/plan-traces/api-contracts";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { PlanTraceHandScale } from "@/lib/takeoff/plan-traces/contracts";
import { HAND_SCALE_RATIO_AXIS, handScaleDenominator } from "@/lib/takeoff/plan-traces/scale";
import type { CalibrationCheck } from "@/lib/takeoff/vectors/calibration-check";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

import {
  OTHER_ITEM, SIZE, at, card, double, frame, mount, openPanel, page, setUpHandMeasuresTests, tap, trace, verified,
} from "./HandMeasures.test-utils";

setUpHandMeasuresTests();

/** The real case: a title block read as 1/50, the sheet's format differing, no dimension to check it. */
const unchecked: VectorPageRecord["scale"] = { ...verified, status: "unverified", denominator: null, reason: "no_dimension_format_differs",
  cartouche: { denominator: 50, text: "1/50", labelled: true } };
const toolbar = () => within(screen.getByRole("toolbar", { name: "Outils du plan" }));
const panel = () => within(screen.getByTestId("mesures-main-panneau"));
const check = (consistent: boolean): CalibrationCheck => ({
  id: "a".repeat(64), calibration_line: [{ x: 0, y: 0 }, { x: 1, y: 0 }], check_line: [{ x: 0, y: 1 }, { x: 1, y: 1 }], zone: null,
  expected: "1", unit: "m", comparison: { text: "1 m", value_m: 1, measured_m: 1.2, consistent, tolerance: 0.02, tolerance_rate: 0.02 },
});
/** The set_scale the ratio 1/50 is posed with: the page's middle axis, in metres. */
const cartoucheGesture = { type: "set_scale", ...HAND_SCALE_RATIO_AXIS, unit: "m" };
/** The denominator a set_scale sent gives on the page, as the server reads it. */
const posedAt = (gesture: unknown) => (handScaleDenominator(gesture as PlanTraceHandScale, SIZE) as { denominator: number }).denominator;

describe("a detail beside a verified main view", () => {
  const scale: VectorPageRecord["scale"] = {
    ...verified, status: "zoned", denominator: null, zones: [
      { title: "Plan d’ensemble", bounds_pt: null, denominator: 50, status: "verified", cotes: [] },
      { title: "Détail B", bounds_pt: { x0: 650, y0: 50, x1: 980, y1: 450 }, denominator: 25, status: "no_dimension", cotes: [] },
    ],
  };
  const detail = trace(1, [at(700, 200), at(900, 200)]);
  const main = trace(2, [at(100, 200), at(300, 200)]);
  const action = "Poser l’échelle de « Détail B »";

  it("offers a dimension before tracing, without asking for it when a tool starts in the main view", async () => {
    mount(double({ pages: [page({ scale })] }).client);
    await openPanel();
    expect(await panel().findByRole("button", { name: action })).toBeEnabled();
    expect(panel().getByTestId("mesures-main-echelle")).toHaveTextContent("Plan d’ensemble");
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    fireEvent.click(panel().getByRole("button", { name: action }));
    expect(card()).toHaveTextContent("Détail B");
  });

  it("offers the detail's scale on the plan itself after drawing, even when the panel is closed", async () => {
    mount(double({ pages: [page({ scale })] }).client);
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    tap(700, 200, "pen");
    tap(900, 200, "pen");
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    const name = "Poser l’échelle dans « Détail B »";
    expect(await within(card()).findByRole("button", { name })).toBeEnabled();
    fireEvent.click(within(card()).getByRole("button", { name: "Quitter l’outil" }));
    fireEvent.click(within(card()).getByRole("button", { name }));
    expect(card()).toHaveTextContent("Détail B");
    expect(within(card()).queryByRole("button", { name })).toBeNull();
  });

  it("poses a dimension from the affected trace, keeps the main scale and offers to retain their sum", async () => {
    const user = userEvent.setup();
    const onRetain = vi.fn();
    const { state, client } = double({ pages: [page({ scale, traces: [detail, main] })] });
    mount(client, { retain: { refusal: null, entry: null, affaireEntry: false, onRetain } });
    await openPanel();
    expect(await panel().findByText("« Détail B » est sans échelle.")).toBeVisible();
    expect(panel().queryByRole("button", { name: /^Retenir/ })).toBeNull();
    fireEvent.click(panel().getByRole("button", { name: "Poser l’échelle du tracé 1 dans « Détail B »" }));
    tap(700, 380, "pen");
    tap(900, 380, "pen");
    await user.type(within(card()).getByLabelText("Longueur réelle de la cote"), "2{Enter}");
    fireEvent.click(await panel().findByRole("button", { name: "Retenir 5,53 m pour ce poste" }));
    expect(onRetain).toHaveBeenCalledWith(expect.objectContaining({ quantity: "5,53", unit: "m" }));
    expect(panel().queryByRole("button", { name: action })).toBeNull();
    expect(panel().getByTestId("mesures-main-echelle")).toHaveTextContent("1/50");
    expect(state.commands).toHaveLength(1);
  });

  it("does not save a dimension pointed elsewhere for this detail or offer one for a crossing", async () => {
    const user = userEvent.setup();
    const { client, state } = double({ pages: [page({ scale, traces: [detail, trace(2, [at(100, 200), at(900, 200)])] })] });
    mount(client);
    await openPanel();
    fireEvent.click(await panel().findByRole("button", { name: action }));
    expect(panel().queryByRole("button", { name: /Poser l’échelle du tracé 2/ })).toBeNull();
    for (const key of ["Backspace", "Escape"]) {
      tap(705, 380);
      fireEvent.keyDown(screen.getByTestId("mesures-main-surface"), { key });
      expect(card()).toHaveTextContent("Détail B");
    }
    tap(100, 380);
    tap(300, 380);
    await user.type(within(card()).getByLabelText("Longueur réelle de la cote"), "2{Enter}");
    expect(await within(card()).findByRole("alert")).toHaveTextContent("dans « Détail B »");
    expect(state.commands).toEqual([]);
  });

  it("does not offer to override excluded views or uncovered paper on a sheet with reviewed frames", async () => {
    const reviewed: VectorPageRecord["scale"] = { ...scale, zones: [
      { title: "Hors des cadres", bounds_pt: null, denominator: 1, status: "no_dimension", cotes: [] },
      { ...scale.zones![0], title: "Zone 1", bounds_pt: { x0: 360, y0: 50, x1: 640, y1: 450 } },
      { ...scale.zones![1], title: "Zone 2 · hors métré" },
    ] };
    mount(double({ pages: [page({ scale: reviewed, traces: [detail, main] })] }).client);
    await openPanel();
    expect(await panel().findByTestId("mesures-main-echelle")).toHaveTextContent("Zone 1");
    expect(panel().queryByRole("button", { name: /Poser l’échelle/ })).toBeNull();
    expect(panel().getByRole("table")).toHaveTextContent("hors du métré");
  });

  it("allows picking inside an off-centre reviewed frame when the paper at the centre is excluded", async () => {
    const reviewed: VectorPageRecord["scale"] = { ...scale, zones: [
      { title: "Hors des cadres", bounds_pt: null, denominator: 1, status: "no_dimension", cotes: [] },
      { ...scale.zones![0], title: "Zone 1", bounds_pt: { x0: 50, y0: 50, x1: 400, y1: 450 } },
      { ...scale.zones![1], title: "Zone 2 · hors métré" },
    ] };
    mount(double({ pages: [page({ scale: reviewed })] }).client);
    await openPanel();
    const pick = await toolbar().findByRole("button", { name: "Tracer puis choisir" });
    fireEvent.click(pick);
    expect(pick).toHaveAttribute("aria-pressed", "true");
    tap(100, 100);
    tap(300, 100);
    expect(card()).toHaveTextContent("3,53 m");
    expect(panel().getByTestId("mesures-main-echelle")).toHaveTextContent("Zone 1");
    expect(panel().queryByRole("button", { name: /Poser l’échelle/ })).toBeNull();
  });

  it("explains the missing scale but offers no change on a page already used by a sent poste", async () => {
    mount(double({ pages: [page({ scale, traces: [detail, { ...main, itemId: OTHER_ITEM }] })], sent: [OTHER_ITEM] }).client);
    await openPanel();
    expect(await panel().findByText("« Détail B » est sans échelle.")).toBeVisible();
    expect(panel().getByTestId("mesures-main-echelle-figee")).toBeVisible();
    expect(panel().queryByRole("button", { name: /Poser l’échelle|Reposer/ })).toBeNull();
  });
});

describe("the title block's ratio in one gesture", () => {
  it("is offered after a tracé saved without a value, poses the scale in one click, and the tracé then reads its length", async () => {
    // A page without tracés: its reading comes with the first command, so nothing is asked before the tracé.
    const { state, client, apply } = double();
    state.answer = async (command) => {
      const result = await apply(command);
      state.pages.find((entry) => entry.page === command.page.page)!.scale = unchecked;
      return result;
    };
    mount(client);
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    const notice = await within(card()).findByTestId("mesures-main-avis");
    expect(notice).toHaveTextContent("Tracé enregistré « Sans échelle ». Échelle non vérifiée : posez-la sur une cote connue.");
    expect(card()).toHaveTextContent("Le cartouche indique 1/50, non vérifié par une cote.");
    // Pointing a dimension stays the alternative.
    expect(within(card()).getByRole("button", { name: "Poser sur une cote" })).toBeInTheDocument();

    fireEvent.click(within(card()).getByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    const [, command] = state.commands;
    expect(command.gestures).toHaveLength(1);
    expect(command.gestures[0]).toMatchObject(cartoucheGesture);
    expect(posedAt(command.gestures[0])).toBeCloseTo(50, 9);
    // The contract takes it as it stands (the server checks the same).
    expect(planTraceCommandSchema.safeParse(command).success).toBe(true);
    // 200 points of paper at 1/50: the tracé now reads 3,53 m, on the plan and in the panel.
    await waitFor(() => expect(within(screen.getByTestId("mesures-main-calque")).getByText("3,53 m")).toBeInTheDocument());
    expect(card()).toHaveTextContent("Échelle 1/50 du cartouche posée : les tracés de cette page ont leur valeur.");
    expect(within(card()).queryByRole("button", { name: "Utiliser 1/50" })).not.toBeInTheDocument();
    await openPanel();
    expect(panel().getByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : échelle posée à la main · 1/50");
    expect(panel().getByText("3,53 m", { selector: "td" })).toBeInTheDocument();
  });

  it("is offered after a run followed without a value", async () => {
    const { state, client } = double({ pages: [page({ scale: unchecked, traces: [trace(1, [at(100, 400), at(300, 400)])] })] });
    mount(client);
    fireEvent.click(await toolbar().findByRole("button", { name: "Suivre un trait du plan" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Suivre sans échelle" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(250, 100, "touch");
    tap(250, 100, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(within(card()).getByTestId("mesures-main-avis")).toHaveTextContent("Parcours ajouté · Sans échelle"));
    fireEvent.click(within(card()).getByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject(cartoucheGesture);
  });

  it("is offered beside « Tracer sans échelle » when the scale is asked first, and the tool goes on once it is posed", async () => {
    const { state, client } = double({ pages: [page({ scale: unchecked, traces: [trace(1, [at(100, 400), at(300, 400)])] })] });
    mount(client);
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.");
    expect(card()).toHaveTextContent("Le cartouche indique 1/50, non vérifié par une cote.");
    expect(within(card()).getByRole("button", { name: "Tracer sans échelle" })).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject(cartoucheGesture);
    await waitFor(() => expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point"));
    expect(toolbar().getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
  });

  it("is offered in the panel beside pointing a dimension", async () => {
    const { state, client } = double({ pages: [page({ scale: unchecked, traces: [trace(1, [at(100, 400), at(300, 400)])] })] });
    mount(client);
    await openPanel();
    expect(await panel().findByText("Le cartouche indique 1/50, non vérifié par une cote.")).toBeInTheDocument();
    expect(panel().getByRole("button", { name: "Poser sur une cote" })).toBeInTheDocument();
    fireEvent.click(panel().getByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(panel().getByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : échelle posée à la main · 1/50"));
    expect(state.commands[0].gestures[0]).toMatchObject(cartoucheGesture);
  });

  /** The plan's own text layer, where no automatic reading gave the page a scale (#1189). */
  const printed = (...texts: string[]): ItemDetailPageFrame["printedLabels"] => async () => ({ status: "read", labels: [], lines: texts,
    texts: texts.map((str, index) => ({ str, x: 700, y: 300 + 60 * index, width: 90, height: 8, angle: 0 })) });

  it("is read from the plan's own text where the automatic reading failed (#1189)", async () => {
    const { state, client } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 400), at(300, 400)])] })] });
    mount(client, { frame: frame({ printedLabels: printed("PLOMBERIE", "Échelle 1/50", "Page 1/2") }) });
    await openPanel();
    expect(await panel().findByText("Le cartouche indique 1/50, non vérifié par une cote.")).toBeInTheDocument();
    expect(panel().getByRole("button", { name: "Poser sur une cote" })).toBeInTheDocument();
    fireEvent.click(panel().getByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(panel().getByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : échelle posée à la main · 1/50"));
    expect(state.commands[0].gestures[0]).toMatchObject(cartoucheGesture);
    expect(posedAt(state.commands[0].gestures[0])).toBeCloseTo(50, 9);
  });

  it("lists every scale the plan prints and chooses none (#1189)", async () => {
    const { state, client } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 400), at(300, 400)])] })] });
    mount(client, { frame: frame({ printedLabels: printed("Échelle : 1/100", "Détail A - Ech. 1:20") }) });
    await openPanel();
    expect(await panel().findByText("Plusieurs échelles sur le plan : celle choisie vaut pour toute la page.")).toBeInTheDocument();
    expect(panel().getAllByRole("button", { name: /^Utiliser/ }).map((button) => button.textContent)).toEqual(["Utiliser 1/100", "Utiliser 1/20"]);
    expect(state.commands).toHaveLength(0);
    fireEvent.click(panel().getByRole("button", { name: "Utiliser 1/100" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(posedAt(state.commands[0].gestures[0])).toBeCloseTo(100, 9);
  });

  it("offers nothing more than a dimension where the plan's text names no scale or cannot be read (#1189)", async () => {
    for (const printedLabels of [printed("PLOMBERIE", "Page 1/2"), async () => ({ status: "none", reason: "no_text" } as const),
      async () => { throw new Error("lecture perdue"); }]) {
      const { unmount } = mount(double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 400), at(300, 400)])] })] }).client,
        { frame: frame({ printedLabels }) });
      await openPanel();
      expect(await panel().findByRole("button", { name: "Poser l’échelle" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Utiliser/ })).not.toBeInTheDocument();
      unmount();
    }
  });

  it("is offered once, in the card, while the scale is asked first with the panel open", async () => {
    const { client } = double({ pages: [page({ scale: unchecked, traces: [trace(1, [at(100, 400), at(300, 400)])] })] });
    mount(client);
    await openPanel();
    expect(await panel().findByRole("button", { name: "Utiliser 1/50" })).toBeInTheDocument();
    fireEvent.click(toolbar().getByRole("button", { name: "Tracer une longueur" }));
    expect(screen.getAllByRole("button", { name: "Utiliser 1/50" })).toHaveLength(1);
    expect(within(card()).getByRole("button", { name: "Utiliser 1/50" })).toBeInTheDocument();
    // Declined: the panel offers it again.
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer sans échelle" }));
    expect(panel().getByRole("button", { name: "Utiliser 1/50" })).toBeInTheDocument();
  });

  it("lets its success go once a tool starts", async () => {
    const { state, client } = double({ pages: [page({ scale: unchecked, traces: [trace(1, [at(100, 400), at(300, 400)])] })] });
    mount(client);
    await openPanel();
    fireEvent.click(await panel().findByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(card()).toHaveTextContent("Échelle 1/50 du cartouche posée"));
    expect(state.commands).toHaveLength(1);
    fireEvent.click(panel().getByRole("button", { name: "Reposer" }));
    expect(card()).not.toHaveTextContent("Échelle 1/50 du cartouche posée");
    expect(card()).toHaveTextContent("Pointez les deux extrémités d’une cote imprimée sur le plan.");
  });

  it("goes on with no tool on a page turned before its answer", async () => {
    const { state, client, apply } = double({ pages: [page({ scale: unchecked, traces: [trace(1, [at(100, 400), at(300, 400)])] }),
      page({ page: 3 })] });
    let release: () => void = () => undefined;
    state.answer = (command) => new Promise((resolve) => { release = () => resolve(apply(command)); });
    const { update } = mount(client);
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Utiliser 1/50" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    update({ page: 3, frame: frame({ page: 3 }) });
    expect(await toolbar().findByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false");
    await act(async () => release());
    await waitFor(() => expect(state.reads).toBeGreaterThan(1));
    expect(toolbar().getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/Échelle 1\/50 du cartouche posée/)).not.toBeInTheDocument();
  });

  it("is not offered where a checked dimension contradicts the page, where it carries several scales, nor under a frozen scale", async () => {
    const cases: Array<{ said: string; scale: VectorPageRecord["scale"]; sent?: boolean }> = [
      { said: "contradicted", scale: { ...unchecked, calibration: { denominator: 50, source: "Plan témoin", multiple_scales: false, checks: [check(false)] } } },
      { said: "calibrated", scale: { ...unchecked, calibration: { denominator: 100, source: "Plan témoin", checks: [check(true)] } } },
      { said: "several scales", scale: { ...unchecked, reason: "ambiguous_scale" } },
      { said: "a dimension contradicts the title block", scale: { ...unchecked, reason: "dimension_mismatch" } },
      { said: "frozen by a sent poste", scale: unchecked, sent: true },
    ];
    for (const { said, scale, sent } of cases) {
      const traces = [trace(1, [at(100, 400), at(300, 400)]), ...(sent ? [trace(2, [at(100, 450), at(300, 450)], { itemId: OTHER_ITEM })] : [])];
      const { unmount } = mount(double({ pages: [page({ scale, traces })], sent: sent ? [OTHER_ITEM] : [] }).client);
      await openPanel();
      expect(await panel().findByTestId("mesures-main-echelle"), said).toHaveTextContent("Sans échelle");
      expect(screen.queryByRole("button", { name: "Utiliser 1/50" }), said).not.toBeInTheDocument();
      expect(screen.queryByText(/Le cartouche indique/), said).not.toBeInTheDocument();
      // A tool asked: no ratio offered with the scale asked first either.
      fireEvent.click(toolbar().getByRole("button", { name: "Tracer une longueur" }));
      expect(screen.queryByRole("button", { name: "Utiliser 1/50" }), said).not.toBeInTheDocument();
      unmount();
    }
  });
});

describe("the real length of a dimension pointed, typed in the stroke card", () => {
  it("asks for it in the card once both ends are pointed, focused, and poses the scale with Enter, the panel left closed", async () => {
    const user = userEvent.setup();
    const { state, client } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 400);
    tap(300, 400);
    const form = within(card()).getByTestId("mesures-main-cote");
    expect(form).toHaveTextContent("Cote pointée sur la page 1 : saisissez sa longueur réelle.");
    const length = within(card()).getByLabelText("Longueur réelle de la cote");
    expect(length).toHaveFocus();
    expect(length).toHaveAttribute("inputmode", "decimal");
    expect(within(card()).getByLabelText("Unité")).toHaveValue("m");
    expect(within(card()).getByRole("button", { name: "Annuler" })).toBeInTheDocument();
    // The panel is not needed, and stays closed; open, it says where the length is typed.
    expect(toolbar().getByRole("button", { name: "Mesures à la main" })).toHaveAttribute("aria-expanded", "false");
    await openPanel();
    expect(panel().getByText("Saisissez sa longueur réelle dans la barre de l’outil.")).toBeInTheDocument();
    expect(panel().queryByLabelText("Longueur réelle de la cote")).not.toBeInTheDocument();

    // A refusal is said where it was typed, nothing sent.
    await user.type(length, "90000{Enter}");
    expect(await within(card()).findByRole("alert")).toHaveTextContent("L’échelle obtenue n’est pas plausible : vérifiez la longueur saisie et son unité.");
    expect(state.commands).toEqual([]);

    await user.clear(length);
    await user.type(length, "3,53{Enter}");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "set_scale", from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" }]);
    // The tool asked first goes on, the form gone.
    await waitFor(() => expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point"));
    expect(screen.queryByLabelText("Longueur réelle de la cote")).not.toBeInTheDocument();
  });

  it("cancels the dimension pointed from the card", async () => {
    const { state, client } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    fireEvent.click(await toolbar().findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.click(within(card()).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByLabelText("Longueur réelle de la cote")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });
});
