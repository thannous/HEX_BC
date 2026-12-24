import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { expect, type Screen } from "e2e";

import { armyTest, createEstimateViaWizard, readEstimate, recordEvidence } from "./fixtures";
import { readPlanFiles, readPlanSets } from "./plans-support";
import { dpgfZonePdf, ZONE_HEADERS, ZONE_PAGE, ZONE_RECT } from "../takeoff/dpgf-pdf-zone-fixture";
import { approvePdfImport, projectDpgfImports, readPdfZone } from "../takeoff/dpgf-pdf-zone-support";
import { localClient } from "../takeoff/native-ui";
import { buildAffaireIntakeStoragePath } from "../../../src/lib/affaires/intake";

// Verify the app and the authenticated fixture point at the same owned local
// database before any test creates an affair, including when invoked directly.
async function requireOwnedApplication(ui: Parameters<typeof createEstimateViaWizard>[0]) {
  const appOrigin = new URL(ui.app.baseUrl!);
  if (appOrigin.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(appOrigin.hostname) ||
      appOrigin.origin !== new URL(process.env.E2E_ARMY_BASE_URL!).origin) throw new Error("Dogfood requires the owned local application.");
  const local = await localClient();
  const membership = await local.client.from("tenant_memberships").select("tenant_id").eq("user_id", local.userId).eq("is_default", true).single();
  if (membership.error || !membership.data) throw new Error("Owned local tenant could not be verified.");
  await ui.app.open("/dashboard/affaires");
  const actor = await ui.browser.evaluate(async () => {
    const response = await fetch("/api/tenants/memberships");
    const payload = await response.json();
    return { status: response.status, userId: payload.data?.current_user_id ?? null, tenantId: payload.data?.tenant?.id ?? null };
  });
  if (actor.status !== 200 || actor.userId !== local.userId || actor.tenantId !== membership.data.tenant_id) {
    throw new Error("The application is not authenticated against the owned local test tenant.");
  }
  return local;
}

type OwnedClient = Awaited<ReturnType<typeof localClient>>["client"];

// The overview also offers this action, but it is inert while the drawer is open.
async function importSelectedDpgf(screen: Screen, fileName: string) {
  const preview = screen.getByRole("dialog", "Documents du dossier", { exact: true })
    .getByRole("complementary", "Aperçu de la pièce sélectionnée", { exact: true });
  await expect(preview.getByRole("heading", fileName, { exact: true })).toBeVisible();
  await preview.getByRole("button", "Importer cette DPGF", { exact: true }).click();
}

// Seeds one stored dossier copy as the local upload leaves it, without running the
// classifier: a ready lot, its document row, then the bytes under the RLS-checked path.
// Drive pieces are links read from Google, which the owned campaign never calls.
async function seedStoredIntakeCopy(client: OwnedClient, input: {
  tenantId: string; projectId: string; userId: string; file: File; bytes: Buffer;
  classification: { classification_status: "ambiguous" | "classified"; document_kind: "a_classer" | "dpgf"; confidence: number };
}) {
  const uploadId = randomUUID();
  const documentId = randomUUID();
  const now = new Date().toISOString();
  const storagePath = buildAffaireIntakeStoragePath({ tenantId: input.tenantId, projectId: input.projectId, uploadId, documentId, fileName: input.file.name });
  const upload = await client.from("affaire_intake_uploads").insert({
    id: uploadId, tenant_id: input.tenantId, project_id: input.projectId, created_by: input.userId, status: "ready", completed_at: now,
  });
  if (upload.error) throw new Error(`Owned intake upload failed: ${upload.error.code}`);
  const document = await client.from("affaire_intake_documents").insert({
    id: documentId, tenant_id: input.tenantId, project_id: input.projectId, upload_id: uploadId, created_by: input.userId,
    storage_path: storagePath, file_name: input.file.name, mime_type: input.file.type, size_bytes: input.bytes.length,
    upload_status: "uploaded", issues: [], classification_source: "heuristic", classified_at: now, ...input.classification,
    extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
  });
  if (document.error) throw new Error(`Owned intake document failed: ${document.error.code}`);
  const stored = await client.storage.from("affaire-intake").upload(storagePath, input.bytes, { contentType: input.file.type });
  if (stored.error) throw new Error(`Owned intake copy failed: ${stored.error.message}`);
  return { uploadId, documentId, storagePath };
}

