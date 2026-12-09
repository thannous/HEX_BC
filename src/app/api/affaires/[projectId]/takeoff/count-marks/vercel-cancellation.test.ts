import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// On Vercel a client's disconnect reaches `request.signal` only for the functions
// vercel.json opts in; these routes stop their work (and a search its save) on it.
const ROUTES_STOPPED_BY_DISCONNECT = [
  "src/app/api/affaires/[projectId]/takeoff/count-marks/symbol-search/route.ts",
  "src/app/api/affaires/[projectId]/takeoff/count-marks/identical-symbols/route.ts",
];

describe("vercel.json", () => {
  it.each(ROUTES_STOPPED_BY_DISCONNECT)("opts %s into Vercel's cancellation", (route) => {
    const config = JSON.parse(fs.readFileSync("vercel.json", "utf8")) as {
      functions?: Record<string, { supportsCancellation?: boolean }>;
    };
    expect(fs.existsSync(route)).toBe(true);
    const matching = Object.entries(config.functions ?? {}).filter(([glob]) => path.matchesGlob(route, glob));
    expect(matching.map(([, settings]) => settings.supportsCancellation)).toEqual([true]);
  });
});
