import { describe, expect, it } from "vitest";

import { isPlanViewerRoute } from "./dashboard-navigation-mode";

const AFFAIRE = "/dashboard/affaires/0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b";
const JOB = "4f1b5a6c-0e95-4bc2-9d3e-6a5b8c9d0e1f";

describe("the affaire's plan viewer", () => {
  it("is the takeoff page and the review workspaces under it", () => {
    for (const address of [`${AFFAIRE}/takeoff`, `${AFFAIRE}/takeoff/${JOB}/review`, `${AFFAIRE}/takeoff/${JOB}/review/targeted`]) {
      expect(isPlanViewerRoute(address), address).toBe(true);
    }
  });

  it("is none of the affaire's other pages, where the sidebar or the row lists its sections", () => {
    for (const address of [AFFAIRE, `${AFFAIRE}/plans`, `${AFFAIRE}/prices`, `${AFFAIRE}/demandes-materiel`]) {
      expect(isPlanViewerRoute(address), address).toBe(false);
    }
  });
});