armyTest("DOG01 stored dossier DPGF feeds structured import and uploaded plans reconcile the dossier", {
  session: "army", trace: "off", tags: ["critical", "dpgf", "plan-center", "local"], timeout: 240_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { client, userId } = await requireOwnedApplication(ui);
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-DOG01`, title: "Dossier fictif" }, army);
  const project = await client.from("estimate_projects").select("id,tenant_id,name,user_id,is_archived").eq("id", ids.projectId).single();
  expect(project.error).toBeNull();
  const bytes = await readFile(path.resolve("public/exemple-dpgf.xlsx"));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = new File([bytes], "exemple-dpgf.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const copy = await seedStoredIntakeCopy(client, { tenantId: project.data!.tenant_id, projectId: ids.projectId, userId, file, bytes,
    classification: { classification_status: "ambiguous", document_kind: "a_classer", confidence: 0.4 } });
  (army.ownedIntakeCopies ??= []).push({ projectId: ids.projectId, storagePath: copy.storagePath });

  // Exercise the normal classification refresh so the pre-existing missing-plan
  // entry is created through the application, not fabricated by the test.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${copy.documentId}#intake`);
  await screen.getByRole("button", `Détails de ${file.name}`, { exact: true }).click();
  const details = screen.getByRole("dialog", "Document et détails", { exact: true });
  await details.getByRole("button", "Reclasser", { exact: true }).click();
  await details.getByLabel("Nouvelle catégorie", { exact: true }).selectOption({ value: "dpgf" });
  await details.getByRole("button", "Valider", { exact: true }).click();
  // The document desk keeps the dialog open while classification is pending.
  await expect(details.getByRole("button", "Supprimer la copie", { exact: true })).toBeEnabled();
  await details.getByRole("button", "Fermer", { exact: true }).click();
  await expect(details).toBeHidden();
  const activeGaps = async () => {
    const result = await client.from("affaire_register_entries").select("code").eq("project_id", ids.projectId)
      .eq("kind", "missing_piece").eq("is_active", true);
    if (result.error) throw result.error;
    return result.data.map((entry) => entry.code).sort();
  };
  await expect.poll(activeGaps).toContain("missing_plans");

  const denied = await browser.evaluate(async ({ projectId, documentId }) => {
    const wrongDocument = await fetch(`/api/affaires/${projectId}/intake/files/${crypto.randomUUID()}`);
    const wrongProject = await fetch(`/api/affaires/${crypto.randomUUID()}/intake/files/${documentId}`);
    return [wrongDocument.status, wrongProject.status];
  }, { projectId: ids.projectId, documentId: copy.documentId });
  expect(denied).toEqual([404, 404]);

  let submitted = 0;
  await browser.route(`**/api/affaires/${ids.projectId}/intake/files/${copy.documentId}`, async route => {
    if (route.request.method === "POST") submitted += 1;
    await route.fallback();
  });
  await importSelectedDpgf(screen, file.name);
  await expect.poll(() => submitted).toBe(1);
  await expect(screen.getByText(/DPGF · exemple-dpgf\.xlsx/)).toBeVisible({ timeout: 30_000 });
  const selectedDpgfScreenshot = await app.screenshot("DOG01-dpgf-selection");
  // The drawer can restore focus to the skip link. It must leave the page in place.
  const mainTop = await browser.evaluate(() => document.querySelector("main")!.getBoundingClientRect().top);
  await screen.getByRole("link", "Aller au contenu principal", { exact: true }).focus();
  expect(await browser.evaluate(() => document.querySelector("main")!.getBoundingClientRect().top)).toBe(mainTop);
  const nextMapping = screen.getByRole("button", "Suivant : Aperçu", { exact: true });
  const editMapping = screen.getByRole("button", "Modifier les colonnes", { exact: true });
  await expect.poll(async () => (await nextMapping.isVisible()) || (await editMapping.isVisible()), { timeout: 30_000 }).toBe(true);
  if (await editMapping.isVisible()) await editMapping.click();
  await expect(nextMapping).toBeEnabled();

  const imports = await client.from("dpgf_imports").select("id,filename,status,row_count,project_id").eq("project_id", ids.projectId);
  expect(imports.error).toBeNull();
  expect(imports.data).toHaveLength(1);
  expect(imports.data![0]).toMatchObject({ filename: file.name, status: "completed", row_count: 8 });
  const raw = await client.from("dpgf_rows_raw").select("row_index,payload").eq("import_id", imports.data![0].id).order("row_index");
  expect(raw.error).toBeNull();
  expect(raw.data).toHaveLength(8);
  expect(raw.data![0].payload).toMatchObject({ Designation: "Terrassement general", Quantite: 150 });
  expect(raw.data![0].payload).toMatchObject({ _timax_provenance: { source_document_id: copy.documentId, source_file_name: file.name } });
  await nextMapping.click();
  await screen.getByRole("button", "Suivant : Confirmation", { exact: true }).click();
  await screen.getByRole("button", "Créer le chiffrage", { exact: true }).click();
  await expect(screen.getByRole("heading", "Devis créé", { exact: true })).toBeVisible({ timeout: 45_000 });
  await screen.getByRole("button", "Continuer", { exact: true }).click();
  await expect(screen.getByRole("heading", "Ajouter les plans", { exact: true })).toBeVisible();
  await expect.poll(async () => (await readPlanSets(browser, ids.projectId)).length).toBe(1);
  const [set] = await readPlanSets(browser, ids.projectId);
  expect(set.tenant_id).toBe(project.data!.tenant_id);
  (army.ownedPlanSets ??= []).push({ projectId: ids.projectId, planSetId: set.id, tenantId: set.tenant_id });

  // Metadata alone must not make an interrupted upload count as a plan.
  const incomplete = await browser.evaluate(async (setId) => {
    const response = await fetch(`/api/takeoff/plan-sets/${setId}/files`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_name: "incomplet.pdf", file_type: "application/pdf", file_size_bytes: 200 }) });
    const payload = await response.json();
    return { status: response.status, id: payload.data?.plan_file?.id as string };
  }, set.id);
  expect(incomplete.status).toBe(201);
  const reconcileStatus = await browser.evaluate(async (setId) => (await fetch(`/api/takeoff/plan-sets/${setId}/files/reconcile`, { method: "POST" })).status, set.id);
  expect(reconcileStatus).toBe(200);
  expect(await activeGaps()).toContain("missing_plans");
  const cleanupStatus = await browser.evaluate(async ({ setId, fileId }) => (await fetch(`/api/takeoff/plan-sets/${setId}/files/${fileId}`, { method: "DELETE" })).status,
    { setId: set.id, fileId: incomplete.id });
  expect(cleanupStatus).toBe(200);

  await browser.locator('input[name="plan-files"]').setInputFiles(path.resolve("e2e/fixtures/sample-plan.pdf"));
  await expect.poll(activeGaps, { timeout: 30_000 }).not.toContain("missing_plans");
  const remaining = await activeGaps();
  expect(remaining).toContain("missing_cctp");
  const sets = await readPlanSets(browser, ids.projectId);
  expect(sets).toHaveLength(1);
  const plans = await readPlanFiles(browser, set.id);
  expect(plans).toHaveLength(1);
  expect(plans[0].file_name).toBe("sample-plan.pdf");
  await browser.evaluate(() => {
    [...document.querySelectorAll("span")].find((element) => element.textContent?.trim() === "sample-plan.pdf")?.scrollIntoView({ block: "center" });
    return true;
  });
  const uploadedPlanScreenshot = await app.screenshot("DOG01-plan-uploaded");
  const planRecord = await client.from("plan_files").select("file_path").eq("id", plans[0].id).single();
  const stored = await client.storage.from("plan-files").download(planRecord.data!.file_path);
  expect(stored.error).toBeNull();
  expect(createHash("sha256").update(Buffer.from(await stored.data!.arrayBuffer())).digest("hex"))
    .toBe(createHash("sha256").update(await readFile(path.resolve("e2e/fixtures/sample-plan.pdf"))).digest("hex"));
  await screen.getByRole("button", "Retour à l’affaire", { exact: true }).click();
  await app.open(`/dashboard/affaires/${ids.projectId}/plans`);
  await screen.getByRole("heading", "Plans import", { exact: true }).click();
  await screen.getByRole("button", "Actions pour sample-plan.pdf", { exact: true }).click();
  await screen.getByRole("menuitem", "Supprimer", { exact: true }).click();
  await screen.getByRole("alertdialog", /Supprimer le fichier/i).getByRole("button", "Supprimer", { exact: true }).click();
  await expect.poll(activeGaps, { timeout: 30_000 }).toContain("missing_plans");

  const versions = await client.from("estimate_versions").select("id,version_number").eq("project_id", ids.projectId).order("version_number", { ascending: false });
  expect(versions.error).toBeNull();
  const estimate = await readEstimate(browser, versions.data![0].id);
  expect(estimate.items.filter((item) => item.item_type === "line")).toHaveLength(8);
  await recordEvidence(army, "DOG01-dossier-dpgf-plan", { ids, sourceSha256: sha256, importId: imports.data![0].id,
    rawRows: raw.data?.length, planSetId: set.id, planFileId: plans[0].id, remainingGaps: remaining, denied,
    screenshots: [selectedDpgfScreenshot, uploadedPlanScreenshot],
    scope: "Fictional stored dossier copy in the owned native stack; no Google OAuth or AI provider call. Stack destroyed after the campaign." });
});

