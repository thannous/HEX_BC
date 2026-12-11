import { render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { PlanTracesLayer, type PlanTraceShown } from "@/components/plan-traces/PlanTracesLayer";
import { usePlanPointers } from "@/components/plan-traces/usePlanPointers";
import type { PlanPointerIntent, PlanPointerTool } from "@/lib/takeoff/plan-pointer-arbitration";
import type { PlanTraceScale } from "@/lib/takeoff/plan-traces/scale";
import type { PlanTraceValue } from "@/lib/takeoff/plan-traces/values";

// A fictional A3 page drawn at half scale; fictional authors.
const page = { width: 1190, height: 842 };
const sheet = { width: 595, height: 421 };
type Scale = Extract<PlanTraceScale, { usable: true }>;
const verified: Scale = { usable: true, denominator: 50, provenance: { kind: "page", status: "verified" } };
const byHand: Scale = { usable: true, denominator: 52.3, provenance: { kind: "hand" } };
const length = (metres: number, scale = verified): PlanTraceValue => ({ measure: "length", metres, scale });

const traces: PlanTraceShown[] = [
  { id: "run", shape: { kind: "length", points: [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.2 }] }, value: length(12.45), author: "Camille Martin" },
  { id: "room", shape: { kind: "surface", points: [{ x: 0.6, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.4 }, { x: 0.6, y: 0.4 }] },
    value: { measure: "surface", squareMetres: 36.2, scale: verified } },
  { id: "hand", shape: { kind: "length", points: [{ x: 0.1, y: 0.6 }, { x: 0.1, y: 0.9 }] }, value: length(7.1, byHand) },
  { id: "refused", shape: { kind: "length", points: [{ x: 0.3, y: 0.6 }, { x: 0.5, y: 0.7 }] },
    value: { measure: "length", refused: "Échelle non vérifiée : posez-la sur une cote connue." } },
  { id: "ink", shape: { kind: "ink", ink: "pencil", weight_pt: 1.5, points: [{ x: 0.2, y: 0.3 }, { x: 0.25, y: 0.32 }] } },
  { id: "note", shape: { kind: "note", at: { x: 0.7, y: 0.7 }, text: "Gaine à créer" }, author: "Louis Bernard" },
];

describe("the tracés of a page over its plan", () => {
  it("keeps the saved paths while the tip moves and the sheet zooms, with constant screen widths", () => {
    const points = [{ x: 0.1, y: 0.2 }, { x: 0.6, y: 0.4 }];
    const saved: PlanTraceShown[] = [{ id: "run", shape: { kind: "length", points }, value: length(12.45) }];
    const draw = (zoom: number, x: number) => (
      <PlanTracesLayer sheet={{ width: sheet.width * zoom, height: sheet.height * zoom }} page={page} traces={saved}
        draft={{ kind: "length", points: [{ x: 0.1, y: 0.1 }, { x, y: 0.1 }], value: length(x * 10) }} />
    );
    const { container, rerender } = render(draw(1, 0.2));
    const line = container.querySelector("polyline")!;
    const path = line.getAttribute("points");
    rerender(draw(1, 0.3));
    expect(screen.getByText("3,00 m")).toBeVisible();
    rerender(draw(3, 0.4));
    expect(container.querySelector("polyline")).toBe(line);
    expect(line).toHaveAttribute("points", path);
    // 7 CSS pixels of halo, at a sheet scale of 1.5 pixels per page point.
    expect(Number(line.getAttribute("stroke-width")) * 1.5).toBeCloseTo(7);
    expect(Number(container.querySelector("circle")!.getAttribute("r")) * 1.5).toBeCloseTo(4.5);
    expect(line.closest("svg")).toHaveAttribute("width", String(sheet.width * 3));
    expect(screen.getByText("4,00 m")).toBeVisible();
  });

  it("lists every tracé for assistive tech: what it is, its value and scale, its author", () => {
    render(<PlanTracesLayer sheet={sheet} page={page} traces={traces} />);
    const list = screen.getByRole("list", { name: "Tracés sur le plan : 6" });
    expect(list).toBeInTheDocument();
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual([
      "Longueur : 12,45 m, page vérifiée · 1/50, tracée par Camille Martin",
      "Surface : 36,20 m², page vérifiée · 1/50",
      "Longueur : 7,10 m, échelle posée à la main · 1/52,3",
      "Longueur, sans valeur : échelle refusée",
      "Annotation à main levée, crayon rouge",
      "Note : « Gaine à créer », tracée par Louis Bernard",
    ]);
  });

  it("shows each value on its chip, says when it rests on a scale posed by hand or has no scale", () => {
    render(<PlanTracesLayer sheet={sheet} page={page} traces={traces} />);
    expect(screen.getByText("12,45 m")).toBeVisible();
    expect(screen.getByText("36,20 m²")).toBeVisible();
    // The chip names the scale as a scale: « à la main » says how a tracé was laid, never where its scale comes from.
    expect(screen.getByText("· échelle posée", { exact: false }).parentElement).toHaveTextContent("7,10 m · échelle posée");
    expect(screen.queryByText(/· à la main/)).not.toBeInTheDocument();
    expect(screen.getByText("Sans échelle")).toBeVisible();
    expect(screen.getByText("Gaine à créer")).toBeVisible();
  });

  it("says which tracé is selected in words, not by a colour alone", () => {
    render(<PlanTracesLayer sheet={sheet} page={page} traces={traces} selected={["room"]} />);
    const item = screen.getByText(/^Surface : 36,20 m²/);
    expect(item).toHaveTextContent("sélectionnée");
    expect(item).toHaveAttribute("aria-current", "true");
    expect(screen.getByText(/^Longueur : 12,45 m/)).not.toHaveAttribute("aria-current");
  });

  it("shows the value of the stroke in progress", () => {
    render(<PlanTracesLayer sheet={sheet} page={page} traces={[]}
      draft={{ kind: "length", points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.1 }], value: length(3.5) }} />);
    expect(screen.getByText("3,50 m")).toBeVisible();
    expect(screen.getByRole("list", { name: "Tracés sur le plan : 0" })).toBeEmptyDOMElement();
  });

  it("is no stop of the tab order", () => {
    const { container } = render(<PlanTracesLayer sheet={sheet} page={page} traces={traces} selected={["run"]} />);
    expect(container.querySelectorAll("[tabindex], button, a, input, textarea, select")).toHaveLength(0);
  });
});

