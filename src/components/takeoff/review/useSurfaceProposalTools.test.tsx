import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AssistantDockContext, type RegisteredSurfaceDeductionPage } from "@/components/assistant/dock-context";
import {
  createTakeoffToolViewStore,
  TakeoffBrowserToolsEnabledContext,
  TakeoffToolViewContext,
} from "@/components/takeoff/takeoff-tool-view";
import { useSurfaceDeductionEditor } from "@/components/takeoff/review/useSurfaceDeductionEditor";
import { useSurfaceProposalTools } from "@/components/takeoff/review/useSurfaceProposalTools";
import type { SurfaceDeductionWorkflow } from "@/lib/assistant/surface-deduction-contract";
import type { SurfaceDeductionReport } from "@/lib/takeoff/surface-deduction-contracts";
import { desktopProposalTools, desktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

const JOB = "11111111-1111-4111-8111-111111111111";
const PAGE = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";
const OTHER_ITEM = "44444444-4444-4444-8444-444444444444";
const OTHER_PAGE = "55555555-5555-4555-8555-555555555555";

const OUTLINE: [number, number][] = [[1, 1], [3, 1], [3, 2], [1, 2]];
const REPORT: SurfaceDeductionReport = { revision: 2, gross_m2: 40, deducted_m2: 0, net_m2: 40, zones: [] };
const NOT_PAINTED = "Attendez la fin du rendu du plan avant de proposer une zone à déduire.";
const MISSING_SURFACE = "La surface ou la feuille affichée a changé. Relisez la surface du métré.";

type HarnessProps = {
  itemId?: string;
  painted?: boolean;
  roomDraft?: boolean;
  shown?: boolean;
  onSaved?: (itemId: string, next: SurfaceDeductionReport, zoneId: string | null) => void;
};

/** Mirrors the plan viewer: the real deduction editor feeding the proposal tools, refusing while the plan is not painted. */
/** The takeoff page's browser tools flag (MERGEONE_WEBMCP) above the viewer: on by default here, `null` leaves no provider. */
function Harness({ browser = true, ...props }: HarnessProps & { browser?: boolean | null }) {
  return browser === null ? <ViewerTools {...props} />
    : <TakeoffBrowserToolsEnabledContext.Provider value={browser}><ViewerTools {...props} /></TakeoffBrowserToolsEnabledContext.Provider>;
}

function ViewerTools({ itemId = ITEM, painted = true, roomDraft = false, shown = true, onSaved = () => {} }: HarnessProps) {
  const editor = useSurfaceDeductionEditor(JOB, { item_id: itemId, page_id: PAGE }, REPORT, onSaved);
  useSurfaceProposalTools(shown ? {
    jobId: JOB,
    id: itemId,
    pageId: PAGE,
    sourcePage: 3,
    name: "A2.4-plafonds-fictif.pdf",
    revision: "C",
    gross: REPORT.gross_m2,
    net: REPORT.net_m2,
    hasDraft: editor.draft !== null || editor.pending,
    blockedBy: roomDraft ? "room" : painted ? null : "paint",
    propose: editor.proposeFromTool,
    applyAssistantProposal: editor.applyAssistantProposal,
  } : null);
  return (
    <div>
      <output
        data-testid="deduction-draft"
        data-mode={editor.draft?.mode ?? "none"}
        data-reason={editor.draft?.reason ?? ""}
        data-outline={editor.draft ? JSON.stringify(editor.draft.outline) : ""}
      />
      <button type="button" onClick={() => void editor.save()}>Valider la déduction</button>
    </div>
  );
}

function installWebMcp() {
  const registered = new Map<string, WebMcpTool>();
  const registerTool = vi.fn(async (tool: WebMcpTool) => {
    registered.set(tool.name, tool);
  });
  (document as Document & { modelContext?: unknown }).modelContext = { registerTool };
  return { registered, registerTool };
}

function jsonResponse(data: unknown) {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { "content-type": "application/json" } });
}

