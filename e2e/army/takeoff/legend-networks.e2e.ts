import { readFile } from "node:fs/promises";
import { expect } from "e2e";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { apiRequest, armyTest, recordEvidence } from "../critical/fixtures";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { VECTOR_PLAN } from "./vector-plan-fixture";
import { launchWorkerVectorPlan, startOwnedWorker } from "./worker-support";

const sheets = [
  { title: "TI-762 mesure une fois les axes des conduites calorifugées", id: "d-plan-81",
    lengths: [["CHW-R", 54, 1500], ["CHW-S", 108, 1700], ["CHW-S", 28, 866]] },
  { title: "TI-754 écarte l'existant du métré vectoriel", id: "d-plan-77",
    lengths: [["ECS", 16, 3490], ["EF", 22, 4310], ["EU", 100, 3551]] },
  { title: "TI-756 distingue le retour ECS dans le métré vectoriel", id: "d-plan-79",
    lengths: [["ECS", 16, 3490], ["EF", 22, 4310], ["EU", 100, 3551], ["RECS", 12, 2635]] },
] as const;

for (const sheet of sheets) {
  armyTest(sheet.title, {
    session: "army", tags: ["critical", "takeoff-worker", "local"], trace: "off", timeout: 180_000,
  }, async ({ app, screen, browser, army }) => {
    const bytes = await readFile(`docs/test-fixtures/takeoff-fictional-plans/raw/${sheet.id}.pdf`);
    const ui = { app, screen, browser, army };
    const { ids, jobId, owner } = await launchWorkerVectorPlan(ui, { bytes, journey: `legende-${sheet.id}` });
    const result = await startOwnedWorker(ui, ids, jobId, "success", { vectors: true, owner }).done;
    expect(result.outcome.status).toBe("completed");

    await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
    const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    await expect(viewer).toBeVisible();
    if (sheet.id === "d-plan-79") {
      await expect(viewer.getByRole("checkbox", { name: "Afficher ECS", exact: true })).toBeVisible();
      await expect(viewer.getByRole("checkbox", { name: "Afficher RECS", exact: true })).toBeVisible();
    }

    const response = await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
    expect(response.status).toBe(200);
    const [page] = response.body.data.pages;
    const lengths = page.items.flatMap(({ geometry }) => geometry.kind === "network" && geometry.length_m !== null
      ? [[geometry.network, geometry.dn, Math.round(100 * geometry.length_m)]]
      : []).sort();
    expect(lengths).toEqual(sheet.lengths);
    await recordEvidence(army, `legende-${sheet.id}`, { lengths });
  });
}

async function overlappingJacketsPdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle("ARMY - gaines qui se chevauchent");
  const date = new Date("2026-01-01T00:00:00Z");
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage(VECTOR_PLAN.pageSize);
  const height = page.getHeight();
  const blue = rgb(0, 0, 1);
  const black = rgb(0, 0, 0);
  const text = (value: string, x: number, y: number, size = 8) =>
    page.drawText(value, { x, y: height - y, size, font });
  const line = (x0: number, y0: number, x1: number, y1: number, thickness: number, color = blue) =>
    page.drawLine({ start: { x: x0, y: height - y0 }, end: { x: x1, y: height - y1 }, thickness, color });

  text("LEGENDE", 38, 33);
  text("EF", 40, 60);
  line(62, 57, 100, 57, 0.6);
  text("Echelle 1/50", 950, height - 80, 10);
  text("Format A3", 950, height - 62, 10);

  // The axes are 15 pt apart and each jacket has a radius of 11.5 pt.
  for (const { dn, end, axis, labelX, labelY, tipX } of [
    { dn: 108, end: 400, axis: 300, labelX: 310, labelY: 220, tipX: 350 },
    { dn: 22, end: 300, axis: 315, labelX: 145, labelY: 385, tipX: 185 },
  ]) {
    for (const [offset, pen] of [[-11.5, 0.22], [-2, 0.35], [0, 0.45], [2, 0.35], [11.5, 0.22]]) {
      line(100, axis + offset, end, axis + offset, pen);
    }
    const label = `EF - cuivre DN ${dn}`;
    text(label, labelX, labelY, 6);
    line(labelX - 2, labelY + 1, labelX + font.widthOfTextAtSize(label, 6) + 2, labelY + 1, 0.25, black);
    line(labelX - 2, labelY + 1, tipX, axis, 0.25, black);
  }
  return pdf.save();
}

armyTest("TI-770 recharge les deux longueurs persistées quand les gaines se chevauchent", {
  session: "army", tags: ["critical", "takeoff-worker", "local"], trace: "off", timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const bytes = await overlappingJacketsPdf();
  const { ids, jobId, owner } = await launchWorkerVectorPlan(ui, { bytes, journey: "gaines-ti770" });
  await startOwnedWorker(ui, ids, jobId, "success", { vectors: true, owner }).done;

  await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
  const network = viewer.getByRole("checkbox", { name: "Afficher EF", exact: true });
  await network.waitFor();
  await browser.reload();
  await expect(network).toBeVisible();

  const response = await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
  expect(response.status).toBe(200);
  expect(response.body.data.job_id).toBe(jobId);
  expect(response.body.data.pages.map(page => page.source_page)).toEqual([1]);
  const [page] = response.body.data.pages;
  const lengths = page.items.flatMap(({ geometry }) => geometry.kind === "network"
    ? [{ network: geometry.network, dn: geometry.dn, metres: geometry.length_m, axesMetres: geometry.segments_m }]
    : []).toSorted((a, b) => (a.dn ?? 0) - (b.dn ?? 0));
  expect(lengths).toEqual([
    { network: "EF", dn: 22, metres: 3.528, axesMetres: [[1.7639, 5.5562, 5.2917, 5.5562]] },
    { network: "EF", dn: 108, metres: 5.292, axesMetres: [[1.7639, 5.2917, 7.0556, 5.2917]] },
  ]);
  await recordEvidence(army, "gaines-ti770-rechargement", { page: page.source_page, lengths });
});
