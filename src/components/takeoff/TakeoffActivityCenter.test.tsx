import { act,cleanup,fireEvent,render,screen,within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

import { ClaimTakeoffPageStep } from "./TakeoffActivityCenterStep";
import { RevealOnHash } from "@/components/ui/reveal-on-hash";
import { SLOW_LOADING_DELAY_MS } from "@/hooks/useDelayedLoadingIndicator";
import type { TakeoffLatestJobContext } from "./TakeoffActivityNextStep";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

import type { TakeoffRequestActivityResponse } from "@/lib/takeoff/request-activity-contracts";
import { FIXTURE_REQUEST, fixtureActivityJob, fixtureActivityResponse, fixtureJob, fixtureRequest, fixtureThreePlans, fixtureUnit } from "@/lib/takeoff/request-activity.test-fixtures";
import type { TakeoffActivityCenterResponse } from "@/lib/takeoff/types";

const useSWRMock = vi.hoisted(() => vi.fn());
const routerPushMock = vi.hoisted(() => vi.fn());
let searchParams = new URLSearchParams();

vi.mock("swr", () => ({
  default: useSWRMock,
  useSWRConfig: () => ({ mutate: vi.fn() }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/affaires/project-1/takeoff",
  useRouter: () => ({ push: routerPushMock }),
  useSearchParams: () => searchParams,
}));

vi.mock("@/lib/takeoff/activity-client", () => ({ fetchTakeoffActivityCenter: vi.fn() }));
vi.mock("@/lib/takeoff/client", () => ({
  isTakeoffApiError: () => false,
  cancelTakeoffJob: vi.fn(),
  resubmitTakeoffJob: vi.fn(),
}));

vi.mock("@/components/affaires/LaunchMetreDialog", () => ({
  LaunchMetreDialog: ({
    open,
    initialPlanSetId,
  }: {
    open: boolean;
    initialPlanSetId?: string | null;
  }) =>
    open ? (
      <div role="dialog">
        Lancement du premier métré · {initialPlanSetId ?? "défaut"}
      </div>
    ) : null,
}));

vi.mock("./TakeoffExceptionsTab", () => ({
  default: () => <div>Exceptions</div>,
}));

vi.mock("./TakeoffApplicationHistoryTab", () => ({
  default: () => <div>Historique</div>,
}));

// The reading card has its own tests (TakeoffAnalysisOverview.test.tsx); here only its presence matters.
const overviewProps = vi.hoisted(() => ({ last: null as null | { reviewLeads?: boolean } }));
vi.mock("./TakeoffAnalysisOverview", () => ({ FOCUS_TARGET: "", TakeoffAnalysisOverview: (props: { reviewLeads?: boolean }) => {
  overviewProps.last = props;
  return <p>Lecture affichée</p>;
} }));

// The table of items has its own tests (item-table/TakeoffItemTable.test.tsx).
vi.mock("./item-table/TakeoffItemTable", () => ({ TakeoffItemTable: () => null }));

vi.mock("./TakeoffJobsTable", () => ({
  default: ({ data }: { data: TakeoffActivityCenterResponse }) => (
    <table><tbody>{data.jobs.map((job) => <tr key={job.jobId}><td>{job.jobId}</td></tr>)}</tbody></table>
  ),
}));

import TakeoffActivityCenter from "./TakeoffActivityCenter";

// The lists are keyed by the member (here none): another member never gets this answer (fix round 1, point 1).
const SUMMARY_KEY = ["activity-center", "", "project-1", "all", "all", "all", "all", "all", "all", 0, 0, 20];

const EMPTY_RESPONSE: TakeoffActivityCenterResponse = {
  analysisCompletions: [],
  analysisCompletionsHasOlder: false,
  counters: {
    technicalJobs: 0,
    usableJobs: 0,
    blockingExceptionsJobs: 0,
  },
  jobs: [],
  pagination: { limit: 20, offset: 0, total: 0 },
};

const FAILED_JOB_ID = "a1000000-0000-4000-8000-000000000006";
/** The launch requests' read when the affaire has none. */
const NO_REQUEST = fixtureActivityResponse(null);

type CenterInput = {
  response?: TakeoffActivityCenterResponse;
  /** The list request's answer, when it differs from the summary's. */
  listResponse?: TakeoffActivityCenterResponse;
  withPlanSet?: boolean;
  secondaryPlanFileCount?: number;
  defaultPlanSetId?: string | null;
  requestActivity?: TakeoffRequestActivityResponse;
  /** The synthesis page's reading card above the activity (its own tests: TakeoffAnalysisOverview.test.tsx). */
  analysisOverview?: boolean;
  /** The list of items the server streams into the page. */
  itemList?: ReactNode;
  /** The page of older executions, when it differs from the latest's read. */
  historyActivity?: TakeoffRequestActivityResponse;
  latestJobContext?: TakeoffLatestJobContext;
  /** The reads still on their way: no answer, no error yet. */
  pending?: ("summary" | "current" | "history")[];
};

function mockReads(input?: CenterInput) {
  const waiting = (read: "summary" | "current" | "history") => input?.pending?.includes(read) ?? false;
  useSWRMock.mockImplementation((key: unknown[] | null) => key?.[0] === "takeoff-request-activity" ? {
    // The launch requests of the affaire: none here (TakeoffRequestActivity.test.tsx covers them).
    data: key[3] === "history" ? waiting("history") ? undefined : input?.historyActivity ?? input?.requestActivity ?? NO_REQUEST
      : waiting("current") ? undefined : input?.requestActivity ?? NO_REQUEST,
    error: undefined, isLoading: false, mutate: vi.fn(),
  } : ({
    // The summary is the unfiltered first page; the list is the request of the current view.
    data: waiting("summary") ? undefined : key && JSON.stringify(key) !== JSON.stringify(SUMMARY_KEY) && input?.listResponse
      ? input.listResponse
      : input?.response ?? EMPTY_RESPONSE,
    error: undefined,
    isLoading: false,
  }));
}

function centerElement(input?: CenterInput) {
  const withPlanSet = input?.withPlanSet ?? false;
  return (
    <TakeoffActivityCenter
      projectId="project-1"
      versions={[{ id: "version-1", version_number: 1 }]}
      planSets={withPlanSet
        ? [
            {
              id: "plan-set-1",
              name: "Plans architecte",
              metadata: {},
              fileCount: 2,
            },
            ...(input?.secondaryPlanFileCount === undefined
              ? []
              : [
                  {
                    id: "plan-set-2",
                    name: "Plans plomberie",
                    metadata: {},
                    fileCount: input.secondaryPlanFileCount,
                  },
                ]),
          ]
        : []}
      launchContext={
        withPlanSet
          ? {
              currentVersion: {
                id: "version-1",
                status: "draft",
                versionNumber: 1,
              },
              plansContext: {
                defaultPlanSetId:
                  input?.defaultPlanSetId === undefined
                    ? "plan-set-1"
                    : input.defaultPlanSetId,
                defaultPlanSetName: "Plans architecte",
                defaultPlanSetFileCount: 2,
              },
              availableVersions: [{ id: "version-1", versionNumber: 1 }],
            }
          : null
      }
      analysisOverview={input?.analysisOverview ? { canManageTemplate: false } : undefined}
      itemList={input?.itemList}
      latestJobContext={input?.latestJobContext}
    />
  );
}

function renderCenter(input?: CenterInput) {
  mockReads(input);
  const view = render(centerElement(input));
  /** The same mount, its reads answered as `next` says. */
  const settle = (next: CenterInput) => {
    mockReads(next);
    view.rerender(centerElement(next));
  };
  return { ...view, settle };
}

describe("TakeoffActivityCenter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the shared end when the reader has no access to the underlying job", () => {
    renderCenter({ response: { ...EMPTY_RESPONSE, analysisCompletions: [{
      eventId: "event-1", outcome: "success", finishedAt: "2026-11-20T08:00:00.000Z", failureReason: null,
    }] } });
    expect(screen.getByRole("list", { name: "Fins d’analyse de l’affaire" })).toHaveTextContent("Analyse terminée");
    expect(screen.queryByRole("link", { name: "Revue" })).not.toBeInTheDocument();
  });

  it("shows the end a failure link names, with its French reason, to a reader the job is hidden from", () => {
    searchParams = new URLSearchParams(`job=${FAILED_JOB_ID}`);
    const failure = { eventId: "event-2", outcome: "failure" as const, finishedAt: "2026-11-19T08:00:00.000Z",
      failureReason: "Le service d’analyse n’a pas pu terminer le métré." };
    renderCenter({
      response: { ...EMPTY_RESPONSE, analysisCompletions: [{
        eventId: "event-1", outcome: "success", finishedAt: "2026-11-20T08:00:00.000Z", failureReason: null,
      }] },
      listResponse: { ...EMPTY_RESPONSE, analysisCompletions: [failure] },
    });
    // The list request names the job: an older failure is never off the first page.
    expect(useSWRMock.mock.calls.map(([key]) => key)).toContainEqual(
      ["activity-center", "", "project-1", "all", "all", "all", "all", "all", FAILED_JOB_ID, 0, 0, 20],
    );
    const selected = screen.getByRole("list", { name: "Analyse sélectionnée" });
    expect(selected).toHaveTextContent("Analyse échouée");
    expect(selected).toHaveTextContent("Le service d’analyse n’a pas pu terminer le métré.");
    expect(screen.queryByRole("list", { name: "Fins d’analyse de l’affaire" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Voir toutes les analyses" }));
    expect(routerPushMock).toHaveBeenCalledWith("/dashboard/affaires/project-1/takeoff?tab=jobs", { scroll: false });
  });

  // « Voir toutes les analyses » leaves with the analysis it closes: the keyboard goes to the list it opens, while the
  // list is read again and when it has answered.
  it("gives the keyboard to the analyses' list once « Voir toutes les analyses » has closed the analysis", () => {
    searchParams = new URLSearchParams(`job=${FAILED_JOB_ID}`);
    const failure = { eventId: "event-2", outcome: "failure" as const, finishedAt: "2026-11-19T08:00:00.000Z", failureReason: null };
    const input = { response: { ...EMPTY_RESPONSE, analysisCompletions: [failure] }, listResponse: { ...EMPTY_RESPONSE, analysisCompletions: [failure] } };
    const view = renderCenter(input);
    const button = screen.getByRole("button", { name: "Voir toutes les analyses" });
    button.focus();
    fireEvent.click(button);
    // A render before the navigation lands (a read answering meanwhile) leaves the keyboard on the pressed button.
    view.settle(input);
    expect(button).toHaveFocus();
    searchParams = new URLSearchParams("tab=jobs");
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    view.settle(input);
    const heading = screen.getByRole("heading", { name: "Suivi des analyses" });
    expect(heading).toHaveFocus();
    // Given without moving the page.
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }]);
    focus.mockRestore();
  });

  // Someone who acts after pressing (a press, a tap, a key) has moved on, even if the focus stays on the page.
  it("lets go of the analyses' list once the person acts before the navigation lands", () => {
    searchParams = new URLSearchParams(`job=${FAILED_JOB_ID}`);
    const failure = { eventId: "event-2", outcome: "failure" as const, finishedAt: "2026-11-19T08:00:00.000Z", failureReason: null };
    const input = { response: { ...EMPTY_RESPONSE, analysisCompletions: [failure] }, listResponse: { ...EMPTY_RESPONSE, analysisCompletions: [failure] } };
    const view = renderCenter(input);
    fireEvent.click(screen.getByRole("button", { name: "Voir toutes les analyses" }));
    fireEvent.pointerDown(document.body);
    (document.activeElement as HTMLElement | null)?.blur();
    searchParams = new URLSearchParams();
    view.settle(input);
    expect(screen.getByRole("heading", { name: "Suivi des analyses" })).not.toHaveFocus();
  });

  it("says so when the job a link names is not visible", () => {
    searchParams = new URLSearchParams(`job=${FAILED_JOB_ID}`);
    renderCenter({ listResponse: EMPTY_RESPONSE });
    expect(screen.getByText("Cette analyse n’est pas visible avec votre profil, ou elle n’existe plus.")).toBeInTheDocument();
  });

  it("pages the shared ends for a reader who sees no job", () => {
    const page = (ids: string[], hasOlder: boolean): TakeoffActivityCenterResponse => ({
      ...EMPTY_RESPONSE, analysisCompletionsHasOlder: hasOlder,
      analysisCompletions: ids.map((eventId) => ({ eventId, outcome: "failure" as const,
        finishedAt: "2026-11-20T08:00:00.000Z", failureReason: "Le service d’analyse n’a pas pu terminer le métré." })),
    });
    renderCenter({ response: page(["event-1"], true), listResponse: page(["event-1"], true) });
    const shared = screen.getByRole("list", { name: "Fins d’analyse de l’affaire" });
    expect(shared).toHaveTextContent("Le service d’analyse n’a pas pu terminer le métré.");
    expect(screen.queryByRole("button", { name: "Plus récentes" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Plus anciennes" }));
    expect(routerPushMock).toHaveBeenCalledWith("/dashboard/affaires/project-1/takeoff?ends=20", { scroll: false });
    cleanup();

    searchParams = new URLSearchParams("ends=20");
    renderCenter({ response: page(["event-1"], true), listResponse: page(["event-21"], false) });
    expect(screen.getByRole("list", { name: "Fins d’analyse de l’affaire" })).toHaveTextContent("Analyse échouée");
    expect(screen.queryByRole("button", { name: "Plus anciennes" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Plus récentes" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/affaires/project-1/takeoff", { scroll: false });
  });

  it("shows every end the reader may see beside the one job they can read", () => {
    const readable = { jobId: "a1000000-0000-4000-8000-000000000009" } as TakeoffActivityCenterResponse["jobs"][number];
    const ends: TakeoffActivityCenterResponse = {
      ...EMPTY_RESPONSE, jobs: [readable], pagination: { limit: 20, offset: 0, total: 1 }, analysisCompletionsHasOlder: true,
      analysisCompletions: [{ eventId: "event-hidden", outcome: "failure", finishedAt: "2026-11-18T08:00:00.000Z",
        failureReason: "Le service d’analyse n’a pas pu terminer le métré." }],
    };
    renderCenter({ response: ends, listResponse: ends });
    expect(screen.getByText(readable.jobId)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Fins d’analyse de l’affaire" }))
      .toHaveTextContent("Le service d’analyse n’a pas pu terminer le métré.");
    expect(screen.getByRole("button", { name: "Plus anciennes" })).toBeInTheDocument();
  });

  it("keeps the affaire's ends and their pager under a job filter", () => {
    searchParams = new URLSearchParams("status=failed");
    const matching = { jobId: "a1000000-0000-4000-8000-000000000010" } as TakeoffActivityCenterResponse["jobs"][number];
    const filtered: TakeoffActivityCenterResponse = {
      ...EMPTY_RESPONSE, jobs: [matching], pagination: { limit: 20, offset: 0, total: 1 }, analysisCompletionsHasOlder: true,
      analysisCompletions: [{ eventId: "event-older", outcome: "success", finishedAt: "2026-11-17T08:00:00.000Z", failureReason: null }],
    };
    renderCenter({ response: filtered, listResponse: filtered });
    expect(screen.getByText(matching.jobId)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Fins d’analyse de l’affaire" })).toHaveTextContent("Analyse terminée");
    expect(screen.getByRole("button", { name: "Plus anciennes" })).toBeInTheDocument();
  });

  it("opens a usable non-default plan set from a deep link", () => {
    searchParams = new URLSearchParams(
      "launch=1&launchPlanSet=plan-set-2"
    );

    renderCenter({
      withPlanSet: true,
      defaultPlanSetId: null,
      secondaryPlanFileCount: 3,
    });

    expect(screen.getByRole("dialog")).toHaveTextContent("plan-set-2");
  });

  // Fix round 1, point 4: a link to a job of the latest request keeps the step on that request's plans.
  it("follows the request of the job a link names when it is the latest execution", () => {
    searchParams = new URLSearchParams(`job=${fixtureJob("c")}`);
    renderCenter({ requestActivity: fixtureActivityResponse(fixtureThreePlans(), { view: "job", currentIsLatest: true }) });
    expect(screen.getByRole("heading", { name: "Premiers plans prêts à revoir" })).toBeVisible();
    cleanup();
    // An older request named by a link leaves the step to the affaire's own latest state.
    renderCenter({ requestActivity: fixtureActivityResponse(fixtureThreePlans(), { view: "job", currentIsLatest: false }) });
    expect(screen.queryByRole("heading", { name: "Premiers plans prêts à revoir" })).toBeNull();
  });

  // One place says what to do now. The next-step card gives way only to a control on screen that goes where its action
  // goes: the reading card's « Ouvrir la revue », the same review of the same analysis. In every other state it leads.
  // Which of the two is the page's one ink button is said by colour and fill only: the browser look checks it, these
  // tests check where each leads and which the page offers.
  describe("the next step", () => {
    // A is ready in the latest request: the step is its review, the review the reading card opens.
    const requestActivity = fixtureActivityResponse(fixtureThreePlans());
    const withJobs = { ...EMPTY_RESPONSE, pagination: { limit: 20, offset: 0, total: 1 }, jobs: [{ jobId: fixtureJob("a"),
      launchRequestId: FIXTURE_REQUEST, createdAt: "2026-11-21T09:00:05.000Z" }] } as unknown as TakeoffActivityCenterResponse;
    const reviewA = takeoffReviewHref({ projectId: "project-1", jobId: fixtureJob("a"), versionId: null });
    const step = () => screen.queryByRole("heading", { name: "Premiers plans prêts à revoir" });
    // The plans' table offers each plan's review too: the step's own link is the one in its card.
    const stepLink = () => within(screen.getByRole("region", { name: "Métré de l’affaire" }))
      .getByRole("link", { name: "Revoir Plan A — niveau 1.pdf" });
    const leads = () => {
      expect(step()).toBeVisible();
      expect(stepLink()).toHaveAttribute("href", reviewA);
      expect(screen.getByRole("complementary", { name: "Repères des métrés" })).toBeInTheDocument();
      expect(overviewProps.last?.reviewLeads).toBe(false);
    };
    // The step's card says the step, and its action gives way to the reading card's « Ouvrir la revue », which leads.
    const reviewLeads = () => {
      // Named once on the page, as its card's heading; the card has no control of its own.
      expect(screen.getAllByRole("heading", { name: "Premiers plans prêts à revoir" })).toHaveLength(1);
      expect(step()).toBeVisible();
      const card = screen.getByRole("region", { name: "Métré de l’affaire" });
      expect(within(card).queryByRole("link")).toBeNull();
      expect(card).toHaveTextContent("La revue s’ouvre depuis la lecture ci-dessous.");
      expect(overviewProps.last?.reviewLeads).toBe(true);
    };

    it("says the step in its card and leaves its control to the reading card, when the step is the reading's review", () => {
      renderCenter({ requestActivity, response: withJobs, analysisOverview: true });
      expect(screen.getByText("Lecture affichée")).toBeInTheDocument();
      reviewLeads();
      // The step is announced, and the facts and the way to the plans keep their place.
      expect(screen.getAllByRole("status").some((status) => status.textContent === "Premiers plans prêts à revoir")).toBe(true);
      const facts = screen.getByRole("complementary", { name: "Repères des métrés" });
      expect(facts).toHaveTextContent("Analyses en cours0Analyses exploitables0Jeux de plans0");
      expect(within(facts).getByRole("link", { name: "Gérer les plans" })).toBeInTheDocument();
    });

    // An older request of the history's page in view (« Plus anciennes »), its plan D ready to review.
    const older = fixtureRequest([fixtureUnit("d", 1, { state: "succeeded", reviewable: true })], [fixtureActivityJob("d", { itemCount: 2 })],
      { id: "30000000-0000-4000-8000-000000000009", createdAt: "2026-11-20T09:00:00.000Z", state: "closed", outcome: "success",
        closedAt: "2026-11-20T09:05:00.000Z" });
    // And on that page, an analysis launched without a request, read before it.
    const olderStandalone = { jobId: fixtureJob("f"), createdAt: "2026-11-19T09:00:00.000Z", estimateVersionId: null,
      technicalStatusRaw: "completed", statusLabel: "Terminée" };
    const historyWithOlder = fixtureActivityResponse(fixtureThreePlans(), { view: "history", history: [older],
      standaloneHistory: { jobs: [olderStandalone], offset: 0, next: null } });

    it.each([
      ["an older request", `request:${older.id}`],
      ["an older analysis launched without a request", `job:${olderStandalone.jobId}`],
    ])("leads with the next-step card when the reading card shows %s of the history's page", (_, reading) => {
      searchParams = new URLSearchParams({ lectureAnalyse: reading });
      renderCenter({ requestActivity, historyActivity: historyWithOlder, response: withJobs, analysisOverview: true });
      leads();
    });

    it("leads with the next-step card when the reading card opens several reviews from a list", () => {
      // A and B ready: the card's « Ouvrir la revue » opens a list of their two reviews, not the step's review of A.
      const twoReady = fixtureActivityResponse(fixtureThreePlans({ bDone: true }));
      renderCenter({ requestActivity: twoReady, response: withJobs, analysisOverview: true });
      leads();
    });

    it("gives way to the reading card's review when the address names a reading no page holds", () => {
      // An address naming a reading no page holds: the card shows the newest, the step's own review.
      searchParams = new URLSearchParams("lectureAnalyse=request%3A30000000-0000-4000-8000-000000000008");
      renderCenter({ requestActivity, historyActivity: historyWithOlder, response: withJobs, analysisOverview: true });
      reviewLeads();
    });

    it("leads with the next-step card when an analysis launched without a request is newer than the request", () => {
      // The history's page holds a standalone analysis read after the request: the card shows it, newest first.
      const historyWithStandalone = fixtureActivityResponse(fixtureThreePlans(), { view: "history", standaloneHistory: {
        jobs: [{ jobId: fixtureJob("e"), createdAt: "2026-11-21T10:00:00.000Z", estimateVersionId: null, technicalStatusRaw: "completed",
          statusLabel: "Terminée" }], offset: 0, next: null } });
      renderCenter({ requestActivity, historyActivity: historyWithStandalone, response: withJobs, analysisOverview: true });
      leads();
    });

    // A job launched outside a request (no launchRequestId), read and never applied: its review is the step.
    const standalone = { ...EMPTY_RESPONSE, pagination: { limit: 20, offset: 0, total: 1 }, jobs: [{ jobId: fixtureJob("a"),
      launchRequestId: null, createdAt: "2026-11-21T09:00:05.000Z", statusRaw: "completed", technicalStatusRaw: "completed",
      neverApplied: true, itemCount: 3, planSetLabel: "Plans fictifs", estimateVersionId: null }] } as unknown as TakeoffActivityCenterResponse;

    it("leads with the next-step card when the step opens the review on the version the analysis was carried over to", () => {
      renderCenter({ response: standalone, analysisOverview: true,
        latestJobContext: { jobId: fixtureJob("a"), reviewVersionId: "version-1", failureReasonLabel: null } });
      // The card's review opens the analysis on its own version, the step on the current one: two addresses.
      expect(screen.getByRole("heading", { name: "Vérifier le métré proposé" })).toBeVisible();
      expect(screen.getByRole("link", { name: "Ouvrir la revue" })).toHaveAttribute("href",
        takeoffReviewHref({ projectId: "project-1", jobId: fixtureJob("a"), versionId: "version-1" }));
      expect(overviewProps.last?.reviewLeads).toBe(false);
    });

    it("gives the ink to the list of items while none is saved: the reading's review steps back", () => {
      renderCenter({ response: standalone, analysisOverview: true });
      expect(overviewProps.last?.reviewLeads).toBe(true);
      expect(within(screen.getByRole("region", { name: "Métré de l’affaire" })).queryByRole("link")).toBeNull();
      cleanup();
      // The list holds the step (no list saved yet): what it blocks comes after it.
      renderCenter({ response: standalone, analysisOverview: true, itemList: <ClaimTakeoffPageStep /> });
      expect(overviewProps.last?.reviewLeads).toBe(false);
      expect(screen.queryByRole("link", { name: "Ouvrir la revue" })).toBeNull();
    });

    it("keeps the next-step card and its action when the list holds the step", () => {
      renderCenter({ requestActivity, analysisOverview: false, itemList: <ClaimTakeoffPageStep /> });
      expect(step()).toBeVisible();
      expect(stepLink()).toHaveAttribute("href", reviewA);
    });

    it("leads with the next-step card before any reading", () => {
      renderCenter({ requestActivity, analysisOverview: false });
      expect(step()).toBeVisible();
      expect(stepLink()).toHaveAttribute("href", reviewA);
      cleanup();
      // The overview's empty history is shown; nothing in it is the page's primary action.
      renderCenter({ analysisOverview: true });
      expect(overviewProps.last?.reviewLeads).toBe(false);
      expect(screen.getByRole("region", { name: "Métré de l’affaire" })).toBeInTheDocument();
    });

    it.each([
      ["the list of analyses", ["summary"]],
      ["the latest execution", ["current"]],
      ["the older executions", ["history"]],
    ] as const)("beside the reading card, withholds only which control leads while %s is read, then the step in its place",
      (_, pending) => {
        vi.useFakeTimers();
        try {
          searchParams = new URLSearchParams(`lectureAnalyse=request%3A${older.id}`);
          renderCenter({ requestActivity, response: withJobs, historyActivity: historyWithOlder, analysisOverview: true,
            pending: [...pending] });
          // Which control leads depends on the read: the step's card stands with a loading line, neither the step nor its
          // announcement yet, and the reading's review does not lead meanwhile.
          expect(screen.getByRole("region", { name: "Métré de l’affaire" })).toBeVisible();
          expect(step()).toBeNull();
          expect(overviewProps.last?.reviewLeads ?? false).toBe(false);
          expect(screen.getAllByRole("status").map((status) => status.textContent)).not.toContain("Premiers plans prêts à revoir");
          // What is known shows at once: the facts and the way to the plans; where the step will stand, a quiet line.
          const facts = screen.getByRole("complementary", { name: "Repères des métrés" });
          expect(within(facts).getByRole("link", { name: "Gérer les plans" })).toBeVisible();
          expect(screen.getByText("Chargement des analyses…")).toBeVisible();
          // Taking long, it says so where it is seen, and the page's one live region announces it once.
          act(() => { vi.advanceTimersByTime(SLOW_LOADING_DELAY_MS); });
          expect(screen.getByText("Le chargement prend plus de temps que prévu…", { selector: ":not([role=status])" })).toBeVisible();
          expect(screen.getAllByRole("status").filter((status) => status.textContent === "Le chargement prend plus de temps que prévu…"))
            .toHaveLength(1);
        } finally {
          vi.useRealTimers();
        }
        cleanup();
        renderCenter({ requestActivity, response: withJobs, historyActivity: historyWithOlder, analysisOverview: true });
        leads();
        expect(screen.queryByText("Chargement des analyses…")).toBeNull();
      });

    // The settle moves nothing that was shown: the same card, the same facts and the same link keep their places, and
    // the person who had already moved to « Gérer les plans » keeps the focus, whichever control then leads.
    it.each([
      ["the reading's review leads", "review"],
      ["the step's card leads", "step"],
    ] as const)("keeps what it showed while the reads were pending, and the focus in it, when %s", (_, outcome) => {
      if (outcome === "step") searchParams = new URLSearchParams(`lectureAnalyse=request%3A${older.id}`);
      const settled = { requestActivity, response: withJobs, historyActivity: historyWithOlder, analysisOverview: true };
      const view = renderCenter({ ...settled, pending: ["history"] });
      const card = screen.getByRole("region", { name: "Métré de l’affaire" });
      const facts = screen.getByRole("complementary", { name: "Repères des métrés" });
      const plans = within(facts).getByRole("link", { name: "Gérer les plans" });
      plans.focus();
      view.settle(settled);
      expect(screen.getByRole("region", { name: "Métré de l’affaire" })).toBe(card);
      expect(screen.getByRole("complementary", { name: "Repères des métrés" })).toBe(facts);
      expect(within(facts).getByRole("link", { name: "Gérer les plans" })).toBe(plans);
      expect(plans).toHaveFocus();
      if (outcome === "review") reviewLeads();
      else leads();
    });

    // What the server sent is readable at once, and an address naming the list brings it into view and focus, while the
    // reads that decide the step are still on their way: nothing under the step waits for them.
    it("shows the list and reaches the part the address names while the step's reads are pending", () => {
      window.history.replaceState(null, "", "/dashboard/affaires/project-1/takeoff?postes=liste#postes-a-mesurer");
      const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
      try {
        renderCenter({ analysisOverview: true, pending: ["summary", "current", "history"], itemList: (
          <section id="postes-a-mesurer" tabIndex={-1} aria-label="Postes à mesurer">
            <p>Poste fictif à mesurer</p>
            <RevealOnHash targetId="postes-a-mesurer" focusId="postes-a-mesurer" />
          </section>
        ) });
        const list = screen.getByRole("region", { name: "Postes à mesurer" });
        expect(within(list).getByText("Poste fictif à mesurer")).toBeVisible();
        expect(list).toHaveFocus();
        expect(scroll.mock.contexts).toContain(list);
      } finally {
        scroll.mockRestore();
        window.history.replaceState(null, "", "/");
      }
    });

    it("keeps its own loading line without a reading card, where nothing replaces it", () => {
      renderCenter({ analysisOverview: false, pending: ["summary"] });
      expect(screen.getByRole("region", { name: "Métré de l’affaire" })).toHaveTextContent("Chargement des analyses…");
    });
  });

  describe("the tracking list beside « Analyse des plans »", () => {
    // One plan read to its end in a closed request: « Analyse des plans » already says its plan, state and date.
    const closed = fixtureActivityResponse(fixtureRequest(
      [fixtureUnit("a", 1, { state: "succeeded", reviewable: true, updatedAt: "2026-11-21T09:05:00.000Z" })],
      [fixtureActivityJob("a", { itemCount: 3 })], { state: "closed", outcome: "success", closedAt: "2026-11-21T09:05:00.000Z" }));
    const row = (overrides: Record<string, unknown> = {}) => ({ jobId: fixtureJob("a"), launchRequestId: FIXTURE_REQUEST,
      technicalStatusRaw: "completed", exceptionCount: 0, createdAt: "2026-11-21T09:00:05.000Z", ...overrides });
    const list = (jobs: Record<string, unknown>[], extra: Partial<TakeoffActivityCenterResponse> = {}) => ({ ...EMPTY_RESPONSE,
      pagination: { limit: 20, offset: 0, total: jobs.length }, jobs, ...extra }) as unknown as TakeoffActivityCenterResponse;
    const tracking = () => screen.getByRole("region", { name: "Suivi des analyses" });
    const folded = () => within(tracking()).queryByTestId("takeoff-tracking-repeat");

    it("folds the list behind a closed disclosure when it only repeats the request's plans", () => {
      renderCenter({ requestActivity: closed, response: list([row()]), analysisOverview: true });
      const disclosure = folded();
      expect(disclosure).not.toBeNull();
      const open = within(disclosure!).getByRole("button", { name: "Analyse de cette demande 1" });
      expect(open).toHaveAttribute("aria-expanded", "false");
      // The list is still there, one gesture away; the heading and the tabs stay.
      expect(within(disclosure!).getByText(fixtureJob("a"))).not.toBeVisible();
      fireEvent.click(open);
      expect(within(disclosure!).getByText(fixtureJob("a"))).toBeVisible();
      expect(within(tracking()).getByRole("tablist", { name: "Vues du suivi des analyses" })).toBeInTheDocument();
    });

    it.each([
      ["a failed analysis to relaunch", [row({ technicalStatusRaw: "failed" })], {}],
      ["an earlier attempt", [row({ previousAttempts: [{ jobId: fixtureJob("b"), createdAt: "2026-11-20T09:00:00.000Z", statusLabel: "Échec" }] })], {}],
      ["an exception", [row({ exceptionCount: 1 })], {}],
      ["an analysis of another request", [row(), row({ jobId: fixtureJob("b"), launchRequestId: null })], {}],
      ["an analysis in progress", [row()], { counters: { technicalJobs: 1, usableJobs: 0, blockingExceptionsJobs: 0 } }],
      ["older ends", [row()], { analysisCompletionsHasOlder: true }],
    ] as const)("shows the list when it says more: %s", (_, jobs, extra) => {
      renderCenter({ requestActivity: closed, response: list([...jobs], extra), analysisOverview: true });
      expect(folded()).toBeNull();
      expect(within(tracking()).getByText(fixtureJob("a"))).toBeVisible();
    });

    it("shows the list while the request is still read, and under a filter", () => {
      renderCenter({ requestActivity: fixtureActivityResponse(fixtureThreePlans()), response: list([row()]), analysisOverview: true });
      expect(folded()).toBeNull();
      cleanup();
      searchParams = new URLSearchParams("status=action_required");
      renderCenter({ requestActivity: closed, response: list([row()]), analysisOverview: true });
      expect(folded()).toBeNull();
      // Its « Filtres » says whose they are after its whole visible label: the list of items has its own on the same page.
      expect(within(tracking()).getByRole("button", { name: "Filtres (1), suivi des analyses" })).toHaveAttribute("aria-expanded");
    });
  });

  it("opens an old link that filtered on a level with its filters folded, and every analysis listed", () => {
    searchParams = new URLSearchParams("tab=jobs&level=A");
    renderCenter({ response: { ...EMPTY_RESPONSE, pagination: { limit: 20, offset: 0, total: 1 },
      jobs: [{ jobId: fixtureJob("a"), createdAt: "2026-11-21T09:00:05.000Z" }] } as unknown as TakeoffActivityCenterResponse });
    expect(screen.getByRole("button", { name: "Filtres, suivi des analyses" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(fixtureJob("a"))).toBeVisible();
  });

  // Lot 3 PR 4 stopped the list of analyses polling on its own (it was read every 20 s while a row waited); the light
  // read kept an interval of its own answer (30 s here). Now no read of the page has a timer: the affaire's takeoff
  // marker is checked instead, the light read is read again when it moved, the list when the light read's signature moved
  // (TakeoffActivityCenter.polling.test.tsx runs the real hooks).
  it("never polls a read of the page on a timer of its own, even while a row waits", () => {
    const waiting = { ...EMPTY_RESPONSE, jobs: [{ jobId: "job-1", statusRaw: "action_required", technicalStatusRaw: "failed",
      resume: { action: "wait_retry", reason: "retry_scheduled", availableAt: "2020-01-01T00:00:00.000Z" } }] } as unknown as TakeoffActivityCenterResponse;
    const lightWaiting = { view: "current", observedAt: "2026-11-21T10:00:00.000Z", live: true, signature: "a", current: null,
      history: [], historyHasOlder: false, historyOffset: 0, standalone: { running: 0, waiting: 1 }, elsewhere: { running: false, waiting: false }, currentIsLatest: false,
      inFlightJobIds: [], reused: { dossierPosition: null, dossier: false, actionKey: null, action: false } } satisfies TakeoffRequestActivityResponse;
    renderCenter({ response: waiting, requestActivity: lightWaiting });
    const intervals = (scope: string, view?: string) => useSWRMock.mock.calls
      .filter(([key]) => Array.isArray(key) && key[0] === scope && (view === undefined || key[3] === view))
      .map(([, , options]) => (options as { refreshInterval?: number }).refreshInterval ?? 0);
    // The counterexamples of the former rules: a waiting row gives neither the list nor the light read an interval.
    expect(new Set(intervals("activity-center"))).toEqual(new Set([0]));
    expect(new Set(intervals("takeoff-request-activity", "current"))).toEqual(new Set([0]));
    // The older requests are never polled.
    expect(new Set(intervals("takeoff-request-activity", "history"))).toEqual(new Set([0]));
  });
});
