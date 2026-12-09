import { describe, expect, it } from "vitest";

import { devVersionBadgeShown, parseDevChanges } from "./dev-version-badge";

describe("the development version badge", () => {
  it("shows on a development server only, never in a TesterArmy campaign", () => {
    expect(devVersionBadgeShown({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe(true);
    expect(devVersionBadgeShown({ NODE_ENV: "development", E2E_ARMY: "1" } as NodeJS.ProcessEnv)).toBe(false);
    expect(devVersionBadgeShown({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(false);
  });

  it("reads each commit of the log, a subject keeping its tabs", () => {
    const log = "5184fdf\t2026-12-09T22:10:00+01:00\tMétré : envoyer\tau devis (#1212)\n\nbad line";
    expect(parseDevChanges(log)).toEqual([
      { commit: "5184fdf", committedAt: "2026-12-09T22:10:00+01:00", subject: "Métré : envoyer\tau devis (#1212)" },
    ]);
  });
});
