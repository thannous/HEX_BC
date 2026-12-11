import { afterEach, describe, expect, it, vi } from "vitest";

import { devVersionBadgeShown, parseDevChanges } from "./dev-version-badge";

const localBuild = {
  NODE_ENV: "production", NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "1", MERGEONE_LOCAL_RUNTIME: "1",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", E2E_ARMY: "", CI: "", VERCEL: "", NEXT_PUBLIC_VERCEL_ENV: "",
};

function shownWith(environment: Record<string, string>) {
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  return devVersionBadgeShown();
}

describe("the development version badge", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("shows in MergeOne local, never in a TesterArmy campaign nor in the hosted application", () => {
    expect(shownWith({ NODE_ENV: "development", E2E_ARMY: "" })).toBe(true);
    expect(shownWith({ NODE_ENV: "development", E2E_ARMY: "1" })).toBe(false);
    vi.unstubAllEnvs();
    expect(shownWith(localBuild)).toBe(true);
    expect(shownWith({ ...localBuild, E2E_ARMY: "1" })).toBe(false);
    expect(shownWith({ ...localBuild, VERCEL: "1" })).toBe(false);
    expect(shownWith({ ...localBuild, VERCEL: "", MERGEONE_LOCAL_RUNTIME: "" })).toBe(false);
  });

  it("reads each commit of the log, a subject keeping its tabs", () => {
    const log = "5184fdf\t2026-12-09T22:10:00+01:00\tMétré : envoyer\tau devis (#1212)\n\nbad line";
    expect(parseDevChanges(log)).toEqual([
      { commit: "5184fdf", committedAt: "2026-12-09T22:10:00+01:00", subject: "Métré : envoyer\tau devis (#1212)" },
    ]);
  });
});
