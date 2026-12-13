import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { frame, PLAN, pointerEvent, PROJECT, setUpHandMeasuresTests, VIEWER } from "@/components/takeoff/hand-measures/HandMeasures.test-utils";
import { WorkspaceToolbar } from "@/components/workspace";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { AnnotationView } from "@/lib/takeoff/plan-annotations/contracts";
import { newAnnotation } from "@/lib/takeoff/plan-annotations/geometry";
import { AnnotationLayer } from "./AnnotationLayer";
import { AnnotationScope } from "./AnnotationScope";
import { AnnotationButton, AnnotationPalette } from "./AnnotationTools";

const client = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/takeoff/plan-annotations/client", () => ({ annotationClient: () => client }));

setUpHandMeasuresTests();
const empty: AnnotationView = { viewer: VIEWER, revision: 0, editable: true, marks: [] };
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name));
const surface = () => screen.getByTestId("annotations-feuille");

function sheet(page = 1, canReview = true, otherTool = false) {
  return <div data-workspace="">
    <AnnotationScope projectId={PROJECT} page={page} canReview={canReview} plan={PLAN}>
      <WorkspaceToolbar label="Outils du plan"><AnnotationButton rail otherTool={otherTool} leave={() => {}} /></WorkspaceToolbar>
      <AnnotationLayer frame={frame({ page, overlay: document.body })} navigating={!otherTool} />
      <AnnotationPalette sheetWidth={1000} />
    </AnnotationScope>
  </div>;
}
function point(type: string, x: number, y: number, pointerType = "pen", id = 1) {
  pointerEvent(surface(), "pointer" + type, { pointerType, pointerId: id, clientX: x, clientY: y });
}
function tap(x: number, y: number) {
  point("down", x, y, "mouse");
  point("up", x, y, "mouse");
}

async function start() {
  const view = render(sheet());
  press("Annoter");
  await waitFor(() => expect(surface()).toHaveAttribute("data-tool", "ink"));
  return view;
}
beforeEach(() => {
  client.read.mockReset().mockResolvedValue(empty);
  client.save.mockReset().mockImplementation(async ({ revision }) => ({ revision: revision + 1 }));
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () =>
    document.querySelector('[data-kind="note"]') ?? document.querySelector("[data-annotation]") ?? surface() });
});
afterEach(() => { Reflect.deleteProperty(document, "elementFromPoint"); });

