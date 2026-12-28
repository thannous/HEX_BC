import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { createAnalysisProgressSupabaseFake } from "@/test/analysis-progress-supabase-fake";

import { AnalysisProgressIndicator } from "./AnalysisProgressIndicator";

// What one visible tab of the dashboard costs the shared database: the indicator polls the real route handler,
// whose Supabase client records each PostgREST request. Authentication is out of scope (it is mocked), as in the
// acceptance budget. Fictional identifiers only.
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TENANT = uuid(1), USER = uuid(2), PROJECT = uuid(3);
const T0 = new Date("2026-11-30T09:00:00.000Z");
const SECOND = 1_000, MINUTE = 60 * SECOND;

const { supabase, state } = createAnalysisProgressSupabaseFake({ projectId: PROJECT, viewer: () => ({ tenantId: TENANT, owner: USER }) });
const notifications = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => notifications }));
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: async () => ({ supabase, tenantId: TENANT, userId: USER, tenantRole: "engineer", isTenantAdmin: false, membership: null }),
}));
vi.mock("./AnalysisProgressPopover", () => ({ default: () => null }));
const { GET } = await import("@/app/api/affaires/analysis-progress/route");

/** The PostgREST requests each poll of the tab cost, in order. */
let costs: number[] = [];

beforeEach(() => {
  vi.stubEnv("TAKEOFF_MODULE_FORCE_ENABLED", "");
  vi.stubEnv("TAKEOFF_MODULE_ENABLED_BY_DEFAULT", "");
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  state.reset();
  notifications.info.mockClear();
  costs = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const before = state.sent.length;
    const response = await GET(new Request(new URL(String(input), "http://localhost"), init));
    costs.push(state.sent.length - before);
    return response;
  });
});

