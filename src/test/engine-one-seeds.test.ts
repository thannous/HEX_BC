import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Engine 1 is being retired: the database refuses it from the application, but the native owner that the seeds use may
// still insert it. A journey that starts from such an estimate stops working the day the engine goes, so a new seed is
// refused here. Each file has its number of seeds, so that a listed file cannot gain one unseen either; a file that
// loses one is updated in the same change.

/** Seeds that stay as long as an old estimate must be read, converted or copied. */
const KEPT: Record<string, number> = {
  // An issued estimate keeps the rounding of its engine.
  "e2e/army/critical/commercial-rounding.e2e.ts": 1,
  // A historical template converted, and a historical section copied, into an engine 3 estimate.
  "e2e/army/local/engine-v3-creators.e2e.ts": 13,
  "e2e/army/local/engine-v3-creators-support.ts": 3,
  "e2e/army/local/engine-v3-import-optima.e2e.ts": 6,
  // An issued estimate stays readable and verifiable (emission-v3); its neighbour starts « estimate-create-atomic ».
  "scripts/tester-army/calc-v3-fixtures.ts": 3,
};
/** Seeds to move to engine 3, or to delete with the engine 1 behaviour they prove. This list only gets shorter. */
const TO_MOVE: Record<string, number> = {
  // The takeoff journeys write their lines through the API of the database, which engine 3 refuses.
  "e2e/army/critical/takeoff-protective-quantities.e2e.ts": 1,
  "e2e/army/local/engine-v3-takeoff-journey.ts": 1,
  "e2e/army/takeoff/affaire-pilotage-panel.e2e.ts": 2,
  "e2e/army/takeoff/cockpit-command-bar.e2e.ts": 1,
  "e2e/army/takeoff/native-ui.ts": 1,
  "e2e/army/takeoff/takeoff-dpgf-review.e2e.ts": 6,
  "e2e/army/takeoff/team-b-user-stories.e2e.ts": 1,
  // The source coverage refuses to link an engine 3 line that has no `description`: to move with that correction.
  "scripts/tester-army/cctp-seed-plan.mjs": 1,
  "scripts/tester-army/seed-source-coverage.mjs": 1,
  // The sheet of an engine 3 estimate has no « Référence CCTP » link: to move once it is back.
  "scripts/tester-army/business-journey-fixtures.ts": 1,
  // What they prove is engine 1 itself: its totals, its limits, its guards.
  "e2e/army/extended/connected-support.ts": 1,
  "e2e/army/extended/settings-connected.e2e.ts": 3,
  "e2e/army/extended/settings-contracts.e2e.ts": 2,
  "e2e/army/local/bulk-actions-v1-totals.e2e.ts": 1,
  "e2e/army/local/engine-v3-editor-actions.e2e.ts": 1,
  "e2e/army/local/engine-v3-exports.e2e.ts": 1,
  "e2e/army/local/estimate-copy-large-historical.e2e.ts": 2,
  "e2e/army/local/estimate-copy-row-limit.e2e.ts": 2,
  "e2e/army/local/estimate-create-atomic.e2e.ts": 1,
  "e2e/army/local/estimate-reorder-move-large-historical.e2e.ts": 1,
  "e2e/army/local/estimate-row-limit-reads.e2e.ts": 4,
  "e2e/army/local/legacy-v1-draft-support.ts": 1,
  "e2e/army/local/supplier-preselection-v1-totals.e2e.ts": 1,
  // A performance regression, run by hand on its own stack.
  "e2e/army/performance/dogfood-affaire-margin.e2e.ts": 1,
};

