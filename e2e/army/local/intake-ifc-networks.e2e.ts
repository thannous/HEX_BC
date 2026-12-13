import { readFile } from "node:fs/promises";
import { expect } from "e2e";
import { networksIfc } from "@/lib/cad/ifc.test-utils";
import { armyTest, createEstimateViaWizard, recordEvidence, resolveDownload } from "../critical/fixtures";

armyTest("CAD09 garde les réseaux choisis sur la maquette IFC et dans le relevé après réouverture", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ids = await createEstimateViaWizard({ app, screen, browser }, { projectName: army.runPrefix + "-CAD09", title: "Réseaux fictifs" }, army);
  const piece = await browser.evaluate(async ({ id, bytes }) => {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }), "Reseaux.ifc");
    const result = await fetch("/api/affaires/" + id + "/intake/files", { method: "POST", body: form });
    return (await result.json()).data.files[0].documentId;
  }, { id: ids.projectId, bytes: Array.from(networksIfc()) });
  const url = `/dashboard/affaires/${ids.projectId}?intakeDocument=${piece}#intake`;
  const shown = () => browser.evaluate(() => document.querySelector(".document-cad-panel dl dd")?.textContent ?? "");
  const open = async () => {
    await app.open(url);
    await screen.getByRole("button", "Vue 3D et quantités", { exact: true }).click();
    await expect(screen.getByRole("checkbox", /Eau froide du jardin/)).toBeVisible({ timeout: 30_000 });
  };
  await open();
  await expect.poll(shown).toBe("5");
  await screen.getByRole("button", "Tout écarter", { exact: true }).click();
  await screen.getByRole("checkbox", /Eau froide du jardin/).check();
  await expect.poll(shown).toBe("1");
  await screen.getByRole("button", "Enregistrer les réseaux", { exact: true }).click();
  await expect(screen.getByText("Choix enregistré", { exact: true })).toBeVisible();
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  await open();
  await expect.poll(shown).toBe("1");
  await expect(screen.getByRole("checkbox", /Eau froide du jardin/)).toBeChecked();
  for (const name of [/Sprinkler atelier/, /Sans réseau/, /Plusieurs réseaux/, /Boucle test/]) {
    await expect(screen.getByRole("checkbox", name)).not.toBeChecked();
  }
  const file = await browser.waitForDownload(() => screen.getByRole("button", "Exporter les quantités (CSV)", { exact: true }).click(), { timeout: 30_000 });
  const csv = (await readFile(await resolveDownload(file), "utf8")).trim().split("\r\n");
  expect(csv).toHaveLength(2);
  expect(csv[1]).toContain(";Galerie;1;1;;;;Eau froide du jardin;JAR;IfcSystem;");
  await recordEvidence(army, "CAD09-reseaux", { initial: 5, retained: 1, survey: csv });
});
