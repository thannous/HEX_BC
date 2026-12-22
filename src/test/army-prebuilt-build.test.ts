// @vitest-environment node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ARMY_PR_BUILD_API_PORT, armyBuildStackOptions } from "../../scripts/tester-army/application-environment";
import { armyBuildEnvironment, buildOutputEvidence, runBuildRecipe } from "../../scripts/tester-army/build-local.mjs";
import {
  calcV3NeedsProductionBuild, decidePrebuiltReuse, installPrebuiltLocalRuntime, installPrebuiltOutput, PREBUILT_SCHEMA, prebuiltRefusalWarning,
  packagePrebuiltBuild, readPrebuiltCandidate, removeInstalledOutput, verifyInstalledOutput, type PrebuiltCandidate,
} from "../../scripts/tester-army/prebuilt-build";
import { buildCommands } from "../../scripts/tester-army/local-recipe-common.mjs";
import { LOCAL_RUNTIME_DIST } from "../../scripts/tester-army/local-runtime-build.mjs";

describe("public origin of the Army producer", () => {
  it("warms the PR origin on main, without changing its services or forcing a backend", () => {
    const main = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };
    expect(armyBuildStackOptions(main)).toEqual({ preferredApiPort: ARMY_PR_BUILD_API_PORT });
    expect(armyBuildStackOptions({ GITHUB_EVENT_NAME: "pull_request" })).toEqual({
      preferredApiPort: ARMY_PR_BUILD_API_PORT, applicationOnly: true,
    });
    for (const other of [{}, { ...main, GITHUB_REF: "refs/heads/another" },
      { ...main, GITHUB_EVENT_NAME: "workflow_dispatch" }, { ...main, GITHUB_EVENT_NAME: "merge_group" }]) {
      expect(armyBuildStackOptions(other)).toEqual({});
    }
  });
});

// One army-build job per Army workflow run builds the production application; each shard reuses that build only when it
// is provably the build of its own checkout for its own backend (docs/testing/tester-army-ci.md, "Pile, confidentialité et
// diagnostic"). Failure modes: a shard serves a build of other sources, of another backend origin or anon key, of another
// runtime, a build that failed or changed during the build, or files that are not the recorded output; a missing or broken
// download fails the shard instead of letting it build as before; a downloaded build that every shard refuses costs a local
// build each without any annotation; a failed build job turns the run red or skips the shards; a shard that falls back
// builds without the Next build cache.

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const ANON_KEY = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.local-signature";
const BACKEND = "http://127.0.0.1:61234";
const RUNTIME = { node: "v26.12.1", platform: "linux", arch: "x64" };
const SOURCE = { revision: "a".repeat(40), diffSha256: sha256(""), inputs: [{ path: "src/app/page.tsx", sha256: sha256("page") }] };
const OUTPUT_INPUTS = [
  { path: ".build/tester-army/next/BUILD_ID", bytes: 7, sha256: sha256("build-1") },
  { path: ".build/tester-army/next/server/app/page.js", bytes: 4, sha256: sha256("page") },
];
const OUTPUT = { distDir: ".build/tester-army/next", inputs: OUTPUT_INPUTS, digest: sha256(JSON.stringify(OUTPUT_INPUTS)) };

function candidate(overrides: { build?: Record<string, unknown>; prebuilt?: Record<string, unknown> } = {}): PrebuiltCandidate {
  const build = {
    schemaVersion: "army-local-build-1", revision: SOURCE.revision, diffSha256: SOURCE.diffSha256,
    inputs: SOURCE.inputs, inputsAfter: SOURCE.inputs, backend: BACKEND, node: RUNTIME.node, platform: RUNTIME.platform,
    steps: buildCommands.map((args) => ({ args, exitCode: 0, signal: null })), sourceChangedDuringBuild: false,
    buildId: "build-1", compiledOutput: OUTPUT, ...overrides.build,
  };
  const bytes = JSON.stringify(build);
  return {
    directory: "/prebuilt", buildDirectoryName: "2026-11-24-build", buildManifestSha256: sha256(bytes), build,
    prebuilt: {
      schemaVersion: PREBUILT_SCHEMA, backend: BACKEND, anonKeySha256: sha256(ANON_KEY), arch: RUNTIME.arch,
      buildManifestSha256: sha256(bytes), compiledOutputDigest: OUTPUT.digest, artifact: { name: "army-prebuilt-build", runId: "1", runAttempt: "1" },
      ...overrides.prebuilt,
    },
  } as PrebuiltCandidate;
}

const decide = (value: PrebuiltCandidate, shard: Partial<{ backendOrigin: string; anonKey: string; source: typeof SOURCE; runtime: typeof RUNTIME }> = {}) =>
  decidePrebuiltReuse({ candidate: value, backendOrigin: BACKEND, anonKey: ANON_KEY, source: SOURCE, runtime: RUNTIME, ...shard });

