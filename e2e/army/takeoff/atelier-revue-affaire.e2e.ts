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
import { readWidthThreshold } from "../stylesheet-threshold-support";
import { describe, nativeTest } from "./native-ui";
import { countOwnedReceipts, fictionalSendPlanPdf, readOwnedLines, readOwnedVersions, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";
import { clickTrunk, highlightedMetres, map, selected, pipeFixture, PIPE_SHEET } from "./pipe-trace-fixture";
import { openAffaireReview } from "./plan-sheet-actions";

import { expect } from "e2e";
import { chromium } from "playwright";

type ChromeTabs = {
  query(details: { active: boolean }): Promise<Array<{ id: number }>>;
  getZoom(id: number): Promise<number>;
  setZoom(id: number, zoom: number): Promise<void>;
};

// Size the workshop as a narrower window would: the frame's container queries and the panels' first state follow it.
function setWorkshopWidth(width: number | null) {
  const workshop = document.querySelector<HTMLElement>("[data-typography-workshop]")!;
  workshop.style.inlineSize = width === null ? "" : `${width}px`;
  workshop.style.flex = width === null ? "" : "none";
  return null;
}

// The plan lies on the whole canvas of the frame, under its floating parts, and is fitted where none of them covers it
// (the note excepted: it comes and goes over the plan). `columns`: the side panels stand beside the plan, not as sheets.
/** The focused geometry in the middle of the free area: what the post opened or chosen was brought to (plan-bring.ts). */
function focusBrought(selector: string) {
  const area = document.querySelector("[data-workshop-fit-area]")?.getBoundingClientRect();
  const focus = document.querySelector(`${selector} g[data-focus]`)?.getBoundingClientRect();
  if (!area?.width || !focus?.width) return false;
  return Math.abs(focus.left + focus.width / 2 - (area.left + area.width / 2)) < 4
    && Math.abs(focus.top + focus.height / 2 - (area.top + area.height / 2)) < 4;
}

function planOnCanvas() {
  const canvas = document.querySelector<HTMLElement>('[data-workspace] > [role="region"][aria-label="Plan"]')!.getBoundingClientRect();
  const frame = document.querySelector<HTMLElement>("[data-workshop-frame]")!.getBoundingClientRect();
  const fit = document.querySelector<HTMLElement>("[data-workshop-fit-area]")!.getBoundingClientRect();
  // What the slots lay out: a panel the frame keeps across its columns stands in a box of its own, which lays out as nothing.
  const slots = '[data-workspace-slot]:not([data-workspace-slot="notice"])';
  const parts = Array.from(document.querySelectorAll<HTMLElement>(`${slots} > :not([data-workspace-kept]), ${slots} > [data-workspace-kept] > *`))
    .filter(part => part.getClientRects().length > 0).map(part => part.getBoundingClientRect());
  const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  return {
    fillsCanvas: near(frame.left, canvas.left) && near(frame.right, canvas.right) && near(frame.top, canvas.top) && near(frame.bottom, canvas.bottom),
    clearOfPanels: fit.width > 0 && fit.height > 0 && !parts.some(part => overlaps(part, fit)),
    // The frame says whether its side slots are columns or bottom sheets (Workspace, data-workspace-narrow).
    columns: !document.querySelector("[data-workspace]")!.hasAttribute("data-workspace-narrow"),
  };
}

// Which panels are open, and whether the side panels are bottom sheets, at the workspace's width.
function panelStates() {
  const open = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-workspace-slot] h2 button"))
    .find(button => button.textContent?.trim() === name)?.getAttribute("aria-expanded") === "true";
  const workspace = document.querySelector("[data-workspace]")!;
  return {
    width: Math.round(workspace.getBoundingClientRect().width),
    // The frame says whether its side slots are bottom sheets (Workspace, data-workspace-narrow).
    sheets: workspace.hasAttribute("data-workspace-narrow"),
    posts: open("Postes par système"), networks: open("Réseaux"), settings: open("Réglages et preuves"), poste: open("Poste sélectionné"),
  };
}

