import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { createClient } from "@supabase/supabase-js";
import { expect } from "e2e";
import { concatTransformationMatrix, PDFDocument, rgb } from "pdf-lib";
import * as XLSX from "xlsx";

import { planComparisonDraftSchema, type ComparisonAnchors } from "@/lib/affaires/plan-set-comparison";
import { engine1VersionsSql } from "@/test/engine1-version-fixtures";
import { allowOwnedManualEstimateStatus, apiRequest, armyTest, readEstimate, recordEvidence, resolveDownload } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpWorkerOwner } from "../takeoff/worker-support";
import { querySql } from "./calculation-gate-support";
import { takeLease } from "./engine-v3-creators-support";

// PDF coordinates start at the bottom left. The scan and the stored landmarks start at the top left.
const angle = 4 * Math.PI / 180;
const a = 0.93 * Math.cos(angle), b = 0.93 * Math.sin(angle);
const offsetX = 308 - 300 * a + 200 * b, offsetY = 204 - 300 * b - 200 * a;

function registrationError([from, to, other, target]: ComparisonAnchors) {
  // Test three independent points, in pixels at the 1800 × 1200 comparison resolution.
  const dx = (other.x - from.x) * 600, dy = (other.y - from.y) * 400;
  const u = (target.x - to.x) * 600, v = (target.y - to.y) * 400;
  const real = (dx * u + dy * v) / (dx * dx + dy * dy);
  const imag = (dx * v - dy * u) / (dx * dx + dy * dy);
  return Math.max(...[[58, 60], [485, 278], [80, 322]].map(([x, y]) => {
    const rx = x - 600 * from.x, ry = 400 - y - 400 * from.y;
    return 3 * Math.hypot(
      600 * to.x + real * rx - imag * ry - (a * x - b * y + offsetX),
      400 * to.y + imag * rx + real * ry - (400 - (b * x + a * y + offsetY)),
    );
  }));
}

async function plumbingSheet(length: number, valveCount: number, shifted: boolean, includeRotation = false) {
  const document = await PDFDocument.create();
  if (includeRotation) await drawPair(document, length, valveCount, shifted, true);
  await drawPair(document, length, valveCount, shifted, false);
  if (includeRotation) await drawScan(document, shifted, true, shifted ? "C" : "B");
  return document.save({ useObjectStreams: false });
}

async function drawPair(document: PDFDocument, length: number, valveCount: number, shifted: boolean, rotation: boolean) {
  const page = document.addPage([600, 400]);
  if (rotation && shifted) page.pushOperators(concatTransformationMatrix(a, b, -b, a, offsetX, offsetY));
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
  if (shifted && !rotation) page.translateContent(12, 8);

  await drawScan(document, shifted, rotation, "B");
}

