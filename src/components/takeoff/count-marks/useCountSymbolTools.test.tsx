import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The symbol count proposal tools (`lire_feuille_comptage`, `proposer_reperes_metre`) on browser WebMCP, the desktop agent
// and the integrated assistant: a proposal frames the example symbol in draft on screen, never searches nor saves.

import { AssistantDockContext, type RegisteredCountSymbolPage } from "@/components/assistant/dock-context";
import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { CountMarksScope, type CountMarksAnswer } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountSymbolSearchLayer, CountSymbolSearchScope, CountSymbolSearchTools } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { useCountSymbolTools, type VisibleCountSheet } from "@/components/takeoff/count-marks/useCountSymbolTools";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { TakeoffBrowserToolsEnabledContext, TakeoffToolViewContext } from "@/components/takeoff/takeoff-tool-view";
import type { CountSymbolWorkflow } from "@/lib/assistant/count-symbol-contract";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";
import type { CountMarksView } from "@/lib/takeoff/count-marks-contracts";
import type { ItemDetailReading } from "@/lib/takeoff/item-detail";
import { desktopProposalTools, desktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const ANSWER = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const JOB = "55555555-5555-4555-8555-555555555555";
const VIEWER = "66666666-6666-4666-8666-666666666666";

const BOX = { x0: 0.1, y0: 0.1, x1: 0.15, y1: 0.18 };
const READ = "lire_feuille_comptage";
const PROPOSE = "proposer_reperes_metre";
const MISSING = { erreur: "La feuille ou le poste a changé. Relisez la feuille de comptage." };

type Frame = VisibleCountSheet["frame"];

function makeSheet(values: Partial<VisibleCountSheet> = {}): VisibleCountSheet {
  return {
    projectId: PROJECT, itemId: ITEM, answerId: ANSWER, page: 2, planName: "Plan fictif RDC indice B",
    example: null, frame: vi.fn<Frame>(() => true), ...values,
  };
}

type HarnessProps = { available?: boolean; sheet: VisibleCountSheet | null; painted: boolean };

/** The takeoff page's browser tools flag (MERGEONE_WEBMCP) above the sheet: on by default here, `null` leaves no provider. */
function Harness({ browser = true, ...props }: HarnessProps & { browser?: boolean | null }) {
  return browser === null ? <SheetTools {...props} />
    : <TakeoffBrowserToolsEnabledContext.Provider value={browser}><SheetTools {...props} /></TakeoffBrowserToolsEnabledContext.Provider>;
}

function SheetTools({ available = true, sheet, painted }: HarnessProps) {
  useCountSymbolTools(available, sheet, painted);
  return null;
}

/** Inside `TakeoffPageTools`, browser tools not enabled: only the desktop bridge sees the tools. */
function InPageTools({ children }: { children: ReactNode }) {
  return <TakeoffToolViewContext.Provider value={{} as never}>{children}</TakeoffToolViewContext.Provider>;
}

function desktopTool(name: string) {
  const tool = desktopReadTools().find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`${name} n’est pas exposé à l’agent du poste.`);
  return tool;
}

const call = (name: string, input: unknown, signal = new AbortController().signal) => desktopTool(name).execute(input, { signal });

function mockModelContext() {
  const registered = new Map<string, { tool: WebMcpTool; signal: AbortSignal }>();
  const registerTool = vi.fn(async (tool: WebMcpTool, options: { signal: AbortSignal }) => {
    registered.set(tool.name, { tool, signal: options.signal });
  });
  (document as Document & { modelContext?: unknown }).modelContext = { registerTool };
  return { registered, registerTool };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (document as Document & { modelContext?: unknown }).modelContext;
});

