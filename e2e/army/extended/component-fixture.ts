import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { Browser } from "@e2e-dev/web";
import type { App } from "e2e";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

import { recordEvidence, type ArmyState } from "../critical/fixtures";

type Route = Parameters<Parameters<Browser["route"]>[1]>[0];
type Entry = "autosave-navigation" | "catalogue-offer" | "ui-polish" | "deslop-client-list" | "deslop-live-replacements";

/** Also compiled by the PR guard. The extended journeys themselves only run in the full campaign. */
export function bundleComponentFixture(input: { entry: Entry }) {
  return build({
    absWorkingDir: process.cwd(),
    entryPoints: [path.resolve(`e2e/fixtures/${input.entry}.tsx`)],
    tsconfig: path.resolve("tsconfig.json"),
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
    // esbuild needs an output name to emit the style sheets the components import (CSS Modules, and the plain sheets
    // a component imports for its own register, as Next loads them) beside the JS, even in memory.
    ...(input.entry === "ui-polish" || input.entry.startsWith("deslop-") ? { outfile: "component-fixture.js" } : {}),
    define: { "process.env.NODE_ENV": '"development"',
      ...(input.entry.startsWith("deslop-") ? { "process.env": "{}" } : {}) },
    ...(input.entry === "ui-polish" ? {
      banner: { js: "var process = { env: {}, browser: true };" },
      // esbuild does not turn Next Server Actions into browser-side references.
      // Keep these transport boundaries local; UI01-UI04 never load a supply consultation or AI settings.
      plugins: [{ name: "local-server-actions", setup(builder: import("esbuild").PluginBuild) {
        builder.onResolve({ filter: /^@\/lib\/estimates\/consultation\/read$/ }, () => ({ path: "supply-consultation", namespace: "fixture" }));
        builder.onLoad({ filter: /^supply-consultation$/, namespace: "fixture" }, () => ({
          contents: 'export function readSupplyConsultation() { throw new Error("Unexpected supply consultation request in ui-polish fixture"); }',
          loader: "js",
        }));
        builder.onResolve({ filter: /^@\/lib\/estimates\/consultation\/catalogue-actions$/ }, () => ({ path: "catalogue-actions", namespace: "fixture" }));
        builder.onLoad({ filter: /^catalogue-actions$/, namespace: "fixture" }, () => ({
          contents: 'function unexpected() { throw new Error("Unexpected catalogue request in ui-polish fixture"); } export { unexpected as loadBook, unexpected as previewTariffs, unexpected as recordTariffs };',
          loader: "js",
        }));
        builder.onResolve({ filter: /\/estimates\/price-gap-actions$/ }, () => ({ path: "price-gaps", namespace: "fixture" }));
        builder.onLoad({ filter: /^price-gaps$/, namespace: "fixture" }, () => ({
          contents: 'function unexpected() { throw new Error("Unexpected price gap request in ui-polish fixture"); } export { unexpected as readPriceGapReasons, unexpected as savePriceGapReason };',
          loader: "js",
        }));
        builder.onResolve({ filter: /\/dashboard\/_actions\/sale-references$/ }, () => ({ path: "sale-references", namespace: "fixture" }));
        builder.onLoad({ filter: /^sale-references$/, namespace: "fixture" }, () => ({
          contents: 'function unexpected() { throw new Error("Unexpected sales history request in ui-polish fixture"); } export { unexpected as readSaleReferences, unexpected as recordSaleReference };',
          loader: "js",
        }));
        builder.onResolve({ filter: /\/dashboard\/_actions\/estimate-takeoff$/ }, () => ({ path: "estimate-takeoff", namespace: "fixture" }));
        builder.onLoad({ filter: /^estimate-takeoff$/, namespace: "fixture" }, () => ({
          contents: 'export async function readEstimateLineTakeoffPlan() { throw new Error("Unexpected takeoff request in ui-polish fixture"); }',
          loader: "js",
        }));
        builder.onResolve({ filter: /\/dashboard\/_actions\/profile$/ }, () => ({ path: "profile", namespace: "fixture" }));
        builder.onLoad({ filter: /^profile$/, namespace: "fixture" }, () => ({ contents: "export async function updateProfileUiMode(input) { return input; }", loader: "js" }));
        builder.onResolve({ filter: /\/dashboard\/_actions\/assistant$/ }, () => ({ path: "assistant", namespace: "fixture" }));
        builder.onLoad({ filter: /^assistant$/, namespace: "fixture" }, () => ({
          contents: 'export async function loadAssistantAiOptions() { throw new Error("Unexpected Server Action in ui-polish fixture: loadAssistantAiOptions"); }',
          loader: "js",
        }));
      } }],
    } : {}),
  });
}

/** Real bundled component, same-origin synthetic document; no application writes. */
export async function mountComponentFixture(
  ui: { app: App; browser: Browser; army: ArmyState },
  input: {
    entry: Entry;
    query?: string;
    handle: (route: Route, url: URL) => Promise<boolean>;
  },
) {
  const bundle = await bundleComponentFixture(input);
  const javascript = bundle.outputFiles.find((file) => !file.path.endsWith(".css"))!.text;
  const bundledCss = bundle.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
  // Synthetic fixture classes live outside the app's intentionally narrow source scope.
  const fixtureStylesheet = `${await readFile("src/app/globals.css", "utf8")}\n@source "../../e2e/fixtures/${input.entry}.tsx";\n`;
  const fixtureCss = input.entry === "ui-polish" || input.entry === "catalogue-offer" || input.entry === "deslop-live-replacements"
    ? (await postcss([tailwindcss()]).process(fixtureStylesheet, { from: path.resolve("src/app/globals.css") })).css
    : input.entry === "deslop-client-list"
      ? "body{font-family:Arial,sans-serif}table{width:100%;border-collapse:collapse}td,th{padding:8px;text-align:left}.md\\:hidden{display:none}"
      : "";
  const css = [fixtureCss, bundledCss].filter(Boolean).join("\n");
  const fixturePath = `/__army-fixture/${input.entry}`;
  const scriptPath = `${fixturePath}.js`;
  const cssPath = `${fixturePath}.css`;
  const origin = new URL(ui.app.baseUrl!).origin;
  const html = `<!doctype html><html lang="fr"><head><title>ARMY component fixture</title>${css ? `<link rel="stylesheet" href="${cssPath}">` : ""}</head><body><div id="root"></div><script src="${scriptPath}"></script></body></html>`;
  await ui.browser.route("**/*", async (route) => {
    const url = new URL(route.request.url);
    if (url.origin !== origin) return route.fallback();
    if (url.pathname === scriptPath) {
      await route.fulfill({ contentType: "text/javascript", body: javascript });
    } else if (url.pathname === cssPath) {
      await route.fulfill({ contentType: "text/css", body: css });
    } else if (url.pathname === fixturePath || url.pathname === "/editor") {
      await route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    } else if (url.pathname === "/favicon.ico") {
      await route.fulfill({ status: 204 });
    } else if (!(await input.handle(route, url))) {
      await route.abort();
      throw new Error(`Unexpected component-fixture request: ${route.request.method} ${url.pathname}`);
    }
  });
  await recordEvidence(ui.army, `${input.entry}-fixture`, {
    kind: "real-component-browser-with-synthetic-transport",
    entry: `e2e/fixtures/${input.entry}.tsx`,
    javascriptSha256: createHash("sha256").update(javascript).digest("hex"),
    ...(css ? { cssSha256: createHash("sha256").update(css).digest("hex") } : {}),
    databaseWrites: 0,
  });
  await ui.app.open(`${fixturePath}${input.query ?? ""}`);
  return fixturePath;
}
