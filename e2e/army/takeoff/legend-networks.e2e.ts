import { readFile } from "node:fs/promises";
import { expect } from "e2e";
import { apiRequest, armyTest, recordEvidence } from "../critical/fixtures";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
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
