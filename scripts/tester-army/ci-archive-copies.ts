import fs from "node:fs";
import path from "node:path";

// Only these paths have a second copy, always at the same relative path in the phase.
const SDK_ROOT = ".e2e/army/critical/";
type Entry = { path: string; sha256: string };

/** Both producer and consumer derive the expected files from the same SDK inventory.
 * Only the two manifest names are opened here. Never read or remove a path supplied by a receipt. */
export function phaseArchiveFiles(directory: string, hashes: Map<string, string>) {
  const sources = new Map<string, string>();
  let shared = 0;
  for (const phase of ["critical", "full", "development"]) {
    if (!hashes.has(phase + "/manifest.json")) continue;
    const { archive }: { archive?: { path: string; manifestSha256: string } } = JSON.parse(
      fs.readFileSync(path.join(directory, phase, "manifest.json"), "utf8"));
    if (!archive) continue;
    const run = typeof archive.path === "string" && archive.path.slice(SDK_ROOT.length);
    if (!run || archive.path !== SDK_ROOT + run || !/^runs\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/u.test(run)) {
      throw new Error("Invalid SDK archive path.");
    }
    const root = phase + "/" + run + "/";
    const receipt = root + "manifest.json";
    if (!hashes.has(receipt) || hashes.get(receipt) !== archive.manifestSha256) throw new Error("Unverified SDK archive.");
    const snapshot: { report: Entry; artifacts: Entry[] } = JSON.parse(fs.readFileSync(path.join(directory, receipt), "utf8"));
    if (snapshot.report.path !== archive.path + "/report.json") throw new Error("Missing SDK report.");
    if (!Array.isArray(snapshot.artifacts)) throw new Error("Missing SDK artifact list.");
    const seen = new Set<string>();
    for (const entry of [snapshot.report, ...snapshot.artifacts]) {
      const file = entry.path.slice(archive.path.length + 1);
      const original = root + file;
      const from = phase + "/" + file;
      if (entry.path !== archive.path + "/" + file || !/^(?:report\.json|(?:results|artifacts)\/.+)$/u.test(file) ||
        file.includes("\\") || file.split("/").some(part => ["", ".", "..", "sessions"].includes(part)) ||
        typeof entry.sha256 !== "string" || seen.has(original)) throw new Error("Invalid SDK inventory.");
      seen.add(original);
      const present = hashes.has(original);
      if (hashes.get(present ? original : from) !== entry.sha256) throw new Error("Missing or altered SDK evidence.");
      if (hashes.get(from) === entry.sha256) sources.set(original, from);
      if (!present) shared++;
    }
  }
  return { sources, shared };
}

/** Called only for a newly generated, passing CI bundle after inspecting and hashing every file.
 * The original SDK archive stays intact. A copy we cannot remove stays in the inventory. */
export function compactPhaseArchives(directory: string, files: Entry[]) {
  const hashes = new Map(files.map(file => [file.path, file.sha256]));
  if (hashes.size !== files.length) throw new Error("Ambiguous paths in CI evidence.");
  const { sources, shared } = phaseArchiveFiles(directory, hashes);
  if (shared) throw new Error("Incomplete CI bundle before compaction.");
  return files.filter(file => {
    if (!sources.has(file.path)) return true;
    try { fs.unlinkSync(path.join(directory, file.path)); }
    catch { return true; }
    return false;
  });
}
