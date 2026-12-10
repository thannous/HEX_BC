import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

export const RECEIPT_PATH = "docs/testing/shared-supabase-applications.json";
const nonEmpty = (value) => typeof value === "string" && value.trim().length > 0;
const strings = (value) => Array.isArray(value) && value.length > 0 && value.every(nonEmpty);

/** Only the recent inline format qualifies. Older receipts and metadata corrections use ordinary CI. */
export function validateReceiptAppend(before, after, root) {
  const { applications: previous, ...metadata } = before;
  const { applications, ...updatedMetadata } = after;
  if (!Array.isArray(previous) || !Array.isArray(applications)) throw new Error("Invalid migration application index");
  if (!isDeepStrictEqual(metadata, updatedMetadata) || applications.length <= previous.length ||
      !isDeepStrictEqual(previous, applications.slice(0, previous.length))) return false;

  const additions = applications.slice(previous.length);
  if (additions.some((entry) => !entry || !strings(entry.migrations))) {
    throw new Error("Missing migration list in appended receipt");
  }
  if (!additions.every((entry) => Object.keys(entry).every((key) => ["date", "title", "migrations", "checks"].includes(key)))) return false;
  const manifest = JSON.parse(readFileSync(path.join(root, "supabase/migrations.manifest.json"), "utf8"));
  for (const entry of additions) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(entry.date) || !Number.isFinite(Date.parse(entry.date)) ||
        new Date(entry.date).toISOString().slice(0, 10) !== entry.date || !nonEmpty(entry.title) ||
        !strings(entry.checks) || !strings(entry.migrations) || new Set(entry.migrations).size !== entry.migrations.length) {
      throw new Error("Invalid date, title, checks or migration list in appended receipt");
    }
    for (const name of entry.migrations) {
      if (!/^[0-9]+_[a-zA-Z0-9_]+$/u.test(name)) throw new Error("Invalid migration name in appended receipt");
      const file = name + ".sql";
      const full = path.join(root, "supabase/migrations", file);
      if (manifest.algorithm !== "sha256" || !Object.hasOwn(manifest.migrations, file) || !lstatSync(full).isFile() ||
          createHash("sha256").update(readFileSync(full, "utf8").replace(/\r\n/gu, "\n")).digest("hex") !== manifest.migrations[file]) {
        throw new Error("Appended receipt refers to an unverified migration: " + name);
      }
    }
  }
  return true;
}

// The Git guard opens the index by name; the restamp tool searches reports by prefix.
// A newly introduced reader needs its candidate-side tests before the fast route can resume.
const coveredReaders = new Set([
  ".github/workflows/quality-gate.yml",
  "scripts/ci-main-proof.mjs", "scripts/ci-migration-receipt.mjs", "scripts/ci-vitest-plan.mjs",
  "src/test/ci-main-proof.test.ts", "src/test/ci-migration-receipt.test.ts", "src/test/pre-push.test.ts",
  "src/test/supabase-migration-git-guard.ts", "src/test/supabase-migration-restamp.ts",
  "src/test/supabase-migration-restamp.test.ts",
]);

export function receiptReadersCovered(git) {
  const readers = git("grep", "-IlzE", "shared-supabase-|ci-migration-receipt|RECEIPT_PATH", "--", ".", ":(exclude)docs/**", ":(exclude)*.md", ":(exclude)*.sql");
  return readers.status === 1 || (readers.status === 0 &&
    readers.stdout.split("\0").filter(Boolean).every((file) => coveredReaders.has(file)));
}