describe("useCountSymbolTools: where the tools are exposed", () => {
  it("keeps browser WebMCP closed without the takeoff page's browser tools flag, the desktop agent keeping both tools", async () => {
    const { registerTool } = mockModelContext();
    render(<Harness browser={null} sheet={makeSheet()} painted />);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toEqual(expect.arrayContaining([READ, PROPOSE])));
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("registers lire_feuille_comptage and proposer_reperes_metre in WebMCP when browser tools are enabled", async () => {
    const { registered, registerTool } = mockModelContext();
    render(<Harness sheet={makeSheet()} painted />);
    await waitFor(() => expect(registered.has(PROPOSE)).toBe(true));
    expect(registerTool.mock.calls.map(([tool]) => tool.name)).toEqual([READ, PROPOSE, "lire_bilan_comptage"]);
    expect(desktopReadTools().map(tool => tool.name)).not.toContain("lire_bilan_comptage");
    expect(registered.get(READ)!.tool.annotations).toMatchObject({ readOnlyHint: true });
    expect(registered.get(PROPOSE)!.tool.annotations).toMatchObject({ desktopProposalHint: true });
    expect(registered.get(PROPOSE)!.tool.annotations).not.toHaveProperty("readOnlyHint");
  });

  it("keeps WebMCP closed inside TakeoffPageTools without browser tools, and exposes both tools to the desktop agent", async () => {
    const { registerTool } = mockModelContext();
    render(<InPageTools><Harness browser={false} sheet={makeSheet()} painted /></InPageTools>);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toEqual(expect.arrayContaining([READ, PROPOSE])));
    expect(registerTool).not.toHaveBeenCalled();
    const proposals = desktopProposalTools().map((tool) => tool.name);
    expect(proposals).toContain(PROPOSE);
    expect(proposals).not.toContain(READ);
  });

  it("withdraws the tools when the sheet is no longer available", async () => {
    const sheet = makeSheet();
    const { rerender } = render(<InPageTools><Harness browser={false} sheet={sheet} painted /></InPageTools>);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toContain(PROPOSE));
    rerender(<InPageTools><Harness browser={false} available={false} sheet={sheet} painted /></InPageTools>);
    expect(desktopReadTools().map((tool) => tool.name)).not.toContain(PROPOSE);
    expect(desktopReadTools().map((tool) => tool.name)).not.toContain(READ);
  });

  it("registers the tools once, kept across a new sheet object of the same identity and painted toggles", async () => {
    const { registered, registerTool } = mockModelContext();
    const { rerender } = render(<Harness sheet={makeSheet()} painted />);
    await waitFor(() => expect(registerTool).toHaveBeenCalledTimes(3));
    rerender(<Harness sheet={makeSheet()} painted={false} />);
    rerender(<Harness sheet={makeSheet()} painted />);
    rerender(<Harness sheet={makeSheet({ example: { answerId: ANSWER, page: 2, box: BOX } })} painted={false} />);
    await act(async () => {});
    expect(registerTool).toHaveBeenCalledTimes(3);
    expect(registered.get(READ)!.signal.aborted).toBe(false);
    expect(registered.get(PROPOSE)!.signal.aborted).toBe(false);
    expect(desktopReadTools().filter((tool) => tool.name === PROPOSE)).toHaveLength(1);
  });
});

describe("lire_feuille_comptage", () => {
  it("answers once the sheet is painted, keeps answering while it is drawn again, and refuses a new page not painted yet", async () => {
    const example = { answerId: ANSWER, page: 2, box: BOX, isEquipment: true as const };
    const { rerender } = render(<Harness sheet={makeSheet({ example })} painted={false} />);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toContain(READ));
    expect(await call(READ, {})).toEqual(MISSING);

    rerender(<Harness sheet={makeSheet({ example })} painted />);
    const answer = { poste: ITEM, reponse: ANSWER, page: 2, plan: "Plan fictif RDC indice B", exemple: { cadre: example.box, equipement: true } };
    expect(await call(READ, {})).toEqual(answer);

    // A zoom draws the same page again: the sheet stays readable meanwhile.
    rerender(<Harness sheet={makeSheet({ example })} painted={false} />);
    expect(await call(READ, {})).toEqual(answer);

    // Another page, not drawn yet.
    rerender(<Harness sheet={makeSheet({ page: 3 })} painted={false} />);
    expect(await call(READ, {})).toEqual(MISSING);
    rerender(<Harness sheet={makeSheet({ page: 3 })} painted />);
    expect(await call(READ, {})).toMatchObject({ page: 3, exemple: null });
  });

  it("refuses any argument and a cancelled call", async () => {
    render(<Harness sheet={makeSheet()} painted />);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toContain(READ));
    expect(await call(READ, { page: 2 })).toEqual({ erreur: "Cet outil n’attend aucun argument." });
    const controller = new AbortController();
    controller.abort();
    expect(await call(READ, {}, controller.signal)).toEqual(MISSING);
  });
});

