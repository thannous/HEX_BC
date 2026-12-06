import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import type { AxeResults } from "axe-core";
import { expect } from "e2e";

import { readWidthThreshold } from "../stylesheet-threshold-support";
import { apiRequest, armyTest, createEstimateViaWizard, ownEstimate, recordEvidence } from "./fixtures";

const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const routes = [
  { path: "/dashboard", heading: "Accueil" },
  { path: "/dashboard/affaires", heading: "Affaires" },
  { path: "affaire-takeoff", heading: "Métrés" },
  { path: "/dashboard/admin/flags", heading: "Fonctionnalités" },
  { path: "/dashboard/admin/anomaly-history", heading: "Historique des anomalies" },
  { path: "/dashboard/products", heading: "Produits & prix de référence" },
  { path: "/dashboard/prices", heading: "Prix fournisseurs" },
] as const;
const viewports = [
  { name: "small-mobile", width: 320, height: 568 },
  { name: "mobile", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
] as const;
const options = { session: "army", trace: "off" as const, tags: ["critical", "dashboard-ux"], timeout: 120_000 };

for (const [viewportIndex, viewport] of viewports.entries()) {
  for (const [routeIndex, route] of routes.entries()) {
    const caseId = `UX${String(viewportIndex * routes.length + routeIndex + 1).padStart(2, "0")}`;
    armyTest(`${caseId} ${route.path} ${viewport.name} has no major Axe violation or overflow`, options, async ({ app, browser, screen, army }) => {
      await browser.setViewport({ width: viewport.width, height: viewport.height });
      const path = route.path === "affaire-takeoff"
        ? `/dashboard/affaires/${(await createEstimateViaWizard({ app, browser, screen }, { projectName: army.projectName, title: "Accessibilité des métrés" }, army)).projectId}/takeoff`
        : route.path;
      await app.open(path);
      await expect(browser).toHaveURL(path);
      await expect(screen.getByRole("main")).toBeVisible();
      await expect(screen.getByRole("heading", route.heading, { level: 1, exact: true })).toBeVisible();
      await expect.poll(() => browser.evaluate(() => document.readyState)).toBe("complete");
      // Await actual entrance animations, preserving their final colors and every Axe rule.
      await browser.evaluate(async () => {
        await Promise.all(document.getAnimations().filter((animation) =>
          animation.effect?.getTiming().iterations !== Infinity
        ).map((animation) => animation.finished.catch(() => undefined)));
        return true;
      });
      const dimensions = await browser.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      }));
      await browser.evaluate(`(() => { ${axeSource}\n; return true; })()`);
      const audit = await browser.evaluate(async () => {
        const axe = (window as typeof window & { axe: { run: (context: Document) => Promise<AxeResults> } }).axe;
        const result = await axe.run(document);
        return {
          version: result.testEngine.version,
          passes: result.passes.length,
          incomplete: result.incomplete.map((rule) => ({ id: rule.id, nodes: rule.nodes.length })),
          violations: result.violations.map((rule) => ({
            id: rule.id, impact: rule.impact ?? null, help: rule.help,
            nodes: rule.nodes.map((node) => ({ target: node.target, impact: node.impact ?? null })),
          })),
        };
      });
      await recordEvidence(army, `${caseId}-dashboard-audit`, { route, viewport, dimensions, audit });
      expect(dimensions.viewportWidth).toBe(viewport.width);
      expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
      expect(audit.violations.filter((rule) => rule.impact === "critical" || rule.impact === "serious")).toEqual([]);
    });
  }
}

