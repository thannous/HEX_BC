import { hash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LOGIN_SETUP } from "./journey-selections.mjs";
import type { Selection, ShardDurations, ShardPlan } from "./select-journeys.ts";

// First attempts on witness PR #1267, GitHub Actions run 48781699106, rounded to seconds.
// Each pilot case owns its fixtures. Keep each group on a separate stack, in the file's normal run order.
const pilots: Record<string, { sha256: string; seconds: Readonly<Record<string, number>> }> = {
  "e2e/army/local/engine-v3-import-optima.e2e.ts": {
    sha256: "5eaec72d2b8174233959fdf19448b7ba66318534c4b0f2e5ec349f62c98b82dc",
    seconds: { IO01: 46, IO03: 21, V3E20: 34, IO04: 3, IO05: 2, IO06: 2, IO07: 6,
    IO08: 2, IO09: 2, IO10: 3, IO11: 5, IO12: 5, IO13: 12, IO14: 2 },
  },
  "e2e/army/takeoff/worker-lifecycle.e2e.ts": {
    sha256: "e95acd9d6734918a0ae5065a56a0179f7bc8828765b7c261dabf1096734ab6ca",
    seconds: { TKW01: 25, TKW12: 5, TKW02: 11, TKW03: 8, TKW04: 9, TKW05: 11, TKW06: 3,
    TKW07: 5, TKW13: 7, TKW08: 19, TKW09: 7, TKW20: 13, TKW11: 8 },
  },
};

export function scenarioDurations(file: string): Readonly<Record<string, number>> | undefined {
  return Object.hasOwn(pilots, file) ? pilots[file].seconds : undefined;
}

export function scenarioCode(file: string, titlePath: readonly string[]): string | null {
  const known = scenarioDurations(file);
  const code = titlePath.length === 1 ? /^(\w+) /u.exec(titlePath[0])?.[1] : undefined;
  return known && code && Object.hasOwn(known, code) ? code : null;
}

export function scenarioPattern(files: readonly string[], codes: readonly string[]): string {
  const file = files.find((entry) => entry !== LOGIN_SETUP);
  const known = file && scenarioDurations(file);
  if (files.length !== 2 || !files.includes(LOGIN_SETUP) || !known || !codes.length ||
      new Set(codes).size !== codes.length || codes.some((code) => !Object.hasOwn(known, code))) {
    throw new Error("--scenarios requires distinct registered codes, their one pilot file and its login setup.");
  }
  return `^(?:${codes.join("|")}) `;
}

// e2e list --grep omits nonmatches completely. Keep the unfiltered discovery with every shard.
// If an author adds, renames, skips or duplicates a test, refuse the partial proof before starting the stack.
export function discoverScenarios(file: string, pairs: readonly {
  file: string; kind: string; titlePath: readonly string[]; target: string; disposition: string;
}[]) {
  const known = scenarioDurations(file);
  if (!known) throw new Error(`Unknown scenario file ${file}.`);
  const discovered = pairs.filter((pair) => pair.file === file && pair.kind === "test").map((pair) => {
    const code = scenarioCode(file, pair.titlePath);
    if (!code || pair.target !== "chromium-desktop" || pair.disposition !== "run") {
      throw new Error(`Unrecognized or non-runnable scenario in ${file}: ${pair.titlePath.join(" > ")} on ${pair.target}.`);
    }
    return { code, titlePath: pair.titlePath, targetId: pair.target };
  }).sort((a, b) => a.code.localeCompare(b.code));
  if (discovered.map((entry) => entry.code).join(",") !== Object.keys(known).sort().join(",")) {
    throw new Error(`Native discovery does not match the complete set of scenario codes for ${file}.`);
  }
  return discovered;
}

function splitIsolatedFile(plan: ShardPlan, maxShards: number, root: string) {
  const free = maxShards - plan.shards.length;
  if (free < 1 || plan.shards.some((shard) => shard.scenarios)) return plan;
  const index = plan.shards.findIndex(({ files }) => files.length === 2 && files.includes(LOGIN_SETUP) &&
    files.some((file) => scenarioDurations(file)));
  if (index < 0) return plan;
  const source = plan.shards[index];
  const file = source.files.find((entry) => entry !== LOGIN_SETUP)!;
  // An edited pilot may introduce a new or ordered case. Let the usual whole-file runner qualify it.
  try {
    if (hash("sha256", fs.readFileSync(path.join(root, file))) !== pilots[file].sha256) return plan;
  } catch {
    return plan;
  }
  const weights = Object.entries(pilots[file].seconds).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const seconds = weights.reduce((sum, [, weight]) => sum + weight, 0);
  const count = Math.min(free + 1, weights.length, Math.ceil(seconds / 60));
  if (count < 2) return plan;
  const groups = Array.from({ length: count }, () => ({ seconds: 0, scenarios: [] as string[] }));
  for (const [code, weight] of weights) {
    const group = groups.reduce((lowest, current) => current.seconds < lowest.seconds ? current : lowest);
    group.scenarios.push(code);
    group.seconds += weight;
  }
  const shards = plan.shards.flatMap((original, i) => i === index
    ? groups.map((group) => ({ ...original, ...group, costSeconds: group.seconds })) : [original]);
  // Slot 1 is already preparing its runner while selection finishes. Spend that head start on the critical path.
  const longest = shards.reduce((best, shard) =>
    (shard.costSeconds ?? shard.seconds) > (best.costSeconds ?? best.seconds) ? shard : best);
  const ordered = [longest, ...shards.filter((shard) => shard !== longest)];
  return { ...plan, reason: `${shards.length} shards after splitting ${file} into ${count} scenario groups; initial plan: ${plan.reason}`,
    shards: ordered.map((shard, i) => ({ ...shard, shard: i + 1, total: shards.length })) };
}

/** Call only on the final selection after the model, carry-over and sharing have assigned work. */
export function planSelectedScenarios(selection: Selection, revision: string, settings: ShardDurations | null, durationsSha: string | null, root = process.cwd()): Selection {
  if (selection.event !== "pull_request" || !selection.base || selection.head !== revision || !settings || !durationsSha) return selection;
  const shards = selection.mode === "files" && !selection.shared?.length && selection.shards.durationsSha256 === durationsSha
    ? splitIsolatedFile(selection.shards, settings.suites.critical.maxShards, root) : selection.shards;
  const takeoffShards = selection.fullOnly.mode === "files" && selection.takeoffShards.durationsSha256 === durationsSha
    ? splitIsolatedFile(selection.takeoffShards, settings.suites.takeoff.maxShards, root) : selection.takeoffShards;
  return shards === selection.shards && takeoffShards === selection.takeoffShards ? selection : { ...selection, shards, takeoffShards };
}
