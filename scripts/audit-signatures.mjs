import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { createSignatureAuditCache } from "./audit-signature-cache.mjs";

// Four attempts in all: after an unreadable registry answer the audit waits 15 s,
// then 30 s, then 60 s, so a registry that never answers adds at most 105 s.
//
// In CI the audit always asks the registry. When all four attempts end without a
// readable answer, a receipt of the same lockfile verified on main less than 24 h
// ago lets the job pass with a warning (TI-791). A verdict from the registry, such
// as an invalid signature, never reads the receipt: it fails at once and withdraws
// it, for every later run when the verdict falls on a push to main.
export const RETRY_WAITS_MS = [15_000, 30_000, 60_000];

const NPM_ERROR_CODE = /^npm error code (\S+?)\r?$/mu;
const UNREADABLE_ATTESTATION =
  /^npm error invalid json response body at https:\/\/registry\.npmjs\.org\/-\/npm\/v1\/attestations\/\S+ reason:/mu;
const TRANSPORT_FAILURE_CODES = new Set(["ECONNRESET", "ETIMEDOUT"]);

// npm reports a signature or attestation verdict as audit output, never as a thrown
// `npm error code` line, so only these transport codes mean "no readable answer".
export function registryFailureCode({ status, stderr }) {
  if (status !== 1) return null;
  const code = NPM_ERROR_CODE.exec(stderr)?.[1];
  if (code === "FETCH_ERROR") return UNREADABLE_ATTESTATION.test(stderr) ? code : null;
  if (TRANSPORT_FAILURE_CODES.has(code) || /^E5\d\d$/u.test(code ?? "")) return code;
  return null;
}

export function parseSignatureAuditArgs(argv) {
  let fresh = false;
  const npmArgs = [];
  for (const arg of argv) {
    if (arg === "--fresh") {
      fresh = true;
    } else {
      npmArgs.push(arg);
    }
  }
  return { fresh, npmArgs };
}

/**
 * @param {{
 *   audit: (extraArgs: string[]) => { status: number | null; stderr: string };
 *   sleep: (ms: number) => Promise<void>;
 *   writeError: (text: string) => void;
 *   writeOut?: (text: string) => void;
 *   cache?: {
 *     canRead?: boolean;
 *     coversRegistryOutage?: boolean;
 *     invalidateOnFailure?: boolean;
 *     read?: () => { verifiedAt: string; runId?: unknown } | null;
 *     write?: () => boolean | void;
 *     clear?: (failure?: { registryAnswered?: boolean }) => void;
 *   } | null;
 * }} options
 */
export async function runSignatureAudit({
  audit,
  sleep,
  writeError,
  writeOut = (text) => {
    process.stdout.write(text);
  },
  cache = null,
}) {
  if (cache?.canRead) {
    const hit = cache.read();
    if (hit) {
      writeOut(
        `Signature audit reused for identical lockfile (verified ${hit.verifiedAt}; ` +
          "pass --fresh or MERGEONE_AUDIT_SIGNATURES_FRESH=1 to re-verify).\n",
      );
      return 0;
    }
  }

  const attempts = RETRY_WAITS_MS.length + 1;
  let result = audit([]);
  if (result.stderr) writeError(result.stderr);
  for (let attempt = 1; attempt < attempts; attempt += 1) {
    const code = registryFailureCode(result);
    if (!code) break;
    const waitMs = RETRY_WAITS_MS[attempt - 1];
    writeError(
      `Signature audit attempt ${attempt} of ${attempts} got no readable registry answer (${code}); ` +
        `waiting ${waitMs / 1000} s before attempt ${attempt + 1} of ${attempts}.\n`,
    );
    await sleep(waitMs);
    result = audit(["--prefer-online"]);
    if (result.stderr) writeError(result.stderr);
  }
  const exitCode = result.status ?? 1;
  if (exitCode === 0) {
    const previous = cache?.coversRegistryOutage ? cache.read?.() : null;
    const written = cache?.write?.();
    if (cache?.coversRegistryOutage && written) {
      writeOut(
        "Signature audit verified with the registry; receipt written for this lockfile " +
          `(previous receipt: ${previous?.verifiedAt ?? "none"}).\n`,
      );
    }
    return 0;
  }
  // Only the registry's silence can be covered: the receipt is read after the last
  // attempt, and stays as it is so that it still expires 24 h after its verification.
  const outage = registryFailureCode(result);
  const receipt = outage && cache?.coversRegistryOutage ? cache.read?.() : null;
  if (receipt) {
    const source = /^\d{1,20}$/u.test(String(receipt.runId ?? "")) ? `, run ${receipt.runId}` : "";
    const verdict =
      `Signature audit got no readable registry answer in ${attempts} attempts (${outage}); ` +
      `accepted on the receipt of this lockfile verified with the registry at ${receipt.verifiedAt}${source}.`;
    writeError(`${verdict} The receipt is not renewed.\n`);
    writeOut(`::warning title=npm signature audit::${verdict}\n`);
    return 0;
  }
  if (cache?.invalidateOnFailure) cache.clear?.({ registryAnswered: !outage });
  return exitCode;
}

function npmAudit(npmCli, npmArgs, extraArgs) {
  const result = spawnSync(
    process.execPath,
    [
      "--import", new URL("./audit-signature-workers.mjs", import.meta.url).href,
      npmCli, "audit", "signatures", ...npmArgs, ...extraArgs, "--color=false",
    ],
    { encoding: "utf8", stdio: ["inherit", "inherit", "pipe"] },
  );
  if (result.error) throw result.error;
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const npmCli = process.env.npm_execpath;
  if (!npmCli) {
    throw new Error("Run this check with npm run audit:signatures.");
  }
  const { fresh, npmArgs } = parseSignatureAuditArgs(process.argv.slice(2));
  const cache = createSignatureAuditCache({
    env: process.env,
    fresh,
    npmArgs,
    npmCli,
    rootDirectory: process.cwd(),
  });
  process.exitCode = await runSignatureAudit({
    audit: (extraArgs) => npmAudit(npmCli, npmArgs, extraArgs),
    cache,
    sleep: delay,
    writeError: (text) => process.stderr.write(text),
    writeOut: (text) => process.stdout.write(text),
  });
}
