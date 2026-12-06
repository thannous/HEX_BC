import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

import type { SurfaceDeductionReport } from "@/lib/takeoff/surface-deduction-contracts";
import type { RevisionPreview, RevisionVersion } from "@/lib/takeoff/contribution-revision-contracts";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import type { VectorItemRecord, VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

import { apiRequest, recordEvidence, resolveDownload } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { lockVersion, releaseVersion } from "../local/engine-v3-editor-support";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";
import { acceptOnPlan, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";

const W = 1190.55;
const H = 841.89;
const PT_PER_M = 20 * 72 / 25.4;
const planA = "P-101-rev-A.pdf";
const planB = "P-101-rev-B.pdf";
const text = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const json = (value: unknown) => text(JSON.stringify(value)) + "::jsonb";

async function fictionalSheet(revision: "A" | "B", calibrated = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 9; number += 1) {
    const page = pdf.addPage([W, H]);
    const rectangle = (x: number, y: number, width: number, height: number, borderColor = rgb(0, 0, 0)) =>
      page.drawRectangle({
        x: x * PT_PER_M, y: H - (y + height) * PT_PER_M, width: width * PT_PER_M, height: height * PT_PER_M,
        borderWidth: 0.75, borderColor,
      });
    if (number === 2 || number === 7) {
      rectangle(1, 1, 10, 10);
      rectangle(2, 2, 2, 2, rgb(0.65, 0.12, 0.12));
      // The uncalibrated sheet has two candidates at the witness point.
      if (!calibrated && revision === "B" && number === 7) rectangle(2, 2, 1.9, 2, rgb(0.35, 0.35, 0.35));
      rectangle(3, 3, 3, 1, rgb(0.65, 0.12, 0.12));
      const room = number === 7 ? "Sol fictif" : "Sol témoin";
      page.drawText(`${room} 100 m²`, { font, x: 7 * PT_PER_M, y: H - 5 * PT_PER_M, size: 12 });
    }
    if (calibrated && number === 7) {
      rectangle(13, 1, 5, 5);
      rectangle(14, 2, 2, 1, rgb(0.65, 0.12, 0.12));
      page.drawText("Sol voisin 25 m²", { font, x: 15 * PT_PER_M, y: H - 4.5 * PT_PER_M, size: 12 });
      for (const y of [5.5, 6]) page.drawLine({
        start: { x: 2 * PT_PER_M, y: H - y * PT_PER_M }, end: { x: 6 * PT_PER_M, y: H - y * PT_PER_M },
        thickness: 0.5, color: rgb(0.18, 0.25, 0.65),
      });
    }
    // Both floors and their deduction outlines are drawn at 1/50. The operator scopes the check to one floor.
    page.drawText("Echelle 1/50", { font, x: 950, y: 80, size: 10 });
    page.drawText("Format A3", { font, x: 950, y: 62, size: 10 });
    page.drawText(`Indice ${revision} · page ${number}`, { font, x: 950, y: 44, size: 10 });
  }
  return Buffer.from(await pdf.save());
}

function readFictionalSurfaces(name: string, pdf: Buffer, sourcePage: number, calibrated: boolean) {
  // Seed the completed read, using the worker's real vector extraction and persistence shapes.
  const child = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "--input-type=module", "--eval", `
    import { readFileSync } from "node:fs";
    import { extractVectorPage } from "./src/lib/takeoff/vectors/extraction.ts";
    import { locationFromFileName, vectorItemRecords, vectorPageRecord } from "./src/lib/takeoff/vectors/persistence.ts";
    import { readVectorPage } from "./src/lib/takeoff/vectors/pipeline.ts";
    const page = Number(process.argv[1]);
    const calibration = process.argv[3] === "true"
      ? { page, denominator: 50, source: "Calage de la feuille fictive", span_pt: 80 * 72 / 25.4, reference_m: 4 }
      : null;
    const source = readVectorPage(await extractVectorPage(readFileSync(0), page), { calibration });
    const location = locationFromFileName(process.argv[2]);
    console.log("ARMY_SURFACE " + JSON.stringify({
      reading: vectorPageRecord(source, location),
      records: vectorItemRecords(source, location).filter((item) => item.geometry.kind === "surface")
    }));
  `, "--", String(sourcePage), name, String(calibrated)], { input: pdf, encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH, NODE_ENV: "test" } });
  const result = child.stdout?.split("\n").find((line) => line.startsWith("ARMY_SURFACE "))?.slice("ARMY_SURFACE ".length);
  if (child.status !== 0 || !result) throw new Error(`Fixture vectorielle indisponible (${child.status}) : ${child.stderr}`);
  const { reading, records } = JSON.parse(result) as { reading: VectorPageRecord; records: VectorItemRecord[] };
  expect(reading.scale.denominator).toBe(50);
  if (calibrated) expect(reading.scale.calibration?.multiple_scales).toBe(false);
  return { reading, records };
}

function readVectorSurface(name: string, pdf: Buffer, sourcePage: number, itemLabel?: string) {
  const { reading, records } = readFictionalSurfaces(name, pdf, sourcePage, false);
  const record = records.find((item) => item.geometry.area_m2 === 100);
  if (!record) throw new Error("Aucun contour de 100 m² trouvé sur le plan témoin.");
  return { vectorId: randomUUID(), pageId: randomUUID(), page: sourcePage, itemLabel, reading, record };
}

async function publishVectorSurface(tenantId: string, plan: { fileId: string; jobId: string; name: string },
  pdf: Buffer, sourcePage: number) {
  const { reading, records } = readFictionalSurfaces(plan.name, pdf, sourcePage, true);
  const items = [100, 25].map((area) => {
    const record = records.find((item) => item.geometry.area_m2 === area);
    if (!record) throw new Error(`Fixture vectorielle sans surface de ${area} m² : ${records.map(r => r.geometry.area_m2)}`);
    return { id: randomUUID(), ...record };
  });
  const pageId = randomUUID();
  const job = text(plan.jobId);
  const file = text(plan.fileId);
  const name = text(plan.name);
  const tenant = text(tenantId);
  const page = text(pageId);
  await querySql(`begin;
    insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version)
      select ${page}, ${tenant}, ${job}, r.id, ${file}, ${name}, ${sourcePage}, ${json(reading)}, 1
      from public.takeoff_results r where r.job_id = ${job};
    ${items.map(({ id, item, geometry }) => `
      insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, quantity, unit, confidence, evidence,
        source_file_name, source_page, is_excluded, rules_stale, rule_results, rules_evaluated_at)
        select ${text(id)}, ${tenant}, ${job}, r.id, ${text(item.designation)}, ${item.quantity}, 'm2', ${item.confidence}, ${text(item.evidence ?? "")},
          ${name}, ${sourcePage}, false, false, '[]', now()
        from public.takeoff_results r where r.job_id = ${job};
      insert into public.takeoff_item_geometries(takeoff_item_id, tenant_id, job_id, vector_page_id, geometry, schema_version)
        values (${text(id)}, ${tenant}, ${job}, ${page}, ${json(geometry)}, 1);`).join("\n")}
    commit;`);
  return { itemId: items[0].id, neighbourId: items[1]?.id, pageId };
}

