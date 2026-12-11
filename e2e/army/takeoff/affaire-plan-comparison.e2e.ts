import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { expect } from "e2e";
import { PDFDocument, rgb } from "pdf-lib";
import * as XLSX from "xlsx";

import { buildCanonicalEstimateSealPayload, computeEstimateSealHash, CURRENT_ESTIMATE_SEAL_PAYLOAD_VERSION } from "@/lib/estimates/estimate-seal";

import { armyTest, recordEvidence, resolveDownload } from "../critical/fixtures";
import { signUpWorkerOwner } from "./worker-support";

async function plumbingSheet(length: number, valveCount: number) {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 400]);
  page.drawRectangle({ x: 30, y: 30, width: 540, height: 340, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  page.drawLine({ start: { x: 100, y: 250 }, end: { x: 100 + 10 * length, y: 250 }, thickness: 2 });
  for (let index = 0; index < valveCount; index++) {
    page.drawCircle({ x: 100 + index * 45, y: 160, size: 5, borderWidth: 2 });
  }
  return document.save({ useObjectStreams: false });
}

armyTest("TKPC01 compare an accepted estimate with a partial PDF delivery and save the priced changes", {
  session: "army", trace: "off", tags: ["critical", "takeoff-worker", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (process.env.E2E_ARMY_TAKEOFF_WORKER !== "1" || !key
    || !["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname)
    || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST) {
    throw new Error("The comparison fixture requires the owned local stack.");
  }
  const setup = createClient(backend.origin, key, { auth: { persistSession: false, autoRefreshToken: false } });
  await app.open("/dashboard/affaires");
  const { tenantId, userId } = await signUpWorkerOwner({ app, screen, browser, army }, "PC");
  const projectId = randomUUID(), versionId = randomUUID();
  const referenceId = randomUUID(), revisedId = randomUUID();
  const sectionId = randomUUID(), pipeId = randomUUID(), valveId = randomUUID();
  expect((await setup.from("estimate_projects").insert({
    id: projectId, tenant_id: tenantId, user_id: userId, name: `${army.runPrefix} comparaison fictive`,
  })).error).toBeNull();
  army.ownedEstimates.push({ projectId, versionId });
  expect((await setup.from("estimate_versions").insert({
    id: versionId, tenant_id: tenantId, project_id: projectId, version_number: 1, title: "Plomberie fictive", calc_engine_version: 1,
    total_ht_cents: 180000, total_tax_cents: 36000, total_ttc_cents: 216000,
  })).error).toBeNull();
  expect((await setup.from("estimate_items").insert({
    id: sectionId, tenant_id: tenantId, version_id: versionId, item_type: "section", position: 0, title: "Lot plomberie",
  })).error).toBeNull();
  expect((await setup.from("estimate_items").insert([
    { id: pipeId, tenant_id: tenantId, version_id: versionId, parent_id: sectionId, item_type: "line", title: "Conduite EF DN 50",
      position: 0, quantity: 24, description: "m", unit_price_ht_cents: 4500, pu_ht_cents: 4500, tax_rate_bp: 2000,
      k_fo: 1, h_mo: 0, k_mo: 1, line_total_ht_cents: 108000, line_tax_cents: 21600, line_total_ttc_cents: 129600 },
    { id: valveId, tenant_id: tenantId, version_id: versionId, parent_id: sectionId, item_type: "line", title: "Vannes d’isolement",
      position: 1, quantity: 6, description: "u", unit_price_ht_cents: 12000, pu_ht_cents: 12000, tax_rate_bp: 2000,
      k_fo: 1, h_mo: 0, k_mo: 1, line_total_ht_cents: 72000, line_tax_cents: 14400, line_total_ttc_cents: 86400 },
  ])).error).toBeNull();
  const [version, items] = await Promise.all([
    setup.from("estimate_versions").select("*").eq("tenant_id", tenantId).eq("id", versionId).single(),
    setup.from("estimate_items").select("*").eq("tenant_id", tenantId).eq("version_id", versionId),
  ]);
  if (version.error || items.error) throw new Error("Impossible de relire le devis fictif avant le gel.");
  const sealHash = computeEstimateSealHash(buildCanonicalEstimateSealPayload({
    version: version.data, items: items.data,
  }, { payloadVersion: CURRENT_ESTIMATE_SEAL_PAYLOAD_VERSION }));
  expect((await setup.from("estimate_versions").update({
    status: "sent", seal_hash: sealHash, seal_payload_version: CURRENT_ESTIMATE_SEAL_PAYLOAD_VERSION,
  }).eq("tenant_id", tenantId).eq("id", versionId).select("status").single()).data?.status).toBe("sent");
  expect((await setup.from("estimate_versions").update({ status: "accepted" })
    .eq("tenant_id", tenantId).eq("id", versionId).select("status").single()).data?.status).toBe("accepted");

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
    const bytes = await plumbingSheet(length, valves);
    expect((await setup.storage.from("plan-files").upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
    expect((await setup.from("plan_files").insert({
      id, tenant_id: tenantId, plan_set_id: planSetId, file_name: name, file_path: path, file_type: "application/pdf",
      file_size_bytes: bytes.length, file_hash: createHash("sha256").update(bytes).digest("hex"), page_count: 1,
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
  await screen.getByRole("button", "Confirmer les pages et le calage").click();

  for (const [id, quantity, denomination] of [[pipeId, "32", "Conduite EF DN 50"], [valveId, "4", "Vannes d’isolement"]] as const) {
    await screen.getByRole("button", "Relever un écart").click();
    await screen.getByLabel("Poste à examiner").selectOption({ value: id });
    await screen.getByLabel(/Quantité révisée/).fill(quantity);
    await screen.getByRole("button", "Ajouter au tableau").click();
    await screen.getByLabel(new RegExp(`Décision.*${denomination}`)).selectOption({ value: "retained" });
  }
  await expect(screen.getByText(/\+120,00/)).toBeVisible();
  await screen.getByRole("button", "Enregistrer la comparaison").click();
  await expect(screen.getByText("Comparaison enregistrée", { exact: true })).toBeVisible();

  await app.open(`/dashboard/affaires/${projectId}/plans/comparer?devis=${versionId}&reference=${referenceId}&revision=${revisedId}`);
  await expect(screen.getByText(/\+120,00/)).toBeVisible();
  await screen.getByRole("button", /Voir la preuve.*Vannes/).click();
  await expect(screen.getByRole("img", "Superposition", { exact: true })).toBeVisible();
  const download = await browser.waitForDownload(() => screen.getByRole("button", "Exporter les écarts (Excel)", { exact: true }).click());
  const workbook = XLSX.read(await readFile(await resolveDownload(download)));
  const exported = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["Écarts retenus"], { header: 1 });
  expect(exported.find(row => row[0] === "Feuilles de référence sans correspondance")).toEqual(["Feuilles de référence sans correspondance", 1]);
  expect(exported.find(row => row[0] === "Solde HT des lignes chiffrées, avant remises du devis")).toEqual([
    "Solde HT des lignes chiffrées, avant remises du devis", "EUR", 120,
  ]);
  await recordEvidence(army, "plan-comparison", { reference: 24, revised: 32, positiveCents: 36000, negativeCents: -24000, netCents: 12000 });
});
