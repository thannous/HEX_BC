import { hash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LOGIN_SETUP } from "./journey-selections.mjs";
import type { Selection, ShardDurations, ShardPlan } from "./select-journeys.ts";

// Weights are successful first attempts on the witness, in seconds.
// Each pilot case owns its fixtures. Keep each group on a separate stack, in the file's normal run order.
const pilots: Record<string, { sha256: string; seconds: Readonly<Record<string, number>> }> = {
  // Mean first-attempt seconds on PRs #1290 and #1291, runs 48839631528 and 48841117335.
  "e2e/army/critical/hub-launch-metre.e2e.ts": {
    sha256: "ceaaf6a603607a752d6b0a60c25a4003e1f5be62c4f0b2dd280c9de557fed2ed",
    seconds: { HUB01: 11.9, PRE01: 15.1, PRE02: 9.7, PRE03: 7.4, PRE04: 10.2, PRE05: 7.6, PRE06: 8.7, PRE07: 8.3 },
  },
  "e2e/army/local/engine-v3-editor-actions.e2e.ts": {
    sha256: "e08815ce08ad26e77f284e976153988133eac4fc49add3ded8a5ccbdd9c72eb5",
    seconds: { V3E05: 9.6, V3E06: 7.1, V3E07: 5.2, V3E08: 3.7, V3E09: 7.2, V3E10: 5.8, V3E11: 6.5,
      V3E12: 5, V3E13: 3.4, V3E14: 7.2, V3E15: 3.2, V3E16: 2.7, V3E17: 3.6, V3E18: 4.1, V3E19: 6.3,
      V3E20: 5.7, V3E21: 5, V3E22: 4.5, V3E23: 14.7, V3E24: 5.8 },
  },
  "e2e/army/local/engine-v3-import-optima.e2e.ts": {
    sha256: "3525f51af180ce57130f66bd14b10ab5f4a77743818b1133cbdf23fa8d517e89",
    seconds: { IO01: 50.4, IO03: 23.1, V3E20: 28.8, IO04: 3.7, IO05: 1.5, IO06: 2.1, IO07: 7.1,
      IO08: 2.1, IO09: 1.7, IO10: 3.4, IO11: 4.5, IO12: 4.8, IO13: 13.5, IO14: 2.3 },
  },
  // Max per case across #1430, #1434 and #1437. A single slow worker bounds its serial group.
  "e2e/army/takeoff/worker-lifecycle.e2e.ts": {
    sha256: "e95acd9d6734918a0ae5065a56a0179f7bc8828765b7c261dabf1096734ab6ca",
    seconds: { TKW01: 27.1, TKW12: 6.8, TKW02: 10, TKW03: 7.2, TKW04: 8.8, TKW05: 9.9, TKW06: 1.5,
      TKW07: 3.9, TKW13: 5.4, TKW08: 17.4, TKW09: 7.4, TKW20: 11.8, TKW11: 8 },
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

// Parallelism within a file is opt-in. The CAD file stays whole on one
// runner. A source change reverts to file-level scheduling until reviewed.
const paired: Record<string, string> = {
  "e2e/army/local/intake-cad.e2e.ts": "ec88343fda4ea353ec5423e7303f0d6be8f9fceec242516c1f2becd3170a21d4",
};
for (const file of ["e2e/army/critical/hub-launch-metre.e2e.ts", "e2e/army/local/engine-v3-editor-actions.e2e.ts",
  "e2e/army/local/engine-v3-import-optima.e2e.ts"]) paired[file] = pilots[file].sha256;

const estimateSetup = "e2e/army/local/estimate-prerequisite.ts";
function currentEstimateSetup(root: string) {
  try {
    return hash("sha256", fs.readFileSync(path.join(root, estimateSetup))) === "aa1c6b8210b1126a01ba915a2e30cee6cb48d7a3035279d1af9a3e0e7ca56325";
  } catch {
    return false;
  }
}

export function isolatedParallelCases(suite: string, workers: string, files: readonly string[], root: string) {
  const file = files.find(item => item !== LOGIN_SETUP);
  return suite === "critical" && workers === "2" && files.length === 2 && files.includes(LOGIN_SETUP) &&
    file !== undefined && Object.hasOwn(paired, file) && matchesPilotSource(file, root) && currentEstimateSetup(root);
}

function matchesPilotSource(file: string, root: string) {
  try {
    return hash("sha256", fs.readFileSync(path.join(root, file))) === (paired[file] ?? pilots[file].sha256);
  } catch {
    return false;
  }
}

export function changedScenarioPilots(root: string) {
  const stale = Object.keys({ ...pilots, ...paired }).filter(file => !matchesPilotSource(file, root));
  if (!currentEstimateSetup(root)) stale.push(estimateSetup);
  return stale;
}

function eligiblePilot(files: string[], root: string) {
  const file = files.find((entry) => entry !== LOGIN_SETUP);
  if (files.length !== 2 || !files.includes(LOGIN_SETUP) || !file || !scenarioDurations(file)) return;
  // An edited pilot may introduce a new or ordered case. Qualify that file whole.
  if (!matchesPilotSource(file, root)) return;
  const weights = Object.entries(pilots[file].seconds).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { file, weights, seconds: weights.reduce((sum, [, weight]) => sum + weight, 0), count: 1 };
}

function balance(weights: [string, number][], count: number) {
  const groups = Array.from({ length: count }, () => ({ seconds: 0, scenarios: [] as string[] }));
  for (const [code, weight] of weights) {
    const group = groups.reduce((lowest, current) => current.seconds < lowest.seconds ? current : lowest);
    group.scenarios.push(code);
    group.seconds = Number((group.seconds + weight).toFixed(1));
  }
  return groups;
}

function splitIsolatedFiles(plan: ShardPlan, settings: ShardDurations, root: string) {
  const free = settings.suites[plan.suite].maxShards - plan.shards.length;
  // Keep the original numbering when the selector references it in a diagnostic.
  if (plan.warnings?.length || plan.shards.some((shard) => shard.scenarios)) return plan;
  const candidates = plan.shards.map(({ files }) => eligiblePilot(files, root));
  // When the cap binds, give the next runner to the heaviest remaining file per allocated group.
  for (let slot = 0; slot < free; slot++) {
    let next: ReturnType<typeof eligiblePilot>;
    for (const candidate of candidates) {
      if (!candidate || candidate.count >= candidate.weights.length || candidate.seconds <= 60 * candidate.count) continue;
      if (!next || candidate.seconds / candidate.count > next.seconds / next.count) next = candidate;
    }
    if (!next) break;
    next.count++;
  }

  // Takeoff files all require login. Exchange an existing pilot slot for
  // two shorter file groups only when it reduces the peak. Never put new
  // files together, split a dependency or request an extra runner.
  const splits: string[] = [];
  const divided = new Map<number, ShardPlan["shards"]>();
  if (plan.suite === "takeoff" && plan.workers === 1) {
    const batches = plan.shards.map((row, i) => ({ ...row, i, files: row.files.filter(f => f !== LOGIN_SETUP) }))
      .filter(row => row.files.length > 1 && row.files.every(file => settings.seconds[file] > 0) &&
        row.files.reduce((sum, file) => sum + settings.seconds[file], 0) === row.seconds)
      .sort((a, b) => b.seconds - a.seconds);
    for (const batch of batches) {
      const donor = candidates.find(pilot => pilot && pilot.count > 1 &&
        balance(pilot.weights, pilot.count - 1).every(group => group.seconds < batch.seconds));
      if (!donor) break;
      const weights = batch.files.map((file): [string, number] => [file, settings.seconds[file]]).sort((a, b) => b[1] - a[1]);
      divided.set(batch.i, balance(weights, 2).map(({ scenarios: files, seconds }) => ({
        ...plan.shards[batch.i], files: [LOGIN_SETUP, ...files].sort(), seconds, costSeconds: seconds,
      })));
      donor.count--;
      splits.push(`${batch.files.join(", ")} across two runners`);
    }
  }
  const shards = plan.shards.flatMap((original, index) => {
    const batch = divided.get(index);
    if (batch) return batch;
    const pilot = candidates[index];
    if (!pilot || pilot.count === 1) return [original];
    const groups = balance(pilot.weights, pilot.count);
    splits.push(`${pilot.file} into ${pilot.count} scenario groups`);
    return groups.map((group) => ({ ...original, ...group, costSeconds: group.seconds }));
  });
  // Give every prepared slot to the longest remaining work, even at capacity.
  // Stable sort preserves the original order of equally costly shards.
  shards.sort((a, b) => (b.costSeconds ?? b.seconds) - (a.costSeconds ?? a.seconds));
  if (!splits.length && shards.every((shard, i) => shard === plan.shards[i])) return plan;
  const reason = splits.length ? `${shards.length} shards after splitting ${splits.join(", ")}; initial plan: ${plan.reason}` : plan.reason;
  return { ...plan, reason, shards: shards.map((shard, i) => ({ ...shard, shard: i + 1, total: shards.length })) };
}

// The first wave has fourteen slots, plus Calc from a separate budget.
// Only an isolated, paired Critical pilot can lend a slot to a serial one.
export const normalWave = { critical: 8, takeoff: 6 } as const;
const pairedHub = "e2e/army/critical/hub-launch-metre.e2e.ts";
const serialWorker = "e2e/army/takeoff/worker-lifecycle.e2e.ts";

function canPoolPilots(selection: Selection, root: string) {
  const { shards: critical, takeoffShards: takeoff } = selection;
  return selection.event === "pull_request" && selection.mode === "files" && selection.fullOnly.mode === "files" &&
    !selection.shared?.length && !critical.warnings?.length && !takeoff.warnings?.length &&
    critical.workers === 2 && takeoff.workers === 1 && Boolean(critical.durationsSha256) &&
    critical.durationsSha256 === takeoff.durationsSha256 && critical.files.includes(pairedHub) &&
    takeoff.files.includes(serialWorker) && currentEstimateSetup(root) &&
    matchesPilotSource(pairedHub, root) && matchesPilotSource(serialWorker, root);
}

export function canReserveSlot(upper: Selection, root: string) {
  return upper.shards.shards.length >= normalWave.critical && upper.takeoffShards.shards.length >= normalWave.takeoff &&
    canPoolPilots(upper, root);
}

function poolPilots(selection: Selection, critical: ShardPlan, takeoff: ShardPlan, settings: ShardDurations, root: string, upper: () => Selection) {
  if (critical.shards.length !== normalWave.critical || takeoff.shards.length !== normalWave.takeoff ||
      settings.suites.takeoff.maxShards !== normalWave.takeoff || !canPoolPilots(selection, root)) return;
  const slices = (plan: ShardPlan, file: string) => plan.shards.filter(row => row.scenarios && row.files.includes(file));
  const hub = slices(critical, pairedHub);
  const worker = slices(takeoff, serialWorker);
  if (hub.length !== 2 || worker.length !== 2) return;

  const together = eligiblePilot(hub[0].files, root);
  const serial = eligiblePilot(worker[0].files, root);
  if (together?.file !== pairedHub || serial?.file !== serialWorker) return;
  // Isolate the longest case and balance the rest in two. The shortest
  // group overall starts after selection and pays for a cold stack.
  const [[largest, seconds], ...rest] = serial.weights;
  const thirds = [...balance(rest, 2), { seconds, scenarios: [largest] }];
  // List scheduling on two workers finishes within half the total work
  // plus half the longest case. Keep discovery even for the reunited file.
  const pairedBound = (together.seconds + together.weights[0][1]) / 2;
  const oldPeak = Math.max(...worker.map(row => row.seconds));
  if (Math.max(pairedBound, ...thirds.map(group => group.seconds)) >= oldPeak) return;

  // Rebalance only whole files which have no affinity, ordering or isolation constraints.
  const other = takeoff.shards.filter(row => !worker.includes(row));
  const files = other.flatMap(row => row.files.filter(file => file !== LOGIN_SETUP));
  const constrained = new Set([...(settings.neverTogether ?? []).flat(), ...(settings.coldServers ?? []), ...(settings.aloneInShard ?? [])]);
  if (other.some(row => row.scenarios || !row.files.includes(LOGIN_SETUP)) || files.length < other.length || new Set(files).size !== files.length ||
      files.some(file => constrained.has(file) || !settings.seconds[file])) return;
  const weights = files.map((file): [string, number] => [file, settings.seconds[file]]).sort((a, b) => b[1] - a[1]);
  const whole = balance(weights, other.length).map(({ seconds, scenarios: items }) =>
    ({ files: [LOGIN_SETUP, ...items].sort(), seconds, costSeconds: seconds }));
  if (whole.some(row => row.seconds >= oldPeak) || !canReserveSlot(upper(), root)) return;

  const regroup = (plan: ShardPlan, rows: Omit<ShardPlan["shards"][number], "shard" | "total">[]) => ({
    ...plan, reason: `Shared first wave, ${rows.length} ${plan.suite} shards. Before balancing: ${plan.reason}`,
    shards: rows.sort((a, b) => (b.costSeconds ?? b.seconds) - (a.costSeconds ?? a.seconds))
      .map((row, i) => ({ ...row, shard: i + 1, total: rows.length })),
  });
  const shards = regroup(critical, [...critical.shards.filter(row => !hub.includes(row)), {
    files: hub[0].files, seconds: together.seconds, costSeconds: pairedBound, scenarios: hub.flatMap(row => row.scenarios ?? []),
  }]);
  const takeoffShards = regroup(takeoff, [...whole, ...thirds.map(group =>
    ({ files: worker[0].files, ...group, costSeconds: group.seconds }))]);
  return { ...selection, shards, takeoffShards };
}

/** Call only on the final selection after the model, carry-over and sharing have assigned work. */
export function planSelectedScenarios(selection: Selection, revision: string, settings: ShardDurations | null, durationsSha: string | null, root = process.cwd(), upper?: () => Selection): Selection {
  if (selection.event !== "pull_request" || !selection.base || selection.head !== revision || !settings || !durationsSha) return selection;
  const shards = selection.mode === "files" && !selection.shared?.length && selection.shards.durationsSha256 === durationsSha
    ? splitIsolatedFiles(selection.shards, settings, root) : selection.shards;
  const takeoffShards = selection.fullOnly.mode === "files" && selection.takeoffShards.durationsSha256 === durationsSha
    ? splitIsolatedFiles(selection.takeoffShards, settings, root) : selection.takeoffShards;
  if (shards === selection.shards && takeoffShards === selection.takeoffShards) return selection;
  if (upper && shards !== selection.shards && takeoffShards !== selection.takeoffShards) {
    const pooled = poolPilots(selection, shards, takeoffShards, settings, root, upper);
    if (pooled) return pooled;
  }
  return { ...selection, shards, takeoffShards };
}
