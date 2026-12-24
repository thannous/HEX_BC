// Failure cases written before the fix (Codex review of PR #143, P2):
// 1. While the newly selected campaign loads, the previous campaign's element
//    stays on screen: a keyboard verdict (G/B) would send the new campaign's
//    name with the old element's id.
// 2. During that load, Échap / « Annuler » would delete the new campaign's
//    latest verdict while the old campaign is still displayed.
// 3. The verdict buttons must stay disabled until the selected campaign's
//    elements are displayed, then work on them.
// The army journey cannot hold a campaign request open, so this check does.
//
// Failure cases written before the TI-674 fix (CI once dropped the G pressed on B):
// 4. The document keydown listener is registered by a passive effect, so after a
//    render it keeps the previous render's handlers until that effect runs. A key
//    pressed right after campaign B appears still sees « loading » and the
//    verdict is dropped without a message.
// 5. A key pressed right after a verdict moved the screen to the next element is
//    handled with the element just judged: the second verdict overwrites the
//    first one and the element on screen stays unjudged.
// 6. Earlier still, between the verdict's answer and its render, the screen
//    still shows the element just judged with its buttons disabled, but the
//    shortcuts were not: a key there judged that element again.
// The army journey cannot press a key between a commit and its effects either;
// beforePassiveEffectsOf replays that ordering on every run.
//
// Failure case written before the TI-675 fix:
// 7. The listener is removed by a passive cleanup. A navigation away from the
//    screen commits outside a discrete event, so for one task the screen is gone
//    but a key still runs its last handlers: G sent a verdict for an element no
//    longer shown, Échap undid the campaign's last verdict.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LabCampaign, LabCampaignElement, LabState } from "@/lib/takeoff/lab/contracts";
import { beforePassiveEffectsOf } from "@/test/before-passive-effects";

const { campaignMock, judgeMock, undoMock } = vi.hoisted(() => ({ campaignMock: vi.fn(), judgeMock: vi.fn(), undoMock: vi.fn() }));

vi.mock("@/components/takeoff/lab/lab-api", async (importActual) => {
  const actual = await importActual<typeof import("@/components/takeoff/lab/lab-api")>();
  return { ...actual, labApi: { ...actual.labApi, campaign: campaignMock, judge: judgeMock, undo: undoMock } };
});
vi.mock("@/components/takeoff/lab/LabPdfCanvas", () => ({ LabPdfCanvas: () => null }));

const STATE = {
  configured: true,
  message: null,
  documents: [],
  tasks: [],
  decisions: { available: false, message: "", model: "gpt-6-luna", budget: { cap: null, used: 0, remaining: null, calls_without_usage: 0 } },
  chatgpt: { connected: false, model: null, reasoning_effort: null, message: null },
  api_key: { status: "empty", provider: "openai", suffix: null, message: null, models: [] },
  campaigns: ["campagne-a", "campagne-b"],
  latest_campaign: "campagne-a",
} as unknown as LabState;

// The screen draws the lab's top row from the real LAB_VIEWS.
vi.mock("@/components/takeoff/lab/TakeoffLabShell", async (importActual) => ({
  ...await importActual<typeof import("@/components/takeoff/lab/TakeoffLabShell")>(),
  useTakeoffLab: () => ({ state: STATE, refresh: vi.fn(), refreshError: null }),
}));

import { LabVerdictsScreen } from "@/components/takeoff/lab/LabVerdictsScreen";

