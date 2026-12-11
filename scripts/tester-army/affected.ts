import { spawnSync } from "node:child_process";
import { LOGIN_SETUP } from "./journey-selections.mjs";
import { selectFromRepository, type Selection } from "./select-journeys.ts";

type Impact = Pick<Selection, "mode" | "files" | "reason" | "fullOnly">;

export function affectedJourneys(selection: Impact): string[] {
  // A full fallback can have an empty critical list. Never silently run just the takeoff half.
  if (selection.mode === "full") {
    throw new Error(`${selection.reason}. Select the affected journeys with npm run e2e:army:ci -- full --files <paths>.`);
  }
  const files = new Set([...selection.files, ...selection.fullOnly.files]);
  files.delete(LOGIN_SETUP);
  if (!files.size && (selection.mode !== "none" || selection.fullOnly.mode !== "none")) {
    throw new Error("No business journey in the selection.");
  }
  return [...files].sort();
}

if (import.meta.main) {
  const selection = selectFromRepository(process.cwd(), { event: "pull_request", base: "origin/main", head: "HEAD" });
  const files = affectedJourneys(selection);
  if (files.length === 0) console.log("No affected journeys.");
  else {
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/run-tester-army-ci.ts", "full", "--files", files.join(",")],
      { stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