async function addZone({ browser, screen }: NativeUi, reason: string, x: number, y: number) {
  const map = screen.getByRole("region", "Sur la feuille", { exact: true });
  await map.getByRole("button", "Déduire une zone", { exact: true }).click();
  const svg = await browser.evaluate(() => {
    const area = document.querySelector('svg[aria-label="Géométrie mesurée"]')!.getBoundingClientRect();
    return { left: area.left, top: area.top, width: area.width };
  });
  const pixelsPerMetre = (svg.width / W) * PT_PER_M;
  await browser.mouse.move(svg.left + x * pixelsPerMetre, svg.top + y * pixelsPerMetre);
  await browser.mouse.down();
  await browser.mouse.up();
  await expect(screen.getByTestId("deduction-draft-outline")).toBeVisible();
  await map.getByLabel("Motif de la déduction").fill(reason);
  await map.getByRole("button", "Valider la déduction", { exact: true }).click();
  await expect(map.getByRole("button", new RegExp(reason))).toBeVisible();
}

describe("Déductions de surface sur le plan", () => {
  test("déduit 6 m² de 100 m², retrouve les contours en révision B et recalcule dans les deux ordres", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SURFACE" });
    const [pdfA, pdfB] = await Promise.all([fictionalSheet("A"), fictionalSheet("B")]);
    const label = "Sol fictif";
    const old = readVectorSurface(planA, pdfA, 7);
    const target = readVectorSurface(planB, pdfB, 7, label);
    const neighbor = readVectorSurface(planB, pdfB, 2);
    const seeded = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-SURFACES`, labels: [label], unit: "m2",
      dpgfLabels: [label], referenceQuantities: { [label]: 90 },
      plans: [
        { name: planA, revision: "A", pdf: pdfA, measures: {}, vectorSurfaces: [old] },
        { name: planB, revision: "B", pdf: pdfB, measures: { [label]: { quantity: 100, page: 7 } },
          vectorSurfaces: [neighbor, target] },
      ],
    });
    const [a, b] = seeded.plans;
    await querySql(`begin;
      update public.plan_files set file_hash = ${text(a.digest)} where id = ${text(a.fileId)};
      update public.plan_files set file_hash = ${text(b.digest)} where id = ${text(b.fileId)};
      update public.takeoff_preparations set revision = revision + 1,
        confirmed_snapshot = null, confirmed_at = null, confirmed_by = null,
        draft = jsonb_set(draft, '{plan_revision_decisions}', ${json([{
        left: { document_id: a.fileId, content_hash: a.digest },
        right: { document_id: b.fileId, content_hash: b.digest }, choice: "right",
      }])}) where project_id = ${text(seeded.projectId)};
      commit;`);
    const item = seeded.items[label];
    const quote = await seedRetainDestination(seeded.projectId, item, owner.tenantId, owner.userId, 90, { label, unit: "m2", pu: 5000, initialQuantity: 100, saleCoefficientFo: 1 });
    const heldPrice = () => querySql(`select quantity, line_total_ht_cents from public.estimate_items where id = ${text(quote.line)};`);
    const quoteHref = `/dashboard/estimates/${quote.version}/edit?focusItemId=${quote.line}`;
    const takeoffHref = `/dashboard/affaires/${seeded.projectId}/takeoff`;

    const review = (jobId: string) => `/dashboard/affaires/${seeded.projectId}/takeoff/${jobId}/review/targeted`;
    // The page, the surface and its deductions live in the workshop's « Réglages et preuves » panel: an address without
    // a surface arrives with it folded.
    const open = async (jobId: string) => {
      await app.open(review(jobId));
      await waitForHydration(browser);
      await screen.getByRole("button", "Réglages et preuves", { exact: true }).click();
    };
    // The page is chosen in the plan's toolbar, by its arrows; its text says the sheet's page number, « Page 7 · 2 / 2 pages lues ».
    const planToolbar = screen.getByRole("toolbar", "Zoom du plan", { exact: true });
    const showsPage = (sourcePage: number) => new RegExp(`Page ${sourcePage} ·`);
    async function turnTo(sourcePage: number) {
      for (const name of ["Page précédente", "Page suivante"]) {
        const arrow = planToolbar.getByRole("button", name, { exact: true });
        for (let step = 0; step < 8; step++) {
          if (showsPage(sourcePage).test((await planToolbar.textContent()) ?? "")) break;
          if ((await arrow.getAttribute("aria-disabled")) === "true") break;
          await arrow.click();
        }
      }
      await expect(planToolbar).toContainText(showsPage(sourcePage));
    }
    const surface = screen.getByLabel("Surface du poste");
    const map = screen.getByRole("region", "Sur la feuille", { exact: true });
    const reportButton = screen.getByRole("button", "Rapport des surfaces", { exact: true });
    const report = screen.getByRole("dialog", "Rapport des surfaces", { exact: true });
    const amounts = (inReport: boolean) => ui.locator(inReport
      ? '[role="dialog"] section[aria-label^="Surface « Sol fictif »"] dl dd'
      : 'section[aria-label="Sur la feuille"] dl dd');
    const expectAreas = async (gross: string, deduction: string, net: string, inReport = false) => {
      const values = amounts(inReport);
      await expect(values.nth(0)).toHaveText(`${gross} m²`);
      await expect(values.nth(1)).toHaveText(`${deduction} m²`);
      await expect(values.nth(2)).toHaveText(`${net} m²`);
    };
    const selected = ui.locator("svg path[data-zone][data-selected]");
    async function remove(reason: string) {
      await map.getByRole("button", new RegExp(reason)).click();
      await map.getByRole("button", "Retirer la zone", { exact: true }).click();
      await screen.getByRole("dialog", "Retirer cette déduction ?", { exact: true })
        .getByRole("button", "Retirer la déduction", { exact: true }).click();
      await expect(map.getByRole("button", new RegExp(reason))).toHaveCount(0);
    }
    await open(a.jobId);
    await surface.selectOption({ value: old.vectorId });
    await expect(map).toContainText("Révision A · page 7");
    await expect(map.getByRole("button", "Déduire une zone", { exact: true })).toHaveCount(0);

    await open(b.jobId);
    await turnTo(7);
    await surface.selectOption({ value: target.vectorId });
    await expect(map).toContainText("Révision B · page 7");
    await addZone(ui, "Trémie", 3.95, 2.5);
    await expectAreas("100", "4", "96");
    await addZone(ui, "Réservation", 5, 3.5);
    await expectAreas("100", "6", "94");

    await map.getByRole("button", /Réservation/).click();
    await map.getByRole("button", "Modifier la zone", { exact: true }).click();
    await map.getByLabel("Motif de la déduction").fill("Réservation technique");
    await map.getByRole("button", "Valider la déduction", { exact: true }).click();
    await expect(map.getByRole("button", /Réservation technique/)).toBeVisible();

    await open(b.jobId);
    await reportButton.click();
    await expectAreas("100", "6", "94", true);
    const reportFocus = () => browser.evaluate(() => {
      const popup = document.querySelector('[data-slot="dialog-content"]');
      return { workshop: Boolean(popup?.closest("[data-typography-workshop]")),
        inFullscreen: Boolean(document.fullscreenElement?.contains(popup)),
        focused: Boolean(popup?.contains(document.activeElement)) };
    });
    await expect.poll(reportFocus).toEqual({ workshop: false, inFullscreen: false, focused: true });
    await expect(report.getByRole("listitem").filter({ hasText: "Trémie" })).toContainText("4 m² dans la surface · 4 m² déduits");
    await expect(report.getByRole("listitem").filter({ hasText: "Réservation technique" })).toContainText("3 m² dans la surface · 2 m² déduits");
    await expect(report).toContainText("hors pertes d’achat");
    await expect.poll(() => browser.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog ? getComputedStyle(dialog).opacity : null;
    })).toBe("1");
    const reportScreenshot = await app.screenshot("metre-94-m2-rapport");
    await report.getByRole("link", "Voir « Réservation technique » sur le plan", { exact: true }).click();
    await expect(planToolbar).toContainText(showsPage(7));
    await expect(surface).toHaveValue(target.vectorId);
    await expect(map).toContainText("Révision B · page 7");
    await expect(selected).toBeVisible();
    const linkedReview = await browser.evaluate(() => window.location.pathname + window.location.search);
    const linkedParams = new URL(linkedReview, app.baseUrl!).searchParams;
    expect(linkedParams.get("zoneDeduite")).toBe(await selected.getAttribute("data-zone"));
    expect(linkedParams.get("surface")).toBe(target.vectorId);

    await app.open(takeoffHref);
    await waitForHydration(browser);
    await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
    await screen.getByRole("row", new RegExp(label)).getByRole("button", "Vue du plan", { exact: true }).click();
    const fullscreen = screen.getByRole("button", "Plein écran", { exact: true });
    const exitFullscreen = screen.getByRole("button", "Quitter le plein écran", { exact: true });
    await fullscreen.click();
    await expect(exitFullscreen).toBeVisible();
    await reportButton.click();
    const contextualReport = { workshop: true, inFullscreen: true, focused: true };
    await expect.poll(reportFocus).toEqual(contextualReport);
    await expect(report).toContainText("94 m²");
    const fullscreenReport = await app.screenshot("atelier-rapport-surfaces-plein-ecran");
    await browser.keyboard.press("Escape");
    await expect(report).toBeHidden();
    await expect(exitFullscreen).toBeVisible();
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent?.trim() ?? null)).toBe("Rapport des surfaces");
    await browser.keyboard.press("Escape");
    await expect(fullscreen).toBeVisible();
    await expect.poll(() => browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).toBe("Plein écran");
    await recordEvidence(army, "atelier-portail-rapport", { contextualReport, defaultPortal: true, netSquareMetres: 94, fullscreenReport });

    await app.open(linkedReview);
    await waitForHydration(browser);
    await expect(planToolbar).toContainText(showsPage(7));
    await expect(surface).toHaveValue(target.vectorId);
    await expect(map).toContainText("Révision B · page 7");
    await expect(selected).toBeVisible();
    await expectAreas("100", "6", "94");
    const savedNet = await querySql(`select surface_deductions ->> 'net_m2' from public.takeoff_item_geometries where takeoff_item_id = ${text(target.vectorId)};`);
    expect(savedNet.map(Number)).toEqual([94]);

    await map.getByRole("button", "Modifier la zone", { exact: true }).click();
    const draft = screen.getByTestId("deduction-draft-outline");
    const before = await draft.getAttribute("d");
    await expect(screen.getByRole("button", "Déplacer le sommet 1", { exact: true })).toBeVisible();
    const point = await browser.evaluate(() => {
      const box = document.querySelector('[aria-label="Déplacer le sommet 1"]')!.getBoundingClientRect();
      const pageWidth = document.querySelector('svg[aria-label="Géométrie mesurée"]')!.getBoundingClientRect().width;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, pageWidth };
    });
    await browser.mouse.move(point.x, point.y);
    await browser.mouse.down();
    await browser.mouse.move(point.x, point.y - (0.4 * PT_PER_M * point.pageWidth) / W);
    await browser.mouse.up();
    // If the handle never moved, this comparison and the saved net both fail.
    expect(await draft.getAttribute("d")).not.toBe(before);
    await map.getByRole("button", "Valider la déduction", { exact: true }).click();
    await expect(draft).toHaveCount(0);
    const corrected = (await amounts(false).nth(2).textContent())?.replace(/\s+/gu, " ").trim();
    expect(corrected).not.toBe("94 m²");
    await app.open(linkedReview);
    await waitForHydration(browser);
    await expect(amounts(false).nth(2)).toHaveText(corrected!);

    // Recreate the original reservation before running both removal orders from 94 m².
    await remove("Réservation technique");
    await screen.getByRole("button", "Ajuster", { exact: true }).click();
    await addZone(ui, "Réservation technique", 5, 3.5);
    await expectAreas("100", "6", "94");
    await remove("Réservation technique");
    await expectAreas("100", "4", "96");
    await remove("Trémie");
    await expectAreas("100", "0", "100");

    // Refit after coming from the report so these coordinates denote the original sheet again.
    await screen.getByRole("button", "Ajuster", { exact: true }).click();
    await addZone(ui, "Trémie", 3.95, 2.5);
    await addZone(ui, "Réservation", 5, 3.5);
    await expectAreas("100", "6", "94");
    await remove("Trémie");
    await expectAreas("100", "3", "97");
    await remove("Réservation");
    await expectAreas("100", "0", "100");

    const persisted = await querySql(`select quantity from public.takeoff_items where id = ${text(target.vectorId)};`);
    expect(persisted.map(Number)).toEqual([100]);

    await turnTo(2);
    await surface.selectOption({ value: neighbor.vectorId });
    await screen.getByRole("button", "Ajuster", { exact: true }).click();
    await addZone(ui, "Local témoin", 3.95, 2.5);
    await expectAreas("100", "4", "96");

    await app.open(quoteHref);
    await waitForHydration(browser);
    const started = Date.now();
    const quantity = screen.getByLabel(`Quantité pour ${label}`, { exact: true });
    await expect(quantity).toHaveValue("100");
    expect(await heldPrice()).toEqual(["100.000|500000"]);
    await screen.getByRole("button", `Plus d'actions pour ${label}`, { exact: true }).click();
    await screen.getByRole("menuitem", "Ouvrir le métré de cette ligne", { exact: true }).click();
    // The plan shown is named by its drawing (its page in the region « Plan du poste ») and by its tab.
    await expect(screen.getByRole("region", "Plan du poste", { exact: true }).getByRole("img", /^P-101-rev-B\.pdf, page \d+$/)).toBeVisible();
    await expect(screen.getByRole("tablist", "Plans du poste", { exact: true })).toContainText(planB);
    await screen.getByRole("link", "Déductions de surface", { exact: true }).click();
    await expect(surface).toHaveValue(target.vectorId);
    await expect(map).toContainText("Révision B · page 7");
    const nativeWebMcp = process.env.E2E_ARMY_NATIVE_WEBMCP === "1";
    if (nativeWebMcp) {
      await expect.poll(async () => (await browser.webmcp.tools()).map(({ name }) => name)).toContain("proposer_deduction_metre");
      expect(await browser.webmcp.callTool("lire_surface_metre")).toMatchObject({ surface: target.vectorId, feuille: target.pageId,
        plan: planB, revision: "B", page: 7, surface_brute_m2: 100, surface_nette_m2: 100 });
      const staged = await browser.webmcp.callTool("proposer_deduction_metre", {
        surface: target.vectorId, feuille: target.pageId, point_m: [2.5, 2.5], motif: "Ouverture",
      });
      expect(staged).toMatchObject({ surface: target.vectorId, feuille: target.pageId, surface_nette_proposee_m2: 96.2 });
      const outline = screen.getByTestId("deduction-draft-outline");
      await expect(outline).toBeVisible();
      const shape = await outline.getAttribute("d");
      const rightVertices = await browser.evaluate(() => {
        const handles = Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-label^="Déplacer le sommet "]'));
        const right = Math.max(...handles.map((handle) => Number.parseFloat(handle.style.left)));
        return handles.filter((handle) => Math.abs(Number.parseFloat(handle.style.left) - right) < 0.1)
          .map((handle) => handle.getAttribute("aria-label")!);
      });
      expect(rightVertices).toHaveLength(2);
      for (const handle of rightVertices) await screen.getByRole("button", handle, { exact: true }).press("Shift+ArrowRight");
      await expect.poll(() => outline.getAttribute("d")).not.toBe(shape);
      await map.getByLabel("Motif de la déduction").fill("Trémie");
      await expectAreas("100", "0", "100");
      await map.getByRole("button", "Valider la déduction", { exact: true }).click();
      await expect(map.getByRole("button", /Trémie/)).toBeVisible();
    } else await addZone(ui, "Trémie", 3.95, 2.5);
    await expectAreas("100", "4", "96");
    await addZone(ui, "Réservation technique", 5, 3.5);
    await expectAreas("100", "6", "94");
    const surfaceHref = await browser.evaluate(() => window.location.pathname + window.location.search);
    await app.open(surfaceHref);
    await waitForHydration(browser);
    await expectAreas("100", "6", "94");
    if (nativeWebMcp) {
      await expect.poll(async () => (await browser.webmcp.tools()).map(({ name }) => name)).toContain("lire_surface_metre");
    }
    const nativeReload = nativeWebMcp ? await browser.webmcp.callTool("lire_surface_metre") : null;
    if (nativeWebMcp) expect(nativeReload).toMatchObject({ surface: target.vectorId, feuille: target.pageId,
      plan: planB, revision: "B", page: 7, surface_brute_m2: 100, surface_nette_m2: 94 });
    const beforeReportCheck = Date.now();
    const linkMeasure = map.getByRole("button", "Reporter la surface nette au poste", { exact: true });
    await expect(linkMeasure).toBeVisible();
    const linkedTarget = new URL(surfaceHref, app.baseUrl!).searchParams;
    const currentDeductionRevision = await querySql(`select surface_deductions ->> 'revision' from public.takeoff_item_geometries where takeoff_item_id = ${text(target.vectorId)};`);
    const wrongContribution = await apiRequest(browser, "POST", `/api/takeoff/jobs/${b.jobId}/surface-deductions`, {
      action: "link_net", item_id: target.vectorId, page_id: target.pageId, answer_id: linkedTarget.get("reponse"),
      contribution_id: target.vectorId, revision: Number(currentDeductionRevision[0]),
    });
    expect(wrongContribution.status).toBe(409);
    expect(await querySql(`select quantity from public.takeoff_items where id = ${text(linkedTarget.get("contribution")!)};`)).toEqual(["100.000"]);
    await reportButton.click();
    await report.getByRole("link", "Voir « Local témoin » sur le plan", { exact: true }).click();
    await expect(surface).toHaveValue(neighbor.vectorId);
    await expect(map).toContainText("Révision B · page 2");
    await expect(map.getByRole("button", "Déduire une zone", { exact: true })).toBeVisible();
    await expect(linkMeasure).toHaveCount(0);
    await expect(screen.getByRole("link", "Revenir au poste", { exact: true })).toBeVisible();
    expect(await heldPrice()).toEqual(["100.000|500000"]);
    await app.open(surfaceHref);
    await waitForHydration(browser);
    await expectAreas("100", "6", "94");
    const reportGuardMs = Date.now() - beforeReportCheck;
    await map.getByRole("button", "Reporter la surface nette au poste", { exact: true }).click();
    await expect(map).toContainText("Surface nette reportée");
    expect(await heldPrice()).toEqual(["100.000|500000"]);

    const exclusionTestStarted = Date.now();
    const excludeContribution = (excluded: boolean) => querySql(`update public.takeoff_items set is_excluded = ${excluded},
      exclusion_reason = ${excluded ? text("Exclusion du cas témoin") : "null"}
      where id = (select o.takeoff_item_id from public.takeoff_item_answer_observations o
        join public.takeoff_item_answers a on a.id = o.answer_id and a.tenant_id = o.tenant_id
        where a.job_id = ${text(b.jobId)} and a.item_id = ${text(item)}
          and o.role = 'contribution' and o.page = 7);`);
    await excludeContribution(true);
    await remove("Trémie");
    await expectAreas("100", "3", "97");
    await excludeContribution(false);
    await screen.getByRole("link", "Revenir au poste", { exact: true }).click();
    await expect(screen.getByText(/La surface reportée est à revoir/).first()).toBeVisible();
    await expect(screen.getByRole("button", "Retenir cette mesure", { exact: true })).toHaveCount(0);
    expect(await heldPrice()).toEqual(["100.000|500000"]);
    await app.open(surfaceHref);
    await waitForHydration(browser);
    await screen.getByRole("button", "Ajuster", { exact: true }).click();
    await addZone(ui, "Trémie", 3.95, 2.5);
    await expectAreas("100", "6", "94");
    await map.getByRole("button", "Reporter la surface nette au poste", { exact: true }).click();
    await expect(map).toContainText("Surface nette reportée");
    const exclusionGuardMs = Date.now() - exclusionTestStarted;

    const switchRevision = (choice: "left" | "right") => querySql(`update public.takeoff_preparations set revision = revision + 1,
      confirmed_snapshot = null, confirmed_at = null, confirmed_by = null,
      draft = jsonb_set(draft, '{plan_revision_decisions,0,choice}', ${json(choice)}) where project_id = ${text(seeded.projectId)};`);
    const returnToPost = () => screen.getByRole("link", "Revenir au poste", { exact: true }).click();
    const retain = screen.getByRole("button", "Retenir cette mesure", { exact: true });
    const retention = screen.getByRole("dialog", "Retenir cette mesure", { exact: true });
    async function prepareAcknowledgement() {
      await returnToPost();
      await retain.click();
      await expect(retention).toContainText(/Quantité observée · 94 m[²2]/);
      await retention.getByRole("checkbox", /écart à la DPGF/).check();
    }
    const approve = () => retention.getByRole("button", "Retenir cette mesure", { exact: true }).click();
    const retainedQuantity = screen.getByText(/^Retenu sur ce plan · 94 m[²2]$/);
    const sending = screen.getByRole("dialog", `Envoyer le plan « ${planB} » au devis`, { exact: true });
    const send = sending.getByRole("button", /^Envoyer \d+ postes? dans /);
    async function prepareSending() {
      await app.open(takeoffHref);
      await waitForHydration(browser);
      await screen.getByRole("button", `Envoyer ce plan au devis : « ${planB} »`, { exact: true }).click();
      await sending.getByRole("radio", /^Retenir le métré/).check();
      await expect(sending.getByTestId(`item-send-line-${item}-dpgf`)).toContainText(/94 m[²2]/);
      const gap = sending.getByRole("checkbox", /vérifié le rapprochement/);
      if (await gap.count()) await gap.check();
      // The confirmation names the items and the estimate, no longer the plan: the dialog shows which plan is sent.
      await expect(sending.getByText(planB, { exact: true })).toBeVisible();
    }
    async function confirmRevisionB() {
      await switchRevision("right");
      await app.open(surfaceHref);
      await waitForHydration(browser);
      await map.getByRole("button", "Reporter la surface nette au poste", { exact: true }).click();
      await expect(map).toContainText("Surface nette reportée");
      await prepareAcknowledgement();
      await approve();
      await expect(retainedQuantity).toBeVisible();
    }

    await prepareAcknowledgement();
    const beforeRevisionTests = Date.now();
    // Change the selected revision after the operator has seen and checked the acknowledgement.
    await switchRevision("left");
    await approve();
    await expect(screen.getByText(/La surface reportée est à revoir/).first()).toBeVisible();
    expect(await heldPrice()).toEqual(["100.000|500000"]);
    await confirmRevisionB();
    await prepareSending();
    // Change the selected revision after the preview has enabled confirmation.
    await switchRevision("left");
    await send.click();
    await expect(sending.getByText(/Rouvrez l’aperçu puis confirmez de nouveau/).first()).toBeVisible();
    expect(await heldPrice()).toEqual(["100.000|500000"]);
    await confirmRevisionB();
    await prepareSending();
    const revisionGuardMs = Date.now() - beforeRevisionTests;
    await send.click();
    await expect(browser).toHaveURL(new RegExp(`/dashboard/estimates/${quote.version}/edit`));
    await app.open(quoteHref);
    await waitForHydration(browser);
    await expect(screen.getByLabel(`Quantité pour ${label}`, { exact: true })).toHaveValue("94");
    await expect(screen.getByText(/4[\s\u202f]+700,00/).first()).toBeVisible();
    expect(await heldPrice()).toEqual(["94.000|470000"]);
    const journeyMs = Date.now() - started;
    const priceScreenshot = await app.screenshot("metre-4700-euros-devis-recharge");

    await switchRevision("left");
    await open(b.jobId);
    await turnTo(7);
    await surface.selectOption({ value: target.vectorId });
    await expect(map).toContainText("Révision à revoir, bilan antérieur");
    await expect(map.getByRole("button", "Déduire une zone", { exact: true })).toHaveCount(0);
    await reportButton.click();
    await expect(report).toContainText("Révision à revoir, bilan antérieur");
    expect(await heldPrice()).toEqual(["94.000|470000"]);
    await recordEvidence(army, "surface-deductions", {
      nativeWebMcp, nativeReload, screenshots: [reportScreenshot, priceScreenshot], fixture: "Sol 10 m × 10 m · révision B p. 7", gross: 100, deducted: 6, net: 94,
      report: [{ reason: "Trémie", inside: 4, deducted: 4 }, { reason: "Réservation technique", inside: 3, deducted: 2 }],
      journeyMs, reportGuardMs, exclusionGuardMs, revisionGuardMs, totalHtCents: 470000, corrected, persistedNet: Number(savedNet[0]), linkedReview, removeReservationThenOpening: [96, 100], removeOpeningThenReservation: [97, 100], target,
    });

  });

  test(
    "PRIX-SOL-NET déduit le sol envoyé et conserve la déduction au prochain plan",
    {
      session: "army",
      tags: ["critical", "local"],
      timeout: 180_000,
    },
    async ({ ui }) => {
      const { app, army, browser, screen } = ui;
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PRIXNET" });
      const label = "Sol fictif",
        first = "Plancher-RDC.pdf",
        second = "Plancher-Etage.pdf";
      const pdf = await fictionalSheet("B"),
        target = readVectorSurface(first, pdf, 7, label);
      const seeded = await seedItemSendAffaire(owner, {
        name: army.runPrefix + "-Déduction",
        labels: [label],
        dpgfLabels: [label],
        unit: "m2",
        plans: [
          { name: first, pdf, measures: { [label]: { quantity: 100, page: 7 } }, vectorSurfaces: [target] },
          { name: second, measures: { [label]: { quantity: 7, page: 2 } } },
        ],
      });
      const [ground, upper] = seeded.plans,
        item = seeded.items[label];
      const quote = await seedRetainDestination(seeded.projectId, item, owner.tenantId, owner.userId, 0, {
        label,
        unit: "m2",
        pu: 5000,
        initialQuantity: 0,
        saleCoefficientFo: 1,
      });
      const [pair] = await querySql(
        `select answer_id,takeoff_item_id from public.takeoff_item_answer_observations where job_id=${text(ground.jobId)} and role='contribution';`,
      );
      const [answerId, sourceId] = pair.split("|");
      await app.open("/dashboard");
      const endpoint = `/api/takeoff/jobs/${ground.jobId}/surface-deductions`;
      const geometry = { item_id: target.vectorId, page_id: target.pageId };
      const saved = await apiRequest<{ data: { report: SurfaceDeductionReport } }>(browser, "POST", endpoint, {
        ...geometry,
        action: "save",
        intent: randomUUID(),
        revision: 0,
        zone: {
          id: randomUUID(),
          reason: "Trémie",
          outline: [
            [2, 2],
            [5, 2],
            [5, 4],
            [2, 4],
          ],
        },
      });
      expect(saved.body.data.report.net_m2).toBe(94);
      const bound = await apiRequest(browser, "POST", endpoint, {
        ...geometry,
        action: "link_net",
        revision: 1,
        answer_id: answerId,
        contribution_id: sourceId,
      });
      expect(bound.body).toMatchObject({ ok: true, data: { action: "linked" } });
      const takeoffHref = `/dashboard/affaires/${seeded.projectId}/takeoff`;
      const heldPrice = () =>
        querySql(`select quantity,line_total_ht_cents from public.estimate_items where id=${text(quote.line)};`);
      const sendPlan = async (name: string, after: number) => {
        await app.open(takeoffHref);
        await waitForHydration(browser);
        await screen.getByRole("button", `Envoyer ce plan au devis : « ${name} »`, { exact: true }).click();
        const dialog = screen.getByRole("dialog", `Envoyer le plan « ${name} » au devis`, { exact: true });
        const send = dialog.getByRole("button", /^Envoyer \d+ postes? dans /);
        await expect(dialog.getByTestId(`item-send-line-${item}-dpgf`)).toContainText(new RegExp(after + " m[²2]"));
        const gap = dialog.getByRole("checkbox", /vérifié le rapprochement/);
        if (await gap.count()) await gap.check();
        await send.click();
        await expect(browser).toHaveURL(new RegExp("/dashboard/estimates/" + quote.version + "/edit"));
      };
      await acceptOnPlan(owner, seeded.projectId, ground, [item]);
      await acceptOnPlan(owner, seeded.projectId, upper, [item]);
      await sendPlan(first, 94);
      await app.open(takeoffHref + "/" + ground.jobId + "/review/targeted?surface=" + target.vectorId);
      await waitForHydration(browser);
      await screen.getByRole("button", "Exploiter les tracés", { exact: true }).click();
      const pricing = screen.getByRole("dialog", "Exploiter les tracés du métré");
      const current = await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `/api/takeoff/jobs/${ground.jobId}/vector-pages`);
      const retained = current.body.data.pages.find((page) => page.id === target.pageId)?.items.find((entry) => entry.takeoff_item_id === target.vectorId);
      expect(retained?.bound_surface_label).toBe(label);
      expect(retained?.dxf_label).toBeUndefined();
      await pricing.getByLabel("Tracé retenu").selectOption({ value: target.vectorId });
      await pricing.getByLabel("Hauteur ou épaisseur (m)").fill("0.3");
      await pricing.getByRole("button", "Afficher cet ouvrage en 3D").click();
      await expect(pricing.getByRole("img", "Projection 3D des ouvrages mesurés")).toBeVisible();
      const metreFile = await browser.waitForDownload(() => pricing.getByRole("button", "Exporter le métré pour un agent du poste").click());
      const metre = JSON.parse(await readFile(await resolveDownload(metreFile), "utf8"));
      expect(metre.data.items.find((entry: { id: string }) => entry.id === target.vectorId)).toMatchObject({ label, area_m2: 94 });
      await pricing.getByLabel("Outil", { exact: true }).selectOption({ value: "commande" });
      await pricing.getByLabel("Surface nette", { exact: true }).selectOption({ value: target.vectorId });
      const calculate = pricing.getByRole("button", "Calculer les quantités");
      const exportOrder = pricing.getByRole("button", "Exporter le quantitatif de commande");
      await calculate.click();
      await expect(exportOrder).toBeVisible();
      await pricing.getByLabel("Largeur (mm)").fill("500");
      await expect(exportOrder).toHaveCount(0);
      await calculate.click();
      const orderFile = await browser.waitForDownload(() => exportOrder.click());
      const order = JSON.parse(await readFile(await resolveDownload(orderFile), "utf8"));
      expect(order).toMatchObject({ kind: "commande-sol", data: { trace: target.vectorId, parameters: { w: "500" }, result: { netArea: 94 } } });
      await pricing.getByLabel("Ouvrage", { exact: true }).selectOption({ value: "terre" });
      await expect(exportOrder).toHaveCount(0);
      await pricing.getByLabel("Outil", { exact: true }).selectOption({ value: "prix" });
      await pricing.getByLabel("Poste mesuré").selectOption({ value: target.vectorId });
      await expect(pricing.getByLabel("Tracé ou zone")).toContainText("94 m²");
      await pricing.getByRole("button", "Charger les devis de l’affaire").click();
      await pricing.getByLabel("Affectation", { exact: true }).selectOption({ value: "deduction" });
      await pricing.getByLabel("Brouillon", { exact: true }).selectOption({ value: quote.version });
      await pricing.getByLabel("Ligne de base liée au tracé").selectOption({ value: quote.line });
      await pricing.getByLabel("Libellé au devis").fill("Sol net fictif");
      await pricing.getByRole("button", "Simuler dans le devis").click();
      const confirmPrice = pricing.getByRole("button", "Confirmer l’affectation du tracé");
      await expect(confirmPrice).toBeVisible();
      expect(await heldPrice()).toEqual(["94.000|470000"]);
      await confirmPrice.click();
      await expect(pricing.getByText("Affectation enregistrée dans le devis.")).toBeVisible();
      expect(await heldPrice()).toEqual(["0.000|0"]);
      const booked =
        await querySql(`select geometry_id,contribution_id,quantity from takeoff_internal.geometry_price_allocations
      where version_id=${text(quote.version)} and base_line_id=${text(quote.line)};`);
      expect(booked).toHaveLength(1);
      const [geometryId, contributionId, amount] = booked[0].split("|");
      expect([geometryId, contributionId, Number(amount)]).toEqual([target.vectorId, sourceId, 94]);
      await sendPlan(second, 7);
      expect(await heldPrice()).toEqual(["7.000|35000"]);
      await app.open(takeoffHref);
      const revision = async <T>(body: unknown) => {
        const response = await apiRequest<{ data: T }>(
          browser,
          "POST",
          `/api/takeoff/jobs/${upper.jobId}/item-send/revision`,
          body,
        );
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return response.body.data;
      };
      const { versions } = await revision<{ versions: RevisionVersion[] }>({ action: "read", items: [item] });
      const version = versions.find((v) => v.version_id === quote.version)!;
      const scope = { version_id: quote.version, receipt_id: version.receipt_id },
        held = version.items[0];
      await revision({
        action: "choose",
        ...scope,
        answer_id: held.answer_id,
        intent_id: randomUUID(),
        expected: {
          work_revision: held.work_revision,
          marks_revision: held.sources.marks_revision,
          answer_revision: held.answer_revision,
          plan_entry_revision: held.sources.plan_entry_revision,
        },
        choice: { source: "withdraw", reason: "out_of_scope" },
      });
      const { preview } = await revision<{ preview: RevisionPreview }>({
        action: "preview",
        ...scope,
        choices: {},
      });
      expect(preview.blockers).toEqual([]);
      expect(preview.actions).toEqual([
        expect.objectContaining({ estimate_item_id: quote.line, quantity_before: 7, quantity_after: 0 }),
      ]);
      await lockVersion(browser, quote.version);
      try {
        await revision({ action: "confirm", ...scope, choices: {}, intent_id: randomUUID(), digest: preview.digest });
      } finally {
        await releaseVersion(browser, quote.version);
      }
      expect(await heldPrice()).toEqual(["0.000|0"]);
      await recordEvidence(army, "deduction-sol-net", {
        gross: 100,
        net: 94,
        beforeHT: 470000,
        deductedHT: 0,
        nextQuantity: 7,
        nextHT: 35000,
        withdrawalHT: 0,
      });
    },
  );

  test("PLAN-INDICE-SURFACE reporte le contour lié à 94 m² et relit son exclusion au clic", {
    session: "army", tags: ["critical", "local"], timeout: 180_000,
  }, async ({ ui }) => {
    const { app, army, browser } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "INDNET" });
    const label = "Sol fictif";
    async function drawing(index: string) {
      const pdf = await PDFDocument.create();
      const p = pdf.addPage([W, H]);
      p.drawRectangle({ x: PT_PER_M, y: H - 11 * PT_PER_M, width: 10 * PT_PER_M, height: 10 * PT_PER_M,
        borderColor: rgb(0, 0, 0), borderWidth: 0.75 });
      p.drawText("Sol fictif 100 m²", { x: 3 * PT_PER_M, y: H - 5 * PT_PER_M, size: 12 });
      for (const [i, line] of ["N° de plan : P-101", "Indice : " + index, "Echelle 1/50", "Format A3"].entries())
        p.drawText(line, { x: 950, y: 100 - 18 * i, size: 10 });
      return Buffer.from(await pdf.save());
    }
    const pdf = await drawing("A");
    const source = readVectorSurface(planA, pdf, 1, label);
    const fixture = await seedItemSendAffaire(owner, {
      name: army.runPrefix + "-Report net", labels: [label], unit: "m2", pages: [1],
      plans: [{ name: planA, revision: "A", pdf, pageCount: 1, intakePiece: true,
        measures: { [label]: { quantity: 100, page: 1 } }, vectorSurfaces: [source] }],
    });
    const [plan] = fixture.plans;
    const [ids] = await querySql(`select answer_id, takeoff_item_id from public.takeoff_item_answer_observations where job_id=${text(plan.jobId)} and role='contribution';`);
    const [answerId, lineId] = ids.split("|");
    const dossier = `/dashboard/affaires/${fixture.projectId}?view=dossier`;
    // Measure against the attested copy before opening the dossier and reconciling its new revision.
    await app.open("/dashboard");
    const endpoint = `/api/takeoff/jobs/${plan.jobId}/surface-deductions`;
    const geometry = { item_id: source.vectorId, page_id: source.pageId };
    const write = await apiRequest<{data:{report: SurfaceDeductionReport}}>(browser, "POST", endpoint, { ...geometry, action: "save", intent: randomUUID(), revision: 0,
      zone: { id: randomUUID(), reason: "Trémie fictive", outline: [[2,2],[5,2],[5,4],[2,4]] } });
    expect(write.status).toBe(200);
    expect(write.body.data.report).toMatchObject({ net_m2: 94, revision: 1 });
    const link = await apiRequest(browser, "POST", endpoint, {
      ...geometry, action: "link_net", revision: 1, answer_id: answerId, contribution_id: lineId,
    });
    expect(link.body).toMatchObject({ ok: true, data: { action: "linked" } });
    const upload = await ui.request.post(`/api/affaires/${fixture.projectId}/intake/files`, {
      multipart: { files: { name: planB, mimeType: "application/pdf", buffer: await drawing("B") } },
    });
    expect(upload.status()).toBe(201);
    await app.open(dossier);
    const compare = ui.getByRole("button", { name: "Comparer les indices", exact: true });
    const prepare = ui.getByRole("button", { name: "Confirmer le calage et préparer le report du métré" });
    await compare.click();
    await prepare.click();
    await expect(ui.getByText("1 contribution(s) reportée(s) · 0 à revoir à la résolution comparée.")).toBeVisible();
    await expect(ui.getByText("Sol fictif · 94 m2 · Tracé reporté")).toBeVisible();
    await ui.keyboard.press("Escape");
    await compare.click();
    await expect(prepare).toBeVisible();
    await querySql(`update public.takeoff_items set is_excluded=true, exclusion_reason='Exclusion du cas témoin' where id=${text(lineId)};`);
    await prepare.click();
    await expect(ui.getByText("0 contribution(s) reportée(s) · 1 à revoir à la résolution comparée.")).toBeVisible();
    await recordEvidence(army, "PLAN-INDICE-SURFACE", { gross: 100, net: 94, excludedAfterOpening: true });
  });

  test("garde le bilan à revoir du sol touché et laisse la déduction voisine modifiable", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SURFSCAL" });
    const pdf = await fictionalSheet("B", true);
    const seeded = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-SURFACES-ECHELLE`, labels: ["Sol fictif", "Sol voisin"],
      plans: [{ name: planB, revision: "B", pdf, measures: {} }],
      calibration: { planName: planB, page: 7, referenceMetres: 4, paperMillimetres: 80 },
    });
    const [plan] = seeded.plans;
    const { pageId, itemId, neighbourId } = await publishVectorSurface(owner.tenantId, plan, pdf, 7);
    if (!neighbourId) throw new Error("La seconde surface fictive manque sur la feuille.");
    await querySql(`update public.takeoff_items set is_verified = true, verified_at = now(), verified_by = ${text(owner.userId)}
      where id in (${text(itemId)}, ${text(neighbourId)});`);

    const review = `/dashboard/affaires/${seeded.projectId}/takeoff/${plan.jobId}/review/targeted`;
    const api = `/api/takeoff/jobs/${plan.jobId}`;
    const surface = screen.getByLabel("Surface du poste");
    const map = screen.getByRole("region", "Sur la feuille", { exact: true });
    const add = map.getByRole("button", "Déduire une zone", { exact: true });
    const edit = map.getByRole("button", "Modifier la zone", { exact: true });
    const remove = map.getByRole("button", "Retirer la zone", { exact: true });
    const warning = "Échelle à revoir · bilan antérieur";
    const readPage = async () => {
      const result = await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `${api}/vector-pages`);
      expect(result.status).toBe(200);
      const page = result.body.data.pages.find(entry => entry.id === pageId);
      if (!page) throw new Error("La feuille contrôlée manque dans la lecture persistée.");
      return page;
    };
    const savedSurface = (page: Awaited<ReturnType<typeof readPage>>, id: string): SurfaceDeductionReport => {
      const saved = page.items.find(item => item.takeoff_item_id === id)?.surface_deductions;
      if (!saved) throw new Error("Le bilan de déduction manque dans la lecture persistée.");
      return saved;
    };

    // The surface, its deductions and the calibration live in the workshop's « Réglages et preuves » panel, folded on
    // an address without a surface.
    const settings = screen.getByRole("button", "Réglages et preuves", { exact: true });
    await app.open(review);
    await waitForHydration(browser);
    await settings.click();
    await surface.selectOption({ value: itemId });
    await addZone(ui, "Trémie du sol contrôlé", 2.5, 2.5);
    await surface.selectOption({ value: neighbourId });
    await addZone(ui, "Réservation du sol voisin", 15, 2.5);
    const before = await readPage();
    const historical = savedSurface(before, itemId);
    expect(historical).toMatchObject({ gross_m2: 100, deducted_m2: 4, net_m2: 96 });
    expect(savedSurface(before, neighbourId)).toMatchObject({ gross_m2: 25, deducted_m2: 2, net_m2: 23 });

    const control = screen.getByRole("region", "Contrôle de la calibration", { exact: true });
    await control.getByRole("button", "Vérifier une seconde cote", { exact: true }).click();
    await control.getByRole("checkbox", "Délimiter une zone d’échelle").check();
    const points = [
      { x: 0.75, y: 0.75, label: "Premier coin de la zone d’échelle" },
      { x: 11.5, y: 6.5, label: "Coin opposé de la zone d’échelle" },
      { x: 2, y: 5.5, label: "Début de la première cote" }, { x: 6, y: 5.5, label: "Fin de la première cote" },
      // This legacy reading keeps the span of the 4 m reference. The second stroke spans 3.8 m.
      { x: 2, y: 6, label: "Début de la seconde cote" }, { x: 5.8, y: 6, label: "Fin de la seconde cote" },
    ];
    for (const point of points) {
      await expect(control.getByText(point.label, { exact: true })).toBeVisible();
      await browser.evaluate(({ x, y, pageWidth, pointsPerMetre }) => {
        const frame = document.querySelector<HTMLElement>('[aria-label="Pointage de la cote sur le plan"]');
        const svg = frame?.querySelector("svg");
        if (!frame || !svg) throw new Error("Le plan à calibrer manque.");
        const rect = svg.getBoundingClientRect();
        const scale = pointsPerMetre * rect.width / pageWidth;
        const coord = { clientX: rect.left + x * scale, clientY: rect.top + y * scale, button: 0, bubbles: true,
          // One primary mouse: the workshop ignores a pointer that is not primary, and matches the release to its press.
          pointerId: 1, pointerType: "mouse", isPrimary: true };
        frame.dispatchEvent(new PointerEvent("pointerdown", coord));
        frame.dispatchEvent(new PointerEvent("pointerup", coord));
        return null;
      }, { ...point, pageWidth: W, pointsPerMetre: PT_PER_M });
    }
    await control.getByLabel("Longueur attendue de la seconde cote").fill("3,700");
    await control.getByRole("button", "Enregistrer le contrôle", { exact: true }).click();
    await expect(control.getByText("Cote de contrôle enregistrée.", { exact: true })).toBeVisible();
    await expect(control.getByText("Hors tolérance", { exact: true })).toBeVisible();
    await expect(map.getByText(warning, { exact: true })).toHaveCount(0);

    const verifyAffected = async () => {
      await surface.selectOption({ value: itemId });
      await expect(map.getByText(warning, { exact: true })).toBeVisible();
      await expect(ui.locator('section[aria-label="Sur la feuille"] dl dd').nth(2)).toHaveText("96 m²");
      await map.getByRole("button", /Trémie du sol contrôlé/).click();
      await expect(add).toHaveCount(0);
      await expect(edit).toHaveCount(0);
      await expect(remove).toHaveCount(0);
    };
    await verifyAffected();
    const zone = historical.zones[0];
    const refused = await apiRequest<{ error: { message: string } }>(browser, "POST", `${api}/surface-deductions`, {
      action: "save", page_id: pageId, item_id: itemId, revision: historical.revision, intent: randomUUID(),
      zone: { id: zone.id, reason: "Motif refusé", outline: zone.outline },
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe("L’échelle de cette surface est à revoir.");

    await app.open(review);
    await waitForHydration(browser);
    await settings.click();
    await verifyAffected();
    await screen.getByRole("button", "Rapport des surfaces", { exact: true }).click();
    const report = screen.getByRole("dialog", "Rapport des surfaces", { exact: true });
    await expect(report.getByRole("region", /^Surface « Sol fictif »/)).toContainText(warning);
    await expect(report.getByRole("region", /^Surface « Sol voisin »/).getByText(warning, { exact: true })).toHaveCount(0);
    await report.getByRole("link", "Voir « Réservation du sol voisin » sur le plan", { exact: true }).click();
    await expect(surface).toHaveValue(neighbourId);
    await expect(edit).toBeEnabled();
    await edit.click();
    await map.getByLabel("Motif de la déduction").fill("Réservation voisine vérifiée");
    await map.getByRole("button", "Valider la déduction", { exact: true }).click();
    await expect(map.getByRole("button", /Réservation voisine vérifiée/)).toBeVisible();
    const after = await readPage();
    expect(savedSurface(after, itemId)).toEqual(historical);
    const neighbour = savedSurface(after, neighbourId);
    expect(neighbour).toMatchObject({ gross_m2: 25, deducted_m2: 2, net_m2: 23, revision: 2,
      zones: [expect.objectContaining({ reason: "Réservation voisine vérifiée" })] });
    const reviewed = await querySql(`select is_verified, rule_results @> '[{"code":"SCALE_DIMENSION_MISMATCH","status":"fail"}]'
      from public.takeoff_items where id in (${text(itemId)}, ${text(neighbourId)}) order by id = ${text(neighbourId)};`);
    expect(reviewed).toEqual(["f|t", "t|f"]);
    await recordEvidence(army, "surface-deduction-calibration", {
      page: 7, revision: "B", pageId, check: after.reading.scale.calibration?.checks?.[0] ?? null,
      affected: { itemId, historicalNet: historical.net_m2, reportStatus: warning, writeStatus: refused.status, verified: false },
      neighbour: { itemId: neighbourId, net: neighbour.net_m2, reason: neighbour.zones[0].reason, verified: true },
    });
  });
});