describe("prebuilt build reuse rule", () => {
  it("reuses the build of this checkout, backend and runtime", () => {
    expect(decide(candidate())).toEqual({ reuse: true });
  });

  it.each([
    ["another revision", { source: { ...SOURCE, revision: "b".repeat(40) } }, "revision"],
    ["another tracked diff", { source: { ...SOURCE, diffSha256: sha256("diff") } }, "diff"],
    ["other build inputs", { source: { ...SOURCE, inputs: [{ path: "src/app/page.tsx", sha256: sha256("changed") }] } }, "inputs"],
    ["another backend origin", { backendOrigin: "http://127.0.0.1:61235" }, "origin"],
    ["another anon key", { anonKey: `${ANON_KEY}x` }, "anon key"],
    ["another Node version", { runtime: { ...RUNTIME, node: "v26.11.0" } }, "runtime"],
    ["another platform", { runtime: { ...RUNTIME, platform: "darwin" } }, "runtime"],
    ["another architecture", { runtime: { ...RUNTIME, arch: "arm64" } }, "runtime"],
  ])("builds locally for %s", (_, shard, reason) => {
    const decision = decide(candidate(), shard);
    expect(decision.reuse).toBe(false);
    expect(decision.reuse ? "" : decision.reason).toContain(reason);
  });

  it.each([
    ["a failed build step", { build: { steps: buildCommands.map((args, index) => ({ args, exitCode: index === 1 ? 1 : 0 })) } }, "steps"],
    ["other build commands", { build: { steps: buildCommands.slice(1).map((args) => ({ args, exitCode: 0 })) } }, "steps"],
    ["sources changed during the build", { build: { sourceChangedDuringBuild: true } }, "changed during"],
    ["inputs changed during the build", { build: { inputsAfter: [] } }, "changed during"],
    ["another manifest schema", { build: { schemaVersion: "army-local-build-0" } }, "schema"],
    ["a prebuilt record of another schema", { prebuilt: { schemaVersion: "army-prebuilt-build-0" } }, "schema"],
    ["a build manifest the build job did not record", { prebuilt: { buildManifestSha256: sha256("other") } }, "manifest"],
    ["an inconsistent output closure", { build: { compiledOutput: { ...OUTPUT, digest: sha256("other") } } }, "output"],
    ["an empty output closure", { build: { compiledOutput: { ...OUTPUT, inputs: [], digest: sha256("[]") } } }, "output"],
    ["an output digest the build job did not record", { prebuilt: { compiledOutputDigest: sha256("other") } }, "output"],
    ["a build manifest of another backend", { build: { backend: "http://127.0.0.1:61235" } }, "origin"],
  ] as Array<[string, { build?: Record<string, unknown>; prebuilt?: Record<string, unknown> }, string]>)("builds locally for %s", (_, overrides, reason) => {
    const value = candidate(overrides);
    // A prebuilt record is written from the build manifest: keep the two consistent unless the case is about that link.
    if (overrides.build && !("buildManifestSha256" in (overrides.prebuilt ?? {}))) {
      value.buildManifestSha256 = sha256(JSON.stringify(value.build));
      value.prebuilt.buildManifestSha256 = value.buildManifestSha256;
    }
    const decision = decide(value);
    expect(decision.reuse).toBe(false);
    expect(decision.reuse ? "" : decision.reason).toContain(reason);
  });

  it("serves only files whose digest is the recorded output", () => {
    const value = candidate();
    expect(verifyInstalledOutput(value, OUTPUT)).toEqual({ reuse: true });
    const tampered = [OUTPUT_INPUTS[0], { ...OUTPUT_INPUTS[1], sha256: sha256("other") }];
    const decision = verifyInstalledOutput(value, { ...OUTPUT, inputs: tampered, digest: sha256(JSON.stringify(tampered)) });
    expect(decision).toMatchObject({ reuse: false, reason: expect.stringContaining("output digest") });
    expect(verifyInstalledOutput(value, { ...OUTPUT, inputs: OUTPUT_INPUTS.slice(0, 1), digest: sha256(JSON.stringify(OUTPUT_INPUTS.slice(0, 1))) }))
      .toMatchObject({ reuse: false });
  });
});

