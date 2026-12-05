import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import type { AxeResults } from "axe-core";
import { expect } from "e2e";

import { armyTest, createEstimateViaWizard, recordEvidence } from "./fixtures";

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

armyTest("UX29 mobile menu supports keyboard focus and leaves header actions available", options, async ({ app, browser, screen, army }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/dashboard");
  await expect(screen.getByRole("heading", routes[0].heading, { level: 1, exact: true })).toBeVisible();
  const opener = screen.getByRole("button", "Ouvrir le menu principal", { exact: true });
  const menu = screen.getByRole("dialog", "Navigation principale", { exact: true });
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

armyTest("UX30 the header leaves the screen while the page scrolls down and comes back when it scrolls up", options, async ({ app, browser, screen, army }) => {
  const header = () => browser.evaluate(() => {
    const box = document.querySelector("header[aria-label='MergeOne']")!.getBoundingClientRect();
    return { onScreen: box.top >= 0 && box.bottom > 0, height: box.height, scrollable: document.documentElement.scrollHeight - window.innerHeight };
  });
  const seen: Record<string, { headerHeight: number; scrollable: number }> = {};
  // Short screens: the administration's list is then longer than the screen at both widths.
  for (const viewport of [{ name: "desktop", width: 1440, height: 480 }, { name: "mobile", width: 390, height: 600 }]) {
    await browser.setViewport({ width: viewport.width, height: viewport.height });
    await app.open("/dashboard/admin");
    await expect(screen.getByRole("heading", "Administration", { level: 1, exact: true })).toBeVisible();
    const start = await header();
    expect(start.onScreen).toBe(true);
    // Distances are counted in headers: the page has several of them to scroll.
    expect(start.scrollable, JSON.stringify(start)).toBeGreaterThan(start.height * 5);
    await browser.mouse.move(viewport.width / 2, viewport.height / 2);
    await browser.mouse.wheel(0, start.height * 4);
    await expect.poll(async () => (await header()).onScreen).toBe(false);
    await browser.mouse.wheel(0, -start.height * 2);
    await expect.poll(async () => (await header()).onScreen).toBe(true);
    // In use, it stays: one of its own menus is open while the page scrolls down under it. On a wide screen the
    // account is at the foot of the rail, out of the header: the header's menu there is the analyses' follow-up.
    const menu = viewport.name === "desktop"
      ? screen.getByRole("button", "Suivi des analyses", { exact: true })
      : screen.getByRole("button", /^Compte de /);
    const scrolled = () => browser.evaluate(() => window.scrollY);
    // The wheel turns in the page's lower part, away from the menu's panel under the header.
    const wheelAt = { x: viewport.width / 2, y: viewport.height * 0.75 };
    await menu.tap();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    const before = await scrolled();
    await browser.mouse.move(wheelAt.x, wheelAt.y);
    await browser.mouse.wheel(0, start.height * 2);
    await expect.poll(async () => (await scrolled()) - before).toBeGreaterThanOrEqual(start.height);
    // The scroll decides for the header on the frame after it: the header is read once that frame has passed.
    await browser.evaluate(() => new Promise<null>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
    expect((await header()).onScreen).toBe(true);
    // Closed with the pointer, the menu leaves its button focused and nobody in the header: it gives way again.
    await menu.tap();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await browser.mouse.move(wheelAt.x, wheelAt.y);
    await browser.mouse.wheel(0, start.height * 2);
    await expect.poll(async () => (await header()).onScreen).toBe(false);
    seen[viewport.name] = { headerHeight: start.height, scrollable: start.scrollable };
  }
  await recordEvidence(army, "UX30-header-scroll", { leavesGoingDown: true, returnsGoingUp: true, staysWhileItsMenuIsOpen: true, seen });
});
