import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { debuglog } from "node:util";
import { deserialize, serialize } from "node:v8";

const MIRROR = "tuf-repo-cdn.sigstore.dev";
const ROLES = ["root.json", "timestamp.json", "snapshot.json", "targets.json"];
const TARGET = "trusted_root.json";
const TUF_SOURCE = "16f86b5cbb002af3a9a1090e1d79ca50288913945035cbee93ce1533acf5a7fa";
const debug = debuglog("mergeone-signature-trust");
const MAX_CACHE_FILE_BYTES = 1024 * 1024;

function readCacheFile(file) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_CACHE_FILE_BYTES) throw new Error("Unrecognized TUF cache file");
    const bytes = Buffer.allocUnsafe(stat.size);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error("Incomplete TUF cache read");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function snapshot(cachePath) {
  try {
    const directory = join(cachePath, MIRROR);
    const files = [...ROLES.map((name) => join(directory, name)), join(directory, "targets", TARGET)];
    const directories = [join(directory, "targets")];
    for (let current = directory; ; current = dirname(current)) {
      directories.push(current);
      if (dirname(current) === current) break;
    }
    function revision() {
      return [...files, ...directories].map((path, index) => {
        const stat = lstatSync(path, { bigint: true });
        if (index < files.length ? !stat.isFile() : !stat.isDirectory()) throw new Error("Unrecognized TUF cache path");
        return `${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
      }).join("/");
    }
    const before = revision();
    const inputs = files.map(readCacheFile);
    if (revision() !== before) return null;
    return { directory, revision: before, inputs };
  } catch {
    return null;
  }
}

function sameFiles(first, second) {
  return first.directory === second.directory &&
    first.inputs.every((bytes, index) => bytes.equals(second.inputs[index]));
}

function expiry({ inputs }) {
  const signed = inputs.slice(0, ROLES.length).map((bytes) => JSON.parse(bytes.toString("utf8")).signed);
  // The verifier can fetch more metadata for a delegated target. Only the
  // direct trusted-root target is fully described by these five inputs.
  if (!Object.hasOwn(signed[3].targets, TARGET)) return NaN;
  return Math.min(...signed.map((metadata) => Date.parse(metadata.expires)));
}

export function reuseVerifiedTrustRoot(getTrustedRoot) {
  let receipt;
  return async (options = {}) => {
    const { cachePath, forceCache, mirrorURL, rootPath, forceInit, force } = options;
    if (forceCache !== true || !isAbsolute(cachePath ?? "") || mirrorURL || rootPath || forceInit || force) {
      return getTrustedRoot(options);
    }
    const before = snapshot(cachePath);
    if (!before) return getTrustedRoot(options);

    const now = Date.now();
    if (receipt && now >= receipt.verifiedAt && now < receipt.expires && sameFiles(receipt.snapshot, before)) {
      debug("Using the verified TUF metadata already read in this worker");
      return deserialize(receipt.trust);
    }

    const trust = await getTrustedRoot(options);
    const after = snapshot(cachePath);
    if (after && before.revision === after.revision && sameFiles(before, after)) {
      try {
        const expires = expiry(after);
        if (expires > Date.now()) receipt = { snapshot: after, expires, verifiedAt: now, trust: serialize(trust) };
      } catch {
        // Use the stock result when its inputs cannot support a receipt.
      }
    }
    return trust;
  };
}

/** Reuse the stock TUF verdict only inside a single signature-audit worker. */
export function installTrustRootReuse(verifierSource) {
  try {
    const require = createRequire(verifierSource);
    const entry = require.resolve("@sigstore/tuf");
    const implementation = dirname(createRequire(entry).resolve("tuf-js"));
    const files = [entry, join(dirname(entry), "client.js"), join(dirname(entry), "target.js"),
      join(implementation, "updater.js"), join(implementation, "store.js")];
    const fingerprint = createHash("sha256");
    for (const file of files) {
      const bytes = readFileSync(file);
      fingerprint.update(String(bytes.length)).update("\0").update(bytes);
    }
    if (fingerprint.digest("hex") !== TUF_SOURCE) return;
    const tuf = require(entry);
    if (tuf.DEFAULT_MIRROR_URL !== `https://${MIRROR}`) return;
    tuf.getTrustedRoot = reuseVerifiedTrustRoot(tuf.getTrustedRoot);
  } catch {
    // Other npm/TUF installations keep their stock verifier.
  }
}
