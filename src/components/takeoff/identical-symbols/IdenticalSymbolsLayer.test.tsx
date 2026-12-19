import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// pdfjs is replaced by a one-page document; the count's scopes by what each case needs of them.
const { getDocument, tools } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  tools: { marks: null as null | { mode: { kind: string } }, search: null as null | { selecting: string | null },
    hand: null as null | { tool: string | null; laid: number; busy: boolean; setTool: (tool: null) => void } },
}));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));
vi.mock("@/components/takeoff/count-marks/CountMarksScope", () => ({ useCountMarks: () => tools.marks }));
vi.mock("@/components/takeoff/count-marks/CountSymbolSearch", () => ({ useCountSymbolSearch: () => tools.search }));
vi.mock("@/components/takeoff/hand-measures/handMeasuresContext", () => ({ useHandMeasures: () => tools.hand }));

import { IdenticalSymbolsLayer } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import { ItemDetailPlanFrame, ItemDetailPlanPane, useItemDetailPlan, type ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { IdenticalSymbolsResponse } from "@/lib/takeoff/identical-symbols-contracts";

// « Symboles identiques » on the plan's real frame: what the estimator can do and see. Fictional identifiers and sheet.
const PROJECT = "11111111-1111-4111-8111-111111111111";
const JOB = "f0000000-0000-4000-8000-000000000001";
const FILE = "c0000000-0000-4000-8000-000000000001";
const A3 = { width: 1190.55, height: 841.89 };
const ready = { state: "ready", view: {
  plan: { key: FILE, name: "Plan fictif R+1", planFileId: FILE, generation: null, contentSha256: null, pageCount: 2, pagesRead: [1, 2] },
  reading: { jobId: JOB, status: "completed", finishedAt: null },
  document: { kind: "attested", href: `/api/takeoff/jobs/${JOB}/vector-plans/${FILE}` },
} } as unknown as ItemDetailPlanResolution;

function Plan({ page = 1, selection = false }: { page?: number; selection?: boolean }) {
  const plan = useItemDetailPlan({ resolution: ready, page, pagesOfInterest: [1, 2], emptyMessage: "Aucun plan.", onPage: () => undefined });
  return <>
    {selection && <button type="button" aria-pressed={plan.selecting} onClick={() => plan.setSelecting(true)}>Sélectionner</button>}
    <ItemDetailPlanFrame plan={plan} layer={(frame) => <IdenticalSymbolsLayer frame={frame} projectId={PROJECT} />} />
  </>;
}

const copy = (x: number, y: number, legend = false) => ({ box: { x0: x - 0.01, y0: y - 0.01, x1: x + 0.01, y1: y + 0.01 }, legend });
const NINE: IdenticalSymbolsResponse = { status: "vector", example: copy(0.5, 0.4).box, elapsedMs: 12, occurrences: [
  copy(0.5, 0.4), copy(0.2, 0.2), copy(0.4, 0.2), copy(0.6, 0.2), copy(0.8, 0.2), copy(0.2, 0.6), copy(0.4, 0.6), copy(0.6, 0.6),
  copy(0.8, 0.6), copy(0.95, 0.05, true),
] };
const answer = (data: IdenticalSymbolsResponse) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
const nothing = (status: IdenticalSymbolsResponse["status"] = "no_symbol"): IdenticalSymbolsResponse =>
  ({ status, example: null, occurrences: [], elapsedMs: 3 });

let fetchMock: ReturnType<typeof vi.fn>;
const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));