describe("proposer_reperes_metre", () => {
  const input = (values: Record<string, unknown> = {}) => ({ poste: ITEM, reponse: ANSWER, page: 2, exemple: { cadre: BOX }, ...values });

  it("frames the example in draft on screen and never searches", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const sheet = makeSheet();
    render(<Harness sheet={sheet} painted />);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toContain(PROPOSE));

    const result = await call(PROPOSE, input());
    expect(sheet.frame).toHaveBeenCalledExactlyOnceWith({ answerId: ANSWER, page: 2, box: BOX });
    expect(result).toMatchObject({ poste: ITEM, reponse: ANSWER, page: 2, exemple: { cadre: BOX, equipement: false }, etat: "exemple_a_verifier" });
    expect((result as { message: string }).message).toContain("« Rechercher »");

    const equipment = await call(PROPOSE, input({ exemple: { cadre: BOX, equipement: true } }));
    expect(sheet.frame).toHaveBeenLastCalledWith({ answerId: ANSWER, page: 2, box: BOX, isEquipment: true });
    expect(equipment).toMatchObject({ exemple: { cadre: BOX, equipement: true }, etat: "exemple_a_verifier" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("requires the example's frame and refuses a frame larger than 35 % of the page", async () => {
    const sheet = makeSheet();
    render(<Harness sheet={sheet} painted />);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toContain(PROPOSE));
    const refusal = { erreur: "Indiquez le poste, la réponse, la page et le cadre serré d’un seul symbole." };
    expect(await call(PROPOSE, input({ exemple: {} }))).toEqual(refusal);
    expect(await call(PROPOSE, { poste: ITEM, reponse: ANSWER, page: 2 })).toEqual(refusal);
    expect(await call(PROPOSE, input({ exemple: { cadre: { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.2 } } }))).toEqual(refusal);
    expect(await call(PROPOSE, input({ exemple: { cadre: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.46 } } }))).toEqual(refusal);
    expect(sheet.frame).not.toHaveBeenCalled();
  });

  it("refuses another item, reading or page than the sheet shown, and a sheet not painted yet", async () => {
    const sheet = makeSheet();
    const { rerender } = render(<Harness sheet={sheet} painted />);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toContain(PROPOSE));
    expect(await call(PROPOSE, input({ poste: OTHER }))).toEqual(MISSING);
    expect(await call(PROPOSE, input({ reponse: OTHER }))).toEqual(MISSING);
    expect(await call(PROPOSE, input({ page: 3 }))).toEqual(MISSING);
    expect(sheet.frame).not.toHaveBeenCalled();

    const next = makeSheet({ page: 3 });
    rerender(<Harness sheet={next} painted={false} />);
    expect(await call(PROPOSE, input({ page: 3 }))).toEqual(MISSING);
    expect(next.frame).not.toHaveBeenCalled();
  });

  it("returns the screen's refusal as it is", async () => {
    const refusal = { erreur: "Terminez la sélection, la recherche ou les corrections en cours avant de proposer un exemple." };
    const sheet = makeSheet({ frame: vi.fn<Frame>(() => refusal) });
    render(<Harness sheet={sheet} painted />);
    await waitFor(() => expect(desktopReadTools().map((tool) => tool.name)).toContain(PROPOSE));
    expect(await call(PROPOSE, input())).toEqual(refusal);
    expect(sheet.frame).toHaveBeenCalledOnce();
  });
});

