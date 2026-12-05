import { createClient } from "@supabase/supabase-js";
import { PDFDocument, rgb } from "pdf-lib";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { apiRequest, ownEstimate, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, nativeTest } from "./native-ui";
import { countOwnedReceipts, fictionalSendPlanPdf, readOwnedLines, readOwnedVersions, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";
import { clickTrunk, highlightedMetres, map, selected, pipeFixture, PIPE_SHEET } from "./pipe-trace-fixture";

import { expect } from "e2e";
import { chromium } from "playwright";

type ChromeTabs = {
  query(details: { active: boolean }): Promise<Array<{ id: number }>>;
  getZoom(id: number): Promise<number>;
  setZoom(id: number, zoom: number): Promise<void>;
};

// Size the viewer so its real grid still lays out the rail, plan and overlays.
function setPlanFrameWidth(width: number | null) {
  const viewer = document.querySelector<HTMLElement>("[data-workshop-viewer]")!;
  const frame = viewer.querySelector<HTMLElement>("[data-workshop-frame]")!;
  const chrome = viewer.getBoundingClientRect().width - frame.getBoundingClientRect().width;
  viewer.style.inlineSize = width === null ? "" : `${width + chrome}px`;
  return null;
}

// Both panels stay open while the frame is at least as wide as the viewer's own panel footprint (the two panels and
// their insets, sized by the density): the viewer compares the frame with it, so the journey reads it there too.
function panelThreshold() {
  const footprint = document.querySelector<HTMLElement>("[data-workshop-panel-footprint]");
  const width = footprint?.getBoundingClientRect().width ?? 0;
  return width > 0 ? Math.ceil(width) : null;
}

// With its panels closed the plan is the page: it spans the viewer from the tool rail to the edge, in a full column.
function planFillsViewer() {
  const viewer = document.querySelector<HTMLElement>("[data-workshop-viewer]")!;
  const rail = viewer.querySelector('[role="group"][aria-label="Outils de l’atelier"]')!.getBoundingClientRect();
  const frame = viewer.querySelector("[data-workshop-frame]")!.getBoundingClientRect();
  const bounds = viewer.getBoundingClientRect();
  const column = viewer.parentElement!.clientWidth;
  return {
    besideRail: frame.left >= rail.right - 1 && frame.left - rail.right <= 2,
    toEdge: bounds.right - frame.right <= 2,
    fullColumn: bounds.width >= column - 2,
  };
}

function panelLayout() {
  const [frame, posts, inspector] = ["[data-workshop-frame]", "#atelier-postes", '[aria-labelledby="titre-atelier-inspecteur"]'].map(selector => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element?.getClientRects().length) return null;
    const { left, right, width } = element.getBoundingClientRect();
    return { left, right, width };
  });
  return {
    frame, posts, inspector,
    gap: posts && inspector ? inspector.left - posts.right : null,
    focused: document.activeElement?.getAttribute("aria-label") ?? null,
    selected: document.querySelector("[data-workshop-selected]")?.getAttribute("data-workshop-geometry") ?? null,
  };
}

function pdfFrameLayout() {
  const frame = document.querySelector('[aria-label="PDF source de la preuve"] [data-testid="poste-detail-plan"]');
  const canvas = frame?.querySelector<HTMLCanvasElement>("canvas[role=img]");
  if (!frame || !canvas?.width || !canvas.height) return null;
  const bounds = frame.getBoundingClientRect();
  const sheet = canvas.getBoundingClientRect();
  const x = sheet.left + sheet.width / 2;
  const y = sheet.top + sheet.height / 2;
  return {
    frame: { width: bounds.width, height: bounds.height },
    page: { x: sheet.left - bounds.left, y: sheet.top - bounds.top, width: sheet.width, height: sheet.height },
    fitted: sheet.left >= bounds.left - 1 && sheet.top >= bounds.top - 1
      && sheet.right <= bounds.right + 1 && sheet.bottom <= bounds.bottom + 1,
    visible: document.elementFromPoint(x, y) === canvas,
  };
}

