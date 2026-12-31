import fs from "node:fs";
import path from "node:path";

import {
  computeSupabaseMigrationHashes,
  MANIFEST_PATH,
  readMigrationManifest,
  serializeMigrationManifest,
} from "../src/test/supabase-migrations";

const rootDirectory = process.cwd();
const manifestPath = path.join(rootDirectory, MANIFEST_PATH);
const currentHashes = computeSupabaseMigrationHashes(rootDirectory);
const recorded = fs.existsSync(manifestPath) ? readMigrationManifest(rootDirectory) : {};

for (const [fileName, hash] of Object.entries(recorded)) {
  if (!currentHashes[fileName]) {
    throw new Error(`Manifest migration was deleted: ${fileName}`);
  }
  if (currentHashes[fileName] !== hash) {
    throw new Error(`Refusing to update the hash of a deployed migration: ${fileName}`);
  }
}

const migrations = { ...recorded, ...currentHashes };
fs.writeFileSync(manifestPath, serializeMigrationManifest(migrations), "utf8");
console.log(
  `Supabase migration manifest contains ${Object.keys(migrations).length} immutable entries.`
);