armyTest("DOG02 concurrent preparation returns one canonical import plan set", {
  session: "army", trace: "off", tags: ["critical", "plan-center", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await requireOwnedApplication(ui);
  const ids = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-DOG02`, title: "Plans concurrents" }, ui.army);
  const result = await ui.browser.evaluate(async ({ projectId }) => {
    const body = JSON.stringify({ project_id: projectId, name: "Plans import",
      metadata: { source: "import-flow", default_import_plan_set: true } });
    return Promise.all([1, 2].map(async () => {
      const response = await fetch("/api/takeoff/plan-sets", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      const payload = await response.json();
      return { status: response.status, id: payload.data?.plan_set?.id };
    }));
  }, ids);
  expect(result.map((entry) => entry.status)).toEqual([201, 201]);
  expect(result[0].id).toBe(result[1].id);
  expect(await readPlanSets(ui.browser, ids.projectId)).toHaveLength(1);
  await recordEvidence(ui.army, "DOG02-concurrent-plan-set", { ids, results: result, expectedSetCount: 1 });
});

armyTest("DOG03 stored tabular PDF requires approval of the exact reviewed bytes", {
  session: "army", trace: "off", tags: ["critical", "dpgf", "pdf", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { client, userId } = await requireOwnedApplication(ui);
  const ids = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-DOG03`, title: "DPGF PDF fictive" }, ui.army);
  const project = await client.from("estimate_projects").select("id,tenant_id,name,user_id,is_archived").eq("id", ids.projectId).single();
  expect(project.error).toBeNull();
  const bytes = await readFile(path.resolve("e2e/fixtures/us22_live_tabular.pdf"));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = new File([bytes], "dpgf-fictive.pdf", { type: "application/pdf" });
  const copy = await seedStoredIntakeCopy(client, { tenantId: project.data!.tenant_id, projectId: ids.projectId, userId, file, bytes,
    classification: { classification_status: "classified", document_kind: "dpgf", confidence: 1 } });
  await ui.app.open(`/dashboard/affaires/${ids.projectId}`);
  const review = await ui.browser.evaluate(async ({ projectId, documentId }) => {
    const response = await fetch(`/api/affaires/${projectId}/intake/files/${documentId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "review_pdf" }) });
    const payload = await response.json();
    return { status: response.status, digest: payload.data?.source_sha256 as string, suggested: payload.data?.review?.suggested_approved_tables as Array<{ sourcePage: number; tableIndex: number }> };
  }, { projectId: ids.projectId, documentId: copy.documentId });
  expect(review.status).toBe(200);
  expect(review.digest).toBe(sha256);
  expect(review.suggested.length).toBeGreaterThan(0);
  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 1;
  const storage = client.storage.from("affaire-intake");
  expect((await storage.upload(copy.storagePath, changed, { contentType: "application/pdf", upsert: true })).error).toBeNull();
  const submit = (digest: string) => ui.browser.evaluate(async ({ projectId, documentId, digest, approvedTables }) => {
    const response = await fetch(`/api/affaires/${projectId}/intake/files/${documentId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "import", sourceSha256: digest, approvedTables }) });
    const payload = await response.json();
    return { status: response.status, id: (payload.data?.id ?? null) as string | null };
  }, { projectId: ids.projectId, documentId: copy.documentId, digest, approvedTables: review.suggested });
  expect((await submit(review.digest)).status).toBe(409);
  expect((await storage.upload(copy.storagePath, bytes, { contentType: "application/pdf", upsert: true })).error).toBeNull();
  const imported = await submit(review.digest);
  expect(imported.status).toBe(201);
  const record = await client.from("dpgf_imports").select("id,row_count,parse_mode,storage_path").eq("project_id", ids.projectId).single();
  expect(record.error).toBeNull();
  expect(record.data!.row_count).toBeGreaterThan(0);
  expect(record.data!.parse_mode).toBe("server");
  expect(record.data!.storage_path).toBeTruthy();
  const raw = await client.from("dpgf_rows_raw").select("payload").eq("import_id", record.data!.id).limit(1).single();
  expect(raw.error).toBeNull();
  expect(raw.data!.payload).toMatchObject({ _timax_provenance: { source_document_id: copy.documentId, source_file_name: file.name } });
  const stored = await client.storage.from("dpgf-imports").download(record.data!.storage_path!);
  expect(stored.error).toBeNull();
  expect(createHash("sha256").update(Buffer.from(await stored.data!.arrayBuffer())).digest("hex")).toBe(sha256);
  await recordEvidence(ui.army, "DOG03-reviewed-pdf", { ids, sourceSha256: sha256, importId: record.data!.id, rowCount: record.data!.row_count, changedCopyRejected: true });
});

