import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const malformedAttestation =
  "npm error code FETCH_ERROR\n" +
  "npm error invalid json response body at https://registry.npmjs.org/-/npm/v1/attestations/@example%2ffixture@1.0.0 reason: Unexpected token 'O'\n";
const invalidSignature = "1 package has an invalid registry signature\n";
const otherFetchError =
  "npm error code FETCH_ERROR\n" +
  "npm error invalid json response body at https://registry.npmjs.org/@example%2ffixture reason: Unexpected token 'O'\n";

describe("npm signature audit", () => {
  it.each([
    {
      name: "runs the full audit again after an unreadable attestation",
      errors: [malformedAttestation],
      exit: 0,
      attempts: 2,
    },
    {
      name: "fails after one retry when the attestation is still unreadable",
      errors: [malformedAttestation, malformedAttestation],
      exit: 1,
      attempts: 2,
    },
    {
      name: "fails immediately on an invalid signature",
      errors: [invalidSignature],
      exit: 1,
      attempts: 1,
    },
    {
      name: "fails immediately on a different fetch error",
      errors: [otherFetchError],
      exit: 1,
      attempts: 1,
    },
  ])("$name", ({ errors, exit, attempts }) => {
    const folder = mkdtempSync(join(tmpdir(), "mergeone-signature-audit-"));
    try {
      const callsFile = join(folder, "calls.jsonl");
      const fakeNpm = join(folder, "npm-cli.cjs");
      writeFileSync(callsFile, "");
      writeFileSync(fakeNpm, String.raw`
        const { appendFileSync, readFileSync } = require("node:fs");
        const file = process.env.MERGEONE_SIGNATURE_AUDIT_CALLS;
        const calls = readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
        appendFileSync(file, JSON.stringify(process.argv.slice(2)) + "\n");
        const failure = JSON.parse(process.env.MERGEONE_SIGNATURE_AUDIT_ERRORS)[calls.length];
        if (failure) {
          process.stderr.write(failure);
          process.exitCode = 1;
        }
      `);

      const result = spawnSync(process.execPath, ["scripts/audit-signatures.mjs"], {
        encoding: "utf8",
        env: {
          ...process.env,
          npm_execpath: fakeNpm,
          MERGEONE_SIGNATURE_AUDIT_CALLS: callsFile,
          MERGEONE_SIGNATURE_AUDIT_ERRORS: JSON.stringify(errors),
        },
      });

      const calls = readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const expectedCalls = [["audit", "signatures", "--color=false"]];
      if (attempts === 2) expectedCalls.push(["audit", "signatures", "--prefer-online", "--color=false"]);
      expect(calls, result.stderr).toEqual(expectedCalls);
      expect(result.status, result.stderr).toBe(exit);
      expect(result.stderr).toContain(errors[0]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