describe("the integrated assistant's dock", () => {
  const workflow = (values: Partial<CountSymbolWorkflow> = {}): CountSymbolWorkflow => ({
    kind: "count_symbol_proposal", projectId: PROJECT, itemId: ITEM, answerId: ANSWER, page: 2, box: BOX, isEquipment: false, ...values,
  });

  function dock() {
    const registerCountSymbolPage = vi.fn((value: RegisteredCountSymbolPage) => {
      void value;
      return () => undefined;
    });
    const wrap = (children: ReactNode) => (
      <AssistantDockContext.Provider value={{ registerCountSymbolPage } as never}>{children}</AssistantDockContext.Provider>
    );
    return { registerCountSymbolPage, wrap, registered: () => registerCountSymbolPage.mock.calls.at(-1)![0] };
  }

  it("declares the sheet and frames a matching workflow's example", async () => {
    const { registerCountSymbolPage, wrap, registered } = dock();
    const example = { answerId: ANSWER, page: 2, box: BOX, isEquipment: true as const };
    const sheet = makeSheet({ example });
    const { rerender } = render(wrap(<Harness sheet={sheet} painted={false} />));
    await waitFor(() => expect(registerCountSymbolPage).toHaveBeenCalledOnce());
    expect(registered().pathname).toBe(window.location.pathname);
    expect(registered().sheet()).toBeUndefined();
    expect(registered().run(workflow())).toBe(false);
    expect(sheet.frame).not.toHaveBeenCalled();

    rerender(wrap(<Harness sheet={sheet} painted />));
    expect(registerCountSymbolPage).toHaveBeenCalledOnce();
    expect(registered().sheet()).toEqual({ itemId: ITEM, answerId: ANSWER, page: 2, example: { box: BOX, isEquipment: true } });

    expect(registered().run(workflow())).toBe(true);
    expect(sheet.frame).toHaveBeenCalledExactlyOnceWith({ answerId: ANSWER, page: 2, box: BOX });
    expect(registered().run(workflow({ isEquipment: true }))).toBe(true);
    expect(sheet.frame).toHaveBeenLastCalledWith({ answerId: ANSWER, page: 2, box: BOX, isEquipment: true });
  });

  it("refuses a workflow meant for another project, item, reading or page, and one the screen refuses", async () => {
    const { registerCountSymbolPage, wrap, registered } = dock();
    const sheet = makeSheet();
    const { rerender } = render(wrap(<Harness sheet={sheet} painted />));
    await waitFor(() => expect(registerCountSymbolPage).toHaveBeenCalled());
    expect(registered().sheet()).toEqual({ itemId: ITEM, answerId: ANSWER, page: 2, example: null });
    expect(registered().run(workflow({ projectId: OTHER }))).toBe(false);
    expect(registered().run(workflow({ itemId: OTHER }))).toBe(false);
    expect(registered().run(workflow({ answerId: OTHER }))).toBe(false);
    expect(registered().run(workflow({ page: 3 }))).toBe(false);
    expect(sheet.frame).not.toHaveBeenCalled();

    const refusing = makeSheet({ frame: vi.fn<Frame>(() => ({ erreur: "Encadrez de près un seul symbole." })) });
    rerender(wrap(<Harness sheet={refusing} painted />));
    expect(registered().run(workflow())).toBe(false);
    expect(refusing.frame).toHaveBeenCalledOnce();
  });
});