describe("prebuilt build download", () => {
  const directories: string[] = [];
  const temporary = () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-prebuilt-test-"));
    directories.push(directory);
    return directory;
  };
  afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });

  it("turns a missing or broken download into a reason to build, never an error", () => {
    expect(readPrebuiltCandidate(undefined)).toMatchObject({ reason: expect.stringContaining("no prebuilt") });
    expect(readPrebuiltCandidate("")).toMatchObject({ reason: expect.stringContaining("no prebuilt") });
    const empty = temporary();
    expect(readPrebuiltCandidate(path.join(empty, "absent"))).toMatchObject({ reason: expect.stringContaining("not downloaded") });
    expect(readPrebuiltCandidate(empty)).toMatchObject({ reason: expect.stringContaining("prebuilt.json") });
    fs.writeFileSync(path.join(empty, "prebuilt.json"), "{not json");
    expect(readPrebuiltCandidate(empty)).toMatchObject({ reason: expect.stringContaining("unreadable") });
    fs.writeFileSync(path.join(empty, "prebuilt.json"), JSON.stringify({ schemaVersion: PREBUILT_SCHEMA, buildDirectoryName: "../escape" }));
    expect(readPrebuiltCandidate(empty)).toMatchObject({ reason: expect.stringContaining("unreadable") });
  });

  it("reads a complete download and records which build manifest it carries", () => {
    const directory = temporary();
    const value = candidate();
    fs.mkdirSync(path.join(directory, "build"), { recursive: true });
    const bytes = JSON.stringify(value.build);
    fs.writeFileSync(path.join(directory, "build/manifest.json"), bytes);
    fs.writeFileSync(path.join(directory, "prebuilt.json"), JSON.stringify({ ...value.prebuilt, buildDirectoryName: "2026-11-24-build" }));
    const read = readPrebuiltCandidate(directory);
    expect("candidate" in read && read.candidate.buildManifestSha256).toBe(sha256(bytes));
    expect("candidate" in read && read.candidate.buildDirectoryName).toBe("2026-11-24-build");
  });

  it("transfers a Turbopack build between checkouts and resolves external packages from the receiving shard", async () => {
    const producer = fs.realpathSync(temporary());
    const receiver = fs.realpathSync(temporary());
    const download = temporary();
    const dist = ".build/tester-army/next";
    const location = "node_modules/@army/reader";
    const alias = `${dist}/${location}-0123456789abcdef`;
    for (const root of [producer, receiver]) {
      fs.mkdirSync(path.join(root, location), { recursive: true });
      fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ packages: { [location]: { version: "1.0.0" } } }));
      fs.writeFileSync(path.join(root, location, "package.json"), JSON.stringify({ name: "@army/reader", version: "1.0.0" }));
    }
    for (const file of ["BUILD_ID", "required-server-files.json", "build-manifest.json", "static/style.css", "server/app.js"]) {
      const output = path.join(producer, dist, file);
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, file);
    }
    const sourceAlias = path.join(producer, alias);
    fs.mkdirSync(path.dirname(sourceAlias), { recursive: true });
    const link = path.relative(path.dirname(sourceAlias), path.join(producer, location));
    fs.symlinkSync(link, sourceAlias, "dir");
    const compiledOutput = await buildOutputEvidence(producer);
    const value = candidate({ build: { compiledOutput } });
    const manifest = path.join(producer, "build", "manifest.json");
    fs.mkdirSync(path.dirname(manifest));
    fs.writeFileSync(manifest, JSON.stringify(value.build));
    packagePrebuiltBuild({ root: producer, out: download, buildManifestPath: manifest, anonKey: ANON_KEY,
      artifact: value.prebuilt.artifact, forbidden: [] });
    expect(fs.readdirSync(path.join(download, "next/node_modules/@army"))).toEqual([]);
    const read = readPrebuiltCandidate(download);
    if (!("candidate" in read)) throw new Error(read.reason);
    await installPrebuiltOutput(read.candidate, receiver);
    expect(fs.realpathSync(path.join(receiver, alias))).toBe(path.join(receiver, location));
    expect(verifyInstalledOutput(read.candidate, await buildOutputEvidence(receiver))).toEqual({ reuse: true });

    fs.writeFileSync(path.join(receiver, location, "package.json"), JSON.stringify({ name: "@army/reader", version: "2.0.0" }));
    await expect(buildOutputEvidence(receiver)).rejects.toThrow("version differs");
    await expect(installPrebuiltOutput(read.candidate, receiver)).rejects.toThrow("version differs");

    expect(installPrebuiltLocalRuntime(read.candidate, receiver)).toMatchObject({ reuse: false });

    fs.unlinkSync(sourceAlias);
    fs.symlinkSync(path.join(producer, "build"), sourceAlias, "dir");
    await expect(buildOutputEvidence(producer)).rejects.toThrow("Unexpected target");
  });

  it("carries MergeOne local beside the hosted build, without its cache, and refuses a server secret in it", async () => {
    const [producer, receiver, download] = [temporary(), temporary(), temporary()];
    const write = (file: string, content: string) => {
      fs.mkdirSync(path.dirname(path.join(producer, file)), { recursive: true });
      fs.writeFileSync(path.join(producer, file), content);
    };
    for (const dist of [".build/tester-army/next", LOCAL_RUNTIME_DIST]) {
      for (const file of ["BUILD_ID", "required-server-files.json", "build-manifest.json", "server/app/page.js", "static/app.js", "cache/turbopack/pack"]) {
        write(`${dist}/${file}`, `${dist}/${file}`);
      }
    }
    const value = candidate({ build: { compiledOutput: await buildOutputEvidence(producer) } });
    write("build/manifest.json", JSON.stringify(value.build));
    const localRuntime = await buildOutputEvidence(producer, LOCAL_RUNTIME_DIST);
    const pack = (forbidden: string[]) => packagePrebuiltBuild({ root: producer, out: download, buildManifestPath: path.join(producer, "build/manifest.json"),
      anonKey: ANON_KEY, artifact: value.prebuilt.artifact, forbidden, localRuntime });
    pack([]);
    const read = readPrebuiltCandidate(download);
    if (!("candidate" in read)) throw new Error(read.reason);
    expect(installPrebuiltLocalRuntime(read.candidate, receiver)).toEqual({ reuse: true });
    expect(await buildOutputEvidence(receiver, LOCAL_RUNTIME_DIST)).toEqual(localRuntime);
    expect(fs.existsSync(path.join(receiver, LOCAL_RUNTIME_DIST, "cache"))).toBe(false);
    expect(fs.existsSync(path.join(receiver, ".build/tester-army/next"))).toBe(false);
    expect(() => pack([`${LOCAL_RUNTIME_DIST}/static/app.js`])).toThrow("server secret");
  });

  it("installs the downloaded output beside the build cache and removes it again on refusal", async () => {
    const root = temporary();
    const download = temporary();
    const dist = path.join(root, ".build/tester-army/next");
    fs.mkdirSync(path.join(dist, "cache/webpack"), { recursive: true });
    fs.writeFileSync(path.join(dist, "cache/webpack/pack"), "cache");
    fs.mkdirSync(path.join(dist, "server"), { recursive: true });
    fs.writeFileSync(path.join(dist, "server/stale.js"), "stale");
    fs.mkdirSync(path.join(download, "next/server/app"), { recursive: true });
    fs.writeFileSync(path.join(download, "next/BUILD_ID"), "build-1");
    fs.writeFileSync(path.join(download, "next/server/app/page.js"), "page");
    fs.mkdirSync(path.join(download, "build"), { recursive: true });
    fs.writeFileSync(path.join(download, "build/manifest.json"), "{}");
    fs.writeFileSync(path.join(download, "build/build.log"), "log");
    // Files the build manifest does not list are never installed: not over the restored cache, not beside the output.
    fs.mkdirSync(path.join(download, "next/cache/webpack"), { recursive: true });
    fs.writeFileSync(path.join(download, "next/cache/webpack/pack"), "foreign cache");
    fs.writeFileSync(path.join(download, "next/server/extra.js"), "extra");

    await installPrebuiltOutput({ directory: download, buildDirectoryName: "2026-11-24-build", build: { compiledOutput: OUTPUT } }, root);
    expect(fs.readFileSync(path.join(dist, "BUILD_ID"), "utf8")).toBe("build-1");
    expect(fs.readFileSync(path.join(dist, "server/app/page.js"), "utf8")).toBe("page");
    expect(fs.existsSync(path.join(dist, "server/stale.js"))).toBe(false);
    expect(fs.existsSync(path.join(dist, "server/extra.js"))).toBe(false);
    expect(fs.readFileSync(path.join(dist, "cache/webpack/pack"), "utf8")).toBe("cache");
    // The retained evidence keeps the manifest and log of the build it served.
    expect(fs.readFileSync(path.join(root, ".e2e/army/recipes/builds/2026-11-24-build/manifest.json"), "utf8")).toBe("{}");
    expect(fs.readFileSync(path.join(root, ".e2e/army/recipes/builds/2026-11-24-build/build.log"), "utf8")).toBe("log");

    removeInstalledOutput(root, "2026-11-24-build");
    expect(fs.readdirSync(dist)).toEqual(["cache"]);
    expect(fs.existsSync(path.join(root, ".e2e/army/recipes/builds/2026-11-24-build"))).toBe(false);
  });
});

