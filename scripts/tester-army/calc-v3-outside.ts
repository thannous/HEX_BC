// The entry points no calc-v3 phase exercises, and the proof the selector checks before it says so. Plain Node type
// stripping, as select-calc-v3.ts. Contract: docs/testing/tester-army-ci.md, "Sélection par impact des parcours
// critical".
//
// An entry point (a page, an API route, a script) that a change reaches must be accounted for, or every phase runs.
// The areas below are those the phases do not visit. The list only bounds what may be called outside: each entry
// point is checked against the tree of the selection itself, so a phase that starts visiting one of them brings its
// phases back without any edit here.
// - An unvisited page or route: no phase file (the phases' journeys and what they import) names its URL, by a string
//   or a regular expression. An API route also needs every application file that names its family (/api/<name>,
//   with a computed suffix too) to be loaded only by entry points outside the phases.
// - The login page: every phase signs in there, with the same controls as the login setup of the critical suite,
//   which runs with any critical journey; the change must select one (the login-signup rule of the map does).
// - A script under scripts/ that no calc-v3 job runs, loads or names (ci-invocations.ts, calcV3JobCorpus).
// The limit is the graph's: a page reached only by a click, or a URL computed with no literal, is not seen. The calc-v3
// campaign of main, after each push, and the nightly one still run every phase.
import fs from "node:fs";
import path from "node:path";

import { CALC_V3_PHASES, CALC_V3_PHASE_DEFINITIONS } from "./calc-v3-phases.ts";
import { calcV3JobCorpus, type InvocationCorpus } from "./ci-invocations.ts";
import {
  classifyPath, isEntryPoint, matchesAny, referenceMatchesRoute, reverseClosure, scanApiReferences, type ImpactMap, type SourceGraph,
} from "./select-journeys.ts";

export type OutsideArea = { id: string; paths: string[]; proof: "unvisited" | "sign-in" };

/**
 * Areas no calc-v3 phase is about: the login and signup pages, the profile and its AI access, the takeoff screens
 * outside an affaire. Not here: the affaire's takeoff tab (the phases open affaire pages under computed paths, which
 * cover it), the assistant (its dock is on every dashboard page).
 */
export const CALC_V3_OUTSIDE_AREAS: readonly OutsideArea[] = [
  { id: "login", paths: ["src/app/login/**"], proof: "sign-in" },
  { id: "signup", paths: ["src/app/signup/**"], proof: "unvisited" },
  { id: "profile-ai-access", paths: ["src/app/dashboard/profile/**", "src/app/api/ai-access/**", "src/app/auth/chatgpt/**"], proof: "unvisited" },
  { id: "takeoff-screens", paths: ["src/app/dashboard/takeoff/**", "src/app/dashboard/admin/takeoff/**"], proof: "unvisited" },
];

