import { cleanup,render,screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig, useSWRConfig } from "swr";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import { beginTakeoffLaunch } from "@/lib/takeoff/launch-intent-key";

import { LaunchMetreDialog } from "./LaunchMetreDialog";

const relaunchTakeoffMock = vi.hoisted(() => vi.fn());
const planSetsMock = vi.hoisted(() => vi.fn());

vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({
  relaunchTakeoffAction: relaunchTakeoffMock,
}));

vi.mock("@/lib/takeoff/client", () => ({ fetchPlanSetsForProject: planSetsMock }));
vi.mock("@/components/takeoff/TakeoffPreparationPanel", () => ({
  TakeoffPreparationPanel: (props: import("@/components/takeoff/TakeoffPreparationPanel").TakeoffPreparationPanelProps) =>
    <div>{props.documentControls}{props.launchNotice ? <p>{props.launchNotice}</p> : null}<button type="button" disabled={props.disabled || props.launchDisabled} onClick={() => void props.onLaunch?.(7, 1)}>Lancer le métré</button></div>,
}));

const PLAN_SET_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const predecessor = "44444444-4444-4444-8444-444444444444";
const defaultProps = {
  onClose: vi.fn(),
  projectId: "11111111-1111-1111-1111-111111111111",
  launchMode: { kind: "request" as const, predecessorJobId: predecessor },
  plansContext: { defaultPlanSetId: PLAN_SET_ID, defaultPlanSetName: "Plans import", defaultPlanSetFileCount: 5 },
};
const request = (overrides: Partial<Parameters<typeof LaunchMetreDialog>[0]> = {}) => <LaunchMetreDialog {...defaultProps} {...overrides} />;

const TENANT = "66666666-6666-4666-8666-666666666666";
const MEMBER = "77777777-7777-4777-8777-777777777771";
const OTHER_MEMBER = "77777777-7777-4777-8777-777777777772";

/** The page as a member of the tenant opens it (the page's user context). */
function as(userId: string, element: React.ReactElement) {
  const profile = { id: userId, full_name: "Membre fictif", phone: null, job_title: null, work_email: null, role: "admin",
    ui_mode: "expert", tenant_id: TENANT, tenant_role: "engineer" } as unknown as UserProfile;
  return <UserProvider initialUserEmail="membre@example.test" initialProfile={profile}>{element}</UserProvider>;
}

