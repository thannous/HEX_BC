import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { expect } from "e2e";
import { PDFDocument, rgb } from "pdf-lib";

import { armyTest, createEstimateViaWizard, createLineViaApi, recordEvidence } from "../critical/fixtures";
import { createPlanSet, ownedTakeoffJobs, requireLocalPlansBackend, uploadSamplePlan } from "../critical/plans-support";
import { fillTakeoffPreparation, openAdvancedSettings, openPreparationStep, openTakeoffPreparation } from "../critical/preparation-support";

const width = 900, height = 235;
const exact = { exact: true };

/** No length on either drawing. Only the test knows what each 180 pt segment should measure. */
async function sheets(index: "A" | "B") {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  for (const scan of [false, true]) {
    const page = doc.addPage([width, height]);
    const canvas = createCanvas(width * 3, height * 3);
    const context = canvas.getContext("2d");
    context.scale(3, 3);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.font = "bold 20px Arial, sans-serif";
    context.lineWidth = 2;
    context.fillStyle = "#111";
    for (const x of [20, 470]) {
      const title = x === 20 ? "PLAN RDC" : "DETAIL A";
      const denominator = x === 20 ? 100 : 50;
      const labels = [[title, 51], ["ECHELLE 1/" + denominator, 93]] as [string, number][];
      // The detail changes scale on B. Its title has two contradictory mentions.
      if (x === 470 && index === "B") labels.push(["ECHELLE 1/20", 196]);
      if (scan) {
        context.strokeRect(x, 15, 410, 200);
        for (const [label, y] of labels) context.fillText(label, x + 24, y);
        context.beginPath();
        context.moveTo(x + 95, 137);
        context.lineTo(x + 275, 137);
        context.stroke();
      } else {
        page.drawRectangle({ x, y: height - 215, width: 410, height: 200, borderWidth: 2, borderColor: rgb(0, 0, 0) });
        for (const [label, y] of labels) page.drawText(label, { x: x + 24, y: height - y, size: 20 });
        page.drawLine({ start: { x: x + 95, y: height - 137 }, end: { x: x + 275, y: height - 137 }, thickness: 2 });
      }
    }
    if (scan) page.drawImage(await doc.embedPng(await canvas.encode("png")), { x: 0, y: 0, width, height });
  }
  return doc.save();
}

