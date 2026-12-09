import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The search by example's rectangle on the plan: the example and the legend framed by a drag over the sheet, on fictional
// marks served by a reader double.

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { CountMarksScope, useCountMarks, type CountMarksAnswer } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountSymbolSearchLayer, CountSymbolSearchScope, CountSymbolSearchTools } from "@/components/takeoff/count-marks/CountSymbolSearch";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { ItemDetailReading } from "@/lib/takeoff/item-detail";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";
import type { CountMarksView } from "@/lib/takeoff/count-marks-contracts";
import { useWorkspacePanel, useWorkspacePanels, Workspace, WorkspacePanel } from "@/components/workspace";

const PROJECT = "e0000000-0000-4000-8000-000000000001";
const ANSWER = "a0000000-0000-4000-8000-000000000001";
const ITEM = "b0000000-0000-4000-8000-000000000001";
const JOB = "f0000000-0000-4000-8000-000000000001";
const VIEWER = "c0000000-0000-4000-8000-000000000001";
const SIZE = { width: 1000, height: 500 };

const view: CountMarksView = {
  answerId: ANSWER, page: 2, revision: 3,
  geometry: { version: 1, view_box: [0, 0, 1000, 500], rotation: 0, user_unit: 1, width: 1000, height: 500, plan_file_id: JOB, plan_generation: null },
  total: 0, loaded: 0, nextAfter: null, marks: [],
  summary: { revision: 3, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 0, removed: 0, pending: 0, reread: 0,
    scopePages: 1, verifiedPages: 0, quantity: null, state: "to_check", pages: [] },
  edit: { allowed: true, reason: null }, viewerId: VIEWER, names: {},
};

const reader = {
  readPage: vi.fn(async () => view),
  edit: vi.fn(),
  readHistory: vi.fn(async () => ({ answerId: ANSWER, events: [], next: null, viewerId: VIEWER, names: {} })),
  readTargets: vi.fn(async () => ({ answerId: ANSWER, targets: [] })),
} as unknown as CountMarksReader;

const answer: CountMarksAnswer = { answerId: ANSWER, jobId: JOB, scopePages: [2] };
const readings = [{ planKey: "plan", sent: false, answer: { answerId: ANSWER, jobId: JOB, searchedPages: [2], unreadablePages: [] } }] as unknown as ItemDetailReading[];

function frame(values: Partial<ItemDetailPageFrame> = {}): ItemDetailPageFrame {
  return { page: 2, size: SIZE, geometry: { viewBox: [0, 0, 1000, 500], rotation: 0, userUnit: 1 }, scale: 1, offset: { x: 0, y: 0 },
    frame: { width: 1000, height: 500 }, centre: vi.fn(), painted: true, bring: vi.fn(), free: { x: 0, y: 0, width: 1000, height: 500 },
    overlay: null, listenTaps: () => () => undefined, bringOn: vi.fn(), symbols: { toggles: 0, report: () => undefined, barSlot: null }, ...values };
}

function Screen({ pageFrame, framed = false }: { pageFrame: ItemDetailPageFrame; framed?: boolean }) {
  const layers = <><CountMarksLayer frame={pageFrame} /><CountSymbolSearchLayer frame={pageFrame} /></>;
  return (
    <CountMarksScope projectId={PROJECT} answer={answer} page={2} itemLabels={{}} reader={reader} defaultPanelOpen={false}>
      <CountSymbolSearchScope projectId={PROJECT} itemId={ITEM} source={{ answerId: ANSWER, page: 2 }} readings={readings}
        onSaved={() => {}} onPage={() => {}}>
        {framed ? (
          // As the « détail du poste » lays them: the marks in the start slot of their own, the post's panel at the end.
          <Workspace canvasLabel="Plan du poste" canvas={layers} start={<CountMarksPanel sheet />} bottom={<CountSymbolSearchTools />}
            end={<WorkspacePanel title="Poste">La preuve</WorkspacePanel>} />
        ) : <>
          <CountSymbolSearchTools />
          {layers}
          <CountMarksPanel />
        </>}
      </CountSymbolSearchScope>
    </CountMarksScope>
  );
}

/** « Comptage », as the count's review lays it: a panel of the frame whose choice the marks' scope keeps. */
function CountPanel() {
  const marks = useCountMarks();
  const control = useWorkspacePanel(marks!.panel);
  return <WorkspacePanel title="Comptage" control={control}><CountMarksPanel /></WorkspacePanel>;
}