armyTest("DOG04 intake plan copy is recoverable and removed through its source", {
  session: "army", trace: "off", tags: ["critical", "plan-center", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { client, userId } = await requireOwnedApplication(ui);
  const ids = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-DOG04`, title: "Plan du dossier" }, ui.army);
  const project = await client.from("estimate_projects").select("id,tenant_id,name,user_id,is_archived").eq("id", ids.projectId).single();
  expect(project.error).toBeNull();
  const bytes = await readFile(path.resolve("e2e/fixtures/sample-plan.pdf"));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = new File([bytes], "plan-fictif.pdf", { type: "application/pdf" });
  const copy = await seedStoredIntakeCopy(client, { tenantId: project.data!.tenant_id, projectId: ids.projectId, userId, file, bytes,
    classification: { classification_status: "ambiguous", document_kind: "a_classer", confidence: 0.4 } });
  await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=overview`);
  await ui.screen.getByRole("button", "Ouvrir les documents", { exact: true }).click();
  await ui.screen.getByRole("button", `Détails de ${file.name}`, { exact: true }).click();
  const details = ui.screen.getByRole("dialog", "Document et détails", { exact: true });
  await details.getByRole("button", "Reclasser", { exact: true }).click();
  await details.getByLabel("Nouvelle catégorie", { exact: true }).selectOption({ value: "plans" });
  await details.getByRole("button", "Valider", { exact: true }).click();
  // The document desk keeps the dialog open while classification is pending.
  await expect(details.getByRole("button", "Supprimer la copie", { exact: true })).toBeEnabled();
  await details.getByRole("button", "Fermer", { exact: true }).click();
  await expect(details).toBeHidden();
  await expect.poll(async () => (await readPlanSets(ui.browser, ids.projectId)).length, { timeout: 30_000 }).toBe(1);
  const [set] = await readPlanSets(ui.browser, ids.projectId);
  await expect.poll(async () => (await readPlanFiles(ui.browser, set.id)).length, { timeout: 30_000 }).toBe(1);
  const [plan] = await readPlanFiles(ui.browser, set.id);
  const saved = await client.from("plan_files").select("file_path,metadata").eq("id", plan.id).single();
  expect(saved.error).toBeNull();
  expect(saved.data!.metadata).toMatchObject({ source: "affaire-intake", intake_document_id: copy.documentId });
  const downloaded = await client.storage.from("plan-files").download(saved.data!.file_path);
  expect(downloaded.error).toBeNull();
  expect(createHash("sha256").update(Buffer.from(await downloaded.data!.arrayBuffer())).digest("hex")).toBe(sha256);
  const refused = await ui.browser.evaluate(async ({ setId, fileId }) => (await fetch(`/api/takeoff/plan-sets/${setId}/files/${fileId}`, { method: "DELETE" })).status,
    { setId: set.id, fileId: plan.id });
  expect(refused).toBe(409);
  await ui.screen.getByRole("dialog", "Documents du dossier", { exact: true }).getByRole("button", /^Validés/).click();
  await ui.screen.getByRole("button", `Détails de ${file.name}`, { exact: true }).click();
  await ui.screen.getByRole("button", "Supprimer la copie", { exact: true }).click();
  await ui.screen.getByRole("button", "Confirmer la suppression", { exact: true }).click();
  await expect.poll(async () => (await client.from("affaire_intake_documents").select("deleted_at").eq("id", copy.documentId).single()).data?.deleted_at ?? null, { timeout: 30_000 }).not.toBeNull();
  expect((await client.from("plan_files").select("id").eq("id", plan.id)).data).toEqual([]);
  expect((await client.storage.from("plan-files").download(saved.data!.file_path)).data).toBeNull();
  await recordEvidence(ui.army, "DOG04-intake-plan-copy", { ids, documentId: copy.documentId, setId: set.id, fileId: plan.id, sha256, directDeletionRefused: true, sourceDeletionSucceeded: true });
});

