import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { PlanLayersResponse } from "@/lib/takeoff/plan-layers/contracts";

import { PlanLayersOverlay } from "./PlanLayersOverlay";
import { PlanLayersPanel } from "./PlanLayersPanel";
import { PlanLayersScope } from "./PlanLayersScope";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PLAN_ID = "22222222-2222-4222-8222-222222222222";
const PLAN_FILE_ID = "33333333-3333-4333-8333-333333333333";
const ACTIVE_ITEM = "44444444-4444-4444-8444-444444444444";
const SIBLING_A = "55555555-5555-4555-8555-555555555555";
const SIBLING_B = "66666666-6666-4666-8666-666666666666";
const ROOM_ID = "77777777-7777-4777-8777-777777777777";
const JOB_ID = "88888888-8888-4888-8888-888888888888";
const ANSWER_B = "99999999-9999-4999-8999-999999999999";
const MARK_B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TRACE_A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TRACE_ACTIVE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SHA = "c".repeat(64);

const MOCK_RESPONSE: PlanLayersResponse = {
  planLogicalId: PLAN_ID,
  planContentSha256: SHA,
  page: 1,
  items: [
    {
      itemId: ACTIVE_ITEM,
      label: "Poste actif",
      expectedUnit: "ml",
      countMarks: 0,
      retainedCountMarks: 0,
      lengthTraceCount: 1,
      lengthM: 3,
      surfaceTraceCount: 0,
      surfaceM2: null,
      listed: true,
      retainedCountMarksTotal: null,
      acceptedCountMarksTotal: null,
      lengthMTotal: null,
      surfaceM2Total: null,
    },
    {
      itemId: SIBLING_A,
      label: "Cloisons BA13",
      expectedUnit: "ml",
      countMarks: 0,
      retainedCountMarks: 0,
      lengthTraceCount: 1,
      lengthM: 8.5,
      surfaceTraceCount: 0,
      surfaceM2: null,
      listed: true,
      retainedCountMarksTotal: null,
      acceptedCountMarksTotal: null,
      lengthMTotal: null,
      surfaceM2Total: null,
    },
    {
      itemId: SIBLING_B,
      label: "Prises 16A",
      expectedUnit: "u",
      countMarks: 1,
      retainedCountMarks: 1,
      lengthTraceCount: 0,
      lengthM: null,
      surfaceTraceCount: 0,
      surfaceM2: null,
      listed: true,
      retainedCountMarksTotal: null,
      acceptedCountMarksTotal: null,
      lengthMTotal: null,
      surfaceM2Total: null,
    },
  ],
  traces: [
    {
      id: TRACE_ACTIVE,
      itemId: ACTIVE_ITEM,
      kind: "length",
      origin: "hand",
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0.1 },
      ],
      value: { value: 3, unit: "m" },
    },
    {
      id: TRACE_A,
      itemId: SIBLING_A,
      kind: "length",
      origin: "hand",
      points: [
        { x: 0.2, y: 0.3 },
        { x: 0.6, y: 0.3 },
      ],
      value: { value: 8.5, unit: "m" },
    },
  ],
  countMarks: [
    {
      id: MARK_B,
      itemId: SIBLING_B,
      answerId: ANSWER_B,
      state: "retained",
      origin: "manual",
      x: 0.4,
      y: 0.5,
    },
  ],
  acceptedAnswerIds: [],
  rooms: [
    {
      itemId: ROOM_ID,
      jobId: JOB_ID,
      designation: "Séjour",
      finishTag: "Parquet",
      areaM2: 22.4,
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.5, y: 0.1 },
        { x: 0.5, y: 0.5 },
        { x: 0.1, y: 0.5 },
      ],
      holes: [],
    },
  ],
  truncated: { countMarks: false, retainedCountMarks: false, rooms: false },
};

const FRAME: ItemDetailPageFrame = {
  page: 1,
  size: { width: 1000, height: 800 },
  geometry: null,
  scale: 1,
  offset: { x: 0, y: 0 },
  frame: { width: 1000, height: 800 },
  centre: () => undefined,
  painted: true,
  bring: () => undefined,
  free: { x: 0, y: 0, width: 1000, height: 800 },
  overlay: null,
  listenTaps: () => () => undefined,
  bringOn: () => undefined,
  symbols: { toggles: 0, report: () => undefined, barSlot: null },
};

