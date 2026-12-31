import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The viewer laid out as a workshop (the atelier, the targeted review), as the member meets it. Ways it fails, written
// before the code:
// - F12: the panels leave (« Plan seul », a panel folded, the end column narrowed) and a plan the member zoomed doubles
//   in size: the free area grew and the scale was its fit times the zoom; the pages kept across pages (TI-721) drift
//   the same way;
// - the page of a multi-page reading is chosen in a select of the settings, out of reach under the plan's tools;
// - « Aucun emplacement repéré » shown while the review has no line chosen; the page's unverified scale a paragraph in
//   a folded panel;
// - the status bar does not say which plan is shown.
// jsdom lays nothing out: the frame measures 1200 × 800 px, the start column covers its left `startWidth` pixels.

const { getDocument, documents, pageTexts } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  documents: new Map<string, { pages: number }>(),
  /** The text layer of each page of the upload, as pdf.js gives it (PDF user space, origin bottom-left). */
  pageTexts: new Map<number, Array<{ str: string; transform: number[]; width: number }>>(),
}));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { PageStatusProvider } from "@/components/shell/page-status";
import { useAtelierPanels } from "@/components/takeoff/atelier/atelier-layout";
import { INITIAL_REGISTER_FILTER } from "@/components/takeoff/atelier/atelier-register";
import { atelierPostPick, AtelierPostsTable, useAtelierSheetFocus } from "@/components/takeoff/atelier/AtelierFrameParts";
import { createTakeoffToolViewStore, TakeoffToolViewContext } from "@/components/takeoff/takeoff-tool-view";
import { TakeoffVectorViewer, type TakeoffVectorViews } from "@/components/takeoff/review/TakeoffVectorViewer";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";

const JOB = "11111111-1111-4111-8111-111111111111";
const UPLOAD = "http://127.0.0.1:54321/storage/v1/object/sign/takeoff-files/t/j/plan-fictif.pdf?token=fictional";
const A3 = [1190.55, 841.89];
const A4 = [841.89, 595.28];
const scale = (status: string, reason: string | null = null) => ({ status, reason, denominator: 50, cartouche: null,
  format: { cartouche: "Format A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null });
const reading = (size: number[], scaleStatus = "format", reason: string | null = null) => ({ schema_version: 1, reading_version: 4,
  mode: "layers", size_pt: size, rotate: 0, location: { zone: null, level: null, source: null }, scale: scale(scaleStatus, reason),
  legend: [], detection: 1, groups: [], groups_total: 0, labels: null, surfaces: [] });
const geometry = { schema_version: 1, kind: "network", network: "EF", material: "per", dn: 16, zone: null, level: null, groups: [],
  segments_m: [[1.25, 6.03, 6.25, 6.03]], polygon_m: null, length_m: 5, area_m2: null, transform: null };
const itemOf = (index: number) => `8888888${index}-8888-4888-8888-888888888888`;
function page(index: number, sourcePage: number, size = A3, scaleStatus = "format", reason: string | null = null) {
  return { id: `7777777${index}-7777-4777-8777-777777777777`, plan_file_id: null, source_file_name: "Plan fictif R+1.pdf",
    source_page: sourcePage, reading: reading(size, scaleStatus, reason), items: [{ takeoff_item_id: itemOf(index), geometry }] };
}

let startWidth = 300;
let frameWidth = 1200;
const box = (left: number, top: number, right: number, bottom: number) =>
  ({ left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON: () => ({}) }) as DOMRect;
const observers: Array<() => void> = [];

beforeEach(() => {
  startWidth = 300;
  frameWidth = 1200;
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => frameWidth);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => 800);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const slot = this.getAttribute("data-workspace-slot");
    if (slot === "start") return box(0, 0, startWidth, 800);
    if (slot === "end") return box(1200, 0, 1200, 800);
    // The toolbar's band is read from what the bottom slot holds: here it covers nothing.
    if (slot === "bottom" || this.parentElement?.getAttribute("data-workspace-slot") === "bottom") return box(0, 800, 1200, 800);
    if (slot === "top" || slot === "top-end") return box(0, 0, 1200, 0);
    return box(0, 0, frameWidth, 800);
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: () => void) { observers.push(() => this.callback()); }
    observe() {}
    disconnect() {}
  });
  getDocument.mockImplementation(({ url }: { url: string }) => ({
    promise: Promise.resolve({
      numPages: documents.get(url)?.pages ?? 1,
      getPage: (number: number) => Promise.resolve({
        userUnit: 1,
        getViewport: ({ scale: factor }: { scale: number }) => ({ width: A3[0] * factor, height: A3[1] * factor,
          transform: [factor, 0, 0, -factor, 0, A3[1] * factor], convertToViewportPoint: (x: number, y: number) => [x * factor, (A3[1] - y) * factor] }),
        getTextContent: () => Promise.resolve({ items: pageTexts.get(number) ?? [] }),
        cleanup: () => undefined,
        render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
      }),
    }),
    destroy: () => Promise.resolve(),
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  getDocument.mockReset();
  documents.clear();
  pageTexts.clear();
  observers.length = 0;
});

function stubReading(pages: unknown[]) {
  documents.set(UPLOAD, { pages: 3 });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200,
    json: async () => ({ ok: true, data: { job_id: JOB, pages, source_download_url: UPLOAD } }) })));
}