async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
const plan = () => screen.getByTestId("poste-detail-plan");
/** A press and release without moving, on the page at these pixels of the frame. */
async function tap(clientX: number, clientY: number, target: Element = screen.getByRole("img", { name: "Plan fictif R+1, page 1" })) {
  fireEvent.pointerDown(target, { ...mouse, clientX, clientY });
  fireEvent.pointerUp(target, { ...mouse, clientX, clientY });
  fireEvent.click(target, { detail: 1, clientX, clientY });
  await settle();
}
const bar = () => screen.queryByRole("group", { name: "Symboles identiques" });
/** What the tool says: its one live region, kept mounted (the bar shows the same words). */
const said = () => screen.getByTestId("symboles-identiques-annonce");
/** The tool armed by its key, as from the toolbar. */
const arm = () => fireEvent.keyDown(document.body, { key: "s" });
const current = () => screen.getAllByTestId("symbole-identique").filter((ring) => ring.hasAttribute("data-current"));

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
  getDocument.mockImplementation(() => ({
    promise: Promise.resolve({ numPages: 2, getPage: () => Promise.resolve({
      getViewport: ({ scale }: { scale: number }) => ({ width: A3.width * scale, height: A3.height * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    }) }),
    destroy: () => Promise.resolve(),
  }));
  fetchMock = vi.fn(async () => answer(NINE));
  vi.stubGlobal("fetch", fetchMock);
  tools.marks = { mode: { kind: "idle" } };
  tools.search = { selecting: null };
  tools.hand = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  getDocument.mockReset();
});

