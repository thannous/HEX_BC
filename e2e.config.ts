import { armyDesktopProfile } from "./scripts/tester-army/desktop-profile.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";
import { chatgpt } from "e2e/oauth/chatgpt";
import { ARMY_DEFAULT_AGENT_MODEL } from "./e2e/army/anonymous-navigation-support";
import { assertInstalledDependencies } from "./scripts/tester-army/installed-dependencies.mjs";
import { armyDecisionFilter, armyImpactFilter } from "./scripts/tester-army/impact-filter";
import {
  ANONYMOUS_SELECTION, PERFORMANCE_SELECTION, coverageSelection, criticalSelection,
} from "./scripts/tester-army/journey-selections.mjs";
import { labFictionalApiKey } from "./e2e/army/local/lab-fictional-key";

assertInstalledDependencies();

const critical = process.env.E2E_ARMY_SUITE === "critical";
const full = critical && process.env.E2E_ARMY_CRITICAL_SELECTION === "full";
const localBusiness = critical && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
const nativeWebMcp = localBusiness && process.env.E2E_ARMY_NATIVE_WEBMCP === "1";
const coverage = process.env.E2E_ARMY_SUITE === "coverage";
const performance = process.env.E2E_ARMY_SUITE === "performance";
const tests = critical
  ? criticalSelection(process.env.E2E_ARMY_CRITICAL_SELECTION, localBusiness)
  : coverage
    ? coverageSelection(process.env.E2E_COVERAGE_SCENARIO_SET, process.env.E2E_GENERATED_COMPONENTS_SELECTION)
    : performance ? PERFORMANCE_SELECTION : ANONYMOUS_SELECTION;
