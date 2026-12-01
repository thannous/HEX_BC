import { parseArgs } from "node:util";

import { isE2EError, launch } from "@e2e-dev/core";
import { createAgent } from "@e2e-dev/core/agent";
import { web } from "@e2e-dev/web/engine";
import { z } from "zod";

import { ARMY_DEFAULT_AGENT_MODEL, restrictAnonymousNavigation } from "../../e2e/army/anonymous-navigation-support.ts";
import { assertInstalledDependencies } from "./installed-dependencies.mjs";

const usage = "npm run --silent e2e:army:core -- --url http://localhost:3118 [--agent [--no-cache] [--extract]]";
const options = {
  url: { type: "string" },
  agent: { type: "boolean" },
  "no-cache": { type: "boolean" },
  extract: { type: "boolean" },
  help: { type: "boolean" },
} as const;

async function diagnose(origin: string, useAgent: boolean, noCache: boolean, extract: boolean) {
  const started = Date.now();
  // An explicit headers map makes the web engine disable service workers,
  // which can otherwise answer requests before the browser route sees them.
  await using host = await launch(web({ headers: {} }), {
    app: { url: origin },
    timeout: 15_000,
    signal: AbortSignal.timeout(105_000),
  });
  await using session = await host.newSession();
  const { app, browser, screen } = session;
  const assertReadOnly = await restrictAnonymousNavigation(browser, origin);
  const agent = useAgent ? createAgent(session, {
    model: (await import("e2e/oauth/chatgpt")).chatgpt(process.env.E2E_ARMY_MODEL ?? ARMY_DEFAULT_AGENT_MODEL),
    maxSteps: 6,
    maxModelCalls: 6,
    system: "Use only the requested public navigation link. Never enter data, submit any form, or follow an external link.",
    cache: { dir: ".e2e/cache/army-core" },
  }) : undefined;

  await app.open("/login");
  const login = screen.getByRole("heading", "Connexion", { exact: true });
  await login.waitFor();
  const steps = [];
  let signupFields: string[] | undefined;
  for (const step of [
    { path: "/signup", link: "Créer un compte", heading: "Créer un compte" },
    { path: "/login", link: "Se connecter", heading: "Connexion" },
  ]) {
    const act = agent ? await agent.act(`Follow the visible ${step.link} link.`, {
      ...(noCache ? { cache: false } : { cacheKey: `anonymous-navigation${step.path}` }),
      timeout: 30_000,
    }) : undefined;
    if (!agent) await screen.getByRole("link", step.link, { exact: true }).tap();
    await browser.waitForURL(new URL(step.path, origin).href);
    await screen.getByRole("heading", step.heading, { exact: true }).waitFor();
    assertReadOnly();

    if (step.path === "/signup") {
      await screen.getByRole("button", "Créer le compte", { exact: true }).waitFor();
      if (extract && agent) {
        const fields = await agent.extract("Read only the visible signup field labels. Never include field values.", {
          schema: z.array(z.string().max(80)).max(12),
          timeout: 25_000,
        });
        if (fields.length !== 2 || !fields.includes("Email") || !fields.includes("Mot de passe")) {
          throw new Error("The extracted signup field labels do not match the public form.");
        }
        signupFields = fields;
      }
    }
    if (await screen.getByLabel("Email", { exact: true }).inputValue() !== "") {
      throw new Error("The anonymous email field was filled during navigation.");
    }
    steps.push({ path: step.path, modelCalls: act?.modelCalls ?? 0, cache: act?.cache?.mode,
      cacheReason: act?.cache?.reason });
  }
  assertReadOnly();
  return { status: "passed", mode: agent ? "agent" : "locator", durationMs: Date.now() - started, steps, signupFields };
}

try {
  const { values } = parseArgs({ options });
  if (values.help) console.log(usage);
  else {
    const url = URL.parse(values.url ?? "");
    if (url?.protocol !== "http:" || url.hostname !== "localhost" || !url.port || url.port === "0" ||
        url.href !== `${url.origin}/` || (!values.agent && (values["no-cache"] || values.extract))) {
      throw new Error(`Use a localhost HTTP origin and reserve --no-cache and --extract for --agent.\n${usage}`);
    }
    assertInstalledDependencies();
    const result = await diagnose(url.origin, Boolean(values.agent), Boolean(values["no-cache"]), Boolean(values.extract));
    console.log(JSON.stringify(result));
  }
} catch (error) {
  console.error(JSON.stringify({ status: "failed", error: isE2EError(error) ? error.code :
    error instanceof Error ? error.message : "Unexpected diagnostic error" }));
  process.exitCode = 1;
}
