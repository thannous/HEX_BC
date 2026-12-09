import { fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The start rail of the detail (from 64rem): « Déplacer le plan » as the screen's neutral mode, and the ways out of the
// plan (the workshop's room tool, the surface deductions). Ways it could mislead, written with the rail:
// - « Déplacer le plan » pressed while a tool still takes the presses, or leaving a tool another way than its own button;
// - a press on it losing something saved, or doing something while it is already the mode;
// - the workshop's shortcut shown as a tool of this screen (pressed), or shown where it is not offered.
// The tools' scopes are replaced by their state alone: what the rail reads of them.

const search = vi.hoisted(() => ({ current: null as { selecting: boolean; cancel: () => void } | null }));
vi.mock("@/components/takeoff/count-marks/CountSymbolSearch", () => ({
  useCountSymbolSearch: () => search.current,
  CountSymbolSearchTools: () => null,
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { HandMeasuresContext, type HandMeasuresContextValue } from "@/components/takeoff/hand-measures/handMeasuresContext";
import type { HandMeasuresUnavailable } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import type { ItemDetailPlan } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { ItemDetailKeys, ItemDetailPlanRail, ItemDetailPlanToolbar } from "@/components/takeoff/item-detail/ItemDetailWorkspaceParts";
import { Workspace } from "@/components/workspace";
import type { ItemDetailKeyAction } from "@/lib/takeoff/item-detail-keys";

type Tools = {
  hand?: Partial<Pick<HandMeasuresContextValue, "tool" | "scaleFirst">>;
  marks?: CountMarksContextValue["mode"]["kind"];
  selecting?: boolean;
  symbols?: boolean;
};

/** The detail's frame as the screen lays it: the keys read on the document, the plan with the marks' layer, the rail. */
function Frame({ plan, links, onAction }: { plan: ItemDetailPlan; links: { surfaceHref?: string; roomHref?: string };
  onAction: (action: ItemDetailKeyAction) => void }) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root}>
      <ItemDetailKeys plan={plan} on root={root} onAction={onAction} />
      {/* The marks' layer keeps the focus while a mark is pointed; a letter is none of its keys, and reaches the page. */}
      <Workspace canvasLabel="Plan du poste" canvas={<div role="group" tabIndex={0} aria-label="Repères du plan" />}
        startRail={<ItemDetailPlanRail plan={plan} surfaceHref={links.surfaceHref ?? null} roomHref={links.roomHref} shown />} />
    </div>
  );
}

function open({ hand, marks = "idle", selecting = false, symbols = false }: Tools = {}, links: { surfaceHref?: string; roomHref?: string } = {}) {
  const setTool = vi.fn();
  const cancelMode = vi.fn();
  const startAdd = vi.fn();
  const cancel = vi.fn();
  const toggle = vi.fn();
  const save = vi.fn();
  const onAction = vi.fn<(action: ItemDetailKeyAction) => void>();
  search.current = { selecting, cancel };
  const handValue = { status: "ready", canEdit: true, measure: "length", gestures: ["trace", "follow"], tool: null, scaleFirst: null, setTool, escape: vi.fn(), panel: { open: false, set: vi.fn() },
    pickOnly: false, pick: { unavailable: null, measure: "length", picked: null, erased: false }, ...hand } as unknown as HandMeasuresContextValue;
  const marksValue = { status: "ready", canEdit: true, mode: { kind: marks }, pointingBlocked: null, planFrame: {}, cancelMode, startAdd, save,
    panel: { open: false, set: vi.fn() } } as unknown as CountMarksContextValue;
  const plan = { rendering: false, zoomIn: vi.fn(), zoomOut: vi.fn(), zoomReset: vi.fn(), fit: vi.fn(),
    symbolTool: { available: true, engaged: symbols, toggle } } as unknown as ItemDetailPlan;
  render(
    <HandMeasuresContext.Provider value={handValue}>
      <CountMarksContext.Provider value={marksValue}>
        <Frame plan={plan} links={links} onAction={onAction} />
      </CountMarksContext.Provider>
    </HandMeasuresContext.Provider>,
  );
  const tools = within(screen.getByRole("toolbar", { name: "Outils du plan" }));
  return { tools, move: tools.getByRole("button", { name: "Déplacer le plan" }), setTool, cancelMode, startAdd, cancel, toggle, save, plan,
    onAction, planRegion: screen.getByRole("region", { name: "Plan du poste" }), layer: screen.getByRole("group", { name: "Repères du plan" }) };
}

afterEach(() => { search.current = null; });

describe("« Déplacer le plan », the first tool of the rail", () => {
  it("is pressed while no tool is armed, and a press on it then does nothing", () => {
    const { tools, move, setTool, cancelMode, cancel, toggle } = open();
    expect(within(tools.getByRole("group", { name: "Outils" })).getAllByRole("button")[0]).toBe(move);
    expect(move).toHaveAttribute("aria-pressed", "true");
    expect(move).not.toHaveAttribute("aria-keyshortcuts");
    for (const name of ["Tracer une longueur", "Suivre un trait du plan", "Symboles identiques", "Ajouter un repère"]) {
      expect(tools.getByRole("button", { name })).toHaveAttribute("aria-pressed", "false");
    }
    fireEvent.click(move);
    for (const leave of [setTool, cancelMode, cancel, toggle]) expect(leave).not.toHaveBeenCalled();
  });

  it.each<[string, Tools, string | null]>([
    ["a length being traced", { hand: { tool: "trace" } }, "Tracer une longueur"],
    ["a line being followed", { hand: { tool: "follow" } }, "Suivre un trait du plan"],
    ["a trace waiting for the scale asked first", { hand: { scaleFirst: "trace" } }, "Tracer une longueur"],
    ["a line to follow waiting for the scale asked first", { hand: { scaleFirst: "follow" } }, "Suivre un trait du plan"],
    ["a mark being added", { marks: "add" }, "Ajouter un repère"],
    ["a mark being moved", { marks: "move" }, null],
    ["the symbol search's rectangle", { selecting: true }, null],
    ["« Symboles identiques »", { symbols: true }, "Symboles identiques"],
  ])("is not pressed during %s, whose own button is", (_, armed, pressed) => {
    const { tools, move } = open(armed);
    expect(move).toHaveAttribute("aria-pressed", "false");
    if (pressed) expect(tools.getByRole("button", { name: pressed })).toHaveAttribute("aria-pressed", "true");
  });

  it("leaves a hand measure as its own button does, whether it draws or waits for its scale", () => {
    for (const hand of [{ tool: "trace" }, { tool: "follow" }, { scaleFirst: "trace" }] as const) {
      const { move, setTool, cancelMode, cancel, toggle, save } = open({ hand });
      fireEvent.click(move);
      expect(setTool).toHaveBeenCalledTimes(1);
      expect(setTool).toHaveBeenCalledWith(null);
      // Only the armed tool is left, and nothing is saved nor thrown away by the press.
      for (const other of [cancelMode, cancel, toggle, save]) expect(other).not.toHaveBeenCalled();
      document.body.innerHTML = "";
    }
  });

  it("leaves the pointing of a mark, added or moved, as « Ajouter un repère » pressed again does", () => {
    for (const marks of ["add", "move"] as const) {
      const { move, setTool, cancelMode, cancel, toggle, save, startAdd } = open({ marks });
      fireEvent.click(move);
      expect(cancelMode).toHaveBeenCalledTimes(1);
      for (const other of [setTool, cancel, toggle, save, startAdd]) expect(other).not.toHaveBeenCalled();
      document.body.innerHTML = "";
    }
  });

  it("leaves the symbol search's rectangle and « Symboles identiques », each by its own way out", () => {
    const framing = open({ selecting: true });
    fireEvent.click(framing.move);
    expect(framing.cancel).toHaveBeenCalledTimes(1);
    for (const other of [framing.setTool, framing.cancelMode, framing.toggle]) expect(other).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    const matching = open({ symbols: true });
    fireEvent.click(matching.move);
    expect(matching.toggle).toHaveBeenCalledTimes(1);
    for (const other of [matching.setTool, matching.cancelMode, matching.cancel]) expect(other).not.toHaveBeenCalled();
  });
});

describe("the ways out of the plan in the rail", () => {
  it("offers the workshop's room tool as a link after the hand measures, never as a pressed tool, only where it is given", () => {
    const without = open();
    expect(without.tools.queryByRole("link", { name: "Mesurer une pièce dans l’atelier" })).toBeNull();
    document.body.innerHTML = "";
    const href = "/dashboard/affaires/p1/takeoff?revue=affaire&ligne=a&lecture=b&feuille=2&outil=piece";
    const { tools } = open({}, { roomHref: href });
    const link = tools.getByRole("link", { name: "Mesurer une pièce dans l’atelier" });
    expect(link).toHaveAttribute("href", href);
    expect(link).not.toHaveAttribute("aria-pressed");
    const follows = (first: HTMLElement, second: HTMLElement) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(tools.getByRole("button", { name: "Suivre un trait du plan" }), link)).toBe(true);
    expect(follows(link, tools.getByRole("button", { name: "Symboles identiques" }))).toBe(true);
    expect(tools.getByRole("group", { name: "Outils" })).toContainElement(link);
  });

  it("keeps « Déductions de surface » a link of the rail when the plan has one", () => {
    const { tools } = open({}, { surfaceHref: "/dashboard/affaires/p1/takeoff/j1/review/targeted?line=s1&surface=s1" });
    expect(tools.getByRole("link", { name: "Déductions de surface" })).toHaveAttribute("href", "/dashboard/affaires/p1/takeoff/j1/review/targeted?line=s1&surface=s1");
  });

  it("zooms and fits from the foot of the rail", () => {
    const { tools, plan } = open();
    fireEvent.click(tools.getByRole("button", { name: "Zoom avant" }));
    fireEvent.click(tools.getByRole("button", { name: "Zoom arrière" }));
    fireEvent.click(tools.getByRole("button", { name: "100 %" }));
    fireEvent.click(tools.getByRole("button", { name: "Ajuster" }));
    for (const act of [plan.zoomIn, plan.zoomOut, plan.zoomReset, plan.fit]) expect(act).toHaveBeenCalledTimes(1);
  });
});

