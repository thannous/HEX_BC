// Stable native declaration identities. Some files (notably emission-v3) register different tests per suite.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { armyDesktopProfile } from "./desktop-profile.mjs";

export const sharedScenarios: Record<string, string[]> = {
  "e2e/army/critical/commercial-rounding.e2e.ts": [
    "commercial rounding uses lower steps from creation through save reload exports and print",
    "commercial rounding displays historical modes explicitly and preserves them on unrelated saves",
  ],
  "e2e/army/critical/dpgf-import.e2e.ts": [
    "CSV DPGF becomes a new estimate with exact values, zero quantities and canonical provenance",
    "opaque CSV DPGF headers preserve every row and canonical provenance",
    "DPGF03 generic mapping keeps catalogue linking a two-row dry run",
    "DPGFZONE01 lit, corrige et approuve une zone scannée depuis le fichier joint",
    "DPGFZONE03 approuve une zone scannée depuis Imports sans l’associer à une affaire",
  ],
};
export const sharedJourneyFiles = Object.keys(sharedScenarios);
const target = "chromium-desktop";
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const digest = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/u.test(v);
const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};
const rows = (v: unknown) => Array.isArray(v) ? v.map(object) : [];
const same = (left: string[], right: string[]) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
const ids = (files: string[]) => files.flatMap((file) => sharedScenarios[file].map((title) => JSON.stringify([file, title, target])));

export function sharedFiles(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || !value.every((file) => sharedJourneyFiles.includes(file)) ||
      new Set(value).size !== value.length) throw new Error("Invalid shared journey plan.");
  return value;
}

// These scenarios create their fictional data through their shared declarations and fixtures on owned stacks.
export function sharedFixtureDigest() {
  const paths = [...sharedJourneyFiles, "e2e/army/critical/auth.setup.e2e.ts", "e2e/army/critical/fixtures.ts",
    "e2e/army/takeoff/dpgf-pdf-zone-fixture.ts", "e2e/army/takeoff/dpgf-pdf-zone-support.ts"];
  return sha(JSON.stringify(paths.map((file) => [file, sha(readFileSync(file))])));
}

function browserProfile(run: Record<string, unknown>, results: Record<string, unknown>[]) {
  const environment = object(run.environment);
  const engine = object(rows(run.targets).find((entry) => entry.id === target && entry.platform === "web")?.engine);
  const browsers = new Set(results.map((result) => object(rows(result.attempts)[0]?.environment).browser));
  const [browser] = browsers;
  if (browsers.size !== 1 || typeof browser !== "string" || !/^chromium [\d.]+$/iu.test(browser) ||
      engine.name !== "web" || !engine.version || !environment.os || !environment.arch || !environment.runtime) {
    throw new Error("Missing shared Chromium profile.");
  }
  return JSON.stringify([target, engine.version, browser, String(environment.os).split(" ")[0], environment.arch, environment.runtime]);
}

/** Compare both profiles' native discovery, including unselected declarations on every Critical shard. */
export function sharedDiscovery(run: Record<string, unknown>, files: string[], producer: boolean, revision: unknown) {
  const vcs = object(run.vcs);
  const project = producer ? "miaouffrage-calc-v3-journeys" : "miaouffrage-critical-journeys";
  if (vcs.commit !== revision || vcs.dirty !== false || object(run.project).id !== project || run.status !== "passed" || run.exitCode !== 0) {
    throw new Error("Shared SDK report has the wrong revision, project or result.");
  }
  const results = rows(run.results);
  const matching = results.filter((result) => files.includes(String(result.file)));
  const found = matching.map((result) => {
    if (result.kind !== "test" || !Array.isArray(result.titlePath) || result.titlePath.length !== 1 ||
        result.selected !== producer || result.expectedFailure != null) throw new Error("Unexpected shared journey declaration or quarantine.");
    if (producer) {
      const attempts = rows(result.attempts);
      if (result.status !== "passed" || attempts.length !== 1 || attempts[0].status !== "passed" || attempts[0].index !== 0) {
        throw new Error("A shared journey did not pass on its first attempt.");
      }
    }
    return JSON.stringify([result.file, result.titlePath[0], result.targetId]);
  });
  if (!same(found, ids(files))) throw new Error("Shared discovery differs from the planned scenarios.");
  return browserProfile(run, producer ? matching : results.filter((row) => row.selected === true && row.kind === "setup" && row.targetId === target));
}

export function sharedExecutionInputs(nativeWebMcp: boolean) {
  return { fixtureSha256: sharedFixtureDigest(), desktopProfileSha256: sha(JSON.stringify(armyDesktopProfile(nativeWebMcp))) };
}

export type SharedSource = { revision: unknown; inputsSha256: string; diffSha256: unknown; sharedInputs?: unknown };
export type SharedReceipt = ReturnType<typeof makeSharedReceipt>;

/** Called only after the group manifest's inventory has been checked against the downloaded bytes. */
export function makeSharedReceipt(runId: string, source: SharedSource, run: Record<string, unknown>, phase: Record<string, unknown>, reportSha256: string) {
  const build = object(phase.productionBuild);
  const artifacts = rows(build.identity);
  const expectedBuild = ["BUILD_ID", "build-manifest.json", "required-server-files.json"];
  const shared = object(source.sharedInputs);
  if (shared.fixtureSha256 !== sharedFixtureDigest() || shared.desktopProfileSha256 !== sharedExecutionInputs(false).desktopProfileSha256 || !/^\d+$/u.test(runId) || !/^[0-9a-f]{40}$/u.test(String(source.revision)) || !digest(source.inputsSha256) ||
      source.diffSha256 !== sha("") || !digest(reportSha256) || phase.phase !== "journeys" || phase.status !== "passed" ||
      phase.filtered !== false || phase.grep !== null || phase.serverMode !== "production" || phase.exitCode !== 0 ||
      object(phase.fixtures).dedicatedLogin !== false || object(phase.serverNetwork).guardInstalled !== true ||
      build.changedDuringRun !== false || !same(artifacts.map((file) => String(file.path).split("/").at(-1)!), expectedBuild) ||
      !artifacts.every((file) => digest(file.sha256))) throw new Error("Invalid shared journeys build, fixtures or execution context.");
  return { schema: 1, producer: "army-calc-v3/journeys", runId, source, profile: sharedDiscovery(run, sharedJourneyFiles, true, source.revision),
    scenarios: ids(sharedJourneyFiles), fixtureInstanceSha256: sha(JSON.stringify(phase.fixtures)), fixtureSha256: shared.fixtureSha256, buildSha256: sha(JSON.stringify(artifacts)), reportSha256 };
}

export function verifySharedReceipt(receipt: unknown, runId: string, source: SharedSource, profile: string) {
  const r = object(receipt), producer = object(r.source);
  if (!runId || r.schema !== 1 || r.producer !== "army-calc-v3/journeys" || r.runId !== runId ||
      producer.revision !== source.revision || object(producer.sharedInputs).desktopProfileSha256 !== object(source.sharedInputs).desktopProfileSha256 ||
      object(source.sharedInputs).fixtureSha256 !== r.fixtureSha256 || producer.diffSha256 !== source.diffSha256 || producer.inputsSha256 !== source.inputsSha256 ||
      r.profile !== profile || r.fixtureSha256 !== sharedFixtureDigest() || !digest(r.fixtureInstanceSha256) || !digest(r.buildSha256) || !digest(r.reportSha256) ||
      !Array.isArray(r.scenarios) || !same(r.scenarios, ids(sharedJourneyFiles))) throw new Error("Missing or incompatible shared journey evidence.");
}
