import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist";

import { DossierSplit } from "./DossierSplit";
import { drawingOpeningPage } from "./IntakePdfPreview";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.removeItem("workspace-size:dossier:liste:permille");
});

it("resizes both panes, remembers the ratio and stacks narrow views without losing their contents", () => {
  let width = 1016;
  let resize = () => {};
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.stubGlobal("ResizeObserver", class {
    constructor(read: () => void) { resize = read; }
    observe() {}
    disconnect() {}
  });
  const show = () => render(<DossierSplit><input aria-label="Filtre" /><div>Aperçu</div></DossierSplit>);
  const grip = () => screen.getByRole("separator", { name: "Largeur de la liste des pièces" });
  const first = show();
  expect(grip()).toHaveAttribute("aria-valuenow", "460");
  fireEvent.pointerDown(grip(), { button: 0, clientX: 460, pointerId: 1, pointerType: "mouse" });
  fireEvent.pointerMove(grip(), { clientX: 580, pointerId: 1, pointerType: "mouse" });
  fireEvent.pointerUp(grip(), { clientX: 580, pointerId: 1, pointerType: "mouse" });
  expect(grip().parentElement?.style.gridTemplateColumns).toMatch(/^580px 16px /);
  fireEvent.keyDown(grip(), { key: "Enter" });
  fireEvent.keyDown(grip(), { key: "ArrowRight" });
  expect(grip()).toHaveAttribute("aria-valuenow", "500");
  first.unmount();
  width = 1216;
  show();
  expect(grip()).toHaveAttribute("aria-valuenow", "600");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "RDC" } });
  width = 580;
  act(resize);
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getByText("Aperçu")).toBeVisible();
  width = 1216;
  act(resize);
  expect(screen.getByRole("textbox")).toHaveValue("RDC");
  fireEvent.doubleClick(grip());
  expect(grip()).toHaveAttribute("aria-valuenow", "552");
});

it("recognises a title sheet followed by a large landscape plan, preserving ordinary PDFs", async () => {
  const pdf = (sizes: number[][]) => ({
    numPages: sizes.length,
    getPage: async (n: number) => ({ getViewport: () => ({
      width: sizes[n - 1][0], height: sizes[n - 1][1],
    }) }) as PDFPageProxy,
  });
  const title = [595, 842], plan = [3370, 2384];
  expect(await drawingOpeningPage(pdf([title, plan]))).toBe(2);
  expect(await drawingOpeningPage(pdf([plan, plan]))).toBe(1);
  expect(await drawingOpeningPage(pdf([title, title]))).toBe(1);
  expect(await drawingOpeningPage(pdf([title, plan, plan]))).toBe(1);
  expect(await drawingOpeningPage(pdf([title]))).toBe(1);
});