// A shard that was given a downloaded build and builds anyway says so as a run annotation: if every shard refuses (a CLI
// bump that changes the anon key or the ports), the run costs more than before without a red. A build job that published
// nothing is already visible in its own job: its absence stays a log line.
describe("prebuilt build refusal warning", () => {
  const directories: string[] = [];
  afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });
  const downloaded = () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-prebuilt-warning-"));
    directories.push(directory);
    fs.writeFileSync(path.join(directory, "prebuilt.json"), "{}");
    return directory;
  };

  it("warns when a downloaded build is refused, with the reason", () => {
    const warning = prebuiltRefusalWarning(downloaded(), { reuse: false, reason: "the build's anon key differs from this stack's" });
    expect(warning).toBe("::warning title=Army build not reused::the build's anon key differs from this stack's");
  });

  it("keeps the annotation on one line", () => {
    expect(prebuiltRefusalWarning(downloaded(), { reuse: false, reason: "first\nsecond 100%" }))
      .toBe("::warning title=Army build not reused::first%0Asecond 100%25");
  });

  it("says nothing when the build is reused", () => {
    expect(prebuiltRefusalWarning(downloaded(), { reuse: true })).toBeUndefined();
  });

  it("says nothing when no build was downloaded", () => {
    const refused = { reuse: false, reason: "the prebuilt build was not downloaded" } as const;
    expect(prebuiltRefusalWarning(undefined, refused)).toBeUndefined();
    expect(prebuiltRefusalWarning("", refused)).toBeUndefined();
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "army-prebuilt-warning-"));
    directories.push(empty);
    expect(prebuiltRefusalWarning(path.join(empty, "absent"), refused)).toBeUndefined();
    expect(prebuiltRefusalWarning(empty, refused)).toBeUndefined();
  });
});