describe("De la revue de l’affaire à la preuve du métré", () => {
  nativeTest("ATELIER01 arbitre la conduite sur sa feuille et revient au lot sans modifier le devis", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 180_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ATELIER" });
    const sheet = await pipeFixture();
    await browser.setViewport({ width: 1440, height: 960 });
    const pipe = "Conduite d’eau froide – distribution principale des logements du bâtiment nord entre la nourrice et la colonne montante";
    const collars = "Colliers de fixation";
    const insulation = "Calorifuge EF";
    const affaire = await seedItemSendAffaire(owner, {
      name: "Résidence des Tilleuls · Dossier témoin",
      labels: [pipe, collars, insulation], unit: "m", itemUnits: { [collars]: "u" },
      dpgfLabels: [pipe, collars, insulation], referenceQuantities: { [pipe]: 7, [collars]: 12, [insulation]: 10 },
      sectionPaths: { [pipe]: ["Plomberie", "Eau froide"], [collars]: ["Supports"], [insulation]: ["Plomberie", "Eau froide"] },
      plans: [{ name: PIPE_SHEET.name, pdf: sheet.pdf, revision: PIPE_SHEET.revision, measures: { [pipe]: { quantity: 6, page: 2 }, [insulation]: { quantity: 9, page: 2 } },
        vectorSurfaces: sheet.vectors.map(row => row.record.geometry.kind === "network" ? { ...row, itemLabel: pipe } : { ...row, itemLabel: insulation }) }],
    });
    const quote = await seedRetainDestination(affaire.projectId, affaire.items[collars], owner.tenantId, owner.userId, 12, { label: collars });
    ownEstimate(army, { projectId: affaire.projectId, versionId: quote.version });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: affaire.planSetId, projectId: affaire.projectId });
    const before = await readOwnedLines(affaire.projectId);
    const versionsBefore = await readOwnedVersions(affaire.projectId);
    expect(before.find(line => line.id === quote.line)).toMatchObject({ quantity: 12, title: collars });
    const startedAt = performance.now();
    await app.open("/dashboard");
    await waitForHydration(browser);
    const dossierHref = `/dashboard/affaires/${affaire.projectId}`;
    await ui.locator(`main a[href="${dossierHref}"]`).first().click();
    await expect(browser).toHaveURL(dossierHref);
    await waitForHydration(browser);
    await screen.getByRole("navigation", "Navigation de l'affaire", { exact: true }).getByRole("link", "Métrés", { exact: true }).click();
    await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
    await expect(browser).toHaveURL(/revue=affaire/);
    const lot = screen.getByLabel("Lot", { exact: true });
    const filter = screen.getByLabel("Quantités", { exact: true });
    await lot.selectOption({ label: "Plomberie" });
    await filter.selectOption({ value: "review" });
    const row = screen.getByRole("row", new RegExp(pipe));
    await expect(row).toContainText("7 m");
    await expect(row).toContainText("6 m");
    await expect(row).toContainText("Écart à arbitrer");
    await app.screenshot("01-revue");
    const openWorkshop = row.getByRole("button", "Atelier de métré", { exact: true });
    await openWorkshop.click();
    const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    const follow = viewer.getByRole("button", "Suivre cette conduite", { exact: true });
    const panel = viewer.getByRole("region", "Suivi de conduite", { exact: true });
    const inspector = screen.getByRole("complementary", "Élément sélectionné", { exact: true });
    const posts = screen.getByRole("table", "Postes affichés dans l’atelier", { exact: true });
    const openPosts = viewer.getByRole("button", "Postes affichés", { exact: true });
    const closePosts = viewer.getByRole("button", "Replier les postes", { exact: true });
    const settings = viewer.getByRole("button", "Réglages et preuves", { exact: true });
    const closeSettings = viewer.getByRole("button", "Replier les réglages et preuves", { exact: true });
    const select = viewer.getByRole("button", "Sélectionner", { exact: true });
    const pan = viewer.getByRole("button", "Panoramique", { exact: true });
    const geometry = viewer.getByRole("button", new RegExp("^Réseau EF · " + pipe));
    const fit = viewer.getByRole("button", "Ajuster", { exact: true });
    const fullscreen = screen.getByRole("button", "Plein écran", { exact: true });
    const expectFocus = async (label: string) => {
      await expect.poll(() => browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).toBe(label);
    };
    const tabToGeometry = async () => {
      const steps: string[] = [];
      for (let step = 0; step < 15; step++) {
        await browser.keyboard.press("Tab");
        const active = await browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? "");
        steps.push(active);
        if (active === "Réseau EF · " + pipe) break;
      }
      await expectFocus("Réseau EF · " + pipe);
      await browser.keyboard.press("Shift+Tab");
      await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent?.trim() ?? null)).toBe("Ajuster");
      await browser.keyboard.press("Tab");
      await expectFocus("Réseau EF · " + pipe);
      return steps;
    };
    const planState = () => browser.evaluate(() => {
      const frame = document.querySelector<HTMLElement>("[data-workshop-frame]")!;
      const svg = frame.querySelector<SVGSVGElement>("svg")!;
      const line = svg.querySelector<SVGLineElement>("g[data-focus] > line")!;
      const point = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM()!);
      const rect = frame.getBoundingClientRect();
      const round = (n: number) => Math.round(n * 100) / 100;
      const params = new URLSearchParams(location.search);
      return {
        poste: params.get("ligne"), lecture: params.get("lecture"), feuille: params.get("feuille"),
        lot: params.get("posteSection"), filtre: params.get("posteGap"),
        selected: svg.querySelector<SVGElement>("[data-workshop-selected]")?.dataset.workshopGeometry ?? null,
        width: round(rect.width), height: round(rect.height), top: round(rect.top), pageWidth: round(svg.width.baseVal.value),
        x: round(point.x), y: round(point.y),
        repere: [round(point.x - rect.left), round(point.y - rect.top)],
        mount: frame.dataset.qualificationMount ?? null,
        viewport: [innerWidth, innerHeight], scrollWidth: document.documentElement.scrollWidth,
      };
    });
    const ready = async () => {
      await expect(follow).toBeEnabled();
      await expect(ui.locator("[data-workshop-frame] canvas:not([hidden])").first()).toBeVisible();
      await expect(viewer.getByLabel("Rendu du plan", { exact: true })).toBeHidden();
    };
    await ready();
    await expect(posts).toBeHidden();
    await expect(inspector).toBeHidden();
    await expect(ui.locator(map + " g[data-focus]")).toHaveCount(1);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.id ?? null)).toBe("titre-revue-atelier");
    const keyboardSteps = await tabToGeometry();
    // At this width the shell's header names the parents; from the title, the keyboard reaches the way back first.
    const trail = screen.getByRole("navigation", "Fil d'Ariane", { exact: true });
    await expect(trail.getByRole("link", "Affaires", { exact: true })).toBeVisible();
    await expect(trail.getByRole("link", "Résidence des Tilleuls · Dossier témoin", { exact: true })).toBeVisible();
    expect(keyboardSteps[0]).toBe("Revenir à la revue de l’affaire");
    await expect(inspector).toBeHidden();

    await browser.evaluate(() => {
      document.querySelector<HTMLElement>("[data-workshop-frame]")!.dataset.qualificationMount = "original";
      return null;
    });
    const dimensions = [[1440, 960], [820, 1180], [1024, 768], [2160, 1200], [390, 844], [320, 844]];
    const waitFitted = async () => {
      await expect.poll(() => browser.evaluate(() => {
        const frame = document.querySelector<HTMLElement>("[data-workshop-frame]");
        const svg = frame?.querySelector<SVGSVGElement>("svg");
        if (!frame || !svg) return false;
        const { width, height } = svg.getBoundingClientRect();
        return Math.abs(width - frame.clientWidth) <= 1 || Math.abs(height - frame.clientHeight) <= 1;
      })).toBe(true);
      await ready();
    };
    const resizeFitted = async (width: number, height: number) => {
      await browser.setViewport({ width, height });
      await waitFitted();
    };
    for (const [width, height] of dimensions) {
      await resizeFitted(width, height);
      expect((await planState()).selected).toBeNull();
      await app.screenshot(`atelier-${width}-plan`);
    }

    const layouts = [];
    for (const [width, height] of dimensions) {
      await resizeFitted(width, height);
      const closed = await planState();
      expect(closed.scrollWidth).toBe(width);
      // The plan fills the viewer beside its tool rail, the viewer fills its column, and the plan starts in the upper
      // half of the screen and ends inside it.
      expect(await browser.evaluate(planFillsViewer)).toEqual({ besideRail: true, toEdge: true, fullColumn: true });
      expect(closed.top).toBeLessThan(height / 2);
      expect(closed.top + closed.height).toBeLessThanOrEqual(height + 1);
      expect(closed.feuille).toBe("2");
      expect(closed.mount).toBe("original");
      if (width === 320) {
        expect(await browser.evaluate(() => {
          const pageMarker = document.querySelector<HTMLElement>('header [aria-label$=" · page 2"] span:last-child')!;
          const fullscreen = document.querySelector<HTMLElement>('header button[aria-label="Plein écran"]')!;
          return fullscreen.getBoundingClientRect().left - pageMarker.getBoundingClientRect().right;
        })).toBeGreaterThan(0);
      }

      await openPosts.click();
      await expect(posts).toBeVisible();
      await expect.poll(planState).toEqual(closed);
      await closePosts.click();
      await expectFocus("Postes affichés");
      await expect(posts).toBeHidden();

      // The midpoint of the real EF trunk must be a pointer target.
      await clickTrunk(ui);
      await expect(inspector).toContainText("Réseau EF");
      await expect(inspector).toContainText("9 m");
      await expect(inspector).toContainText(pipe);
      const picked = await planState();
      expect(picked.selected).toBeTruthy();
      expect(picked).toEqual({ ...closed, selected: picked.selected });
      expect(await browser.evaluate(({ x, y }) =>
        document.elementFromPoint(x, y)?.closest("[data-workshop-geometry]")?.getAttribute("data-workshop-geometry") ?? null,
      { x: picked.x, y: picked.y })).toBe(picked.selected);
      await app.screenshot(`atelier-${width}-inspecteur`);
      if (width === 320) {
        const panel = '[aria-labelledby="titre-atelier-inspecteur"]';
        const center = await browser.evaluate(selector => {
          const bounds = document.querySelector(selector)!.getBoundingClientRect();
          return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        }, panel);
        await browser.mouse.move(center.x, center.y);
        await browser.mouse.wheel(0, 450);
        await expect.poll(() => browser.evaluate(selector => {
          const aside = document.querySelector(selector)!;
          const length = Array.from(aside.querySelectorAll("dd")).find(value => value.textContent === "9 m")!;
          const parent = aside.getBoundingClientRect();
          const bounds = length.getBoundingClientRect();
          return bounds.top >= parent.top && bounds.bottom <= parent.bottom;
        }, panel)).toBe(true);
        await app.screenshot("atelier-320-inspecteur-mesures");
      }
      await browser.keyboard.press("Escape");
      await expect(inspector).toBeHidden();
      await expectFocus("Réseau EF · " + pipe);
      await expect.poll(planState).toEqual(picked);
      layouts.push({ closed, picked });
    }

    await resizeFitted(1440, 960);
    const setFrameWidth = async (width: number) => {
      await browser.evaluate(setPlanFrameWidth, width);
      await waitFitted();
    };
    const activateGeometry = async () => {
      await browser.evaluate(() => {
        document.querySelector<SVGElement>("g[data-focus][data-workshop-geometry]")!.focus({ preventScroll: true });
        return null;
      });
      await browser.keyboard.press("Enter");
      await expectFocus("Replier l’inspecteur");
    };
    const closeInspector = viewer.getByRole("button", "Replier l’inspecteur", { exact: true });
    const setDensity = (density: string) => browser.evaluate(value => {
      document.querySelector("[data-workshop-viewer]")!.closest("[data-density]")!.setAttribute("data-density", value);
      return null;
    }, density);
    const readThreshold = async () => {
      const threshold = await browser.evaluate(panelThreshold);
      expect(threshold, "the viewer measures its panel footprint").toBeGreaterThan(0);
      return threshold!;
    };
    const boundaries = [];
    // One pixel each side of the density's own threshold: one panel at a time below it, both above it.
    for (const density of ["comfortable", "compact"] as const) {
      await setDensity(density);
      const threshold = await readThreshold();
      await setFrameWidth(threshold - 1);
      await activateGeometry();
      await openPosts.click();
      await expectFocus("Postes affichés");
      const openLeft = await browser.evaluate(panelLayout);
      if (await closeInspector.isVisible()) await closeInspector.click();

      await setFrameWidth(threshold - 1);
      await activateGeometry();
      const openRight = await browser.evaluate(panelLayout);
      if (await closePosts.isVisible()) await closePosts.click();

      await setFrameWidth(threshold + 1);
      await openPosts.click();
      const fits = await browser.evaluate(panelLayout);
      await browser.evaluate(() => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Replier l’inspecteur"]')!.focus();
        return null;
      });
      await setFrameWidth(threshold - 1);
      const shrink = await browser.evaluate(panelLayout);
      await closeInspector.click();
      await expectFocus("Réseau EF · " + pipe);
      if (await closePosts.isVisible()) await closePosts.click();
      boundaries.push({ density, threshold, openLeft, openRight, fits, shrink });
    }

    await browser.evaluate(setPlanFrameWidth, null);
    await waitFitted();
    await recordEvidence(army, "ATELIER01-panneaux-seuil", boundaries);
    for (const { density, threshold, openLeft, openRight, fits, shrink } of boundaries) {
      expect(openLeft.frame?.width).toBe(threshold - 1);
      expect(openLeft.posts).toBeTruthy();
      expect(openLeft.inspector, `${density}: Posts opened below the threshold; gap was ${openLeft.gap}px`).toBeNull();
      expect(openRight.frame?.width).toBe(threshold - 1);
      expect(openRight.posts, `${density}: inspector opened; gap was ${openRight.gap}px`).toBeNull();
      expect(openRight.inspector).toBeTruthy();
      expect(fits.frame?.width).toBe(threshold + 1);
      expect(fits.gap, `${density}: both panels open side by side without overlapping`).toBeGreaterThanOrEqual(0);
      expect(shrink.frame?.width).toBe(threshold - 1);
      expect(shrink.posts).toBeNull();
      expect(shrink.inspector).toBeTruthy();
      expect(shrink.focused).toBe("Replier l’inspecteur");
      expect(openLeft.selected).toBeTruthy();
      expect([openRight.selected, fits.selected, shrink.selected]).toEqual(Array(3).fill(openLeft.selected));
    }

    // Between the two thresholds both panels fit in compact density, and the comfortable one closes the inspector.
    const [comfortableThreshold, compactThreshold] = boundaries.map(({ threshold }) => threshold);
    expect(compactThreshold).toBeLessThan(comfortableThreshold - 1);
    const between = Math.floor((compactThreshold + comfortableThreshold) / 2);
    await setFrameWidth(between);
    await activateGeometry();
    await openPosts.click();
    const compact = await browser.evaluate(panelLayout);
    await setDensity("comfortable");
    await expect(inspector).toBeHidden();
    const comfortable = await browser.evaluate(panelLayout);
    await recordEvidence(army, "ATELIER01-densite", { compactThreshold, comfortableThreshold, compact, comfortable });
    expect(compact.frame?.width).toBe(between);
    expect(compact.gap, "both panels open side by side without overlapping").toBeGreaterThanOrEqual(0);
    expect(comfortable.frame).toEqual(compact.frame);
    expect(comfortable.posts).toBeTruthy();
    expect(comfortable.focused).toBe("Postes affichés");
    expect(comfortable.selected).toBe(compact.selected);
    await closePosts.click();
    await browser.evaluate(setPlanFrameWidth, null);
    await waitFitted();

    await settings.click();
    await expect(viewer.getByLabel("Page lue")).toHaveValue(sheet.pageId);
    await expect(viewer.getByLabel("Page lue")).toBeDisabled();
    await closeSettings.click();
    await expectFocus("Réglages et preuves");

    await viewer.getByRole("button", "Zoom avant", { exact: true }).click();
    await ready();
    const zoomed = await planState();
    await browser.mouse.move(zoomed.x, zoomed.y);
    await browser.mouse.down();
    await browser.mouse.move(zoomed.x + 32, zoomed.y + 16);
    await browser.mouse.up();
    const dragged = await planState();
    expect(dragged.x - zoomed.x).toBeCloseTo(32, 0);
    expect(dragged.y - zoomed.y).toBeCloseTo(16, 0);
    await expect(inspector).toBeHidden();
    await pan.click();
    await clickTrunk(ui);
    await expect(inspector).toBeHidden();
    await expect(geometry).toHaveCount(0);
    await select.click();
    await tabToGeometry();
    await expect(inspector).toBeHidden();
    await app.screenshot("atelier-1440-focus-geometrie");
    await browser.keyboard.press("Enter");
    await expect(inspector).toBeVisible();
    await expectFocus("Replier l’inspecteur");
    await browser.keyboard.press("Escape");
    await expectFocus("Réseau EF · " + pipe);
    await browser.keyboard.press("Space");
    await expect(inspector).toBeVisible();

    const zoomedSelection = await planState();
    await openPosts.click();
    await expect(posts).toBeVisible();
    await expect(inspector).toBeVisible();
    await browser.setViewport({ width: 390, height: 844 });
    await expect(posts).toBeVisible();
    await expect(inspector).toBeHidden();
    await expectFocus("Postes affichés");
    const narrow = await planState();
    expect(narrow.selected).toBe(zoomedSelection.selected);
    expect(narrow.feuille).toBe("2");
    await browser.keyboard.press("Tab");
    await expectFocus("Sélectionner");
    await browser.keyboard.press("Shift+Tab");
    await expectFocus("Postes affichés");
    await app.screenshot("atelier-390-apres-reduction");
    await browser.setViewport({ width: 1440, height: 960 });
    await expect(inspector).toBeHidden();
    await expect.poll(planState).toEqual(zoomedSelection);
    await closePosts.click();
    await clickTrunk(ui);
    await expect(inspector).toBeVisible();
    await openPosts.click();
    const beforeFullscreen = await planState();
    expect(beforeFullscreen).toEqual(zoomedSelection);
    await app.screenshot("atelier-1440-panneaux");
    await fullscreen.click();
    await expect(screen.getByRole("button", "Quitter le plein écran", { exact: true })).toBeVisible();
    const expanded = await planState();
    expect(expanded.width).toBeGreaterThanOrEqual(beforeFullscreen.width);
    expect(expanded.repere).toEqual(beforeFullscreen.repere);
    expect(expanded.pageWidth).toBe(beforeFullscreen.pageWidth);
    expect(expanded.selected).toBe(beforeFullscreen.selected);
    expect(expanded.feuille).toBe("2");
    expect(expanded.mount).toBe("original");
    await app.screenshot("atelier-1440-plein-ecran");
    await browser.keyboard.press("Escape");
    await expect(fullscreen).toBeVisible();
    await expectFocus("Plein écran");
    await expect.poll(planState).toEqual(beforeFullscreen);
    await closePosts.click();
    await expectFocus("Postes affichés");
    await browser.keyboard.press("Escape");
    await expect(inspector).toBeHidden();

    // TesterArmy's web tap uses a mouse; use the installed Chromium driver for trusted touch input.
    const reviewAddress = new URL(await browser.evaluate(() => location.href));
    for (const key of ["lecture", "feuille", "preuve"]) reviewAddress.searchParams.delete(key);
    const androidCdp = process.env.E2E_ARMY_ATELIER_ANDROID_CDP;
    if (androidCdp && !/^http:\/\/127\.0\.0\.1:\d+$/.test(androidCdp)) {
      throw new Error("The Android Chrome bridge must use its dedicated loopback port.");
    }
    const touchBrowser = androidCdp ? await chromium.connectOverCDP(androidCdp)
      : await chromium.launch({ chromiumSandbox: process.platform === "darwin" });
    try {
      const touchContext = androidCdp ? touchBrowser.contexts()[0]
        : await touchBrowser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
      await touchContext.addCookies(await browser.cookies());
      const touchPage = touchContext.pages()[0] ?? await touchContext.newPage();
      await touchPage.goto(reviewAddress.href);
      const cdp = await touchContext.newCDPSession(touchPage);
      const tap = async (x: number, y: number) => {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      const tapControl = async (locator: ReturnType<typeof touchPage.getByRole>) => {
        await locator.scrollIntoViewIfNeeded();
        const bounds = await locator.boundingBox();
        if (!bounds) throw new Error("Commande tactile hors du cadre.");
        await tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      };
      await tapControl(touchPage.getByRole("row", { name: new RegExp(pipe) }).getByRole("button", { name: "Atelier de métré" }));
      const touchInspector = touchPage.getByRole("complementary", { name: "Élément sélectionné" });
      await touchPage.getByRole("button", { name: "Suivre cette conduite" }).waitFor();
      const point = await touchPage.locator(map + " g[data-focus] > line").first().evaluate(line => {
        const axis = line as SVGLineElement;
        const { x, y } = axis.getPointAtLength(axis.getTotalLength() / 2).matrixTransform(axis.getScreenCTM()!);
        window.addEventListener("pointerup", (event) => {
          document.body.dataset.testPointerType = event.isTrusted ? event.pointerType : "synthetic";
        }, { once: true });
        return { x, y };
      });
      await tap(point.x, point.y);
      await touchInspector.waitFor();
      expect(await touchPage.locator("body").getAttribute("data-test-pointer-type")).toBe("touch");
      expect(await touchInspector.textContent()).toContain("9 m");
      const viewport = await touchPage.evaluate(() => ({
        width: innerWidth, height: innerHeight, userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints,
      }));
      if (androidCdp) {
        expect(viewport.userAgent).toContain("Android");
        await touchPage.screenshot({ path: ".e2e/army/critical/artifacts/atelier-android-chrome.png" });
      }
      await tapControl(touchInspector.getByRole("button", { name: "Replier l’inspecteur" }));
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [
        { x: point.x, y: point.y, id: 1 }, { x: point.x + 14, y: point.y + 24, id: 2 },
      ] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [
        { x: point.x - 12, y: point.y - 20, id: 1 }, { x: point.x + 32, y: point.y + 54, id: 2 },
      ] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await touchInspector.waitFor({ state: "hidden" });
      await recordEvidence(army, "ATELIER01-toucher", {
        version: touchBrowser.version(), point, input: "trusted touch", android: Boolean(androidCdp), viewport,
      });
    } finally {
      await touchBrowser.close();
    }

    const zoomProfile = await mkdtemp(join(tmpdir(), "atelier-browser-zoom-"));
    try {
      const extension = join(zoomProfile, "extension");
      await cp("e2e/army/takeoff/fixtures/atelier-chromium-zoom", extension, { recursive: true });
      const context = await chromium.launchPersistentContext(join(zoomProfile, "profile"), {
        channel: "chromium", chromiumSandbox: process.platform === "darwin", viewport: null,
        args: ["--window-size=1440,960", `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
      });
      try {
        await context.addCookies(await browser.cookies());
        const page = context.pages()[0];
        await page.goto(reviewAddress.href);
        await page.getByRole("row", { name: new RegExp(pipe) }).getByRole("button", { name: "Atelier de métré" }).click();
        await page.getByRole("button", { name: "Ajuster", exact: true }).waitFor();
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
        const dimensions = () => page.evaluate(() => ({
          width: innerWidth, height: innerHeight, dpr: devicePixelRatio, scrollWidth: document.documentElement.scrollWidth,
          pinch: visualViewport?.scale,
        }));
        const normal = await dimensions();
        const zoom = await worker.evaluate(async () => {
          const { tabs } = (globalThis as unknown as { chrome: { tabs: ChromeTabs } }).chrome;
          const [{ id }] = await tabs.query({ active: true });
          await tabs.setZoom(id, 2);
          return tabs.getZoom(id);
        });
        expect(zoom).toBe(2);
        await page.waitForFunction(dpr => window.devicePixelRatio === dpr, 2 * normal.dpr);
        const enlarged = await dimensions();
        expect(Math.abs(enlarged.width * 2 - normal.width)).toBeLessThanOrEqual(2);
        expect(enlarged.scrollWidth).toBe(enlarged.width);
        expect(enlarged.pinch).toBe(1);
        // One pixel each side of the comfortable threshold, read again at this zoom.
        const zoomedThreshold = await page.evaluate(panelThreshold);
        expect(zoomedThreshold, "the viewer measures its panel footprint").toBeGreaterThan(0);
        await page.evaluate(setPlanFrameWidth, zoomedThreshold! + 1);
        await page.getByRole("button", { name: new RegExp("^Réseau EF · " + pipe) }).press("Enter");
        const zoomedPosts = page.getByRole("button", { name: "Postes affichés", exact: true });
        const zoomedInspector = page.getByRole("button", { name: "Replier l’inspecteur", exact: true });
        await zoomedPosts.click();
        const widePanels = await page.evaluate(panelLayout);
        expect(widePanels.frame?.width).toBe(zoomedThreshold! + 1);
        expect(widePanels.gap, "both panels open side by side without overlapping").toBeGreaterThanOrEqual(0);
        await zoomedInspector.focus();
        await page.evaluate(setPlanFrameWidth, zoomedThreshold! - 1);
        await page.locator("#atelier-postes").waitFor({ state: "hidden" });
        const narrowPanels = await page.evaluate(panelLayout);
        expect(narrowPanels.frame?.width).toBe(zoomedThreshold! - 1);
        expect(narrowPanels.posts).toBeNull();
        expect(narrowPanels.inspector).toBeTruthy();
        expect(narrowPanels.focused).toBe("Replier l’inspecteur");
        expect(narrowPanels.selected).toBe(widePanels.selected);
        await zoomedInspector.click();
        await page.evaluate(setPlanFrameWidth, null);
        await page.getByRole("button", { name: "Zoom avant", exact: true }).click();
        await page.getByRole("button", { name: "125 % · Rétablir le zoom à 100 %", exact: true }).waitFor();
        const destination = join(".e2e/army/critical/artifacts", "atelier-zoom-navigateur-200.png");
        const cdp = await context.newCDPSession(page);
        const viewport = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
        const png = Buffer.from(viewport.data, "base64");
        const image = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
        expect(Math.abs(image.width - enlarged.width * enlarged.dpr)).toBeLessThanOrEqual(2);
        expect(Math.abs(image.height - enlarged.height * enlarged.dpr)).toBeLessThanOrEqual(2);
        await writeFile(destination, png);
        await recordEvidence(army, "ATELIER01-zoom-navigateur", { zoom, normal, enlarged, zoomedThreshold, widePanels, narrowPanels, planZoom: 1.25, image, destination });
      } finally {
        await context.close();
      }
    } finally {
      await rm(zoomProfile, { recursive: true, force: true });
    }

    await openPosts.click();
    await fullscreen.click();
    const exitFullscreen = screen.getByRole("button", "Quitter le plein écran", { exact: true });
    await expect(exitFullscreen).toBeVisible();
    await posts.getByRole("button", insulation, { exact: true }).click();
    const activePost = posts.getByRole("row", new RegExp(insulation));
    await expect(activePost).toHaveAttribute("aria-current", "true");
    await expect(activePost.getByRole("cell", "9 m", { exact: true })).toBeVisible();
    await expect.poll(() => browser.evaluate(() => {
      const params = new URLSearchParams(location.search);
      return { post: params.get("ligne"), sheet: params.get("feuille") };
    })).toEqual({ post: affaire.items[insulation], sheet: String(PIPE_SHEET.page) });
    const sheetMarker = ui.locator(`[aria-label="${PIPE_SHEET.name} · page ${PIPE_SHEET.page}"]`);
    await expect(sheetMarker).toBeVisible();
    await expect(sheetMarker).toContainText(`p. ${PIPE_SHEET.page}`);
    await waitFitted();
    await expect(ui.locator("[data-workshop-frame] canvas:not([hidden])").first()).toBeVisible();
    await expect(ui.locator(map + " g[data-focus]")).toHaveCount(0);
    await expect(exitFullscreen).toBeVisible();
    await expect(inspector).toBeHidden();
    await app.screenshot("atelier-changement-poste-plein-ecran");
    await exitFullscreen.click();
    await expectFocus("Plein écran");
    await posts.getByRole("button", pipe, { exact: true }).click();
    await closePosts.click();
    await fit.click();
    const start = async () => {
      await follow.click();
      await clickTrunk(ui);
      await expect(ui.locator(selected)).toHaveCount(1);
      await expect(inspector).toBeHidden();
    };
    await start();
    await panel.getByLabel(/^Motif/).fill("Tracé provisoire fictif");
    await browser.keyboard.press("Escape");
    await expect(panel.getByLabel(/^Motif/)).toHaveCount(0);
    await expect(ui.locator(selected)).toHaveCount(0);
    await expectFocus("Suivre cette conduite");
    await start();
    await app.screenshot("02-atelier-troncon");
    await panel.getByRole("button", /^Branche A\b/).click();
    await expect(ui.locator(selected)).toHaveCount(2);
    if (Math.round((await highlightedMetres(ui))!) === 6) {
      await panel.getByRole("button", "Annuler le dernier choix", { exact: true }).click();
      await panel.getByRole("button", /^Branche B\b/).click();
    }
    expect(await highlightedMetres(ui)).toBeCloseTo(7, 2);
    const drawnSegments = (attribute: string) => browser.evaluate(attr =>
      Array.from(document.querySelectorAll<SVGLineElement>(`[${attr}]`), line => ({
        id: line.getAttribute(attr), ends: [line.x1.baseVal.value, line.y1.baseVal.value, line.x2.baseVal.value, line.y2.baseVal.value],
      })), attribute);
    const chosen = await drawnSegments("data-pipe-trace-segment");
    const reason = "Axe EF retenu entre le départ et le raccord sud-est du té.";
    const tracePath = `/api/takeoff/jobs/${affaire.plans[0].jobId}/vector-pages/${sheet.pageId}/pipe-traces`;
    const traceRoute = { method: "POST" as const, url: `**${tracePath}` };
    let validation: Record<string, unknown> | undefined;
    await browser.route(traceRoute, async route => {
      validation = JSON.parse(route.request.postData ?? "null");
      await route.fallback();
    });
    await panel.getByLabel(/^Motif/).fill(reason);
    await panel.getByRole("button", "Valider le parcours", { exact: true }).click();
    const receipts = viewer.getByRole("region", "Parcours validés", { exact: true });
    await expect(receipts).toContainText(reason);
    await browser.unroute(traceRoute);
    expect(validation).toMatchObject({ reason });
    await browser.reload();
    await waitForHydration(browser);
    await ready();
    await expect(inspector).toBeHidden();
    await expect(posts).toBeHidden();
    await settings.click();
    await expect(receipts).toContainText("EF · 7 m");
    await expect(receipts).toContainText("Révision B · page 2");
    await expect(receipts).toContainText(reason);
    await expect(follow).toBeEnabled();
    await expect.poll(() => drawnSegments("data-validated-segment")).toEqual(chosen);
    await expect(viewer).toContainText("Réseau EF détecté · 9 m");

    await closeSettings.click();
    await openPosts.click();
    await expect(posts.getByRole("row")).toHaveCount(3);
    await expect(posts.getByRole("row", new RegExp(insulation))).toContainText("9 m");
    const typography = await browser.evaluate(async () => {
      await document.fonts.ready;
      const root = document.querySelector("[data-typography-workshop]")!;
      const samples = {
        caption: "aside p", table: "tbody td", body: "header p", action: "header button",
        panel: "aside h2", screen: "h1",
      };
      const sizes = Object.fromEntries(Object.entries(samples).map(([role, selector]) => {
        const element = root.querySelector(selector)!;
        const style = getComputedStyle(element);
        return [role, { px: parseFloat(style.fontSize), family: style.fontFamily, weight: style.fontWeight,
          lineHeight: style.lineHeight, numbers: style.fontVariantNumeric }];
      }));
      // The atelier's type scale, as its tokens resolve on its root: what each kind of text must use.
      const scale = Object.fromEntries(([["caption", "caption"], ["table", "table"], ["body", "body"], ["action", "action"],
        ["panel", "panel-title"], ["screen", "screen-title"], ["summary", "summary-title"]] as const).map(([role, token]) => {
        const probe = root.appendChild(document.createElement("span"));
        probe.style.fontSize = `var(--type-${token})`;
        const px = parseFloat(getComputedStyle(probe).fontSize);
        probe.remove();
        return [role, px];
      }));
      const visibleText = Array.from(root.querySelectorAll<HTMLElement>("*")).filter(el =>
        !el.closest("svg,canvas,option") && el.getClientRects().length > 0 &&
        Array.from(el.childNodes).some(node => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim())));
      const visibleSizes = [...new Set(visibleText.map(el => parseFloat(getComputedStyle(el).fontSize)))].sort((a,b) => a-b);
      const visibleFamilies = [...new Set(visibleText.map(el => getComputedStyle(el).fontFamily))];
      const actionSizes = [...new Set(Array.from(root.querySelectorAll("button")).filter(button =>
        button.getClientRects().length > 0 && Boolean(button.textContent?.trim())).map(button => parseFloat(getComputedStyle(button).fontSize)))];
      return { sizes, scale, visibleSizes, visibleFamilies, actionSizes,
        externalFonts: visibleText.filter(el => !getComputedStyle(el).fontFamily.toLowerCase().includes("geist")).map(el => el.tagName + "." + el.className),
        loadedFonts: Array.from(document.fonts).filter(face => face.status === "loaded").map(face => face.family) };
    });
    await recordEvidence(army, "ATELIER01-typographie", typography);
    // Each kind of text uses its step of the scale, the steps rise from caption to summary title, and nothing visible
    // in the atelier is drawn at a size outside the scale.
    const { scale } = typography;
    const roleSizes = Object.fromEntries(Object.entries(scale).filter(([role]) => role !== "summary"));
    expect(Object.fromEntries(Object.entries(typography.sizes).map(([role, sample]) => [role, sample.px]))).toEqual(roleSizes);
    expect(scale.caption).toBeLessThan(scale.table);
    expect(scale.table).toBeLessThan(scale.body);
    expect(scale.body).toBeLessThan(scale.panel);
    expect(scale.panel).toBeLessThan(scale.screen);
    expect(scale.screen).toBeLessThan(scale.summary);
    expect(typography.actionSizes).toEqual([scale.action]);
    expect(typography.visibleSizes).toEqual([scale.caption, scale.table, scale.body, scale.panel, scale.screen]);
    expect(typography.visibleFamilies.every(family => family.toLowerCase().includes("geist"))).toBe(true);
    expect(typography.loadedFonts.some(family => family.toLowerCase().includes("geist"))).toBe(true);
    expect(typography.sizes.table.numbers).toContain("tabular-nums");
    expect(Object.values(typography.sizes).every(sample => sample.family.toLowerCase().includes("geist"))).toBe(true);
    await closePosts.click();
    await expect(follow).toBeEnabled();
    await app.screenshot("atelier-1440-parcours-valide");
    await screen.getByRole("button", "Revenir à la revue de l’affaire", { exact: true }).click();
    await expect(lot).toHaveValue("Plomberie");
    await expect(filter).toHaveValue("review");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("tr")?.textContent ?? null)).toContain(pipe);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Atelier de métré");
    const after = await readOwnedLines(affaire.projectId);
    const versionsAfter = await readOwnedVersions(affaire.projectId);
    const transfers = await countOwnedReceipts(affaire.projectId);
    expect(after).toEqual(before);
    expect(versionsAfter).toEqual(versionsBefore);
    expect(transfers).toBe(0);
    await app.screenshot("04-retour");
    await recordEvidence(army, "ATELIER01-parcours", {
      durationSeconds: (performance.now() - startedAt) / 1000, plan: PIPE_SHEET, sheetSha256: affaire.plans[0].digest, section: "Plomberie",
      observedMetres: 6, validatedMetres: 7, reason, transfers, quoteBefore: before, quoteAfter: after,
      versionsBefore, versionsAfter,
      layouts, zoomed, dragged, beforeFullscreen, expanded, narrow, keyboardSteps,
    });
    await openWorkshop.click();
    await ready();
    await expect.poll(async () => (await planState()).feuille).toBe("2");
    await browser.back();
    await expect(lot).toHaveValue("Plomberie");
    await expect(filter).toHaveValue("review");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("tr")?.textContent ?? null)).toContain(pipe);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Atelier de métré");

    await querySql(`update public.tenant_memberships set role = 'viewer' where user_id = '${owner.userId}' and tenant_id = '${owner.tenantId}';`);
    await browser.reload();
    await waitForHydration(browser);
    await openWorkshop.click();
    await expect(viewer.getByRole("button", "Ajuster", { exact: true })).toBeVisible();
    await expect(follow).toBeDisabled();
    await clickTrunk(ui);
    await expect(inspector).toContainText("9 m");
    const response = await apiRequest<{ data: { pages: Array<{ pipe_trace_sheet: { can_validate: boolean } }> } }>(
      browser, "GET", `/api/takeoff/jobs/${affaire.plans[0].jobId}/vector-pages`);
    expect(response.status).toBe(200);
    expect(response.body.data.pages[0].pipe_trace_sheet.can_validate).toBe(false);
    const beforeDeniedTrace = await apiRequest(browser, "GET", tracePath);
    expect(beforeDeniedTrace.status).toBe(200);
    const denied = await apiRequest(browser, "POST", tracePath, { ...validation, intent: randomUUID() });
    expect(denied.status).toBe(403);
    expect(await apiRequest(browser, "GET", tracePath)).toEqual(beforeDeniedTrace);
    expect(await readOwnedLines(affaire.projectId)).toEqual(before);
    expect(await countOwnedReceipts(affaire.projectId)).toBe(0);
    await app.screenshot("atelier-1440-lecture-seule");
    await recordEvidence(army, "ATELIER01-permissions", { role: "viewer", vectorPagesStatus: response.status,
      canValidate: false, validationStatus: denied.status, proofsUnchanged: true, transfers: 0 });
  });

  nativeTest("ATELIER03 retrouve une feuille exploitable depuis une lecture indisponible et ajuste le plan en plein écran", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 120_000,
  }, async ({ ui: { app, army, browser, screen } }) => {
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ATRETATS" });
    const sheet = await pipeFixture();
    const missing = "Conduite secondaire · feuille sans lecture";
    const pipe = "Conduite principale EF";
    const affaire = await seedItemSendAffaire(owner, {
      name: "Dossier fictif · lectures de l’atelier",
      labels: [missing, pipe], unit: "m", dpgfLabels: [missing, pipe],
      referenceQuantities: { [missing]: 4, [pipe]: 7 },
      plans: [
        { name: PIPE_SHEET.name, pdf: sheet.pdf, revision: PIPE_SHEET.revision, measures: { [pipe]: { quantity: 6, page: 2 } },
          vectorSurfaces: sheet.vectors.map(vector => ({ ...vector, itemLabel: pipe })) },
        { name: "P-202-indice-C.pdf", pdf: await fictionalSendPlanPdf("P-202"), revision: "C", measures: { [missing]: { quantity: 3, page: 7 } } },
      ],
    });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: affaire.planSetId, projectId: affaire.projectId });
    const missingJob = affaire.plans.find(plan => plan.name === "P-202-indice-C.pdf")!.jobId;
    const missingRoute = `**/api/takeoff/jobs/${missingJob}/vector-pages`;
    await browser.setViewport({ width: 1440, height: 960 });
    await app.open(`/dashboard/affaires/${affaire.projectId}/takeoff`);
    await waitForHydration(browser);
    await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
    await expect(browser).toHaveURL(/revue=affaire/);
    const pins = screen.getByRole("button", "Postes affichés", { exact: true });
    const posts = screen.getByRole("table", "Postes affichés dans l’atelier", { exact: true });
    const reading = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    const fullscreen = screen.getByRole("button", "Plein écran", { exact: true });
    const exit = screen.getByRole("button", "Quitter le plein écran", { exact: true });
    const expectFullscreenFocus = () => expect.poll(() =>
      browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).toBe("Plein écran");
    const fit = reading.getByRole("button", "Ajuster", { exact: true });
    const follow = reading.getByRole("button", "Suivre cette conduite", { exact: true });
    const open = (label: string) => screen.getByRole("row", new RegExp(label)).getByRole("button", "Atelier de métré", { exact: true });
    const choose = (label: string) => posts.getByRole("button", label, { exact: true }).click();
    const frameFit = () => browser.evaluate(() => {
      const frame = document.querySelector<HTMLElement>("[data-workshop-frame]")!;
      const svg = frame.querySelector<SVGSVGElement>('svg[aria-label="Géométrie mesurée"]')!;
      const [width, height] = [frame.clientWidth, frame.clientHeight];
      const { width: pageWidth, height: pageHeight } = svg.getBoundingClientRect();
      return { fullscreen: Boolean(document.fullscreenElement), width, height, pageWidth, pageHeight,
        fitted: pageWidth <= width + 1 && pageHeight <= height + 1 && (Math.abs(width - pageWidth) <= 1 || Math.abs(height - pageHeight) <= 1) };
    });
    await open(pipe).click();
    await expect(follow).toBeEnabled();
    const windowed = await frameFit();
    await reading.getByRole("button", "Zoom arrière", { exact: true }).click();
    await fullscreen.click();
    await expect(exit).toBeVisible();
    const enlarged = await frameFit();
    expect(enlarged).toMatchObject({ fullscreen: true, fitted: false });
    await fit.click();
    await expect(reading.getByRole("button", "100 % · Rétablir le zoom à 100 %", { exact: true })).toBeVisible();
    const adjusted = await frameFit();
    await recordEvidence(army, "ATELIER03-ajuster", { windowed, enlarged, adjusted });
    expect(adjusted.width).toBeGreaterThanOrEqual(windowed.width);
    await expect(follow).toBeEnabled();
    await expect(reading.getByLabel("Rendu du plan", { exact: true })).toBeHidden();
    await app.screenshot("atelier-plein-ecran-ajuste");
    await browser.keyboard.press("Escape");
    await expectFullscreenFocus();
    await expect.poll(frameFit).toMatchObject({ fullscreen: false, fitted: true });
    await screen.getByRole("button", "Revenir à la revue de l’affaire", { exact: true }).click();

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await browser.route(missingRoute, async route => { await held; await route.fallback(); });
    try {
      await open(missing).click();
      await expect(screen.getByText("Lecture vectorielle…", { exact: true })).toBeVisible();
      await pins.click();
      await expect(posts.getByRole("button", pipe, { exact: true })).toBeVisible();
      await fullscreen.click();
      await expect(exit).toBeVisible();
      await choose(pipe);
      await expect(follow).toBeEnabled();
      await expect.poll(frameFit).toMatchObject({ fullscreen: true, fitted: true });
    } finally {
      release();
    }
    await choose(missing);
    const source = screen.getByRole("region", "PDF source de la preuve", { exact: true });
    await expect(source.getByRole("img", "P-202-indice-C.pdf, page 7", { exact: true })).toBeVisible();
    await expect(source.getByRole("status").filter({ hasText: "Aucune lecture vectorielle sur cette page." })).toBeVisible();
    expect(await browser.evaluate(() => {
      const message = document.querySelector<HTMLElement>('[aria-label="PDF source de la preuve"] > [role=status]')!;
      const bounds = message.getBoundingClientRect();
      return message.contains(document.elementFromPoint(bounds.right - 2, bounds.top + bounds.height / 2));
    })).toBe(true);
    await expect(posts.getByRole("row", new RegExp(missing))).toContainText("3 m");
    await expect(follow).toHaveCount(0);
    await source.getByRole("button", "Ajuster", { exact: true }).click();
    await expect(source.getByLabel("Rendu du plan", { exact: true })).toBeHidden();
    await expect.poll(() => browser.evaluate(pdfFrameLayout)).toMatchObject({ fitted: true, visible: true });
    await app.screenshot("atelier-plein-ecran-feuille-absente");
    await choose(pipe);
    await expect(follow).toBeEnabled();
    await expect.poll(frameFit).toMatchObject({ fullscreen: true, fitted: true });
    await expect(exit).toBeVisible();
    await browser.keyboard.press("Escape");
    await expectFullscreenFocus();
    await browser.unroute(missingRoute);
    await browser.route(missingRoute, route => route.fulfill({ status: 503, json: { error: "Indisponibilité fictive" } }));
    await choose(missing);
    await expect(source.getByText(/La lecture vectorielle n’a pas pu être chargée/)).toBeVisible();
    await expect(source.getByRole("img", "P-202-indice-C.pdf, page 7", { exact: true })).toBeVisible();
    await expect(follow).toHaveCount(0);
    await choose(pipe);
    await expect(follow).toBeEnabled();
    await reading.getByRole("button", "Zoom arrière", { exact: true }).click();
    await fullscreen.click();
    await expect(exit).toBeVisible();
    await fit.click();
    await expect.poll(frameFit).toMatchObject({ fullscreen: true, fitted: true });
    expect(adjusted).toMatchObject({ fullscreen: true, fitted: true });
    expect(await readOwnedLines(affaire.projectId)).toEqual([]);
    expect(await countOwnedReceipts(affaire.projectId)).toBe(0);
    await recordEvidence(army, "ATELIER03-lectures", { missingPage: 7, usablePage: 2, upstreamFailure: 503, windowed, enlarged, adjusted, transfers: 0 });
  });
  nativeTest("ATELIER02 retrouve la page scellée sans vecteur et signale une copie remplacée", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 180_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ATLPDF" });
    const name = "P-202-indice-B.pdf";
    const label = "Conduite sans lecture vectorielle";
    const collars = "Colliers de fixation";
    const makePlan = async (replaced: boolean) => {
      const pdf = await PDFDocument.create();
      const cover = pdf.addPage([600, 400]);
      cover.drawText("P-202 / garde", { x: 40, y: 360 });
      cover.drawRectangle({ x: 100, y: 100, width: 400, height: 200, color: rgb(0, 0.6, 0) });
      const sheet = pdf.addPage([600, 400]);
      sheet.drawText(replaced ? "P-202 / indice C" : "P-202 / indice B", { x: 40, y: 360 });
      sheet.drawRectangle({ x: 100, y: 100, width: 400, height: 200, color: replaced ? rgb(1, 0, 0) : rgb(0, 0, 1) });
      return Buffer.from(await pdf.save());
    };
    const affaire = await seedItemSendAffaire(owner, {
      name: "Affaire témoin du PDF source", labels: [label, collars], unit: "m", itemUnits: { [collars]: "u" },
      dpgfLabels: [label, collars], referenceQuantities: { [label]: 7, [collars]: 12 },
      sectionPaths: { [label]: ["Plomberie"], [collars]: ["Supports"] },
      plans: [{ name, revision: "B", pdf: await makePlan(false), measures: { [label]: { quantity: 6, page: 2 } } }],
    });
    const quote = await seedRetainDestination(affaire.projectId, affaire.items[collars], owner.tenantId, owner.userId, 12, { label: collars });
    ownEstimate(army, { projectId: affaire.projectId, versionId: quote.version });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: affaire.planSetId, projectId: affaire.projectId });
    const before = await readOwnedLines(affaire.projectId);
    const versionsBefore = await readOwnedVersions(affaire.projectId);
    expect(before.find(line => line.id === quote.line)).toMatchObject({ title: collars, quantity: 12 });
    await browser.setViewport({ width: 1440, height: 960 });
    await app.open(`/dashboard/affaires/${affaire.projectId}/takeoff`);
    await waitForHydration(browser);
    await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
    await expect(browser).toHaveURL(/revue=affaire/);
    const lot = screen.getByLabel("Lot", { exact: true });
    const filter = screen.getByLabel("Quantités", { exact: true });
    await lot.selectOption({ label: "Plomberie" });
    await filter.selectOption({ value: "review" });
    const open = screen.getByRole("row", new RegExp(label)).getByRole("button", "Atelier de métré", { exact: true });
    await open.click();
    const source = screen.getByRole("region", "PDF source de la preuve", { exact: true });
    const back = screen.getByRole("button", "Revenir à la revue de l’affaire", { exact: true });
    const verifyReturn = async () => {
      await back.click();
      await expect(lot).toHaveValue("Plomberie");
      await expect(filter).toHaveValue("review");
      await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("tr")?.textContent ?? null)).toContain(label);
      await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Atelier de métré");
    };
    const centrePixel = () => browser.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('[aria-label="Plan du poste"] canvas[role="img"]');
      const ctx = c?.getContext("2d");
      return c?.width && c.height && ctx ? Array.from(ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data) : null;
    });
    const vectorPages = await apiRequest<{ data?: { pages: unknown[] } }>(browser, "GET", `/api/takeoff/jobs/${affaire.plans[0].jobId}/vector-pages`);
    expect(vectorPages.status).toBe(200);
    expect(vectorPages.body.data?.pages).toEqual([]);
    await expect(screen.getByLabel(`${name} · page 2`, { exact: true })).toBeVisible();
    await expect(source.getByRole("img", name + ", page 2", { exact: true })).toBeVisible();
    await expect.poll(centrePixel).toEqual([0, 0, 255, 255]);
    await browser.reload();
    await expect.poll(centrePixel).toEqual([0, 0, 255, 255]);
    await app.screenshot("atelier02-pdf-source-page-2");
    const bookmark = await browser.evaluate(() => location.href);
    const fullscreen = screen.getByRole("button", "Plein écran", { exact: true });
    await browser.setViewport({ width: 820, height: 1180 });
    await fullscreen.click();
    await expect(screen.getByRole("button", "Quitter le plein écran", { exact: true })).toBeVisible();
    await source.getByRole("button", "Ajuster", { exact: true }).click();
    await expect(source.getByLabel("Rendu du plan", { exact: true })).toBeHidden();
    await expect.poll(centrePixel).toEqual([0, 0, 255, 255]);
    await expect.poll(() => browser.evaluate(pdfFrameLayout)).toMatchObject({ fitted: true, visible: true });
    const pdfFrame = await browser.evaluate(pdfFrameLayout);
    await app.screenshot("atelier02-pdf-source-820-plein-ecran");
    await browser.keyboard.press("Escape");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).toBe("Plein écran");
    await verifyReturn();

    // Replace only this proof's owned Storage object. The row still names a real, accessible PDF,
    // but its bytes now disagree with the digest sealed by the analysis.
    const storage = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } }).storage.from("plan-files");
    const path = [owner.tenantId, affaire.planSetId, affaire.plans[0].fileId, name].join("/");
    const replaced = await storage.update(path, await makePlan(true), { contentType: "application/pdf" });
    if (replaced.error) throw replaced.error;
    await open.click();
    await expect(source).toContainText("Impossible d’ouvrir la copie d’origine de cette analyse.");
    expect(await centrePixel()).not.toEqual([255, 0, 0, 255]);
    await app.screenshot("atelier02-copie-indisponible");
    await verifyReturn();
    for (const [parameter, value, message] of [
      ["feuille", "1", "La réponse ne désigne pas cette page."],
      ["lecture", affaire.projectId, "Aucune réponse de cette analyse pour ce poste."],
    ]) {
      const stale = new URL(bookmark);
      stale.searchParams.set(parameter, value);
      await app.open(stale.pathname + stale.search);
      await expect(screen.getByText(new RegExp(message))).toBeVisible();
      await expect(source).toHaveCount(0);
    }
    expect(await readOwnedLines(affaire.projectId)).toEqual(before);
    const versionsAfter = await readOwnedVersions(affaire.projectId);
    expect(versionsAfter).toEqual(versionsBefore);
    expect(await countOwnedReceipts(affaire.projectId)).toBe(0);
    await recordEvidence(army, "ATELIER02-pdf-scelle", {
      plan: { name, revision: "B", page: 2, sha256: affaire.plans[0].digest },
      marker: [0, 0, 255, 255], pdfFrame, vectorPages: [], rejectionOfReplacement: true,
      restoredFilter: { lot: "Plomberie", quantities: "review", row: label },
      quoteBefore: before, quoteAfter: await readOwnedLines(affaire.projectId), versionsBefore, versionsAfter,
      transfers: 0,
    });
  });

});
