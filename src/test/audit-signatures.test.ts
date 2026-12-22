import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";

import { describe, expect, it, vi } from "vitest";

import {
  createSignatureAuditCache,
  SIGNATURE_CACHE_RELATIVE_PATH,
  SIGNATURE_CACHE_TTL_MS,
  SIGNATURE_RECEIPT_ENV,
} from "../../scripts/audit-signature-cache.mjs";
import { reuseVerifiedTrustRoot } from "../../scripts/audit-signature-trust.mjs";
import { runSignatureAudit } from "../../scripts/audit-signatures.mjs";

const unreadableAttestation = (pkg: string) =>
  "npm error code FETCH_ERROR\n" +
  `npm error invalid json response body at https://registry.npmjs.org/-/npm/v1/attestations/${pkg} reason: Unexpected token 'O'\n`;
const malformedAttestation = unreadableAttestation("@example%2ffixture@1.0.0");
const invalidSignature = "1 package has an invalid registry signature\n";
const otherFetchError =
  "npm error code FETCH_ERROR\n" +
  "npm error invalid json response body at https://registry.npmjs.org/@example%2ffixture reason: Unexpected token 'O'\n";
const npmError = (code: string) => `npm error code ${code}\nnpm error request to https://registry.npmjs.org failed\n`;

type Run = { status: number; stderr: string };
const ok: Run = { status: 0, stderr: "" };
const fail = (stderr: string): Run => ({ status: 1, stderr });

async function audit(runs: Run[]) {
  const calls: string[][] = [];
  const waits: number[] = [];
  let stderr = "";
  const exit = await runSignatureAudit({
    audit: (extraArgs: string[]) => {
      calls.push(extraArgs);
      const run = runs[calls.length - 1];
      if (!run) throw new Error(`unexpected npm run ${calls.length}`);
      return run;
    },
    sleep: async (ms: number) => {
      waits.push(ms);
    },
    writeError: (text: string) => {
      stderr += text;
    },
  });
  return { calls, waits, stderr, exit };
}

const retry = ["--prefer-online"];