const SEEDS = [
  /\bseedVersion\(1\b/g,
  /(?<!function )\bseedLegacy(?:Affaire|VersionInAffaire)\(/g,
  /(?<!function )\b(?:seedHistoricalEstimate|connectedHistoricalEstimate|insertLegacyV1Draft)\(/g,
  /\bhistorical:\s*true\b/g,
  // A condition on the engine reads a version, it does not create one.
  /(?<!\b(?:where|and)\s+(?:\w+\.)?)\bcalc_engine_version["']?\s*[:=]\s*1\b/gi,
  /\.\.\.historicalVersion\b/g,
];
const SQL_INSERT = /insert\s+into\s+(?:"?public"?\.)?"?estimate_versions"?\s*(?:as\s+\w+\s*)?\(([^)]*)\)\s*(?:values\s*\(|select\s)?/gi;

/** The expressions of the first row that follows the columns of an SQL insert. */
function firstRow(sql: string) {
  const row = [""];
  let depth = 0;
  for (const [token] of sql.matchAll(/'[^']*'|\s+from\s|[^]/gi)) {
    if (depth === 0 && (token === ")" || /^\s+from\s$/i.test(token))) break;
    if (/^[({[]$/.test(token)) depth += 1;
    if (/^[)}\]]$/.test(token)) depth -= 1;
    if (depth === 0 && token === ",") row.push("");
    else row[row.length - 1] += token;
  }
  return row.map((expression) => expression.trim());
}

/** An insert is of engine 1 unless it writes engine 3, or copies the engine of a version that is counted by itself. */
function insertsEngineOne([insert, columns]: RegExpMatchArray, source: string, start: number) {
  const engine = columns.split(",").findIndex((column) => /\bcalc_engine_version\b|EMPTY_V3\.columns/.test(column));
  return !["3", "${EMPTY_V3.values}", "calc_engine_version"].includes(firstRow(source.slice(start + insert.length))[engine] ?? "");
}

function engineOneSeeds(source: string) {
  const sql = [...source.matchAll(SQL_INSERT)].filter((insert) => insertsEngineOne(insert, source, insert.index));
  return SEEDS.reduce((count, pattern) => count + (source.match(pattern)?.length ?? 0), sql.length);
}

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(directory, entry.name);
    return entry.isDirectory() ? files(file) : /\.(?:[cm]?[jt]s|py|sql)$/.test(entry.name) ? [file] : [];
  });
}

describe("engine 1 in the seeds and journeys", () => {
  it.each([
    ["a row", `{ status: "draft", calc_engine_version: 1 }`],
    ["a Python row", `dict(status='draft', calc_engine_version=1)`],
    ["a helper", `await seedLegacyAffaire(army, owner, "ARMY")`],
    ["the shared helper of the connected journeys", `await connectedHistoricalEstimate(ui, "ARMY", {})`],
    ["a helper told to seed engine 1", `await prepareV3Owner(ui, army, "section", { historical: true })`],
    ["an SQL insert", "insert into public.estimate_versions (id, project_id, version_number, calc_engine_version) values ('a', 'b', 1, 1)"],
    ["an SQL insert that names the sale coefficients",
      `INSERT INTO "public"."estimate_versions" (id, title, calc_engine_version, sale_coefficient_fo) SELECT p.id, coalesce('a, b', 'c'), 1, null FROM p`],
    ["an SQL insert that takes its engine from a variable",
      "insert into estimate_versions (id, calc_engine_version, sale_coefficient_fo) values ('a', ${engine}, null)"],
    ["an SQL insert that leaves the engine out", "insert into estimate_versions (id, project_id) values ('a', 'b')"],
  ])("recognises %s", (_, source) => expect(engineOneSeeds(source)).toBe(1));

  it.each([
    ["a row of engine 3", `{ status: "draft", calc_engine_version: 3, sale_coefficient_fo: 1 }`],
    ["a reading", `expect(version.calc_engine_version).toBe(1)`],
    ["a condition", "update estimate_versions v set title = 'a' where v.id = 'b' and v.calc_engine_version = 1"],
    ["an SQL insert of engine 3",
      "insert into public.estimate_versions (id, project_id, version_number, ${EMPTY_V3.columns}) values ('a', 'b', 1, ${EMPTY_V3.values})"],
    ["a copy of a version", "insert into estimate_versions (id, calc_engine_version) select gen_random_uuid(), calc_engine_version from estimate_versions"],
  ])("leaves %s alone", (_, source) => expect(engineOneSeeds(source)).toBe(0));

  it("creates no engine 1 version outside the listed seeds", () => {
    const found = [...files("e2e"), ...files("scripts/tester-army")]
      .map((file) => [file, engineOneSeeds(readFileSync(file, "utf8"))] as const).filter(([, count]) => count > 0);
    expect(Object.fromEntries(found)).toEqual({ ...KEPT, ...TO_MOVE });
  });
});
