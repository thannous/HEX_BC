import { PDFDocument, StandardFonts } from "pdf-lib";

import { recordEvidence } from "../critical/fixtures";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { querySql } from "../local/calculation-gate-support";
import { expect, nativeTest as test } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

async function sheet(index: string, count: number, note?: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 450]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText("N° de plan : VP-125", { x: 485, y: 66, size: 10, font });
  page.drawText(`Indice : ${index}`, { x: 490, y: 43, size: 10, font });
  for (let point = 0; point < count; point++) page.drawCircle({ x: 120 + 45 * point, y: 230, size: 12, borderWidth: 2 });
  if (note) page.drawText(note, { x: 95, y: 150, size: 10, font });
  return Buffer.from(await document.save());
}

test("PLAN-INDICE-POSTES retrouve la preuve de l’ancien plan après un dépôt d’indice", {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui: page }) => {
  const { app, army, browser } = page;
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "INDPOSTE" });
  const previous = "Distribution plafonds.pdf";
  const reexport = "Distribution plafonds réexport.pdf";
  const revised = "Distribution plafonds corrigée.pdf";
  const label = "Vannes d’isolement";
  const fixture = await seedItemSendAffaire(owner, {
    name: `${army.runPrefix}-Métré et indices`, labels: [label], pages: [1],
    calibration: { planName: previous, page: 1, referenceMetres: 5, paperMillimetres: 50 },
    plans: [{ name: previous, pdf: await sheet("A", 2), revision: "A", pageCount: 1, intakePiece: true,
      measures: { [label]: { quantity: 2, page: 1 } } }],
  });
  const [oldPlan] = fixture.plans;
  if (!oldPlan.documentId) throw new Error("La copie de métré doit désigner une pièce du dossier.");
  expect(oldPlan.fileId).not.toBe(oldPlan.documentId);
  await querySql(`update public.affaire_intake_documents set content_sha256=null where id='${oldPlan.documentId}';`);
  const [answer] = await querySql(`select id from public.takeoff_item_answers where job_id='${oldPlan.jobId}' and plan_logical_id='${oldPlan.documentId}';`);
  expect(answer).toMatch(/^[a-f0-9-]{36}$/);
  const calibration = async () => querySql(`select draft #>> '{conventions,calibration}' from public.takeoff_preparations where project_id='${fixture.projectId}';`);
  const [initialScale] = await calibration();
  expect(JSON.parse(initialScale)).toMatchObject({ reference_length: 5, measured_span: 50 });
  const url = `/dashboard/affaires/${fixture.projectId}?view=dossier`;
  await app.open(url);
  const table = page.getByRole("table", { name: "Documents reçus", exact: true });
  await expect(table.getByRole("button", { name: previous, exact: true })).toBeVisible();
  for (const [name, buffer] of [[reexport, await sheet("A", 2, "Reexport du plan")], [revised, await sheet("B", 3)]] as const) {
    const upload = await page.request.post(`/api/affaires/${fixture.projectId}/intake/files`, { multipart: { files: {
      name, mimeType: "application/pdf", buffer,
    } } });
    expect(upload.status()).toBe(201);
    expect(await upload.json()).toMatchObject({ data: { files: [{ status: "uploaded" }] } });
  }
  await app.open(url);
  const sameIndex = table.getByRole("row").filter({ hasText: reexport, hasNotText: revised });
  await expect(sameIndex).toBeVisible();
  await expect(sameIndex).not.toContainText("réexport probable");
  const updated = table.getByRole("row").filter({ hasText: revised });
  await expect(updated).toContainText(`Indice B au dépôt · « ${reexport} » est à l’indice A`);
  await updated.getByText("1 poste à revérifier", { exact: true }).click();
  const proof = updated.getByRole("link", { name: `${label} · indice A, p. 1`, exact: true });
  await expect(proof).toHaveAttribute("href", new RegExp(`reponse=${answer}`));
  await updated.getByRole("button",{name:"Comparer les indices",exact:true}).click();
  const comparison=page.getByRole("dialog",{name:"Comparer les indices",exact:true});
  await comparison.getByLabel("Plan de référence").selectOption({value:oldPlan.documentId});
  await comparison.getByRole("button",{name:"Confirmer le calage et préparer le report du métré"}).click();
  await expect(comparison.getByText("0 contribution(s) reportée(s) · 1 à revoir à la résolution comparée.")).toBeVisible();
  await comparison.getByRole("button",{name:"Verser le report au dossier"}).click();
  await expect(comparison.getByText("Copie de travail ajoutée au dossier.")).toBeVisible();
  const sourceProof = comparison.getByRole("link", { name: new RegExp(label) });
  await expect(sourceProof).toHaveAttribute("href", new RegExp(`lecture=${oldPlan.jobId}`));
  await expect(sourceProof).toHaveAttribute("href", new RegExp(`reponse=${answer}.*#poste-detail-preuve$`));
  await sourceProof.click();
  await expect(page.getByRole("img", { name: `${previous}, page 1`, exact: true })).toBeVisible();
  const [quantity] = await querySql(`select quantity::text from public.takeoff_item_answers where id='${answer}';`);
  expect(Number(quantity)).toBe(2);
  expect(await calibration()).toEqual([initialScale]);
  await recordEvidence(army, "PLAN-INDICE-POSTES", {
    projectId: fixture.projectId, oldIndex: "A", originalHadNoFingerprint: true, depositedIndex: "B", originalEvidenceOpened: true, quantityOnOriginalSheet: 2,
  });
});
