import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CRITICAL_JOURNEY_FILE } from "./journey-files.mjs";
import { planCalcV3 } from "./select-calc-v3.ts";
import { loadImpactMap, loadShardDurations, planShards, shardMatrix, usableShardDurations, type Selection } from "./select-journeys.ts";
import { scope } from "./pr-first-shard.ts";
import { planSelectedScenarios } from "./scenario-shards.ts";
import { sharedJourneyFiles } from "./shared-journeys.ts";

export function shareCriticalJourneys(selection: Selection, phases: readonly string[], revision: string, root: string): Selection {
  // Forced, unproven and unsharded runs retain the full independent reference.
  if (selection.event !== "pull_request" || !selection.base || selection.head !== revision ||
      !phases.includes("journeys") || !selection.shards.files.length || !selection.shards.durationsSha256) return selection;
  const shared = sharedJourneyFiles.filter((file) => selection.shards.files.includes(file));
  if (!shared.length) return selection;
  try {
    const { map } = loadImpactMap(root);
    const local = selection.shards.files.filter((file) => !shared.includes(file));
    if (!local.some((file) => file !== map.suite.setup && !map.suite.anonymous.includes(file))) return selection;
    const { durations, sha256 } = loadShardDurations(root);
    const shards = planShards({ suite: "critical", setup: map.suite.setup, anonymous: map.suite.anonymous, files: local,
      wholeSuite: false, partialSelection: selection.mode === "files", accepts: CRITICAL_JOURNEY_FILE, durations, durationsSha256: sha256 });
    if (!shards.files.length) return selection;
    return { ...selection, shared, shards };
  } catch {
    // Optional ownership optimization: the original shards remain a complete executable plan.
    return selection;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = ".e2e/army/ci/selection.json";
  const selection: Selection = JSON.parse(fs.readFileSync(file, "utf8"));
  const root = process.cwd();
  const revision = process.env.GITHUB_SHA ?? "";
  const shared = shareCriticalJourneys(selection, planCalcV3(root, process.env).phases, revision, root);
  const { durations, sha256 } = usableShardDurations(root);
  const plan = planSelectedScenarios(shared, revision, durations, sha256, root, scope);
  fs.writeFileSync(file, `${JSON.stringify(plan, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT,
    `critical_shards=${JSON.stringify(shardMatrix(plan.shards))}\ntakeoff_shards=${JSON.stringify(shardMatrix(plan.takeoffShards))}\nneeds_calc_receipt=${Boolean(plan.shared?.length)}\n`);
}