function pdfFrameLayout() {
  const frame = document.querySelector('[aria-label="PDF source de la preuve"] [data-testid="poste-detail-plan"]');
  const canvas = frame?.querySelector<HTMLCanvasElement>("canvas[role=img]:not([hidden])");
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
      qualifiers: { [pipe]: { network: "Eau froide sanitaire" }, [insulation]: { network: "Eau froide sanitaire" } },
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
    const dossierHref = `/dashboard/affaires/${affaire.projectId}`;
    await ui.locator(`main a[href="${dossierHref}"]`).first().click();
    await expect(browser).toHaveURL(dossierHref);
    await waitForHydration(browser);
    await screen.getByRole("navigation", "Navigation de l'affaire", { exact: true }).getByRole("link", "Métrés", { exact: true }).click();
    await openAffaireReview(screen);
    await expect(browser).toHaveURL(/revue=affaire/);
    const lot = screen.getByLabel("Lot", { exact: true });
    const filter = screen.getByLabel("Quantités", { exact: true });
    await lot.selectOption({ label: "Plomberie" });
    await filter.selectOption({ value: "review" });
    const row = screen.getByRole("row", new RegExp(pipe));
    await expect(row).toContainText("7 m");
    await expect(row).toContainText("6 m");
    await expect(row).toContainText("Écart à arbitrer");
    // TI-854: each post's gap to the DPGF on its row, the witness 10 m planned and 9 m measured included.
    const pipeGap = "1 m de moins, soit -14,29 %";
    await expect(row.getByText(pipeGap, { exact: true })).toBeVisible();
    await expect(screen.getByRole("row", new RegExp(insulation)).getByText("1 m de moins, soit -10 %", { exact: true })).toBeVisible();
    await app.screenshot("01-revue");
    // On a tablet and on a phone the gap stays on the post's row.
    for (const [width, height] of [[820, 1180], [390, 844]] as const) {
      await browser.setViewport({ width, height });
      await expect(row.getByText(pipeGap, { exact: true })).toBeVisible();
      await app.screenshot(`01-revue-${width}`);
    }
    await browser.setViewport({ width: 1440, height: 960 });
    const openWorkshop = row.getByRole("button", "Vue du plan", { exact: true });
    await openWorkshop.click();
    const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    const follow = viewer.getByRole("button", "Suivre cette conduite", { exact: true });
    const panel = viewer.getByRole("region", "Suivi de conduite", { exact: true });
    const inspector = screen.getByRole("complementary", "Élément sélectionné", { exact: true });
    const posts = screen.getByRole("table", "Postes affichés dans l'atelier", { exact: true });
    // Each floating panel folds from the button of its heading, named as the panel.
    const postsToggle = viewer.getByRole("button", "Postes par système", { exact: true });
    const settings = viewer.getByRole("button", "Réglages et preuves", { exact: true });
    const posteToggle = viewer.getByRole("button", "Poste sélectionné", { exact: true });
    const setPanel = async (toggle: typeof postsToggle, open: boolean) => {
      if (await toggle.getAttribute("aria-expanded") !== String(open)) await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", String(open));
    };
    const select = viewer.getByRole("button", "Sélectionner", { exact: true });
    const pan = viewer.getByRole("button", "Panoramique", { exact: true });
    const geometry = viewer.getByRole("button", new RegExp("^Réseau EF - " + pipe));
    const fit = viewer.getByRole("button", "Ajuster", { exact: true });
    const closeInspector = viewer.getByRole("button", "Replier l'inspecteur", { exact: true });
    const fullscreen = screen.getByRole("button", "Plein écran", { exact: true });
    const expectFocus = async (label: string) => {
      await expect.poll(() => browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).toBe(label);
    };
    const focusTitle = () => browser.evaluate(() => {
      document.getElementById("titre-revue-atelier")!.focus();
      return null;
    });
    const tabToGeometry = async () => {
      const steps: string[] = [];
      for (let step = 0; step < 15; step++) {
        await browser.keyboard.press("Tab");
        const active = await browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? "");
        steps.push(active);
        if (active === "Réseau EF - " + pipe) break;
      }
      await expectFocus("Réseau EF - " + pipe);
      return steps;
    };
    const planState = () => browser.evaluate(() => {
      const frame = document.querySelector<HTMLElement>("[data-workshop-frame]")!;
      const svg = frame.querySelector<SVGSVGElement>("svg")!;
      const line = svg.querySelector<SVGLineElement>("g[data-focus] > line")!;
      const point = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM()!);
      const rect = frame.getBoundingClientRect();
      const page = svg.getBoundingClientRect();
      const round = (n: number) => Math.round(n * 100) / 100;
      const params = new URLSearchParams(location.search);
      return {
        poste: params.get("ligne"), lecture: params.get("lecture"), feuille: params.get("feuille"),
        lot: params.get("posteSection"), filtre: params.get("posteGap"),
        selected: svg.querySelector<SVGElement>("[data-workshop-selected]")?.dataset.workshopGeometry ?? null,
        width: round(rect.width), height: round(rect.height), top: round(rect.top), pageWidth: round(svg.width.baseVal.value),
        pageTop: round(page.top), pageBottom: round(page.bottom),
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
    // The post opened from the review is brought into view: its geometry in the middle of the free area.
    await expect.poll(() => browser.evaluate(focusBrought, map)).toBe(true);
    // The register starts on the plan with no previous figures. Comparing opens the original summary.
    await expect(posts).toBeVisible();
    await expect(posteToggle).toHaveAttribute("aria-expanded", "false");
    await expect(posts.getByText("DPGF", { exact: true })).toHaveCount(0);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.id ?? null)).toBe("titre-revue-atelier");
    await expect(posts.getByRole("button", /^Eau froide sanitaire/)).toHaveAttribute("aria-expanded", "true");
    await app.screenshot("atelier-registre-masque");
    await viewer.getByRole("button", "Comparer", { exact: true }).click();
    await expect(posteToggle).toHaveAttribute("aria-expanded", "true");
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    const postePanel = viewer.getByRole("region", "Poste sélectionné", { exact: true });
    await expect(postePanel).toContainText("À décider");
    // The figure's label is set in capitals by its style: read by its text, not as shown.
    await expect(postePanel.getByText("Mesuré sur plan", { exact: true })).toBeVisible();
    await expect(postePanel).toContainText("Prévu à la DPGF");
    // The review's gap, on the whole affaire; the sheet's own count apart, beside the variant never added to it.
    await expect(postePanel.getByText(pipeGap, { exact: true })).toBeVisible();
    await expect(postePanel).toContainText("Affaire entière");
    await expect(postePanel.getByText("6 m - à décider", { exact: true })).toBeVisible();
    await expect(postePanel).toContainText("Variante non retenue");
    await expect(postePanel.getByRole("link", "Ouvrir le poste de métré", { exact: true })).toBeVisible();
    await expect(screen.getByRole("group", "Résidence des Tilleuls · Dossier témoin - Métré", { exact: true })).toBeVisible();
    await expect(screen.getByRole("tablist", "Feuilles du poste", { exact: true })
      .getByRole("tab", `${PIPE_SHEET.name} - page ${PIPE_SHEET.page}`, { exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(inspector).toBeHidden();
    await expect(ui.locator(map + " g[data-focus]")).toHaveCount(1);
    await setPanel(posteToggle, false);
    const amounts = viewer.getByRole("button", "Afficher les quantités du registre", { exact: true });
    await amounts.click();
    await expect(amounts).toHaveAttribute("aria-pressed", "false");
    await focusTitle();
    const keyboardSteps = await tabToGeometry();
    // The workshop's own trail, at every width, holds its way back; from the title, the keyboard reaches the plan first.
    const trail = screen.getByRole("navigation", "Fil d'Ariane de l'Atelier", { exact: true });
    await expect(trail.getByRole("link", "Affaires", { exact: true })).toBeVisible();
    await expect(trail.getByRole("link", "Résidence des Tilleuls · Dossier témoin", { exact: true })).toBeVisible();
    const back = trail.getByRole("link", "Revenir à la revue de l'affaire", { exact: true });
    await expect(back).toHaveText("Revue");
    expect(keyboardSteps.every(step => /^(Réseau|Surface)/.test(step)), keyboardSteps.join(" | ")).toBe(true);
    await expect(inspector).toBeHidden();

    // « Ajuster » gives the whole sheet back: the layouts below are read on the fitted sheet.
    await fit.click();
    await browser.evaluate(() => {
      document.querySelector<HTMLElement>("[data-workshop-frame]")!.dataset.qualificationMount = "original";
      return null;
    });
    const dimensions = [[1440, 960], [820, 1180], [1024, 768], [2160, 1200], [390, 844], [320, 844]];
    // Fitted: the sheet fills the free area of the canvas on one side, and stays inside it on the other.
    const fitted = () => browser.evaluate(() => {
      const area = document.querySelector("[data-workshop-fit-area]")?.getBoundingClientRect();
      const page = document.querySelector<SVGSVGElement>("[data-workshop-frame] svg")?.getBoundingClientRect();
      if (!area?.width || !page) return false;
      return page.width <= area.width + 1 && page.height <= area.height + 1
        && (Math.abs(page.width - area.width) <= 1 || Math.abs(page.height - area.height) <= 1);
    });
    // Settled: two frames apart the free area and the sheet are where they were. A resize is followed in steps (the
    // frame turns its columns into sheets, then the plan measures what they leave), and a read between two of them
    // would take the previous width's fit for this one's.
    const settled = () => browser.evaluate(async () => {
      const read = () => JSON.stringify(["[data-workshop-fit-area]", "[data-workshop-frame] svg"].map((selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box ? [box.x, box.y, box.width, box.height] : null;
      }));
      const before = read();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return read() === before;
    });
    const waitFitted = async () => {
      await expect.poll(async () => await settled() && await fitted() && (await browser.evaluate(planOnCanvas)).clearOfPanels).toBe(true);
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

    // Before any panel is pressed (a press is the member's choice, and holds at every width): the panels' first state
    // follows the frame's widths, read from its stylesheet: the columns narrow from the first
    // and become bottom sheets under it; from the second they stand at full width, with only the register open.
    await resizeFitted(1440, 960);
    const compactColumns = { selector: "", declaration: ["inline-size", "var(--workspace-panel-width-start-compact)"] as [string, string] };
    const columnsFrom = await readWidthThreshold(browser, compactColumns, "min");
    const wideFrom = await readWidthThreshold(browser, compactColumns, "max") + 1;
    const expected = [
      { width: columnsFrom - 1, sheets: true, posts: false, networks: false, settings: false, poste: false },
      { width: columnsFrom, sheets: false, posts: true, networks: false, settings: false, poste: false },
      { width: wideFrom - 1, sheets: false, posts: true, networks: false, settings: false, poste: false },
      { width: wideFrom, sheets: false, posts: true, networks: false, settings: false, poste: false },
    ];
    const boundaries = [];
    for (const state of expected) {
      await browser.evaluate(setWorkshopWidth, state.width);
      await expect.poll(() => browser.evaluate(panelStates)).toEqual(state);
      boundaries.push({ ...state, canvas: await browser.evaluate(planOnCanvas) });
    }
    await browser.evaluate(setWorkshopWidth, null);
    await waitFitted();
    await recordEvidence(army, "ATELIER01-panneaux-seuil", { columnsFrom, wideFrom, boundaries });

    const layouts = [];
    for (const [width, height] of dimensions) {
      await resizeFitted(width, height);
      const shown = await planState();
      expect(shown.scrollWidth).toBe(width);
      // The plan lies on the whole canvas and is fitted where no panel covers it; the sheet starts in the upper half of
      // the screen and ends inside it.
      const canvas = await browser.evaluate(planOnCanvas);
      expect(canvas).toMatchObject({ fillsCanvas: true, clearOfPanels: true });
      expect(shown.pageTop).toBeLessThan(height / 2);
      expect(shown.pageBottom).toBeLessThanOrEqual(height + 1);
      expect(shown.feuille).toBe("2");
      expect(shown.mount).toBe("original");
      if (width === 320) {
        // The strip's fullscreen button keeps beside the sheet's tab, without covering it.
        expect(await browser.evaluate(() => {
          const tab = document.querySelector('[role="tab"][aria-label$=" - page 2"]')!.getBoundingClientRect();
          const button = document.querySelector('button[aria-label="Plein écran"]')!.getBoundingClientRect();
          return button.width > 0 && (button.left >= tab.right || button.top >= tab.bottom || button.bottom <= tab.top);
        })).toBe(true);
      }

      // Beside the plan, a panel that opens or folds leaves it where it is. Under the plan (sheets, under 64rem), the
      // fitted plan stays fitted in what the sheets leave free, and is back where it was once they are as they were:
      // the settings, then the posts one way and back.
      const planKept = async (sheetsAsShown: boolean) => {
        if (!canvas.columns && !sheetsAsShown) await waitFitted();
        else await expect.poll(planState).toEqual(shown);
      };
      await settings.click();
      await expect(settings).toHaveAttribute("aria-expanded", "true");
      await planKept(false);
      await settings.click();
      await expect(settings).toBeFocused();
      await expect(settings).toHaveAttribute("aria-expanded", "false");
      await planKept(true);
      const postsOpen = await postsToggle.getAttribute("aria-expanded") === "true";
      for (const open of [!postsOpen, postsOpen]) {
        await setPanel(postsToggle, open);
        await planKept(open === postsOpen);
      }

      // The midpoint of the real EF trunk must be a pointer target.
      await clickTrunk(ui);
      await expect(inspector).toContainText("Réseau EF");
      await expect(inspector).toContainText("9 m");
      await expect(inspector).toContainText(pipe);
      // The inspector is one more sheet under 64rem: the plan is fitted above it.
      await waitFitted();
      const picked = await planState();
      expect(picked.selected).toBeTruthy();
      expect(picked).toMatchObject({ poste: shown.poste, lecture: shown.lecture, feuille: shown.feuille,
        lot: shown.lot, filtre: shown.filtre, mount: shown.mount, viewport: shown.viewport });
      // Beside the plan, the inspector leaves the picked line in view; a sheet may lie over it.
      if (canvas.columns) {
        expect(await browser.evaluate(({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("[data-workshop-geometry]")?.getAttribute("data-workshop-geometry") ?? null,
        { x: picked.x, y: picked.y })).toBe(picked.selected);
      }
      await app.screenshot(`atelier-${width}-inspecteur`);
      if (width === 320) {
        const center = await browser.evaluate(() => {
          const bounds = document.querySelector("[data-workspace-slot] aside")!.getBoundingClientRect();
          return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        });
        await browser.mouse.move(center.x, center.y);
        await browser.mouse.wheel(0, 450);
        await expect.poll(() => browser.evaluate(() => {
          const aside = document.querySelector("[data-workspace-slot] aside")!;
          const length = Array.from(aside.querySelectorAll("dd")).find(value => value.textContent === "9 m")!;
          const parent = aside.getBoundingClientRect();
          const bounds = length.getBoundingClientRect();
          return bounds.top >= parent.top && bounds.bottom <= parent.bottom;
        })).toBe(true);
        await app.screenshot("atelier-320-inspecteur-mesures");
      }
      await browser.keyboard.press("Escape");
      await expect(inspector).toBeHidden();
      await expectFocus("Réseau EF - " + pipe);
      // Closing the inspector releases its column or sheet and restores the fitted plan exactly.
      await waitFitted();
      await expect.poll(planState).toEqual({ ...shown, selected: picked.selected });
      layouts.push({ shown, picked, canvas });
    }

    await resizeFitted(1440, 960);

    // The sheet's page is said in the plan's toolbar, fixed: no page to choose in « Réglages et preuves ».
    const planToolbar = viewer.getByRole("toolbar", "Zoom du plan", { exact: true });
    await expect(planToolbar).toContainText("Page 2 - page de la feuille");
    await expect(planToolbar.getByRole("button", "Page suivante", { exact: true })).toHaveCount(0);
    await settings.click();
    await expect(viewer.getByLabel("Page lue")).toHaveCount(0);
    await settings.click();
    await expect(settings).toBeFocused();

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
    await focusTitle();
    await tabToGeometry();
    await expect(inspector).toBeHidden();
    await app.screenshot("atelier-1440-focus-geometrie");
    await browser.keyboard.press("Enter");
    await expect(inspector).toBeVisible();
    await expect(closeInspector).toBeFocused();
    await browser.keyboard.press("Escape");
    await expectFocus("Réseau EF - " + pipe);
    await browser.keyboard.press("Space");
    await expect(inspector).toBeVisible();

    // Under 64rem the panels turn to sheets at the foot of the plan, folded until the member opens one; the picked
    // element and its inspector stay.
    // Opening the inspector reserves its column. Wait for the drawing to use
    // that space before taking the reference for the tablet round trip.
    await expect.poll(async () => await settled() && (await browser.evaluate(planOnCanvas)).clearOfPanels).toBe(true);
    const zoomedSelection = await planState();
    await expect(posts).toBeVisible();
    await browser.setViewport({ width: 390, height: 844 });
    await expect(postsToggle).toHaveAttribute("aria-expanded", "false");
    await expect(posts).toBeHidden();
    await expect(inspector).toBeVisible();
    await expect.poll(async () => await settled() && (await browser.evaluate(planOnCanvas)).clearOfPanels).toBe(true);
    const narrow = await planState();
    expect(narrow.selected).toBe(zoomedSelection.selected);
    expect(narrow.feuille).toBe("2");
    await app.screenshot("atelier-390-apres-reduction");
    await browser.setViewport({ width: 1440, height: 960 });
    await expect(posts).toBeVisible();
    await expect(inspector).toBeVisible();
    await expect.poll(planState).toEqual(zoomedSelection);
    const beforeFullscreen = await planState();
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
    // Escape folds the panel the focus is in and gives the focus to its heading; once nothing is open there, it closes
    // the inspector.
    await posts.getByRole("button", insulation, { exact: true }).focus();
    await browser.keyboard.press("Escape");
    await expect(postsToggle).toHaveAttribute("aria-expanded", "false");
    await expect(postsToggle).toBeFocused();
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
      await tapControl(touchPage.getByRole("row", { name: new RegExp(pipe) }).getByRole("button", { name: "Vue du plan" }));
      const touchInspector = touchPage.getByRole("complementary", { name: "Élément sélectionné" });
      await touchPage.getByRole("button", { name: "Suivre cette conduite" }).waitFor();
      // The post chosen is brought into view in one short motion: its middle is read once the sheet stands still.
      const point = await touchPage.locator(map + " g[data-focus] > line").first().evaluate(async line => {
        const axis = line as SVGLineElement;
        const middle = () => {
          const { x, y } = axis.getPointAtLength(axis.getTotalLength() / 2).matrixTransform(axis.getScreenCTM()!);
          return { x, y };
        };
        const moving = () => document.getAnimations().some((motion) => motion.playState === "running"
          && motion.effect?.getComputedTiming().iterations !== Infinity);
        let still = 0;
        let last = middle();
        while (still < 10) {
          await new Promise(requestAnimationFrame);
          const now = middle();
          still = !moving() && Math.abs(now.x - last.x) < 0.5 && Math.abs(now.y - last.y) < 0.5 ? still + 1 : 0;
          last = now;
        }
        const { x, y } = last;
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
      // Wait for the panel to settle before the trusted tap. Confirm the close
      // itself as well as the absence of a spurious selection after the pinch.
      await expect.poll(() => touchPage.evaluate(() => Array.from(document.querySelectorAll('[role="dialog"]'))
        .filter(node => node.getClientRects().length > 0).map(node => node.querySelector("h2")?.textContent))).toEqual([]);
      const closeTouchInspector = touchInspector.getByRole("button", { name: "Replier l'inspecteur" });
      if (androidCdp) await tapControl(closeTouchInspector);
      else await closeTouchInspector.tap({ timeout: 5000 });
      await touchInspector.waitFor({ state: "hidden", timeout: 5000 });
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
        await page.getByRole("row", { name: new RegExp(pipe) }).getByRole("button", { name: "Vue du plan" }).click();
        // The post opened is brought into view; « Ajuster » gives the whole sheet back before the browser zooms.
        await page.getByRole("button", { name: "Ajuster", exact: true }).click();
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
        // At this zoom the window is half as wide in CSS pixels: the frame lays its panels as sheets, folded, and the
        // plan fills the canvas clear of them.
        await expect.poll(() => page.evaluate(panelStates)).toMatchObject({ sheets: true, posts: false, poste: false });
        await expect.poll(() => page.evaluate(planOnCanvas)).toMatchObject({ fillsCanvas: true, clearOfPanels: true });
        const sheets = await page.evaluate(panelStates);
        await page.getByRole("button", { name: new RegExp("^Réseau EF - " + pipe) }).press("Enter");
        const zoomedInspector = page.getByRole("complementary", { name: "Élément sélectionné", exact: true });
        await zoomedInspector.waitFor();
        await page.getByRole("button", { name: "Replier l'inspecteur", exact: true }).click();
        await zoomedInspector.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Zoom avant", exact: true }).click();
        await page.getByRole("button", { name: "125 % - Rétablir le zoom à 100 %", exact: true }).waitFor();
        const destination = join(".e2e/army/critical/artifacts", "atelier-zoom-navigateur-200.png");
        const cdp = await context.newCDPSession(page);
        const viewport = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
        const png = Buffer.from(viewport.data, "base64");
        const image = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
        expect(Math.abs(image.width - enlarged.width * enlarged.dpr)).toBeLessThanOrEqual(2);
        expect(Math.abs(image.height - enlarged.height * enlarged.dpr)).toBeLessThanOrEqual(2);
        await writeFile(destination, png);
        await recordEvidence(army, "ATELIER01-zoom-navigateur", { zoom, normal, enlarged, sheets, planZoom: 1.25, image, destination });
      } finally {
        await context.close();
      }
    } finally {
      await rm(zoomProfile, { recursive: true, force: true });
    }

    await setPanel(postsToggle, true);
    await amounts.click();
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
    const sheetMarker = ui.locator(`[aria-label="${PIPE_SHEET.name} - page ${PIPE_SHEET.page}"]`);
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
    await setPanel(postsToggle, false);
    await fit.click();
    const start = async () => {
      await follow.click();
      await clickTrunk(ui);
      await expect(ui.locator(selected)).toHaveCount(1);
      await expect(inspector).toBeHidden();
    };
    await start();
    // While the trace goes, its settings stay open and the posts (whose links would leave the plan) folded: their
    // headings stay reachable, disabled, and Enter on them changes nothing.
    for (const [held, open] of [[settings, true], [postsToggle, false]] as const) {
      await expect(held).toHaveAttribute("aria-disabled", "true");
      await held.press("Enter");
      await expect(held).toBeFocused();
      await expect(held).toHaveAttribute("aria-expanded", String(open));
    }
    await expect(posts).toBeHidden();
    await panel.getByLabel(/^Motif/).fill("Tracé provisoire fictif");
    await browser.keyboard.press("Escape");
    await expect(panel.getByLabel(/^Motif/)).toHaveCount(0);
    await expect(ui.locator(selected)).toHaveCount(0);
    await expect(follow).toBeFocused();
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
    await ready();
    await expect(inspector).toBeHidden();
    // A reload is a new visit: the panels open again as the width has them.
    await expect(posts).toBeVisible();
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    await settings.click();
    await expect(receipts).toContainText("EF - 7 m");
    await expect(receipts).toContainText("Révision B - page 2");
    await expect(receipts).toContainText(reason);
    await expect(follow).toBeEnabled();
    // The visit brought the post into view; the trace is compared on the whole sheet, as it was chosen.
    await fit.click();
    await expect.poll(() => drawnSegments("data-validated-segment")).toEqual(chosen);
    await expect(viewer).toContainText("Réseau EF détecté - 9 m");

    await settings.click();
    await expect(posts.getByRole("rowheader", new RegExp(pipe))).toBeVisible();
    await expect(posts.getByRole("row")).toHaveCount(4); // column headings, system, two posts
    await viewer.getByRole("button", "Comparer", { exact: true }).click();
    await expect(posts.getByRole("row", new RegExp(insulation))).toContainText("9 m");
    const typography = await browser.evaluate(async () => {
      await document.fonts.ready;
      const root = document.querySelector("[data-typography-workshop]")!;
      // One sample of each kind of text of the atelier register, in the panels and the top row.
      const samples = {
        caption: "table caption", table: "tbody td[data-figure]", body: '[data-slot="definition-list"] dt',
        action: '[data-workspace-slot="top-end"] button', panel: "[data-workspace-panel] h2",
        screen: '[data-workspace-slot="top-end"] [role="group"] > div', summary: '[data-slot="key-figure"] span',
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
    // Each kind of text uses its step of the register's scale: meta under data under text; actions, panel titles and
    // the screen's name at the text's size; the post's figure above them. Nothing visible is drawn outside the scale.
    const { scale } = typography;
    expect(Object.fromEntries(Object.entries(typography.sizes).map(([role, sample]) => [role, sample.px]))).toEqual(scale);
    expect(scale.caption).toBeLessThan(scale.table);
    expect(scale.table).toBeLessThan(scale.body);
    expect([scale.action, scale.panel, scale.screen]).toEqual([scale.body, scale.body, scale.body]);
    expect(scale.summary).toBeGreaterThan(scale.body);
    expect(typography.actionSizes).toEqual([scale.action]);
    expect(typography.visibleSizes.filter(size => ![scale.caption, scale.table, scale.body, scale.summary, 18, 22].includes(size))).toEqual([]);
    expect(typography.visibleFamilies.every(family => /geist|lora/i.test(family))).toBe(true);
    expect(typography.loadedFonts.some(family => family.toLowerCase().includes("geist"))).toBe(true);
    expect(typography.sizes.table.numbers).toContain("tabular-nums");
    expect(Object.values(typography.sizes).every(sample => sample.family.toLowerCase().includes("geist"))).toBe(true);
    await setPanel(postsToggle, false);
    await expect(follow).toBeEnabled();
    await app.screenshot("atelier-1440-parcours-valide");
    await back.click();
    await expect(lot).toHaveValue("Plomberie");
    await expect(filter).toHaveValue("review");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("tr")?.textContent ?? null)).toContain(pipe);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Vue du plan");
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
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Vue du plan");

    await querySql(`update public.tenant_memberships set role = 'viewer' where user_id = '${owner.userId}' and tenant_id = '${owner.tenantId}';`);
    await browser.reload();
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
      name: "Dossier fictif · lectures de l'atelier",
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
    await openAffaireReview(screen);
    await expect(browser).toHaveURL(/revue=affaire/);
    const pins = screen.getByRole("button", "Postes par système", { exact: true });
    const posts = screen.getByRole("table", "Postes affichés dans l'atelier", { exact: true });
    const reading = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    const fullscreen = screen.getByRole("button", "Plein écran", { exact: true });
    const exit = screen.getByRole("button", "Quitter le plein écran", { exact: true });
    const expectFullscreenFocus = () => expect.poll(() =>
      browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).toBe("Plein écran");
    const fit = reading.getByRole("button", "Ajuster", { exact: true });
    const follow = reading.getByRole("button", "Suivre cette conduite", { exact: true });
    const open = (label: string) => screen.getByRole("row", new RegExp(label)).getByRole("button", "Vue du plan", { exact: true });
    const choose = (label: string) => posts.getByRole("button", label, { exact: true }).click();
    // Fitted: the sheet fills, on one side, the part of the canvas no floating panel covers, and stays inside it.
    const frameFit = () => browser.evaluate(() => {
      const area = document.querySelector<HTMLElement>("[data-workshop-fit-area]")!.getBoundingClientRect();
      const svg = document.querySelector<SVGSVGElement>('[data-workshop-frame] svg[aria-label="Géométrie mesurée"]')!;
      const [width, height] = [area.width, area.height];
      const { width: pageWidth, height: pageHeight } = svg.getBoundingClientRect();
      const focus = svg.querySelector("g[data-focus]")?.getBoundingClientRect();
      // Brought: the post chosen in the middle of the free area (plan-bring.ts).
      const brought = Boolean(focus?.width) && Math.abs(focus!.left + focus!.width / 2 - (area.left + width / 2)) < 4
        && Math.abs(focus!.top + focus!.height / 2 - (area.top + height / 2)) < 4;
      return { fullscreen: Boolean(document.fullscreenElement), width, height, pageWidth, pageHeight, brought,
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
    await expect(reading.getByRole("button", "100 % - Rétablir le zoom à 100 %", { exact: true })).toBeVisible();
    const adjusted = await frameFit();
    await recordEvidence(army, "ATELIER03-ajuster", { windowed, enlarged, adjusted });
    expect(adjusted.width).toBeGreaterThanOrEqual(windowed.width);
    await expect(follow).toBeEnabled();
    await expect(reading.getByLabel("Rendu du plan", { exact: true })).toBeHidden();
    await app.screenshot("atelier-plein-ecran-ajuste");
    await browser.keyboard.press("Escape");
    await expectFullscreenFocus();
    await expect.poll(frameFit).toMatchObject({ fullscreen: false, fitted: true });
    await screen.getByRole("link", "Revenir à la revue de l'affaire", { exact: true }).click();

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await browser.route(missingRoute, async route => { await held; await route.fallback(); });
    try {
      await open(missing).click();
      await expect(screen.getByText("Lecture vectorielle…", { exact: true })).toBeVisible();
      // The posts are open on a wide screen; the member may have folded them.
      if (await pins.getAttribute("aria-expanded") !== "true") await pins.click();
      await expect(posts.getByRole("button", pipe, { exact: true })).toBeVisible();
      await fullscreen.click();
      await expect(exit).toBeVisible();
      await choose(pipe);
      await expect(follow).toBeEnabled();
      await expect.poll(frameFit).toMatchObject({ fullscreen: true, brought: true });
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
    const quantities = reading.getByRole("button", "Afficher les quantités du registre", { exact: true });
    await expect(quantities).toHaveAttribute("aria-pressed", "false");
    await quantities.click();
    await expect(posts.getByRole("row", new RegExp(missing))).toContainText("3 m");
    await expect(follow).toHaveCount(0);
    await source.getByRole("button", "Ajuster", { exact: true }).click();
    await expect(source.getByLabel("Rendu du plan", { exact: true })).toBeHidden();
    await expect.poll(() => browser.evaluate(pdfFrameLayout)).toMatchObject({ fitted: true, visible: true });
    await app.screenshot("atelier-plein-ecran-feuille-absente");
    await choose(pipe);
    await expect(follow).toBeEnabled();
    await expect.poll(frameFit).toMatchObject({ fullscreen: true, brought: true });
    await expect(exit).toBeVisible();
    await browser.keyboard.press("Escape");
    await expectFullscreenFocus();
    await browser.unroute(missingRoute);
    await browser.route(missingRoute, route => route.fulfill({ status: 503, json: { error: "Indisponibilité fictive" } }));
    await choose(missing);
    await expect(source.getByText(/La lecture vectorielle n'a pas pu être chargée/)).toBeVisible();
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
    await openAffaireReview(screen);
    await expect(browser).toHaveURL(/revue=affaire/);
    const lot = screen.getByLabel("Lot", { exact: true });
    const filter = screen.getByLabel("Quantités", { exact: true });
    await lot.selectOption({ label: "Plomberie" });
    await filter.selectOption({ value: "review" });
    const open = screen.getByRole("row", new RegExp(label)).getByRole("button", "Vue du plan", { exact: true });
    await open.click();
    const source = screen.getByRole("region", "PDF source de la preuve", { exact: true });
    // The way back is in the trail: the shell's header from 64rem, the workshop's own line under it.
    const back = screen.getByRole("link", "Revenir à la revue de l'affaire", { exact: true });
    const verifyReturn = async () => {
      await back.click();
      await expect(lot).toHaveValue("Plomberie");
      await expect(filter).toHaveValue("review");
      await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("tr")?.textContent ?? null)).toContain(label);
      await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Vue du plan");
    };
    const centrePixel = () => browser.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('[aria-label="Plan du poste"] canvas[role="img"]:not([hidden])');
      const ctx = c?.getContext("2d");
      return c?.width && c.height && ctx ? Array.from(ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data) : null;
    });
    const vectorPages = await apiRequest<{ data?: { pages: unknown[] } }>(browser, "GET", `/api/takeoff/jobs/${affaire.plans[0].jobId}/vector-pages`);
    expect(vectorPages.status).toBe(200);
    expect(vectorPages.body.data?.pages).toEqual([]);
    await expect(screen.getByLabel(`${name} - page 2`, { exact: true })).toBeVisible();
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
    await expect(source).toContainText("Impossible d'ouvrir la copie d'origine de cette analyse.");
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

  nativeTest("ATELIER04 corrige la longueur du relevé sans quitter le plan ni compter sa variante", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 120_000,
  }, async ({ ui: { app, army, browser, screen } }) => {
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ATLONG" });
    const sheet = await pipeFixture();
    const pipe = "Conduite principale EF";
    const affaire = await seedItemSendAffaire(owner, {
      name: "Résidence des Tilleuls · Dossier témoin", labels: [pipe], unit: "m", dpgfLabels: [pipe],
      referenceQuantities: { [pipe]: 7.25 }, qualifiers: { [pipe]: { network: "Eau froide sanitaire" } },
      plans: [{ name: PIPE_SHEET.name, pdf: sheet.pdf, revision: PIPE_SHEET.revision,
        measures: { [pipe]: { quantity: 6, page: 2 } },
        vectorSurfaces: sheet.vectors.map(v => v.record.geometry.kind === "network" ? { ...v, itemLabel: pipe } : v) }],
    });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: affaire.planSetId, projectId: affaire.projectId });
    const before = await readOwnedLines(affaire.projectId);
    await browser.setViewport({ width: 1440, height: 960 });
    await app.open(`/dashboard/affaires/${affaire.projectId}/takeoff`);
    await openAffaireReview(screen);
    await screen.getByLabel("Quantités", { exact: true }).selectOption({ value: "review" });
    await expect(browser).toHaveURL(/posteGap=review/);
    await screen.getByRole("row", new RegExp(pipe)).getByRole("button", "Vue du plan", { exact: true }).click();
    const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    const panel = viewer.getByRole("region", "Poste sélectionné", { exact: true });
    await expect(viewer.getByRole("button", "Suivre cette conduite", { exact: true })).toBeEnabled();
    await viewer.getByRole("button", "Comparer", { exact: true }).click();
    const system = viewer.getByLabel("Système", { exact: true });
    await system.selectOption({ label: "Eau froide sanitaire" });
    const edit = panel.getByRole("button", "Corriger la longueur", { exact: true });
    await expect(edit).toHaveCount(1);
    await edit.click();
    const length = screen.getByLabel("Nouvelle longueur (m)", { exact: true });
    const save = screen.getByRole("button", "Enregistrer la correction", { exact: true });
    await expect(length).toHaveValue("6");
    await length.fill("8");
    await expect(save).toBeEnabled();
    await browser.keyboard.press("Escape");
    await expect(length).toBeHidden();
    await expect(panel).toContainText("6 m - à décider");
    await browser.setViewport({ width: 820, height: 1180 });
    await edit.click();
    await expect(length).toHaveValue("6");
    await length.fill("7,25");
    await expect(save).toBeEnabled();
    const settled = () => browser.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.allSettled(document.getAnimations().filter(motion => motion.effect?.getTiming().iterations === 1).map(m => m.finished));
      return true;
    });
    await settled();
    await app.screenshot("atelier-correction-tablette");
    await browser.setViewport({ width: 1440, height: 960 });
    await settled();
    await app.screenshot("atelier-correction");
    const framing = () => browser.evaluate(() => {
      const frame = document.querySelector("[data-workshop-frame] svg")!;
      return [location.search, frame.getAttribute("width"), frame.getAttribute("viewBox"),
        frame.querySelector("g[data-focus]")?.getAttribute("data-workshop-geometry") ?? null];
    });
    const initial = await framing();
    await save.click();
    await expect(screen.getByText("Longueur enregistrée. Le relevé reste à vérifier.", { exact: true })).toBeVisible();
    await expect(panel).toContainText("7,25 m - à décider");
    await expect(panel).toContainText("Feuille après correction");
    await expect(panel.getByText("Mesure initiale", { exact: true })).toBeVisible();
    await expect(panel).toContainText("Écart initial");
    await settled();
    await app.screenshot("atelier-longueur-enregistree");
    await expect(panel).toContainText("Variante non retenue");
    await expect(panel.getByRole("link", "Contrôler la contribution", { exact: true })).toBeVisible();
    expect(await framing()).toEqual(initial);
    await expect(system).toHaveValue("network:eau froide sanitaire");
    await expect(system.getByRole("option", "Eau froide sanitaire (0)", { exact: true })).toHaveCount(1);
    await edit.click();
    await expect(length).toHaveValue("7,25");
    await screen.getByRole("button", "Annuler", { exact: true }).click();
    expect(await readOwnedLines(affaire.projectId)).toEqual(before);
    await recordEvidence(army, "ATELIER04-longueur", { original: 6, corrected: 7.25, framing: initial });
  });

});
