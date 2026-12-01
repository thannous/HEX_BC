import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// Four attempts in all: after an unreadable registry answer the audit waits 15 s,
// then 30 s, then 60 s, so a registry that never answers adds at most 105 s.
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

export async function runSignatureAudit({ audit, sleep, writeError }) {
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
  return result.status ?? 1;
}

function npmAudit(npmCli, extraArgs) {
  const result = spawnSync(
    process.execPath,
    [
      "--import", new URL("./audit-signature-workers.mjs", import.meta.url).href,
      npmCli, "audit", "signatures", ...process.argv.slice(2), ...extraArgs, "--color=false",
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
  process.exitCode = await runSignatureAudit({
    audit: (extraArgs) => npmAudit(npmCli, extraArgs),
    sleep: delay,
    writeError: (text) => process.stderr.write(text),
  });
}