// TI-670: the study panel of the hub used to mark every classified DPGF « Importée » without any import, and the
// only « Lancer l'import structuré » button was rendered in a state that has no document. The journey follows the
// path a user sees, with no deep link: the affaire, its documents, « Vue d’ensemble », the Étude stage and its tools.
armyTest("DOG05 study panel offers the import of a classified DPGF and marks it imported only afterwards", {
  session: "army", trace: "off", tags: ["critical", "dpgf", "local"], timeout: 240_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { client, userId } = await requireOwnedApplication(ui);
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-DOG05`, title: "Dossier fictif" }, army);
  const project = await client.from("estimate_projects").select("id,tenant_id").eq("id", ids.projectId).single();
  expect(project.error).toBeNull();
  const bytes = await readFile(path.resolve("public/exemple-dpgf.xlsx"));
  const file = new File([bytes], "exemple-dpgf.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const copy = await seedStoredIntakeCopy(client, { tenantId: project.data!.tenant_id, projectId: ids.projectId, userId, file, bytes,
    classification: { classification_status: "ambiguous", document_kind: "a_classer", confidence: 0.4 } });
  (army.ownedIntakeCopies ??= []).push({ projectId: ids.projectId, storagePath: copy.storagePath });

  const navigation = screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
  // The server HTML shows the hub before React handles it, and its journey panel (a lazy chunk) hydrates after
  // the rest: a press on the navigation or « Ouvrir les documents » is lost until then.
  const openHub = async () => {
    await app.open(`/dashboard/affaires/${ids.projectId}`);
  };
  const openStudyTools = async () => {
    await navigation.getByRole("link", /^Vue d’ensemble/).click();
    // The study's tools stay folded under the steps « Du plan au prix », whatever the step.
    const tools = screen.getByText("Base du devis et métrés", { exact: true });
    await tools.click();
    await expect(screen.getByRole("region", "Base du devis", { exact: true })).toBeVisible();
  };
  const dpgfCard = () => screen.getByRole("region", "Base du devis", { exact: true });

  // The user classifies the piece as a DPGF from the documents of the dossier.
  await openHub();
  await navigation.getByRole("link", /^Vue d’ensemble/).click();
  await screen.getByRole("button", "Ouvrir les documents", { exact: true }).click();
  await screen.getByRole("button", `Détails de ${file.name}`, { exact: true }).click();
  const details = screen.getByRole("dialog", "Document et détails", { exact: true });
  await details.getByRole("button", "Reclasser", { exact: true }).click();
  await details.getByLabel("Nouvelle catégorie", { exact: true }).selectOption({ value: "dpgf" });
  await details.getByRole("button", "Valider", { exact: true }).click();
  await expect(details.getByRole("button", "Supprimer la copie", { exact: true })).toBeEnabled();
  await details.getByRole("button", "Fermer", { exact: true }).click();
  await expect(details).toBeHidden();
  await screen.getByRole("dialog", "Documents du dossier", { exact: true }).getByRole("button", "Fermer", { exact: true }).click();

  // Classified, never imported: no « Importée » badge, and the import is offered on the card.
  expect((await client.from("dpgf_imports").select("id").eq("project_id", ids.projectId)).data).toEqual([]);
  await openStudyTools();
  await expect(dpgfCard()).toBeVisible();
  await expect(dpgfCard().getByText("DPGF importée", { exact: true })).toHaveCount(0);
  const beforeScreenshot = await app.screenshot("DOG05-dpgf-not-imported");
  await dpgfCard().getByRole("button", "Choisir la DPGF à importer", { exact: true }).click();
  await expect(screen.getByRole("button", "Lancer l'import", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByText(/DPGF du dossier.*exemple-dpgf\.xlsx/)).toBeVisible();
  await screen.getByRole("button", "Lancer l'import", { exact: true }).click();
  const nextMapping = screen.getByRole("button", "Suivant : Aperçu", { exact: true });
  const editMapping = screen.getByRole("button", "Modifier les colonnes", { exact: true });
  await expect.poll(async () => (await nextMapping.isVisible()) || (await editMapping.isVisible()), { timeout: 30_000 }).toBe(true);
  const imports = await client.from("dpgf_imports").select("id,status,row_count").eq("project_id", ids.projectId);
  expect(imports.error).toBeNull();
  expect(imports.data).toHaveLength(1);
  expect(imports.data![0]).toMatchObject({ status: "completed", row_count: 8 });
  const raw = await client.from("dpgf_rows_raw").select("payload").eq("import_id", imports.data![0].id).order("row_index").limit(1);
  expect(raw.data![0].payload).toMatchObject({ _timax_provenance: { source_document_id: copy.documentId } });

  if (await editMapping.isVisible()) await editMapping.click();
  await nextMapping.click();
  await screen.getByRole("button", "Suivant : Confirmation", { exact: true }).click();
  await screen.getByRole("button", "Créer le chiffrage", { exact: true }).click();
  await expect(screen.getByRole("heading", "Devis créé", { exact: true })).toBeVisible({ timeout: 45_000 });

  // Once an import of the affaire is completed, the card says so and stops offering it.
  await openHub();
  await openStudyTools();
  await expect(dpgfCard().getByText("DPGF importée", { exact: true })).toBeVisible();
  await expect(dpgfCard().getByRole("button", "Choisir la DPGF à importer", { exact: true })).toHaveCount(0);
  const afterScreenshot = await app.screenshot("DOG05-dpgf-imported");
  await recordEvidence(army, "DOG05-study-panel-dpgf-import", { ids, documentId: copy.documentId, importId: imports.data![0].id,
    screenshots: [beforeScreenshot, afterScreenshot],
    scope: "Fictional stored dossier copy in the owned native stack; no Google OAuth or AI provider call." });
});

armyTest("DPGFZONE02 importe la zone texte de la page physique 2 depuis la DPGF classée du dossier", {
  session: "army", trace: "off", tags: ["critical", "dpgf", "pdf", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await browser.setViewport({ width: 1600, height: 940 });
  const { client, userId } = await requireOwnedApplication(ui);
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-DPGFZONE02`, title: "Zone texte fictive" }, army);
  const project = await client.from("estimate_projects").select("tenant_id").eq("id", ids.projectId).single();
  expect(project.error).toBeNull();
  const bytes = await dpgfZonePdf("mixed");
  const filename = "dpgf-fictive-dossier.pdf";
  const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
  const copy = await seedStoredIntakeCopy(client, { tenantId: project.data!.tenant_id, projectId: ids.projectId, userId, bytes,
    file: new File([bytes], filename, { type: "application/pdf" }),
    classification: { classification_status: "classified", document_kind: "dpgf", confidence: 1 } });
  (army.ownedIntakeCopies ??= []).push({ projectId: ids.projectId, storagePath: copy.storagePath });

  const exact = { exact: true } as const;
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${copy.documentId}#intake`);
  await importSelectedDpgf(screen, filename);
  await expect(screen.getByText(/DPGF du dossier.*dpgf-fictive-dossier\.pdf/)).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByRole("button", "Lire une zone du PDF", exact)).toBeVisible({ timeout: 30_000 });
  const nativeTables = screen.getByRole("checkbox", /p\.2 · tableau/);
  await expect(nativeTables).toHaveCount(1);
  await expect(screen.getByRole("checkbox", /p\.1 · tableau/)).toHaveCount(0);
  await expect(nativeTables).toBeDisabled();
  await expect(nativeTables).not.toBeChecked();
  const approve = screen.getByRole("button", approvePdfImport, exact);
  await expect(approve).toBeDisabled();

  const review = await readPdfZone(ui, "text");
  expect(review.headers).toEqual(ZONE_HEADERS);
  await review.table.getByRole("textbox", "Désignation, ligne 3", exact).fill("Vanne laiton relue");
  const screenshot = await app.screenshot("dpgf-zone-texte-dossier-original-et-cellules");
  await review.dialog.getByRole("button", "Valider cette zone", exact).click();
  await expect(review.dialog).toBeHidden();
  await expect(screen.getByText(`Zone validée · page ${ZONE_PAGE} · texte PDF`, exact)).toBeVisible();
  expect(await projectDpgfImports(ui, ids.projectId)).toEqual([]);
  await approve.click();
  const next = screen.getByRole("button", "Suivant : Aperçu", exact);
  const edit = screen.getByRole("button", "Modifier les colonnes", exact);
  await expect.poll(async () => await next.isVisible() || await edit.isVisible(), { timeout: 45_000 }).toBe(true);

  const imported = await projectDpgfImports(ui, ids.projectId);
  expect(imported).toEqual([expect.objectContaining({ id: expect.any(String), filename, row_count: 3 })]);
  const id = imported[0].id;
  const importedRows = await client.from("dpgf_rows_raw").select("row_index,payload").eq("import_id", id).order("row_index");
  expect(importedRows.error).toBeNull();
  const rows = importedRows.data!.map(row => row.payload);
  expect(rows).toHaveLength(3);
  expect(rows[1]).toMatchObject({ Désignation: "Réserve chantier", Unité: "m²", Quantité: null,
    "Prix unitaire HT": "7,25", "Total HT": "9,40" });
  expect(rows[2]).toMatchObject({ Désignation: "Vanne laiton relue", Unité: "u", Quantité: "1",
    "Prix unitaire HT": "1 234,56" });
  for (const row of rows) expect(row).toMatchObject({ _timax_provenance: {
    source_document_id: copy.documentId, source_file_name: filename, source_sha256: sourceSha256,
    source_page: ZONE_PAGE, reading_method: "text", origin: "user_reviewed_region", box: {
      x: ZONE_RECT.left / 100, y: ZONE_RECT.top / 100,
      width: ZONE_RECT.right / 100 - ZONE_RECT.left / 100, height: ZONE_RECT.bottom / 100 - ZONE_RECT.top / 100,
    },
  } });
  const storedPath = await client.from("dpgf_imports").select("storage_path").eq("id", id).single();
  expect(storedPath.error).toBeNull();
  const stored = await client.storage.from("dpgf-imports").download(storedPath.data!.storage_path!);
  expect(stored.error).toBeNull();
  expect(createHash("sha256").update(Buffer.from(await stored.data!.arrayBuffer())).digest("hex")).toBe(sourceSha256);
  await recordEvidence(army, "DPGFZONE02", { documentId: copy.documentId, id, sourceSha256,
    rows, screenshot, ambiguousAutomaticTableRejected: true });
});