async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const OPEN = { posts: true, networks: false, settings: false, poste: false };
const control = (choice: boolean, set: (open: boolean) => void = () => undefined) => ({ choice, frameFolded: false, usedAt: () => 0, use: () => undefined, set, frame: () => undefined });
const panels = { layout: "wide" as const, open: OPEN, set: () => undefined, control: (name: keyof typeof OPEN) => control(OPEN[name]) };
const workshop = (extra: object = {}) => ({ root: createRef<HTMLElement>(), postLabel: "Ligne fictive", panels,
  posts: <p>Les lignes</p>, ...extra });

const rounded = (value: number) => Math.round(value * 1000) / 1000;
const geometryWidth = () => rounded(Number(screen.getByRole("group", { name: "Géométrie mesurée" }).getAttribute("width")));
const sheetOffset = (container: HTMLElement) => {
  const [x, y = 0] = (container.querySelector<HTMLElement>("[data-workshop-sheet]")!.style.transform.match(/-?\d+(\.\d+)?(?=px)/g) ?? [])
    .map(Number);
  return { x: rounded(x), y: rounded(y) };
};
/** The free area changes as a panel folds or a column is resized: the frame measures it again. */
async function freeAreaFrom(left: number) {
  startWidth = left;
  act(() => observers.forEach((notify) => notify()));
  await settle();
}
const fitOf = (size: number[], left: number) => Math.min((1200 - left) / size[0], 800 / size[1]);
/** The plan as shown: its size and where it sits in the frame. */
const shown = (container: HTMLElement) => {
  const drawing = screen.getByRole("group", { name: "Géométrie mesurée" });
  return { width: geometryWidth(), height: rounded(Number(drawing.getAttribute("height"))), offset: sheetOffset(container) };
};
/** Fitted in the free area that starts `left` pixels into the frame: the whole plan within it, and « Ajuster » changes
 *  nothing. */
async function expectFittedFrom(container: HTMLElement, left: number) {
  const before = shown(container);
  const edge = 0.001;
  expect(before.offset.x).toBeGreaterThanOrEqual(left - edge);
  expect(before.offset.y).toBeGreaterThanOrEqual(-edge);
  expect(before.offset.x + before.width).toBeLessThanOrEqual(1200 + edge);
  expect(before.offset.y + before.height).toBeLessThanOrEqual(800 + edge);
  fireEvent.click(screen.getByRole("button", { name: /^Ajuster/ }));
  await settle();
  expect(shown(container)).toEqual(before);
}