// Written with the fix (review of the rails): the page read V, E, I, F2 and the digits while a tool of the plan was armed,
// so a letter pressed during a trace or a pointing decided on the item, and Échap from the plan left the screen.
describe("The list's keys read on the page (ItemDetailKeys)", () => {
  const KEYS = ["v", "e", "i", "F2", "7", "ArrowDown", "ArrowUp", "Enter", "Escape"];

  it("moves and decides from the plan, the page and the rail while no tool is armed, and never leaves the screen", () => {
    const { onAction, planRegion, layer, tools } = open();
    fireEvent.keyDown(planRegion, { key: "ArrowDown" });
    expect(onAction).toHaveBeenLastCalledWith({ kind: "move", step: 1 });
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(onAction).toHaveBeenLastCalledWith({ kind: "evidence" });
    fireEvent.keyDown(planRegion, { key: "i" });
    expect(onAction).toHaveBeenLastCalledWith({ kind: "gesture", gesture: "include_entry", initial: null });
    fireEvent.keyDown(layer, { key: "7" });
    expect(onAction).toHaveBeenLastCalledWith({ kind: "gesture", gesture: "enter_quantity", initial: "7" });
    expect(onAction).toHaveBeenCalledTimes(4);
    // Échap is the list's (and « Poste sélectionné »'s): from the plan, the marks' layer at rest, a rail or no focus, nothing is asked.
    for (const from of [planRegion, layer, document.body, tools.getByRole("button", { name: "Ajuster" })]) fireEvent.keyDown(from, { key: "Escape" });
    expect(onAction).toHaveBeenCalledTimes(4);
  });

  it.each<[string, Tools]>([
    ["a length being traced", { hand: { tool: "trace" } }],
    ["a trace waiting for the scale asked first", { hand: { scaleFirst: "trace" } }],
    ["a mark being added", { marks: "add" }],
    ["a mark being moved", { marks: "move" }],
    ["the symbol search's rectangle", { selecting: true }],
    ["« Symboles identiques »", { symbols: true }],
  ])("asks nothing during %s: neither a move nor a decision, from the plan, the page or the rail", (_, armed) => {
    const { onAction, planRegion, tools } = open(armed);
    for (const from of [planRegion, document.body, tools.getByRole("button", { name: "Ajuster" })]) {
      for (const key of KEYS) fireEvent.keyDown(from, { key });
    }
    expect(onAction).not.toHaveBeenCalled();
  });

  it("decides nothing while a mark is being pointed, the focus on the marks' layer", () => {
    const { onAction, layer } = open({ marks: "add" });
    layer.focus();
    expect(layer).toHaveFocus();
    for (const key of KEYS) fireEvent.keyDown(layer, { key });
    expect(onAction).not.toHaveBeenCalled();
  });
});

