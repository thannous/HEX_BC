import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { createClient } from "@supabase/supabase-js";
import { expect } from "e2e";
import { PDFDocument, rgb } from "pdf-lib";
import * as XLSX from "xlsx";

import { allowOwnedManualEstimateStatus, apiRequest, armyTest, readEstimate, recordEvidence, resolveDownload } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpWorkerOwner } from "../takeoff/worker-support";
import { takeLease } from "./engine-v3-creators-support";

async function plumbingSheet(length: number, valveCount: number, shifted: boolean) {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 400]);
  const black = rgb(0, 0, 0);
  page.drawRectangle({ x: 30, y: 30, width: 510, height: 330, borderWidth: 1, borderColor: black });
  for (const [x, y, width, height] of [[58, 60, 91, 73], [225, 85, 145, 38], [390, 180, 95, 98], [80, 278, 127, 44]]) {
    page.drawRectangle({ x, y, width, height, borderWidth: 2, borderColor: black });
  }
  page.drawText("Local technique", { x: 70, y: 81, size: 9 });
  page.drawText("Escalier B", { x: 410, y: 213, size: 11 });
  page.drawLine({ start: { x: 100, y: 250 }, end: { x: 100 + 10 * length, y: 250 }, thickness: 2 });
  for (let index = 0; index < valveCount; index++) {
    page.drawCircle({ x: 100 + index * 45, y: 160, size: 5, borderWidth: 2 });
  }
  if (shifted) page.translateContent(12, 8);

  // The second sheet contains only a scanned image. Both indices carry the same ink.
  const scan = createCanvas(600, 400);
  const pen = scan.getContext("2d");
  pen.fillStyle = "white";
  pen.fillRect(0, 0, 600, 400);
  pen.lineWidth = 2;
  for (const [x, y, w, h] of [[30, 40, 510, 330], [58, 60, 91, 73], [225, 85, 145, 38], [390, 180, 95, 98], [80, 278, 127, 44]]) {
    pen.strokeRect(x, y, w, h);
  }
  pen.font = "14px sans-serif";
  pen.fillStyle = "black";
  pen.fillText("Local technique B", 68, 87);
  const image = await document.embedPng(await scan.encode("png"));
  const scanPage = document.addPage([600, 400]);
  scanPage.drawImage(image, { x: shifted ? 12 : 0, y: shifted ? 8 : 0, width: 600, height: 400 });
  return document.save({ useObjectStreams: false });
}