describe("« Symboles identiques » on the plan", () => {
  it("gives a pending search up for selection and returns to symbols only when explicitly armed", async () => {
    let release: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
    render(<Plan selection />);
    await settle();
    await tap(500, 300);
    const select = screen.getByRole("button", { name: "Sélectionner" });
    fireEvent.click(select);
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { release(answer(NINE)); });
    await settle();
    expect(bar()).toBeNull();
    fireEvent.keyDown(document.body, { key: "s" });
    expect(select).toHaveAttribute("aria-pressed", "false");
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");
    fireEvent.click(select);
    expect(bar()).toBeNull();
    expect(select).toHaveAttribute("aria-pressed", "true");
  });

  it("asks for the symbol under a tap and counts its copies, the legend's apart and never counted", async () => {
    render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(sent()).toEqual([{ jobId: JOB, planFileId: FILE, page: 1, tab: expect.any(String), at: { x: expect.closeTo(0.5, 2), y: expect.any(Number),
      tolerance: expect.any(Number) } }]);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/affaires/${PROJECT}/takeoff/count-marks/identical-symbols`);
    expect(said()).toHaveTextContent("9 symboles identiques sur cette feuille · 1 dans la légende, non compté");
    expect(within(bar()!).getByText("1 / 9")).toBeInTheDocument();
    expect(screen.getAllByTestId("symbole-identique").filter((ring) => ring.hasAttribute("data-legend"))).toHaveLength(1);
    expect(current()).toHaveLength(1);
  });

  it("visits the copies one by one from the bar, the tapped one first, and back round", async () => {
    render(<Plan />);
    await settle();
    await tap(500, 300);
    const visited = [current()[0]];
    fireEvent.click(screen.getByRole("button", { name: "Symbole suivant" }));
    expect(screen.getByText("2 / 9")).toBeInTheDocument();
    expect(current()[0]).not.toBe(visited[0]);
    fireEvent.click(screen.getByRole("button", { name: "Symbole précédent" }));
    fireEvent.click(screen.getByRole("button", { name: "Symbole précédent" }));
    expect(screen.getByText("9 / 9")).toBeInTheDocument();
    // The bar's presses are its own: none is a tap on the plan.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("closes with Escape, and with a tap beside the copies", async () => {
    render(<Plan />);
    await settle();
    await tap(500, 300);
    fireEvent.keyDown(plan(), { key: "Escape" });
    expect(bar()).toBeNull();
    expect(screen.queryAllByTestId("symbole-identique")).toHaveLength(0);

    await tap(500, 300);
    expect(bar()).not.toBeNull();
    fetchMock.mockImplementation(async () => answer(nothing()));
    await tap(80, 650);
    expect(bar()).toBeNull();
    expect(screen.queryAllByTestId("symbole-identique")).toHaveLength(0);
  });

  it("closes when the page changes", async () => {
    const { rerender } = render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(bar()).not.toBeNull();
    rerender(<Plan page={2} />);
    await settle();
    expect(bar()).toBeNull();
  });

  it("asks nothing while a count mark is being placed or a search's rectangle is drawn", async () => {
    tools.marks = { mode: { kind: "add" } };
    const { rerender } = render(<Plan />);
    await settle();
    await tap(500, 300);
    tools.marks = { mode: { kind: "idle" } };
    tools.search = { selecting: "example" };
    rerender(<Plan />);
    await settle();
    await tap(500, 300);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
  });

  it("asks nothing while a hand measure's tool is on: its taps are the measure's", async () => {
    tools.hand = { tool: "trace", laid: 0, busy: false, setTool: vi.fn() };
    render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
  });

  it("pans on a drag without asking anything", async () => {
    render(<Plan />);
    await settle();
    const page = screen.getByRole("img", { name: "Plan fictif R+1, page 1" });
    const before = page.parentElement!.style.transform;
    fireEvent.pointerDown(page, { ...mouse, clientX: 500, clientY: 300 });
    fireEvent.pointerMove(page, { ...mouse, clientX: 560, clientY: 330 });
    fireEvent.pointerUp(page, { ...mouse, clientX: 560, clientY: 330 });
    fireEvent.click(page, { detail: 1, clientX: 560, clientY: 330 });
    await settle();
    expect(page.parentElement!.style.transform).not.toBe(before);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["vector", "raster"] as const)("lets a member refine a %s suggestion without rearming the tool", async status => {
    fetchMock.mockImplementation(async () => answer({ ...NINE, status, occurrences: [
      copy(0.5, 0.4), { ...copy(0.4, 0.2), ...(status === "vector" ? { doubts: ["stroke" as const] } : {}) },
    ] }));
    render(<Plan />);
    await settle();
    arm();
    await tap(500, 300);
    expect(said()).not.toHaveTextContent("qu’une fois");
    fireEvent.click(screen.getByRole("button", { name: "Encadrer le symbole" }));
    expect(screen.getByRole("group", { name: "Rectangle du symbole" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("says when nothing is recognised, and searches again from a framed symbol", async () => {
    fetchMock.mockImplementation(async () => answer(nothing()));
    render(<Plan />);
    await settle();
    arm();
    await tap(500, 300);
    expect(said()).toHaveTextContent("Aucun symbole reconnu ici. Touchez le centre du symbole ou encadrez-le.");
    fireEvent.click(screen.getByRole("button", { name: "Encadrer le symbole" }));
    const rectangle = screen.getByRole("group", { name: "Rectangle du symbole" });
    vi.spyOn(rectangle, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1000, height: 707, right: 1000,
      bottom: 707, x: 0, y: 0, toJSON: () => ({}) });
    fetchMock.mockImplementation(async () => answer(NINE));
    fireEvent.pointerDown(rectangle, { ...mouse, clientX: 480, clientY: 270 });
    fireEvent.pointerUp(rectangle, { ...mouse, clientX: 520, clientY: 300 });
    await settle();
    expect(sent().at(-1)).toEqual({ jobId: JOB, planFileId: FILE, page: 1, tab: expect.any(String),
      box: { x0: 0.48, y0: expect.closeTo(270 / 707, 3), x1: 0.52, y1: expect.closeTo(300 / 707, 3) } });
    expect(said()).toHaveTextContent("9 symboles identiques sur cette feuille");
  });

  it("asks to frame the symbol on a scan", async () => {
    fetchMock.mockImplementation(async () => answer(nothing("raster")));
    render(<Plan />);
    await settle();
    arm();
    await tap(500, 300);
    expect(said()).toHaveTextContent("Ce plan est une image : encadrez le symbole.");
    expect(screen.getByRole("button", { name: "Encadrer le symbole" })).toBeInTheDocument();
  });

  it("stays silent after a tap on the idle plan that finds nothing: only the armed tool says so", async () => {
    fetchMock.mockImplementation(async () => answer(nothing()));
    render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();
    expect(said()).toHaveTextContent("");
  });

  it("forgets it was armed when another tool takes the plan", async () => {
    const { rerender } = render(<Plan />);
    await settle();
    arm();
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");
    tools.marks = { mode: { kind: "add" } };
    rerender(<Plan />);
    await settle();
    expect(bar()).toBeNull();
    tools.marks = { mode: { kind: "idle" } };
    rerender(<Plan />);
    await settle();
    // A later tap on the idle plan is the implicit one again: nothing found, nothing said.
    fetchMock.mockImplementation(async () => answer(nothing()));
    await tap(500, 300);
    expect(bar()).toBeNull();
  });

  it("does not engage while a search by example runs or says what failed", async () => {
    tools.search = { selecting: null, busy: true } as never;
    render(<Plan />);
    await settle();
    arm();
    await tap(500, 300);
    expect(bar()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("announces the copy visited", async () => {
    render(<Plan />);
    await settle();
    await tap(500, 300);
    fireEvent.click(screen.getByRole("button", { name: "Symbole suivant" }));
    expect(said()).toHaveTextContent("Symbole 2 sur 9");
  });

  it("shows the doubtful copies apart, never counted, visited after the copies with why they are asked", async () => {
    fetchMock.mockImplementation(async () => answer({ status: "vector", example: copy(0.5, 0.4).box, elapsedMs: 9, setAside: 2,
      occurrences: [copy(0.5, 0.4), copy(0.2, 0.2), { ...copy(0.8, 0.6), doubts: ["size"] }] }));
    render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(said()).toHaveTextContent("2 symboles identiques sur cette feuille · 1 copie douteuse, non comptée · 2 écartées : texte différent");
    expect(screen.getAllByTestId("symbole-identique").filter((ring) => ring.hasAttribute("data-doubtful"))).toHaveLength(1);
    expect(within(bar()!).getByText("1 / 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Symbole précédent" }));
    expect(said()).toHaveTextContent("Copie douteuse 1 sur 1 : autre taille");
    expect(current()[0]).toHaveAttribute("data-doubtful");
    fireEvent.click(screen.getByRole("button", { name: "Symbole suivant" }));
    expect(said()).toHaveTextContent("Symbole 1 sur 2");
  });

  it("says a partial result is partial", async () => {
    fetchMock.mockImplementation(async () => answer({ ...NINE, status: "limited" }));
    render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(said()).toHaveTextContent("résultat partiel");
  });
});

describe("« Symboles identiques » as a tool of the plan", () => {
  function Pane() {
    return <ItemDetailPlanPane resolution={ready} page={1} pagesOfInterest={[1]} requestedMissing={false} emptyMessage="Aucun plan."
      onPage={() => undefined} layer={(frame) => <IdenticalSymbolsLayer frame={frame} projectId={PROJECT} />} />;
  }
  const tool = () => screen.getByRole("button", { name: "Symboles identiques" });

  it("is a button of the plan's tools: pressed, it asks for a symbol, the next tap searches, pressed again it leaves", async () => {
    render(<Pane />);
    await settle();
    expect(tool()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(tool());
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");
    expect(fetchMock).not.toHaveBeenCalled();
    await tap(500, 300);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(said()).toHaveTextContent("9 symboles identiques sur cette feuille");
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(tool());
    expect(bar()).toBeNull();
    expect(tool()).toHaveAttribute("aria-pressed", "false");
  });

  // The owner pans by holding the wheel (the middle button), as in CAD software: armed or framing, the tool never takes it.
  it("lets the middle button pan the plan while it is armed or framing a symbol, asking nothing; a tap still searches", async () => {
    fetchMock.mockImplementation(async () => answer(nothing()));
    render(<Pane />);
    await settle();
    fireEvent.click(tool());
    const sheet = () => screen.getByRole("img", { name: "Plan fictif R+1, page 1" }).parentElement!.style.transform;
    const middle = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 1, buttons: 4 };
    /** A press of the wheel at `from`, dragged to `to`: the frame keeps the pointer, so its moves and its release come to it. */
    const middleDrag = (target: Element, from: [number, number], to: [number, number]) => {
      fireEvent.pointerDown(target, { ...middle, clientX: from[0], clientY: from[1] });
      fireEvent.pointerMove(plan(), { ...middle, clientX: to[0], clientY: to[1] });
      fireEvent.pointerUp(plan(), { ...middle, buttons: 0, clientX: to[0], clientY: to[1] });
      fireEvent(plan(), new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1, clientX: to[0], clientY: to[1] }));
    };

    const armed = sheet();
    middleDrag(screen.getByRole("img", { name: "Plan fictif R+1, page 1" }), [500, 300], [560, 330]);
    await settle();
    expect(sheet()).not.toBe(armed);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");

    // A left tap still reaches the tool; found nothing, it offers to frame the symbol, and the wheel still only pans.
    await tap(500, 300);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Encadrer le symbole" }));
    const framing = sheet();
    middleDrag(screen.getByRole("group", { name: "Rectangle du symbole" }), [480, 270], [440, 250]);
    await settle();
    expect(sheet()).not.toBe(framing);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("group", { name: "Rectangle du symbole" })).toBeInTheDocument();
  });

  it("waits for the next symbol after a tap beside the copies, while it is armed", async () => {
    render(<Pane />);
    await settle();
    fireEvent.click(tool());
    await tap(500, 300);
    fetchMock.mockImplementation(async () => answer(nothing()));
    await tap(80, 650);
    expect(screen.queryAllByTestId("symbole-identique")).toHaveLength(0);
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");
  });

  it("gives the focus back to the tool's button when its bar leaves with it", async () => {
    render(<Pane />);
    await settle();
    fireEvent.click(tool());
    const close = within(bar()!).getByRole("button", { name: "Fermer" });
    close.focus();
    fireEvent.click(close);
    await settle();
    expect(bar()).toBeNull();
    expect(tool()).toHaveFocus();
  });

  it("runs on an attested copy whose view names no reading, given the reading it belongs to (the Atelier's source PDF)", async () => {
    const sourcePdf = { state: "ready", view: { ...(ready as { view: object }).view, reading: null } } as unknown as ItemDetailPlanResolution;
    render(<ItemDetailPlanPane resolution={sourcePdf} page={1} pagesOfInterest={[1]} requestedMissing={false} emptyMessage="Aucun plan."
      onPage={() => undefined} attestedJobId={JOB} layer={(frame) => <IdenticalSymbolsLayer frame={frame} projectId={PROJECT} />} />);
    await settle();
    fireEvent.click(tool());
    await tap(500, 300);
    expect(sent()).toEqual([expect.objectContaining({ jobId: JOB, planFileId: FILE })]);
  });

  it("is armed and left with its key, S", async () => {
    render(<Pane />);
    await settle();
    fireEvent.keyDown(document.body, { key: "s" });
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(document.body, { key: "S" });
    expect(tool()).toHaveAttribute("aria-pressed", "false");
  });

  it("takes S and Escape from the pane's own controls, where it gives the focus back", async () => {
    render(<Pane />);
    await settle();
    tool().focus();
    fireEvent.keyDown(tool(), { key: "s" });
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(tool(), { key: "Escape" });
    expect(bar()).toBeNull();
    expect(tool()).toHaveAttribute("aria-pressed", "false");
  });

  it("is neither pressed nor shown while a tap on the idle plan silently searches, and pressed then, it arms", async () => {
    let release: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { release = resolve; }));
    render(<Pane />);
    await settle();
    await tap(500, 300);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tool()).toHaveAttribute("aria-pressed", "false");
    expect(bar()).toBeNull();
    fireEvent.keyDown(document.body, { key: "s" });
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    expect(said()).toHaveTextContent("Recherche des symboles identiques");
    await act(async () => { release(answer(nothing())); });
    await settle();
    // The tap found nothing: the armed tool waits for a symbol.
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");
  });

  it("clears a search by example's leftover error and arms when pressed", async () => {
    const dismissError = vi.fn(() => { tools.search = { selecting: null }; });
    tools.search = { selecting: null, error: "La recherche a été interrompue. Réessayez.", dismissError } as never;
    render(<Pane />);
    await settle();
    fireEvent.click(tool());
    expect(dismissError).toHaveBeenCalledTimes(1);
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");
  });

  it("puts down a hand measure's tool with nothing begun and arms when pressed", async () => {
    const setTool = vi.fn(() => { tools.hand = null; });
    tools.hand = { tool: "follow", laid: 0, busy: false, setTool };
    tools.search = { selecting: null, dismissError: vi.fn() } as never;
    render(<Pane />);
    await settle();
    fireEvent.click(tool());
    expect(setTool).toHaveBeenCalledWith(null);
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    expect(said()).toHaveTextContent("Touchez un symbole sur le plan.");
  });

  it("is not armed while a hand measure has points laid: the stroke begun is kept", async () => {
    const setTool = vi.fn();
    tools.hand = { tool: "trace", laid: 2, busy: false, setTool };
    render(<Pane />);
    await settle();
    fireEvent.click(tool());
    expect(setTool).not.toHaveBeenCalled();
    expect(tool()).toHaveAttribute("aria-pressed", "false");
  });

  it("is not armed while a search by example runs", async () => {
    const dismissError = vi.fn();
    tools.search = { selecting: null, busy: true, dismissError } as never;
    render(<Pane />);
    await settle();
    fireEvent.click(tool());
    expect(dismissError).not.toHaveBeenCalled();
    expect(tool()).toHaveAttribute("aria-pressed", "false");
  });
});

describe("« Affichage » of the identical symbols", () => {
  afterEach(() => window.localStorage.clear());
  /** The copies repainted in the colour over the washed plan, as many as are counted and shown. */
  const coloured = () => screen.queryByTestId("symboles-identiques-couleur")?.querySelectorAll("rect").length ?? 0;
  async function openDisplay() {
    fireEvent.click(within(bar()!).getByRole("button", { name: "Affichage" }));
    await settle();
    return screen.getByRole("dialog", { name: "Affichage des symboles identiques" });
  }

  it("washes the plan out and colours the counted copies by default, the legend's left as drawn", async () => {
    render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(coloured()).toBe(9);
    expect(screen.getByTestId("symboles-identiques-surlignage")).toHaveAttribute("data-backdrop", "fade");
    // Repainted with the plan alone: its layer follows the plan's canvases, under whatever else is drawn over the plan.
    expect(screen.getByTestId("symboles-identiques-couleur").parentElement?.previousElementSibling?.tagName).toBe("CANVAS");
    expect(screen.getByTestId("symboles-identiques-couleur").compareDocumentPosition(screen.getByTestId("symboles-identiques-surlignage"))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("switches to the dark veil from the bar, writes nothing to the server, and remembers it on this device", async () => {
    const { unmount } = render(<Plan />);
    await settle();
    await tap(500, 300);
    const panel = await openDisplay();
    expect(within(panel).getByRole("radio", { name: /Plan estompé/ })).toBeChecked();
    fireEvent.click(within(panel).getByRole("radio", { name: /Voile sombre/ }));
    fireEvent.click(within(panel).getByRole("radio", { name: "Vert" }));
    fireEvent.click(within(panel).getByRole("radio", { name: "Forte" }));
    await settle();
    expect(coloured()).toBe(0);
    expect(screen.getByTestId("symboles-identiques-surlignage")).toHaveAttribute("data-backdrop", "veil");
    expect(within(panel).getByText("Vert")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unmount();

    render(<Plan />);
    await settle();
    await tap(500, 300);
    expect(screen.getByTestId("symboles-identiques-surlignage")).toHaveAttribute("data-backdrop", "veil");
    fireEvent.click(within(await openDisplay()).getByRole("button", { name: "Rétablir" }));
    await settle();
    expect(coloured()).toBe(9);
  });

  it("closes the panel with Escape and keeps the copies shown", async () => {
    render(<Plan />);
    await settle();
    await tap(500, 300);
    const panel = await openDisplay();
    fireEvent.keyDown(within(panel).getByRole("radio", { name: /Plan estompé/ }), { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog", { name: "Affichage des symboles identiques" })).toBeNull();
    expect(bar()).not.toBeNull();
    expect(coloured()).toBe(9);
  });
});