describe("PlanLayersScope, PlanLayersPanel, and PlanLayersOverlay", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, data: MOCK_RESPONSE }),
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("does not fetch when closed and no overlay is active", () => {
    render(
      <PlanLayersScope
        projectId={PROJECT_ID}
        sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
        activeItemId={ACTIVE_ITEM}
        panelOpen={false}
      >
        <PlanLayersOverlay frame={FRAME} />
      </PlanLayersScope>,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("plan-layers-overlay")).toBeNull();
  });

  it("loads lazily when opened, filters sibling postes and rooms, supports Alt-click isolation, and opens a sibling poste", async () => {
    const onOpenItem = vi.fn();
    render(
      <PlanLayersScope
        projectId={PROJECT_ID}
        sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
        activeItemId={ACTIVE_ITEM}
        panelOpen={true}
      >
        <PlanLayersOverlay frame={FRAME} />
        <PlanLayersPanel onOpenItem={onOpenItem} />
      </PlanLayersScope>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Cloisons BA13")).toBeVisible();
    expect(screen.getByText("Prises 16A")).toBeVisible();
    expect(screen.queryByText("Poste actif")).toBeNull();
    expect(screen.queryByTestId("plan-layers-overlay")).toBeNull();

    // Enable sibling postes overlay
    fireEvent.click(screen.getByRole("checkbox", { name: "Autres postes de la feuille" }));
    const overlay = screen.getByTestId("plan-layers-overlay");
    expect(overlay.querySelector(`[data-item-id="${ACTIVE_ITEM}"]`)).toBeNull();
    expect(overlay.querySelector(`[data-item-id="${SIBLING_A}"][data-layer-kind="length"]`)).not.toBeNull();
    expect(overlay.querySelector(`[data-item-id="${SIBLING_B}"][data-layer-kind="count"]`)).not.toBeNull();

    // Toggle type filter (Longueurs off)
    fireEvent.click(screen.getByRole("checkbox", { name: "Longueurs" }));
    expect(overlay.querySelector(`[data-item-id="${SIBLING_A}"]`)).toBeNull();
    expect(overlay.querySelector(`[data-item-id="${SIBLING_B}"]`)).not.toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Longueurs" }));

    // Alt-click Cloisons BA13 to isolate it
    const cloisonsLabel = screen.getByText("Cloisons BA13").closest("label")!;
    fireEvent.click(cloisonsLabel, { altKey: true });
    expect(overlay.querySelector(`[data-item-id="${SIBLING_A}"]`)).not.toBeNull();
    expect(overlay.querySelector(`[data-item-id="${SIBLING_B}"]`)).toBeNull();

    // Enable rooms layer
    fireEvent.click(screen.getByRole("checkbox", { name: "Pièces mesurées" }));
    expect(overlay.querySelector(`[data-room-id="${ROOM_ID}"][data-layer-kind="room"]`)).not.toBeNull();
    expect(overlay.textContent).toContain("Séjour · Parquet (22,4 m²)");

    // Hide all sibling postes turns off the sibling toggle while keeping rooms visible
    fireEvent.click(screen.getByRole("button", { name: "Tout masquer" }));
    expect(screen.getByRole("checkbox", { name: "Autres postes de la feuille" })).not.toBeChecked();
    expect(overlay.querySelector(`[data-item-id="${SIBLING_A}"]`)).toBeNull();
    expect(overlay.querySelector(`[data-room-id="${ROOM_ID}"]`)).not.toBeNull();

    // Click « Ouvrir » on a sibling poste
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir Prises 16A" }));
    expect(onOpenItem).toHaveBeenCalledWith(SIBLING_B);
  });

  it("keeps the sheet's layers when another poste of the sheet opens, and reads them again once they are 30 s old", async () => {
    const scope = (activeItemId: string) => (
      <PlanLayersScope
        projectId={PROJECT_ID}
        sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
        activeItemId={activeItemId}
        panelOpen={true}
      >
        <PlanLayersPanel onOpenItem={() => undefined} />
      </PlanLayersScope>
    );
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { rerender } = render(scope(ACTIVE_ITEM));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Prises 16A")).toBeVisible();

    // A sibling poste of the same sheet: the same layers, filtered here, without another read.
    rerender(scope(SIBLING_B));
    expect(await screen.findByText("Poste actif")).toBeVisible();
    expect(screen.queryByText("Prises 16A")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 30 s later, the next poste reads them again.
    now.mockReturnValue(1_030_000);
    rerender(scope(ACTIVE_ITEM));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    now.mockRestore();
  });

  it("enables only the clicked poste when checking a single poste while master toggle is off", async () => {
    render(
      <PlanLayersScope
        projectId={PROJECT_ID}
        sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
        activeItemId={ACTIVE_ITEM}
        panelOpen={true}
      >
        <PlanLayersOverlay frame={FRAME} />
        <PlanLayersPanel />
      </PlanLayersScope>,
    );

    await waitFor(() => expect(screen.getByText("Cloisons BA13")).toBeVisible());
    fireEvent.click(screen.getByLabelText("Afficher Cloisons BA13"));

    const overlay = screen.getByTestId("plan-layers-overlay");
    expect(overlay.querySelector(`[data-item-id="${SIBLING_A}"]`)).not.toBeNull();
    expect(overlay.querySelector(`[data-item-id="${SIBLING_B}"]`)).toBeNull();
  });

  it("propagates 403 right refusals to onRefused", async () => {
    const onRefused = vi.fn<(caught: unknown) => boolean>(() => true);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({ ok: false, error: { code: "FORBIDDEN", message: "Accès refusé." } }),
    });

    render(
      <PlanLayersScope
        projectId={PROJECT_ID}
        sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
        activeItemId={ACTIVE_ITEM}
        panelOpen={true}
        onRefused={onRefused}
      >
        <PlanLayersPanel />
      </PlanLayersScope>,
    );

    await waitFor(() => expect(onRefused).toHaveBeenCalledTimes(1));
    expect(onRefused.mock.calls[0]?.[0]).toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("refreshes sibling layers when HandMeasuresScope page revision changes (including first hand scale) without an extra initial fetch", async () => {
    const { HandMeasuresContext } = await import("@/components/takeoff/hand-measures/handMeasuresContext");
    const makeHandContext = (status: "loading" | "ready", revision: number | null) =>
      ({
        status,
        pageView: revision === null ? null : { page: 1, revision },
      }) as never;

    const { rerender } = render(
      <HandMeasuresContext.Provider value={makeHandContext("loading", null)}>
        <PlanLayersScope
          projectId={PROJECT_ID}
          sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
          activeItemId={ACTIVE_ITEM}
          panelOpen={true}
        >
          <PlanLayersPanel />
        </PlanLayersScope>
      </HandMeasuresContext.Provider>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Initial ready with no pageView yet (revision 0) -> no redundant fetch
    rerender(
      <HandMeasuresContext.Provider value={makeHandContext("ready", null)}>
        <PlanLayersScope
          projectId={PROJECT_ID}
          sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
          activeItemId={ACTIVE_ITEM}
          panelOpen={true}
        >
          <PlanLayersPanel />
        </PlanLayersScope>
      </HandMeasuresContext.Provider>,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // First hand scale posed (0 -> 1) -> refreshes sibling layers automatically
    rerender(
      <HandMeasuresContext.Provider value={makeHandContext("ready", 1)}>
        <PlanLayersScope
          projectId={PROJECT_ID}
          sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
          activeItemId={ACTIVE_ITEM}
          panelOpen={true}
        >
          <PlanLayersPanel />
        </PlanLayersScope>
      </HandMeasuresContext.Provider>,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // Hand scale changed or cleared (1 -> 2) -> refreshes sibling layers again
    rerender(
      <HandMeasuresContext.Provider value={makeHandContext("ready", 2)}>
        <PlanLayersScope
          projectId={PROJECT_ID}
          sheet={{ planLogicalId: PLAN_ID, planContentSha256: SHA, planFileId: PLAN_FILE_ID, page: 1 }}
          activeItemId={ACTIVE_ITEM}
          panelOpen={true}
        >
          <PlanLayersPanel />
        </PlanLayersScope>
      </HandMeasuresContext.Provider>,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });
});
