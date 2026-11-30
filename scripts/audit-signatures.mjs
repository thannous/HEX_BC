import { spawnSync } from "node:child_process";

const npmCli = process.env.npm_execpath;
if (!npmCli) {
  throw new Error("Run this check with npm run audit:signatures.");
}

function audit(extraArgs = []) {
  const result = spawnSync(
    process.execPath,
    [npmCli, "audit", "signatures", ...process.argv.slice(2), ...extraArgs, "--color=false"],
    { encoding: "utf8", stdio: ["inherit", "inherit", "pipe"] },
  );
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  return result;
}

let result = audit();
const unreadableAttestation =
  result.status === 1 &&
  /^npm error code FETCH_ERROR\r?$/mu.test(result.stderr) &&
  /^npm error invalid json response body at https:\/\/registry\.npmjs\.org\/-\/npm\/v1\/attestations\/\S+ reason:/mu.test(result.stderr);

if (unreadableAttestation) {
  console.error("Retrying npm signature audit once after an unreadable registry attestation.");
  result = audit(["--prefer-online"]);
}
process.exitCode = result.status ?? 1;
