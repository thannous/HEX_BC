import { describe, expect, it } from "vitest";

import type { AffaireTakeoffZoneData, AffaireTakeoffZoneInput, AffaireTakeoffZoneJob } from "@/lib/takeoff/affaire-takeoff-zone";
import { affaireEstimateSectionHasInk } from "./affaire-hub-ink";

// A fictional affaire whose plans were analysed once.
const projectId = "11111111-1111-4111-8111-111111111111";
const done: AffaireTakeoffZoneJob = {
  id: "22222222-2222-4222-8222-222222222222", name: "Plans fictifs RDC.pdf", status: "completed", statusLabel: "Analyse terminée",
  failure: null, reviewHref: `/dashboard/affaires/${projectId}/takeoff/22222222-2222-4222-8222-222222222222/review`,
  createdAt: "2026-11-21T08:00:00.000Z", finishedAt: "2026-11-21T08:20:00.000Z",
};
const data = (overrides: Partial<AffaireTakeoffZoneData> = {}): AffaireTakeoffZoneData => ({
  active: true, canOperate: true, confirmedWithoutRequest: false, request: null, dossierChangedSinceAnalysis: null,
  latestJob: null, latestReview: null, latestEnd: null, unrequestedRunning: false,
  viewer: { tenantId: "44444444-4444-4444-8444-444444444444", userId: "55555555-5555-4555-8555-555555555555" }, ...overrides,
});
const zone = (overrides: Partial<AffaireTakeoffZoneData> = {}): AffaireTakeoffZoneInput => ({
  projectId, data: data(overrides), dossier: "confirmed", planFileCount: 1, canOperate: true,
});

describe("the one ink of the Chiffrage section", () => {
  it("is the métré zone's review when the zone offers one: the version bar steps back", () => {
    expect(affaireEstimateSectionHasInk({ zone: zone({ latestJob: done, latestReview: done }), versionsCount: 1, timelineShown: true })).toBe(true);
  });

  it("stays the version bar's when the zone offers no step, or is not shown", () => {
    expect(affaireEstimateSectionHasInk({ zone: zone(), versionsCount: 1, timelineShown: true })).toBe(false);
    expect(affaireEstimateSectionHasInk({ zone: null, versionsCount: 2, timelineShown: true })).toBe(false);
  });

  it("is the version history's start before any version, once that history is shown", () => {
    expect(affaireEstimateSectionHasInk({ zone: null, versionsCount: 0, timelineShown: true })).toBe(true);
    expect(affaireEstimateSectionHasInk({ zone: null, versionsCount: 0, timelineShown: false })).toBe(false);
  });
});
