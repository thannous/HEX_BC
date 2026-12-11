import "server-only";

import { execFileSync } from "node:child_process";

import { isLocalRuntime } from "@/lib/local-runtime";

export type DevChange = { commit: string; committedAt: string; subject: string };
/** `build`: the development server (`dev`) follows the checkout; the local production build (`local`) shows what it was built from. */
export type DevVersion = { branch: string; changes: DevChange[]; build: "dev" | "local" };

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

/**
 * The running version: on a development server, the checkout's branch and last commits, read at each render so a pull
 * shows without a restart; on the local production build, the commit and branch it was built from (its launcher passes
 * them), since a later pull does not change what it serves. Null outside Git, or without the build's commit.
 */
export function readDevVersion(now = Date.now()): DevVersion | null {
  if (cached && now - cached.at < reuseMs) return cached.version;
  let version: DevVersion | null = null;
  try {
    const development = process.env.NODE_ENV === "development";
    const revision = development ? "HEAD" : process.env.MERGEONE_LOCAL_BUILD_COMMIT ?? "";
    if (/^(?:HEAD|[0-9a-f]{40})$/.test(revision)) {
      const changes = parseDevChanges(git(["log", `-${changesShown}`, "--first-parent", "--format=%h%x09%cI%x09%s", revision, "--"]));
      const branch = development ? git(["rev-parse", "--abbrev-ref", "HEAD"]) : process.env.MERGEONE_LOCAL_BUILD_BRANCH || "HEAD";
      if (changes.length) version = { branch: branch === "HEAD" ? "détachée" : branch, changes, build: development ? "dev" : "local" };
    }
  } catch {
    version = null;
  }
  cached = { at: now, version };
  return version;
}

/** Whether the footer shows it: MergeOne local (development server or local production build), never a TesterArmy campaign (journeys read the footer). */
export function devVersionBadgeShown() {
  return isLocalRuntime() && process.env.E2E_ARMY !== "1";
}

/** The version MergeOne local shows, or null: the hosted application, a TesterArmy campaign or no Git. */
export function shownDevVersion() {
  return devVersionBadgeShown() ? readDevVersion() : null;
}
