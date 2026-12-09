import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The plan's tools as the layer reads them: idle unless a case arms one.
const { tools } = vi.hoisted(() => ({ tools: { marks: null as null | { mode: { kind: string } } } }));
vi.mock("@/components/takeoff/count-marks/CountMarksScope", () => ({ useCountMarks: () => tools.marks }));
vi.mock("@/components/takeoff/count-marks/CountSymbolSearch", () => ({ useCountSymbolSearch: () => null }));
vi.mock("@/components/takeoff/hand-measures/handMeasuresContext", () => ({ useHandMeasures: () => null }));

import { AlreadyTakenLayer, AlreadyTakenToggle } from "@/components/takeoff/item-detail/AlreadyTakenLayer";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { PlanLayersScope } from "@/components/takeoff/plan-layers/PlanLayersScope";
import { WorkspaceToolbar } from "@/components/workspace";
import type { PlanLayersResponse } from "@/lib/takeoff/plan-layers/contracts";

// « Déjà pris » on a fictional sheet: what other postes took shows in grey and names its poste. Fictional identifiers.
const PROJECT = "11111111-1111-4111-8111-111111111111";
const PLAN = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(64);
const SHOWN = "a0000000-0000-4000-8000-000000000001";
const LAVABO = "b0000000-0000-4000-8000-000000000002";
const RESEAU = "c0000000-0000-4000-8000-000000000003";
const ANSWER = (n: number) => `d0000000-0000-4000-8000-00000000000${n}`;
const MARK = (n: number) => `e0000000-0000-4000-8000-00000000000${n}`;

const LAYERS: PlanLayersResponse = {
  planLogicalId: PLAN, planContentSha256: SHA, page: 1,
  items: [
    { itemId: SHOWN, label: "Poste fictif affiché", expectedUnit: "u", countMarks: 2, retainedCountMarks: 2, lengthTraceCount: 0,
      lengthM: null, surfaceTraceCount: 0, surfaceM2: null },
    { itemId: LAVABO, label: "Lavabo fictif", expectedUnit: "u", countMarks: 3, retainedCountMarks: 2, lengthTraceCount: 0,
      lengthM: null, surfaceTraceCount: 0, surfaceM2: null },
    { itemId: RESEAU, label: "Réseau fictif EU", expectedUnit: "ml", countMarks: 0, retainedCountMarks: 0, lengthTraceCount: 1,
      lengthM: 5, surfaceTraceCount: 0, surfaceM2: null },
  ],
  traces: [
    { id: "f0000000-0000-4000-8000-000000000001", itemId: RESEAU, kind: "length", origin: "hand",
      points: [{ x: 0.1, y: 0.8 }, { x: 0.6, y: 0.8 }], value: { value: 5, unit: "m" } },
    { id: "f0000000-0000-4000-8000-000000000002", itemId: SHOWN, kind: "surface", origin: "hand",
      points: [{ x: 0.8, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.2 }], value: { value: 2, unit: "m2" } },
  ],
  countMarks: [
    // Lavabo's: one retained, one proposed (nobody's yet), and one it shares with the poste shown.
    { id: MARK(1), itemId: LAVABO, answerId: ANSWER(2), state: "retained", origin: "manual", x: 0.2, y: 0.3 },
    { id: MARK(2), itemId: LAVABO, answerId: ANSWER(2), state: "proposed", origin: "machine", x: 0.5, y: 0.5 },
    { id: MARK(4), itemId: LAVABO, answerId: ANSWER(2), state: "retained", origin: "manual", x: 0.4, y: 0.4 },
    // The poste shown's own.
    { id: MARK(3), itemId: SHOWN, answerId: ANSWER(1), state: "retained", origin: "manual", x: 0.7, y: 0.7 },
    { id: MARK(4), itemId: SHOWN, answerId: ANSWER(1), state: "retained", origin: "manual", x: 0.4, y: 0.4 },
  ],
  rooms: [],
  truncated: { countMarks: false, rooms: false },
};

const FRAME = {
  page: 1, size: { width: 1000, height: 800 }, geometry: null, scale: 1, offset: { x: 0, y: 0 }, frame: { width: 1000, height: 800 },
  centre: () => undefined, painted: true, bring: () => undefined, free: { x: 0, y: 0, width: 1000, height: 800 }, overlay: null,
  listenTaps: () => () => undefined, bringOn: () => undefined, symbols: { toggles: 0, report: () => undefined, barSlot: null },
} as unknown as ItemDetailPageFrame;

