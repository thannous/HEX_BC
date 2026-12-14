import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APP_SWR_CONFIG } from "@/app/providers";
import type { TakeoffRequestActivityResponse } from "@/lib/takeoff/request-activity-contracts";
import {
  fixtureActivityJob, fixtureActivityResponse, fixtureJob, fixtureRequest, fixtureThreePlans, fixtureUnit,
} from "@/lib/takeoff/request-activity.test-fixtures";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import type { TakeoffActivityCenterResponse } from "@/lib/takeoff/types";

// A change of view, as a member makes it from a link that named an older request (the end-of-analysis notice): the real
// SWR reads, the real reading card; only the transports and the page's neighbours are replaced. Fictional requests.
const fetchTakeoffActivityCenter = vi.hoisted(() => vi.fn());
const fetchTakeoffRequestActivity = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/activity-client", () => ({ fetchTakeoffActivityCenter }));
vi.mock("@/lib/takeoff/client", () => ({
  isTakeoffApiError: () => false, cancelTakeoffJob: vi.fn(), resubmitTakeoffJob: vi.fn(),
}));
vi.mock("@/lib/takeoff/request-activity-client", () => ({ fetchTakeoffRequestActivity }));
vi.mock("@/lib/takeoff/client-http", async (importActual) => ({
  ...await importActual<typeof import("@/lib/takeoff/client-http")>(),
  // The reading's settings: a method and an engine, no review yet.
  callTakeoffApi: vi.fn(async () => ({ methods: [], models: [], engines: ["Moteur fictif"], review: null, reviewUnavailable: false, list: null })),
}));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ assumeTakeoffLaunchRequestAction: vi.fn(),
  readTakeoffPaymentOptionsAction: vi.fn(async () => undefined) }));
const page = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/affaires/project-1/takeoff",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(page.search),
}));
vi.mock("@/components/affaires/LaunchMetreDialog", () => ({ LaunchMetreDialog: () => null }));
vi.mock("./TakeoffExceptionsTab", () => ({ default: () => null }));
vi.mock("./TakeoffApplicationHistoryTab", () => ({ default: () => null }));
vi.mock("./item-table/TakeoffItemTable", () => ({ TakeoffItemTable: () => null }));

import TakeoffActivityCenter from "./TakeoffActivityCenter";

// The older request a link names: plan D read, closed. The latest: plan A ready to review while B and C are read.
const OLDER = fixtureRequest([fixtureUnit("d", 1, { state: "succeeded", reviewable: true })], [fixtureActivityJob("d", { itemCount: 2 })],
  { id: "30000000-0000-4000-8000-000000000009", createdAt: "2026-11-20T09:00:00.000Z", state: "closed", outcome: "success",
    closedAt: "2026-11-20T09:05:00.000Z" });
const LATEST = fixtureThreePlans();
const reviewOf = (letter: string) => takeoffReviewHref({ projectId: "project-1", jobId: fixtureJob(letter), versionId: null });
const SUMMARY: TakeoffActivityCenterResponse = {
  counters: { technicalJobs: 1, usableJobs: 1, blockingExceptionsJobs: 0 }, analysisCompletions: [], analysisCompletionsHasOlder: false,
  pagination: { limit: 20, offset: 0, total: 1 },
  jobs: [{ jobId: fixtureJob("a"), launchRequestId: LATEST.id, createdAt: "2026-11-21T09:00:05.000Z" }],
} as unknown as TakeoffActivityCenterResponse;

/** The latest view's read, held until the test answers it or makes it fail. */
let latest: { resolve: (answer: TakeoffRequestActivityResponse) => void; reject: (error: unknown) => void };