const APP = "src/app/";
const ROUTE_FILE = /\/(?:page|route)\.[cm]?[jt]sx?$/u;
/** The control calls of a sign-in, compared without whitespace. */
const CONTROL = /\.(getBy\w+|locator)\(((?:[^()]|\([^()]*\))*)\)/gu;
/** A /login of a string, a template or a regular expression (escaped slashes read as slashes). */
const LOGIN = /(?<=["'`/}\\])\/login(?![\w-])/gu;
const REGEX_PATH = /\\\/([\w-]+(?:\\\/[\w-]+)*)(\\\/)?/gu;

export type CalcV3Outside = {
  /** Why no phase exercises this entry point of a change's impact; null when one may. */
  entry: (member: string, changed: string) => string | null;
  /** The calc-v3 job file that runs, loads or names this script; null when none does. */
  runByJob: (script: string) => string | null;
  /** The phase files: the phases' journeys and what they import. */
  phaseFiles: () => Set<string>;
  /** The page and route files a phase file names. */
  visited: () => Set<string>;
  /** Whether the critical login setup proves what the phases do on the login page (signInProof), and why. */
  login: () => { proven: boolean; reason: string };
  jobCorpus: () => InvocationCorpus;
};

/** Journey code of the critical suite: a phase runs one of its journeys only when its table lists the file. */
const CRITICAL_JOURNEY_CODE = /^e2e\/army\/critical\/.+\.ts$/u;
/**
 * Under src/, only a unit test is outside the phases. The owned build of every phase type-checks the rest of
 * what the map calls non-runtime there (declarations, test utilities, the helpers of src/test), and the stack
 * preparation and campaign scripts spawn or read some by path (large-estimate-workbook.ts, src/test/fixtures).
 */
const UNIT_TEST = /\.test\.tsx?$/u;

/** An entry point no phase loads by its nature: journey code of the critical suite, a non-runtime file outside src/, a unit test. */
export function outsidePhaseSuites(map: ImpactMap, member: string): boolean {
  return CRITICAL_JOURNEY_CODE.test(member) || (matchesAny(member, map.nonRuntime) && (!member.startsWith("src/") || UNIT_TEST.test(member)));
}

/** The URL segments of a page or route file (route groups and parallel slots are not in the URL). */
export function routeUrlSegments(file: string): string[] | null {
  if (!file.startsWith(APP) || !ROUTE_FILE.test(file)) return null;
  return path.posix.dirname(file.slice(APP.length)).split("/").filter((segment) => segment !== "." && !/^\(.*\)$|^@/u.test(segment));
}

/**
 * The paths a text names under the application's top-level segments: strings and templates (scanApiReferences, a
 * trailing computed part covering every route below), and regular expressions. A bare top-level prefix ("/api/",
 * "/dashboard/" before a computed part or a regular expression group) names no page: it counts as that segment only,
 * a URL computed whole being the limit stated above.
 */
export function pathReferences(text: string, topLevel: ReadonlySet<string>) {
  // Escaped slashes belong to regular expressions, read below; as plain slashes they would end every path there.
  const references = scanApiReferences(text.replaceAll("\\/", "\u0001"), "/")
    .filter((reference) => topLevel.has(reference.segments[0]))
    .map((reference) => (reference.segments.length === 1 ? { ...reference, prefix: false } : reference));
  for (const match of text.matchAll(REGEX_PATH)) {
    const segments = match[1].split("\\/");
    // A regular expression asserts where the application went: its literal path, and one more segment when it goes on.
    if (topLevel.has(segments[0])) references.push({ segments: match[2] ? [...segments, "*"] : segments, prefix: false });
  }
  return references;
}

/** The control calls of a text, without whitespace: `getByRole("button","Seconnecter",{exact:true})`. */
function controls(text: string): string[] {
  return [...text.matchAll(CONTROL)].map((match) => `${match[1]}(${match[2].replace(/\s+/gu, "")})`);
}

/**
 * Whether the phases use the login page only as the critical login setup does: every /login of a phase file is the
 * readiness URL of a profile (a GET, as the critical runner's own) or opens a sign-in that, up to its URL check, uses
 * only controls the setup uses. Anything else (a link to it, a redirect expected there, another control) is unproven.
 */
export function signInProof(setup: { file: string; text: string }, phases: ReadonlyArray<{ file: string; text: string }>): { proven: boolean; reason: string } {
  const proven = new Set(controls(setup.text));
  for (const { file, text } of phases) {
    for (const match of text.matchAll(LOGIN)) {
      const line = text.slice(text.lastIndexOf("\n", match.index) + 1, match.index);
      if (/\b(?:readyUrl|url)\s*:/u.test(line)) continue;
      const end = text.indexOf("toHaveURL(", match.index);
      if (!/\b(?:open|goto)\(/u.test(line) || end === -1 || end - match.index > 6_000) {
        return { proven: false, reason: `${file} names /login outside a sign-in` };
      }
      const extra = controls(text.slice(match.index, end)).find((control) => !proven.has(control));
      if (extra) return { proven: false, reason: `${file} signs in with ${extra}, which ${setup.file} does not use` };
    }
  }
  return { proven: true, reason: `the phases sign in there with the controls of ${setup.file}` };
}

export function calcV3Outside(input: {
  root: string; map: ImpactMap; graph: SourceGraph; repositoryFiles: readonly string[]; runner: Set<string>; ownInputs: readonly string[];
}): CalcV3Outside {
  const { root, map, graph, repositoryFiles } = input;
  const read = (file: string) => { try { return fs.readFileSync(path.join(root, file), "utf8"); } catch { return ""; } };
  const once = <T>(compute: () => T) => { let value: T | undefined; return () => (value ??= compute()); };
  const phaseFiles = once(() => {
    const closure = new Set<string>();
    const pending = CALC_V3_PHASES.flatMap((phase) => [...CALC_V3_PHASE_DEFINITIONS[phase].tests]);
    while (pending.length) {
      const file = pending.pop()!;
      if (closure.has(file)) continue;
      closure.add(file);
      for (const target of graph.imports.get(file) ?? []) pending.push(target);
    }
    return closure;
  });
  const routes = once(() => repositoryFiles.flatMap((file) => {
    const segments = routeUrlSegments(file);
    return segments?.length ? [{ file, segments }] : [];
  }));
  const visited = once(() => {
    const topLevel = new Set(routes().map((route) => route.segments[0]));
    const named = new Set<string>();
    for (const file of phaseFiles()) {
      for (const reference of pathReferences(read(file), topLevel)) {
        for (const route of routes()) if (referenceMatchesRoute(reference, route.segments, false)) named.add(route.file);
      }
    }
    return named;
  });
  const jobCorpus = once(() => calcV3JobCorpus({ root, map, graph, repositoryFiles, runner: input.runner, phaseFiles: phaseFiles(), ownInputs: input.ownInputs }));
  const login = once(() => signInProof({ file: map.suite.setup, text: read(map.suite.setup) },
    [...phaseFiles()].sort().map((file) => ({ file, text: read(file) }))));
  const isVisited = (member: string) => {
    const directory = path.posix.dirname(member);
    return [...visited()].some((route) => path.posix.dirname(route) === directory || route.startsWith(`${directory}/`));
  };
  const area = (member: string) => CALC_V3_OUTSIDE_AREAS.find((candidate) => matchesAny(member, candidate.paths));
  // An application file that names an API family: the entry points that load it must all be outside the phases.
  const familyRefusal = new Map<string, string | null>();
  const family = (member: string): string | null => {
    const name = routeUrlSegments(member)?.[1];
    if (!name) return `${member} is not an API route`;
    const literal = `/api/${name}`;
    if (!familyRefusal.has(literal)) {
      let refusal: string | null = null;
      for (const file of repositoryFiles) {
        if (refusal || !file.startsWith("src/") || file.startsWith(`${APP}api/${name}/`) || matchesAny(file, map.nonRuntime) ||
          !matchesAny(file, map.graph.apiCallers) || matchesAny(file, map.graph.apiCallersExcluded)) continue;
        if (!new RegExp(`${literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\w-])`, "u").test(read(file))) continue;
        for (const entry of reverseClosure(graph, file)) {
          if (!isEntryPoint(graph, entry) || unvisitedPage(entry) || outsideSuite(entry)) continue;
          refusal = `${file} names ${literal} and is loaded by ${entry}`;
          break;
        }
      }
      familyRefusal.set(literal, refusal);
    }
    return familyRefusal.get(literal)!;
  };
  const unvisitedPage = (entry: string) => area(entry)?.proof === "unvisited" && !entry.startsWith(`${APP}api/`) && !isVisited(entry);
  const outsideSuite = (entry: string) => outsidePhaseSuites(map, entry);
  const runByJob = (script: string) => jobCorpus().files.get(script) ?? null;
  const criticalRuns = new Map<string, boolean>();
  const entry = (member: string, changed: string): string | null => {
    if (member.startsWith("scripts/")) {
      if (matchesAny(member, map.full) || runByJob(member)) return null;
      return `${member}: no calc-v3 job runs, loads or names it`;
    }
    const found = area(member);
    if (!found) return null;
    if (found.proof === "sign-in") {
      if (!criticalRuns.has(changed)) {
        criticalRuns.set(changed, !["docs", "non-runtime", "known-unexercised"].includes(classifyPath(map, graph, changed, "pull_request").class));
      }
      if (!criticalRuns.get(changed) || !login().proven) return null;
      return `${member} (${found.id}): ${login().reason}, which the critical selection runs for this change`;
    }
    if (isVisited(member)) return null;
    if (member.startsWith(`${APP}api/`) && family(member)) return null;
    return `${member} (${found.id}): no phase visits it`;
  };
  return { entry, runByJob, phaseFiles, visited, login, jobCorpus };
}