describe("prebuilt build installation", () => {
  const directories: string[] = [];
  afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });
  const temporary = () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-prebuilt-install-"));
    directories.push(directory);
    return directory;
  };

  it.each([
    ["a path outside the dist directory", ".build/tester-army/other/BUILD_ID"],
    ["a path that climbs out", ".build/tester-army/next/../../../escape.js"],
    ["a listed file the download lacks", ".build/tester-army/next/server/missing.js"],
  ])("refuses %s", async (_, listed) => {
    const root = temporary();
    const download = temporary();
    fs.mkdirSync(path.join(download, "next"), { recursive: true });
    fs.writeFileSync(path.join(download, "next/BUILD_ID"), "build-1");
    const inputs = [{ path: ".build/tester-army/next/BUILD_ID" }, { path: listed }];
    await expect(installPrebuiltOutput({ directory: download, buildDirectoryName: "b", build: { compiledOutput: { inputs } } }, root))
      .rejects.toThrow();
    expect(fs.existsSync(path.join(root, "escape.js"))).toBe(false);
  });
});

describe("whether a calc-v3 run needs the production build", () => {
  it("builds only for a selection with a production phase", () => {
    expect(calcV3NeedsProductionBuild([])).toBe(false);
    expect(calcV3NeedsProductionBuild(["journeys"])).toBe(true);
    expect(calcV3NeedsProductionBuild(["all"])).toBe(true);
    expect(calcV3NeedsProductionBuild(["mobile"])).toBe(true);
  });
});

describe("Army build environment", () => {
  it("skips redundant JS tsc in CI by default while honoring explicit opt-out and local runs", () => {
    const ciEnv = armyBuildEnvironment({ CI: "1", PATH: "/usr/bin" });
    expect(ciEnv).toMatchObject({
      E2E_ARMY: "1",
      MERGEONE_SKIP_BUILD_TYPECHECK: "1",
      NEXT_TELEMETRY_DISABLED: "1",
      PERFORMANCE_BUILD_DIR: ".build/tester-army/next",
    });
    expect(ciEnv.NODE_OPTIONS).toContain("--max-old-space-size=");

    expect(armyBuildEnvironment({ CI: "true" }).MERGEONE_SKIP_BUILD_TYPECHECK).toBe("1");
    expect(armyBuildEnvironment({ CI: "1", MERGEONE_SKIP_BUILD_TYPECHECK: "  " }).MERGEONE_SKIP_BUILD_TYPECHECK).toBe("1");
    expect(armyBuildEnvironment({ CI: "1", MERGEONE_SKIP_BUILD_TYPECHECK: "0" }).MERGEONE_SKIP_BUILD_TYPECHECK).toBe("0");

    expect(armyBuildEnvironment({ PATH: "/usr/bin" }).MERGEONE_SKIP_BUILD_TYPECHECK).toBeUndefined();
    expect(armyBuildEnvironment({ CI: "0" }).MERGEONE_SKIP_BUILD_TYPECHECK).toBeUndefined();
    expect(armyBuildEnvironment({ CI: "false" }).MERGEONE_SKIP_BUILD_TYPECHECK).toBeUndefined();
    expect(armyBuildEnvironment({ MERGEONE_SKIP_BUILD_TYPECHECK: "1" }).MERGEONE_SKIP_BUILD_TYPECHECK).toBe("1");
  });
});

