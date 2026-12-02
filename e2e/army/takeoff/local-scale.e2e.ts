import { readFile } from "node:fs/promises";
import { PDFDocument, rgb } from "pdf-lib";
import { expect } from "e2e";
import { apiRequest, armyTest, recordEvidence } from "../critical/fixtures";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { launchWorkerVectorPlan, startOwnedWorker } from "./worker-support";

armyTest("TI-753 ouvre les six métrés à leur échelle et repère la conduite qui traverse le cadre", {
  session: "army", tags: ["critical", "takeoff-worker", "local"], trace: "off", timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const doc = await PDFDocument.load(await readFile("docs/test-fixtures/takeoff-fictional-plans/raw/d-plan-75.pdf"));
  // Same blue as the EF legend. Both ends are outside the printed detail, on opposite sides.
  doc.getPage(0).drawLine({ start: { x: 850, y: 430 }, end: { x: 1170, y: 450 },
    thickness: 1.4, color: rgb(33 / 255, 118 / 255, 210 / 255) });
  const { ids, jobId, owner } = await launchWorkerVectorPlan(ui, { bytes: await doc.save(), journey: "TI753" });
  const result = await startOwnedWorker(ui, ids, jobId, "success", { vectors: true, owner }).done;
  expect(result.outcome.status).toBe("completed");
  const href = `/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`;
  await app.open(href);
  const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
  const regions = viewer.getByRole("region", "Échelles des zones", { exact: true });
  await expect(regions).toContainText("Plan d’ensemble · 1/100");
  await expect(regions).toContainText("DÉTAIL A · 1/50");
  const reading = await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
  expect(reading.status).toBe(200);
  const [page] = reading.body.data.pages;
  const geometry = page.items.map(item => item.geometry).filter(row => row.kind === "network");
  const lengths = geometry.map(g => [g.scale_zone, g.network, g.dn, g.length_m]).sort();
  expect(lengths).toEqual([[0,"ECS",16,36.2],[0,"EF",22,45],[0,"EU",100,43.614],
    [1,"ECS",12,6.55],[1,"EF",16,8.2],[1,"EU",40,9.65]]);
  expect(page.reading.scale.crossings?.paths).toBe(1);
  const button = regions.getByRole("button", "Repérer les traversées sur le plan");
  await button.click();
  const drawn = browser.locator('svg[aria-label="Géométrie mesurée"] line[data-scale-crossing]');
  await expect(drawn).toBeVisible();
  const inspect = () => browser.evaluate(({ paperWidth, paperHeight }) => {
    const svg = document.querySelector<SVGSVGElement>('svg[aria-label="Géométrie mesurée"]')!;
    const line = svg.querySelector<SVGLineElement>("line[data-scale-crossing]")!;
    // Sample the original blue PDF stroke under the dashed overlay, 120 pt along the crossing.
    const canvas = svg.parentElement?.querySelector("canvas");
    const context = canvas?.getContext("2d");
    const x = Math.round(970 / paperWidth * (canvas?.width ?? 0));
    const y = Math.round((1 - 437.5 / paperHeight) * (canvas?.height ?? 0));
    const pixels = x > 3 && y > 3 ? context?.getImageData(x - 3, y - 3, 7, 7).data : undefined;
    const pdfInk = pixels?.some((value, i) => i % 4 === 2 && value - pixels[i - 2] > 45 && value - pixels[i - 1] > 15) ?? false;
    const toPt = paperWidth / svg.width.baseVal.value;
    const axisLength = Array.from(svg.querySelectorAll<SVGLineElement>('g[data-network="EF"] line')).reduce((n, l) => n + l.getTotalLength() * toPt, 0);
    return { x0: line.x1.baseVal.value * toPt, x1: line.x2.baseVal.value * toPt,
      y: paperHeight - line.y1.baseVal.value * toPt, axisLength, screenWidth: svg.width.baseVal.value, pdfInk,
      painted: getComputedStyle(line).stroke !== "none" && Number.parseFloat(getComputedStyle(line).strokeWidth) > 0 };
  }, { paperWidth: page.reading.size_pt[0], paperHeight: page.reading.size_pt[1] });
  await expect.poll(async () => (await inspect()).pdfInk, { timeout: 30_000 }).toBe(true);
  const overlay = await inspect();
  expect(overlay.painted).toBe(true);
  expect(overlay.x0).toBeCloseTo(850, 1);
  expect(overlay.x1).toBeCloseTo(1170, 1);
  expect(overlay.y).toBeCloseTo(430, 1);
  // 45 m at 1/100 and 8.2 m at 1/50 are 450 + 164 mm of printed EF centreline.
  expect(overlay.axisLength).toBeCloseTo(614 * 72 / 25.4, 0);
  await viewer.getByRole("button", "Zoom avant", { exact: true }).click();
  await expect.poll(async () => (await inspect()).screenWidth).toBeGreaterThan(overlay.screenWidth * 1.2);
  expect((await inspect()).x0).toBeCloseTo(850, 1);
  await app.open(href);
  await expect(regions).toContainText("1 tracé");
  await expect(browser.locator('label:has(input[aria-label="Afficher EF"])')).toContainText("53.20 m");
  await button.click();
  await expect(drawn).toBeVisible();
  await expect.poll(async () => (await inspect()).pdfInk, { timeout: 30_000 }).toBe(true);
  const screenshot = await app.screenshot("TI-753-traversee-deux-echelles");
  await recordEvidence(army, "TI-753-echelles-locales", { jobId, lengths, crossing: overlay, screenshot });
});
