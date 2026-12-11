import { scenarioCode, scenarioDurations } from "./scenario-shards.ts";

type Row = Record<string, unknown>;

/** Match the unfiltered native listing to the actual SDK report for this slice. */
export function verifyScenarioReport(file: string, codes: string[], discovery: unknown, results: Row[]): string[] {
  const registry = scenarioDurations(file);
  if (!registry || !Array.isArray(discovery)) throw new Error("Missing unfiltered scenario discovery.");
  const found = new Set<string>();
  const declared = new Map<string, string>();
  const identity = (row: Row) => {
    if (!Array.isArray(row.titlePath) || !row.titlePath.every((part) => typeof part === "string") ||
        typeof row.targetId !== "string" || !row.targetId) throw new Error("Unreadable scenario identity.");
    const code = scenarioCode(file, row.titlePath);
    if (!code || !Object.hasOwn(registry, code)) throw new Error("Unregistered scenario in native discovery or report.");
    return { code, key: JSON.stringify([row.titlePath, row.targetId]) };
  };
  for (const row of discovery) {
    const { code, key } = identity(row);
    const slot = JSON.stringify([code, row.targetId]);
    if (row.code !== code || found.has(slot)) throw new Error("Invalid or repeated scenario in native discovery.");
    found.add(slot);
    declared.set(key, code);
  }
  // Each pilot qualifies a desktop Chromium execution for every registered case.
  for (const code of Object.keys(registry)) {
    if (!found.has(JSON.stringify([code, "chromium-desktop"]))) throw new Error("Incomplete native scenario discovery: " + code);
  }
  const executed = new Set<string>();
  const testIds = new Set<string>();
  for (const row of results.filter((r) => r.file === file && r.selected === true)) {
    const { code, key } = identity(row);
    const id = JSON.stringify([row.testId, row.targetId]);
    if (row.kind !== "test" || typeof row.testId !== "string" || !row.testId || !Array.isArray(row.attempts) || !row.attempts.length ||
        declared.get(key) !== code || !codes.includes(code) || executed.has(key) || testIds.has(id)) {
      throw new Error("Unexpected, unexecuted or repeated scenario: " + code);
    }
    executed.add(key);
    testIds.add(id);
  }
  for (const [key, code] of declared) {
    if (codes.includes(code) && !executed.has(key)) throw new Error("Planned scenario missing from the report: " + code);
  }
  return [...declared.keys()].sort();
}