function element(id: string, label: string): LabCampaignElement {
  return {
    id, kind: "item", key: 0, label, detail: null, source_page: 1, evidence: null, schema_error: false, answer: null, json: {},
    run_id: "run-1", run_created_at: "2026-11-03T10:00:00.000Z", config_id: "A", provider: "chatgpt", model: "army-plan-model",
    reasoning_effort: "low", config_status: "ok", config_message: null, task: { id: "extraction", kind: "extraction", label: "Extraction" },
    document: { id: "fixture-plan", sha256: "0".repeat(64), pages: 1 }, crop: null, prompt_version: "takeoff-c-v2+12345678",
    verdict: null, verdict_at: null, verdict_author: null,
  } as unknown as LabCampaignElement;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const ID_A = "a".repeat(64);
const ID_A2 = "c".repeat(64);
const ID_B = "b".repeat(64);

beforeEach(() => {
  campaignMock.mockReset();
  judgeMock.mockReset().mockResolvedValue({});
  undoMock.mockReset().mockResolvedValue({ element_id: ID_B, verdict: "good" });
});

afterEach(() => {
  cleanup();
});

describe("LabVerdictsScreen", () => {
  // The second review: « Plan seul » was offered over a canvas that held only a sentence.
  it("offers « Plan seul » only while a result's plan is shown", async () => {
    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [] });
    const { unmount } = render(<LabVerdictsScreen />);
    await waitFor(() => expect(campaignMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("region", { name: "Zone jugée" })).toHaveTextContent(/\S/));
    expect(screen.queryByRole("button", { name: "Plan seul" })).not.toBeInTheDocument();
    unmount();

    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Élément de A")] });
    render(<LabVerdictsScreen />);
    await screen.findAllByText(/Élément de A/);
    expect(screen.getByRole("button", { name: "Plan seul" })).toBeInTheDocument();
  });

  it("does not judge or undo while the selected campaign is still loading", async () => {
    const campaignB = deferred<LabCampaign>();
    campaignMock.mockImplementation((name: string) => name === "campagne-a"
      ? Promise.resolve({ campaign: "campagne-a", elements: [element(ID_A, "Élément de A")] })
      : campaignB.promise);

    render(<LabVerdictsScreen />);
    await screen.findAllByText(/Élément de A/);
    fireEvent.change(screen.getByLabelText("Campagne"), { target: { value: "campagne-b" } });
    await waitFor(() => expect(campaignMock).toHaveBeenLastCalledWith("campagne-b"));

    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(judgeMock).not.toHaveBeenCalled();
    expect(undoMock).not.toHaveBeenCalled();
    expect(screen.queryAllByText(/Élément de A/)).toHaveLength(0);
    expect(screen.getByRole("button", { name: /^Bon/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: /^Annuler/ })).toHaveAttribute("aria-disabled", "true");

    const pressed = beforePassiveEffectsOf(() => screen.queryAllByText(/Élément de B/).length > 0, () => fireEvent.keyDown(document.body, { key: "g" }));
    campaignB.resolve({ campaign: "campagne-b", elements: [element(ID_B, "Élément de B")] });
    await pressed.done();
    expect(judgeMock).toHaveBeenCalledTimes(1);
    expect(judgeMock).toHaveBeenCalledWith("campagne-b", ID_B, "good");
  });

  it("applies a key pressed right after a verdict to the element now shown", async () => {
    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Premier élément"), element(ID_A2, "Second élément")] });
    const firstVerdict = deferred<unknown>();
    judgeMock.mockReturnValueOnce(firstVerdict.promise);

    render(<LabVerdictsScreen />);
    await screen.findAllByText(/Premier élément/);
    fireEvent.click(screen.getByRole("button", { name: /^Bon/ }));
    expect(judgeMock).toHaveBeenLastCalledWith("campagne-a", ID_A, "good");

    const pressed = beforePassiveEffectsOf(() => screen.queryAllByText(/Second élément/).length > 0, () => fireEvent.keyDown(document.body, { key: "b" }));
    firstVerdict.resolve({});
    await pressed.done();
    expect(judgeMock).toHaveBeenCalledTimes(2);
    expect(judgeMock).toHaveBeenLastCalledWith("campagne-a", ID_A2, "bad");
  });

  it("ignores a key pressed after a verdict's answer until the screen shows it, as its disabled buttons do", async () => {
    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Premier élément"), element(ID_A2, "Second élément")] });
    const firstVerdict = deferred<unknown>();
    judgeMock.mockReturnValueOnce(firstVerdict.promise);

    render(<LabVerdictsScreen />);
    await screen.findAllByText(/Premier élément/);
    fireEvent.click(screen.getByRole("button", { name: /^Bon/ }));
    expect(judgeMock).toHaveBeenLastCalledWith("campagne-a", ID_A, "good");

    // Runs right after the screen's own continuation of this answer, before React renders it.
    let shownWhenPressed: { firstElement: boolean; buttonsDisabled: boolean } | null = null;
    void firstVerdict.promise.then(() => {
      shownWhenPressed = {
        firstElement: screen.queryAllByText(/Premier élément/).length > 0,
        // Toolbar actions stay focusable while disabled: aria-disabled, not the attribute.
        buttonsDisabled: screen.getByRole("button", { name: /^Pas bon/ }).getAttribute("aria-disabled") === "true",
      };
      fireEvent.keyDown(document.body, { key: "b" });
    });
    firstVerdict.resolve({});
    await waitFor(() => expect(shownWhenPressed).toEqual({ firstElement: true, buttonsDisabled: true }));
    expect(judgeMock).toHaveBeenCalledTimes(1);

    await screen.findAllByText(/Second élément/);
    expect(judgeMock).toHaveBeenCalledTimes(1);
  });

  // Redesign review: the screen's root holds the whole Workspace, its top row included.
  it("never judges or undoes from the lab's navigation or its state strip, and does from the plan", async () => {
    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Élément de A")] });
    render(<LabVerdictsScreen />);
    await screen.findAllByText(/Élément de A/);

    const stats = screen.getByRole("link", { name: "Stats" });
    fireEvent.keyDown(stats, { key: "g" });
    fireEvent.keyDown(stats, { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("group", { name: "Labo métré" }), { key: "b" });
    expect(judgeMock).not.toHaveBeenCalled();
    expect(undoMock).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("region", { name: "Zone jugée" }), { key: "g" });
    await waitFor(() => expect(judgeMock).toHaveBeenCalledWith("campagne-a", ID_A, "good"));
  });

  it("keeps the focus on the decision pressed when the last element goes", async () => {
    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Dernier élément")] });
    render(<LabVerdictsScreen />);
    await screen.findAllByText(/Dernier élément/);
    const good = screen.getByRole("button", { name: /^Bon/ });
    good.focus();
    fireEvent.click(good);
    await screen.findByText("Rien à parcourir dans cette sélection.");
    expect(good).toBeInTheDocument();
    expect(good).toHaveFocus();
  });

  it("says what was just recorded beside the decisions, each decision showing its key", async () => {
    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Premier élément"), element(ID_A2, "Second élément")] });
    render(<LabVerdictsScreen />);
    await screen.findAllByText(/Premier élément/);
    // The line sits with the decisions' bar, where the eye is when a key is pressed.
    const besideActions = within(screen.getByRole("toolbar", { name: "Verdict" }).parentElement!);
    for (const [decision, key] of [["Pas bon", "B"], ["Passer", "S"], ["Bon", "G"], ["Annuler", "Échap"]] as const) {
      expect(within(besideActions.getByRole("button", { name: new RegExp(`^${decision}`) })).getByText(key)).toBeInTheDocument();
    }

    fireEvent.keyDown(document.body, { key: "g" });
    expect(await besideActions.findByText("Bon : verdict enregistré.")).toBeVisible();
    fireEvent.keyDown(document.body, { key: "s" });
    expect(await besideActions.findByText("Passé : reste non évalué.")).toBeVisible();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(await besideActions.findByText("Dernier verdict annulé.")).toBeVisible();
  });

  describe("on a workspace narrower than 64rem (a tablet in portrait)", () => {
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        { x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1000, width: 800, height: 1000, toJSON: () => ({}) } as DOMRect);
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("keeps the plan's tools, folded in a group of the bar", async () => {
      campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Élément de A")] });
      render(<LabVerdictsScreen />);
      await screen.findAllByText(/Élément de A/);
      expect(screen.queryByRole("button", { name: "Zoom avant" })).toBeNull();

      const tools = screen.getByRole("button", { name: "Outils du plan" });
      expect(tools).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(tools);
      expect(tools).toHaveAttribute("aria-expanded", "true");
      const plan = screen.getByRole("toolbar", { name: "Outils du plan" });
      for (const name of ["Zoom arrière", "Zoom avant", "Ajuster"]) expect(within(plan).getByRole("button", { name })).toBeVisible();
      expect(within(plan).getByRole("link", { name: "Ouvrir le PDF" })).toBeVisible();
    });

    it("shows the judged answer whenever a verdict is offered, even after the member folded it for the previous one", async () => {
      campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Premier élément"), element(ID_A2, "Second élément")] });
      render(<LabVerdictsScreen />);
      await screen.findAllByText(/Premier élément/);
      const answer = () => screen.getByRole("button", { name: "Réponse du modèle" });
      expect(answer()).toHaveAttribute("aria-expanded", "true");

      fireEvent.click(answer());
      expect(answer()).toHaveAttribute("aria-expanded", "false");
      fireEvent.keyDown(document.body, { key: "b" });
      await screen.findAllByText(/Second élément/);
      expect(answer()).toHaveAttribute("aria-expanded", "true");
    });
  });

  it("sends nothing for a key pressed right after the screen closed", async () => {
    campaignMock.mockResolvedValue({ campaign: "campagne-a", elements: [element(ID_A, "Élément de A")] });
    const navigated = deferred<void>();
    // The lab shell changes screens in a navigation, which React renders outside a discrete event.
    function Navigation() {
      const [screenOpen, setScreenOpen] = useState(true);
      useEffect(() => { void navigated.promise.then(() => setScreenOpen(false)); }, []);
      return screenOpen ? <LabVerdictsScreen /> : <p>Statistiques du labo</p>;
    }

    render(<Navigation />);
    await screen.findAllByText(/Élément de A/);
    const pressed = beforePassiveEffectsOf(() => screen.queryByText("Statistiques du labo") !== null, () => {
      fireEvent.keyDown(document.body, { key: "g" });
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    navigated.resolve();
    await pressed.done();
    expect(judgeMock).not.toHaveBeenCalled();
    expect(undoMock).not.toHaveBeenCalled();
  });
});
