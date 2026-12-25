import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";

// Whether the targeted review offers « Contrôle du dessin ». Ways it could mislead: a company that only has the card of a sheet is
// shown the check, or the review does not open because its switch could not be read.

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(() => { throw new Error("NOT_FOUND"); }) }));
vi.mock("@/lib/auth/server", () => ({ getUserContext: async () => ({ tenantId: "tenant", profile: { id: "member" } }) }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: async () => true }));
vi.mock("@/lib/takeoff/version-access-server", () => ({ resolveTakeoffReviewScope: async () => ({ versionId: null, canEdit: true }) }));
vi.mock("@/lib/takeoff/sheet-look/access-server", () => ({ offersSheetLook: vi.fn() }));
vi.mock("@/components/takeoff/review/TakeoffTargetedReview", () => ({ TakeoffTargetedReview: () => null }));

import { offersSheetLook } from "@/lib/takeoff/sheet-look/access-server";
import AffaireTakeoffTargetedReviewPage from "./page";

const PROJECT = "11111111-1111-4111-8111-111111111111", JOB = "22222222-2222-4222-8222-222222222222";
const offered = async () => ((await AffaireTakeoffTargetedReviewPage({ params: Promise.resolve({ projectId: PROJECT, jobId: JOB }), searchParams: Promise.resolve({}) })) as ReactElement<{ drawingCheck: boolean }>).props.drawingCheck;
beforeEach(() => { vi.mocked(offersSheetLook).mockReset(); });

it("offers the check by its own switch, not the card's", async () => {
  vi.mocked(offersSheetLook).mockImplementation(async (_, kind) => kind === "check");
  expect(await offered()).toBe(true);
  vi.mocked(offersSheetLook).mockImplementation(async (_, kind) => kind === "card");
  expect(await offered()).toBe(false);
});

it("opens without the check when nothing says whether it is offered", async () => {
  vi.mocked(offersSheetLook).mockRejectedValue(new Error("offline"));
  expect(await offered()).toBe(false);
});