// Transform the scan itself. Typesetting again with a rotated font would produce
// different ink on some runners even though the label did not change.
async function drawScan(document: PDFDocument, shifted: boolean, rotation: boolean, suffix: "B" | "C") {
  const pixels = rotation ? 3 : 1;
  const scan = createCanvas(600 * pixels, 400 * pixels);
  const pen = scan.getContext("2d");
  pen.scale(pixels, pixels);
  pen.fillStyle = "white";
  pen.fillRect(0, 0, 600, 400);
  pen.lineWidth = 2;
  for (const [x, y, w, h] of [[30, 40, 510, 330], [58, 60, 91, 73], [225, 85, 145, 38], [390, 180, 95, 98], [80, 278, 127, 44]]) {
    pen.strokeRect(x, y, w, h);
  }
  pen.font = "14px sans-serif";
  pen.fillStyle = "black";
  pen.fillText("Local technique " + suffix, 68, 87);
  let raster = scan;
  if (rotation && shifted) {
    raster = createCanvas(scan.width, scan.height);
    const target = raster.getContext("2d");
    target.fillStyle = "white";
    target.fillRect(0, 0, raster.width, raster.height);
    target.translate(308 * pixels, 196 * pixels);
    target.rotate(-angle);
    target.scale(0.93, 0.93);
    target.drawImage(scan, -scan.width / 2, -scan.height / 2);
  }
  const image = await document.embedPng(await raster.encode("png"));
  const scanPage = document.addPage([600, 400]);
  scanPage.drawImage(image, { x: shifted && !rotation ? 12 : 0, y: shifted && !rotation ? 8 : 0, width: 600, height: 400 });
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
  await querySql(engine1VersionsSql([{
    id: versionId, tenant_id: tenantId, project_id: projectId, version_number: 1, title: "Plomberie fictive",
    total_ht_cents: 210000, total_tax_cents: 42000, total_ttc_cents: 252000,
  }]));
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
    const bytes = await plumbingSheet(length, valves, planSetId === revisedId, true);
    expect((await setup.storage.from("plan-files").upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
    expect((await setup.from("plan_files").insert({
      id, tenant_id: tenantId, plan_set_id: planSetId, file_name: name, file_path: path, file_type: "application/pdf",
      file_size_bytes: bytes.length, file_hash: createHash("sha256").update(bytes).digest("hex"), page_count: 5,
    })).error).toBeNull();
  }

  await app.open(`/dashboard/affaires/${projectId}?view=dossier`);
  // A dossier without a piece keeps the link in sight; it moves to « Plus » with the first one.
  await screen.getByRole("link", "Plans", { exact: true }).click();
  await screen.getByRole("link", "Comparer les jeux de plans", { exact: true }).click();
  await screen.getByLabel("Jeu à comparer").selectOption({ value: revisedId });
  await screen.getByRole("button", "Afficher la comparaison", { exact: true }).click();
  const selection = screen.getByRole("button", /Modifier la sélection/);
  await expect(selection).toHaveAttribute("aria-expanded", "false");
  await selection.click();
  await expect(screen.getByLabel("Jeu à comparer")).toHaveValue(revisedId);
  await selection.click();
  await expect(screen.getByRole("button", /PLB-02_A\.pdf.*Non reçue/)).toBeVisible();
  await screen.getByRole("button", /PLB-01_A.pdf/).click();
  await screen.getByLabel("Ces indices ont servi au devis accepté").check();
  await expect(screen.getByRole("img", "Superposition", { exact: true })).toBeVisible();
  const previousPage = screen.getByLabel("Page de PLB-01_A.pdf");
  const revisedPage = screen.getByLabel("Page de PLB-01_B.pdf");
  const confirmProposal = screen.getByRole("button", "Confirmer le calage proposé", { exact: true });
  // Keep the translation-only control on both the original drawing and its unchanged scan.
  for (const sheet of ["3", "4"]) {
    await previousPage.fill(sheet);
    await revisedPage.fill(sheet);
    await screen.getByRole("button", "Proposer un calage", { exact: true }).click();
    await expect(confirmProposal).toBeEnabled();
    await expect(screen.getByText(sheet === "4" ? /Aucune différence visible/ : /Différences visibles/)).toBeVisible();
    await confirmProposal.click();
  }
  const start = performance.now();
  await previousPage.fill("2");
  await revisedPage.fill("2");
  await screen.getByRole("button", "Proposer un calage", { exact: true }).click();
  await expect(confirmProposal).toBeEnabled();
  await expect(screen.getByText(/Aucune différence visible à cette résolution/)).toBeVisible();
  await confirmProposal.click();
  await expect(screen.getByText("Pages et calage confirmés.", { exact: true })).toBeVisible();

  const scanMs = performance.now() - start;
  const zones = screen.getByRole("group", "Localiser les écarts sur la superposition");
  const scanFalseZones = await zones.getByRole("button").count();
  expect(scanFalseZones).toBe(0);
  await expect(screen.getByRole("button", /PLB-01_A.pdf.*p. 2 → p. 2 · Calage confirmé/)).toBeVisible();
  const calibration = screen.getByRole("button", "Réglages du calage", { exact: true });
  await expect(calibration).toHaveAttribute("aria-expanded", "false");
  await app.screenshot("TKPC01-scan");
  await calibration.click();
  const marks = screen.getByRole("button", "Voir les deux repères", { exact: true });
  const raw = screen.getByRole("button", "Voir les écarts bruts", { exact: true });
  await marks.click();
  await expect(marks).toHaveAttribute("aria-pressed", "true");
  await raw.click();
  // Identical rasters need not have visible sampling fringes. Check raw edits on page 5.
  await expect(screen.getByText(/· Écarts bruts$/)).toBeVisible();
  await expect(screen.getByText(/visibles? à cette résolution/)).toBeVisible();
  await expect(raw).toHaveAttribute("aria-pressed", "true");
  await raw.click();
  await expect(screen.getByText(/Aucune différence visible à cette résolution/)).toBeVisible();
  await expect(screen.getByText("Pages et calage confirmés.", { exact: true })).toBeVisible();
  await marks.click();
  await calibration.click();
  // Start the entry on the scan, then switch to the page that supports the new quantity.
  await screen.getByRole("button", "Relever un écart").click();
  await screen.getByLabel("Poste à examiner").selectOption({ value: pipeId });
  await screen.getByLabel(/Quantité révisée/).fill("32");
  const addRow = screen.getByRole("button", "Ajouter au tableau", { exact: true });
  const drawingStart = performance.now();
  await previousPage.fill("1");
  await revisedPage.fill("1");
  await expect(addRow).toBeDisabled();
  await expect(screen.getByRole("button", "Enregistrer la comparaison", { exact: true })).toBeDisabled();
  await expect(screen.getByText("Pages et calage confirmés.", { exact: true })).toHaveCount(0);
  await screen.getByRole("button", "Proposer un calage", { exact: true }).click();
  await expect(confirmProposal).toBeEnabled();
  await expect(screen.getByText(/Différences visibles à cette résolution/)).toBeVisible();
  const drawingMs = performance.now() - drawingStart;
  await screen.getByRole("img", "Superposition", { exact: true }).scrollIntoView();
  await app.screenshot("TKPC01-proposal");
  // The added length crosses the middle column and the two removed valves are inside it.
  const addedZone = zones.getByRole("button", "Centre · ajout, retrait", { exact: true });
  await expect(zones.getByRole("button", /^(Haut|Bas|Milieu gauche)/)).toHaveCount(0);
  await expect(zones.getByRole("button", /couleur/)).toHaveCount(0);
  // A black label must stay visible and neutral, even on a runner using LCD text.
  const textVisible = await browser.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('section[aria-labelledby="plan-comparison-reader"] canvas[hidden]');
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return false;
    const scale = canvas.width / 600;
    const { data } = context.getImageData(68 * scale, 306 * scale, 76 * scale, 18 * scale);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) return false;
      if (data[i] < 128) dark++;
    }
    return dark > 20;
  });
  expect(textVisible).toBe(true);
  await addedZone.click();
  await expect(addedZone).toHaveAttribute("aria-pressed", "true");
  await confirmProposal.click();
  await screen.getByRole("img", "Superposition", { exact: true }).scrollIntoView();
  await app.screenshot("TKPC01-drawing");
  const original = await readEstimate(browser, versionId);
  expect(original.items.find(item => item.id === pipeId)?.quantity).toBe(24);
  expect(original.items.find(item => item.id === valveId)?.quantity).toBe(6);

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
  await calibration.click();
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
  const { data: saved } = await setup.from("affaire_plan_comparisons").select("decisions").eq("project_id", projectId).single();
  const pipe = planComparisonDraftSchema.parse(saved?.decisions).rows.find(row => row.id === pipeId);
  expect(pipe).toMatchObject({ quantity: 32, decision: "retained" });
  if (!pipe?.proof.anchors) throw new Error("Les repères du calage confirmé manquent sur la preuve.");
  const maxErrorPx = registrationError(pipe.proof.anchors);
  expect(maxErrorPx).toBeLessThan(2);
  // Page 5 has the same transformation as page 2, with a single real edit at the upper left.
  await previousPage.fill("5");
  await revisedPage.fill("5");
  await screen.getByRole("button", "Proposer un calage", { exact: true }).click();
  await expect(confirmProposal).toBeEnabled();
  await expect(zones.getByRole("button")).toHaveCount(1);
  await expect(zones.getByRole("button", "Haut gauche · ajout, retrait", { exact: true })).toBeVisible();
  await screen.getByRole("img", "Superposition", { exact: true }).scrollIntoView();
  await app.screenshot("TKPC01-letter");
  await calibration.click();
  await raw.click();
  await expect(screen.getByText(/· Écarts bruts$/)).toBeVisible();
  await expect(screen.getByText(/Différences visibles à cette résolution/)).toBeVisible();
  await recordEvidence(army, "plan-comparison", { reference: 24, revised: 32, positiveCents: 46000, negativeCents: -24000,
    netCents: 22000, scanFalseZones, letterZone: "Haut gauche", scanMs, drawingMs, maxErrorPx, anchors: pipe.proof.anchors });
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
  const plans: string[] = [];
  for (const [planSetId, index, length] of [[referenceId, "A", 24], [revisedId, "B", 32]] as const) {
    expect((await setup.from("plan_sets").insert({
      id: planSetId, tenant_id: tenantId, project_id: projectId, name: `Indice ${index}`,
    })).error).toBeNull();
    (army.ownedPlanSets ??= []).push({ projectId, planSetId, tenantId });
    const id = randomUUID(), name = `PLB-01_${index}.pdf`;
    plans.push(id);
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
  await app.open(`/dashboard/affaires/${projectId}/plans`);
  await screen.getByRole("button", "Plans par contenu 2", { exact: true }).click();
  await expect(screen.getByText("Comparer les dessins sans chiffrage", { exact: true })).toBeVisible();
  await screen.getByLabel("Plan de départ").selectOption({ value: plans[0] });
  await screen.getByLabel("Version de travail").selectOption({ value: plans[1] });
  await expect(screen.getByRole("img", "Superposition", { exact: true })).toBeVisible();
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

armyTest("TKPC04 reprendre un devis PDF et justifier +260 EUR entre deux indices d’un même jeu", {
  session: "army", trace: "off", tags: ["critical", "takeoff-worker", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const setup = comparisonFixture();
  await app.open("/dashboard/affaires");
  const { tenantId, userId } = await signUpWorkerOwner({ app, screen, browser, army }, "PR");
  const projectId = randomUUID(), planSetId = randomUUID();
  expect((await setup.from("estimate_projects").insert({
    id: projectId, tenant_id: tenantId, user_id: userId, name: `${army.runPrefix} reprise PDF fictive`,
  })).error).toBeNull();
  (army.ownedTakeoffAffaires ??= []).push(projectId);
  expect((await setup.from("plan_sets").insert({
    id: planSetId, tenant_id: tenantId, project_id: projectId, name: "Plans import",
  })).error).toBeNull();
  (army.ownedPlanSets ??= []).push({ projectId, planSetId, tenantId });
  const sheets: string[] = [];
  for (const [index, length, second] of [["0", 24, 24], ["A", 32, 22]] as const) {
    const id = randomUUID(), name = `TIL_EXE_FLU_PLN_512_TIL_ZA_SS1_4403_${index} - Plan de local Ouest.pdf`;
    const storage = `${tenantId}/${planSetId}/${id}/${index}.pdf`;
    const pdf = await PDFDocument.create();
    await drawPair(pdf, length, 4, false, false);
    pdf.getPage(0).drawLine({ start: { x: 100, y: 210 }, end: { x: 100 + second * 10, y: 210 }, thickness: 2 });
    const bytes = await pdf.save();
    expect((await setup.storage.from("plan-files").upload(storage, bytes, { contentType: "application/pdf" })).error).toBeNull();
    expect((await setup.from("plan_files").insert({
      id, tenant_id: tenantId, plan_set_id: planSetId, file_name: `${index}.pdf`, file_path: storage,
      file_type: "application/pdf", metadata: { original_file_name: name },
      file_size_bytes: bytes.length, file_hash: null, page_count: null,
    })).error).toBeNull();
    sheets.push(id);
  }
  const dir = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(dir, { recursive: true });
  const quote = await PDFDocument.create();
  const page = quote.addPage();
  const quoteRows = [
    { y: 780, cells: ["Désignation", "Commentaire", "Qté", "U", "P.U.", "Prix total"] },
    { y: 768, cells: ["Plomberie"] },
    { y: 756, cells: ["Tube aller", "", "24", "m", "45,00", "1 080,00"] },
    { y: 744, cells: ["hors gaine"] },
    { y: 732, cells: ["avec raccords"] },
    { y: 698, cells: ["Tube retour", "", "24", "m", "50,00", "1 200,00"] },
    { y: 686, cells: ["en gaine"] },
    { y: 674, cells: ["avec isolation"] },
    { y: 649, cells: ["Raccord optionnel", "", "0", "u", "18,00", "0,00"] },
    { y: 624, cells: ["Collecteur existant", "", "", "PM", "", "0,00"] },
    { y: 578, cells: ["Total HT", "", "", "", "", "2 280,00"] },
  ];
  quoteRows.forEach(({ y, cells }) => cells.forEach((value, j) => {
    if (value) page.drawText(value, { x: [20, 230, 315, 355, 410, 496][j], y, size: 9 });
  }));
  const recap = quote.addPage();
  [
    ["Total général HT", "2 280,00 €"],
    ["Remise commerciale", "-10,00 €"],
    ["Total général après remise HT", "2 270,00 €"],
  ].forEach(([label, amount], i) => {
    const y = 700 - i * 25;
    recap.drawText(label, { x: 20, y, size: 10 });
    recap.drawText(amount, { x: 470, y, size: 10 });
  });
  const file = path.join(dir, "Vente fictive.pdf");
  await writeFile(file, await quote.save());
  await app.open(`/dashboard/affaires/${projectId}?view=dossier`);
  await waitForHydration(browser);
  await screen.getByRole("button", "Ajouter des pièces", { exact: true }).click();
  await screen.getByRole("dialog", "Ajouter des documents", { exact: true })
    .getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(file);
  await expect.poll(async () => (await setup.from("affaire_intake_documents").select("file_name,upload_status").eq("project_id", projectId)).data)
    .toEqual([{ file_name: "Vente fictive.pdf", upload_status: "uploaded" }]);
  await app.open(`/dashboard/affaires/${projectId}?view=dossier#intake`);
  const drawer = screen.getByRole("dialog", "Documents du dossier", { exact: true });
  await drawer.getByRole("button", "Tous", { exact: true }).click();
  await drawer.getByLabel("Catégorie de Vente fictive.pdf").selectOption({ label: "Devis accepté" });
  await drawer.getByRole("button", "Valider", { exact: true }).click();
  await drawer.getByRole("link", "Reprendre le devis").click();
  await expect(screen.getByLabel("PU HT 1", { exact: true })).toHaveValue("45,00");
  await expect(screen.getByLabel("PU HT 2", { exact: true })).toHaveValue("50,00");
  await expect(screen.getByLabel("Poste 1", { exact: true })).toHaveValue("Tube aller hors gaine avec raccords");
  await app.open(await browser.evaluate(() => window.location.pathname));
  await screen.getByRole("button", "Consulter l’original", { exact: true }).click();
  const preview = screen.getByRole("dialog", "Vente fictive.pdf", { exact: true });
  await expect(preview.getByRole("button", "Agrandir le PDF", { exact: true })).toBeEnabled();
  const previewGeometry = () => browser.evaluate(() => {
    const region = document.querySelector<HTMLElement>('[role="dialog"] [aria-label="Aperçu PDF"]')!;
    const box = region.getBoundingClientRect();
    return { top: region.scrollTop, overflow: region.scrollHeight - region.clientHeight,
      x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await expect.poll(async () => (await previewGeometry()).overflow).toBeGreaterThan(100);
  const viewport = await previewGeometry();
  await browser.mouse.move(viewport.x, viewport.y);
  await browser.mouse.wheel(0, 130);
  await expect.poll(async () => (await previewGeometry()).top).toBeGreaterThan(viewport.top);
  await expect(preview.getByRole("button", "100 %", { exact: true })).toBeVisible();
  await preview.getByRole("button", "Fermer", { exact: true }).click();
  await screen.getByRole("button", "3 lignes importées", { exact: true }).click();
  await expect(screen.getByText("Tube aller hors gaine avec raccords", { exact: true })).toBeVisible();
  await screen.getByRole("button", /^Notes de périmètre hors total HT/).click();
  await expect(screen.getByRole("heading", "Plomberie", { exact: true })).toBeVisible();
  const note = screen.getByRole("listitem").filter({ hasText: "Collecteur existant" });
  await expect(note).toContainText("PM");
  await note.getByRole("button", /^P\. 1 · ligne /).click();
  await expect(preview.getByRole("img", "Vente fictive.pdf — page 1", { exact: true })).toBeVisible();
  await preview.getByRole("button", "Fermer", { exact: true }).click();
  await expect(screen.getByLabel("Montant HT vendu")).toHaveValue("2270,00");
  await expect(screen.getByLabel("Remise globale HT")).toHaveValue("10,00");
  await screen.getByRole("button", "P. 2 · ligne 3", { exact: true }).click();
  await expect(preview.getByRole("img", "Vente fictive.pdf — page 2", { exact: true })).toBeVisible();
  await preview.getByRole("button", "Fermer", { exact: true }).click();
  const accepted = screen.getByLabel(/Je confirme que le client/);
  await expect(accepted).toBeDisabled();
  await screen.getByRole("button", /Écarter les 1 postes/).click();
  await expect(accepted).toBeDisabled();
  await screen.getByLabel(/^Rapprocher P\./).selectOption({ label: "Hors prestation vendue" });
  await expect(accepted).toBeDisabled();
  await screen.getByLabel(/^Motif pour P\./).fill("Option non vendue");
  await accepted.check();
  await screen.getByRole("button", "Figer la référence").click();
  await expect(screen.getByText(/Référence figée/)).toBeVisible();
  await expect(note.getByRole("link", /^P\. 1 · ligne /)).toHaveAttribute("href", /#page=1$/);
  const frozen = async () => (await setup.from("affaire_accepted_quotes").select("lines,total_ht_cents")
    .eq("project_id", projectId).single()).data;
  const reference = await frozen();
  expect(reference?.total_ht_cents).toBe(227000);
  await screen.getByRole("link", "Comparer les jeux de plans", { exact: true }).click();
  const referenceFile = screen.getByLabel("PDF de référence", { exact: true });
  const revisedFile = screen.getByLabel("PDF révisé", { exact: true });
  await referenceFile.selectOption({ value: sheets[0] });
  await revisedFile.selectOption({ value: sheets[0] });
  await screen.getByRole("button", "Afficher la comparaison").click();
  await expect(screen.getByText("Choisissez deux PDF distincts.")).toBeVisible();
  await revisedFile.selectOption({ value: sheets[1] });
  await screen.getByRole("button", "Afficher la comparaison").click();
  await screen.getByLabel("Ces indices ont servi au devis accepté").check();
  await expect(screen.getByRole("img", "Superposition", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Confirmer les pages et le calage").click();
  for (const [ordinal, side, details, quantity] of [
    [1, "aller", "hors gaine avec raccords", "32"], [2, "retour", "en gaine avec isolation", "22"],
  ] as const) {
    await screen.getByRole("button", "Relever un écart").click();
    await screen.getByLabel("Poste à examiner").selectOption({ label: `${ordinal} · Tube ${side} ${details} · 24 m` });
    await screen.getByLabel(/Quantité révisée/).fill(quantity);
    await screen.getByRole("button", "Ajouter au tableau").click();
    const decision = screen.getByLabel(new RegExp(`Décision.*Tube ${side}`));
    await expect(decision).toHaveValue("pending");
    await decision.selectOption({ value: "retained" });
  }
  await screen.getByRole("button", "Enregistrer la comparaison").click();
  await expect(screen.getByText("Comparaison enregistrée", { exact: true })).toBeVisible();
  // Populating the copy's cached pagination after the comparison must not change its identity.
  expect((await setup.from("plan_files").update({ page_count: 1 }).in("id", sheets)).error).toBeNull();
  await browser.reload();
  await screen.getByRole("button", /Voir la preuve.*Tube retour/).click();
  await expect(screen.getByText("Pages et calage confirmés.", { exact: true })).toBeVisible();
  const download = await browser.waitForDownload(() => screen.getByRole("button", "Exporter les écarts (Excel)", { exact: true }).click());
  const workbook = XLSX.read(await readFile(await resolveDownload(download)));
  const exported = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["Écarts retenus"], { header: 1 });
  expect(exported.find(row => row[0] === "Solde HT des lignes chiffrées, avant remises du devis")?.[2]).toBe(260);
  expect(exported.find(row => row[0] === "1 · Tube aller hors gaine avec raccords")?.[5]).toBe(360);
  const reduction = exported.find(row => row[0] === "2 · Tube retour en gaine avec isolation");
  expect(reduction?.[5]).toBe(-100);
  expect(reduction?.[6]).toMatch(/4403_0.*p\. 1/);
  expect(reduction?.[7]).toMatch(/4403_A.*p\. 1/);
  expect(reduction?.[8]).toMatch(/^P\. 1 /);
  expect(reduction?.[9]).toBe(50);
  expect(await frozen()).toEqual(reference);
  expect((await setup.from("estimate_versions").select("id").eq("project_id", projectId)).data).toEqual([]);
  await recordEvidence(army, "pdf-single-set-comparison", { plusCents: 36000, minusCents: -10000, netCents: 26000, unchangedQuote: true });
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
  await drawer.getByRole("button", "Tous", { exact: true }).click();
  await expect(drawer.getByRole("link", "Reprendre le devis")).toHaveCount(0);
  await choice.selectOption({ label: "Devis accepté" });
  await drawer.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(drawer.getByRole("link", "Reprendre le devis")).toBeVisible();
  expect(await stored()).toMatchObject({ document_kind: "accepted_quote", classification_source: "manual" });
  await recordEvidence(army, "commercial-offer", { previous: "dpgf", suggested: "commercial_quote", confirmed: "accepted_quote" });
});