armyTest("UX29 mobile menu supports keyboard focus and leaves the bottom bar's actions available", options, async ({ app, browser, screen, army }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/dashboard");
  await expect(screen.getByRole("heading", routes[0].heading, { level: 1, exact: true })).toBeVisible();
  const opener = screen.getByRole("button", "Ouvrir le menu principal", { exact: true });
  const menu = screen.getByRole("dialog", "MergeOne — Menu", { exact: true });
  const close = menu.getByRole("button", "Fermer le menu", { exact: true });
  await opener.click();
  await expect(close).toBeFocused();
  await browser.keyboard.press("Tab");
  await expect(menu.getByRole("link", "Accueil", { exact: true })).toBeFocused();
  await browser.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await browser.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await opener.click();
  await screen.getByRole("button", "Suivi des analyses", { exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(screen.getByRole("dialog", "Suivi des analyses", { exact: true })).toBeVisible();
  await recordEvidence(army, "UX29-menu", { focusRestored: true, notificationsAccessible: true });
});

// The shell has no header (the owner's decision of 6/12/2026): from 64rem the rail on the left holds the brand, the
// shell's actions, the spaces and the account, and the status bar begins with the wordmark; under 64rem a bar along
// the bottom edge holds the brand and the wordmark, the search and a « Menu » holding the rest. Failure modes: a space,
// the account, « Nouvelle affaire » or the way back from an affaire out of reach at one width; the wordmark gone; the
// rail's full form or the fold of the columns unreachable; an affaire's sections twice (or none) between 64 and 80rem.

armyTest("UX30 without a header, every space, the account, the new affaire and the way back are in reach at 390 and 1440 px", options, async ({ app, browser, screen, army }) => {
  await app.open("/dashboard/affaires");
  const projectName = `${army.runPrefix}-UX30`;
  const created = await apiRequest<{ ok: boolean; data: { project: { id: string }; version: { id: string } } }>(browser, "POST", "/api/estimates", {
    project: { name: projectName }, version: { title: "ARMY coquille", expected_calc_engine_version: 3 },
  });
  expect([created.status, created.body.ok]).toEqual([201, true]);
  const estimate = { projectId: created.body.data.project.id, versionId: created.body.data.version.id };
  ownEstimate(army, estimate);
  const affaire = `/dashboard/affaires/${estimate.projectId}`;
  const shell = screen.getByRole("banner", "MergeOne", { exact: true });
  const spaces = () => browser.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>("nav[aria-label='Navigation globale'] a")]
    .map((link) => link.getAttribute("href")));

  // From 64rem: the rail.
  await browser.setViewport({ width: 1440, height: 900 });
  await app.open(affaire);
  await expect(shell.getByRole("navigation", "Navigation globale", { exact: true })).toBeVisible();
  const spaceLinks = await spaces();
  expect(spaceLinks.length).toBeGreaterThan(1);
  await expect(shell.getByRole("link", "Nouvelle affaire", { exact: true })).toHaveAttribute("href", "/dashboard/affaires/new");
  await expect(screen.getByRole("contentinfo").getByText("MergeOne", { exact: true })).toBeVisible();
  await expect(shell.getByRole("button", "Ouvrir le menu principal", { exact: true })).toBeHidden();
  // A mouse resting on the rail opens the full menu: the wordmark beside the « M », the labels beside the icons, over
  // the page.
  const menuButton = shell.getByRole("button", "Ouvrir le menu", { exact: true });
  const wordmark = menuButton.getByText("MergeOne", { exact: true });
  const folded = (await wordmark.boundingBox())!;
  const rail = (await shell.boundingBox())!;
  const main = (await screen.getByRole("main").boundingBox())!;
  await browser.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2);
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await wordmark.boundingBox())!.width).toBeGreaterThan(folded.width);
  expect((await screen.getByRole("main").boundingBox())!.x, "the page never moves for the rail's full form").toBe(main.x);
  await browser.mouse.move(main.x + main.width / 2, main.y + main.height / 2);
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  // A press on the « M » opens it too (a finger, a pencil), and Escape closes it, the focus kept there.
  await menuButton.tap();
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await wordmark.boundingBox())!.width).toBeGreaterThan(folded.width);
  await browser.keyboard.press("Escape");
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await expect(menuButton).toBeFocused();
  // The trail, in the status bar after the wordmark, the page's own copy giving way: the parents lead back.
  const trails = screen.getByRole("navigation", "Fil d'Ariane", { exact: true });
  const trail = screen.getByRole("contentinfo").getByRole("navigation", "Fil d'Ariane", { exact: true });
  const section = `${affaire}?view=register`;
  await app.open(section);
  await expect(trail.getByText("Points à traiter", { exact: true })).toHaveAttribute("aria-current", "page");
  await expect(trails).toHaveCount(1);
  await expect(trail.getByRole("link", "Affaires", { exact: true })).toHaveAttribute("href", "/dashboard/affaires");
  await trail.getByRole("link", projectName, { exact: true }).click();
  await expect(browser).toHaveURL(affaire);
  // The way back from the affaire, in its column.
  await screen.getByRole("link", "Toutes les affaires", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/affaires");
  // The account, at the rail's foot.
  await shell.getByRole("button", /^Compte de /).click();
  await screen.getByRole("link", "Mon profil", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/profile");
  // The fold of the left columns, at the rail's foot: the page alone, the same button left at its place to unfold.
  const foldColumns = screen.getByRole("button", "Replier les colonnes", { exact: true });
  const foldPlace = (await foldColumns.boundingBox())!;
  await foldColumns.click();
  await expect(shell).toBeHidden();
  await expect(screen.getByRole("main")).toBeVisible();
  const unfoldColumns = screen.getByRole("button", "Déplier les colonnes", { exact: true });
  await expect(unfoldColumns).toBeVisible();
  await expect(unfoldColumns).toBeFocused();
  const foldedPlace = (await unfoldColumns.boundingBox())!;
  expect([foldedPlace.x, foldedPlace.y], "the fold's button never moves").toEqual([foldPlace.x, foldPlace.y]);
  await browser.keyboard.press("Enter");
  await expect(shell).toBeVisible();
  await expect(screen.getByRole("button", "Replier les colonnes", { exact: true })).toBeFocused();

  // Between 64 and 80rem an affaire's sections are in its column only, and hiding the column brings no second list.
  // From the first, a page's own list of its sections gives way to its column; from the second, a space's column opens.
  const railFrom = await readWidthThreshold(browser, { selector: "[data-repeated-by-sidebar]", declaration: ["display", "none"] }, "min");
  const sidebarFrom = await readWidthThreshold(browser, { selector: ':root:has([data-app-shell][data-sidebar="auto"])' }, "min");
  await browser.setViewport({ width: Math.round((railFrom + sidebarFrom) / 2), height: 900 });
  await app.open(affaire);
  const sections = () => browser.evaluate(() => [...document.querySelectorAll("nav[aria-label=\"Navigation de l'affaire\"]")]
    .filter((nav) => nav.checkVisibility()).map((nav) => (nav.closest("#app-sidebar") ? "column" : "page")));
  await expect.poll(sections).toEqual(["column"]);
  await screen.getByRole("button", "Replier les colonnes", { exact: true }).click();
  await expect.poll(sections).toEqual([]);
  await screen.getByRole("button", "Déplier les colonnes", { exact: true }).click();

  // Under 64rem: the bottom bar and its « Menu ».
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/dashboard");
  await expect(shell.getByText("MergeOne", { exact: true })).toBeVisible();
  await expect(shell.getByRole("navigation", "Navigation globale", { exact: true })).toBeHidden();
  const opener = shell.getByRole("button", "Ouvrir le menu principal", { exact: true });
  const menu = screen.getByRole("dialog", "MergeOne — Menu", { exact: true });
  await opener.click();
  await expect(menu.getByText("MergeOne", { exact: true })).toBeVisible();
  const menuLinks = await browser.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>("#dashboard-compact-menu nav a")]
    .map((link) => link.getAttribute("href")));
  for (const href of spaceLinks) expect(menuLinks, `the space at ${href} is in the Menu`).toContain(href);
  await menu.getByRole("region", "Compte", { exact: true }).getByRole("link", "Mon profil", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/profile");
  // On a phone the status bar ends the page: the page keeps its own trail, its way back to the affaire.
  await app.open(section);
  const pageTrail = screen.getByRole("main").getByRole("navigation", "Fil d'Ariane", { exact: true });
  await expect(pageTrail.getByRole("link", projectName, { exact: true })).toBeVisible();
  await expect(trail).toHaveCount(0);
  await expect(trails).toHaveCount(1);
  await pageTrail.getByRole("link", projectName, { exact: true }).click();
  await expect(browser).toHaveURL(affaire);
  await opener.click();
  await expect(menu.getByRole("link", "Nouvelle affaire", { exact: true })).toHaveAttribute("href", "/dashboard/affaires/new");
  await menu.getByRole("link", "Toutes les affaires", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/affaires");
  await recordEvidence(army, "UX30-shell-without-header", { spaces: spaceLinks, railFrom, sidebarFrom });
});