beforeEach(() => {
  page.search = `request=${OLDER.id}`;
  fetchTakeoffActivityCenter.mockImplementation(async () => SUMMARY);
  fetchTakeoffRequestActivity.mockImplementation((_project: string, query: { view: string }) => {
    if (query.view === "request") return Promise.resolve(fixtureActivityResponse(OLDER, { view: "request", currentIsLatest: false }));
    if (query.view === "history") return Promise.resolve(fixtureActivityResponse(null, { view: "history", history: [OLDER] }));
    return new Promise((resolve, reject) => { latest = { resolve, reject }; });
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const view = () => (
  <SWRConfig value={{ ...APP_SWR_CONFIG, provider: () => new Map(), shouldRetryOnError: false }}>
    <TakeoffActivityCenter projectId="project-1" viewerKey="tenant-1:member-1" versions={[]} planSets={[]} launchContext={null}
      analysisOverview={{ canManageTemplate: false }} />
  </SWRConfig>
);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const stepCard = () => screen.getByRole("region", { name: "Métré de l’affaire" });
const reading = () => screen.getByRole("region", { name: /^(Lecture|Chargement de la lecture)/ });

/** From the older request a link named, « Voir la dernière analyse de l’affaire »: the latest view's read held. */
async function showLatest() {
  const rendered = render(view());
  await settle();
  expect(screen.getByRole("heading", { name: "Lecture du 20 novembre" })).toBeInTheDocument();
  const button = screen.getAllByRole("button", { name: "Voir la dernière analyse de l’affaire" })[0];
  button.focus();
  fireEvent.click(button);
  page.search = "";
  rendered.rerender(view());
  await settle();
  return rendered;
}

describe("TakeoffActivityCenter, a change of view", () => {
  it("keeps the older reading in place while the latest is read, busy and never the step, then leads to the latest", async () => {
    const rendered = await showLatest();
    // The older request is still shown, as what it is: busy, its review not offered as what to do now.
    expect(reading()).toHaveAttribute("aria-busy", "true");
    expect(within(reading()).getByText("Lecture du 20 novembre")).toBeInTheDocument();
    expect(within(stepCard()).queryByRole("link")).toBeNull();
    expect(stepCard()).toHaveTextContent("Chargement des analyses…");
    // Its own controls stay where they were, inert: nothing of the older request is offered meanwhile.
    for (const link of screen.getAllByRole("link", { name: /^Revoir/ })) expect(link.closest("[inert]")).not.toBeNull();
    // The keyboard is on the heading of what the member asked to open, which says it is being read: never the kept
    // reading's title as the destination.
    const heading = screen.getByRole("heading", { name: "Chargement de la lecture…" });
    expect(heading).toHaveFocus();
    expect(screen.queryByRole("heading", { name: "Lecture du 20 novembre" })).toBeNull();

    await act(async () => { latest.resolve(fixtureActivityResponse(LATEST)); });
    await settle();
    rendered.rerender(view());
    // The latest answered: the step and its one control name the latest request's plan A, and the reading card says it.
    expect(reading()).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("heading", { name: "Lecture du 21 novembre" })).toBe(heading);
    expect(heading).toHaveFocus();
    // Its arrival is said, once, politely.
    expect(screen.getAllByRole("status").filter((status) => status.textContent === "Lecture du 21 novembre affichée.")).toHaveLength(1);
    expect(screen.getAllByRole("heading", { name: "Premiers plans prêts à revoir" })).toHaveLength(1);
    expect(within(reading()).getByRole("link", { name: /^Ouvrir la revue/ })).toHaveAttribute("href", reviewOf("a"));
    expect(screen.queryByRole("link", { name: (_, element) => element.getAttribute("href") === reviewOf("d") })).toBeNull();
  });

  it("says the latest view's read failed and stops presenting the older request as the current one", async () => {
    await showLatest();
    const heading = screen.getByRole("heading", { name: "Chargement de la lecture…" });
    await act(async () => { latest.reject(new Error("Réseau coupé")); });
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Impossible de lire les analyses de l’affaire.");
    // The linked request's panel is gone; the older request is only what the history lists, no longer busy, never the step.
    expect(screen.queryByRole("heading", { name: "Analyse demandée" })).toBeNull();
    expect(reading()).not.toHaveAttribute("aria-busy");
    expect(within(stepCard()).queryByRole("link", { name: (_, element) => element.getAttribute("href") === reviewOf("d") })).toBeNull();
    // The keyboard is still on the reading's heading, which stayed in place and now names what the history holds.
    expect(heading).toHaveFocus();
    expect(heading).toHaveAccessibleName("Lecture du 20 novembre");
  });

  // From the latest view: the latest read fails first, then a page of the older ones answers. The failure is said once,
  // by the same alert across the panel's change of branch.
  it("says a failed read once, in one alert that stays when the history answers", async () => {
    page.search = "";
    let history: { resolve: (answer: TakeoffRequestActivityResponse) => void } | undefined;
    fetchTakeoffRequestActivity.mockImplementation((_project: string, query: { view: string }) => query.view === "history"
      ? new Promise((resolve) => { history = { resolve }; }) : Promise.reject(new Error("Réseau coupé")));
    const rendered = render(view());
    await settle();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Impossible de lire les analyses de l’affaire.");
    await act(async () => { history!.resolve(fixtureActivityResponse(null, { view: "history", history: [OLDER] })); });
    await settle();
    rendered.rerender(view());
    expect(screen.getAllByRole("alert")).toEqual([alert]);
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  // A page of the older executions that cannot be read: said, with its retry, and no « Aucune analyse enregistrée. ».
  it("says a failed history read and never that the affaire has no analysis", async () => {
    page.search = "";
    fetchTakeoffRequestActivity.mockImplementation((_project: string, query: { view: string }) => query.view === "history"
      ? Promise.reject(new Error("Réseau coupé")) : Promise.resolve(fixtureActivityResponse(null)));
    render(view());
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Impossible de lire les analyses de l’affaire.");
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    expect(screen.queryByText("Aucune analyse enregistrée.")).toBeNull();
  });
});
