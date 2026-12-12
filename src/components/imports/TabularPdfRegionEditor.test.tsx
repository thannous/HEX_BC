import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TabularPdfRegionEditor } from "./TabularPdfRegionEditor";

const { getDocument, readDpgfZone, DpgfZoneReadError } = vi.hoisted(() => ({
  getDocument: vi.fn(), readDpgfZone: vi.fn(), DpgfZoneReadError: class extends Error {},
}));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {}, AnnotationMode: { DISABLE: 0 } }));
vi.mock("@/lib/imports/pdf-zone-reader", () => ({ readDpgfZone, DpgfZoneReadError }));

const table = { method: "ocr", headers: ["Désignation", "Quantité", "Unité", "PU"], rows: [["Té EF", "3", "u", "12,50"]] };

function pageProxy(width: number, height: number) {
  return {
    getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
  };
}

const portrait = pageProxy(600, 800);
const landscape = pageProxy(800, 600);

function fixtureFile() {
  const file = new File(["%PDF-fictif"], "DPGF fictive.pdf", { type: "application/pdf" });
  return Object.assign(file, { arrayBuffer: async () => new ArrayBuffer(file.size) });
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Lire une zone du PDF" }));
  await screen.findByRole("img", { name: "Page 1 du PDF" });
}

function keyboardBounds() {
  for (const [edge, value] of [["Gauche", "10"], ["Haut", "25"], ["Droite", "50"], ["Bas", "75"]]) {
    fireEvent.change(screen.getByRole("textbox", { name: `${edge} (%)` }), { target: { value } });
  }
}

beforeEach(() => {
  getDocument.mockReset().mockReturnValue({
    promise: Promise.resolve({ numPages: 2, getPage: async (number: number) => number === 1 ? portrait : landscape }),
    destroy: vi.fn().mockResolvedValue(undefined),
  });
  readDpgfZone.mockReset();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("opens the PDF on demand and returns the selected page and corrected cells only after confirmation", async () => {
  const user = userEvent.setup();
  const loadFile = vi.fn(async () => fixtureFile());
  const accept = vi.fn();
  readDpgfZone.mockResolvedValue({
    ...table, uncertainCells: [{ row: 0, column: 3, reason: "boundary", text: "12," }],
  });
  render(<TabularPdfRegionEditor loadFile={loadFile} onAccept={accept} />);
  expect(loadFile).not.toHaveBeenCalled();
  expect(getDocument).not.toHaveBeenCalled();

  await open(user);
  await user.click(screen.getByRole("button", { name: "Page suivante" }));
  await screen.findByRole("img", { name: "Page 2 du PDF" });
  keyboardBounds();
  expect(readDpgfZone).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Lire la zone" }));
  await screen.findByRole("img", { name: "Extrait original du PDF, page 2" });
  expect(readDpgfZone).toHaveBeenCalledWith(
    landscape, { x: 0.1, y: 0.25, width: 0.4, height: 0.5 }, expect.any(AbortSignal),
  );

  expect(screen.getByRole("textbox", { name: "PU, ligne 1" }))
    .toHaveAccessibleDescription("Sur la limite de la zone · 12,");
  const amount = screen.getByRole("textbox", { name: "Quantité, ligne 1" });
  fireEvent.change(amount, { target: { value: "x".repeat(2001) } });
  await user.click(screen.getByRole("button", { name: "Valider cette zone" }));
  expect(screen.getByRole("alert")).toHaveTextContent("La cellule de la ligne 1, colonne 2, dépasse 2 000 caractères.");
  expect(accept).not.toHaveBeenCalled();

  fireEvent.change(amount, { target: { value: "4" } });
  await user.click(screen.getByRole("button", { name: "Valider cette zone" }));
  expect(accept).toHaveBeenCalledExactlyOnceWith({
    page: 2, box: { x: 0.1, y: 0.25, width: 0.4, height: 0.5 },
    method: "ocr", headers: table.headers, rows: [["Té EF", "4", "u", "12,50"]],
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Lire une zone du PDF" })).toHaveFocus());
});

it("clears the selection and ignores the earlier result when the page changes during reading", async () => {
  const user = userEvent.setup();
  let resolve: (value: typeof table) => void = () => undefined;
  readDpgfZone.mockReturnValue(new Promise<typeof table>(done => { resolve = done; }));
  const accept = vi.fn();
  render(<TabularPdfRegionEditor loadFile={async () => fixtureFile()} onAccept={accept} />);

  await open(user);
  keyboardBounds();
  await user.click(screen.getByRole("button", { name: "Lire la zone" }));
  await waitFor(() => expect(readDpgfZone).toHaveBeenCalled());
  const signal = readDpgfZone.mock.calls[0][2] as AbortSignal;
  await user.click(screen.getByRole("button", { name: "Page suivante" }));
  await screen.findByRole("img", { name: "Page 2 du PDF" });
  expect(signal.aborted).toBe(true);
  await act(async () => { resolve(table); });
  expect(screen.getByRole("textbox", { name: "Gauche (%)" })).toHaveValue("");
  expect(screen.queryByRole("table", { name: "Cellules de la zone" })).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.getByRole("button", { name: "Lire une zone du PDF" })).toHaveFocus());
  expect(accept).not.toHaveBeenCalled();
});

it("normalizes a backward pointer drag and surfaces the reader’s size limit", async () => {
  const user = userEvent.setup();
  readDpgfZone.mockRejectedValue(new DpgfZoneReadError("Cadrez une zone plus petite pour la lecture d’image."));
  render(<TabularPdfRegionEditor loadFile={async () => fixtureFile()} onAccept={vi.fn()} />);
  await open(user);

  const surface = screen.getByTestId("dpgf-zone-selection");
  vi.spyOn(surface, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 50, 400, 200));
  Object.defineProperty(surface, "setPointerCapture", { value: vi.fn() });
  function point(type: string, clientX: number, clientY: number) {
    const event = new MouseEvent(type, { bubbles: true, clientX, clientY, button: 0 });
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
    fireEvent(surface, event);
  }

  point("pointerdown", 400, 200);
  point("pointermove", 300, 150);
  point("pointerup", 200, 100);

  // The next contact becomes a pinch. Keep the rectangle drawn before that gesture.
  const finger = { pointerType: "touch", pointerId: 2, isPrimary: true, clientX: 300, clientY: 140, button: 0 };
  fireEvent.pointerDown(surface, finger);
  fireEvent.pointerDown(surface, { ...finger, pointerId: 3, isPrimary: false, clientX: 340 });
  fireEvent.pointerMove(surface, { ...finger, pointerId: 3, isPrimary: false, clientX: 380 });
  fireEvent.pointerUp(surface, finger);
  fireEvent.pointerUp(surface, { ...finger, pointerId: 3, isPrimary: false });
  await user.click(screen.getByRole("button", { name: "Lire la zone" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Cadrez une zone plus petite pour la lecture d’image.");
  expect(readDpgfZone).toHaveBeenCalledWith(
    portrait, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, expect.any(AbortSignal),
  );
});