describe("Unavailable plan tools keep their icons dimmed with reasons", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const unavailable: HandMeasuresUnavailable = {
    measure: "length",
    reason: "Ce métré a été envoyé en devis : le tracé sur le plan est verrouillé.",
  };

  it("renders dimmed tools in ItemDetailPlanRail and reports the reason on click, Enter, and Space", () => {
    const onDisabledTool = vi.fn();
    const toggle = vi.fn();
    const plan = {
      rendering: false,
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      zoomReset: vi.fn(),
      fit: vi.fn(),
      symbolTool: { available: false, engaged: false, toggle },
    } as unknown as ItemDetailPlan;

    render(
      <Workspace canvasLabel="Plan du poste" canvas={<div />}
        startRail={(
          <ItemDetailPlanRail
            plan={plan}
            surfaceHref={null}
            shown
            posteHighlight={false}
            handUnavailable={unavailable}
            countMarksUnavailableReason="Les repères comptés s’appliquent aux postes mesurés en pièces ou unités."
            symbolUnavailableReason="La recherche de symboles identiques nécessite une lecture attestée du plan."
            posteHighlightReason="La surbrillance du poste s’applique aux postes comptés en pièces ou unités."
            onDisabledTool={onDisabledTool}
          />
        )}
      />,
    );

    const tools = within(screen.getByRole("toolbar", { name: "Outils du plan" }));
    const trace = tools.getByRole("button", { name: `Tracer une longueur · ${unavailable.reason}` });
    const follow = tools.getByRole("button", { name: `Suivre un trait du plan · ${unavailable.reason}` });
    const symbols = tools.getByRole("button", {
      name: "Symboles identiques · La recherche de symboles identiques nécessite une lecture attestée du plan.",
    });
    const highlight = tools.getByRole("button", {
      name: "Surbrillance du poste · La surbrillance du poste s’applique aux postes comptés en pièces ou unités.",
    });
    const markAdd = tools.getByRole("button", {
      name: "Ajouter un repère · Les repères comptés s’appliquent aux postes mesurés en pièces ou unités.",
    });

    for (const btn of [trace, follow, symbols, highlight, markAdd]) {
      expect(btn).toHaveAttribute("aria-disabled", "true");
      expect(btn).not.toHaveAttribute("aria-keyshortcuts");
    }

    fireEvent.click(trace);
    expect(onDisabledTool).toHaveBeenNthCalledWith(1, unavailable.reason);

    fireEvent.keyDown(symbols, { key: "Enter" });
    expect(onDisabledTool).toHaveBeenNthCalledWith(
      2,
      "La recherche de symboles identiques nécessite une lecture attestée du plan.",
    );
    expect(toggle).not.toHaveBeenCalled();

    fireEvent.keyDown(markAdd, { key: " " });
    expect(onDisabledTool).toHaveBeenNthCalledWith(
      3,
      "Les repères comptés s’appliquent aux postes mesurés en pièces ou unités.",
    );
  });

  it("renders dimmed tools in narrow bottom ItemDetailPlanToolbar and notifies on touch/tap", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
      width: 820,
      height: 600,
      top: 0,
      left: 0,
      right: 820,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }));
    const onDisabledTool = vi.fn();
    const plan = {
      rendering: false,
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      zoomReset: vi.fn(),
      fit: vi.fn(),
      attach: { barSlot: { current: null } },
      symbolTool: { available: false, engaged: false, toggle: vi.fn() },
    } as unknown as ItemDetailPlan;

    render(
      <Workspace canvasLabel="Plan du poste" canvas={<div />}
        bottom={(
          <ItemDetailPlanToolbar
            plan={plan}
            surfaceHref={null}
            posteHighlight={false}
            handUnavailable={{ measure: null, reason: "Unité « u » : le tracé s’applique aux postes en longueur (m, cm, mm) ou en surface (m²)." }}
            countMarksUnavailableReason="Ce métré a été envoyé en devis : les repères de cet envoi sont en lecture seule."
            symbolUnavailableReason="La recherche de symboles identiques n’est pas disponible sur cette page."
            posteHighlightReason="Aucun repère de comptage n’est associé à ce poste sur ce plan."
            onDisabledTool={onDisabledTool}
          />
        )}
      />,
    );

    const toolbar = within(screen.getByRole("toolbar", { name: "Outils du plan" }));
    const trace = toolbar.getByRole("button", {
      name: "Tracer sur le plan · Unité « u » : le tracé s’applique aux postes en longueur (m, cm, mm) ou en surface (m²).",
    });
    expect(trace).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(trace);
    expect(onDisabledTool).toHaveBeenCalledWith(
      "Unité « u » : le tracé s’applique aux postes en longueur (m, cm, mm) ou en surface (m²).",
    );
    expect(toolbar.getByRole("button", {
      name: "Ajouter un repère · Ce métré a été envoyé en devis : les repères de cet envoi sont en lecture seule.",
    })).toHaveAttribute("aria-disabled", "true");
  });
});