function comparisonFixture() {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (process.env.E2E_ARMY_TAKEOFF_WORKER !== "1" || !key
    || !["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname)
    || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST) {
    throw new Error("The comparison fixture requires the owned local stack.");
  }
  return createClient(backend.origin, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

armyTest("TKPC01 compare an accepted estimate with a partial PDF delivery and save the priced changes", {
  session: "army", trace: "off", tags: ["critical", "takeoff-worker", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const setup = comparisonFixture();
  await app.open("/dashboard/affaires");
  const { tenantId, userId } = await signUpWorkerOwner({ app, screen, browser, army }, "PC");
  const projectId = randomUUID(), versionId = randomUUID();
  const referenceId = randomUUID(), revisedId = randomUUID();
  const sectionId = randomUUID(), pipeId = randomUUID(), valveId = randomUUID();
  const ouvrageId = randomUUID();
  expect((await setup.from("estimate_projects").insert({
    id: projectId, tenant_id: tenantId, user_id: userId, name: `${army.runPrefix} comparaison fictive`,
    client_name: "Client fictif",
  })).error).toBeNull();
  army.ownedEstimates.push({ projectId, versionId });
  expect((await setup.from("estimate_versions").insert({
    id: versionId, tenant_id: tenantId, project_id: projectId, version_number: 1, title: "Plomberie fictive", calc_engine_version: 1,
    total_ht_cents: 210000, total_tax_cents: 42000, total_ttc_cents: 252000,
  })).error).toBeNull();
  expect((await setup.from("estimate_items").insert({
    id: sectionId, tenant_id: tenantId, version_id: versionId, item_type: "section", position: 0, title: "Lot plomberie",
  })).error).toBeNull();
  expect((await setup.from("estimate_items").insert({
    id: ouvrageId, tenant_id: tenantId, version_id: versionId, parent_id: sectionId, item_type: "section", position: 2,
    title: "Bloc sanitaire", source_metadata: { kit_metier: true, ouvrage_quantity: 3, ouvrage_unit: "bloc" },
  })).error).toBeNull();
  expect((await setup.from("estimate_items").insert([
    { id: pipeId, tenant_id: tenantId, version_id: versionId, parent_id: sectionId, item_type: "line", title: "Conduite EF DN 50",
      position: 0, quantity: 24, description: "m", unit_price_ht_cents: 4500, pu_ht_cents: 4500, tax_rate_bp: 2000,
      k_fo: 1, h_mo: 0, k_mo: 1, line_total_ht_cents: 108000, line_tax_cents: 21600, line_total_ttc_cents: 129600 },
    { id: valveId, tenant_id: tenantId, version_id: versionId, parent_id: sectionId, item_type: "line", title: "Vannes d’isolement",
      position: 1, quantity: 6, description: "u", unit_price_ht_cents: 12000, pu_ht_cents: 12000, tax_rate_bp: 2000,
      k_fo: 1, h_mo: 0, k_mo: 1, line_total_ht_cents: 72000, line_tax_cents: 14400, line_total_ttc_cents: 86400 },
    { id: randomUUID(), tenant_id: tenantId, version_id: versionId, parent_id: ouvrageId, item_type: "line", title: "Robinetterie du bloc",
      position: 0, quantity: 6, description: "u", unit_price_ht_cents: 5000, pu_ht_cents: 5000, tax_rate_bp: 2000,
      k_fo: 1, h_mo: 0, k_mo: 1, line_total_ht_cents: 30000, line_tax_cents: 6000, line_total_ttc_cents: 36000 },
  ])).error).toBeNull();
  // The fictional estimate uses the real manual emission workflow on the owned stack.
  await takeLease(browser, versionId);
  const pdfPath = `/api/estimates/${versionId}/pdf`;
  const requestedPdf = await apiRequest<{ error?: { code: string } }>(browser, "POST", `${pdfPath}?force=1`, {});
  expect([requestedPdf.status, requestedPdf.body.error?.code ?? null]).toEqual([202, null]);
  await expect.poll(async () => {
    const pdf = await apiRequest<{ data?: { status: string }; error?: { code: string; message: string } }>(
      browser, "GET", `${pdfPath}?format=json`,
    );
    if (pdf.status >= 400) throw new Error(`PDF fictif indisponible (${pdf.body.error?.code ?? pdf.status}).`);
    return pdf.body.data?.status;
  }, { timeout: 45_000 }).toBe("ready");
  const statusPath = `/api/estimates/${versionId}/status`;
  for (const status of ["sent", "accepted"] as const) {
    const { version } = await readEstimate(browser, versionId);
    allowOwnedManualEstimateStatus(army, versionId, status);
    const response = await apiRequest<{ data?: { version?: { status: string } }; error?: { code: string } }>(
      browser, "PATCH", statusPath, { status }, { "if-match": version.updated_at },
    );
    expect([response.status, response.body.error?.code ?? null, response.body.data?.version?.status]).toEqual([200, null, status]);
  }

  expect((await setup.from("plan_sets").insert([
    { id: referenceId, tenant_id: tenantId, project_id: projectId, estimate_version_id: versionId, name: "Indices A du devis" },
    { id: revisedId, tenant_id: tenantId, project_id: projectId, name: "Dépôt partiel B" },
  ])).error).toBeNull();
  (army.ownedPlanSets ??= []).push({ projectId, planSetId: referenceId, tenantId }, { projectId, planSetId: revisedId, tenantId });
  for (const [planSetId, name, length, valves] of [
    [referenceId, "PLB-01_A.pdf", 24, 6], [referenceId, "PLB-02_A.pdf", 12, 3], [revisedId, "PLB-01_B.pdf", 32, 4],
  ] as const) {
    const id = randomUUID();
    const path = `${tenantId}/${planSetId}/${id}/${name}`;
    const bytes = await plumbingSheet(length, valves, planSetId === revisedId);
    expect((await setup.storage.from("plan-files").upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
    expect((await setup.from("plan_files").insert({
      id, tenant_id: tenantId, plan_set_id: planSetId, file_name: name, file_path: path, file_type: "application/pdf",
      file_size_bytes: bytes.length, file_hash: createHash("sha256").update(bytes).digest("hex"), page_count: 2,
    })).error).toBeNull();
  }

  await app.open(`/dashboard/affaires/${projectId}?view=dossier`);
  await screen.getByRole("link", "Plans", { exact: true }).click();
  await screen.getByRole("link", "Comparer les jeux de plans", { exact: true }).click();
  await screen.getByLabel("Jeu à comparer").selectOption({ value: revisedId });
  await screen.getByRole("button", "Afficher la comparaison", { exact: true }).click();
  await expect(screen.getByRole("button", /PLB-02_A\.pdf.*Non reçue/)).toBeVisible();
  await screen.getByRole("button", /PLB-01_A.pdf/).click();
  await screen.getByLabel("Ces indices ont servi au devis accepté").check();
  await expect(screen.getByRole("img", "Superposition", { exact: true })).toBeVisible();
  const previousPage = screen.getByLabel("Page de PLB-01_A.pdf");
  const revisedPage = screen.getByLabel("Page de PLB-01_B.pdf");
  const confirmProposal = screen.getByRole("button", "Confirmer le calage proposé", { exact: true });
  await previousPage.fill("2");
  await revisedPage.fill("2");
  await screen.getByRole("button", "Proposer un calage", { exact: true }).click();
  await expect(confirmProposal).toBeEnabled();
  await expect(screen.getByText(/Aucune différence visible à cette résolution/)).toBeVisible();
  await confirmProposal.click();
  await expect(screen.getByText("Pages et calage confirmés.", { exact: true })).toBeVisible();

  // Start the entry on the scan, then switch to the page that supports the new quantity.
  await screen.getByRole("button", "Relever un écart").click();
  await screen.getByLabel("Poste à examiner").selectOption({ value: pipeId });
  await screen.getByLabel(/Quantité révisée/).fill("32");
  const addRow = screen.getByRole("button", "Ajouter au tableau", { exact: true });
  await previousPage.fill("1");
  await revisedPage.fill("1");
  await expect(addRow).toBeDisabled();
  await expect(screen.getByRole("button", "Enregistrer la comparaison", { exact: true })).toBeDisabled();
  await expect(screen.getByText("Pages et calage confirmés.", { exact: true })).toHaveCount(0);
  await screen.getByRole("button", "Proposer un calage", { exact: true }).click();
  await expect(confirmProposal).toBeEnabled();
  await expect(screen.getByText(/Différences visibles à cette résolution/)).toBeVisible();
  const addedZone = screen.getByRole("group", "Localiser les écarts sur la superposition").getByRole("button", /ajout/).first();
  await addedZone.click();
  await expect(addedZone).toHaveAttribute("aria-pressed", "true");
  await confirmProposal.click();

  await expect(addRow).toBeDisabled();
  await screen.getByRole("button", "Utiliser la preuve affichée", { exact: true }).click();
  await expect(screen.getByLabel(/Quantité révisée/)).toHaveValue("32");
  await addRow.click();
  await screen.getByLabel(/Décision.*Conduite EF DN 50/).selectOption({ value: "retained" });

  for (const [id, quantity, denomination] of [[valveId, "4", "Vannes d’isolement"],
    [ouvrageId, "4", "Bloc sanitaire"]] as const) {
    await screen.getByRole("button", "Relever un écart").click();
    await screen.getByLabel("Poste à examiner").selectOption({ value: id });
    await screen.getByLabel(/Quantité révisée/).fill(quantity);
    await screen.getByRole("button", "Ajouter au tableau").click();
    await screen.getByLabel(new RegExp(`Décision.*${denomination}`)).selectOption({ value: "retained" });
  }
  await screen.getByRole("button", "Relever un écart").click();
  await screen.getByLabel("Poste à examiner").selectOption({ value: "new" });
  await screen.getByLabel("Libellé", { exact: true }).fill("Disconnecteur");
  await screen.getByLabel("Unité", { exact: true }).fill("u");
  await screen.getByLabel(/Quantité révisée/).fill("1");
  await screen.getByRole("button", "Ajouter au tableau").click();
  await screen.getByRole("link", "Plans", { exact: true }).click();
  const guard = screen.getByRole("alertdialog", "Quitter sans enregistrer ?");
  await expect(guard).toBeVisible();
  await guard.getByRole("button", "Rester", { exact: true }).click();
  await expect(screen.getByText(/\+220,00/)).toBeVisible();
  await screen.getByRole("button", "Enregistrer la comparaison").click();
  await expect(screen.getByText("Comparaison enregistrée", { exact: true })).toBeVisible();

  await app.open(`/dashboard/affaires/${projectId}/plans/comparer?devis=${versionId}&reference=${referenceId}&revision=${revisedId}`);
  await expect(screen.getByText(/\+220,00/)).toBeVisible();
  await screen.getByRole("button", "Modifier le poste · Disconnecteur", { exact: true }).click();
  await screen.getByLabel("Libellé", { exact: true }).fill("Disconnecteur DN 50");
  await screen.getByLabel(/Quantité révisée/).fill("2");
  await screen.getByRole("link", "Plans", { exact: true }).click();
  await expect(guard).toBeVisible();
  await guard.getByRole("button", "Rester", { exact: true }).click();
  await screen.getByRole("button", "Mettre à jour le poste").click();
  await expect(screen.getByRole("button", "Modifier le poste · Disconnecteur", { exact: true })).toHaveCount(0);
  await screen.getByLabel("Décision · Disconnecteur DN 50").selectOption({ value: "retained" });
  await screen.getByRole("button", "Enregistrer la comparaison").click();
  await expect(screen.getByText("Comparaison enregistrée", { exact: true })).toBeVisible();
  await screen.getByRole("button", /Voir la preuve.*Vannes/).click();
  await expect(screen.getByRole("img", "Superposition", { exact: true })).toBeVisible();
  await expect(screen.getByText("Pages et calage confirmés.", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", "Réinitialiser le calage", { exact: true })).toBeVisible();
  await expect(screen.getByText(/Différences visibles à cette résolution/)).toBeVisible();
  const download = await browser.waitForDownload(() => screen.getByRole("button", "Exporter les écarts (Excel)", { exact: true }).click());
  const workbook = XLSX.read(await readFile(await resolveDownload(download)));
  const exported = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["Écarts retenus"], { header: 1 });
  expect(exported.find(row => row[0] === "01.1 · Conduite EF DN 50")?.slice(6, 8)).toEqual([
    "PLB-01_A.pdf · p. 1", "PLB-01_B.pdf · p. 1",
  ]);
  expect(exported.find(row => row[0] === "Feuilles de référence sans correspondance")).toEqual(["Feuilles de référence sans correspondance", 1]);
  expect(exported.find(row => row[0] === "Solde HT des lignes chiffrées, avant remises du devis")).toEqual([
    "Solde HT des lignes chiffrées, avant remises du devis", "EUR", 220,
  ]);
  expect(exported.find(row => row[0] === "Disconnecteur DN 50")?.slice(0, 6)).toEqual(["Disconnecteur DN 50", "u", 0, 2, 2, "À chiffrer"]);
  await recordEvidence(army, "plan-comparison", { reference: 24, revised: 32, positiveCents: 46000, negativeCents: -24000, netCents: 22000 });
});

armyTest("TKPC02 reprendre un devis externe et valoriser un écart sans devis émis dans MergeOne", {
  session: "army", trace: "off", tags: ["critical", "takeoff-worker", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const setup = comparisonFixture();
  await app.open("/dashboard/affaires");
  const { tenantId, userId } = await signUpWorkerOwner({ app, screen, browser, army }, "PR");
  const projectId = randomUUID();
  expect((await setup.from("estimate_projects").insert({
    id: projectId, tenant_id: tenantId, user_id: userId, name: `${army.runPrefix} reprise fictive`,
  })).error).toBeNull();
  (army.ownedTakeoffAffaires ??= []).push(projectId);
  const referenceId = randomUUID(), revisedId = randomUUID();
  for (const [planSetId, index, length] of [[referenceId, "A", 24], [revisedId, "B", 32]] as const) {
    expect((await setup.from("plan_sets").insert({
      id: planSetId, tenant_id: tenantId, project_id: projectId, name: `Indice ${index}`,
    })).error).toBeNull();
    (army.ownedPlanSets ??= []).push({ projectId, planSetId, tenantId });
    const id = randomUUID(), name = `PLB-01_${index}.pdf`;
    const storage = `${tenantId}/${planSetId}/${id}/${name}`;
    const bytes = await plumbingSheet(length, 4, false);
    expect((await setup.storage.from("plan-files").upload(storage, bytes, { contentType: "application/pdf" })).error).toBeNull();
    expect((await setup.from("plan_files").insert({
      id, tenant_id: tenantId, plan_set_id: planSetId, file_name: name, file_path: storage, file_type: "application/pdf",
      file_size_bytes: bytes.length, file_hash: createHash("sha256").update(bytes).digest("hex"), page_count: 2,
    })).error).toBeNull();
  }

  const dir = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(dir, { recursive: true });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["Désignation", "Unité", "Qté", "PU HT"], ["Tube fictif", "m", 24, 45], ["Tube fictif", "m", 24, 50],
  ]), "Lot plomberie");
  const file = path.join(dir, "Vente.xlsx");
  await writeFile(file, XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
  await app.open(`/dashboard/affaires/${projectId}?view=dossier`);
  await waitForHydration(browser);
  await screen.getByRole("button", "Ajouter des pièces", { exact: true }).click();
  await screen.getByRole("dialog", "Ajouter des documents", { exact: true })
    .getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(file);
  await expect.poll(async () => (await setup.from("affaire_intake_documents").select("file_name").eq("project_id", projectId)).data)
    .toEqual([{ file_name: "Vente.xlsx" }]);
  await app.open(`/dashboard/affaires/${projectId}?view=dossier#intake`);
  const drawer = screen.getByRole("dialog", "Documents du dossier", { exact: true });
  await drawer.getByLabel("Catégorie de Vente.xlsx").selectOption({ label: "Devis accepté" });
  await drawer.getByRole("button", "Valider", { exact: true }).click();
  await drawer.getByRole("link", "Reprendre le devis").click();
  await expect(screen.getByLabel("PU HT 1", { exact: true })).toHaveValue("45");
  await screen.getByLabel("Montant HT vendu").fill("2270");
  const confirm = screen.getByLabel(/Je confirme que le client/);
  await expect(confirm).toBeDisabled();
  await screen.getByLabel("Remise globale HT").fill("10");
  await confirm.check();
  await screen.getByRole("button", "Figer la référence").click();
  await expect(screen.getByText(/Référence figée/)).toBeVisible();
  await browser.reload();
  await expect(screen.getByRole("button", "Figer la référence")).toHaveCount(0);
  await screen.getByRole("link", "Comparer les jeux de plans", { exact: true }).click();
  await screen.getByLabel("Jeu de référence").selectOption({ value: referenceId });
  await screen.getByLabel("Jeu à comparer").selectOption({ value: revisedId });
  await screen.getByRole("button", "Afficher la comparaison").click();
  await screen.getByLabel("Ces indices ont servi au devis accepté").check();
  await expect(screen.getByRole("img", "Superposition", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Confirmer les pages et le calage").click();
  await screen.getByRole("button", "Relever un écart").click();
  await screen.getByLabel("Poste à examiner").selectOption({ label: "1 · Tube fictif · 24 m" });
  await screen.getByLabel(/Quantité révisée/).fill("32");
  await screen.getByRole("button", "Ajouter au tableau").click();
  await screen.getByLabel(/Décision.*1 · Tube fictif/).selectOption({ value: "retained" });
  await screen.getByRole("button", "Enregistrer la comparaison").click();
  await expect(screen.getByText("Comparaison enregistrée", { exact: true })).toBeVisible();
  await browser.reload();
  await expect(screen.getByRole("cell", /\+360,00/)).toBeVisible();
  expect((await setup.from("estimate_versions").select("id").eq("project_id", projectId)).data).toEqual([]);
  await recordEvidence(army, "external-quote", { soldCents: 227000, discountCents: 1000, impactCents: 36000 });
});

armyTest("TKPC03 reconnaître une offre classée DPGF sans présumer la vente", {
  session: "army", trace: "off", tags: ["critical", "takeoff-worker", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army }) => {
  const setup = comparisonFixture();
  await app.open("/dashboard/affaires");
  const { tenantId, userId } = await signUpWorkerOwner({ app, screen, browser, army }, "CO");
  const projectId = randomUUID();
  expect((await setup.from("estimate_projects").insert({
    id: projectId, tenant_id: tenantId, user_id: userId, name: `${army.runPrefix} offre fictive`,
  })).error).toBeNull();
  (army.ownedTakeoffAffaires ??= []).push(projectId);
  const dir = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(dir, { recursive: true });
  const pdf = await PDFDocument.create();
  // Drawing order differs from visual order. A long reference list precedes the title in the text stream.
  const cover = pdf.addPage();
  for (let i = 1; i <= 42; i++) {
    cover.drawText(`Plan fictif ${i} - Local technique et distribution du lot`, { x: 45, y: 600 - 12 * i, size: 9 });
  }
  cover.drawText("Référence devis Q-42", { x: 45, y: 620, size: 12 });
  cover.drawText("INFORMATIONS DE L'OFFRE", { x: 45, y: 650, size: 12 });
  cover.drawText("PROPOSITION COMMERCIALE", { x: 45, y: 710, size: 15 });
  pdf.addPage().drawText("DPGF - Désignation Quantité PU HT Total HT", { x: 45, y: 680, size: 12 });
  const file = path.join(dir, "Lot_42.pdf");
  await writeFile(file, await pdf.save());
  const page = `/dashboard/affaires/${projectId}?view=dossier`;
  await app.open(page);
  await waitForHydration(browser);
  // An empty dossier already displays the drop surface.
  await screen.getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(file);
  const stored = async () => (await setup.from("affaire_intake_documents").select("document_kind,classification_source,upload_status")
    .eq("project_id", projectId).eq("file_name", "Lot_42.pdf").single()).data;
  await expect.poll(async () => (await stored())?.upload_status).toBe("uploaded");
  // Leave the deposit page before seeding the historical analysis. A hash-only
  // navigation would keep the pre-analysis document in the mounted drawer.
  await app.open("/dashboard/affaires");
  expect((await setup.from("affaire_intake_documents").update({
    classification_status: "classified", classification_source: "ai", document_kind: "dpgf",
    confidence: 0.86, document_priority: "primary", classified_at: new Date().toISOString(),
  }).eq("project_id", projectId).eq("file_name", "Lot_42.pdf")).error).toBeNull();

  expect(await stored()).toMatchObject({ document_kind: "dpgf", classification_source: "ai" });
  await app.open(`/dashboard/affaires/${projectId}?view=overview#intake`);
  const drawer = screen.getByRole("dialog", "Documents du dossier", { exact: true });
  await expect(drawer.getByRole("button", /^À vérifier\s*1$/)).toBeVisible();
  const choice = drawer.getByLabel("Catégorie de Lot_42.pdf");
  await expect(choice).toHaveValue("commercial_quote");
  await expect(drawer.getByText(/Offre commerciale repérée en première page/)).toBeVisible();
  await expect(drawer.getByText(/86\s*%/)).toHaveCount(0);
  await expect(drawer.getByRole("button", "Importer cette DPGF")).toHaveCount(0);
  expect(await stored()).toMatchObject({ document_kind: "dpgf", classification_source: "ai" });
  await drawer.getByRole("button", "Valider", { exact: true }).click();
  await expect.poll(async () => (await stored())?.document_kind).toBe("commercial_quote");
  await drawer.getByRole("button", /^Tous\s*1$/).click();
  await expect(drawer.getByRole("link", "Reprendre le devis")).toHaveCount(0);
  await choice.selectOption({ label: "Devis accepté" });
  await drawer.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(drawer.getByRole("link", "Reprendre le devis")).toBeVisible();
  expect(await stored()).toMatchObject({ document_kind: "accepted_quote", classification_source: "manual" });
  await recordEvidence(army, "commercial-offer", { previous: "dpgf", suggested: "commercial_quote", confirmed: "accepted_quote" });
});
