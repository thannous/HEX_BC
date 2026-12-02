import { createClient } from "@supabase/supabase-js";
import { PDFDocument, rgb } from "pdf-lib";
import { ownEstimate, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, nativeTest } from "./native-ui";
import { countOwnedReceipts, readOwnedLines, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";
import { clickTrunk, highlightedMetres, map, selected, pipeFixture, PIPE_SHEET } from "./pipe-trace-fixture";

import { expect } from "e2e";

describe("De la revue de l’affaire à la preuve du métré", () => {
  nativeTest("ATELIER01 arbitre la conduite sur sa feuille et revient au lot sans modifier le devis", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 180_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ATELIER" });
    const sheet = await pipeFixture();
    await browser.setViewport({ width: 1440, height: 960 });
    const pipe = "Conduite d’eau froide";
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
    expect(before.find(line => line.id === quote.line)).toMatchObject({ quantity: 12, title: collars });
    const startedAt = performance.now();
    await app.open(`/dashboard/affaires/${affaire.projectId}/takeoff`);
    await waitForHydration(browser);
    await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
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
    const start = async () => {
      await follow.click();
      await clickTrunk(ui);
      await expect(ui.locator(selected)).toHaveCount(1);
    };
    const posts = screen.getByRole("table", "Postes affichés dans l’atelier", { exact: true });
    await posts.getByRole("button", insulation, { exact: true }).click();
    await expect(screen.getByText(new RegExp("Eau froide · " + insulation), { exact: false })).toBeVisible();
    await posts.getByRole("button", pipe, { exact: true }).click();
    await expect(viewer.getByLabel("Page lue")).toHaveValue(sheet.pageId);
    await expect(viewer.getByLabel("Page lue")).toBeDisabled();
    await expect(ui.locator(map + " g[data-focus]")).toHaveCount(1);
    await screen.getByRole("button", "Masquer les outils", { exact: true }).click();
    await expect(follow).toBeHidden();
    await screen.getByRole("button", "Afficher les outils", { exact: true }).click();
    await start();
    await browser.keyboard.press("Escape");
    await expect(ui.locator(selected)).toHaveCount(0);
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
    await panel.getByLabel(/^Motif/).fill(reason);
    await panel.getByRole("button", "Valider le parcours", { exact: true }).click();
    const receipts = viewer.getByRole("region", "Parcours validés", { exact: true });
    await expect(receipts).toContainText(reason);
    await browser.reload();
    await waitForHydration(browser);
    await expect(receipts).toContainText("EF · 7 m");
    await expect(receipts).toContainText("Révision B · page 2");
    await expect(receipts).toContainText(reason);
    await expect(follow).toBeEnabled();
    await expect.poll(() => drawnSegments("data-validated-segment")).toEqual(chosen);
    await expect(viewer).toContainText("Réseau EF détecté · 9 m");

    await expect(posts.getByRole("row")).toHaveCount(3);
    await expect(posts.getByRole("row", new RegExp(insulation))).toContainText("9 m");
    const typography = await browser.evaluate(async () => {
      await document.fonts.ready;
      const root = document.querySelector("[data-typography-workshop]")!;
      const samples = {
        caption: "nav", table: "tbody td", body: "header p", action: "header button",
        panel: "[data-workshop-tools] h2", screen: "h1",
      };
      const sizes = Object.fromEntries(Object.entries(samples).map(([role, selector]) => {
        const element = root.querySelector(selector)!;
        const style = getComputedStyle(element);
        return [role, { px: parseFloat(style.fontSize), family: style.fontFamily, weight: style.fontWeight,
          lineHeight: style.lineHeight, numbers: style.fontVariantNumeric }];
      }));
      const boxes = ["aside", "[data-workshop-plan]", "[data-workshop-tools]"].map(selector => {
        const { x, right, width } = root.querySelector(selector)!.getBoundingClientRect();
        return { x, right, width };
      });
      const summaryPx = parseFloat(getComputedStyle(document.documentElement).fontSize) *
        parseFloat(getComputedStyle(root).getPropertyValue("--type-summary-title"));
      const visibleText = Array.from(root.querySelectorAll<HTMLElement>("*")).filter(el =>
        !el.closest("svg,canvas,option") && el.getClientRects().length > 0 &&
        Array.from(el.childNodes).some(node => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim())));
      const visibleSizes = [...new Set(visibleText.map(el => parseFloat(getComputedStyle(el).fontSize)))].sort((a,b) => a-b);
      const visibleFamilies = [...new Set(visibleText.map(el => getComputedStyle(el).fontFamily))];
      const actionSizes = [...new Set(Array.from(root.querySelectorAll("button")).filter(button =>
        button.getClientRects().length > 0 && Boolean(button.textContent?.trim())).map(button => parseFloat(getComputedStyle(button).fontSize)))];
      return { sizes, boxes, summaryPx, visibleSizes, visibleFamilies, actionSizes,
        externalFonts: visibleText.filter(el => !getComputedStyle(el).fontFamily.toLowerCase().includes("geist")).map(el => el.tagName + "." + el.className),
        loadedFonts: Array.from(document.fonts).filter(face => face.status === "loaded").map(face => face.family) };
    });
    await recordEvidence(army, "ATELIER01-typographie", typography);
    expect(Object.fromEntries(Object.entries(typography.sizes).map(([role, sample]) => [role, sample.px])))
      .toEqual({ caption: 12, table: 13, body: 14, action: 14, panel: 18, screen: 22 });
    expect(typography.summaryPx).toBe(28);
    expect(typography.actionSizes).toEqual([14]);
    expect(typography.visibleSizes).toEqual([12, 13, 14, 18, 22]);
    expect(typography.visibleFamilies.every(family => family.toLowerCase().includes("geist"))).toBe(true);
    expect(typography.loadedFonts.some(family => family.toLowerCase().includes("geist"))).toBe(true);
    expect(typography.sizes.table.numbers).toContain("tabular-nums");
    expect(Object.values(typography.sizes).every(sample => sample.family.toLowerCase().includes("geist"))).toBe(true);
    const [left, planBox, right] = typography.boxes;
    expect(left.right).toBeLessThanOrEqual(planBox.x);
    expect(planBox.right).toBeLessThanOrEqual(right.x);
    expect(planBox.width).toBeGreaterThan(left.width + right.width);
    await app.screenshot("01-atelier-trois-zones");
    await screen.getByRole("button", "Masquer les postes", { exact: true }).click();
    await expect(posts).toBeHidden();
    await expect(follow).toBeEnabled();
    await app.screenshot("02-plan-et-preuve");
    await screen.getByRole("button", "Revenir à la revue de l’affaire", { exact: true }).click();
    await expect(lot).toHaveValue("Plomberie");
    await expect(filter).toHaveValue("review");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("tr")?.textContent ?? null)).toContain(pipe);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Atelier de métré");
    expect(await readOwnedLines(affaire.projectId)).toEqual(before);
    expect(await countOwnedReceipts(affaire.projectId)).toBe(0);
    await app.screenshot("04-retour");
    await recordEvidence(army, "ATELIER01-parcours", {
      durationSeconds: (performance.now() - startedAt) / 1000, plan: PIPE_SHEET, section: "Plomberie",
      observedMetres: 6, validatedMetres: 7, reason, unchangedQuoteQuantity: 12, unchangedQuoteUnit: "u", transfers: 0,
    });
    await openWorkshop.click();
    await expect(viewer.getByLabel("Page lue")).toHaveValue(sheet.pageId);
    await browser.back();
    await expect(lot).toHaveValue("Plomberie");
    await expect(filter).toHaveValue("review");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("tr")?.textContent ?? null)).toContain(pipe);
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? null)).toBe("Atelier de métré");
  });
  nativeTest("ATELIER02 retrouve la page scellée sans vecteur et signale une copie remplacée", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 180_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ATELIERPDF" });
    const name = "P-202-indice-B.pdf";
    const label = "Conduite sans lecture vectorielle";
    const collars = "Colliers de fixation";
    const makePlan = async (replaced: boolean) => {
      const pdf = await PDFDocument.create();
      pdf.addPage([600, 400]).drawText("Page de garde");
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
    expect(before.find(line => line.id === quote.line)).toMatchObject({ title: collars, quantity: 12 });
    await browser.setViewport({ width: 1440, height: 960 });
    await app.open(`/dashboard/affaires/${affaire.projectId}/takeoff`);
    await waitForHydration(browser);
    await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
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
      return c && ctx ? Array.from(ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data) : null;
    });
    await expect(source.getByRole("img", name + ", page 2", { exact: true })).toBeVisible();
    await expect.poll(centrePixel).toEqual([0, 0, 255, 255]);
    await browser.reload();
    await expect.poll(centrePixel).toEqual([0, 0, 255, 255]);
    await app.screenshot("atelier02-pdf-source-page-2");
    const bookmark = await browser.evaluate(() => location.href);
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
    expect(await countOwnedReceipts(affaire.projectId)).toBe(0);
  });

});
