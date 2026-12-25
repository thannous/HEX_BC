import { beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ headers: vi.fn(), context: vi.fn(), offered: vi.fn(), access: vi.fn(), preparation: vi.fn() }));
vi.mock("next/headers", () => ({ headers: server.headers }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: server.context }));
vi.mock("@/lib/takeoff/sheet-look/offered-server", () => ({ sheetLookOpen: server.offered }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: server.access }));
vi.mock("@/lib/takeoff/preparation-profiles-server", () => ({ loadTakeoffPreparationProfiles: async () => [], saveTakeoffPreparationProfile: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-server", () => ({
  loadTakeoffPreparation: server.preparation, getTakeoffPageTriageAvailability: async () => null, loadTakeoffExecutionPreview: async () => null,
}));

import { loadTakeoffPreparationPanelAction } from "./takeoff-preparation";

const PROJECT = "44444444-4444-4444-8444-444444444444", MEMBER = "55555555-5555-4555-8555-555555555555";
const access = (tenantRole: string, project = {}) => ({ context: { tenantRole, userId: MEMBER }, project: { is_archived: false, user_id: MEMBER, ...project } });

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  server.headers.mockReset().mockResolvedValue(new Headers({ host: "localhost:3000" }));
  server.context.mockReset().mockResolvedValue({ tenantId: "tenant" });
  server.offered.mockReset().mockResolvedValue(true);
  server.access.mockReset().mockResolvedValue(access("engineer"));
  server.preparation.mockReset().mockResolvedValue({ revision: 1 });
});

describe("whether the AI card of a sheet is offered before the launch", () => {
  it("is on the member's own machine, for a company that has it", async () => {
    expect((await loadTakeoffPreparationPanelAction(PROJECT)).sheetCard).toBe(true);
    expect(server.offered).toHaveBeenCalledExactlyOnceWith("tenant", "card");
    expect(server.access).toHaveBeenCalledExactlyOnceWith(PROJECT, "read");
  });

  it.each([
    ["the switch is closed", 2, () => server.offered.mockResolvedValue(false)],
    ["the installation is hosted", 0, () => { vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("VERCEL", "1"); }],
    ["the page comes from another address", 0, () => server.headers.mockResolvedValue(new Headers({ host: "mergeone.example" }))],
    ["the switch cannot be read", 2, () => server.offered.mockRejectedValue(new Error("offline"))],
    ["the session cannot be read", 1, () => server.context.mockRejectedValue(new Error("offline"))],
    ["the affaire cannot be read", 3, () => server.access.mockRejectedValue(new Error("offline"))],
    ["the member may not launch in this affaire", 3, () => server.access.mockResolvedValue(access("engineer", { user_id: "another" }))],
    ["the affaire is archived", 3, () => server.access.mockResolvedValue(access("admin", { is_archived: true }))],
  ])("is not when %s, and the preparation opens all the same", async (_why, reads, change) => {
    change();
    expect(await loadTakeoffPreparationPanelAction(PROJECT)).toMatchObject({ sheetCard: false, preparation: { ok: true, data: { revision: 1 } } });
    // Who asks, then the switch, then the affaire: nothing is read past the first no.
    expect([server.context, server.offered, server.access].filter((read) => read.mock.calls.length)).toHaveLength(reads);
  });
});
