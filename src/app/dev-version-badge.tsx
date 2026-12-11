import "server-only";

import { execFileSync } from "node:child_process";

export type DevChange = { commit: string; committedAt: string; subject: string };
export type DevVersion = { branch: string; changes: DevChange[] };

/** How many of the last commits the badge lists as news. */
const changesShown = 15;
/** Under this age the version read from Git is reused: every page renders the layout. */
const reuseMs = 5_000;
let cached: { at: number; version: DevVersion | null } | undefined;

function git(args: string[]) {
  return execFileSync("git", args, { cwd: process.cwd(), encoding: "utf8", timeout: 1_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** Reads `git log --format=%h%x09%cI%x09%s` lines; a subject keeps its own tabs. */
export function parseDevChanges(log: string): DevChange[] {
  return log.split("\n").flatMap((line) => {
    const [commit, committedAt, ...subject] = line.split("\t");
    return commit && committedAt && subject.length ? [{ commit, committedAt, subject: subject.join("\t") }] : [];
  });
}

/** The checkout's branch and last commits, read at each render so a pull shows without a restart; null outside Git. */
export function readDevVersion(now = Date.now()): DevVersion | null {
  if (cached && now - cached.at < reuseMs) return cached.version;
  let version: DevVersion | null = null;
  try {
    const changes = parseDevChanges(git(["log", `-${changesShown}`, "--first-parent", "--format=%h%x09%cI%x09%s"]));
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (changes.length) version = { branch: branch === "HEAD" ? "détachée" : branch, changes };
  } catch {
    version = null;
  }
  cached = { at: now, version };
  return version;
}

/** Whether the footer shows it: a development server, never a TesterArmy campaign (journeys read the footer). */
export function devVersionBadgeShown(environment: NodeJS.ProcessEnv = process.env) {
  return environment.NODE_ENV === "development" && environment.E2E_ARMY !== "1";
}

/** The version a development server shows, or null: production, a TesterArmy campaign or no Git. */
export function shownDevVersion() {
  return devVersionBadgeShown() ? readDevVersion() : null;
}
