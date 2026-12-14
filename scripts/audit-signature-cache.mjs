import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const SIGNATURE_CACHE_RELATIVE_PATH = ".next/cache/audit/signatures-verified.json";
export const SIGNATURE_CACHE_SCHEMA_VERSION = 1;
export const SIGNATURE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// CI never skips the audit. The workflow names a receipt file here, restored from the
// cache that only a push to main saves; it stands in only when the registry gives no
// readable answer (see runSignatureAudit).
export const SIGNATURE_RECEIPT_ENV = "MERGEONE_AUDIT_SIGNATURES_RECEIPT";

const MAX_RECEIPT_BYTES = 64 * 1024;

export const DEFAULT_AUDIT_SCRIPT_PATHS = [
  fileURLToPath(new URL("./audit-signatures.mjs", import.meta.url)),
  fileURLToPath(new URL("./audit-signature-cache.mjs", import.meta.url)),
  fileURLToPath(new URL("./audit-signature-workers.mjs", import.meta.url)),
  fileURLToPath(new URL("./audit-signature-trust.mjs", import.meta.url)),
];

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readOptionalHash(filePath) {
  try {
    return sha256(readFileSync(filePath));
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export function resolveNpmVersion(npmCli) {
  if (!npmCli) return null;
  try {
    const realNpmCli = realpathSync(npmCli);
    const packageJsonPath = resolve(dirname(realNpmCli), "../package.json");
    try {
      const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
      if (pkg?.name === "npm" && typeof pkg.version === "string" && pkg.version.trim()) {
        return `npm@${pkg.version.trim()}`;
      }
    } catch {
      // Fall back to hashing the CLI entry file (e.g. custom or test npm shims).
    }
    return `cli:${sha256(readFileSync(realNpmCli))}`;
  } catch {
    return null;
  }
}

export function computeSignatureAuditKey({
  rootDirectory = process.cwd(),
  npmCli,
  scriptPaths = DEFAULT_AUDIT_SCRIPT_PATHS,
  nodeVersion = process.version,
}) {
  try {
    const lockfileSha256 = sha256(readFileSync(join(rootDirectory, "package-lock.json")));
    const installedLockfileSha256 = readOptionalHash(join(rootDirectory, "node_modules", ".package-lock.json"));
    const npmrcSha256 = readOptionalHash(join(rootDirectory, ".npmrc"));
    const npmVersion = resolveNpmVersion(npmCli);
    if (!npmVersion) return null;

    const scriptHash = createHash("sha256");
    for (const scriptPath of scriptPaths) {
      const bytes = readFileSync(scriptPath);
      scriptHash
        .update(basename(scriptPath))
        .update("\0")
        .update(String(bytes.length))
        .update("\0")
        .update(bytes);
    }
    const scriptsSha256 = scriptHash.digest("hex");

    const keyFields = {
      schemaVersion: SIGNATURE_CACHE_SCHEMA_VERSION,
      lockfileSha256,
      installedLockfileSha256,
      npmrcSha256,
      nodeVersion,
      npmVersion,
      scriptsSha256,
    };
    return {
      ...keyFields,
      fingerprint: sha256(JSON.stringify(keyFields)),
    };
  } catch {
    return null;
  }
}

function readRegularReceiptFile(cacheFile) {
  const fd = openSync(cacheFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_RECEIPT_BYTES) {
      return null;
    }
    const bytes = Buffer.allocUnsafe(stat.size);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) {
      return null;
    }
    return bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function readSignatureAuditReceipt({
  cacheFile,
  expectedKey,
  now = () => Date.now(),
  ttlMs = SIGNATURE_CACHE_TTL_MS,
}) {
  if (!expectedKey) return null;
  try {
    const raw = readRegularReceiptFile(cacheFile);
    if (!raw) return null;
    const receipt = JSON.parse(raw);
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return null;

    if (
      receipt.schemaVersion !== SIGNATURE_CACHE_SCHEMA_VERSION ||
      receipt.fingerprint !== expectedKey.fingerprint ||
      receipt.lockfileSha256 !== expectedKey.lockfileSha256 ||
      receipt.installedLockfileSha256 !== expectedKey.installedLockfileSha256 ||
      receipt.npmrcSha256 !== expectedKey.npmrcSha256 ||
      receipt.nodeVersion !== expectedKey.nodeVersion ||
      receipt.npmVersion !== expectedKey.npmVersion ||
      receipt.scriptsSha256 !== expectedKey.scriptsSha256
    ) {
      return null;
    }

    if (typeof receipt.verifiedAt !== "string" || typeof receipt.expiresAt !== "string") {
      return null;
    }
    const verifiedAtMs = Date.parse(receipt.verifiedAt);
    const expiresAtMs = Date.parse(receipt.expiresAt);
    const currentMs = now();
    if (
      !Number.isFinite(verifiedAtMs) ||
      !Number.isFinite(expiresAtMs) ||
      !Number.isFinite(currentMs) ||
      currentMs < verifiedAtMs ||
      currentMs >= expiresAtMs ||
      currentMs - verifiedAtMs >= ttlMs ||
      expiresAtMs - verifiedAtMs > ttlMs
    ) {
      return null;
    }

    return receipt;
  } catch {
    return null;
  }
}

export function writeSignatureAuditReceipt({
  cacheFile,
  key,
  now = () => Date.now(),
  ttlMs = SIGNATURE_CACHE_TTL_MS,
  runId = null,
}) {
  const currentMs = now();
  const receipt = {
    ...key,
    verifiedAt: new Date(currentMs).toISOString(),
    expiresAt: new Date(currentMs + ttlMs).toISOString(),
    ...(runId ? { runId } : {}),
  };
  mkdirSync(dirname(cacheFile), { recursive: true });
  const tempFile = `${cacheFile}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tempFile, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
    renameSync(tempFile, cacheFile);
  } catch (error) {
    rmSync(tempFile, { force: true });
    throw error;
  }
  return receipt;
}

// An immutable cache entry cannot be deleted by a later run. A withdrawal saved after it
// is restored first and proves nothing, since it carries no verification date.
function writeSignatureAuditWithdrawal({ cacheFile, key, now, runId }) {
  mkdirSync(dirname(cacheFile), { recursive: true });
  const withdrawal = {
    schemaVersion: SIGNATURE_CACHE_SCHEMA_VERSION,
    fingerprint: key.fingerprint,
    withdrawnAt: new Date(now()).toISOString(),
    ...(runId ? { runId } : {}),
  };
  writeFileSync(cacheFile, `${JSON.stringify(withdrawal, null, 2)}\n`, "utf8");
}

export function clearSignatureAuditReceipt(cacheFile) {
  try {
    rmSync(cacheFile, { force: true });
  } catch {
    // Ignore cleanup errors for missing or read-only cache directories.
  }
}

// A file inside the checkout could be committed by the pull request under check, so
// the CI receipt is only accepted at an absolute path outside the working tree.
function ciReceiptFile(env, rootDirectory) {
  const file = env[SIGNATURE_RECEIPT_ENV];
  if (!file || !isAbsolute(file)) return null;
  try {
    const fromRoot = relative(realpathSync(rootDirectory), resolve(file));
    return fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot) ? resolve(file) : null;
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   env?: Record<string, string | undefined>;
 *   fresh?: boolean;
 *   npmArgs?: string[];
 *   npmCli?: string;
 *   rootDirectory?: string;
 *   cacheFile?: string;
 *   scriptPaths?: string[];
 *   nodeVersion?: string;
 *   now?: () => number;
 *   ttlMs?: number;
 * }} options
 */
export function createSignatureAuditCache({
  env = process.env,
  fresh = false,
  npmArgs = [],
  npmCli,
  rootDirectory = process.cwd(),
  cacheFile,
  scriptPaths = DEFAULT_AUDIT_SCRIPT_PATHS,
  nodeVersion = process.version,
  now = () => Date.now(),
  ttlMs = SIGNATURE_CACHE_TTL_MS,
}) {
  if (npmArgs.length > 0) return null;
  const inCi = Boolean(env.CI) || Boolean(env.GITHUB_ACTIONS);
  const ciReceipt = inCi ? ciReceiptFile(env, rootDirectory) : null;
  if (inCi && !ciReceipt) return null;
  const key = computeSignatureAuditKey({
    rootDirectory,
    npmCli,
    scriptPaths,
    nodeVersion,
  });
  if (!key) return null;

  const isFresh = fresh || env.MERGEONE_AUDIT_SIGNATURES_FRESH === "1";
  const resolvedCacheFile = ciReceipt ?? cacheFile ?? join(rootDirectory, SIGNATURE_CACHE_RELATIVE_PATH);
  const runId = inCi && /^\d{1,20}$/u.test(env.GITHUB_RUN_ID ?? "") ? env.GITHUB_RUN_ID : null;

  return {
    cacheFile: resolvedCacheFile,
    key,
    canRead: !inCi && !isFresh,
    coversRegistryOutage: inCi,
    invalidateOnFailure: inCi || isFresh,
    read: () => readSignatureAuditReceipt({ cacheFile: resolvedCacheFile, expectedKey: key, now, ttlMs }),
    write: () => {
      try {
        writeSignatureAuditReceipt({ cacheFile: resolvedCacheFile, key, now, ttlMs, runId });
        // Tells the workflow that this receipt comes from the registry, not from the cache.
        if (inCi && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "receipt=fresh\n");
        return true;
      } catch {
        // Never fail a passing signature audit when the receipt cannot be persisted.
        return false;
      }
    },
    // In CI a registry that stays silent leaves the receipt alone. An answer that fails the
    // audit withdraws it, and the workflow saves that withdrawal on main.
    clear: ({ registryAnswered = true } = {}) => {
      if (!inCi) return clearSignatureAuditReceipt(resolvedCacheFile);
      if (!registryAnswered) return;
      clearSignatureAuditReceipt(resolvedCacheFile);
      try {
        writeSignatureAuditWithdrawal({ cacheFile: resolvedCacheFile, key, now, runId });
        if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "receipt=withdrawn\n");
      } catch {
        // The audit already fails; the local copy is gone either way.
      }
    },
  };
}
