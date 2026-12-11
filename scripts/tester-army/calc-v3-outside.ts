// The entry points no calc-v3 phase exercises, and the proof the selector checks before it says so. Plain Node type
// stripping, as select-calc-v3.ts. Contract: docs/testing/tester-army-ci.md, "Sélection par impact des parcours
// critical".
//
// An entry point (a page, an API route, a script) that a change reaches must be accounted for, or every phase runs.
// The areas below are those the phases do not visit. The list only bounds what may be called outside: each entry
// point is checked against the tree of the selection itself, so a phase that starts visiting one of them brings its
// phases back without any edit here.
// - An unvisited page or route: no phase file (the phases' journeys and what they import) names its URL, by a string,
//   an absolute URL or a regular expression. An API route also needs every application file that names its family
//   (/api/<name>, with a computed suffix too) to be loaded only by entry points outside the phases.
// - The login page: the phases go there only to sign in, with the controls of their login setups (signInProof). A
//   change there runs its sign-in witnesses (signInWitnesses): for each login setup, browser target, server mode and
//   collector setting the phases use, the phase with the shortest measured journeys. Unproven, every phase runs. A
//   phase can also land on the login page without naming it: clearState() reopens app.url, /login for the phases
//   with the collector, and an anonymous open of a dashboard page redirects there. The witness of each pair lands
//   there the same way only if its own journeys do: that landing is a stated limit, not a proof.
// - A script under scripts/ that no calc-v3 job runs, loads or names (ci-invocations.ts, calcV3JobCorpus).
// The limit is the graph's: a page reached only by a click, or a URL computed with no literal (`"/dashboard/" + x`
// names /dashboard only), is not seen. The calc-v3 campaign of main, after each push, and the nightly one still run
// every phase.
import fs from "node:fs";
import path from "node:path";

import { CALC_V3_PHASES, CALC_V3_PHASE_DEFINITIONS, type CalcV3Phase, type CalcV3PhaseDefinition } from "./calc-v3-phases.ts";
import { calcV3JobCorpus, executableText, type InvocationCorpus } from "./ci-invocations.ts";
import {
  isEntryPoint, matchesAny, referenceMatchesRoute, reverseClosure, scanApiReferences, type ApiReference, type ImpactMap, type SourceGraph,
} from "./select-journeys.ts";

type OutsideArea = { id: string; paths: string[]; proof: "unvisited" | "sign-in" };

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