// The counting sheet itself, served by a reader double, as in CountSymbolSearch.test.tsx.
describe("an assistant's proposal on the counting sheet", () => {
  const SIZE = { width: 1000, height: 500 };
  const view: CountMarksView = {
    answerId: ANSWER, page: 2, revision: 3,
    geometry: { version: 1, view_box: [0, 0, 1000, 500], rotation: 0, user_unit: 1, width: 1000, height: 500, plan_file_id: JOB, plan_generation: null },
    total: 0, loaded: 0, nextAfter: null, marks: [],
    summary: { revision: 3, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 0, removed: 0, pending: 0, reread: 0,
      scopePages: 1, verifiedPages: 0, quantity: null, state: "to_check", pages: [] },
    edit: { allowed: true, reason: null }, viewerId: VIEWER, names: {},
  };
  it("signale les plans manquants, les anciennes recherches et les changements entre deux pages du bilan", async () => {
    const numbers = [2, 3, 5, 7, 11];
    const review = {
      historical: false,
      summary: { ...view.summary, scopePages: 5, verifiedPages: 5, quantity: 10, retained: 10, state: "verified" as const,
        pages: numbers.map(page => ({ page, state: "verified" as const, retained: 2, removed: 0, proposed: 0, toAttribute: 0,
          pending: 0, changedRevision: 3, verifiedRevision: 3, reread: 2 })) },
      search: { stale: false, verifiedTotal: null, added: 10, answerIds: [ANSWER], report: {
        example: { box: BOX, answerId: ANSWER, page: 2 }, elapsedMs: 100, exclusions: [],
        plans: [{ answerId: ANSWER, planName: "RDC", revision: "B", planKey: JOB, fileId: JOB, jobId: JOB, generation: null,
          sha256: "a".repeat(64), pages: numbers.map(page => ({ page, status: "vector" as const, matches: 2 })) }],
        omittedPlans: 0, unreadPlans: [{ fileId: OTHER, planName: "Étage", revision: "C", pages: [9] }],
      } },
    };
    const bilan = "lire_bilan_comptage";
    const { registered } = mockModelContext();
    const read = (input: unknown) => registered.get(bilan)!.tool.execute(input, { signal: new AbortController().signal });
    const { rerender } = render(<Harness sheet={makeSheet({ review })} painted />);
    await waitFor(() => expect(registered.has(bilan)).toBe(true));
    expect(desktopReadTools().map(t => t.name)).not.toContain(bilan);
    expect(await read({})).toMatchObject({ retenus: 10, aVerifier: 0, quantitePlan: 10, quantiteRecherche: null,
      recherchePartielle: true, premiereLacune: { plan: "Étage", page: 9, indice: "C" }, suivant: 4 });
    const next = { debut: 4, reponse: ANSWER, revision: 3 };
    expect(await read(next)).toMatchObject({ pages: [{ page: 11, detections: 2 }], suivant: null });
    expect(await read({ debut: 4 })).toHaveProperty("erreur");
    expect(await read({ ...next, reponse: OTHER })).toHaveProperty("erreur");
    expect(await read({ ...next, revision: 2 })).toHaveProperty("erreur");
    rerender(<Harness sheet={makeSheet({ review: { ...review, historical: true } })} painted />);
    expect(await read({})).toMatchObject({ historique: true, quantitePlan: null, quantiteRecherche: null });
    rerender(<Harness sheet={makeSheet({ review: null })} painted />);
    expect(await read({})).toHaveProperty("erreur");
  });

  const reader = {
    readPage: vi.fn(async () => view),
    edit: vi.fn(),
    readHistory: vi.fn(async () => ({ answerId: ANSWER, events: [], next: null, viewerId: VIEWER, names: {} })),
    readTargets: vi.fn(async () => ({ answerId: ANSWER, targets: [] })),
  } as unknown as CountMarksReader;
  const answer: CountMarksAnswer = { answerId: ANSWER, jobId: JOB, scopePages: [2] };
  const readings = [{ planKey: "plan", sent: false, answer: { answerId: ANSWER, jobId: JOB, searchedPages: [2], unreadablePages: [] } }] as unknown as ItemDetailReading[];
  const pageFrame: ItemDetailPageFrame = {
    page: 2, size: SIZE, geometry: { viewBox: [0, 0, 1000, 500], rotation: 0, userUnit: 1 }, scale: 1, offset: { x: 0, y: 0 },
    frame: { width: 1000, height: 500 }, centre: vi.fn(), painted: true, drawing: { answerId: ANSWER, canvas: createRef<HTMLCanvasElement>() },
    bring: vi.fn(), free: { x: 0, y: 0, width: 1000, height: 500 }, overlay: null, listenTaps: () => () => undefined, bringOn: vi.fn(),
    symbols: { toggles: 0, report: () => undefined, barSlot: null },
  };

  const isSearch = ([url, init]: Parameters<typeof fetch>) => String(url).includes("/count-marks/symbol-search") && init?.method === "POST";

  it("frames the example in draft and leaves the search to the estimator's click", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ ok: false, error: { message: "Recherche indisponible dans ce test." } }), {
        status: 503, headers: { "content-type": "application/json" },
      }));
    const registerCountSymbolPage = vi.fn((value: RegisteredCountSymbolPage) => {
      void value;
      return () => undefined;
    });
    render(
      <AssistantDockContext.Provider value={{ registerCountSymbolPage } as never}>
        <CountMarksScope projectId={PROJECT} answer={answer} page={2} itemLabels={{}} reader={reader} defaultPanelOpen={false}>
          <CountSymbolSearchScope projectId={PROJECT} itemId={ITEM} source={{ answerId: ANSWER, page: 2 }} readings={readings}
            onSaved={() => {}} onPage={() => {}}>
            <CountSymbolSearchTools />
            <CountMarksLayer frame={pageFrame} />
            <CountSymbolSearchLayer frame={pageFrame} />
            <CountMarksPanel />
          </CountSymbolSearchScope>
        </CountMarksScope>
      </AssistantDockContext.Provider>,
    );

    await screen.findByRole("button", { name: "Encadrer le symbole" });
    expect(screen.queryByRole("button", { name: "Rechercher les occurrences" })).not.toBeInTheDocument();
    await waitFor(() => expect(registerCountSymbolPage.mock.calls.at(-1)?.[0].sheet()).toEqual({ itemId: ITEM, answerId: ANSWER, page: 2, example: null }));
    const registered = registerCountSymbolPage.mock.calls.at(-1)![0];

    let accepted = false;
    act(() => {
      accepted = registered.run({ kind: "count_symbol_proposal", projectId: PROJECT, itemId: ITEM, answerId: ANSWER, page: 2, box: BOX, isEquipment: true });
    });
    expect(accepted).toBe(true);

    // The example is framed in the draft selection: the member checks it and starts the search.
    const run = await screen.findByRole("button", { name: "Rechercher les occurrences" });
    expect(run).toBeEnabled();
    expect(screen.getByRole("button", { name: "Changer d’exemple" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Symbole" })).toBeChecked();
    expect(registered.sheet()).toEqual({ itemId: ITEM, answerId: ANSWER, page: 2, example: { box: BOX, isEquipment: true } });
    expect(await desktopTool(READ).execute({}, { signal: new AbortController().signal })).toMatchObject({
      poste: ITEM, reponse: ANSWER, page: 2, exemple: { cadre: BOX, equipement: true },
    });
    expect(fetchSpy.mock.calls.some(isSearch)).toBe(false);

    // The browser agent's proposal frames another example the same way, still without searching.
    const other = { x0: 0.4, y0: 0.3, x1: 0.44, y1: 0.36 };
    let proposed: object | undefined;
    await act(async () => {
      proposed = await desktopTool(PROPOSE).execute({ poste: ITEM, reponse: ANSWER, page: 2, exemple: { cadre: other } },
        { signal: new AbortController().signal });
    });
    expect(proposed).toMatchObject({ etat: "exemple_a_verifier" });
    expect(registered.sheet()).toEqual({ itemId: ITEM, answerId: ANSWER, page: 2, example: { box: other } });
    expect(screen.getByRole("radio", { name: "Symbole" })).not.toBeChecked();
    expect(fetchSpy.mock.calls.some(isSearch)).toBe(false);

    // Only the estimator's click sends the search.
    fireEvent.click(screen.getByRole("button", { name: "Rechercher les occurrences" }));
    await waitFor(() => expect(fetchSpy.mock.calls.some(isSearch)).toBe(true));
    const sent = fetchSpy.mock.calls.find(isSearch)!;
    expect(JSON.parse(String(sent[1]!.body))).toMatchObject({ itemId: ITEM, example: { answerId: ANSWER, page: 2, box: other } });
  });
});
