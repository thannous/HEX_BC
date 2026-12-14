import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import type { AxeResults } from "axe-core";
import { expect } from "e2e";

import { showLeftColumns } from "../shell-columns-support";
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
// the bottom edge holds the brand and the wordmark, the search and a « Menu » holding the rest. The rail and the page's
// sidebar fold together with one button at the status band's start, folded by default where the work is the plan.
// From 64rem a space with several pages shows them beside the rail to a resting mouse.
// Failure modes: a space, the account, « Nouvelle affaire » or the way back from an affaire out of reach at one width;
// the wordmark gone; the rail's full form or the fold of the columns unreachable; the fold moving or saying a state the
// screen does not show; an affaire's sections twice (or none) from 64rem; a plan viewer whose sections no press brings.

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
  // The spaces' own links, not the pages a space shows beside the rail.
  const spaces = () => browser.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>("nav[aria-label='Navigation globale'] a")]
    .filter((link) => !link.closest("[role='group']")).map((link) => link.getAttribute("href")));

  // From 64rem: the rail.
  await browser.setViewport({ width: 1440, height: 900 });
  await app.open(affaire);
  await expect(shell.getByRole("navigation", "Navigation globale", { exact: true })).toBeVisible();
  const spaceLinks = await spaces();
  expect(spaceLinks.length).toBeGreaterThan(1);
  // « Nouvelle affaire » is the affaires list's own action, not the shell's.
  await expect(shell.getByRole("link", "Nouvelle affaire", { exact: true })).toHaveCount(0);
  await expect(screen.getByRole("contentinfo").getByText("MergeOne", { exact: true })).toBeVisible();
  await expect(shell.getByRole("button", "Ouvrir le menu principal", { exact: true })).toBeHidden();
  // Labels start pinned, reserving their own column. A press collapses them and a resting mouse
  // can still reveal them. Moving away must restore the very same workspace.
  const menuButton = shell.getByRole("button", "Menu MergeOne", { exact: true });
  const wordmark = menuButton.getByText("MergeOne", { exact: true });
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  // Take pointer coordinates from the resting rail. A halfway width can put
  // the pointer in the neighbouring column once the 160 ms transition ends.
  const waitForRail = () => browser.evaluate(async () => {
    const rail = document.querySelector("[data-app-rail]");
    await Promise.all((rail?.getAnimations() ?? []).map(animation => animation.finished.catch(() => undefined)));
    return true;
  });
  const expandedMain = (await screen.getByRole("main").boundingBox())!;
  await menuButton.tap();
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await browser.mouse.move(expandedMain.x + expandedMain.width / 2, expandedMain.y + expandedMain.height / 2);
  await waitForRail();
  const folded = (await wordmark.boundingBox())!;
  const rail = (await shell.boundingBox())!;
  const main = (await screen.getByRole("main").boundingBox())!;
  expect(main.x, "the page reclaims the width of the labels").toBeLessThan(expandedMain.x);
  await browser.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2);
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await wordmark.boundingBox())!.width).toBeGreaterThan(folded.width);
  await expect.poll(async () => (await screen.getByRole("main").boundingBox())!.x).toBe(expandedMain.x);
  await browser.mouse.move(main.x + main.width / 2, main.y + main.height / 2);
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await screen.getByRole("main").boundingBox())!.x).toBe(main.x);
  await menuButton.tap();
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  // A space with several pages shows them beside the rail, over the page, to a mouse resting on it; a click on one
  // follows it. (A finger's or a pencil's press is the unit tests': the journey's tap is a mouse's press.)
  const affairesSpace = shell.getByRole("navigation", "Navigation globale", { exact: true }).getByRole("link", "Affaires", { exact: true }).first();
  const affairesPages = shell.getByRole("group", "Affaires", { exact: true });
  // The pinned labels keep the same space while a group is open.
  await waitForRail();
  const spaceBox = (await affairesSpace.boundingBox())!;
  await browser.mouse.move(rail.x + rail.width / 2, spaceBox.y + spaceBox.height / 2);
  await expect(affairesPages).toBeVisible();
  const expandedRail = (await shell.boundingBox())!;
  expect((await affairesPages.boundingBox())!.x, "a space's pages stand beside the rail").toBeGreaterThanOrEqual(expandedRail.x + expandedRail.width);
  expect((await screen.getByRole("main").boundingBox())!.x, "the page never moves for a space's pages").toBe(expandedMain.x);
  await affairesPages.getByRole("link", "Chiffrages", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/estimates/list");
  await browser.mouse.move(main.x + main.width / 2, main.y + main.height / 2);
  await expect(affairesPages).toBeHidden();
  // Pinned labels survive navigation. Escape closes them and keeps focus on the toggle.
  await menuButton.focus();
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await wordmark.boundingBox())!.width).toBeGreaterThan(folded.width);
  await browser.keyboard.press("Escape");
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await expect(menuButton).toBeFocused();
  // The trail is the page's own, at its top, at every width: the status bar holds none. Its last item is the page's
  // h1; the parents lead back.
  const trails = screen.getByRole("navigation", "Fil d'Ariane", { exact: true });
  const trail = screen.getByRole("main").getByRole("navigation", "Fil d'Ariane", { exact: true });
  const section = `${affaire}?view=register`;
  await app.open(section);
  await expect(trail.getByRole("heading", "Points à traiter", { level: 1, exact: true })).toHaveAttribute("aria-current", "page");
  await expect(trails).toHaveCount(1);
  await expect(screen.getByRole("contentinfo").getByRole("navigation", "Fil d'Ariane", { exact: true })).toHaveCount(0);
  await expect(trail.getByRole("link", "Affaires", { exact: true })).toHaveAttribute("href", "/dashboard/affaires");
  await trail.getByRole("link", projectName, { exact: true }).click();
  await expect(browser).toHaveURL(new RegExp(`${affaire}(\\?view=overview)?$`));
  // The way back from the affaire, in its column.
  await screen.getByRole("link", "Toutes les affaires", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/affaires");
  // The account, at the rail's foot.
  await shell.getByRole("button", /^Compte de /).click();
  await screen.getByRole("link", "Mon profil", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/profile");
  // The fold of the left columns, at the status band's start: the page alone, the same button at its place to unfold,
  // over no part of the page.
  const foldColumns = screen.getByRole("button", "Colonnes de gauche", { exact: true });
  await expect(foldColumns).toHaveAttribute("aria-expanded", "true");
  const foldPlace = (await foldColumns.boundingBox())!;
  const band = (await screen.getByRole("contentinfo").boundingBox())!;
  expect(foldPlace.y >= band.y && foldPlace.y + foldPlace.height <= band.y + band.height, "the fold is in the status band").toBe(true);
  await foldColumns.click();
  await expect(shell).toBeHidden();
  await expect(screen.getByRole("main")).toBeVisible();
  await expect(foldColumns).toHaveAttribute("aria-expanded", "false");
  await expect(foldColumns).toBeVisible();
  await expect(foldColumns).toBeFocused();
  const foldedPlace = (await foldColumns.boundingBox())!;
  expect([foldedPlace.x, foldedPlace.y], "the fold's button never moves").toEqual([foldPlace.x, foldPlace.y]);
  await browser.keyboard.press("Enter");
  await expect(shell).toBeVisible();
  await expect(foldColumns).toHaveAttribute("aria-expanded", "true");
  await expect(foldColumns).toBeFocused();

  // From 64rem, where a page's own list of its sections gives way to its column, an affaire's column shows its
  // sections, and hiding the column brings no second list. A space's pages are the rail's: no column repeats them,
  // and the page takes its width.
  const railFrom = await readWidthThreshold(browser, { selector: "[data-repeated-by-sidebar]", declaration: ["display", "none"] }, "min");
  const sidebarFrom = await readWidthThreshold(browser, { selector: '[data-columns="unfolded"]', declaration: ["display", "flex"] }, "min");
  expect(sidebarFrom, "a page's column shows wherever the rail does").toBe(railFrom);
  await browser.setViewport({ width: railFrom, height: 900 });
  await app.open("/dashboard/estimates/list");
  await expect(shell.getByRole("navigation", "Navigation globale", { exact: true })).toBeVisible();
  await expect.poll(() => browser.evaluate(() => document.getElementById("app-sidebar") === null)).toBe(true);
  const spacePage = (await screen.getByRole("main").boundingBox())!;
  await app.open(affaire);
  const sections = () => browser.evaluate(() => [...document.querySelectorAll("nav[aria-label=\"Navigation de l'affaire\"]")]
    .filter((nav) => nav.checkVisibility()).map((nav) => (nav.closest("#app-sidebar") ? "column" : "page")));
  await expect.poll(sections).toEqual(["column"]);
  expect(spacePage.x, "a space's page starts where an affaire's column would").toBeLessThan((await screen.getByRole("main").boundingBox())!.x);
  await foldColumns.click();
  await expect.poll(sections).toEqual([]);
  await foldColumns.click();
  await expect.poll(sections).toEqual(["column"]);
  // The plan viewer starts with the columns folded, the plan at the width; one press brings the rail and the sections.
  await app.open(`${affaire}/takeoff`);
  await expect(screen.getByRole("heading", "Métrés", { level: 1, exact: true })).toBeVisible();
  await expect(foldColumns).toHaveAttribute("aria-expanded", "false");
  await expect(shell).toBeHidden();
  await expect.poll(sections).toEqual([]);
  // A press before the page hydrates is lost: the helper presses until the columns show.
  await showLeftColumns(screen);
  await expect(shell).toBeVisible();
  await expect.poll(sections).toEqual(["column"]);

  // Under 64rem: the bottom bar, its brand (the mark and the wordmark, leading home) and its « Menu ».
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/dashboard/affaires");
  const home = shell.getByRole("link", "MergeOne — Accueil", { exact: true });
  await expect(home.getByText("MergeOne", { exact: true })).toBeVisible();
  await home.click();
  await expect(browser).toHaveURL("/dashboard");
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
  // On a phone too, the page's trail is at its top, its way back to the affaire; then the affaire's sections.
  await app.open(section);
  const pageTrail = screen.getByRole("main").getByRole("navigation", "Fil d'Ariane", { exact: true });
  await expect(pageTrail.getByRole("link", projectName, { exact: true })).toBeVisible();
  await expect(trails).toHaveCount(1);
  const pageSections = screen.getByRole("main").getByRole("navigation", "Navigation de l'affaire", { exact: true });
  expect((await pageTrail.boundingBox())!.y, "the sections stand under the head").toBeLessThan((await pageSections.boundingBox())!.y);
  await pageTrail.getByRole("link", projectName, { exact: true }).click();
  await expect(browser).toHaveURL(new RegExp(`${affaire}(\\?view=overview)?$`));
  await opener.click();
  await expect(menu.getByRole("link", "Nouvelle affaire", { exact: true })).toHaveCount(0);
  await menu.getByRole("link", "Toutes les affaires", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/affaires");
  await expect(screen.getByRole("main").getByRole("link", "Nouvelle affaire", { exact: true }))
    .toHaveAttribute("href", "/dashboard/affaires/new");
  await recordEvidence(army, "UX30-shell-without-header", { spaces: spaceLinks, railFrom, sidebarFrom });
});

armyTest("UX31 planning preview keeps the tab strip stable and separates payroll from supplier tickets", options, async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await app.open("/dashboard/planning");
  await expect(screen.getByRole("heading", "Planning et heures", { exact: true, level: 1 })).toBeVisible();
  const tabs = screen.getByRole("tablist", "Planning et heures", { exact: true });
  const button = (label: string) => screen.getByRole("button", label, { exact: true });
  const top = () => browser.evaluate(() => document.querySelector("main [role=tablist]")!.getBoundingClientRect().top);
  await expect(tabs).toBeVisible();
  await browser.evaluate(async () => { await document.fonts.ready; return true; });
  const initial = await top();
  await expect(browser.locator("main tbody tr th[scope=row]")).toHaveCount(50);
  await button("7 h non affectées").click();
  const overlap = screen.getByText("Clinique du Parc et La Verrière se chevauchent de 11 h à 12 h (1 h).", { exact: true });
  await expect(overlap).toBeVisible();
  await expect(screen.getByText("École des Pins et l’absence se chevauchent de 13 h à 16 h (3 h).", { exact: true })).toBeVisible();
  await button("Corriger le planning · Robin Faure · Mar. 8").click();
  await expect(button("Modifier le planning")).toBeDisabled();
  await browser.locator('select[aria-label="Début 2"]').selectOption({ value: "13" });
  await button("Modifier le planning").click();
  await expect(overlap).toHaveCount(0);
  await expect(tabs.getByRole("tab", /^Contrôle\s*3$/)).toBeVisible();
  await button("Compléter").click();
  await button("Transmettre au contrôle").click();
  await button("Contrôler").click();
  await button("Valider le relevé").click();
  await tabs.getByRole("tab", "Prépaie").click();
  await expect(button("Exporter la prépaie")).toBeEnabled();
  expect(await top()).toBe(initial);
  await tabs.getByRole("tab", "Bons de régie").click();
  await expect(button("Exporter les bons visés")).toBeDisabled();
  await button("Demander la correction").click();
  await button("Recevoir le bon corrigé").click();
  await button("Viser le bon").click();
  await button("Rapprocher la facture").click();
  await button("Épure Fluides · À viser").click();
  await button("Viser le bon").click();
  await expect(button("Exporter les bons visés")).toBeEnabled();
  await tabs.getByRole("tab", "Finance").click();
  await expect(screen.getByText("-320 €", { exact: true }).first()).toBeVisible();
  expect(await top()).toBe(initial);
  await browser.setViewport({ width: 390, height: 844 });
  await tabs.getByRole("tab", "Semaine").click();
  await button("Malik Benali · Mer. 9 · 4R 3P").click();
  await expect(screen.getByRole("dialog")).toBeVisible();
  await expect(browser.locator('input[aria-label="Heures 1"]')).toHaveValue("4");
  await expect(browser.locator('input[aria-label="Heures 2"]')).toHaveValue("3");
});