// Only these pages and handlers belong to the vertical survey. A new route reached through
// the same server module must establish its own impact in calcV3Impact.
const verticalRegister = "src/app/dashboard/affaires/[projectId]/takeoff/liaisons-verticales";
const surveyApi = "src/app/api/affaires/[projectId]/takeoff/reperage";
const surveyEntries = [
  `${verticalRegister}/page.tsx`, `${verticalRegister}/reperage/page.tsx`,
  `${surveyApi}/detect/route.ts`, `${surveyApi}/propose-calage/route.ts`,
];
/** Links to the register from the estimate editor, the takeoff item and the affaire, and controls on its survey. */
export function namesVerticalSurvey(text: string): boolean {
  return /liaisons[- ]verticales|plan de repérage|détecter les verticales|propose-calage|reperage\/detect/iu.test(text)
    || /(?:ouvrir|compléter) la rubrique|repérée sur/iu.test(text)
    // The accessible name of the receipt link is just "Reçu"; supplier messages also use the word in sentences.
    || /["'`/|^]reçu(?:["'`/$|])/iu.test(text);
}

const APP = "src/app/";
const ROUTE_FILE = /\/(?:page|route)\.[cm]?[jt]sx?$/u;
/** The control calls of a sign-in, compared without whitespace. */
const CONTROL = /\.(getBy\w+|locator)\(((?:[^()]|\([^()]*\))*)\)/gu;
/** A locator kept in a variable: its name and the call that builds it. */
const DECLARED_CONTROL = /\b(?:const|let|var)\s+(\w+)\s*=\s*[^;\n]*?(\.(?:getBy\w+|locator)\((?:[^()\n]|\([^()\n]*\))*\))/gu;
/** Any /login, whatever comes before it (a quote, an origin, an escaped slash in a regular expression). */
const LOGIN = /\/login(?![\w-])/gu;
const REGEX_PATH = /\\\/([\w-]+(?:\\\/[\w-]+)*)(\\\/)?/gu;

export type CalcV3Outside = {
  /**
   * Why no phase, or only the listed ones, exercises this entry point of a change's impact; null when the selector
   * cannot say (every phase then runs).
   */
  entry: (member: string) => { reason: string; phases: CalcV3Phase[] } | null;
  /** The calc-v3 job file that runs, loads or names this script; null when none does. */
  runByJob: (script: string) => string | null;
  /** The phase files: the phases' journeys and what they import. */
  phaseFiles: () => Set<string>;
  /** The page and route files a phase file names. */
  visited: () => Set<string>;
  /** Whether the phases go to the login page only to sign in as their setups do (signInProof), and why. */
  login: () => { proven: boolean; reason: string };
  /** The phases a change of the login page runs (signInWitnesses). */
  witnesses: () => CalcV3Phase[];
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
function routeUrlSegments(file: string): string[] | null {
  if (!file.startsWith(APP) || !ROUTE_FILE.test(file)) return null;
  return path.posix.dirname(file.slice(APP.length)).split("/").filter((segment) => segment !== "." && !/^\(.*\)$|^@/u.test(segment));
}

/**
 * The paths a text names under the application's top-level segments: strings and templates (scanApiReferences, a
 * trailing computed part covering every route below), absolute URLs (their origin dropped), and regular expressions.
 * A bare top-level prefix ("/api/", "/dashboard/" before a computed part or a regular expression group) names no page:
 * it counts as that segment only, a URL computed whole being the limit stated above.
 */
export function pathReferences(source: string, topLevel: ReadonlySet<string>) {
  const text = source.replace(/\bhttps?:\/\/[^\s/"'`]+/gu, "");
  // Escaped slashes belong to regular expressions, read below; as plain slashes they would end every path there.
  const references = scanApiReferences(text.replaceAll("\\/", "\u0001"), "/")
    .filter((reference) => topLevel.has(reference.segments[0]))
    .map((reference): ApiReference => (reference.segments.length === 1 ? { ...reference, scope: "endpoint" } : reference));
  for (const match of text.matchAll(REGEX_PATH)) {
    const segments = match[1].split("\\/");
    // A regular expression asserts where the application went: its literal path, and one more segment when it goes on.
    if (topLevel.has(segments[0])) references.push({ segments: match[2] ? [...segments, "*"] : segments, scope: "endpoint" });
  }
  return references;
}

/** The control calls of a text, without whitespace: `getByRole("button","Seconnecter",{exact:true})`. */
function controls(text: string): string[] {
  return [...text.matchAll(CONTROL)].map((match) => `${match[1]}(${match[2].replace(/\s+/gu, "")})`);
}

/**
 * Whether the phases go to the login page only to sign in as their login setups do. Every /login of a phase file, in
 * any form (a path, an absolute URL, a regular expression), must be the readiness URL of a profile (a `readyUrl:`
 * property; a `url:` property only beside one, the profile's own app.url) or open a sign-in that, up to its check of
 * a dashboard URL (a negated check does not end it), uses only controls the setups use, declared in the window or
 * before it. Each setup must itself sign in there: an empty proof proves nothing. Anything else (a link to the page, a
 * redirect expected there, another control) leaves it unproven.
 */
export function signInProof(setups: ReadonlyArray<{ file: string; text: string }>,
  phases: ReadonlyArray<{ file: string; text: string }>): { proven: boolean; reason: string } {
  const proven = new Set(setups.flatMap((setup) => controls(setup.text)));
  const signedIn = new Set<string>();
  for (const phase of phases) {
    const text = executableText(phase.file, phase.text);
    // Locators kept in a variable: `const forgotten = screen.getByRole(...)` before the sign-in, `forgotten.tap()` in it.
    const declared = [...text.matchAll(DECLARED_CONTROL)].map((match) => ({ index: match.index, name: match[1], control: controls(match[2])[0] }));
    for (const match of text.matchAll(LOGIN)) {
      const line = text.slice(text.lastIndexOf("\n", match.index) + 1, match.index);
      const opens = /\b(?:open|goto)\(/u.test(line);
      const near = text.slice(Math.max(0, match.index - 300), match.index + 300);
      if (!opens && (/^\s*readyUrl\s*:/u.test(line) || (/^\s*url\s*:/u.test(line) && /\breadyUrl\s*:/u.test(near)))) continue;
      // The sign-in ends at the first URL check that names the dashboard.
      let end = text.indexOf("toHaveURL(", match.index);
      while (end !== -1 && (text.slice(end - 4, end) === "not." || !/dashboard/u.test(text.slice(end, text.indexOf(")", end + 10) + 1)))) {
        end = text.indexOf("toHaveURL(", end + 1);
      }
      if (!opens || end === -1 || end - match.index > 6_000) return { proven: false, reason: `${phase.file} names /login outside a sign-in` };
      const window = text.slice(match.index, end);
      const used = declared.filter((entry) => entry.index < match.index && entry.control && new RegExp(`\\b${entry.name}\\b`, "u").test(window));
      const extra = [...controls(window), ...used.map((entry) => entry.control!)].find((control) => !proven.has(control));
      if (extra) return { proven: false, reason: `${phase.file} signs in with ${extra}, which no login setup of the phases uses` };
      signedIn.add(phase.file);
    }
  }
  const silent = setups.find((setup) => !signedIn.has(setup.file));
  if (silent || !setups.length) return { proven: false, reason: `${silent?.file ?? "no login setup"} does not sign in at /login` };
  return { proven: true, reason: `the phases sign in there only as ${setups.map((setup) => setup.file).join(" and ")} do` };
}

/**
 * The (login setup, browser target, server mode, collector) of each phase: what signing in depends on beside the login
 * page. The collector changes the server's network guard and the profile's app.url (/login).
 */
export function signInPairs(definitions: Readonly<Record<CalcV3Phase, CalcV3PhaseDefinition>> = CALC_V3_PHASE_DEFINITIONS): Map<string, CalcV3Phase[]> {
  const pairs = new Map<string, CalcV3Phase[]>();
  for (const phase of CALC_V3_PHASES) {
    const definition = definitions[phase];
    const key = `${definition.tests[0]} on ${definition.target ?? "chromium-desktop"} (${definition.serverMode}${definition.sentinelCollector ? ", collector" : ""})`;
    pairs.set(key, [...(pairs.get(key) ?? []), phase]);
  }
  return pairs;
}

/** For each pair of signInPairs, the phase with the shortest measured journeys (`seconds`), in the phase order. */
export function signInWitnesses(seconds: (phase: CalcV3Phase) => number,
  definitions: Readonly<Record<CalcV3Phase, CalcV3PhaseDefinition>> = CALC_V3_PHASE_DEFINITIONS): CalcV3Phase[] {
  const chosen = new Set([...signInPairs(definitions).values()].map((phases) =>
    phases.reduce((best, phase) => (seconds(phase) < seconds(best) ? phase : best))));
  return CALC_V3_PHASES.filter((phase) => chosen.has(phase));
}

export function calcV3Outside(input: {
  root: string; map: ImpactMap; graph: SourceGraph; repositoryFiles: readonly string[]; runner: Set<string>; ownInputs: readonly string[];
  /** The measured seconds of a phase (army-shards.json, calcV3), to choose the sign-in witnesses. */
  seconds: (phase: CalcV3Phase) => number;
}): CalcV3Outside {
  const { root, map, graph, repositoryFiles } = input;
  const read = (file: string) => { try { return fs.readFileSync(path.join(root, file), "utf8"); } catch { return ""; } };
  const once = <T>(compute: () => T) => { let value: T | undefined; return () => (value ??= compute()); };
  const owners = once(() => {
    const byFile = new Map<string, Set<CalcV3Phase>>();
    for (const phase of CALC_V3_PHASES) {
      const pending = [...CALC_V3_PHASE_DEFINITIONS[phase].tests];
      while (pending.length) {
        const file = pending.pop()!;
        const phases = byFile.get(file) ?? new Set<CalcV3Phase>();
        if (phases.has(phase)) continue;
        phases.add(phase);
        byFile.set(file, phases);
        for (const target of graph.imports.get(file) ?? []) pending.push(target);
      }
    }
    return byFile;
  });
  const phaseFiles = once(() => new Set(owners().keys()));
  const routes = once(() => repositoryFiles.flatMap((file) => {
    const segments = routeUrlSegments(file);
    return segments?.length ? [{ file, segments }] : [];
  }));
  const visits = once(() => {
    const topLevel = new Set(routes().map((route) => route.segments[0]));
    const named = new Map<string, Set<CalcV3Phase>>();
    for (const [file, phases] of owners()) {
      for (const reference of pathReferences(read(file), topLevel)) {
        for (const route of routes()) {
          if (!referenceMatchesRoute(reference, route.segments, false)) continue;
          const visitors = named.get(route.file) ?? new Set<CalcV3Phase>();
          for (const phase of phases) visitors.add(phase);
          named.set(route.file, visitors);
        }
      }
    }
    return named;
  });
  const visited = once(() => new Set(visits().keys()));
  const surveyPhases = once(() => {
    // Keep family URLs (including a computed affaire suffix), direct API access and the
    // visible controls that enter the survey. A hit in an imported helper counts for each owner.
    const phases = new Set(surveyEntries.flatMap((entry) => [...(visits().get(entry) ?? [])]));
    for (const [file, users] of owners()) {
      if (!namesVerticalSurvey(read(file))) continue;
      for (const phase of users) phases.add(phase);
    }
    return CALC_V3_PHASES.filter((phase) => phases.has(phase));
  });
  const jobCorpus = once(() => calcV3JobCorpus({ root, map, graph, repositoryFiles, runner: input.runner, phaseFiles: phaseFiles(), ownInputs: input.ownInputs }));
  const login = once(() => {
    const setups = [...new Set(CALC_V3_PHASES.map((phase) => CALC_V3_PHASE_DEFINITIONS[phase].tests[0]))].sort();
    return signInProof(setups.map((file) => ({ file, text: read(file) })), [...phaseFiles()].sort().map((file) => ({ file, text: read(file) })));
  });
  const witnesses = once(() => signInWitnesses(input.seconds));
  const isVisited = (member: string) => {
    const directory = path.posix.dirname(member);
    return [...visited()].some((route) => path.posix.dirname(route) === directory || route.startsWith(`${directory}/`));
  };
  const area = (member: string) => CALC_V3_OUTSIDE_AREAS.find((candidate) => matchesAny(member, candidate.paths));
  const unvisitedPage = (entry: string) => area(entry)?.proof === "unvisited" && !entry.startsWith(`${APP}api/`) && !isVisited(entry);
  // An application file that names an API family: the entry points that load it must all be outside the phases.
  const familyRefusal = new Map<string, string | null>();
  const family = (member: string): string | null => {
    const name = routeUrlSegments(member)?.[1];
    if (!name) return `${member} is not an API route`;
    const literal = `/api/${name}`;
    if (!familyRefusal.has(literal)) {
      let refusal: string | null = null;
      const names = new RegExp(`${literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\w-])`, "u");
      for (const file of repositoryFiles) {
        if (refusal || !file.startsWith("src/") || file.startsWith(`${APP}api/${name}/`) || matchesAny(file, map.nonRuntime) ||
          !matchesAny(file, map.graph.apiCallers) || matchesAny(file, map.graph.apiCallersExcluded) || !names.test(read(file))) continue;
        for (const entry of reverseClosure(graph, file)) {
          if (!isEntryPoint(graph, entry) || unvisitedPage(entry) || outsidePhaseSuites(map, entry)) continue;
          refusal = `${file} names ${literal} and is loaded by ${entry}`;
          break;
        }
      }
      familyRefusal.set(literal, refusal);
    }
    return familyRefusal.get(literal)!;
  };
  const runByJob = (script: string) => jobCorpus().files.get(script) ?? null;
  const entry = (member: string): { reason: string; phases: CalcV3Phase[] } | null => {
    if (member.startsWith("scripts/")) {
      if (matchesAny(member, map.full) || runByJob(member)) return null;
      return { reason: `${member}: no calc-v3 job runs, loads or names it`, phases: [] };
    }
    if (surveyEntries.includes(member)) {
      const phases = surveyPhases();
      if (!phases.length) return null;
      return { reason: `${member}: phases reaching the vertical survey by route or control (${phases.join(", ")})`, phases };
    }
    const found = area(member);
    if (!found) return null;
    if (found.proof === "sign-in") {
      if (!login().proven) return null;
      return { reason: `${member} (${found.id}): ${login().reason}; its sign-in witnesses run (${witnesses().join(", ")})`, phases: witnesses() };
    }
    if (isVisited(member)) return null;
    if (member.startsWith(`${APP}api/`) && family(member)) return null;
    return { reason: `${member} (${found.id}): no phase visits it`, phases: [] };
  };
  return { entry, runByJob, phaseFiles, visited, login, witnesses, jobCorpus };
}
