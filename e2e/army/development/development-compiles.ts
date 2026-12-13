import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";

const takeoff = "/api/affaires/00000000-0000-4000-8000-000000000001/takeoff";

/**
 * The API routes a page of the development journeys reads as soon as it mounts, compiled before the journey opens it.
 *
 * The owned development phase uses Turbopack. Compile the first reads separately from the UI assertions
 * with either compiler. Even unrelated routes could hold a navigation on the previous server. While webpack
 * compiles, Next marks every entry it rebuilds as building and holds any request for one of them until the compile
 * ends (`ensurePage`, next/dist/server/dev/on-demand-entry-handler.js): a page's own navigations wait as well. A read a
 * page starts on mount, cold, thus holds the journey's next navigation behind its compile. On the hub, the plans card
 * reads the takeoff marker on mount, and its first compile (8 to 16 s in CI) held the register's filter navigation of
 * team-a-hub (« Mise à jour des filtres… » for 10 to 12 s in green runs, past the assertion's 15 s in red ones, runs
 * 47711693935 to 47950949967); unlisted-finds compiled the takeoff page's activity reads in its body the same way.
 *
 * Next answers OPTIONS from a compiled route's exports (204, Allow) without running its handler: compiling needs no
 * affaire, no session and no data.
 */
export const DEVELOPMENT_PAGE_READS = {
  /** /dashboard/affaires/[projectId]: the shell's flags and analyses, the plans card's activity and its marker. */
  "affaire-hub": [
    "/api/feature-flags",
    "/api/affaires/analysis-progress",
    "/api/takeoff/activity-center",
    "/api/takeoff/activity-center/marker",
  ],
  /** /dashboard/affaires/[projectId]/takeoff: the hub's reads, then the requests, the items and their finds. */
  "affaire-takeoff": [
    "/api/feature-flags",
    "/api/affaires/analysis-progress",
    "/api/takeoff/activity-center",
    "/api/takeoff/activity-center/marker",
    "/api/takeoff/activity-center/requests",
    "/api/takeoff/activity-center/analysis-settings",
    `${takeoff}/items`,
    `${takeoff}/items/finds`,
  ],
  /** The review reads these together. A cold plan or item route can stall even the already compiled finds read. */
  "affaire-takeoff-review": [
    `${takeoff}/item-detail/plan`,
    `${takeoff}/count-marks`,
    `${takeoff}/items/00000000-0000-4000-8000-000000000002`,
    `${takeoff}/items/finds`,
  ],
} as const satisfies Record<string, readonly string[]>;

export type DevelopmentPage = keyof typeof DEVELOPMENT_PAGE_READS;

/**
 * Compiles API routes of the development server, without running their handlers. One call per route: each compile
 * then has the browser action's own deadline, where the cold compiles of a whole page asked together could outlast it.
 */
export async function compileDevelopmentRoutes(browser: Browser, paths: readonly string[], purpose: string) {
  const answers: Array<{ path: string; status: number }> = [];
  for (const path of paths) {
    answers.push(await browser.evaluate(async (path) => {
      const response = await fetch(path, { method: "OPTIONS", credentials: "same-origin" });
      return { path, status: response.status };
    }, path));
  }
  expect(answers.filter(({ status }) => status !== 204), `compile of ${purpose}`).toEqual([]);
}

/** Compiles the reads `page` makes on mount, so that none of them holds the journey's navigations behind its compile. */
export function compileDevelopmentPageReads(browser: Browser, page: DevelopmentPage) {
  return compileDevelopmentRoutes(browser, DEVELOPMENT_PAGE_READS[page], `the ${page} reads`);
}