describe("TakeoffVectorViewer in a workshop, when the free area changes (F12)", () => {
  it("fits a fitted plan again in the new free area", async () => {
    stubReading([page(1, 1)]);
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    expect(geometryWidth()).toBe(rounded(A3[0] * fitOf(A3, 300)));
    await freeAreaFrom(100);
    expect(geometryWidth()).toBe(rounded(A3[0] * fitOf(A3, 100)));
  });

  // Chosen: the point at the centre of the old free area is at the centre of the new one, at the same scale.
  it("keeps a zoomed plan's scale, and the point it showed at the centre of the free area", async () => {
    stubReading([page(1, 1)]);
    const { container } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Zoom avant" }));
    await settle();
    const before = { width: geometryWidth(), offset: sheetOffset(container) };
    expect(before.width).toBe(rounded(A3[0] * fitOf(A3, 300) * 1.25));
    const pixels = before.width / A3[0];
    // The page point under the old centre (300 + 900 / 2, 400).
    const centred = { x: (750 - before.offset.x) / pixels, y: (400 - before.offset.y) / pixels };

    await freeAreaFrom(100);
    expect(geometryWidth()).toBe(before.width);
    const after = sheetOffset(container);
    // Now under the new centre (100 + 1100 / 2, 400).
    expect(rounded(650 - after.x)).toBe(rounded(centred.x * pixels));
    expect(rounded(400 - after.y)).toBe(rounded(centred.y * pixels));

    // « Ajuster » fits it in the area shown now.
    fireEvent.click(screen.getByRole("button", { name: "Ajuster" }));
    await settle();
    expect(geometryWidth()).toBe(rounded(A3[0] * fitOf(A3, 100)));
  });

  // Round 3 of the review: a note arriving under 64rem while the member drags the plan changed the free area; the drag's
  // offset, taken in the area it started in, was written into the view rebased meanwhile and the plan jumped under the
  // pointer. Chosen: the plan follows the pointer to its release, then takes the new area as any view does.
  it("keeps the plan under the pointer when the free area changes during a drag, and takes the new area after it", async () => {
    stubReading([page(1, 1)]);
    if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => undefined;
    const { container } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Zoom avant" }));
    await settle();
    const plan = container.querySelector<HTMLElement>("[data-workshop-frame]")!;
    const fitArea = () => container.querySelector<HTMLElement>("[data-workshop-fit-area]")!.style.left;
    const before = sheetOffset(container);
    const pointer = { pointerId: 1, isPrimary: true, button: 0 };
    fireEvent.pointerDown(plan, { ...pointer, clientX: 500, clientY: 400 });
    await freeAreaFrom(100);
    expect(sheetOffset(container)).toEqual(before);
    fireEvent.pointerMove(plan, { ...pointer, clientX: 530, clientY: 420 });
    expect(sheetOffset(container)).toEqual({ x: before.x + 30, y: before.y + 20 });
    expect(fitArea()).toBe("300px");

    fireEvent.pointerUp(plan, { ...pointer, clientX: 530, clientY: 420 });
    await settle();
    expect(fitArea()).toBe("100px");
  });

  // Round 2 of the lot's review: every way a drag ends, not only the pointer let go, takes the area held meanwhile.
  it.each([
    ["the pointer cancelled", (plan: HTMLElement) => fireEvent.pointerCancel(plan, { pointerId: 1, isPrimary: true })],
    ["the pointer leaving the plan", (plan: HTMLElement) => fireEvent.pointerOut(plan, { pointerId: 1, isPrimary: true, relatedTarget: document.body })],
    ["a second finger", (plan: HTMLElement) => fireEvent.pointerDown(plan, { pointerId: 2, isPrimary: false, button: 0, clientX: 600, clientY: 400 })],
    ["Ctrl + wheel", (plan: HTMLElement) => fireEvent.wheel(plan, { ctrlKey: true, deltaY: -100 })],
  ])("takes the free area held during a drag once it ends by %s", async (way, end) => {
    stubReading([page(1, 1)]);
    if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => undefined;
    const { container } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    const plan = container.querySelector<HTMLElement>("[data-workshop-frame]")!;
    // The fitted plan does not move under the member's finger while the free area changes; once the drag ends, a plan
    // still fitted fits itself in what the panels now leave free. Ctrl + wheel zooms it: it is no longer fitted, and
    // the next « Ajuster » fits it there.
    const fitted = shown(container);
    fireEvent.pointerDown(plan, { pointerId: 1, isPrimary: true, button: 0, clientX: 500, clientY: 400 });
    await freeAreaFrom(100);
    expect(shown(container)).toEqual(fitted);
    act(() => { end(plan); });
    await settle();
    if (way === "Ctrl + wheel") {
      expect(shown(container).width).toBeGreaterThan(fitted.width);
      fireEvent.click(screen.getByRole("button", { name: /^Ajuster/ }));
      await settle();
    } else {
      // Fitted again in the wider area: larger than it was.
      expect(shown(container).width).toBeGreaterThan(fitted.width);
    }
    await expectFittedFrom(container, 100);
  });

  it("keeps the meaning of a page's view left on another page while the free area changed", async () => {
    stubReading([page(1, 1), page(2, 2, A4)]);
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Zoom avant" }));
    await settle();
    const zoomedA4 = geometryWidth();
    fireEvent.click(screen.getByRole("button", { name: "Page précédente" }));
    await settle();
    await freeAreaFrom(0);
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    await settle();
    expect(geometryWidth()).toBe(zoomedA4);
  });

  it("opens a sheet mounted again on the view its workshop kept", async () => {
    stubReading([page(1, 1)]);
    let kept: TakeoffVectorViews | undefined;
    const held = workshop({ readVectorViews: () => kept, keepVectorViews: (views: TakeoffVectorViews) => { kept = views; } });
    const { container, rerender } = render(<TakeoffVectorViewer key="first" jobId={JOB} planSetId={null} workshop={held} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Zoom avant" }));
    await settle();
    const left = shown(container);
    rerender(<TakeoffVectorViewer key="second" jobId={JOB} planSetId={null} workshop={held} />);
    await settle();
    expect(shown(container)).toEqual(left);
    expect(left.width).toBe(rounded(A3[0] * fitOf(A3, 300) * 1.25));
  });
});

describe("TakeoffVectorViewer in a workshop, the page and the notes over the plan", () => {
  it("chooses the page of a multi-page reading in the toolbar, not in the settings", async () => {
    stubReading([page(1, 1), page(2, 4)]);
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    const toolbar = screen.getByRole("toolbar", { name: "Zoom du plan" });
    expect(within(toolbar).getByText("Page 1 - 1 / 2 pages lues")).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Page précédente" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(within(toolbar).getByRole("button", { name: "Page suivante" }));
    await settle();
    expect(within(toolbar).getByText("Page 4 - 2 / 2 pages lues")).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Page suivante" })).toHaveAttribute("aria-disabled", "true");
    // The settings no longer choose it: the toolbar's reading does, and only it.
    expect(screen.getAllByLabelText("Page lue")).toHaveLength(1);
  });

  // Round 3 of the review: main's « Page lue » reached any page read directly and named its file; the arrows alone walk a
  // reading of twenty pages over several files one step at a time, without saying which file a page comes from.
  it("jumps to any page read from the reading between the arrows, each page named with its file", async () => {
    stubReading([page(1, 1), { ...page(2, 4), source_file_name: "Plan fictif R+2.pdf" }, page(3, 7)]);
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    const toolbar = screen.getByRole("toolbar", { name: "Zoom du plan" });
    const choice = within(toolbar).getByRole("combobox", { name: "Page lue" });
    expect(within(choice).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["Plan fictif R+1.pdf - page 1", "Plan fictif R+2.pdf - page 4", "Plan fictif R+1.pdf - page 7"]);
    expect(choice).toHaveAccessibleDescription("Page 1 - 1 / 3 pages lues");
    fireEvent.change(choice, { target: { value: page(3, 7).id } });
    await settle();
    expect(within(toolbar).getByText("Page 7 - 3 / 3 pages lues")).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Page suivante" })).toHaveAttribute("aria-disabled", "true");
  });

  it("says the page a sheet fixes, without arrows to leave it", async () => {
    stubReading([page(1, 2)]);
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} sourcePage={2} sourceName="Plan fictif R+1.pdf" workshop={workshop()} />);
    await settle();
    const toolbar = screen.getByRole("toolbar", { name: "Zoom du plan" });
    expect(within(toolbar).getByText("Page 2 - page de la feuille")).toBeInTheDocument();
    expect(within(toolbar).queryByRole("button", { name: /^Page/ })).not.toBeInTheDocument();
  });

  it("says its host's subject has no place on the page, in the host's words, and nothing while the host has no subject", async () => {
    stubReading([page(1, 1)]);
    const noLocation = "Aucun emplacement repéré pour cette ligne sur cette page.";
    const atelier = "Aucun emplacement repéré pour ce poste sur cette feuille.";
    // The review with no line chosen: nothing to say.
    const { rerender } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop({ noLocation: null })} />);
    await settle();
    expect(screen.queryByText(/Aucun emplacement repéré/)).not.toBeInTheDocument();
    // The atelier always shows a post: one with nothing located on the sheet says so.
    rerender(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    expect(screen.getByText(atelier)).toHaveAttribute("role", "status");
    rerender(<TakeoffVectorViewer jobId={JOB} planSetId={null} focusItemIds={["99999999-9999-4999-8999-999999999999"]}
      workshop={workshop({ noLocation })} />);
    await settle();
    expect(screen.getByText(noLocation)).toHaveAttribute("role", "status");
    rerender(<TakeoffVectorViewer jobId={JOB} planSetId={null} focusItemIds={[itemOf(1)]} workshop={workshop({ noLocation })} />);
    await settle();
    expect(screen.queryByText(noLocation)).not.toBeInTheDocument();
  });

  it("says an unverified scale once, as a warning over the plan", async () => {
    stubReading([page(1, 1, A3, "unverified", "no_scale")]);
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    const sentence = "Échelle non vérifiée : ni longueur ni surface sur cette page.";
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    expect(screen.getByText(sentence)).toHaveAttribute("data-tone", "warning");
  });

  it("says once, over the plan, that the letters are drawn, with the way to the dossier, in place of the scale and the post not found", async () => {
    const drawn = page(1, 1, A3, "unverified", "no_scale");
    const sheet = { ...drawn, reading: { ...drawn.reading, drawn_letters: true }, items: [] as typeof drawn.items };
    stubReading([sheet]);
    // « Réseaux » open, as on a wide screen: it keeps its own sentence.
    const { unmount } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} projectId="affaire-fictive"
      workshop={workshop({ panels: { ...panels, open: { ...OPEN, networks: true }, control: () => control(true) } })} />);
    await settle();
    const note = screen.getAllByText(/non sélectionnable/);
    expect(note).toHaveLength(1);
    expect(note[0].closest("[data-tone]")).toHaveAttribute("data-tone", "warning");
    expect(note[0]).toHaveTextContent("Texte non sélectionnable : échelle et étiquettes non lues. Demandez le DWG ou un PDF au texte sélectionnable.");
    expect(screen.queryByText(/Échelle non vérifiée \(|Aucun emplacement repéré/)).toBeNull();
    expect(screen.getByRole("group", { name: "Réseaux" })).toHaveTextContent("Aucun réseau mesuré sur cette page.");
    expect(screen.getByRole("link", { name: "Voir le dossier" })).toHaveAttribute("href", "/dashboard/affaires/affaire-fictive?view=dossier#intake");
    unmount();

    // A scale given by hand is read; the pipes drawn on layers of that name are measured without a label.
    const calibrated = { ...drawn.reading, drawn_letters: true, scale: scale("calibrated") };
    stubReading([{ ...sheet, reading: calibrated }, { ...page(2, 2), reading: calibrated }]);
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    expect(screen.getByText(/non sélectionnable/)).toHaveTextContent("Texte non sélectionnable : étiquettes non lues. Demandez le DWG ou un PDF au texte sélectionnable.");
    expect(screen.queryByRole("link", { name: "Voir le dossier" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    await settle();
    expect(screen.queryByText(/non sélectionnable/)).toBeNull();
  });

  it("hands the shell the plan shown, its page in the file and a scale it stands behind, and nothing without a plan", async () => {
    stubReading([page(1, 2)]);
    const publish = vi.fn();
    const { unmount } = render(<PageStatusProvider value={{ rank: () => 1, publish }}>
      <TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />
    </PageStatusProvider>);
    await settle();
    expect(publish).toHaveBeenLastCalledWith(expect.anything(), JSON.stringify({ sheet: "Plan fictif R+1.pdf", scale: "1/50", page: "p. 2/3" }));
    unmount();
    expect(publish).toHaveBeenLastCalledWith(expect.anything(), null);

    stubReading([page(1, 1, A3, "unverified", "no_scale")]);
    publish.mockClear();
    render(<PageStatusProvider value={{ rank: () => 1, publish }}>
      <TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />
    </PageStatusProvider>);
    await settle();
    expect(publish).toHaveBeenLastCalledWith(expect.anything(), JSON.stringify({ sheet: "Plan fictif R+1.pdf", page: "p. 1/3" }));
  });

  it("names the host's panels, adds its own under the posts, and folds it with Escape", async () => {
    stubReading([page(1, 1)]);
    const fold = vi.fn();
    render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop({
      names: { posts: { title: "Lignes à revoir", count: 3 }, poste: { title: "Décision", landmark: "complementary" } },
      poste: <p>La décision</p>,
      startPanels: [{ panelKey: "coverage", title: "Couverture", count: "2 à voir", control: control(true, fold), children: <button type="button">Dedans</button> }],
    })} />);
    await settle();
    expect(screen.getByRole("button", { name: "Lignes à revoir" })).toHaveAccessibleDescription("3");
    expect(screen.getByRole("complementary", { name: "Décision" })).toBeInTheDocument();
    const start = screen.getByRole("button", { name: "Lignes à revoir" }).closest("[data-workspace-slot]")!;
    expect([...start.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["Lignes à revoir", "Couverture", "Rechercher dans les plans", "Réseaux", "Réglages et preuves"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Dedans" }), { key: "Escape" });
    expect(fold).toHaveBeenCalledWith(false);
  });
});

// Fifth review of the frame: the workshop mounts its viewer again for each sheet it shows. Under 64rem the new frame kept
// open the sheet last in the tree (« Poste sélectionné »), not the one the member was working in: a post picked from « Liste des postes »
// folded the list it was picked from, and the keyboard was left on the page. Sixth review: « Réseaux » and « Réglages et
// preuves » mount only once the reading has answered; a trace's settings, taken for a use as they arrived, folded
// « Liste des postes » again and took the keyboard to its heading; and every later mount for the same post took the keyboard back.
describe("TakeoffVectorViewer in the workshop, mounted again for the sheet picked", () => {
  const post = (index: number) => ({ itemId: itemOf(index), label: `Poste fictif ${index}`, expectedUnit: "ml", reference: null, observed: null,
    readings: [{ planKey: "plan-fictif", answer: { answerId: `6666666${index}-6666-4666-8666-666666666666`, revision: "r1", observations: [{ page: 1 }] } }],
  }) as unknown as ItemTableResponseLine;
  const ROWS = [post(1), post(2)];

  function Atelier({ visit }: Readonly<{ visit: number }>) {
    const root = useRef<HTMLElement>(null);
    const heading = useRef<HTMLHeadingElement>(null);
    const { panels } = useAtelierPanels("overlay");
    const [shown, setShown] = useState({ itemId: itemOf(1), answerId: "66666661-6666-4666-8666-666666666666", page: 1 });
    const focus = useAtelierSheetFocus(heading, { workshop: true, shown: atelierPostPick(shown), waiting: false, postsShown: true });
    return <section ref={root}>
      <h1 ref={heading} tabIndex={-1}>Atelier de métré</h1>
      {/* What a trace does as it starts: the screen asks the settings open. */}
      <button type="button" onClick={() => panels.set("settings", true)}>Suivre une conduite</button>
      <TakeoffVectorViewer key={`${atelierPostPick(shown)}:${visit}`} jobId={JOB} planSetId={null} workshop={{ root, panels, postLabel: "Poste fictif",
        poste: <p>Le poste montré</p>,
        posts: <AtelierPostsTable rows={ROWS} selected={shown} sections={null} gapReview={false} planKey={undefined} proofName={() => "Feuille 1"}
          register={{ index: new Map(), showQuantities: true, filters: INITIAL_REGISTER_FILTER, change: () => undefined, total: ROWS.length, onDetail: () => undefined }}
          picked={focus.picked} open={(target) => focus.pick(target, () => {
            setShown({ itemId: target.itemId, answerId: target.answerId, page: target.page });
            return true;
          })} /> }} />
    </section>;
  }

  it("keeps « Liste des postes » open with the keyboard on the post picked, over « Poste sélectionné » and a trace's settings used before", async () => {
    frameWidth = 820;
    stubReading([page(1, 1)]);
    const { rerender } = render(<Atelier visit={1} />);
    await settle();
    const toggle = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(toggle("Poste sélectionné"));
    fireEvent.click(screen.getByRole("button", { name: "Suivre une conduite" }));
    fireEvent.click(toggle("Liste des postes"));
    await settle();
    expect(toggle("Poste sélectionné")).toHaveAttribute("aria-expanded", "false");
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "false");
    const list = () => screen.getByRole("table", { name: "Postes affichés dans l'atelier" });
    within(list()).getByRole("button", { name: "Poste fictif 2" }).focus();
    fireEvent.click(within(list()).getByRole("button", { name: "Poste fictif 2" }));
    // The reading answers after the frame is mounted: the settings and the networks come then.
    await settle();
    expect(toggle("Réglages et preuves")).toBeInTheDocument();
    expect(toggle("Liste des postes")).toHaveAttribute("aria-expanded", "true");
    expect(toggle("Poste sélectionné")).toHaveAttribute("aria-expanded", "false");
    expect(toggle("Réglages et preuves")).toHaveAttribute("aria-expanded", "false");
    expect(list()).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).toHaveTextContent("Poste fictif 2");

    // The same post mounted again later (another visit): the keyboard, left on the page, stays there.
    act(() => (document.activeElement as HTMLElement).blur());
    rerender(<Atelier visit={2} />);
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("TakeoffVectorViewer in the workshop: direct room tool and grouped finish_tag summary", () => {
  it("opens settings and starts room find mode from AtelierPlanToolbar, disables pointer tools, restores focus on Escape, and reports grouped m² without auto-saving", async () => {
    const surfaceGeometry = (areaM2: number, polygonM: number[]) => ({
      schema_version: 1,
      kind: "surface",
      network: null,
      material: null,
      dn: null,
      zone: null,
      level: null,
      groups: ["proposal:piece"],
      segments_m: [],
      polygon_m: polygonM,
      length_m: null,
      area_m2: areaM2,
      transform: null,
    });
    const surfacePage = {
      ...page(1, 1),
      surface_sheet: { name: "A9.1-sols.pdf", index: "B", retained: true, can_edit: true, scale_usable: true },
      items: [
        {
          takeoff_item_id: itemOf(1),
          geometry: surfaceGeometry(12.5, [0, 0, 5, 0, 5, 2.5, 0, 2.5]),
          dxf_label: "Bureau 101",
          finish_tag: "LVT-1",
          can_deduct_surface: true,
          surface_scale_usable: true,
        },
        {
          takeoff_item_id: itemOf(2),
          geometry: surfaceGeometry(16, [5, 0, 9, 0, 9, 4, 5, 4]),
          dxf_label: "Bureau 102",
          finish_tag: "LVT-1",
          can_deduct_surface: true,
          surface_scale_usable: true,
        },
      ],
    };
    stubReading([surfacePage]);

    const onReport = vi.fn();
    function RoomWorkshop() {
      const root = useRef<HTMLElement>(null);
      const { panels: livePanels } = useAtelierPanels("wide");
      return (
        <section ref={root}>
          <TakeoffVectorViewer
            jobId={JOB}
            planSetId={null}
            workshop={{ root, panels: livePanels, postLabel: "Sol souple PVC", posts: <p>Les postes</p> }}
            roomReportTarget={{
              posteLabel: "Sol souple PVC",
              unit: "m²",
              canReport: true,
              onReport,
            }}
          />
        </section>
      );
    }

    render(<RoomWorkshop />);
    await settle();

    const settingsToggle = screen.getByRole("button", { name: "Réglages et preuves" });
    expect(settingsToggle).toHaveAttribute("aria-expanded", "false");

    const roomButton = screen.getByRole("button", { name: "Mesurer une pièce" });
    expect(roomButton).toBeEnabled();
    expect(roomButton).toHaveAttribute("aria-pressed", "false");

    // Start room capture directly from the toolbar
    fireEvent.click(roomButton);
    await settle();

    expect(settingsToggle).toHaveAttribute("aria-expanded", "true");
    expect(roomButton).toHaveAttribute("aria-disabled", "true");
    expect(roomButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Sélectionner" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Panoramique" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(/Cliquez à l'intérieur de la pièce/i)).toBeVisible();

    // Escape cancels room capture and returns focus to the toolbar button
    fireEvent.keyDown(screen.getByRole("region", { name: "Lecture vectorielle du plan" }), { key: "Escape" });
    await settle();
    expect(roomButton).not.toHaveAttribute("aria-disabled", "true");
    expect(roomButton).toHaveAttribute("aria-pressed", "false");
    expect(document.activeElement).toBe(roomButton);

    // Grouped summary is shown in settings and prefills the displayed poste via onReport
    const summaryRegion = screen.getByRole("region", { name: "Synthèse des pièces par finition" });
    expect(summaryRegion).toHaveTextContent("LVT-1");
    expect(summaryRegion).toHaveTextContent("28,5 m²");
    fireEvent.click(within(summaryRegion).getByRole("button", { name: "Reporter dans le poste" }));
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenCalledWith({
      groupLabel: "LVT-1",
      areaM2: 28.5,
      roomCount: 2,
      proof: expect.stringContaining("Repère LVT-1 (2 pièces · 28,5 m²)"),
    });
  });
});

// The shortcut of the poste's screen opens the workshop with « Mesurer une pièce » asked for: armed once, when the sheet
// allows it; dropped, without an error, where it cannot.
describe("TakeoffVectorViewer in the workshop: a room measure asked for on arrival", () => {
  const sheet = (state: { retained?: boolean; can_edit?: boolean } = {}) =>
    ({ name: "A9.1-sols.pdf", index: "B", retained: true, can_edit: true, scale_usable: true, ...state });

  function AskedWorkshop({ onSettled }: { onSettled: () => void }) {
    const root = useRef<HTMLElement>(null);
    const { panels: livePanels } = useAtelierPanels("wide");
    // The screen ends the ask when the viewer has settled it, as the workshop does.
    const [asked, setAsked] = useState(true);
    return (
      <section ref={root}>
        <TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={{ root, panels: livePanels, postLabel: "Sol souple PVC", posts: <p>Les postes</p> }}
          roomAsked={asked} onRoomAskSettled={() => { onSettled(); setAsked(false); }} />
      </section>
    );
  }

  it("arms the tool once the plan is drawn, and never again after the member leaves it", async () => {
    stubReading([{ ...page(1, 1), surface_sheet: sheet() }]);
    const onSettled = vi.fn();
    render(<AskedWorkshop onSettled={onSettled} />);
    await settle();
    const room = screen.getByRole("button", { name: "Mesurer une pièce" });
    expect(room).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Réglages et preuves" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/Cliquez à l'intérieur de la pièce/i)).toBeVisible();
    expect(onSettled).toHaveBeenCalledTimes(1);
    // Left by the member: the ask is spent, the tool stays off.
    fireEvent.keyDown(screen.getByRole("region", { name: "Lecture vectorielle du plan" }), { key: "Escape" });
    await settle();
    expect(room).toHaveAttribute("aria-pressed", "false");
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("opens as it does without the ask where the sheet takes no room: no surface sheet, or a sheet read only", async () => {
    stubReading([page(1, 1)]);
    const onSettled = vi.fn();
    render(<AskedWorkshop onSettled={onSettled} />);
    await settle();
    expect(screen.queryByRole("button", { name: "Mesurer une pièce" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSettled).toHaveBeenCalledTimes(1);
    cleanup();

    stubReading([{ ...page(1, 1), surface_sheet: sheet({ can_edit: false }) }]);
    const readOnly = vi.fn();
    render(<AskedWorkshop onSettled={readOnly} />);
    await settle();
    const room = screen.getByRole("button", { name: "Mesurer une pièce" });
    expect(room).toHaveAttribute("aria-pressed", "false");
    expect(room).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByText(/Cliquez à l'intérieur de la pièce/i)).toBeNull();
    expect(readOnly).toHaveBeenCalledTimes(1);
  });
});

describe("TakeoffVectorViewer in a workshop, brought to the post picked", () => {
  it("zooms in on the focused geometry and lays it in the middle of the free area, instead of staying fitted", async () => {
    stubReading([page(1, 1)]);
    const { container } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} focusItemIds={[itemOf(1)]} />);
    await settle();
    const plan = shown(container);
    expect(plan.width).toBeGreaterThan(rounded(A3[0] * fitOf(A3, 300)));
    // The pipe's middle (metres at 1/50, as the fixture's geometry) on screen: inside the free area, near its middle.
    const metresPerPoint = 50 * 0.0254 / 72;
    const scaleShown = plan.width / A3[0];
    const middle = { x: plan.offset.x + (3.75 / metresPerPoint) * scaleShown, y: plan.offset.y + (6.03 / metresPerPoint) * scaleShown };
    expect(Math.abs(middle.x - (300 + 1200) / 2)).toBeLessThan(2);
    expect(Math.abs(middle.y - 400)).toBeLessThan(2);
  });

  it("moves to the post in one short motion, none for who asked the system for less", async () => {
    for (const reduced of [false, true]) {
      const animate = vi.fn(() => ({ cancel: vi.fn(), playState: "running" }));
      Object.defineProperty(Element.prototype, "animate", { configurable: true, writable: true, value: animate });
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduce"), media: query,
        addEventListener: () => undefined, removeEventListener: () => undefined }));
      stubReading([page(1, 1)]);
      render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} focusItemIds={[itemOf(1)]} />);
      await settle();
      expect(animate).toHaveBeenCalledTimes(reduced ? 0 : 1);
      cleanup();
      delete (Element.prototype as { animate?: unknown }).animate;
    }
  });

  it("puts the temporary mark on the vector sheet and keeps the controls outside its zoom", async () => {
    stubReading([page(1, 1)]);
    const tools = createTakeoffToolViewStore();
    const { container } = render(<TakeoffToolViewContext.Provider value={tools}>
      <TakeoffVectorViewer jobId={JOB} planSetId={null} sourcePage={1} sourceName="Plan fictif R+1.pdf"
        workshop={workshop({ visitId: 1, answerRevision: "B" })} />
    </TakeoffToolViewContext.Provider>);
    await settle();
    await waitFor(() => expect(tools.read().planMark).toBeDefined());
    const mark = { kind: "diamond", label: "WC", box: { x0: 0.2, y0: 0.5, x1: 0.3, y1: 0.7 } } as const;
    expect(tools.read().planMark?.owner).toBe(tools.read().atelierPlan);
    act(() => { expect(tools.read().planMark?.preview(mark)).toBe(true); });
    const overlay = () => screen.getByRole("img", { name: "Repère temporaire - WC" });
    const sheet = container.querySelector("[data-workshop-sheet]")!;
    expect(sheet).toContainElement(overlay());
    expect(sheet).not.toContainElement(screen.getByRole("group", { name: "Aperçu du repère" }));
    expect(screen.queryByRole("button", { name: "Enregistrer la forme" })).toBeNull();
    const width = Number(overlay().getAttribute("width"));
    act(() => { expect(tools.read().atelierFrame?.move({ x: 25, y: 60, zoom: 2 })).toBe(true); });
    await waitFor(() => expect(tools.read().atelierFrame?.position.zoom).toBe(2));
    expect(tools.read().planMark?.current()).toEqual(mark);
    expect(Number(overlay().getAttribute("width"))).toBeCloseTo(width * 2);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(tools.read().planMark?.current()).toBeNull();
  });

  it("frames a point on the vector sheet relative to the free area, then restores the whole drawing", async () => {
    stubReading([page(1, 1)]);
    const tools = createTakeoffToolViewStore();
    const { container } = render(<TakeoffToolViewContext.Provider value={tools}>
      <TakeoffVectorViewer jobId={JOB} planSetId={null} sourcePage={1} sourceName="Plan fictif R+1.pdf"
        workshop={workshop({ visitId: 1, answerRevision: "B" })} />
    </TakeoffToolViewContext.Provider>);
    await settle();
    await waitFor(() => expect(tools.read().atelierFrame?.lecture).toBe("vectorielle"));
    act(() => { expect(tools.read().atelierFrame?.move({ x: 28, y: 71, zoom: 3 })).toBe(true); });
    await settle();
    await waitFor(() => expect(tools.read().atelierFrame?.position.zoom).toBe(3));
    const sheet = shown(container);
    expect(sheet.offset.x + 0.28 * sheet.width).toBeCloseTo(750, 2);
    expect(sheet.offset.y + 0.71 * sheet.height).toBeCloseTo(400, 2);
    act(() => { expect(tools.read().atelierFrame?.move({ x: 50, y: 50, zoom: 1 })).toBe(true); });
    await settle();
    await expectFittedFrom(container, 300);
  });

  it("stays fitted without a focus", async () => {
    stubReading([page(1, 1)]);
    const { container } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} workshop={workshop()} />);
    await settle();
    await expectFittedFrom(container, 300);
  });
});

describe("TakeoffVectorViewer in a workshop, « Rechercher dans les plans »", () => {
  it("finds a tag cut in two on another sheet, opens that sheet read-only, marks the hit and goes back to the post's", async () => {
    const piece = (str: string, x: number, y: number) => ({ str, transform: [8, 0, 0, 8, x, y], width: str.length * 5 });
    pageTexts.set(1, [piece("Colonne EF-Arr", 200, 600)]);
    pageTexts.set(2, [piece("CS-ESC", 400, 300), piece("B1", 432, 300), piece("Légende", 40, 800)]);
    const pages = [page(1, 1), page(2, 2), page(3, 3)];
    (pages[1].reading.location as { level: string | null }).level = "R+1";
    stubReading(pages);
    const tools = createTakeoffToolViewStore();
    const { container } = render(<TakeoffToolViewContext.Provider value={tools}>
      <TakeoffVectorViewer jobId={JOB} planSetId={null} sourcePage={1} sourceName="Plan fictif R+1.pdf"
        workshop={workshop({ visitId: 1, answerRevision: "B" })} />
    </TakeoffToolViewContext.Provider>);
    await settle();
    expect(screen.getByRole("button", { name: "Rechercher dans les plans" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Texte à trouver" })).toBeNull();

    // Pressed in the page's header, the keys stay the browser's; after a press on the plan, they open the search.
    const header = document.createElement("button");
    document.body.append(header);
    header.focus();
    fireEvent.keyDown(header, { key: "f", ctrlKey: true });
    await settle();
    expect(screen.queryByRole("searchbox", { name: "Texte à trouver" })).toBeNull();
    header.remove();
    fireEvent.pointerDown(container.querySelector("[data-workshop-frame]")!);
    fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
    await settle();
    const field = screen.getByRole("searchbox", { name: "Texte à trouver" });
    fireEvent.change(field, { target: { value: "cs esc b1" } });
    await settle();
    expect(screen.getByText("3 feuilles lues", { exact: false })).toBeInTheDocument();
    const sheet = screen.getByRole("region", { name: "Plan fictif R+1 - page 2" });
    expect(within(sheet).getByText("Niveau R+1")).toBeInTheDocument();
    expect(within(sheet).getByText("1 résultat")).toBeInTheDocument();
    expect(screen.getByText("Plan fictif R+1 - page 3 - Feuille sans texte lisible")).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "CS-ESC B1" }));
    await settle();
    expect(screen.getByText("Feuille ouverte depuis la recherche, en lecture seule.")).toBeInTheDocument();
    expect(screen.getByText("Résultat 1 / 1")).toBeInTheDocument();
    expect(tools.read().atelierPlan).toBeUndefined();
    expect(tools.read().atelierFrame).toBeUndefined();
    const mark = container.querySelector<HTMLElement>("[data-plan-search-hit]")!;
    expect(mark).not.toBeNull();
    expect(Number.parseFloat(mark.style.left)).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Revenir à Plan fictif R+1 - page 1" }));
    await settle();
    expect(screen.queryByText("Feuille ouverte depuis la recherche, en lecture seule.")).toBeNull();
    expect(container.querySelector("[data-plan-search-hit]")).toBeNull();
    expect(tools.read().atelierPlan).toMatchObject({ visitId: 1, answerRevision: "B" });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(screen.getByText("Feuille ouverte depuis la recherche, en lecture seule.")).toBeInTheDocument();
  });
});

describe("comparison on the original sheet of the register", () => {
  it.each(["Mesurer", "Vérifier"])("keeps the trace and the viewport in %s, without deciding a quantity", async mode => {
    const source = page(1, 1);
    source.items.push({ takeoff_item_id: itemOf(2), geometry: { ...geometry, segments_m: [[1.25, 2, 6.25, 2]] } });
    stubReading([source]);
    const paint = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      clearRect: vi.fn(), drawImage: paint, rect: vi.fn(), beginPath: vi.fn(), stroke: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const remember = vi.fn();
    const register = { itemId: "poste", showQuantities: false, strip: () => null, evidence: () => null, head: null,
      observations: [1, 1, 2].map(n => ({ vectorItemId: itemOf(n), role: n === 1 ? "contribution" : "candidate", page: 1 })),
      current: null, remember, matches: () => [], open: vi.fn() };
    const host = workshop({ register, panels: { ...panels, open: { ...OPEN, settings: mode === "Mesurer" } } });
    const { container } = render(<TakeoffVectorViewer jobId={JOB} planSetId={null} sourcePage={1} sourceName={source.source_file_name}
      focusItemIds={[itemOf(1), itemOf(2)]} workshop={host} />);
    await settle();
    const trace = container.querySelector(`[data-workshop-geometry="${itemOf(1)}"]`)!;
    const before = shown(container);
    fireEvent.keyDown(trace, { key: "Enter" });
    expect(remember).toHaveBeenCalledWith(itemOf(1));
    if (mode === "Mesurer") {
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Voir les vues" }));
    }
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Comparaison visuelle");
    expect(dialog).toHaveTextContent("Indice à vérifier");
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    expect(paint).toHaveBeenCalled();
    expect(dialog).not.toHaveTextContent("Même élément");
    fireEvent.click(within(dialog).getByRole("button", { name: "Retour au poste" }));
    expect(trace).toHaveAttribute("aria-pressed", "true");
    expect(shown(container)).toEqual(before);
    expect(register.open).not.toHaveBeenCalled();
  });
});