/** The count's review under 64rem: « Comptage » at the start, « Poste » at the end, the search's tools below. */
function CountReview({ pageFrame }: { pageFrame: ItemDetailPageFrame }) {
  return (
    <CountMarksScope projectId={PROJECT} answer={answer} page={2} itemLabels={{}} reader={reader} defaultPanelOpen={false}>
      <CountSymbolSearchScope projectId={PROJECT} itemId={ITEM} source={{ answerId: ANSWER, page: 2 }} readings={readings}
        onSaved={() => {}} onPage={() => {}}>
        <Workspace canvasLabel="Plan du poste" canvas={<><CountMarksLayer frame={pageFrame} /><CountSymbolSearchLayer frame={pageFrame} /></>}
          start={<CountPanel />} bottom={<CountSymbolSearchTools />}
          end={<WorkspacePanel title="Poste">La preuve</WorkspacePanel>} />
      </CountSymbolSearchScope>
    </CountMarksScope>
  );
}

// The rectangle is drawn over the sheet: a pointer position is read against its box, here the sheet at the frame's scale.
function sheetBox(element: Element, pageFrame: ItemDetailPageFrame) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, x: 0, y: 0, width: SIZE.width * pageFrame.scale,
    height: SIZE.height * pageFrame.scale, right: SIZE.width * pageFrame.scale, bottom: SIZE.height * pageFrame.scale, toJSON: () => ({}) });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// The frame's fourth review: « Comptage » chosen open but folded by the frame (the member opened « Poste »), a search
// asked it open through the marks' scope, and the control never heard it: the member did not see what they asked for.
describe("the count's panel under 64rem", () => {
  it("shows « Comptage » again when the search asks it open, though the frame had folded it", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() =>
      ({ left: 0, top: 0, right: 820, bottom: 1080, x: 0, y: 0, width: 820, height: 1080, toJSON: () => ({}) }) as DOMRect);
    render(<CountReview pageFrame={frame()} />);
    const count = await screen.findByRole("button", { name: "Comptage" });
    const poste = screen.getByRole("button", { name: "Poste" });
    fireEvent.click(count);
    expect(count).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(poste);
    expect(poste).toHaveAttribute("aria-expanded", "true");
    expect(count).toHaveAttribute("aria-expanded", "false");

    // The search starts: it asks the marks' panel open, already chosen open; the frame's fold ends.
    fireEvent.click(await screen.findByRole("button", { name: "Encadrer le symbole" }));
    expect(count).toHaveAttribute("aria-expanded", "true");
    expect(within(screen.getByRole("region", { name: "Comptage" })).getByText("Tracez un rectangle serré autour du symbole sur la feuille.")).toBeVisible();
  });
});

