import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { describe, expect, it, vi } from "vitest";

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
      const check = reuseVerifiedTrustRoot(async () => {
        verified += 1;
        const signed = JSON.parse(readFileSync(timestamp, "utf8")).signed;
        if (Date.now() >= Date.parse(signed.expires)) throw new Error("TUF timestamp expired");
        return { root: readFileSync(target) };
      });
      const options = { cachePath, forceCache: true };

      const first = await check(options);
      first.root.fill(0);
      expect((await check(options)).root).toEqual(Buffer.from("first trust root"));
      expect(verified).toBe(1);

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
});
