import { expect } from "e2e";

import { waitForHydration } from "./hydration-support";
import { apiRequest, armyTest, ownEstimate, readEstimate, recordEvidence } from "./fixtures";

const options = { session: "army", trace: "off" as const, tags: ["critical", "loading-feedback"], timeout: 120_000 };

function requestGate() {
  let release = () => {};
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release: () => release() };
}

armyTest("LOAD01 navigation reports pending work and respects reduced motion", options, async ({ app, browser, screen, army }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await browser.emulateMedia({ reducedMotion: "reduce" });
  await app.open("/dashboard/affaires");
  await expect(screen.getByRole("heading", "Affaires", { exact: true })).toBeVisible();
  const gate = requestGate();
  let profileRequested = false;
  await browser.route("**/dashboard/profile**", async (route) => {
    if (route.request.method === "GET" && new URL(route.request.url).pathname === "/dashboard/profile") {
      profileRequested = true;
      await gate.pending;
    }
    await route.fallback();
  });
  try {
    // On a phone the account is in the bottom bar's « Menu ».
    await screen.getByRole("button", "Ouvrir le menu principal", { exact: true }).tap();
    await screen.getByRole("dialog", "MergeOne — Menu", { exact: true }).getByRole("link", "Mon profil", { exact: true }).tap();
    await expect.poll(() => profileRequested).toBe(true);
    await expect(screen.getByText("Chargement en cours…", { exact: true })).toBeVisible();
    expect(await browser.evaluate(() => ({
      bar: getComputedStyle(document.querySelector(".navigation-feedback__bar")!).animationName,
      spinner: getComputedStyle(document.querySelector(".navigation-feedback [data-slot='spinner']")!).animationName,
      blocksClicks: getComputedStyle(document.querySelector(".navigation-feedback")!).pointerEvents,
    }))).toEqual({ bar: "none", spinner: "none", blocksClicks: "none" });
    await app.screenshot("navigation-pending-reduced-motion");
  } finally {
    gate.release();
  }
  await expect(browser).toHaveURL("/dashboard/profile");
  await expect(screen.getByRole("heading", "Mon profil", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(screen.getByText("Chargement en cours…", { exact: true })).toHaveCount(0);
  // The administrator can reach the company identity directly from the profile on a phone.
  await screen.getByRole("link", "Modifier l’identité et le logo", { exact: true }).tap();
  await expect(screen.getByLabel(/Logo PNG ou JPEG/)).toBeVisible({ timeout: 30_000 });
  await recordEvidence(army, "navigation-pending", { completed: true, reducedMotion: true, blocksClicks: false });
});

armyTest("LOAD02 affaire filters and favorites stay busy until the server responds", options, async ({ app, browser, screen, army }) => {
  await app.open("/dashboard/affaires");
  const name = `${army.runPrefix}-loader`;
  const created = await apiRequest<{ ok: boolean; data: { project: { id: string }; version: { id: string } } }>(browser, "POST", "/api/estimates", {
    project: { name }, version: { title: "Loading feedback", expected_calc_engine_version: 3, date_devis: "2026-11-09", validite_jours: 30 },
  });
  expect([created.status, created.body.ok]).toEqual([201, true]);
  const estimate = { projectId: created.body.data.project.id, versionId: created.body.data.version.id };
  ownEstimate(army, estimate);
  await app.open("/dashboard/affaires");
  // From 1280 px the affaires are the register's table, in either mode: each named by its row header, its link to the
  // affaire (narrower screens list them as cards titled by the name).
  await expect(screen.getByRole("rowheader", name, { exact: true })).toBeVisible();
  const filterGate = requestGate();
  let filterRequested = false;
  await browser.route("**/dashboard/affaires?**", async (route) => {
    if (route.request.method === "GET" && new URL(route.request.url).searchParams.get("q")?.trim() === name) {
      filterRequested = true;
      await filterGate.pending;
    }
    await route.fallback();
  });
  try {
    await screen.getByRole("searchbox", "Rechercher par nom, référence ou client…").fill(` ${name} `);
    await expect.poll(() => filterRequested).toBe(true);
    await expect(screen.getByText("Actualisation des affaires…", { exact: true })).toBeVisible();
    await expect(browser.locator('[role="search"]')).toHaveAttribute("aria-busy", "true");
    await expect(screen.getByRole("region", "Liste des affaires")).toHaveAttribute("aria-busy", "true");
    await app.screenshot("affaires-filter-pending");
  } finally {
    filterGate.release();
  }
  await expect(screen.getByRole("region", "Liste des affaires")).toHaveAttribute("aria-busy", "false");
  await expect(screen.getByRole("rowheader", name, { exact: true })).toBeVisible();
  await expect(screen.getByText("Actualisation des affaires…", { exact: true })).toHaveCount(0);

  const favoriteGate = requestGate();
  await browser.route("**/dashboard/affaires?**", async (route) => {
    if (route.request.method === "POST") await favoriteGate.pending;
    await route.fallback();
  });
  try {
    await screen.getByRole("button", "Ajouter aux favoris", { exact: true }).tap();
    const favorite = screen.getByRole("button", "Retirer des favoris", { exact: true });
    await expect(favorite).toHaveAttribute("aria-busy", "true");
    await expect(favorite).toBeDisabled();
  } finally {
    favoriteGate.release();
  }
  await expect(screen.getByRole("button", "Retirer des favoris", { exact: true })).toBeEnabled();
  await browser.reload();
  await expect(screen.getByRole("button", "Retirer des favoris", { exact: true })).toBeVisible();
  await recordEvidence(army, "affaire-filter-favorite-pending", { estimate, waitsForServer: true, favoritePersisted: true });
});

armyTest("LOAD03 closed action menus keep feedback through failure, retry and navigation", options, async ({ app, browser, screen, army }) => {
  await app.open("/dashboard/affaires");
  const created = await apiRequest<{ ok: boolean; data: { project: { id: string }; version: { id: string } } }>(browser, "POST", "/api/estimates", {
    project: { name: `${army.runPrefix}-action` }, version: { title: "Loading action", expected_calc_engine_version: 3, date_devis: "2026-11-09", validite_jours: 30 },
  });
  expect([created.status, created.body.ok]).toEqual([201, true]);
  const estimate = { projectId: created.body.data.project.id, versionId: created.body.data.version.id };
  ownEstimate(army, estimate);
  await app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
  const pattern = `**/api/estimates/${estimate.versionId}/duplicate`;
  const gate = requestGate();
  await browser.route(pattern, async (route) => {
    await gate.pending;
    await route.fulfill({ status: 409, json: { ok: false, error: { code: "CONFLICT", message: "Duplication interrompue pour le test." } } });
  });
  try {
    await screen.getByRole("button", "Plus", { exact: true }).tap();
    await screen.getByRole("menuitem", "Nouvelle version", { exact: true }).tap();
    await expect(screen.getByRole("menuitem", "Nouvelle version", { exact: true })).toHaveCount(0);
    await expect(screen.getByText("Chargement en cours…", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Plus", { exact: true }).tap();
    await expect(screen.getByRole("menuitem", "Duplication…", { exact: true })).toBeDisabled();
    await expect(screen.getByRole("menuitem", "Dupliquer en variante", { exact: true })).toBeDisabled();
    await screen.getByRole("button", "Plus", { exact: true }).tap();
    await expect(screen.getByRole("button", "Plus", { exact: true })).toHaveAttribute("aria-expanded", "false");
    await expect(screen.getByText("Chargement en cours…", { exact: true })).toBeVisible();
    await app.screenshot("closed-menu-action-pending");
  } finally {
    gate.release();
  }
  await expect(screen.getByText("Duplication interrompue pour le test.", { exact: true })).toBeVisible();
  await expect(screen.getByText("Chargement en cours…", { exact: true })).toHaveCount(0);
  await browser.unroute(pattern);
  await screen.getByRole("button", "Plus", { exact: true }).tap();
  await screen.getByRole("menuitem", "Nouvelle version", { exact: true }).tap();
  await expect(browser).toHaveURL(/\/dashboard\/estimates\/[^/]+\/edit$/);
  await expect(screen.getByRole("heading", "Éditer le chiffrage", { exact: true })).toBeVisible();
  await expect(screen.getByText("Chargement en cours…", { exact: true })).toHaveCount(0);
  const versionId = new URL(await browser.url()).pathname.split("/")[3];
  ownEstimate(army, { projectId: estimate.projectId, versionId });
  expect((await readEstimate(browser, versionId)).version.project_id).toBe(estimate.projectId);
  await recordEvidence(army, "action-pending-recovery", { estimate, duplicatedVersionId: versionId, failedAttemptRecovered: true });
});

armyTest("LOAD04 opening a version from an affaire keeps one progress indicator and restores history", options, async ({ app, browser, screen, army }) => {
  await app.open("/dashboard/affaires");
  const created = await apiRequest<{ ok: boolean; data: { project: { id: string }; version: { id: string } } }>(browser, "POST", "/api/estimates", {
    project: { name: `${army.runPrefix}-open-version` },
    version: { title: "Affichage de la version", expected_calc_engine_version: 3, date_devis: "2026-11-09", validite_jours: 30 },
  });
  expect([created.status, created.body.ok]).toEqual([201, true]);
  const estimate = { projectId: created.body.data.project.id, versionId: created.body.data.version.id };
  ownEstimate(army, estimate);
  const from = `/dashboard/affaires/${estimate.projectId}?tab=versions`;
  const target = `/dashboard/estimates/${estimate.versionId}`;
  await app.open("/dashboard/affaires");
  await waitForHydration(browser);
  await screen.getByRole("rowheader", `${army.runPrefix}-open-version`, { exact: true }).getByRole("link").click();
  await screen.getByRole("tab", /^Versions/).click();
  await expect(browser).toHaveURL(from);
  const link = screen.getByRole("table", "Versions du devis", { exact: true })
    .getByRole("link", /Affichage de la version/);
  await expect(link).toHaveAttribute("href", target);
  const gate = requestGate();
  let started = false;
  const pattern = `**${target}?**`;
  await browser.route(pattern, async (route) => {
    if (route.request.method === "GET" && new URL(route.request.url).pathname === target) {
      started = true;
      await gate.pending;
    }
    await route.fallback();
  });
  // A second loading screen can flash between the two assertions after the
  // request is released. Observe the actual fallback instead of timing a frame.
  await browser.evaluate(() => {
    const main = document.querySelector("main")!;
    const observer = new MutationObserver(() => {
      if (main.querySelector('[aria-busy="true"] .sr-only')?.textContent === "Chargement du chiffrage…") {
        main.dataset.estimateLoading = "seen";
      }
      if (main.querySelector('[data-testid="estimate-v3-draft-summary"]')) observer.disconnect();
    });
    observer.observe(main, { childList: true, subtree: true });
    return true;
  });
  const progress = screen.getByText("Chargement en cours…", { exact: true });
  try {
    await link.click();
    await expect.poll(() => started).toBe(true);
    await expect(progress).toBeVisible();
    await expect(link).toBeVisible();
    await expect(browser).toHaveURL(from);
  } finally {
    gate.release();
  }
  await expect(browser).toHaveURL(target);
  const summary = screen.getByTestId("estimate-v3-draft-summary");
  await expect(summary).toBeVisible();
  await expect(progress).toHaveCount(0);
  await expect.poll(() => browser.evaluate(() => document.activeElement?.id ?? null)).toBe("dashboard-main-content");
  expect(await browser.evaluate(() => document.querySelector<HTMLElement>("main")?.dataset.estimateLoading ?? null)).toBeNull();
  await browser.unroute(pattern);
  await browser.back();
  await expect(browser).toHaveURL(from);
  await expect(link).toBeVisible();
  await browser.forward();
  await expect(browser).toHaveURL(target);
  await expect(summary).toBeVisible();
  await expect(link).toHaveCount(0);
  await expect(progress).toHaveCount(0);
  await recordEvidence(army, "estimate-link-and-history", { estimate, completed: true, historyRestored: true });
});
