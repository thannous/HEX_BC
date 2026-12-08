import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { prepareAssistantPageTools, resolveAssistantPageScope } from "@/lib/assistant/page-tools";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readRoomOutlineSheetForContext, runRoomOutlineCommand } from "@/lib/takeoff/room-outline-server";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: vi.fn(), assertTakeoffEnabled: vi.fn() }));
vi.mock("@/lib/takeoff/room-outline-server", () => ({
  readRoomOutlineSheetForContext: vi.fn(),
  runRoomOutlineCommand: vi.fn(),
}));

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const AFFAIRE = "33333333-3333-4333-8333-333333333333";
const JOB = "44444444-4444-4444-8444-444444444444";
const OTHER_JOB = "55555555-5555-4555-8555-555555555555";
const PAGE = "66666666-6666-4666-8666-666666666666";
const OTHER_PAGE = "77777777-7777-4777-8777-777777777777";
const EXISTING_SURFACE = "88888888-8888-4888-8888-888888888888";

const member = { userId: USER, tenantId: TENANT, tenantRole: "engineer" as const, supabase: {} as never };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAuthenticatedContext).mockResolvedValue(member as never);
  vi.mocked(isTakeoffEnabled).mockResolvedValue(true);
  vi.mocked(readRoomOutlineSheetForContext).mockResolvedValue({
    job_id: JOB,
    feuille: PAGE,
    plan: "A9.1-fictif.pdf",
    page: 1,
    revision: "B",
    largeur_m: 20,
    hauteur_m: 15,
    echelle: "1/100",
    surfaces: [{ id: EXISTING_SURFACE, designation: "Bureau 101", surface_m2: 12, bounds_m: [0, 0, 4, 3] }],
    surfaces_total: 1,
  });
  vi.mocked(runRoomOutlineCommand).mockResolvedValue({
    action: "propose",
    outline: [[4, 0], [9, 0], [9, 4], [4, 4]],
    area_m2: 20,
    overlaps: [],
    overlap_m2: 0,
  });
});

describe("integrated assistant room outline tools", () => {
  it("scopes roomOutlineSheet only to matching takeoff screens", () => {
    const onTakeoff = resolveAssistantPageScope(
      { kind: "project", projectId: AFFAIRE, screen: { screen: "takeoff_review" } },
      { page: "takeoff", roomOutlineSheet: { jobId: JOB, pageId: PAGE } },
      member,
    );
    expect(onTakeoff.roomOutlineSheet).toEqual({ jobId: JOB, pageId: PAGE });

    const onMatchingJobReview = resolveAssistantPageScope(
      { kind: "project", projectId: AFFAIRE, screen: { screen: "takeoff_review", jobId: JOB } },
      { page: "takeoff_review", roomOutlineSheet: { jobId: JOB, pageId: PAGE } },
      member,
    );
    expect(onMatchingJobReview.roomOutlineSheet).toEqual({ jobId: JOB, pageId: PAGE });

    const onMismatchedJobReview = resolveAssistantPageScope(
      { kind: "project", projectId: AFFAIRE, screen: { screen: "takeoff_review", jobId: OTHER_JOB } },
      { page: "takeoff_review", roomOutlineSheet: { jobId: JOB, pageId: PAGE } },
      member,
    );
    expect(onMismatchedJobReview.roomOutlineSheet).toBeUndefined();

    const onEstimate = resolveAssistantPageScope(
      { kind: "project", projectId: AFFAIRE, screen: { screen: "estimate_editor", versionId: OTHER_JOB } },
      { page: "estimate", roomOutlineSheet: { jobId: JOB, pageId: PAGE } },
      member,
    );
    expect(onEstimate.roomOutlineSheet).toBeUndefined();
  });

  it("exposes lire_feuille_pieces and proposer_contour_piece and publishes a single draft workflow without saving", async () => {
    const publish = vi.fn();
    const { tools, instructions } = await prepareAssistantPageTools(
      { roomOutlineSheet: { jobId: JOB, pageId: PAGE } },
      { member, projectId: AFFAIRE, question: "Propose le bureau 102 en LVT-1", today: "2026-12-07", output: "text", publish },
    );

    expect(tools.map((tool) => tool.name)).toEqual(["lire_feuille_pieces", "proposer_contour_piece"]);
    expect(instructions).toContain("Valider la pièce");

    const readTool = tools.find((tool) => tool.name === "lire_feuille_pieces")!;
    const sheet = await readTool.run({}, new AbortController().signal);
    expect(sheet).toMatchObject({ feuille: PAGE, echelle: "1/100", brouillon_en_cours: false });

    const proposeTool = tools.find((tool) => tool.name === "proposer_contour_piece")!;
    const proposed = await proposeTool.run(
      { feuille: PAGE, designation: "Bureau 102", finition: "LVT-1", point_m: [6, 2] },
      new AbortController().signal,
    );
    expect(proposed).toMatchObject({
      feuille: PAGE,
      designation: "Bureau 102",
      finition: "LVT-1",
      surface_proposee_m2: 20,
      etat: "brouillon_a_valider",
    });
    expect(runRoomOutlineCommand).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, userId: USER }),
      JOB,
      { action: "propose", page_id: PAGE, point: [6, 2] },
      AFFAIRE,
    );
    expect(publish).toHaveBeenCalledOnce();
    expect(publish.mock.calls[0]![0].workflow).toMatchObject({
      kind: "room_outline_proposal",
      jobId: JOB,
      pageId: PAGE,
      designation: "Bureau 102",
      finishTag: "LVT-1",
      areaM2: 20,
    });

    // Second proposal in the same turn does not overwrite the draft on screen.
    const second = await proposeTool.run(
      { feuille: PAGE, designation: "Bureau 103", point_m: [10, 2] },
      new AbortController().signal,
    );
    expect(second).toMatchObject({ message: expect.stringContaining("déjà ouverte") });
    expect(publish).toHaveBeenCalledOnce();
  });

  it("refuses mismatched sheet ids or proposing when a draft is already open", async () => {
    const publish = vi.fn();
    const { tools } = await prepareAssistantPageTools(
      { roomOutlineSheet: { jobId: JOB, pageId: PAGE, hasDraft: true } },
      { member, projectId: AFFAIRE, question: "Propose un contour", today: "2026-12-07", output: "text", publish },
    );
    const proposeTool = tools.find((tool) => tool.name === "proposer_contour_piece")!;
    await expect(
      proposeTool.run({ feuille: PAGE, designation: "Bureau 102", point_m: [6, 2] }, new AbortController().signal),
    ).rejects.toThrow(/déjà ouvert/i);

    const fresh = await prepareAssistantPageTools(
      { roomOutlineSheet: { jobId: JOB, pageId: PAGE } },
      { member, projectId: AFFAIRE, question: "Propose un contour", today: "2026-12-07", output: "text", publish },
    );
    await expect(
      fresh.tools
        .find((tool) => tool.name === "proposer_contour_piece")!
        .run({ feuille: OTHER_PAGE, designation: "Bureau 102", point_m: [6, 2] }, new AbortController().signal),
    ).rejects.toThrow(/feuille affichée/i);
    expect(publish).not.toHaveBeenCalled();
  });
});