// Sixth review of the frame: the count's review mounts with its own marks' scope, so « Comptage » was never used while
// « Poste » kept the workshop's use: entering the count under 64rem folded the marks the member came for. Entering the
// count asks its panel open (journal D67).
describe("entering the count under 64rem", () => {
  function Workshop({ counting }: { counting: boolean }) {
    const panels = useWorkspacePanels(["poste"], { poste: false });
    const poste = <WorkspacePanel title="Poste" control={panels.control("poste")}>La preuve</WorkspacePanel>;
    if (!counting) return <Workspace key="plan" canvasLabel="Plan" canvas={null} end={poste} />;
    return (
      <CountMarksScope projectId={PROJECT} answer={answer} page={2} itemLabels={{}} reader={reader}>
        <CountSymbolSearchScope projectId={PROJECT} itemId={ITEM} source={{ answerId: ANSWER, page: 2 }} readings={readings}
          onSaved={() => {}} onPage={() => {}}>
          <Workspace key="comptage" canvasLabel="Plan du poste" canvas={<CountMarksLayer frame={frame()} />}
            end={<>{poste}<CountPanel /></>} bottom={<CountSymbolSearchTools />} />
        </CountSymbolSearchScope>
      </CountMarksScope>
    );
  }

  it("shows « Comptage » over a « Poste » the member opened before", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() =>
      ({ left: 0, top: 0, right: 820, bottom: 1080, x: 0, y: 0, width: 820, height: 1080, toJSON: () => ({}) }) as DOMRect);
    const { rerender } = render(<Workshop counting={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Poste" }));
    expect(screen.getByRole("button", { name: "Poste" })).toHaveAttribute("aria-expanded", "true");
    rerender(<Workshop counting />);
    const count = await screen.findByRole("button", { name: "Comptage" });
    expect(count).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Poste" })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("the search by example's rectangle", () => {
  it("folds the tools with the keyboard and restores the current example on reopening", async () => {
    const user = userEvent.setup();
    const drawn = frame();
    render(<Screen pageFrame={drawn} />);

    await user.click(await screen.findByRole("button", { name: "Encadrer le symbole" }));
    const rectangle = screen.getByRole("group", { name: "Rectangle de l’exemple" });
    sheetBox(rectangle, drawn);
    fireEvent.pointerDown(rectangle, { button: 0, isPrimary: true, pointerId: 1, clientX: 90, clientY: 45 });
    fireEvent.pointerUp(rectangle, { button: 0, isPrimary: true, pointerId: 1, clientX: 135, clientY: 90 });
    const equipment = screen.getByRole("radio", { name: "Symbole" });
    await user.click(equipment);
    expect(equipment).toBeChecked();

    const toggle = screen.getByRole("button", { name: "Recherche de symboles" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const controls = document.getElementById(toggle.getAttribute("aria-controls")!);
    expect(controls).toBeVisible();
    toggle.focus();
    await user.keyboard(" ");

    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(controls).not.toBeVisible();
    expect(screen.queryByRole("button", { name: "Changer d’exemple" })).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Changer d’exemple" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "Symbole" })).toBe(equipment);
    expect(equipment).toBeChecked();
  });

  // Written with the fix (redrawn detail): starting the tool grows its card above the toolbar, which refits the sheet; the
  // sheet then drew itself again at its new scale and the rectangle left the plan meanwhile, so a drag begun then was lost
  // and the rectangle came back empty, the example never framed.
  it("keeps its rectangle on the sheet while the sheet draws itself again, and frames the example dragged meanwhile", async () => {
    const drawn = frame();
    const { rerender } = render(<Screen pageFrame={drawn} />);
    const start = await screen.findByRole("button", { name: "Encadrer le symbole" });
    fireEvent.click(start);
    expect(screen.getByRole("group", { name: "Rectangle de l’exemple" })).toBeInTheDocument();

    // Fitted again to the room the panels leave: the same page, drawn again at another scale.
    const redrawing = frame({ scale: 0.9, painted: false });
    rerender(<Screen pageFrame={redrawing} />);
    const rectangle = screen.getByRole("group", { name: "Rectangle de l’exemple" });
    sheetBox(rectangle, redrawing);
    fireEvent.pointerDown(rectangle, { button: 0, isPrimary: true, pointerId: 1, clientX: 90, clientY: 45 });
    rerender(<Screen pageFrame={frame({ scale: 0.9 })} />);
    fireEvent.pointerUp(screen.getByRole("group", { name: "Rectangle de l’exemple" }), { button: 0, isPrimary: true, pointerId: 1, clientX: 135, clientY: 90 });

    expect(screen.queryByRole("group", { name: "Rectangle de l’exemple" })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Changer d’exemple" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Exclure une zone de légende" })).toBeInTheDocument();
  });

  // Written with the fix (redrawn detail): the marks' panel starts folded in the detail, and what the rectangle waits
  // for was said on the tool's card, which grew by a line and refitted the plan under the gesture.
  it("opens the marks' panel with the tool, which says what the rectangle waits for until it is drawn", async () => {
    render(<Screen pageFrame={frame()} />);
    const panel = await screen.findByTestId("reperes-panneau");
    expect(panel).not.toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "Encadrer le symbole" }));
    expect(panel).toBeVisible();
    expect(within(panel).getByText("Tracez un rectangle serré autour du symbole sur la feuille.")).toHaveAttribute("role", "status");
    fireEvent.keyDown(screen.getByRole("group", { name: "Rectangle de l’exemple" }), { key: "Escape" });
    expect(within(panel).queryByText("Tracez un rectangle serré autour du symbole sur la feuille.")).not.toBeInTheDocument();
  });

  // Round 3 of the review: the marks' panel ignored the frame's rule; under 40rem, « Poste » open, both sheets showed and
  // the plan to frame a symbol on was a thin band.
  // Round 2 of the lot's review: folded by « Poste » while the rectangle tool was armed, the marks hid the instruction
  // while the plan still waited for the rectangle. Held while a tool of theirs is armed, as a locked panel.
  it("obeys the frame's one sheet under 64rem, held beside « Poste » while the rectangle tool is armed", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() =>
      ({ left: 0, top: 0, right: 375, bottom: 812, x: 0, y: 0, width: 375, height: 812, toJSON: () => ({}) }) as DOMRect);
    render(<Screen pageFrame={frame()} framed />);
    const panel = await screen.findByTestId("reperes-panneau");
    const poste = screen.getByRole("button", { name: "Poste" });
    fireEvent.click(poste);
    expect(poste).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toBeVisible();

    // Armed: the marks open beside « Poste » with the instruction, and opening « Poste » again leaves them.
    fireEvent.click(await screen.findByRole("button", { name: "Encadrer le symbole" }));
    expect(panel).toBeVisible();
    expect(within(panel).getByText("Tracez un rectangle serré autour du symbole sur la feuille.")).toBeVisible();
    expect(poste).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(poste);
    fireEvent.click(poste);
    expect(poste).toHaveAttribute("aria-expanded", "true");
    expect(panel).toBeVisible();

    // The tool cancelled, the marks are one sheet again, the one used last, though the member pressed « Poste »
    // meanwhile: ending the hold is the member's later gesture, made in the marks' task (Escape, the rectangle drawn, a
    // mark placed), whose outcome shows only there; « Poste » pressed while both showed hid nothing. « Poste » folds.
    // Opening « Poste » then folds them.
    fireEvent.keyDown(screen.getByRole("group", { name: "Rectangle de l’exemple" }), { key: "Escape" });
    expect(panel).toBeVisible();
    expect(poste).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(poste);
    expect(poste).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toBeVisible();
  });

  // Round 3 of the review: the page kept drawn was known by its number alone; another plan's page of the same number,
  // not drawn yet, kept the rectangle meant for the plan the search is on.
  it("leaves the plan when the sheet shown is the same page of another plan, not drawn yet", async () => {
    const drawing = (answerId: string) => ({ answerId, canvas: createRef<HTMLCanvasElement>() });
    const { rerender } = render(<Screen pageFrame={frame({ drawing: drawing(ANSWER) })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Encadrer le symbole" }));
    expect(screen.getByRole("group", { name: "Rectangle de l’exemple" })).toBeInTheDocument();
    act(() => rerender(<Screen pageFrame={frame({ drawing: drawing("a0000000-0000-4000-8000-000000000002"), painted: false })} />));
    expect(screen.queryByRole("group", { name: "Rectangle de l’exemple" })).not.toBeInTheDocument();
  });

  it("leaves the plan when the sheet shown is another page", async () => {
    const { rerender } = render(<Screen pageFrame={frame()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Encadrer le symbole" }));
    expect(screen.getByRole("group", { name: "Rectangle de l’exemple" })).toBeInTheDocument();
    act(() => rerender(<Screen pageFrame={frame({ page: 7, painted: false })} />));
    expect(screen.queryByRole("group", { name: "Rectangle de l’exemple" })).not.toBeInTheDocument();
  });
});

// Server load (2026-12-09): each return to the window read the page's marks again, so a member switching windows read
// them at each switch. A return reads them at most once per 30 s, and a return within the 30 s is read once when they end:
// a single return is never lost.
describe("a return to the window", () => {
  afterEach(() => vi.useRealTimers());

  it("reads the page's marks at once, then a return within 30 s once when they end", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
    const { unmount } = render(<Screen pageFrame={frame()} />);
    await screen.findByRole("button", { name: "Encadrer le symbole" });
    await vi.waitFor(() => expect(reader.readPage).toHaveBeenCalled());
    await act(async () => {});
    const before = vi.mocked(reader.readPage).mock.calls.length;
    const reads = () => vi.mocked(reader.readPage).mock.calls.length - before;

    act(() => window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(reads()).toBe(1));
    // One return 12 s later: nothing now, one read when the 30 s end, none after.
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
    act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(reads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(17_500); });
    expect(reads()).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads()).toBe(2);

    // A return within the 30 s, then the poste left: the read put off is dropped with it.
    act(() => window.dispatchEvent(new Event("focus")));
    expect(reads()).toBe(3);
    act(() => window.dispatchEvent(new Event("focus")));
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads()).toBe(3);
  });
});