const live = performance && process.env.E2E_ARMY_SERVER_MODE === "live";
const ownedAnonymous = process.env.E2E_ARMY_SUITE === "anonymous" && process.env.E2E_ARMY_SERVER_MODE === "owned-anonymous";
const production = performance || process.env.E2E_ARMY_SERVER_MODE === "production";
// Use the same compiler as the production build for the owned development phase. On a cold
// webpack server even /dashboard can hold the login redirect beyond the assertion's deadline.
const developmentPhase = localBusiness && process.env.E2E_ARMY_CRITICAL_SELECTION === "development";
const output = coverage ? ".e2e/army/coverage" : critical ? ".e2e/army/critical" : performance ? ".e2e/army/performance" : ".e2e/army";
const baseUrl = new URL(
  process.env.E2E_ARMY_BASE_URL ?? "http://localhost:3107"
);
if (
  baseUrl.protocol !== "http:" ||
  !["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname) ||
  baseUrl.username ||
  baseUrl.password ||
  baseUrl.pathname !== "/" ||
  baseUrl.search ||
  baseUrl.hash ||
  baseUrl.port === "0"
) {
  throw new Error("Tester Army requires a loopback HTTP origin with a fixed port.");
}

// Journeys share one account, tenant and ARMY fixtures: one worker by default.
// On 16/10/2026 (WSL, full critical suite) 3 workers first failed 2 runs out of
// 2 on the estimate-creation lock race (40001), then 2 workers failed 2 runs out
// of 3 on a transient HUB02 double render. With both fixed (GATE and HUB11
// journeys), 2 workers passed the full critical suite twice (68/68) and are
// qualified; 3 or 4 stay exploratory. Above 1, accepted only for critical
// journeys on the owned ephemeral stack, whose runner alone sets
// E2E_ARMY_LOCAL_DB_URL; never against a shared stack or for performance.
const workersSetting = process.env.E2E_ARMY_WORKERS ?? "";
if (workersSetting !== "" && !/^[1-4]$/.test(workersSetting)) {
  throw new Error(`E2E_ARMY_WORKERS must be an integer from 1 to 4 (default 1); received "${workersSetting}".`);
}
const workers = workersSetting === "" ? 1 : Number(workersSetting);
const dogfoodPerformance = performance && process.env.E2E_DOGFOOD_OWNED_STACK === "1";

// One retry, asked only by the CI launcher of the critical and full campaigns
// (scripts/run-tester-army-ci.ts): it tells a journey that fails intermittently
// from one that fails twice, and never makes a campaign green. The e2e CLI exits
// 0 on a journey that passed on its retry; scripts/run-tester-army.mjs, the
// launcher and the aggregate keep it red (scripts/tester-army/journey-outcomes.ts).
// A workstation run keeps zero, and no value above one is accepted.
const retriesSetting = process.env.E2E_ARMY_RETRIES ?? "";
if (!["", "0", "1"].includes(retriesSetting)) {
  throw new Error(`E2E_ARMY_RETRIES must be 0 or 1 (default 0); received "${retriesSetting}".`);
}
if (retriesSetting === "1" && !critical) {
  throw new Error("E2E_ARMY_RETRIES=1 is reserved for the critical and full campaigns of run-tester-army-ci.ts in CI.");
}
const retries = retriesSetting === "1" ? 1 : 0;
if (workers > 1 && !(critical && process.env.E2E_ARMY_LOCAL_DB_URL)) {
  throw new Error("E2E_ARMY_WORKERS above 1 is reserved for critical journeys on the owned ephemeral stack (npm run e2e:army:local or e2e:army:ci).");
}

// Next dev identifies itself as localhost; preserve hydration without config edits.
baseUrl.hostname = "localhost";
const app = {
  url: baseUrl.origin,
  readyUrl: `${baseUrl.origin}/login`,
  environment: "test" as const,
  ...(!live && !ownedAnonymous ? { command: {
    executable: process.execPath,
    args: [
      path.resolve("node_modules/next/dist/bin/next"),
      ...(production ? ["start"] : ["dev", developmentPhase ? "--turbopack" : "--webpack"]),
      ...(coverage && process.env.E2E_COVERAGE_STRIP_TYPES === "1" ? ["--experimental-next-config-strip-types"] : []),
      "--hostname",
      "localhost",
      "--port",
      baseUrl.port || "80",
    ],
    cwd: process.cwd(),
    // Only these per-run backend values reach the owned app. No login secrets.
    inheritEnv: [
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      ...((critical || performance || coverage) ? ["SUPABASE_SERVICE_ROLE_KEY"] : []),
    ],
    env: {
      E2E_ARMY: "1",
      ...(nativeWebMcp ? { MERGEONE_WEBMCP: "1" } : {}),
      ...(nativeWebMcp && process.env.E2E_ARMY_ATELIER_SDK === "1" ? { MERGEONE_ATELIER_UI_SDK: "1" } : {}),
      ...(localBusiness && process.env.E2E_ARMY_LOCAL_RECOVERY_SECRET
        ? { CRON_SECRET: process.env.E2E_ARMY_LOCAL_RECOVERY_SECRET }
        : {}),
      ...((critical || coverage) ? { TAKEOFF_MODULE_ENABLED_BY_DEFAULT: "1" } : {}),
      NEXT_TELEMETRY_DISABLED: "1",
      ...(coverage || localBusiness ? {
        NODE_OPTIONS: `--import=${pathToFileURL(path.resolve("scripts/tester-army/coverage-network-guard.mjs")).href}`,
        E2E_COVERAGE_BACKEND_ORIGIN: process.env.E2E_COVERAGE_BACKEND_ORIGIN!,
        E2E_ARMY_BASE_URL: baseUrl.origin,
        E2E_COVERAGE_NETWORK_LOG: process.env.E2E_COVERAGE_NETWORK_LOG!,
        GEMINI_API_KEY: "",
        GOOGLE_GENERATIVE_AI_API_KEY: "",
        ...(localBusiness ? { E2E_ARMY_BLOCK_WORKERS: "1" } : {}),
      } : {}),
      ...(dogfoodPerformance ? {
        NODE_OPTIONS: [
          "scripts/tester-army/coverage-network-guard.mjs",
          "scripts/tester-army/performance-network-probe.mjs",
        ].map((file) => `--import=${pathToFileURL(path.resolve(file)).href}`).join(" "),
        E2E_DOGFOOD_OWNED_STACK: "1",
        E2E_DOGFOOD_FETCH_LOG: process.env.E2E_DOGFOOD_FETCH_LOG!,
        E2E_COVERAGE_BACKEND_ORIGIN: process.env.E2E_COVERAGE_BACKEND_ORIGIN!,
        E2E_ARMY_BASE_URL: baseUrl.origin,
        E2E_COVERAGE_NETWORK_LOG: process.env.E2E_COVERAGE_NETWORK_LOG!,
        E2E_ARMY_BLOCK_WORKERS: "1",
        GEMINI_API_KEY: "",
        GOOGLE_GENERATIVE_AI_API_KEY: "",
      } : {}),
    },
    startupTimeout: 180_000,
    shutdownTimeout: 15_000,
    log: `${output}/logs/app.log`,
    reuseExisting: false,
  } } : {}),
};

export default {
  projectId: coverage ? "miaouffrage-source-coverage" : critical ? "miaouffrage-critical-journeys" : performance ? "miaouffrage-performance" : "miaouffrage-anonymous-pilot",
  tests,
  targets: [
    {
      name: "chromium-desktop",
      engine: web(armyDesktopProfile(nativeWebMcp)),
      app,
    },
    {
      name: "chromium-mobile",
      engine: web({ browser: "chromium", viewport: { width: 390, height: 844 } }),
      app,
    },
  ],
  // Called only by a run that passes --changed-since (scripts/tester-army/impact-filter.ts): the impact selection of
  // the CI, then, for the army-select job of a pull request alone, the decision model that narrows it.
  ...(critical ? { filters: [armyImpactFilter, ...(process.env.E2E_ARMY_DECISION_FILTER === "1" ? [armyDecisionFilter()] : [])] } : {}),
  workers,
  // Paired cases use only the two workers already assigned to an isolated
  // Critical file. Never run Takeoff, a shared stack or a full suite this way.
  fullyParallel: localBusiness && !full && workers === 2 && Boolean(process.env.E2E_ARMY_LOCAL_DB_URL) &&
    process.env.E2E_ARMY_PARALLEL_CASES === "1",
  retries,
  // This lot normally takes a few minutes; a hung campaign must stay a failure.
  ...(critical ? { maxDuration: full ? 3_600_000 : 1_800_000 } : {}),
  timeout: 90_000,
  actionTimeout: 30_000,
  assertionTimeout: 15_000,
  cleanupTimeout: 30_000,
  output,
  // Generated Supabase tokens are not known to the SDK's password ledger.
  // Authenticated proof uses assertion steps and explicit business artifacts.
  // Since e2e 0.20 a trace is a markdown page (results/<test>/trace.md) rendered
  // from report.json, not a Playwright zip. "off" drops that page and the
  // per-step screen captures (step.screen in report.json, a screen read after
  // each action); report.json keeps the browser app log and navigation URLs in
  // every mode. scripts/run-tester-army.mjs pattern-scrubs authenticated
  // suites' report and trace pages before hashing them.
  trace: critical || performance || coverage ? "off" : "on",
  cache: process.env.E2E_ARMY_SUITE === "agent" ? "read-write" : "off",
  ...(critical || performance || coverage ? {
    credentials: {
      ...Object.fromEntries(["engineer", "director", "observer"].map((role) => [
        `business-${role}`, {
          username: process.env[`E2E_BUSINESS_${role.toUpperCase()}_EMAIL`] ?? "unconfigured@example.invalid",
          password: () => {
            const value = process.env[`E2E_BUSINESS_${role.toUpperCase()}_PASSWORD`];
            if (!value) throw new Error(`Business ${role} password is not provisioned.`);
            return value;
          },
        },
      ])),
      prehydration: {
        username: "army-prehydration@example.invalid",
        password: () => "ARMY-synthetic-unused-password",
      },
      army: {
        username: process.env.E2E_LOGIN_EMAIL ?? "unconfigured@example.invalid",
        password: () => {
          const password = process.env.E2E_LOGIN_PASSWORD;
          if (!password) throw new Error("E2E_LOGIN_PASSWORD is required for critical journeys.");
          return password;
        },
      },
    },
  } : {}),
  ...((critical || performance || coverage) ? {
    secrets: {
      ...Object.fromEntries(["engineer", "director", "observer"].map((role) => [
        `business-${role}-email`, () => {
          const value = process.env[`E2E_BUSINESS_${role.toUpperCase()}_EMAIL`];
          if (!value) throw new Error(`Business ${role} email is not provisioned.`);
          return value;
        },
      ])),
      // LAB05's fictional OpenAI key (takeoff-lab.e2e.ts): typed through its handle, redacted from the runner's reports.
      "lab-api-key": () => {
        const password = process.env.E2E_LOGIN_PASSWORD;
        if (!password) throw new Error("E2E_LOGIN_PASSWORD is required for the lab's fictional key.");
        return labFictionalApiKey(password);
      },
    },
  } : {}),
  agents: {
    default: {
      // The SDK also uses this model for judgments when no judge is configured.
      model: chatgpt(process.env.E2E_ARMY_MODEL ?? ARMY_DEFAULT_AGENT_MODEL),
      maxSteps: 6,
      maxModelCalls: 6,
      system:
        "Navigate only between the local public login and signup pages. Never fill inputs, submit forms, authenticate, upload, or follow external links. Verify the visible destination before finishing each goal.",
      context:
        "The French login heading is Connexion. Créer un compte is the signup link/heading; Se connecter is the signup return link. This is an anonymous navigation test.",
    },
  },
} satisfies E2EConfig;