describe("npm signature audit", () => {
  it("uses fresh TUF inputs after the trust bytes change or the timestamp expires", async () => {
    const cachePath = realpathSync(mkdtempSync(join(tmpdir(), "mergeone-tuf-inputs-")));
    const mirror = join(cachePath, "tuf-repo-cdn.sigstore.dev");
    const timestamp = join(mirror, "timestamp.json");
    const target = join(mirror, "targets", "trusted_root.json");
    const now = Date.parse("2026-01-01T00:00:00Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      mkdirSync(join(mirror, "targets"), { recursive: true });
      const expires = new Date(now + 1_000).toISOString();
      const roles = JSON.stringify({ signed: { expires, targets: { "trusted_root.json": {} } } });
      for (const role of ["root", "timestamp", "snapshot", "targets"]) writeFileSync(join(mirror, `${role}.json`), roles);
      writeFileSync(target, "first trust root");
      let verified = 0;
      const verifier = () => reuseVerifiedTrustRoot(async () => {
        verified += 1;
        const signed = JSON.parse(readFileSync(timestamp, "utf8")).signed;
        if (Date.now() >= Date.parse(signed.expires)) throw new Error("TUF timestamp expired");
        return { root: readFileSync(target) };
      });
      const options = { cachePath, forceCache: true };

      // The receipt covers every folder above the cache, the shared temporary folder included. Another test file that
      // creates something there during the first check rightly costs the receipt: start again on a quiet moment (#1539).
      const check = await vi.waitFor(async () => {
        verified = 0;
        const attempt = verifier();
        const first = await attempt(options);
        first.root.fill(0);
        expect((await attempt(options)).root).toEqual(Buffer.from("first trust root"));
        expect(verified).toBe(1);
        return attempt;
      }, { timeout: 4_000, interval: 10 });

      writeFileSync(target, "changed trust root");
      expect((await check(options)).root).toEqual(Buffer.from("changed trust root"));
      expect(verified).toBe(2);

      clock.mockReturnValue(Date.parse(expires));
      await expect(check(options)).rejects.toThrow("TUF timestamp expired");
    } finally {
      clock.mockRestore();
      rmSync(cachePath, { recursive: true, force: true });
    }
  });

  it("passes on a readable first answer without waiting", async () => {
    const result = await audit([ok]);
    expect(result).toEqual({ calls: [[]], waits: [], stderr: "", exit: 0 });
  });

  it("waits longer before each new attempt after unreadable attestations", async () => {
    const result = await audit([fail(malformedAttestation), fail(malformedAttestation), ok]);
    expect(result.calls).toEqual([[], retry, retry]);
    expect(result.waits).toEqual([15_000, 30_000]);
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain(
      "Signature audit attempt 1 of 4 got no readable registry answer (FETCH_ERROR); waiting 15 s before attempt 2 of 4.",
    );
    expect(result.stderr).toContain("attempt 2 of 4 got no readable registry answer (FETCH_ERROR); waiting 30 s");
  });

  it("fails after four unreadable answers and shows the last one", async () => {
    const last = unreadableAttestation("@example%2flast@2.0.0");
    const result = await audit([
      fail(malformedAttestation),
      fail(malformedAttestation),
      fail(malformedAttestation),
      fail(last),
    ]);
    expect(result.calls).toEqual([[], retry, retry, retry]);
    expect(result.waits).toEqual([15_000, 30_000, 60_000]);
    expect(result.exit).toBe(1);
    expect(result.stderr.endsWith(last)).toBe(true);
  });

  it("fails at once on an invalid signature", async () => {
    const result = await audit([fail(invalidSignature)]);
    expect(result).toEqual({ calls: [[]], waits: [], stderr: invalidSignature, exit: 1 });
  });

  it("stops on an invalid signature found after an unreadable attestation", async () => {
    const result = await audit([fail(malformedAttestation), fail(invalidSignature), ok]);
    expect(result.calls).toEqual([[], retry]);
    expect(result.waits).toEqual([15_000]);
    expect(result.exit).toBe(1);
    expect(result.stderr.endsWith(invalidSignature)).toBe(true);
  });

  it.each([
    { code: "E503", attempts: 2 },
    { code: "ECONNRESET", attempts: 2 },
    { code: "ETIMEDOUT", attempts: 2 },
    { code: "E404", attempts: 1 },
  ])("retries npm error $code only when it is a transport failure", async ({ code, attempts }) => {
    const result = await audit([fail(npmError(code)), ok]);
    expect(result.calls).toHaveLength(attempts);
    expect(result.exit).toBe(attempts === 2 ? 0 : 1);
  });

  it("runs npm once and fails on a fetch error outside attestations", () => {
    const folder = mkdtempSync(join(tmpdir(), "mergeone-signature-audit-"));
    try {
      const callsFile = join(folder, "calls.jsonl");
      const fakeNpm = join(folder, "npm-cli.cjs");
      writeFileSync(callsFile, "");
      writeFileSync(fakeNpm, String.raw`
        const { appendFileSync } = require("node:fs");
        appendFileSync(process.env.MERGEONE_SIGNATURE_AUDIT_CALLS, JSON.stringify(process.argv.slice(2)) + "\n");
        process.stderr.write(process.env.MERGEONE_SIGNATURE_AUDIT_ERROR);
        process.exitCode = 1;
      `);

      const result = spawnSync(process.execPath, ["scripts/audit-signatures.mjs"], {
        encoding: "utf8",
        env: {
          ...process.env,
          npm_execpath: fakeNpm,
          MERGEONE_SIGNATURE_AUDIT_CALLS: callsFile,
          MERGEONE_SIGNATURE_AUDIT_ERROR: otherFetchError,
        },
      });

      const calls = readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      expect(calls, result.stderr).toEqual([["audit", "signatures", "--color=false"]]);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toBe(otherFetchError);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("verifies with the scoped registry key and forwards a signature rejection", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mergeone-signature-worker-"));
    let worker: Worker | undefined;
    try {
      const source = join(folder, "registry-verifier.cjs");
      writeFileSync(source, String.raw`
        const { verify } = require("node:crypto");
        module.exports = class {
          verifySignatures(name, version, registry) {
            const [key] = this.buildRegistryConfig(registry)[registry];
            const { integrity, signature } = this.npm.flatOptions;
            const content = Buffer.from(name + "@" + version + ":" + integrity);
            if (!verify("sha256", content, key.pem, Buffer.from(signature, "base64"))) {
              throw Object.assign(new Error("Fixture signature does not match"), { code: "EINTEGRITYSIGNATURE", integrity });
            }
            return { integrity, keyId: key.id };
          }
        };
      `);
      const activeWorker = new Worker(new URL("../../scripts/audit-signature-workers.mjs", import.meta.url), {
        workerData: { source },
      });
      worker = activeWorker;
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const registry = "https://registry.example.invalid/";
      const registryConfig = { [registry]: [{ id: "fixture-key", pem: publicKey.export({ type: "spki", format: "pem" }) }] };
      const signature = sign("sha256", Buffer.from("fixture@1.2.3:integrity-good"), privateKey).toString("base64");
      async function verify(id: number, integrity: string) {
        const reply = once(activeWorker, "message");
        activeWorker.postMessage({ id, name: "fixture", version: "1.2.3", registry, registryConfig, options: { integrity, signature } });
        const [result] = await reply;
        return result;
      }
      await expect(verify(1, "integrity-good")).resolves.toEqual({
        id: 1, result: { integrity: "integrity-good", keyId: "fixture-key" },
      });
      await expect(verify(2, "integrity-bad")).resolves.toMatchObject({
        id: 2, error: { code: "EINTEGRITYSIGNATURE", integrity: "integrity-bad" },
      });
    } finally {
      await worker?.terminate();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("reuses a local verification receipt on unchanged lockfile and invalidates on lockfile, installed tree, script, or TTL changes", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mergeone-signature-cache-"));
    try {
      const lockfile = join(folder, "package-lock.json");
      const installedLockfile = join(folder, "node_modules", ".package-lock.json");
      const scriptFile = join(folder, "audit-script.mjs");
      const fakeNpm = join(folder, "npm-cli.cjs");
      mkdirSync(join(folder, "node_modules"), { recursive: true });
      writeFileSync(lockfile, '{"lockfileVersion":3,"packages":{}}\n');
      writeFileSync(installedLockfile, '{"lockfileVersion":3,"packages":{"node_modules/a":{"version":"1.0.0"}}}\n');
      writeFileSync(scriptFile, "export const v = 1;\n");
      writeFileSync(fakeNpm, "// fake npm\n");

      let currentNow = Date.parse("2026-06-01T12:00:00.000Z");
      const runWithCache = async () => {
        const calls: string[][] = [];
        let stdout = "";
        const cache = createSignatureAuditCache({
          env: {},
          npmCli: fakeNpm,
          rootDirectory: folder,
          scriptPaths: [scriptFile],
          now: () => currentNow,
        });
        const exit = await runSignatureAudit({
          audit: (extraArgs: string[]) => {
            calls.push(extraArgs);
            return ok;
          },
          cache,
          sleep: async () => {},
          writeError: () => {},
          writeOut: (text: string) => {
            stdout += text;
          },
        });
        return { calls, stdout, exit };
      };

      const first = await runWithCache();
      expect(first.exit).toBe(0);
      expect(first.calls).toEqual([[]]);
      const receipt = JSON.parse(readFileSync(join(folder, SIGNATURE_CACHE_RELATIVE_PATH), "utf8"));
      expect(receipt.verifiedAt).toBe("2026-06-01T12:00:00.000Z");

      // Same inputs within TTL -> cache hit, npm is not invoked.
      currentNow += 60_000;
      const second = await runWithCache();
      expect(second.exit).toBe(0);
      expect(second.calls).toEqual([]);
      expect(second.stdout).toContain("Signature audit reused for identical lockfile (verified 2026-06-01T12:00:00.000Z");

      // Lockfile change invalidates receipt.
      writeFileSync(lockfile, '{"lockfileVersion":3,"packages":{"a":{}}}\n');
      const afterLockChange = await runWithCache();
      expect(afterLockChange.exit).toBe(0);
      expect(afterLockChange.calls).toEqual([[]]);

      // Installed tree (node_modules/.package-lock.json) change invalidates receipt even if package-lock.json is unchanged.
      writeFileSync(installedLockfile, '{"lockfileVersion":3,"packages":{"node_modules/a":{"version":"2.0.0"}}}\n');
      const afterInstalledChange = await runWithCache();
      expect(afterInstalledChange.exit).toBe(0);
      expect(afterInstalledChange.calls).toEqual([[]]);

      // Script change invalidates receipt.
      writeFileSync(scriptFile, "export const v = 2;\n");
      const afterScriptChange = await runWithCache();
      expect(afterScriptChange.exit).toBe(0);
      expect(afterScriptChange.calls).toEqual([[]]);

      // TTL expiry invalidates receipt.
      currentNow += SIGNATURE_CACHE_TTL_MS;
      const afterExpiry = await runWithCache();
      expect(afterExpiry.exit).toBe(0);
      expect(afterExpiry.calls).toEqual([[]]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  // TI-791: the registry sometimes answers "OK" instead of JSON on an attestation for
  // longer than the four attempts last. A checkout stands for the repository, a
  // separate folder for the runner's temporary directory that holds the receipt.
  function ciRunner() {
    const checkout = realpathSync(mkdtempSync(join(tmpdir(), "mergeone-signature-ci-checkout-")));
    const runnerTemp = realpathSync(mkdtempSync(join(tmpdir(), "mergeone-signature-ci-temp-")));
    const lockfile = join(checkout, "package-lock.json");
    const fakeNpm = join(checkout, "npm-cli.cjs");
    const scriptFile = join(checkout, "audit-script.mjs");
    const receiptFile = join(runnerTemp, "signature-audit", "receipt.json");
    const outputFile = join(runnerTemp, "github-output");
    writeFileSync(lockfile, '{"lockfileVersion":3,"packages":{}}\n');
    writeFileSync(fakeNpm, "// fake npm\n");
    writeFileSync(scriptFile, "export const v = 1;\n");
    writeFileSync(outputFile, "");
    let now = Date.parse("2026-12-08T03:00:00.000Z");
    return {
      checkout,
      lockfile,
      receiptFile,
      advance: (ms: number) => {
        now += ms;
      },
      receipt: () => JSON.parse(readFileSync(receiptFile, "utf8")) as Record<string, string>,
      outputs: () => readFileSync(outputFile, "utf8"),
      freshOutputs: () => readFileSync(outputFile, "utf8").split("\n").filter((line) => line === "receipt=fresh").length,
      cleanup: () => {
        rmSync(checkout, { recursive: true, force: true });
        rmSync(runnerTemp, { recursive: true, force: true });
      },
      async audit(runs: Run[], runId = "48000000001") {
        const calls: string[][] = [];
        const waits: number[] = [];
        let stderr = "";
        let stdout = "";
        const exit = await runSignatureAudit({
          audit: (extraArgs: string[]) => {
            calls.push(extraArgs);
            const run = runs[calls.length - 1];
            if (!run) throw new Error(`unexpected npm run ${calls.length}`);
            return run;
          },
          cache: createSignatureAuditCache({
            env: { CI: "1", GITHUB_ACTIONS: "true", GITHUB_OUTPUT: outputFile, GITHUB_RUN_ID: runId, [SIGNATURE_RECEIPT_ENV]: receiptFile },
            npmCli: fakeNpm,
            rootDirectory: checkout,
            scriptPaths: [scriptFile],
            now: () => now,
          }),
          sleep: async (ms: number) => {
            waits.push(ms);
          },
          writeError: (text: string) => {
            stderr += text;
          },
          writeOut: (text: string) => {
            stdout += text;
          },
        });
        return { calls, waits, stderr, stdout, exit };
      },
    };
  }
  const registryDown = [fail(malformedAttestation), fail(malformedAttestation), fail(malformedAttestation), fail(malformedAttestation)];

  it("asks the registry on every CI run and passes a registry left unreadable only on the receipt of the same lockfile", async () => {
    const runner = ciRunner();
    try {
      // Without a receipt, four unreadable answers fail as before.
      const cold = await runner.audit(registryDown);
      expect(cold.exit).toBe(1);
      expect(cold.calls).toHaveLength(4);
      expect(cold.stdout).toBe("");
      expect(() => runner.receipt()).toThrow();
      expect(runner.outputs()).toBe("");

      const verified = await runner.audit([ok], "48000000002");
      expect(verified.exit).toBe(0);
      expect(verified.stdout).toContain("receipt written for this lockfile (previous receipt: none)");
      expect(runner.receipt()).toMatchObject({ verifiedAt: "2026-12-08T03:00:00.000Z", runId: "48000000002" });
      expect(runner.freshOutputs()).toBe(1);

      // A receipt never replaces the audit: the next run asks the registry again and renews it.
      runner.advance(60 * 60 * 1000);
      const again = await runner.audit([ok], "48000000003");
      expect(again.calls).toEqual([[]]);
      expect(again.stdout).toContain("(previous receipt: 2026-12-08T03:00:00.000Z)");
      expect(runner.receipt()).toMatchObject({ verifiedAt: "2026-12-08T04:00:00.000Z", runId: "48000000003" });
      expect(runner.freshOutputs()).toBe(2);

      // The outage of 8 December: every attempt is made first, then the receipt stands in, unrenewed.
      runner.advance(2 * 60 * 60 * 1000);
      const outage = await runner.audit(registryDown, "48000000004");
      expect(outage.exit).toBe(0);
      expect(outage.calls).toEqual([[], retry, retry, retry]);
      expect(outage.waits).toEqual([15_000, 30_000, 60_000]);
      const accepted =
        "Signature audit got no readable registry answer in 4 attempts (FETCH_ERROR); accepted on the receipt " +
        "of this lockfile verified with the registry at 2026-12-08T04:00:00.000Z, run 48000000003.";
      expect(outage.stderr.endsWith(`${accepted} The receipt is not renewed.\n`)).toBe(true);
      expect(outage.stdout).toBe(`::warning title=npm signature audit::${accepted}\n`);
      expect(runner.receipt()).toMatchObject({ verifiedAt: "2026-12-08T04:00:00.000Z", runId: "48000000003" });
      expect(runner.freshOutputs()).toBe(2);

      // 24 h after the verification the receipt no longer covers an outage. A silent registry
      // gives the workflow nothing to save: neither a receipt nor a withdrawal.
      runner.advance(22 * 60 * 60 * 1000);
      const expired = await runner.audit(registryDown);
      expect(expired.exit).toBe(1);
      expect(expired.stdout).toBe("");
      expect(runner.outputs()).toBe("receipt=fresh\nreceipt=fresh\n");
    } finally {
      runner.cleanup();
    }
  });

  it("fails on an invalid signature whatever the CI receipt says, and withdraws the receipt", async () => {
    const runner = ciRunner();
    try {
      await runner.audit([ok]);
      const invalid = await runner.audit([fail(invalidSignature)], "48000000007");
      expect(invalid).toMatchObject({ calls: [[]], waits: [], stderr: invalidSignature, stdout: "", exit: 1 });
      // The withdrawal takes the receipt's place, for the workflow to save over it on main:
      // an outage that follows the verdict is not covered by the earlier verification.
      expect(runner.receipt()).toEqual({
        schemaVersion: 1,
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
        withdrawnAt: "2026-12-08T03:00:00.000Z",
        runId: "48000000007",
      });
      expect(runner.outputs()).toBe("receipt=fresh\nreceipt=withdrawn\n");
      expect((await runner.audit(registryDown)).exit).toBe(1);

      // Found on a later attempt, after unreadable answers: still a verdict, never an outage.
      await runner.audit([ok]);
      const late = await runner.audit([fail(malformedAttestation), fail(malformedAttestation), fail(invalidSignature)]);
      expect(late.exit).toBe(1);
      expect(late.stderr.endsWith(invalidSignature)).toBe(true);
      expect(late.stdout).toBe("");
      expect(runner.receipt()).not.toHaveProperty("verifiedAt");

      // A failure that is not the registry's silence is not covered either.
      await runner.audit([ok]);
      expect((await runner.audit([fail(otherFetchError)])).exit).toBe(1);
      await runner.audit([ok]);
      expect((await runner.audit([fail(npmError("E404"))])).exit).toBe(1);
    } finally {
      runner.cleanup();
    }
  });

  it("refuses a CI receipt of another lockfile, a stretched one, and any receipt file inside the checkout", async () => {
    const runner = ciRunner();
    try {
      await runner.audit([ok]);
      const genuine = readFileSync(runner.receiptFile, "utf8");

      // A dependency change: the receipt of the previous lockfile proves nothing.
      const previousLockfile = readFileSync(runner.lockfile, "utf8");
      writeFileSync(runner.lockfile, '{"lockfileVersion":3,"packages":{"node_modules/added":{"version":"1.0.0"}}}\n');
      expect((await runner.audit(registryDown)).exit).toBe(1);
      writeFileSync(runner.lockfile, previousLockfile);

      // A receipt claiming more than 24 h of validity.
      mkdirSync(join(runner.receiptFile, ".."), { recursive: true });
      const stretched = { ...JSON.parse(genuine), expiresAt: "2027-01-01T00:00:00.000Z" };
      writeFileSync(runner.receiptFile, JSON.stringify(stretched));
      expect((await runner.audit(registryDown)).exit).toBe(1);

      // The genuine receipt, put back, covers the outage: the refusals above are about the receipt alone.
      mkdirSync(join(runner.receiptFile, ".."), { recursive: true });
      writeFileSync(runner.receiptFile, genuine);
      expect((await runner.audit(registryDown)).exit).toBe(0);

      // A pull request could commit a file of its checkout: such a path gives CI no receipt at all.
      const cacheFor = (receipt: string | undefined) => createSignatureAuditCache({
        env: { CI: "1", [SIGNATURE_RECEIPT_ENV]: receipt },
        npmCli: join(runner.checkout, "npm-cli.cjs"),
        rootDirectory: runner.checkout,
        scriptPaths: [join(runner.checkout, "audit-script.mjs")],
      });
      expect(cacheFor(runner.receiptFile)).toMatchObject({ canRead: false, coversRegistryOutage: true });
      expect(cacheFor(join(runner.checkout, SIGNATURE_CACHE_RELATIVE_PATH))).toBeNull();
      expect(cacheFor(join(runner.checkout, "..receipt.json"))).toBeNull();
      expect(cacheFor("signature-audit/receipt.json")).toBeNull();
      expect(cacheFor(undefined)).toBeNull();
    } finally {
      runner.cleanup();
    }
  });

  it("bypasses the signature cache in CI, with --fresh or MERGEONE_AUDIT_SIGNATURES_FRESH=1, and with custom npm args", () => {
    const folder = mkdtempSync(join(tmpdir(), "mergeone-signature-cli-cache-"));
    const scriptPath = resolve("scripts/audit-signatures.mjs");
    try {
      const callsFile = join(folder, "calls.jsonl");
      const fakeNpm = join(folder, "npm-cli.cjs");
      writeFileSync(join(folder, "package-lock.json"), '{"lockfileVersion":3,"packages":{}}\n');
      writeFileSync(callsFile, "");
      writeFileSync(fakeNpm, String.raw`
        const { appendFileSync } = require("node:fs");
        appendFileSync(process.env.MERGEONE_SIGNATURE_AUDIT_CALLS, JSON.stringify(process.argv.slice(2)) + "\n");
        if (process.env.MERGEONE_SIGNATURE_AUDIT_FAIL === "1") {
          process.stderr.write("1 package has an invalid registry signature\n");
          process.exitCode = 1;
        }
      `);

      const readCalls = () =>
        readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

      const invoke = (args: string[] = [], extraEnv: Record<string, string | undefined> = {}) => {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          CI: undefined,
          GITHUB_ACTIONS: undefined,
          MERGEONE_AUDIT_SIGNATURES_FRESH: undefined,
          MERGEONE_SIGNATURE_AUDIT_FAIL: undefined,
          npm_execpath: fakeNpm,
          MERGEONE_SIGNATURE_AUDIT_CALLS: callsFile,
          ...extraEnv,
        };
        return spawnSync(process.execPath, [scriptPath, ...args], {
          cwd: folder,
          encoding: "utf8",
          env,
        });
      };

      // In CI: runs npm and does not persist a local cache receipt.
      const ciCold = invoke([], { CI: "true" });
      expect(ciCold.status, ciCold.stderr).toBe(0);
      expect(readCalls()).toHaveLength(1);
      expect(() => readFileSync(join(folder, SIGNATURE_CACHE_RELATIVE_PATH))).toThrow();

      // Local cold run: runs npm and writes the receipt.
      const localCold = invoke();
      expect(localCold.status, localCold.stderr).toBe(0);
      expect(readCalls()).toHaveLength(2);

      // Local warm run: reuses the receipt without invoking npm.
      const localWarm = invoke();
      expect(localWarm.status, localWarm.stderr).toBe(0);
      expect(readCalls()).toHaveLength(2);
      expect(localWarm.stdout).toContain("Signature audit reused for identical lockfile (verified ");

      // CI or GITHUB_ACTIONS even with a warm local receipt: always bypasses cache.
      const ciWarm = invoke([], { CI: "true" });
      expect(ciWarm.status, ciWarm.stderr).toBe(0);
      expect(readCalls()).toHaveLength(3);

      const ghaWarm = invoke([], { GITHUB_ACTIONS: "true" });
      expect(ghaWarm.status, ghaWarm.stderr).toBe(0);
      expect(readCalls()).toHaveLength(4);

      // --fresh bypasses cache and is stripped before forwarding args to npm.
      const freshFlag = invoke(["--fresh"]);
      expect(freshFlag.status, freshFlag.stderr).toBe(0);
      expect(readCalls()).toHaveLength(5);
      expect(readCalls().at(-1)).toEqual(["audit", "signatures", "--color=false"]);

      // Custom npm flags bypass cache and are forwarded intact.
      const customArg = invoke(["--omit=dev"]);
      expect(customArg.status, customArg.stderr).toBe(0);
      expect(readCalls()).toHaveLength(6);
      expect(readCalls().at(-1)).toEqual(["audit", "signatures", "--omit=dev", "--color=false"]);

      // MERGEONE_AUDIT_SIGNATURES_FRESH=1 bypasses cache and clears the stale receipt on failure.
      const freshFail = invoke([], {
        MERGEONE_AUDIT_SIGNATURES_FRESH: "1",
        MERGEONE_SIGNATURE_AUDIT_FAIL: "1",
      });
      expect(freshFail.status).toBe(1);
      expect(readCalls()).toHaveLength(7);
      expect(() => readFileSync(join(folder, SIGNATURE_CACHE_RELATIVE_PATH))).toThrow();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("runs the command in CI with the receipt file the workflow names, outside the checkout", () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "mergeone-signature-ci-command-")));
    const runnerTemp = realpathSync(mkdtempSync(join(tmpdir(), "mergeone-signature-ci-command-temp-")));
    try {
      const callsFile = join(runnerTemp, "calls.jsonl");
      const outputFile = join(runnerTemp, "github-output");
      const receiptFile = join(runnerTemp, "signature-audit", "receipt.json");
      const fakeNpm = join(folder, "npm-cli.cjs");
      writeFileSync(join(folder, "package-lock.json"), '{"lockfileVersion":3,"packages":{}}\n');
      writeFileSync(callsFile, "");
      writeFileSync(outputFile, "");
      writeFileSync(fakeNpm, String.raw`
        const { appendFileSync } = require("node:fs");
        appendFileSync(process.env.MERGEONE_SIGNATURE_AUDIT_CALLS, JSON.stringify(process.argv.slice(2)) + "\n");
        if (process.env.MERGEONE_SIGNATURE_AUDIT_FAIL === "1") {
          process.stderr.write("1 package has an invalid registry signature\n");
          process.exitCode = 1;
        }
      `);
      const invoke = (extraEnv: Record<string, string | undefined> = {}) =>
        spawnSync(process.execPath, [resolve("scripts/audit-signatures.mjs")], {
          cwd: folder,
          encoding: "utf8",
          env: {
            ...process.env,
            CI: "1",
            GITHUB_ACTIONS: "true",
            GITHUB_OUTPUT: outputFile,
            GITHUB_RUN_ID: "48000000005",
            MERGEONE_AUDIT_SIGNATURES_FRESH: undefined,
            MERGEONE_SIGNATURE_AUDIT_FAIL: undefined,
            MERGEONE_SIGNATURE_AUDIT_CALLS: callsFile,
            [SIGNATURE_RECEIPT_ENV]: receiptFile,
            npm_execpath: fakeNpm,
            ...extraEnv,
          },
        });
      const calls = () => readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean);

      const first = invoke();
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain("receipt written for this lockfile (previous receipt: none)");
      expect(JSON.parse(readFileSync(receiptFile, "utf8"))).toMatchObject({ runId: "48000000005" });
      expect(readFileSync(outputFile, "utf8")).toBe("receipt=fresh\n");

      // The receipt on hand does not spare the next run its question to the registry.
      const second = invoke();
      expect(second.status, second.stderr).toBe(0);
      expect(calls()).toHaveLength(2);
      expect(second.stdout).toContain("receipt written for this lockfile (previous receipt: 2");

      const invalid = invoke({ MERGEONE_SIGNATURE_AUDIT_FAIL: "1" });
      expect(invalid.status).toBe(1);
      expect(calls()).toHaveLength(3);
      expect(invalid.stderr).toBe("1 package has an invalid registry signature\n");
      expect(JSON.parse(readFileSync(receiptFile, "utf8"))).not.toHaveProperty("verifiedAt");
      expect(readFileSync(outputFile, "utf8")).toBe("receipt=fresh\nreceipt=fresh\nreceipt=withdrawn\n");
    } finally {
      rmSync(folder, { recursive: true, force: true });
      rmSync(runnerTemp, { recursive: true, force: true });
    }
  });
});