function mockSurfaceApi() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.action === "propose") {
      return jsonResponse({ action: "propose", outline: OUTLINE, revision: REPORT.revision, proposed_net_m2: 38 });
    }
    return jsonResponse({
      action: "saved",
      report: {
        revision: REPORT.revision + 1, gross_m2: 40, deducted_m2: 2, net_m2: 38,
        zones: [{ ...body.zone, inside_m2: 2, deducted_m2: 2 }],
      },
    });
  });
}

function InsideTakeoffPageTools({ browser, children }: { browser: boolean; children: ReactNode }) {
  return (
    <TakeoffToolViewContext.Provider value={createTakeoffToolViewStore()}>
      <TakeoffBrowserToolsEnabledContext.Provider value={browser}>{children}</TakeoffBrowserToolsEnabledContext.Provider>
    </TakeoffToolViewContext.Provider>
  );
}

const signal = () => new AbortController().signal;
const draft = () => screen.getByTestId("deduction-draft");
const toolNames = (tools: readonly WebMcpTool[]) => tools.map((tool) => tool.name);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (document as Document & { modelContext?: unknown }).modelContext;
});

describe("useSurfaceProposalTools + useSurfaceDeductionEditor (WebMCP, Agent du poste, Assistant)", () => {
  it("keeps browser WebMCP closed without the takeoff page's browser tools flag, the desktop agent keeping both tools", async () => {
    const { registerTool } = installWebMcp();
    render(<Harness browser={null} />);
    await waitFor(() => expect(toolNames(desktopProposalTools())).toContain("proposer_deduction_metre"));
    expect(toolNames(desktopReadTools())).toEqual(expect.arrayContaining(["lire_surface_metre", "proposer_deduction_metre"]));
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("declares lire_surface_metre and proposer_deduction_metre to WebMCP and the desktop agent when browser tools are enabled", async () => {
    const { registered } = installWebMcp();
    render(<Harness />);

    await waitFor(() => expect(registered.has("proposer_deduction_metre")).toBe(true));
    expect(registered.has("lire_surface_metre")).toBe(true);
    expect(toolNames(desktopReadTools())).toEqual(expect.arrayContaining(["lire_surface_metre", "proposer_deduction_metre"]));
    expect(toolNames(desktopProposalTools())).toContain("proposer_deduction_metre");
    expect(toolNames(desktopProposalTools())).not.toContain("lire_surface_metre");

    const read = await registered.get("lire_surface_metre")!.execute({}, { signal: signal() });
    expect(read).toEqual({
      surface: ITEM, feuille: PAGE, plan: "A2.4-plafonds-fictif.pdf", page: 3, revision: "C",
      surface_brute_m2: 40, surface_nette_m2: 40, brouillon_en_cours: false,
    });
    expect(await registered.get("lire_surface_metre")!.execute({ surface: ITEM }, { signal: signal() }))
      .toEqual({ erreur: "Cet outil n’attend aucun argument." });
  });

  it("keeps the tools for the desktop agent but off browser WebMCP when TakeoffPageTools does not allow browser tools", async () => {
    const { registerTool } = installWebMcp();
    const fetchMock = mockSurfaceApi();
    render(<InsideTakeoffPageTools browser={false}><Harness browser={null} /></InsideTakeoffPageTools>);

    await waitFor(() => expect(toolNames(desktopProposalTools())).toContain("proposer_deduction_metre"));
    expect(toolNames(desktopReadTools())).toEqual(expect.arrayContaining(["lire_surface_metre", "proposer_deduction_metre"]));
    expect(registerTool).not.toHaveBeenCalled();

    // The Agent du poste proposes through the desktop registration and gets the same editable draft.
    const propose = desktopProposalTools().find((tool) => tool.name === "proposer_deduction_metre")!;
    let result: object | undefined;
    await act(async () => {
      result = await propose.execute({ surface: ITEM, feuille: PAGE, point_m: [2, 1.5], motif: "Trémie" }, { signal: signal() });
    });
    expect(result).toMatchObject({ surface_nette_proposee_m2: 38, etat: "brouillon_a_valider" });
    expect(draft()).toHaveAttribute("data-mode", "edit");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("registers the browser tools inside TakeoffPageTools when browser tools are allowed", async () => {
    const { registered } = installWebMcp();
    render(<InsideTakeoffPageTools browser><Harness browser={null} /></InsideTakeoffPageTools>);
    await waitFor(() => expect(registered.has("proposer_deduction_metre")).toBe(true));
    expect(registered.has("lire_surface_metre")).toBe(true);
  });

  it("opens an editable draft from proposer_deduction_metre, never saves it, and only saves on « Valider la déduction »", async () => {
    const { registered } = installWebMcp();
    const fetchMock = mockSurfaceApi();
    const onSaved = vi.fn();
    render(<Harness onSaved={onSaved} />);
    await waitFor(() => expect(registered.has("proposer_deduction_metre")).toBe(true));

    let result: object | undefined;
    await act(async () => {
      result = await registered.get("proposer_deduction_metre")!.execute(
        { surface: ITEM, feuille: PAGE, point_m: [2, 1.5], motif: "Trémie d’escalier" },
        { signal: signal() },
      );
    });
    expect(result).toEqual({
      surface: ITEM, feuille: PAGE, plan: "A2.4-plafonds-fictif.pdf", page: 3, revision: "C",
      surface_brute_m2: 40, surface_nette_m2: 40, surface_nette_proposee_m2: 38, etat: "brouillon_a_valider",
    });
    expect(draft()).toHaveAttribute("data-mode", "edit");
    expect(draft()).toHaveAttribute("data-reason", "Trémie d’escalier");
    expect(JSON.parse(draft().getAttribute("data-outline")!)).toEqual(OUTLINE);

    // Only the read-only propose action reached the server.
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`/api/takeoff/jobs/${JOB}/surface-deductions`);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      item_id: ITEM, page_id: PAGE, action: "propose", point: [2, 1.5],
    });
    expect(onSaved).not.toHaveBeenCalled();

    // The surface now reports its draft, and a second proposal waits for this one.
    expect(await registered.get("lire_surface_metre")!.execute({}, { signal: signal() }))
      .toMatchObject({ brouillon_en_cours: true });
    let second: object | undefined;
    await act(async () => {
      second = await registered.get("proposer_deduction_metre")!.execute(
        { surface: ITEM, feuille: PAGE, point_m: [5, 5], motif: "Gaine" },
        { signal: signal() },
      );
    });
    expect(second).toEqual({ erreur: "Terminez la zone déjà en cours dans le lecteur." });
    expect(fetchMock).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Valider la déduction" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toMatchObject({
      action: "save", item_id: ITEM, page_id: PAGE, revision: REPORT.revision,
      zone: { reason: "Trémie d’escalier", outline: OUTLINE },
    });
  });

  it("refuses a proposal on another surface or sheet, or with invalid arguments, without any request", async () => {
    const { registered } = installWebMcp();
    const fetchMock = mockSurfaceApi();
    render(<Harness />);
    await waitFor(() => expect(registered.has("proposer_deduction_metre")).toBe(true));
    const propose = registered.get("proposer_deduction_metre")!;

    expect(await propose.execute({ surface: OTHER_ITEM, feuille: PAGE, point_m: [2, 1.5], motif: "Trémie" }, { signal: signal() }))
      .toEqual({ erreur: MISSING_SURFACE });
    expect(await propose.execute({ surface: ITEM, feuille: OTHER_PAGE, point_m: [2, 1.5], motif: "Trémie" }, { signal: signal() }))
      .toEqual({ erreur: MISSING_SURFACE });
    expect(await propose.execute({ surface: ITEM, feuille: PAGE, point_m: [2, 1.5], motif: "  " }, { signal: signal() }))
      .toEqual({ erreur: "Indiquez la surface, la feuille, un point et le motif." });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(draft()).toHaveAttribute("data-mode", "none");
  });

  it("returns the viewer's refusal while the plan is not painted and keeps the tools registered across rerenders", async () => {
    const { registered, registerTool } = installWebMcp();
    const fetchMock = mockSurfaceApi();
    const { rerender } = render(<Harness painted={false} />);
    await waitFor(() => expect(registered.has("proposer_deduction_metre")).toBe(true));
    const registrations = registerTool.mock.calls.length;
    const desktopProposal = desktopProposalTools().find((tool) => tool.name === "proposer_deduction_metre");
    expect(desktopProposal).toBeDefined();

    let refused: object | undefined;
    await act(async () => {
      refused = await registered.get("proposer_deduction_metre")!.execute(
        { surface: ITEM, feuille: PAGE, point_m: [2, 1.5], motif: "Trémie" },
        { signal: signal() },
      );
    });
    expect(refused).toEqual({ erreur: NOT_PAINTED });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(draft()).toHaveAttribute("data-mode", "none");

    // The plan repaints (zoom, resize): same surface, so no withdrawal and no new registration.
    rerender(<Harness painted />);
    rerender(<Harness painted={false} />);
    rerender(<Harness painted />);
    await act(async () => {});
    expect(registerTool).toHaveBeenCalledTimes(registrations);
    expect(desktopProposalTools().find((tool) => tool.name === "proposer_deduction_metre")).toBe(desktopProposal);
    expect(toolNames(desktopReadTools())).toEqual(expect.arrayContaining(["lire_surface_metre", "proposer_deduction_metre"]));

    // Once painted, the same registered tool proposes.
    let result: object | undefined;
    await act(async () => {
      result = await registered.get("proposer_deduction_metre")!.execute(
        { surface: ITEM, feuille: PAGE, point_m: [2, 1.5], motif: "Trémie" },
        { signal: signal() },
      );
    });
    expect(result).toMatchObject({ surface_nette_proposee_m2: 38, etat: "brouillon_a_valider" });
    expect(draft()).toHaveAttribute("data-mode", "edit");
  });

  it("withdraws the tools when no surface is shown", async () => {
    installWebMcp();
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(toolNames(desktopReadTools())).toContain("proposer_deduction_metre"));
    rerender(<Harness shown={false} />);
    await waitFor(() => expect(toolNames(desktopReadTools())).not.toContain("proposer_deduction_metre"));
    expect(toolNames(desktopReadTools())).not.toContain("lire_surface_metre");
  });

  it("answers that the surface changed when another surface is selected while a proposal is in flight", async () => {
    const { registered } = installWebMcp();
    let answer: (response: Response) => void = () => {};
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(registered.has("proposer_deduction_metre")).toBe(true));

    let pending: Promise<object> | undefined;
    act(() => {
      pending = registered.get("proposer_deduction_metre")!.execute(
        { surface: ITEM, feuille: PAGE, point_m: [2, 1.5], motif: "Trémie" },
        { signal: signal() },
      );
    });
    rerender(<Harness itemId={OTHER_ITEM} />);
    let result: object | undefined;
    await act(async () => {
      answer(jsonResponse({ action: "propose", outline: OUTLINE, revision: REPORT.revision, proposed_net_m2: 38 }));
      result = await pending;
    });
    expect(result).toEqual({ erreur: MISSING_SURFACE });
    expect(draft()).toHaveAttribute("data-mode", "none");
  });

  describe("integrated assistant dock", () => {
    function renderInDock(props: HarnessProps = {}) {
      const registerSurfaceDeductionPage = vi.fn((value: RegisteredSurfaceDeductionPage) => {
        void value;
        return () => undefined;
      });
      const view = render(
        <AssistantDockContext.Provider value={{ registerSurfaceDeductionPage } as never}>
          <Harness {...props} />
        </AssistantDockContext.Provider>,
      );
      const rerender = (next: HarnessProps) => view.rerender(
        <AssistantDockContext.Provider value={{ registerSurfaceDeductionPage } as never}>
          <Harness {...next} />
        </AssistantDockContext.Provider>,
      );
      return { registerSurfaceDeductionPage, view, rerender };
    }
    const workflow = (change: Partial<SurfaceDeductionWorkflow> = {}): SurfaceDeductionWorkflow => ({
      kind: "surface_deduction_proposal",
      jobId: JOB,
      pageId: PAGE,
      itemId: ITEM,
      reason: "Poteau béton",
      outline: OUTLINE,
      revision: REPORT.revision,
      proposedNetM2: 38,
      ...change,
    });

    it("declares the selected surface and opens the assistant's proposal as an editable draft without saving", async () => {
      const fetchMock = mockSurfaceApi();
      const { registerSurfaceDeductionPage } = renderInDock();
      await waitFor(() => expect(registerSurfaceDeductionPage).toHaveBeenCalled());
      const registered = registerSurfaceDeductionPage.mock.calls.at(-1)![0];
      expect(registered.pathname).toBe(window.location.pathname);
      expect(registered.surface()).toEqual({ jobId: JOB, pageId: PAGE, itemId: ITEM });

      let accepted = false;
      act(() => {
        accepted = registered.run(workflow());
      });
      expect(accepted).toBe(true);
      expect(draft()).toHaveAttribute("data-mode", "edit");
      expect(draft()).toHaveAttribute("data-reason", "Poteau béton");
      expect(JSON.parse(draft().getAttribute("data-outline")!)).toEqual(OUTLINE);
      expect(registered.surface()).toEqual({ jobId: JOB, pageId: PAGE, itemId: ITEM, hasDraft: true });
      expect(fetchMock).not.toHaveBeenCalled();

      // A second proposal does not replace the draft in progress.
      let again = true;
      act(() => {
        again = registered.run(workflow({ reason: "Autre" }));
      });
      expect(again).toBe(false);
      expect(draft()).toHaveAttribute("data-reason", "Poteau béton");
    });

    it("refuses a workflow for another surface, sheet, job or revision", async () => {
      const fetchMock = mockSurfaceApi();
      const { registerSurfaceDeductionPage } = renderInDock();
      await waitFor(() => expect(registerSurfaceDeductionPage).toHaveBeenCalled());
      const registered = registerSurfaceDeductionPage.mock.calls.at(-1)![0];

      for (const change of [
        { itemId: OTHER_ITEM },
        { pageId: OTHER_PAGE },
        { jobId: OTHER_ITEM },
        { revision: REPORT.revision + 1 },
        { revision: 0 },
      ]) {
        let accepted = true;
        act(() => {
          accepted = registered.run(workflow(change));
        });
        expect(accepted, JSON.stringify(change)).toBe(false);
      }
      expect(draft()).toHaveAttribute("data-mode", "none");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("opens the assistant's draft during a repaint, but not while a room outline is in progress", async () => {
      const { registerSurfaceDeductionPage, rerender } = renderInDock({ roomDraft: true });
      await waitFor(() => expect(registerSurfaceDeductionPage).toHaveBeenCalled());
      const registered = registerSurfaceDeductionPage.mock.calls.at(-1)![0];
      let accepted = true;
      act(() => {
        accepted = registered.run(workflow());
      });
      expect(accepted).toBe(false);
      expect(draft()).toHaveAttribute("data-mode", "none");

      rerender({ painted: false });
      act(() => {
        accepted = registered.run(workflow());
      });
      expect(accepted).toBe(true);
      expect(draft()).toHaveAttribute("data-mode", "edit");
    });

    it("does not register the page while no surface is shown", async () => {
      const { registerSurfaceDeductionPage } = renderInDock({ shown: false });
      await act(async () => {});
      expect(registerSurfaceDeductionPage).not.toHaveBeenCalled();
    });
  });
});