describe("LaunchMetreDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    relaunchTakeoffMock.mockReset();
    planSetsMock.mockReset().mockResolvedValue([]);
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("launches a request on the clicker's subscription, and shows the new analysis at once", async () => {
    relaunchTakeoffMock.mockResolvedValue({ ok: true, data: { outcome: "admitted", requestId: "r1", jobId: "j1" } });
    const wakes = vi.fn();
    window.addEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
    render(request());
    const launch = await screen.findByRole("button", { name: "Lancer le métré" });
    await userEvent.setup().click(launch);
    expect(relaunchTakeoffMock).toHaveBeenCalledWith({ projectId: defaultProps.projectId, planSetId: PLAN_SET_ID,
      preparationRevision: 7, intentKey: expect.stringMatching(/^[0-9a-f-]{36}$/), predecessorJobId: predecessor });
    expect(await screen.findByText("Analyse transmise au traitement")).toBeInTheDocument();
    expect(screen.getByText(/· 1 plan[.]/)).toBeInTheDocument();
    expect(wakes).toHaveBeenCalledTimes(1);
    window.removeEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wakes);
  });

  // The analysis to relaunch read a plan that has no working copy now: nothing is recorded, the member reads why, by
  // name, and chooses which of its other plans to read (none ticked in advance); that is a new command naming them.
  it("offers the other plans of an analysis that lost a plan's copy, and relaunches only those the member ticks", async () => {
    const user = userEvent.setup();
    const kept = "66666666-6666-4666-8666-666666666666";
    relaunchTakeoffMock.mockResolvedValueOnce({ ok: true, data: { outcome: "plans_to_choose", requestId: null, jobId: null,
      choice: { withoutCopy: [{ name: "plan-a.pdf", reason: "removed" }], remaining: [{ id: kept, name: "plan-b.pdf" }] } } })
      .mockResolvedValueOnce({ ok: true, data: { outcome: "admitted", requestId: "r3", jobId: "j3" } });
    render(request());
    await user.click(await screen.findByRole("button", { name: "Lancer le métré" }));
    expect(await screen.findByText("« plan-a.pdf » n’est plus dans les plans de l’affaire : l’analyse ne peut pas être relancée "
      + "telle quelle. Les autres plans peuvent être relus.")).toBeInTheDocument();
    expect(screen.queryByText("Analyse transmise au traitement")).not.toBeInTheDocument();
    const plan = screen.getByRole("checkbox", { name: "plan-b.pdf" });
    expect(plan).not.toBeChecked();
    const relaunch = screen.getByRole("button", { name: "Relancer les plans choisis" });
    expect(relaunch).toBeDisabled();
    await user.click(plan);
    await user.click(relaunch);
    expect(await screen.findByText("Analyse transmise au traitement")).toBeInTheDocument();
    const [first, second] = relaunchTakeoffMock.mock.calls.map(([input]) => input as { intentKey: string; planFileIds?: string[] });
    expect(first).not.toHaveProperty("planFileIds");
    expect(second).toMatchObject({ planFileIds: [kept], predecessorJobId: predecessor, preparationRevision: 7 });
    expect(second!.intentKey).not.toBe(first!.intentKey);
  });

  // Two tabs of the same member on the affaire: tab 2 sent plan C and its answer was lost; in tab 1 the member ticks B.
  // Tab 1 never sends C in B's place: it says so, and sends C again or sets it aside only when the member asks.
  const PLAN_B = "66666666-6666-4666-8666-666666666666";
  const PLAN_C = "66666666-6666-4666-8666-666666666667";
  const choose = async () => {
    const user = userEvent.setup();
    relaunchTakeoffMock.mockResolvedValueOnce({ ok: true, data: { outcome: "plans_to_choose", requestId: null, jobId: null,
      choice: { withoutCopy: [{ name: "plan-a.pdf", reason: "removed" }],
        remaining: [{ id: PLAN_B, name: "plan-b.pdf" }, { id: PLAN_C, name: "plan-c.pdf" }] } } })
      .mockResolvedValueOnce({ ok: true, data: { outcome: "admitted", requestId: "r4", jobId: "j4" } });
    render(as(MEMBER, request()));
    await user.click(await screen.findByRole("button", { name: "Lancer le métré" }));
    await user.click(await screen.findByRole("checkbox", { name: "plan-b.pdf" }));
    const otherTab = (planFileIds: string[]) => beginTakeoffLaunch({ tenantId: TENANT, userId: MEMBER, projectId: defaultProps.projectId },
      { predecessorJobId: predecessor, planSetId: PLAN_SET_ID, preparationRevision: 7, planFileIds });
    return { user, otherTab };
  };
  const sentAt = (index: number) => relaunchTakeoffMock.mock.calls[index]![0] as { intentKey: string; planFileIds?: string[] };

  it("never sends another tab's unanswered command in place of the plans the member ticks, and sets it aside on request", async () => {
    const { user, otherTab } = await choose();
    const other = otherTab([PLAN_C]);
    await user.click(screen.getByRole("button", { name: "Relancer les plans choisis" }));
    expect(await screen.findByText(/Un lancement envoyé depuis un autre onglet attend encore sa réponse/)).toBeInTheDocument();
    expect(relaunchTakeoffMock).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Le mettre de côté" }));
    expect(relaunchTakeoffMock).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("checkbox", { name: "plan-b.pdf" }));
    expect(screen.getByRole("button", { name: "Relancer les plans choisis" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "plan-c.pdf" }));
    await user.click(screen.getByRole("button", { name: "Relancer les plans choisis" }));
    expect(await screen.findByText("Analyse transmise au traitement")).toBeInTheDocument();
    expect(sentAt(1)).toMatchObject({ planFileIds: [PLAN_C] });
    expect(sentAt(1).intentKey).not.toBe(other.intentKey);
  });

  it("discards an unanswered launch after every plan was unticked without sending anything", async () => {
    const { user, otherTab } = await choose();
    otherTab([PLAN_C]);
    await user.click(screen.getByRole("button", { name: "Relancer les plans choisis" }));
    await user.click(screen.getByRole("checkbox", { name: "plan-b.pdf" }));
    await user.click(screen.getByRole("button", { name: "Le mettre de côté" }));
    expect(relaunchTakeoffMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Relancer les plans choisis" })).toBeDisabled();
  });

  // Counterexample: the unanswered command is the very choice the member makes (its answer was lost): it is replayed
  // with its key, without any question.
  it("replays an unanswered choice of the same plans with its key", async () => {
    const { user, otherTab } = await choose();
    const same = otherTab([PLAN_B]);
    await user.click(screen.getByRole("button", { name: "Relancer les plans choisis" }));
    expect(await screen.findByText("Analyse transmise au traitement")).toBeInTheDocument();
    expect(sentAt(1)).toMatchObject({ planFileIds: [PLAN_B], intentKey: same.intentKey });
  });

  it("replays a click whose answer was lost with the same key, and gives a new click after an answer a new one", async () => {
    const user = userEvent.setup();
    relaunchTakeoffMock.mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ ok: false, error: { status: 500, code: "INTERNAL_ERROR", message: "Erreur serveur.", retryable: true } })
      .mockResolvedValueOnce({ ok: false, error: { status: 409, code: "CONFLICT", message: "Refus nommé.", retryable: false } })
      .mockResolvedValueOnce({ ok: true, data: { outcome: "already_running", requestId: "r0", jobId: "j0" } });
    render(request());
    const launch = await screen.findByRole("button", { name: "Lancer le métré" });
    await user.click(launch);
    await user.click(launch);
    expect(await screen.findByText("Erreur serveur.")).toBeInTheDocument();
    await user.click(launch);
    expect(await screen.findByText("Refus nommé.")).toBeInTheDocument();
    await user.click(launch);
    const keys = relaunchTakeoffMock.mock.calls.map(([input]) => (input as { intentKey: string }).intentKey);
    // A lost answer and a server error keep the key; a named refusal ends it.
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[2]);
    expect(await screen.findByText("Une analyse de l’affaire est déjà en cours")).toBeInTheDocument();
  });

  // A lost answer is settled before anything new: whatever the page shows after a reload (its analysis may have
  // finished meanwhile, and the zone then names it as the one to replace), the member's next click on the affaire sends
  // the unanswered command again, with its key and its own content, and shows its answer; only a click after that answer
  // is a new command. Another member of the same browser never sends it.
  const clickOnce = async (element: React.ReactElement) => {
    const view = render(element);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Lancer le métré" }));
    await screen.findByText(/Impossible de lancer|Analyse existante retrouvée|Analyse transmise|déjà en cours/);
    view.unmount();
  };
  const sent = () => relaunchTakeoffMock.mock.calls.map(([input]) => input as { intentKey: string; predecessorJobId: string | null });
  const FINISHED = "55555555-5555-4555-8555-555555555555";

  it("settles a command whose answer was lost before any new one, after its analysis finished and a reload", async () => {
    relaunchTakeoffMock.mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ ok: true, data: { outcome: "replayed", requestId: "r1", jobId: FINISHED } })
      .mockResolvedValue({ ok: true, data: { outcome: "admitted", requestId: "r2", jobId: "j2" } });
    await clickOnce(as(MEMBER, request()));
    // The analysis that click launched finished; the reloaded affaire offers to relaunch it.
    const afterReload = request({ launchMode: { kind: "request", predecessorJobId: FINISHED } });
    render(as(MEMBER, afterReload));
    await userEvent.setup().click(await screen.findByRole("button", { name: "Lancer le métré" }));
    expect(await screen.findByText("Analyse existante retrouvée")).toBeInTheDocument();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual({ ...sent()[0] });
    expect(sent()[1]!.predecessorJobId).toBe(predecessor);
    cleanup();
    // Its answer shown, a new click is a new command, naming the finished analysis.
    await clickOnce(as(MEMBER, afterReload));
    expect(sent()[2]).toMatchObject({ predecessorJobId: FINISHED });
    expect(sent()[2]!.intentKey).not.toBe(sent()[0]!.intentKey);
    // Another member of the same browser never sends the first member's command.
    relaunchTakeoffMock.mockRejectedValueOnce(new Error("network"));
    await clickOnce(as(MEMBER, request()));
    await clickOnce(as(OTHER_MEMBER, request()));
    expect(sent()[4]!.intentKey).not.toBe(sent()[3]!.intentKey);
  });

  // Two tabs of one member: an answer received in one ends the command for both; the other never sends its key again.
  it("never sends again a key settled in another tab", async () => {
    relaunchTakeoffMock.mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue({ ok: true, data: { outcome: "admitted", requestId: "r2", jobId: "j2" } });
    await clickOnce(as(MEMBER, request()));
    // The other tab's answer cleared the browser's entry.
    window.localStorage.clear();
    await clickOnce(as(MEMBER, request()));
    expect(sent()[1]!.intentKey).not.toBe(sent()[0]!.intentKey);
  });

  it("keeps no identifier of the member, the affaire or the command in the browser entry's name", async () => {
    relaunchTakeoffMock.mockRejectedValueOnce(new Error("network"));
    await clickOnce(as(MEMBER, request()));
    const names = Object.keys(window.localStorage);
    expect(names).toHaveLength(1);
    for (const id of [TENANT, MEMBER, defaultProps.projectId, predecessor, PLAN_SET_ID]) {
      expect(names[0]).not.toContain(id);
    }
    expect(names[0]).toMatch(/^mergeone:takeoff-launch-command:v2:[0-9a-f]{64}$/);
  });

  it("launches nothing from options shown while another analysis waits or runs, and says why", async () => {
    render(request({ launchMode: { kind: "save_only", reason: "Une analyse de l’affaire est en cours." } }));
    expect(await screen.findByText("Une analyse de l’affaire est en cours.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lancer le métré" })).toBeDisabled();
  });

  describe("the member's choice of a plan set", () => {
    const linkSetId = PLAN_SET_ID;
    const otherSetId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const thirdSetId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const planSets = (counts: { link?: number; other?: number; third?: number } = {}) => [
      { id: linkSetId, name: "Plans import", file_count: counts.link ?? 5 },
      { id: otherSetId, name: "Plans R+1", file_count: counts.other ?? 3 },
      ...(counts.third === undefined ? [] : [{ id: thirdSetId, name: "Plans R+2", file_count: counts.third }]),
    ];
    /** The page with its own list of sets, and a button that reads that list again. */
    const page = (overrides: Partial<Parameters<typeof LaunchMetreDialog>[0]> = {}) =>
      <SWRConfig value={cache}><ReadAgain />{request({ initialPlanSetId: linkSetId, launchMode: { kind: "request", predecessorJobId: null },
        // A caller builds an equal context on every render.
        plansContext: { ...defaultProps.plansContext }, ...overrides })}</SWRConfig>;
    function ReadAgain() {
      const { mutate } = useSWRConfig();
      return <button type="button" onClick={() => void mutate(["launch-metre-plan-sets", defaultProps.projectId])}>Relire les jeux</button>;
    }
    let cache: { provider: () => Map<string, never>; dedupingInterval: number };
    beforeEach(() => {
      const entries = new Map<string, never>();
      cache = { provider: () => entries, dedupingInterval: 0 };
      planSetsMock.mockResolvedValue(planSets());
    });
    const planSetSelect = () => screen.findByLabelText("Jeu de plans à analyser");
    const option = (name: RegExp) => screen.findByRole("option", { name });
    const readAgain = async (user: ReturnType<typeof userEvent.setup>, sets: ReturnType<typeof planSets>) => {
      planSetsMock.mockResolvedValue(sets);
      await user.click(screen.getByRole("button", { name: "Relire les jeux" }));
    };

    it("keeps the plan set picked in the select and launches it", async () => {
      const user = userEvent.setup();
      relaunchTakeoffMock.mockResolvedValue({ ok: true, data: { outcome: "admitted", requestId: "r1", jobId: "j1" } });
      const { rerender } = render(page());
      await option(/^Plans R\+1/);
      expect(await planSetSelect()).toHaveValue(linkSetId);

      await user.selectOptions(await planSetSelect(), otherSetId);
      expect(await planSetSelect()).toHaveValue(otherSetId);
      rerender(page());
      expect(await planSetSelect()).toHaveValue(otherSetId);
      // The list read again: another set appeared and the set of the link changed its file count.
      await readAgain(user, planSets({ link: 6, third: 2 }));
      await option(/^Plans R\+2/);
      expect(await planSetSelect()).toHaveValue(otherSetId);

      await user.click(screen.getByRole("button", { name: "Lancer le métré" }));
      expect(relaunchTakeoffMock).toHaveBeenCalledTimes(1);
      expect(relaunchTakeoffMock).toHaveBeenCalledWith(expect.objectContaining({ planSetId: otherSetId }));
    });

    it("falls back when the picked set loses its files, and does not return to it by itself", async () => {
      const user = userEvent.setup();
      render(page());
      await option(/^Plans R\+1/);
      await user.selectOptions(await planSetSelect(), otherSetId);
      expect(await planSetSelect()).toHaveValue(otherSetId);

      await readAgain(user, planSets({ other: 0 }));
      await option(/^Plans R\+1 — 0 fichier/);
      expect(await planSetSelect()).toHaveValue(linkSetId);
      await readAgain(user, planSets());
      await option(/^Plans R\+1 — 3 fichiers/);
      expect(await planSetSelect()).toHaveValue(linkSetId);
    });

    it("applies the set of the link again when the link names another one", async () => {
      const user = userEvent.setup();
      planSetsMock.mockResolvedValue(planSets({ third: 2 }));
      const { rerender } = render(page());
      await option(/^Plans R\+2/);
      await user.selectOptions(await planSetSelect(), otherSetId);
      expect(await planSetSelect()).toHaveValue(otherSetId);

      rerender(page({ initialPlanSetId: thirdSetId }));
      expect(await planSetSelect()).toHaveValue(thirdSetId);
      // Back to the first link: its set is applied again, the earlier pick no longer stands.
      rerender(page());
      expect(await planSetSelect()).toHaveValue(linkSetId);
    });
  });
});