function Frame({ tool, onIntent }: { tool: PlanPointerTool; onIntent: (intent: PlanPointerIntent) => void }) {
  const frame = useRef<HTMLDivElement>(null);
  usePlanPointers(frame, { tool, onIntent });
  return <div ref={frame} data-testid="plan" />;
}

/** jsdom's PointerEvent is a MouseEvent: the pointer's own fields are set on it. */
function pointer(target: Element, type: string, fields: { pointerId: number; pointerType: string; clientX: number; clientY: number; button?: number; buttons?: number }) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: fields.clientX, clientY: fields.clientY, button: fields.button ?? 0, buttons: fields.buttons ?? 1 });
  for (const [name, value] of Object.entries({ pointerId: fields.pointerId, pointerType: fields.pointerType, width: 1, height: 1 })) {
    Object.defineProperty(event, name, { value });
  }
  target.dispatchEvent(event);
}

describe("the pointers of a plan's frame", () => {
  it("keeps two fingers and a long press on the plan, and gives them back when it leaves", () => {
    const { unmount } = render(<Frame tool="draw" onIntent={() => {}} />);
    const plan = screen.getByTestId("plan");
    expect(plan.style.getPropertyValue("touch-action")).toBe("none");
    expect(plan.style.getPropertyValue("user-select")).toBe("none");
    unmount();
    expect(plan.style.getPropertyValue("touch-action")).toBe("");
  });

  it("turns a pen's stroke into the intents of the active tool", () => {
    const intents: PlanPointerIntent[] = [];
    render(<Frame tool="draw" onIntent={(intent) => intents.push(intent)} />);
    const plan = screen.getByTestId("plan");
    pointer(plan, "pointerdown", { pointerId: 2, pointerType: "pen", clientX: 10, clientY: 10 });
    pointer(plan, "pointermove", { pointerId: 2, pointerType: "pen", clientX: 40, clientY: 10 });
    pointer(plan, "pointerup", { pointerId: 2, pointerType: "pen", clientX: 40, clientY: 10, buttons: 0 });
    expect(intents.map((intent) => intent.type)).toEqual(["stroke-start", "stroke-move", "stroke-end"]);
  });

  it("cancels the stroke in progress when the tool changes", () => {
    const onIntent = vi.fn();
    const { rerender } = render(<Frame tool="draw" onIntent={onIntent} />);
    pointer(screen.getByTestId("plan"), "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: 10, clientY: 10 });
    rerender(<Frame tool="select" onIntent={onIntent} />);
    expect(onIntent).toHaveBeenLastCalledWith({ type: "stroke-cancel", reason: "tool-changed" });
  });
});