armyTest("ECHELLES01 vérifie chaque vue du plan et du scan sans étendre son échelle à la feuille", {
  session: "army", tags: ["critical", "local", "premetre"], trace: "off", timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  requireLocalPlansBackend();
  const ui = { app, screen, browser, army };
  const estimate = await createEstimateViaWizard(ui, { projectName: army.runPrefix + "-ECHELLES01", title: "Contrôle des vues" }, army);
  await createLineViaApi(browser, estimate.versionId, army.runPrefix + "-BASE");
  const set = await createPlanSet(ui, army, estimate, army.runPrefix + " plans");
  const dir = await mkdtemp(join(tmpdir(), "army-echelles-"));
  const names = ["reseau-A.pdf", "reseau-B.pdf"];
  try {
    await writeFile(join(dir, names[0]), await sheets("A"));
    await writeFile(join(dir, names[1]), await sheets("B"));
    await uploadSamplePlan(ui, army, set, join(dir, names[0]));
    await browser.locator("input[type='file'][accept*='pdf']").first().setInputFiles(join(dir, names[1]));
    await expect(screen.getByRole("button", "Actions pour " + names[1], exact)).toBeVisible({ timeout: 60_000 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await app.open("/dashboard/affaires/" + estimate.projectId + "?view=estimate");
  await openTakeoffPreparation(ui);
  const preparation = await fillTakeoffPreparation(ui, { sources: names, objective: "measure_length", unit: "m" });
  await openAdvancedSettings(preparation, "Mes documents");
  for (const name of names) {
    await preparation.getByRole("button", "Choisir les pages de " + name, exact).click();
    await preparation.getByLabel("Pages de " + name, exact).fill("1, 2");
  }
  await openPreparationStep(preparation, "Ce que je veux mesurer");
  const preview = screen.getByRole("dialog", "Vérifier l’échelle du plan", exact);
  const scale = preview.getByLabel("Échelle indiquée sur le plan (facultatif)", exact);
  const summary = preview.getByRole("status", "Mesure de la vue", exact);
  const measured = summary.getByText(/^[0-9,]+ m à 1\//);
  const reset = preview.getByRole("button", "Reprendre le pointage", exact);
  const results = [];
  for (const [file, page] of [[0, 1], [0, 2], [1, 1], [0, 1]]) {
    await preparation.getByRole("button", "Vérifier · " + names[file] + " · page " + page, exact).click();
    await preview.getByRole("button", "Cote connue", exact).click();
    const sheet = preview.getByRole("button", "Plan de calibration, page " + page, exact);
    await expect(sheet).toBeEnabled({ timeout: 30_000 });
    const point = async (x: number) => {
      await sheet.scrollIntoView();
      for (const delta of [95, 275]) {
        const pos = await browser.evaluate(({ left, top }) => {
          const rect = document.querySelector('[aria-label^="Plan de calibration, page "]')!.getBoundingClientRect();
          return { x: rect.x + rect.width * left, y: rect.y + rect.height * top };
        }, { left: (x + delta) / width, top: 137 / height });
        await browser.mouse.move(pos.x, pos.y);
        await browser.mouse.down();
        await browser.mouse.up();
      }
      await expect(summary).toBeVisible();
    };
    const start = performance.now();
    await preview.getByRole("button", "Repérer les échelles par vue", exact).click();
    await expect(preview.getByRole("button", "Sources des vues", exact)).toBeVisible({ timeout: 65_000 });
    await point(20);
    await expect(measured).toHaveText(/^6,[34]\d* m à 1\/100$/);
    const firstMs = performance.now() - start;
    const plan = await measured.textContent();
    await reset.click();
    await expect(measured).toHaveCount(0);
    await point(470);
    if (file) {
      await expect(summary).toContainText("Échelles contradictoires");
      await expect(measured).toHaveCount(0);
    } else await expect(measured).toHaveText(/^3,[12]\d* m à 1\/50$/);
    const bothMs = performance.now() - start;
    const detail = await measured.count() ? await measured.textContent() : null;
    const displayWidth = await browser.evaluate(() =>
      document.querySelector('[aria-label^="Plan de calibration, page "]')!.getBoundingClientRect().width);
    const pixelAt100 = (width / displayWidth) * 25.4 * 100 / 72_000;
    const metres = (value: string | null) => Number.parseFloat((value ?? "").replace(",", "."));
    expect(Math.abs(metres(plan) - 6.35)).toBeLessThan(pixelAt100);
    if (!file) expect(Math.abs(metres(detail) - 3.175)).toBeLessThan(pixelAt100 / 2);
    const shot = await app.screenshot("echelles-" + results.length);
    results.push({ name: names[file], page, firstMs, bothMs, plan, detail, displayWidth, pixelAt100, shot });
    // A view never offers a sheet action. Its evidence is available on request, scoped to this detail.
    await expect(preview.getByRole("button", /Retenir cette échelle/)).toHaveCount(0);
    await expect(summary).toContainText(/DETAIL A/i);
    await expect(summary).toContainText(file ? /Vérifiez l’échelle sur une cote de cette vue/ : /Longueur estimée/);
    const source = preview.getByRole("button", "Source de la vue", exact);
    const evidence = preview.getByText(page === 1 ? /Texte PDF · DETAIL A/i : /Lecture OCR · DETAIL A/i);
    await expect(evidence).toBeHidden();
    await source.click();
    await expect(evidence).toBeVisible();
    await expect(preview.getByText(/PLAN RDC|1\/100/)).toHaveCount(0);
    await source.click();
    await expect(evidence).toBeHidden();
    const control = preview.getByRole("button", "Contrôler sur une cote", exact);
    // Two points define the local reference, which opens its fields without applying a scale to the sheet.
    await expect(control).toHaveAttribute("aria-expanded", "true");
    await expect(scale).toBeVisible();
    await expect(scale).toHaveValue("");
    await control.click();
    await expect(control).toHaveAttribute("aria-expanded", "false");
    await expect(scale).toBeHidden();
    const help = preview.getByRole("button", "Aide au pointage", exact);
    await help.click();
    await expect(preview.getByText(/flèches puis Entrée/)).toBeVisible();
    await help.click();
    await expect(preview.getByText(/flèches puis Entrée/)).toBeHidden();
    await preview.getByRole("button", "Retour à la préparation", exact).click();
    await expect(preview).toBeHidden();
  }
  expect(await ownedTakeoffJobs(browser, estimate).list()).toEqual([]);
  await recordEvidence(army, "ECHELLES01-mesures", { results });
});