afterEach(() => {
  // Every read carried the tenant, the owner scope, the deletion and archive filters and the date windows.
  expect(state.violations).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("costs an idle visible tab under 2 PostgREST requests per minute, safety reads included", async () => {
  const view = render(<AnalysisProgressIndicator tenantId={TENANT} userId={USER} />);
  await act(() => vi.advanceTimersByTimeAsync(30 * MINUTE));
  const firstHalf = costs.reduce((total, cost) => total + cost, 0);
  const polls = costs.length;
  await act(() => vi.advanceTimersByTimeAsync(30 * MINUTE));
  const secondHalf = costs.reduce((total, cost) => total + cost, 0) - firstHalf;
  view.unmount();
  // 17 polls in each half hour: one full read and 16 unchanged polls of one request each; then a safety read.
  expect(polls).toBe(17);
  expect(costs.filter((cost) => cost > 1)).toHaveLength(2);
  expect(firstHalf).toBeLessThanOrEqual(2 * 30);
  expect(secondHalf).toBeLessThanOrEqual(2 * 30);
  expect(costs[0]).toBe(8);
  expect(firstHalf).toBe(8 + 16);
});

it("costs one PostgREST request per unchanged poll while a piece is read, and reads a change within 5 s", async () => {
  const updatedAt = T0.toISOString();
  state.documents.live = [{ id: uuid(4), classification_status: "processing", classified_at: null, updated_at: updatedAt,
    created_at: updatedAt, issues: [], created_by: USER, proposal_at: null, project: { id: PROJECT, name: "Affaire fictive" } }];
  state.markerRow.documentLive = state.documents.live;
  const view = render(<AnalysisProgressIndicator tenantId={TENANT} userId={USER} />);
  await act(() => vi.advanceTimersByTimeAsync(5 * MINUTE - SECOND));
  expect(costs).toHaveLength(60);
  expect(costs.slice(1).every((cost) => cost === 1)).toBe(true);

  // The piece is classified: the next poll, at most 5 s later, reads the payload again.
  const classified = { ...state.documents.live[0], classification_status: "classified", classified_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  state.documents.live = [];
  state.documents.ended = [classified];
  state.markerRow.documentLive = [];
  state.markerRow.documentEnd = [classified];
  await act(() => vi.advanceTimersByTimeAsync(5 * SECOND));
  view.unmount();
  expect(costs.at(-1)).toBeGreaterThan(1);
});

it("actualise une synthèse en attente puis annonce le brief une seule fois indépendamment des pièces", async () => {
  const project = { id: PROJECT, name: "Affaire fictive" };
  const time = T0.toISOString();
  const row = { id: uuid(8), status: "launch_queued", updated_at: time, created_by: USER, completed_at: null, project };
  state.markerRow.briefLive = [row];
  const view = render(<AnalysisProgressIndicator tenantId={TENANT} userId={USER} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  state.markerRow.briefLive = [{ ...row, status: "launch_processing", processing_lease_expires_at: new Date(+T0 + MINUTE).toISOString() }];
  await act(() => vi.advanceTimersByTimeAsync(5 * SECOND));
  expect(costs).toHaveLength(2);
  expect(notifications.info).not.toHaveBeenCalled();
  state.documents.live = [{ id: uuid(7), classification_status: "processing", created_at: time, updated_at: time, issues: [], project }];
  state.markerRow.documentLive = state.documents.live;
  state.markerRow.briefLive = [];
  state.markerRow.briefEnd = [{ ...row, status: "ready", completed_at: time,
    project: { ...project, latest: [{ id: row.id }], draft: { upload_id: row.id, status: "a_confirmer" } } }];
  await act(() => vi.advanceTimersByTimeAsync(10 * SECOND));
  expect(notifications.info).toHaveBeenCalledExactlyOnceWith({
    title: "Brief prêt à relire", description: project.name,
    action: { label: "Voir le brief", href: `/dashboard/affaires/${PROJECT}?view=dossier#brief` },
  });
  view.unmount();
});

it("announces a new result once, including a late completion of a dossier already in progress", async () => {
  const project = { id: PROJECT, name: "Affaire fictive" };
  const completedAt = new Date(T0.getTime() - SECOND).toISOString();
  const existing = { id: uuid(4), classification_status: "classified", classified_at: completedAt, updated_at: completedAt,
    created_at: completedAt, issues: [], created_by: USER, proposal_at: null, project };
  const reading = { ...existing, id: uuid(5), classification_status: "processing", classified_at: null };
  state.documents.live = [reading];
  state.documents.ended = [existing];
  state.markerRow.documentLive = state.documents.live;
  state.markerRow.documentEnd = state.documents.ended;

  const view = render(<AnalysisProgressIndicator tenantId={TENANT} userId={USER} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(notifications.info).not.toHaveBeenCalled();

  state.documents.live = [];
  state.documents.ended = [existing, { ...reading, classification_status: "classified", classified_at: completedAt }];
  state.markerRow.documentLive = state.documents.live;
  state.markerRow.documentEnd = state.documents.ended;
  await act(() => vi.advanceTimersByTimeAsync(5 * SECOND));
  expect(notifications.info).toHaveBeenCalledExactlyOnceWith({
    title: "2 pièces classées", description: project.name,
    action: { label: "Voir le suivi", href: `/dashboard/affaires/${PROJECT}?view=dossier` },
  });

  await act(async () => {
    wakeAnalysisProgress();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(notifications.info).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("reads another member's change at the next idle read, without focus or gesture", async () => {
  const view = render(<AnalysisProgressIndicator tenantId={TENANT} userId={USER} />);
  await act(() => vi.advanceTimersByTimeAsync(MINUTE));
  expect(costs).toEqual([8]);
  // Another member queues a piece: nothing in this tab tells the indicator.
  const queued = { id: uuid(5), classification_status: "queued", classified_at: null, updated_at: new Date().toISOString(),
    created_at: new Date().toISOString(), issues: [], created_by: uuid(9), proposal_at: null, project: { id: PROJECT, name: "Affaire fictive" } };
  state.documents.live = [queued];
  state.markerRow.documentLive = [queued];
  await act(() => vi.advanceTimersByTimeAsync(110 * SECOND - MINUTE - SECOND));
  expect(costs).toEqual([8]);
  await act(() => vi.advanceTimersByTimeAsync(SECOND));
  view.unmount();
  // The 110 s read finds the marker changed and reads the payload again.
  expect(costs).toEqual([8, 8]);
});

it("does not poll a hidden tab", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const view = render(<AnalysisProgressIndicator tenantId={TENANT} userId={USER} />);
  await act(() => vi.advanceTimersByTimeAsync(60 * MINUTE));
  expect(costs).toHaveLength(0);
  visibility.mockReturnValue("visible");
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
  view.unmount();
  expect(costs).toHaveLength(1);
});