// The workflow side: one build job per Army workflow, beside its plan; every sharded job waits for it, never fails or
// skips because of it, downloads its artifact without failing and hands it to the runner.
describe("prebuilt build workflow wiring", () => {
  const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
  const jobBlocks = (workflow: string) => {
    const body = workflow.slice(workflow.search(/^jobs:\s*$/mu));
    const parts = body.split(/^ {2}([A-Za-z0-9_-]+):\s*$/mu).slice(1);
    const jobs: Record<string, string> = {};
    for (let index = 0; index < parts.length; index += 2) jobs[parts[index]] = parts[index + 1];
    return jobs;
  };
  const steps = (job: string) => job.split(/^\s+- name:/mu).slice(1);
  const step = (job: string, name: string) => {
    const found = steps(job).filter((value) => value.trimStart().startsWith(name));
    expect(found, name).toHaveLength(1);
    return found[0];
  };
  /** The block scalar of a step's `run: |`. */
  const runScript = (value: string) => {
    const lines = value.split("\n");
    const start = lines.findIndex((line) => /^\s+run: \|$/u.test(line));
    const indent = lines[start + 1].search(/\S/u);
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (line.trim() && line.search(/\S/u) < indent) break;
      body.push(line.slice(indent));
    }
    return body.join("\n");
  };
  it.each([undefined, 0, 1, 2, 3, 4])("joins both build waves and preserves the result of step %s", async (failure) => {
    const started: number[] = [];
    const finished = new Set<number>();
    const result = await runBuildRecipe(async (args: string[]) => {
      const i = buildCommands.indexOf(args);
      started.push(i);
      if (i > 1) expect(finished.has(0) && finished.has(1)).toBe(true);
      await Promise.resolve();
      expect(started).toContain(i < 2 ? 1 : 4);
      finished.add(i);
      return { step: { args, exitCode: i === failure ? 27 : 0 }, log: String(i) };
    }, true);
    const order = failure === 0 || failure === 1 ? [0, 1] : [0, 1, 2, 3, 4];
    expect(started).toEqual(order);
    expect([...finished]).toEqual(order);
    expect(result.steps.map((entry: { args: string[] }) => entry.args)).toEqual(order.map(i => buildCommands[i]));
    expect(result.log).toBe(order.join(""));
    expect(result.exitCode).toBe(failure === undefined ? 0 : 27);
  });

  const workflows = [
    { file: ".github/workflows/e2e-army-critical.yml", build: "army-build", plan: "army-select", units: ["army-critical-shard", "army-takeoff-shard"], selects: false },
    { file: ".github/workflows/e2e-army-calc-v3.yml", build: "army-calc-v3-build", plan: "army-calc-v3-plan", units: ["army-calc-v3-group"], selects: true },
    { file: ".github/workflows/e2e-army-full.yml", build: "army-full-build", plan: "army-full-plan", units: ["army-full-shard"], selects: false },
  ];

  it.each(workflows)("builds once in $build, beside the plan, and publishes it for one day", ({ file, build, selects }) => {
    const job = jobBlocks(read(file))[build];
    expect(job).toBeDefined();
    expect(job).not.toMatch(/^ {4}needs:/mu);
    expect(job).toContain("\n      built: ${{ steps.published.outputs.built }}\n");
    expect(steps(job)[0]).toMatch(/^\s+id: target_guard$/mu);
    const run = step(job, "Build the production application once for this run");
    const command = 'node --import tsx scripts/tester-army/army-build.ts --out "$RUNNER_TEMP/army-prebuilt"';
    if (build === "army-build") {
      const start = step(job, "Start the private build stack during cache restoration");
      expect(start).toContain("github.event_name == 'pull_request' && steps.need.outputs.build == 'true'");
      expect(start).toContain(`ARMY_BUILD_BARRIER="$work/ready" ${command} || status=$?`);
      expect(job.indexOf(start)).toBeGreaterThan(job.indexOf("Restore Supabase native stack cache"));
      expect(job.indexOf(start)).toBeLessThan(job.indexOf("Restore the Army Next build cache"));
      expect(job.indexOf(run)).toBeGreaterThan(job.indexOf("Restore the Army Next build cache"));
      expect(run).toContain(`exec ${command}`);
      expect(run).toContain('touch "$WORK/ready"');
      expect(run).toContain('[[ "$(cat "$WORK/status")" == 0 ]]');
    } else expect(run).toContain(`run: ${command}`);
    expect(run.includes("steps.need.outputs.build == 'true'")).toBe(selects || build === "army-build");
    const upload = step(job, "Publish the production build to this run's jobs");
    expect(upload).toContain("if: steps.build.outcome == 'success'");
    expect(upload).toContain(`\n          name: ${file.includes("calc-v3") ? "army-calc-v3-prebuilt-build" : "army-prebuilt-build"}\n`);
    expect(upload).toContain("\n          path: ${{ runner.temp }}/army-prebuilt\n");
    expect(upload).toContain("\n          retention-days: 1\n");
    expect(upload).toContain("\n          overwrite: true\n");
    // The build keeps the Next build cache main saved.
    expect(step(job, "Restore the Army Next build cache"))
      .toContain("\n            .build/tester-army/next/cache/turbopack\n            .build/tester-army/local/next/cache/turbopack\n");
    // The output is offered only once it is published.
    const steps_ = steps(job).map((value) => value.trimStart().split("\n")[0]);
    expect(steps_.indexOf("Offer the build to this run's jobs")).toBe(steps_.indexOf("Publish the production build to this run's jobs") + 1);
  });

  it.each(workflows)("keeps the run green when $build fails, and says so", ({ file, build }) => {
    const job = jobBlocks(read(file))[build];
    // A failed build job only makes the shards build: the run's conclusion stays theirs (ci-night-alert reads it).
    expect(job).toMatch(/^ {4}continue-on-error: true$/mu);
    // A hung build fails its step before the job's own timeout, so the warning below still runs.
    const jobTimeout = Number(/^ {4}timeout-minutes: (\d+)$/mu.exec(job)?.[1]);
    const buildTimeout = Number(/^ {8}timeout-minutes: (\d+)$/mu.exec(step(job, "Build the production application once for this run"))?.[1]);
    expect(buildTimeout).toBeGreaterThan(0);
    expect(buildTimeout).toBeLessThan(jobTimeout);
    const all = steps(job);
    const warn = all[all.length - 1];
    expect(warn.trimStart()).toMatch(/^Warn that the shards build the application themselves\n/u);
    expect(warn).toMatch(/^ {8}if: failure\(\)$/mu);
    expect(warn).toContain("::warning title=Army build failed::");
  });

  it.each(workflows)("makes the jobs using the shared build of $file tolerate its absence and hand it to the runner", ({ file, build, plan, units }) => {
    const jobs = jobBlocks(read(file));
    for (const name of units) {
      const unit = jobs[name];
      expect(unit, name).toMatch(new RegExp(`^ {4}needs: \\[${plan}, ${build}\\]$`, "mu"));
      // !cancelled(): a failed build job never skips a shard; the plan alone decides.
      const condition = /^ {4}if: (.*)$/mu.exec(unit)?.[1] ?? "";
      expect(condition, name).toMatch(/^\$\{\{ !cancelled\(\) && /u);
      expect(condition, name).toContain(`needs.${plan}.result == 'success'`);
      expect(condition, name).not.toContain(build);
      const download = step(unit, "Download the production build of this run");
      expect(download).toMatch(/^\s+id: prebuilt$/mu);
      if (name === "army-critical-shard" || name === "army-takeoff-shard") {
        expect(unit).toContain(`ARMY_SHARED_BUILD_AVAILABLE: \${{ needs.${build}.outputs.built }}`);
        expect(download).toContain("if: env.ARMY_SHARED_BUILD_AVAILABLE == 'true'");
      } else {
        expect(download).toContain(`if: needs.${build}.outputs.built == 'true'`);
      }
      expect(download).toMatch(/^\s+continue-on-error: true$/mu);
      expect(download).toContain("uses: actions/download-artifact@");
      expect(download).toContain(`\n          name: ${file.includes("calc-v3") ? "army-calc-v3-prebuilt-build" : "army-prebuilt-build"}\n          path: \${{ runner.temp }}/army-prebuilt\n`);
      expect(step(unit, "Restore the Army Next build cache")).toContain("if: steps.prebuilt.outcome != 'success'");
      const order = steps(unit).map((value) => value.trimStart().split("\n")[0]);
      expect(order.indexOf("Download the production build of this run")).toBeLessThan(order.indexOf("Restore the Army Next build cache"));
      const journeys = step(unit, "Run native database and TesterArmy");
      // Only a verified archive reaches the PR runner.
      expect(journeys).toContain(!file.endsWith("e2e-army-full.yml")
        ? "\n          ARMY_PREBUILT_BUILD_DIR: ${{ (github.event_name != 'pull_request' || steps.pr_build.outputs.verified == 'true') && format('{0}/army-prebuilt', runner.temp) || '' }}\n"
        : "\n          ARMY_PREBUILT_BUILD_DIR: ${{ runner.temp }}/army-prebuilt\n");
      // The Next build cache is saved by the job that builds once, never by a shard.
      expect(unit).not.toContain("Save the Army Next build cache");
    }
    // The development job of the Full campaign runs next dev: it neither waits for nor reads the build.
    if (jobs["army-full-development"]) {
      expect(jobs["army-full-development"]).toMatch(/^ {4}needs: army-full-plan$/mu);
      expect(jobs["army-full-development"]).not.toContain("army-prebuilt");
    }
  });

  // The shell of each "need" step, with git and node stubbed: what makes a run build, or not.
  const directories: string[] = [];
  afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });
  function runNeed(script: string, env: Record<string, string>, stubs: { git: string; node: string }) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "army-build-need-"));
    directories.push(directory);
    fs.writeFileSync(path.join(directory, "git"), `#!/bin/sh\n${stubs.git}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(directory, "node"), `#!/bin/sh\n${stubs.node}\n`, { mode: 0o755 });
    const output = path.join(directory, "github-output");
    fs.writeFileSync(output, "");
    const result = spawnSync("bash", ["-c", script], { cwd: directory, encoding: "utf8",
      env: { NODE_ENV: "test", PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`, RUNNER_TEMP: directory, GITHUB_OUTPUT: output, ...env } });
    expect(result.status, result.stderr).toBe(0);
    return fs.readFileSync(output, "utf8").trim();
  }

  it.skipIf(process.platform === "win32")("refuses a failed, missing or malformed producer status", () => {
    const job = jobBlocks(read(".github/workflows/e2e-army-critical.yml"))["army-build"];
    const script = runScript(step(job, "Build the production application once for this run"));
    expect(step(job, "Stop the private producer")).toContain('kill -TERM -- "-$WORKER"');
    for (const status of [undefined, "", "error", "1", "0"]) {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "army-status-"));
      directories.push(work);
      fs.writeFileSync(path.join(work, "build.log"), "private stack finished");
      if (status !== undefined) fs.writeFileSync(path.join(work, "status"), status);
      const run = spawnSync("bash", ["-ec", script], {
        encoding: "utf8", timeout: 25_000,
        env: { NODE_ENV: "test", PATH: process.env.PATH, WORK: work, WORKER: "99999999" },
      });
      expect(run.status, run.stderr).toBe(status === "0" ? 0 : 1);
      expect(run.stdout).toContain("private stack finished");
      if (status === undefined) expect(run.stdout).toContain("exited without reporting a result");
    }
  });

  it("shares one PR producer across the three suites and overlaps the private stacks with it", () => {
    const job = jobBlocks(read(".github/workflows/e2e-army-critical.yml"))["army-build"];
    const calc = jobBlocks(read(".github/workflows/e2e-army-calc-v3.yml"))["army-calc-v3-build"];
    expect(calc).toMatch(/^ {4}if: github\.event_name != 'pull_request'$/mu);
    expect(job).not.toMatch(/^ {4}needs:/mu);
    const draft = step(job, "Avoid rebuilding an already qualified draft");
    expect(draft).toContain("github.event.action == 'ready_for_review'");
    expect(draft).toContain("CALLER: e2e-army-critical.yml");
    expect(draft).toContain("github.event.repository.private == false");
    expect(draft).not.toContain("GITHUB_TOKEN");
    expect(draft).toContain("run: |");
    const trusted = "git diff --quiet --no-ext-diff HEAD^1 HEAD -- .github scripts/ci-pr-qualification.mjs scripts/ci-main-proof.mjs";
    expect(draft).toContain(`if ${trusted}; then`);
    expect(draft).toContain("node scripts/ci-pr-qualification.mjs");
    expect(draft.indexOf(trusted)).toBeLessThan(draft.indexOf("node scripts/ci-pr-qualification.mjs"));
    expect(step(job, "Check for a production consumer on this merge")).toContain("steps.qualified.outputs.source == ''");
    expect(job).not.toContain("needs.army-pr-scope");
    // Drafts that cannot qualify can still warm the verified build.
    expect(job).not.toContain("needs.proof.outputs.prepare");
    expect(job).not.toContain("github.event.pull_request.draft ==");
    const jobs = jobBlocks(read(".github/workflows/e2e-army-critical.yml"));
    expect(jobs["army-pr-scope"]).not.toContain("needs: proof");
    for (const name of ["army-critical-pr-first", "army-takeoff-pr-first"]) {
      expect(jobs[name]).toContain("needs.proof.outputs.source == ''");
      expect(jobs[name]).not.toContain("needs.army-build");
    }
    expect(job).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(step(job, "Checkout")).toContain("github.event_name == 'pull_request' && 2 || 1");
    const check = step(job, "Check for a production consumer on this merge");
    expect(check).toContain("id: need");
    expect(check).toContain("env: *scope-inputs");
    expect(check).toContain("pr-first-shard.ts build");
    for (const name of ["Restore node_modules cache", "Restore npm cache for installation", "Install dependencies",
      "Restore Supabase native stack cache", "Restore the Army Next build cache", "Build the production application once for this run"]) {
      expect(step(job, name)).toContain("github.event_name != 'pull_request' || steps.need.outputs.build == 'true'");
    }
    expect(step(job, "Package the PR build for its merge tree")).toContain("steps.build.outcome == 'success'");
    expect(job).toContain("Army PR build ${{ github.event.number }} ${{ steps.bundle.outputs.base }} ${{ steps.bundle.outputs.tree }} ${{ steps.bundle.outputs.sha256 }}");
    // The runner starts that build before yielding, for the critical and the takeoff (full) suites alike.
    const runner = read("scripts/run-tester-army-ci.ts");
    expect(runner).toContain('const buildsForPrStack = (suite === "critical" || suite === "full" || suite === "calc-v3") && process.env.GITHUB_EVENT_NAME === "pull_request" &&\n    !process.env.ARMY_PREBUILT_BUILD_DIR;');
  });

  it.skipIf(process.platform === "win32")("builds for calc-v3 only when a selected phase runs under next start", () => {
    const script = runScript(step(jobBlocks(read(".github/workflows/e2e-army-calc-v3.yml"))["army-calc-v3-build"], "Decide whether a selected phase needs the production build"));
    // The plan stub writes phases as select-calc-v3.ts does; the real decision then reads them.
    const node = (phases: string, exit = 0) => [
      'case "$*" in',
      `  *select-calc-v3.ts*) printf 'phases=%s\\n' '${phases}' >> "$GITHUB_OUTPUT"; exit ${exit} ;;`,
      `  *) exec "${process.execPath}" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "${path.join(process.cwd(), "scripts/tester-army/prebuilt-build.ts")}" "$3" "$4" ;;`,
      "esac",
    ].join("\n");
    expect(runNeed(script, {}, { git: "exit 1", node: node('["journeys","mobile"]') })).toBe("build=true");
    expect(runNeed(script, {}, { git: "exit 1", node: node("[]") })).toBe("build=false");
    expect(runNeed(script, {}, { git: "exit 1", node: node("[]", 1) })).toBe("build=true");
  });
});