describe("Annoter", () => {
  it("yields the first press to a newly armed measurement before the palette's close effect", async () => {
    const seen: boolean[] = [];
    function Tool({ measuring }: { measuring: boolean }) {
      useLayoutEffect(() => {
        if (measuring) seen.push(surface().classList.contains("pointer-events-none") && !surface().hasAttribute("data-tool"));
      }, [measuring]);
      return sheet(1, true, measuring);
    }
    const view = render(<Tool measuring={false} />);
    press("Annoter");
    await waitFor(() => expect(surface()).toHaveAttribute("data-tool", "ink"));
    expect(surface()).toHaveClass("pointer-events-auto");
    view.rerender(<Tool measuring />);
    expect(seen).toEqual([true]);
    expect(button("Annoter")).toHaveAttribute("aria-pressed", "false");
    expect(client.save).not.toHaveBeenCalled();
  });

  it("keeps a whole stroke, ignores the palm, cancels interrupted strokes and switches pages without leakage", async () => {
    const { rerender } = await start();
    point("down", 50, 50);
    point("down", 370, 290, "touch", 2);
    point("up", 370, 290, "touch", 2);
    point("move", 300, 240);
    point("up", 600, 150);
    await screen.findByText("Enregistré");
    expect(client.save).toHaveBeenCalledWith({ viewer: VIEWER, revision: 0, marks: [
      expect.objectContaining({ kind: "ink", points: [{ x: 0.05, y: 0.1 }, { x: 0.3, y: 0.48 }, { x: 0.6, y: 0.3 }] }),
    ] });
    point("down", 100, 50);
    point("cancel", 100, 50);
    expect(client.save).toHaveBeenCalledTimes(1);
    rerender(sheet(2));
    await waitFor(() => expect(surface()).toHaveAttribute("data-tool", "ink"));
    expect(surface().querySelector("[data-annotation]")).toBeNull();
    expect(button("Annuler l’annotation")).toBeDisabled();
  });

  it("edits and rotates text, moves it as a block and cancels a note without saving it", async () => {
    await start();
    press("Texte");
    tap(100, 70);
    const field = screen.getByLabelText("Texte sur le plan");
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "DN54\nà confirmer" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await screen.findByText("Enregistré");
    press("Modifier");
    fireEvent.change(screen.getByLabelText("Texte sur le plan"), { target: { value: "Vérifié" } });
    press("Valider");
    press("Pivoter de 15°");
    // The shared fixture gives every element the full paper box. This label is centred at (100,70).
    surface().querySelector('[data-kind="text"]')!.getBoundingClientRect = () => new DOMRect(75, 58, 50, 24);
    point("down", 100, 70);
    point("move", 150, 100);
    point("up", 150, 100);
    await screen.findByText("Enregistré");
    expect(client.save.mock.calls.at(-1)?.[0].marks).toMatchObject([{ kind: "text", text: "Vérifié", angle: 15, at: { x: 0.15, y: 0.2 } }]);
    press("Note");
    tap(360, 80);
    fireEvent.change(screen.getByLabelText("Contenu de la note"), { target: { value: "Brouillon" } });
    press("Annuler la saisie");
    expect(surface().querySelectorAll("[data-annotation]")).toHaveLength(1);
    press("Fermer les annotations");
    expect(surface()).not.toHaveAttribute("data-tool");
  });

  it("reads a note in navigation and with a pen tap without inking it, but a stroke still draws", async () => {
    const mark = { ...newAnnotation("note", { x: 0.3, y: 0.2 }, "blue", 1, 1, false), kind: "note" as const,
      at: { x: 0.3, y: 0.2 }, text: "Contrôler le raccord" };
    client.read.mockResolvedValueOnce({ ...empty, marks: [mark] });
    render(sheet());
    fireEvent.click(await screen.findByRole("button", { name: /Lire la note/ }));
    expect(await screen.findByText("Contrôler le raccord")).toBeVisible();
    fireEvent.keyDown(document.body, { key: "Escape" });
    press("Annoter");
    press("Réduire les outils");
    point("down", 300, 100);
    point("up", 301, 101);
    expect(surface()).toHaveAttribute("data-tool", "select");
    expect(screen.getByTestId("annotations-palette")).toHaveTextContent("Contrôler le raccord");
    expect(client.save).not.toHaveBeenCalled();
    press("Développer les outils");
    press("Crayon");
    point("down", 300, 100);
    point("move", 350, 125);
    point("up", 300, 100);
    await waitFor(() => expect(client.save).toHaveBeenCalledOnce());
    expect(client.save.mock.calls[0][0].marks).toMatchObject([{ kind: "note" }, { kind: "ink" }]);
  });

  it("keeps a concurrent change made while text was being edited, as well as the new wording", async () => {
    const mark = { ...newAnnotation("note", { x: 0.3, y: 0.2 }, "blue", 1, 1, false), kind: "note" as const,
      at: { x: 0.3, y: 0.2 }, text: "Initial" };
    const pending = Promise.withResolvers<AnnotationView>();
    client.read.mockResolvedValueOnce({ ...empty, marks: [mark] }).mockReturnValueOnce(pending.promise);
    client.save.mockRejectedValueOnce(new TakeoffApiError("stale", 409, null, "ANNOTATIONS_STALE"));
    await start();
    point("down", 300, 100);
    point("up", 310, 110);
    press("Sélection d’annotations");
    tap(300, 100);
    press("Modifier");
    const field = screen.getByLabelText("Contenu de la note");
    fireEvent.change(field, { target: { value: "Ici" } });
    await act(async () => pending.resolve({ ...empty, revision: 1, marks: [{ ...mark, text: "Ailleurs" }] }));
    fireEvent.keyDown(field, { key: "Enter" });
    await screen.findByText("Enregistré");
    expect(client.save.mock.calls.at(-1)?.[0].marks).toMatchObject([{ text: "Ailleurs" }, { kind: "ink" }, { text: "Ici" }]);
  });

  it("does not leave an unload prompt behind after a page switch and a failed save", async () => {
    client.save.mockRejectedValue(new Error());
    const view = await start();
    tap(70, 40);
    await screen.findByRole("alert");
    view.rerender(sheet(2));
    await screen.findByText(/Reprenez les annotations/);
    const guarded = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(guarded()).toBe(true);
    view.unmount();
    expect(guarded()).toBe(false);
  });

  it("opens with B and never erases a remote edit that arrived under the eraser", async () => {
    const mark = newAnnotation("ink", { x: 0.1, y: 0.2 }, "blue", 1, 1, false);
    const pending = Promise.withResolvers<AnnotationView>();
    client.read.mockResolvedValueOnce({ ...empty, marks: [mark] }).mockReturnValueOnce(pending.promise);
    client.save.mockRejectedValueOnce(new TakeoffApiError("stale", 409, null, "ANNOTATIONS_STALE"));
    render(sheet());
    fireEvent.keyDown(document.body, { key: "b" });
    await waitFor(() => expect(surface()).toHaveAttribute("data-tool", "ink"));
    tap(400, 200);
    press("Gomme");
    point("down", 100, 100);
    await act(async () => pending.resolve({ ...empty, revision: 1, marks: [{ ...mark, color: "red" }] }));
    point("up", 100, 100);
    await screen.findByText("Enregistré");
    expect(surface().querySelectorAll("[data-annotation]")).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(surface()).not.toHaveAttribute("data-tool");
  });
});
