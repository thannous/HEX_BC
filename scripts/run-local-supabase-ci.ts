import { fork } from "node:child_process";
import { readdirSync } from "node:fs";
import { parseLocalSupabaseCiArguments, runLocalSupabaseCi } from "../src/test/local-supabase-ci";
import { pgTapGroups, reservedSiblingPorts } from "../src/test/pg-tap-groups";

// The two helpers own disposable stacks. A successful exit without the receipt
// (including a signal during cleanup) cannot qualify a group.
function startHelper(files: string[], index: number) {
  const child = fork(process.argv[1], ["--skip-rls", "--files", files.join(",")], {
    env: { ...process.env, DB_CI_HELPER_GROUP: String(index + 1) },
  });
  return new Promise<boolean>((resolve) => {
    let confirmed = false;
    child.on("message", message => { confirmed = message === files.join(","); });
    child.on("error", () => resolve(false));
    child.on("close", code => resolve(code === 0 && confirmed));
  });
}

async function main() {
  const args = process.argv.slice(2);
  const options = parseLocalSupabaseCiArguments(args);
  if (process.env.DB_CI_PARALLEL_PGTAP !== "1") return runLocalSupabaseCi(options);
  if (args.length) {
    const group = Number(process.env.DB_CI_HELPER_GROUP);
    if (!process.send || ![1, 2].includes(group) || !options.skipRlsMatrix || !options.pgTapFiles) {
      throw new Error("Expected an isolated pgTAP helper");
    }
    // If only the parent was cancelled, trigger the native stack's own signal
    // cleanup. Remove the IPC listener after cleanup so a finished child exits.
    const stop = () => process.kill(process.pid, "SIGTERM");
    process.once("disconnect", stop);
    try {
      if (!process.connected) throw new Error("Missing pgTAP coordinator");
      await runLocalSupabaseCi({ ...options, reservedPorts: reservedSiblingPorts(group), pgTapGroup: "helper" });
      process.send(options.pgTapFiles.join(","));
    } finally {
      process.off("disconnect", stop);
    }
    return;
  }
  const inventory = readdirSync("supabase/tests/database").filter(file => file.endsWith(".sql"));
  const [primary, ...others] = pgTapGroups(inventory);
  // Apply the same file, symlink and identity checks to the entire inventory before forking.
  const verified = parseLocalSupabaseCiArguments(["--files", inventory.join(",")]).pgTapFiles;
  if (!verified || verified.some((file, i) => file !== inventory[i]) || verified.length !== inventory.length) {
    throw new Error("Invalid pgTAP inventory");
  }
  const helpers = Promise.all(others.map(startHelper));
  try {
    await runLocalSupabaseCi({ reservedPorts: reservedSiblingPorts(0), pgTapFiles: primary, pgTapGroup: async () => {
      if (!(await helpers).every(Boolean)) throw new Error("An isolated pgTAP group failed");
      console.log(`All ${inventory.length} SQL files passed across three isolated stacks.`);
    } });
  } finally {
    await helpers;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