const fetchMock = vi.fn();
const onOpenItem = vi.fn();

function Screen() {
  return (
    <PlanLayersScope projectId={PROJECT} sheet={{ planLogicalId: PLAN, planContentSha256: SHA, planFileId: FILE, page: 1 }}
      activeItemId={SHOWN} panelOpen={false} alsoWanted>
      <WorkspaceToolbar label="Outils du plan"><AlreadyTakenToggle /></WorkspaceToolbar>
      <AlreadyTakenLayer frame={FRAME} itemId={SHOWN} onOpenItem={onOpenItem} />
    </PlanLayersScope>
  );
}

const toggle = () => screen.getByRole("button", { name: /Déjà pris/ });
const layer = () => screen.queryByTestId("deja-pris");
const card = () => screen.queryByRole("group", { name: "Élément déjà pris" });
/** A tap of the pen at a point of the page (normalised), on the grey targets. */
function tapAt(x: number, y: number) {
  const targets = layer()!.querySelector("[data-plan-tap-ignore]")!;
  const at = { clientX: x * 1000, clientY: y * 800 };
  fireEvent.pointerDown(targets, { ...at, pointerType: "pen" });
  fireEvent.click(targets, at);
}

beforeEach(() => {
  tools.marks = { mode: { kind: "idle" } };
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true, data: LAYERS }) });
  vi.stubGlobal("fetch", fetchMock);
  onOpenItem.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("« Déjà pris »", () => {
  it("offers its toggle, on by default, and keeps the member's choice on this device", async () => {
    const { unmount } = render(<Screen />);
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(layer()).not.toBeNull());
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(layer()).toBeNull();
    unmount();

    render(<Screen />);
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(layer()).toBeNull();
  });

  it("reads the page once and says which other postes took something there", async () => {
    render(<Screen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("img", { name: "Déjà pris sur cette page par 2 autres postes" })).toBeInTheDocument();
  });

  it("names the poste that retained a mark, with its quantity on the page, and opens it", async () => {
    render(<Screen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    tapAt(0.2, 0.3);
    const shown = card()!;
    expect(shown).toHaveTextContent("Déjà pris par « Lavabo fictif » · 2 repères retenus sur cette page");
    fireEvent.click(within(shown).getByRole("button", { name: "Ouvrir le poste « Lavabo fictif »" }));
    expect(onOpenItem).toHaveBeenCalledWith(LAVABO);
    expect(card()).toBeNull();
  });

  it("names the poste of a tracé laid by hand", async () => {
    render(<Screen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    const line = layer()!.querySelector("[data-deja-pris-trace]")!;
    fireEvent.pointerDown(line, { clientX: 300, clientY: 640, pointerType: "touch" });
    fireEvent.click(line, { clientX: 300, clientY: 640 });
    expect(card()).toHaveTextContent(/Déjà pris par « Réseau fictif EU » · 5\sml sur cette page/);
    fireEvent.click(within(card()!).getByRole("button", { name: "Fermer" }));
    expect(card()).toBeNull();
  });

  it("leaves out proposals and the poste shown's own elements, even a mark another poste retained too", async () => {
    render(<Screen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    tapAt(0.5, 0.5); // Lavabo's proposal
    expect(card()).toBeNull();
    tapAt(0.7, 0.7); // the poste shown's mark
    expect(card()).toBeNull();
    tapAt(0.4, 0.4); // shared: drawn as the poste shown's own
    expect(card()).toBeNull();
    // The poste shown's surface takes no press here either.
    expect(layer()!.querySelectorAll("[data-deja-pris-trace]")).toHaveLength(1);
  });

  it("stays drawn but takes no press while another tool of the plan takes it", async () => {
    const { rerender } = render(<Screen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    tapAt(0.2, 0.3);
    expect(card()).not.toBeNull();
    tools.marks = { mode: { kind: "place" } };
    await act(async () => { rerender(<Screen />); });
    expect(card()).toBeNull();
    expect(screen.getByRole("img", { name: /Déjà pris sur cette page/ })).toBeInTheDocument();
    expect(layer()!.querySelector("[data-plan-tap-ignore]")).toBeNull();
  });
});
