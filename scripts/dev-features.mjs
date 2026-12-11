import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

import { developmentFiles } from "./dev-supabase-env.mjs";

const one = (value) => value === "1";

/**
 * The features a variable switches, in the order a launch lists them.
 *
 * `local` is the value a launch on local Supabase gives the variable when neither the shell nor an .env file sets
 * it: what costs nothing on a database the developer owns. A feature that bills an API or needs credentials has no
 * `local` and stays a deliberate choice. `enabled` reads the variable; `value` is what a developer
 * sets to change the feature from its unset state.
 */
export const devFeatures = [
  {
    variable: "TAKEOFF_MODULE_FORCE_ENABLED", name: "Takeoff module", local: "1", value: "1",
    enabled: (value) => ["1", "true", "yes", "on"].includes(value?.trim().toLowerCase()),
    // Unset, the module is neither on nor off for the server: each tenant's TAKEOFF_MODULE_ENABLED flag decides.
    unset: "tenant",
  },
  {
    variable: "MERGEONE_ATELIER_UI_SDK", name: "Atelier driven by the browser's agent", local: "1", value: "1",
    enabled: one, localOnly: true, unless: "MERGEONE_ATELIER_WEBMCP",
  },
  { variable: "NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS", name: "Proposed pipe traces with PDF evidence", local: "1", value: "1", enabled: one, localOnly: true },
  { variable: "MERGEONE_WEBMCP", name: "WebMCP tools of the takeoff and quote pages", local: "1", value: "1", enabled: one },
  {
    variable: "MERGEONE_UI_AGENT", name: "UI SDK tools of the quote editor", value: "0",
    enabled: (value) => value !== "0",
  },
  {
    variable: "MERGEONE_ASSISTANT", name: "Costing assistant", local: "1", value: "1", enabled: one, chatgpt: true,
  },
  {
    variable: "MERGEONE_OPENAI_DECISIONS", name: "AI suggestions (intake, preparation, cockpit)", value: "1",
    enabled: one, needs: "billed OpenAI API, with OPENAI_DECISIONS_API_KEY",
  },
  {
    variable: "MERGEONE_INTAKE_DECISIONS", name: "Autonomous document categories", value: "1",
    enabled: one, needs: "billed, with MERGEONE_OPENAI_DECISIONS=1",
  },
  {
    variable: "MERGEONE_TAKEOFF_DECISIONS", name: "AI triage of plan pages", value: "1",
    enabled: one, needs: "billed, with MERGEONE_OPENAI_DECISIONS=1",
  },
  {
    // Runs on the job's own plan or key, never Decisions: reachable only beside the local ChatGPT plan.
    variable: "MERGEONE_TAKEOFF_VECTOR_GROUPS_AI", name: "AI classification of vector groups", value: "1", enabled: one, chatgpt: true,
    needs: "spends the job's ChatGPT plan or API key, with MERGEONE_TAKEOFF_VECTORS on",
  },
  {
    variable: "MERGEONE_ASSISTANT_CCTP_DECISIONS", name: "Assistant's CCTP treatment suggestion", value: "1",
    enabled: one, needs: "billed, with MERGEONE_OPENAI_DECISIONS=1",
  },
  {
    variable: "MERGEONE_GOOGLE_DRIVE_ENABLED", name: "Google Drive import", value: "true",
    enabled: (value) => value === "true", needs: "with the Google keys of .env.example",
  },
];

/** What the .env files Next loads in development define, the first file winning as it does for Next. */
export function readDevelopmentFiles() {
  const settings = {};
  for (const file of developmentFiles.toReversed()) {
    try {
      Object.assign(settings, parseEnv(readFileSync(file, "utf8")));
    } catch (error) {
      if (error?.code !== "ENOENT") throw new Error(`Could not read ${file}.`, { cause: error });
    }
  }
  return settings;
}

/**
 * The feature variables a launch adds to Next's environment, and the lines that tell the developer what this server
 * shows. `environment` is the shell's, `files` what the .env files define; both win over a local default.
 * `chatgptLocal` says whether this launch links the local ChatGPT plan, without which the assistant stays off.
 */
export function devFeatureEnvironment({ mode, chatgptLocal, environment, files }) {
  // A TesterArmy run sets each variable its journeys rely on: nothing is added to it.
  if (environment.E2E_ARMY === "1") return { defaults: {}, lines: [] };
  const local = mode === "local";
  // An empty value, as .env.example writes it, sets nothing.
  const set = (variable) => [environment[variable], files[variable]].find((value) => value !== undefined && value !== "");
  const defaults = {};
  for (const feature of devFeatures) {
    if (!local || feature.local === undefined || set(feature.variable) !== undefined) continue;
    if (feature.unless && set(feature.unless) !== undefined) continue;
    if (feature.chatgpt && !chatgptLocal) continue;
    defaults[feature.variable] = feature.local;
  }
  const width = Math.max(...devFeatures.map((feature) => feature.name.length));
  const lines = devFeatures.map((feature) => {
    const { variable } = feature;
    const value = defaults[variable] ?? set(variable);
    const reachable = (!feature.localOnly || local) && (!feature.chatgpt || chatgptLocal);
    const on = reachable && feature.enabled(value);
    let detail;
    if (feature.localOnly && !local) detail = "local Supabase only";
    else if (feature.chatgpt && !chatgptLocal) detail = `${variable}=${feature.value}, with npm run dev:chatgpt`;
    else if (variable in defaults) detail = `${variable}=${value} (local default)`;
    else if (value !== undefined) detail = `${variable}=${value}`;
    else detail = `${variable}=${feature.value} to turn ${on ? "off" : "on"}${feature.needs ? ` (${feature.needs})` : ""}`;
    const state = value === undefined && reachable && feature.unset ? feature.unset : on ? "on" : "off";
    return `  ${state.padEnd(6)}  ${feature.name.padEnd(width)}  ${detail}`;
  });
  return {
    defaults,
    lines: ["Features of this server (set NAME=value in .env.local or the shell to change one):", ...lines],
  };
}
