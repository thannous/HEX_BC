import { randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { nativeTest as test, expect, loginWithUi, localClient } from "../takeoff/native-ui";
import { buildAffaireIntakeStoragePath } from "@/lib/affaires/intake";

// Observable regression: an empty estimate exposes sending/purchasing and opening
// its documents leaves the hub. The right drawer must preserve the URL, document
// selection, focus on close and a real classification saved under the local RLS.
test("Parcours opens its real documents in a right drawer and preserves classification", {
  session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const response = await page.request.post("/api/estimates", { data: {
    project: { name: `${page.army.runPrefix}-Parcours-drawer` }, version: { title: "Dossier fictif", expected_calc_engine_version: 3 },
  } });
  expect(response.status()).toBe(201);
  const payload = await response.json() as { data: { project: { id: string }; version: { id: string } } };
  const projectId = payload.data.project.id;
  // The workbench gives empty domains an explanation before any document exists.
  await page.goto(`/dashboard/affaires/${projectId}`);
  const navigation = page.getByRole("navigation", { name: "Navigation de l'affaire", exact: true });
  await navigation.getByRole("link", { name: "Points à traiter", exact: true }).click();
  // The section's name is the page's title (its own intro keeps the name for the outline only).
  await expect(page.getByRole("heading", { name: "Points à traiter", level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ouvrir le dossier", exact: true })).toBeVisible();
  await navigation.getByRole("link", { name: "Remise", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Aucun devis à remettre", exact: true })).toBeVisible();
  const { client, userId } = await localClient();
  const project = await client.from("estimate_projects").select("tenant_id").eq("id", projectId).single();
  expect(project.error).toBeNull();
  const tenantId = project.data!.tenant_id;
  const uploadId = randomUUID();
  const documentId = randomUUID();
  const fileName = "Plan fictif du rez-de-chaussée — parcours.pdf";
  const storagePath = buildAffaireIntakeStoragePath({ tenantId, projectId, uploadId, documentId, fileName });
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText("Plan fictif - parcours du dossier", { x: 40, y: 750, size: 16, font });
  const bytes = await pdf.save();
  expect((await client.from("affaire_intake_uploads").insert({
    id: uploadId, tenant_id: tenantId, project_id: projectId, created_by: userId,
    status: "ready", completed_at: new Date().toISOString(),
  })).error).toBeNull();
  expect((await client.from("affaire_intake_documents").insert({
    id: documentId, tenant_id: tenantId, project_id: projectId, created_by: userId,
    upload_id: uploadId, storage_path: storagePath, file_name: fileName,
    mime_type: "application/pdf", size_bytes: bytes.length, upload_status: "uploaded",
    classification_status: "ambiguous", document_kind: "plans", confidence: 0.42,
    classification_source: "heuristic", classified_at: new Date().toISOString(), issues: [],
    extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
  })).error).toBeNull();
  expect((await client.storage.from("affaire-intake").upload(storagePath, bytes, { contentType: "application/pdf" })).error).toBeNull();

  const href = `/dashboard/affaires/${projectId}?view=overview`;
  await page.goto(href);
  await expect(page.getByRole("heading", { name: "Du plan au prix", exact: true })).toBeVisible();
  await expect(page.getByText("Finish line", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Préparer l'envoi", exact: true })).toHaveCount(0);
  await expect(page.getByText("Préparation des achats", { exact: true })).toHaveCount(0);
  const trigger = page.getByRole("button", { name: "Ouvrir les documents", exact: true });
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "Documents du dossier", exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("button", { name: fileName, exact: true })).toBeVisible();
  await drawer.getByRole("combobox", { name: `Catégorie de ${fileName}`, exact: true }).selectOption({ value: "plans" });
  await drawer.getByRole("checkbox", { name: `Sélectionner ${fileName}`, exact: true }).check();
  const drawerGeometry = () => page.browser.evaluate(() => {
    const box = document.querySelector(".affaire-documents-drawer")!.getBoundingClientRect();
    return { right: box.right, height: box.height, width: box.width, viewport: [innerWidth, innerHeight], path: location.pathname + location.search };
  });
  // Visible is reached before the slide-in ends. Wait for the drawer at the edge before checking its final geometry.
  await expect.poll(async () => {
    const { right, viewport } = await drawerGeometry();
    return Math.abs(right - viewport[0]);
  }).toBeLessThan(2);
  const geometry = await drawerGeometry();
  expect(Math.abs(geometry.height - geometry.viewport[1])).toBeLessThan(2);
  expect(geometry.width).toBeGreaterThan(geometry.viewport[0] * 0.7);
  expect(geometry.path).toBe(href);
  await page.keyboard.press("Escape");
  await expect(drawer).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("checkbox", { name: `Sélectionner ${fileName}`, exact: true })).toBeChecked();
  await drawer.getByRole("button", { name: "Valider la sélection", exact: true }).click();
  await expect(drawer.getByText("1 document enregistré.", { exact: true })).toBeVisible();
  const stored = await client.from("affaire_intake_documents").select("classification_status,document_kind")
    .eq("id", documentId).single();
  expect(stored.data).toEqual({ classification_status: "classified", document_kind: "plans" });
  await drawer.getByRole("button", { name: "Fermer", exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "Ouvrir les documents", exact: true }).click();
  await page.getByRole("dialog", { name: "Documents du dossier", exact: true }).getByRole("button", { name: /Validés/ }).click();
  await expect(page.getByRole("dialog", { name: "Documents du dossier", exact: true }).getByRole("button", { name: fileName, exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto(`/dashboard/affaires/${projectId}?intakeDocument=${documentId}#intake`);
  const linkedDrawer = page.getByRole("dialog", { name: "Documents du dossier", exact: true });
  await expect(linkedDrawer).toBeVisible();
  await expect(linkedDrawer.getByRole("button", { name: fileName, exact: true })).toBeVisible();
  expect(await page.browser.evaluate(() => document.querySelector(".document-desk-active")?.getAttribute("data-document-id") ?? null)).toBe(documentId);
});

test("AI confidence stays distinct from human validation in dossier and drawer", {
  session: "army", trace: "off", tags: ["critical", "local"], timeout: 120_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const response = await page.request.post("/api/estimates", { data: {
    project: { name: `${page.army.runPrefix}-Confidence` }, version: { title: "Dossier fictif", expected_calc_engine_version: 3 },
  } });
  expect(response.status()).toBe(201);
  const payload = await response.json() as { data: { project: { id: string } } };
  const projectId = payload.data.project.id;
  const { client, userId } = await localClient();
  const project = await client.from("estimate_projects").select("tenant_id").eq("id", projectId).single();
  expect(project.error).toBeNull();
  const tenantId = project.data!.tenant_id;
  const uploadId = randomUUID();
  expect((await client.from("affaire_intake_uploads").insert({
    id: uploadId, tenant_id: tenantId, project_id: projectId, created_by: userId,
    status: "ready", completed_at: new Date().toISOString(),
  })).error).toBeNull();
  const documents = [
    { id: randomUUID(), name: "Confidence-IA.txt", source: "ai", confidence: 0.99 },
    { id: randomUUID(), name: "Confidence-format.txt", source: "heuristic", confidence: 0.99 },
    { id: randomUUID(), name: "Confidence-humain.txt", source: "manual", confidence: 1 },
  ] as const;
  for (const document of documents) {
    const storagePath = buildAffaireIntakeStoragePath({ tenantId, projectId, uploadId, documentId: document.id, fileName: document.name });
    const bytes = Buffer.from("CCTP fictif pour verifier la provenance du classement.");
    expect((await client.from("affaire_intake_documents").insert({
      id: document.id, tenant_id: tenantId, project_id: projectId, created_by: userId,
      upload_id: uploadId, storage_path: storagePath, file_name: document.name,
      mime_type: "text/plain", size_bytes: bytes.length, upload_status: "uploaded",
      classification_status: "classified", document_kind: document.source === "ai" ? "dpgf" : "cctp", confidence: document.confidence,
      classification_source: document.source, classified_by: document.source === "manual" ? userId : null,
      classified_at: new Date().toISOString(), issues: [],
      extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
    })).error).toBeNull();
    expect((await client.storage.from("affaire-intake").upload(storagePath, bytes, { contentType: "text/plain" })).error).toBeNull();
  }
  await page.browser.setViewport({ width: 1440, height: 1024 });
  await page.goto(`/dashboard/affaires/${projectId}?view=dossier`);
  const received = page.getByRole("table", { name: "Documents reçus", exact: true });
  await expect(received.getByRole("row", { name: /Confidence-IA.txt/ }).getByText("99 %", { exact: true })).toBeVisible();
  await expect(received.getByRole("row", { name: /Confidence-format.txt/ }).getByText("99 %", { exact: true })).toBeVisible();
  const inlineAiRow = received.getByRole("row", { name: /Confidence-IA.txt/ });
  const inlineAiCategory = inlineAiRow.getByRole("combobox", { name: `Catégorie de ${documents[0].name}`, exact: true });
  await expect(inlineAiCategory).toHaveValue("dpgf");
  await inlineAiCategory.selectOption({ value: "cctp" });
  await expect(inlineAiRow.getByText("99 %", { exact: true })).toHaveCount(0);
  const unchanged = await client.from("affaire_intake_documents").select("document_kind,classification_source")
    .eq("id", documents[0].id).single();
  expect(unchanged.data).toEqual({ document_kind: "dpgf", classification_source: "ai" });
  await inlineAiCategory.selectOption({ value: "a_classer" });
  await expect(inlineAiRow.getByRole("button", { name: `Valider la classification de ${documents[0].name}`, exact: true })).toBeDisabled();
  await inlineAiCategory.selectOption({ value: "dpgf" });
  await expect(inlineAiRow.getByText("99 %", { exact: true })).toBeVisible();
  const splitGrip = page.getByRole("separator", { name: "Largeur de la liste des pièces", exact: true });
  await expect(splitGrip).toBeVisible();
  await page.app.screenshot("confidence-dossier-desktop");
  await page.browser.setViewport({ width: 390, height: 844 });
  // The category is visible in both layouts. ResizeObserver removes the grip when the panes stack.
  await expect(splitGrip).toHaveCount(0);
  await expect(received.getByRole("row", { name: /Confidence-IA.txt/ }).getByText("99 %", { exact: true })).toBeVisible();
  expect(await page.browser.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.app.screenshot("confidence-dossier-mobile");
  await page.browser.setViewport({ width: 1440, height: 1024 });
  await page.getByRole("button", { name: documents[0].name, exact: true }).click();
  await expect(page.getByRole("region", { name: "Pièces et aperçu", exact: true })).toBeVisible();
  // The shared list previews in place. The direct link still opens the independent drawer.
  await page.goto("/dashboard/affaires/" + projectId + "?intakeDocument=" + documents[0].id + "#intake");
  const drawer = page.getByRole("dialog", { name: "Documents du dossier", exact: true });
  const aiRow = drawer.getByRole("row", { name: /Confidence-IA.txt/ });
  await expect(aiRow.getByText("99 %", { exact: true })).toBeVisible();
  const aiCategory = aiRow.getByRole("combobox", { name: `Catégorie de ${documents[0].name}`, exact: true });
  await aiCategory.selectOption({ value: "cctp" });
  await expect(aiRow.getByText("99 %", { exact: true })).toHaveCount(0);
  await aiCategory.selectOption({ value: "dpgf" });
  await expect(aiRow.getByText("99 %", { exact: true })).toBeVisible();
  await expect(aiRow.getByText("Classé à la main", { exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Importer cette DPGF", exact: true })).toBeVisible();
  await expect(drawer.getByRole("row", { name: /Confidence-format.txt/ })).toContainText("À vérifier");
  const manualRow = drawer.getByRole("row", { name: /Confidence-humain.txt/ });
  await expect(manualRow).toContainText("Classé à la main");
  await expect(manualRow).toContainText("Non analysée");
  await page.app.screenshot("confidence-drawer-desktop");
  const validated = drawer.getByRole("button", { name: /^Validés/ });
  await expect(validated).toContainText("1");
  await validated.click();
  await expect(drawer.getByRole("button", { name: documents[0].name, exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: documents[2].name, exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: /^À vérifier/ }).click();
  await aiCategory.selectOption({ value: "cctp" });
  await expect(aiRow.getByRole("button", { name: "Valider", exact: true })).toBeVisible();
  await aiRow.getByRole("button", { name: "Valider", exact: true }).click();
  await expect(drawer.getByText("1 document enregistré.", { exact: true })).toBeVisible();
  const stored = await client.from("affaire_intake_documents").select("document_kind,classification_source,classified_by,confidence")
    .eq("id", documents[0].id).single();
  expect(stored.data).toEqual({ document_kind: "cctp", classification_source: "manual", classified_by: userId, confidence: 1 });
  await drawer.getByRole("button", { name: /^Validés/ }).click();
  await expect(aiRow.getByText("Classé à la main", { exact: true })).toBeVisible();
  await expect(aiRow.getByText("99 %", { exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: /^Validés/ })).toContainText("2");
  await drawer.getByRole("button", { name: "Fermer", exact: true }).click();
  await page.goto(`/dashboard/affaires/${projectId}?view=dossier`);
  await expect(inlineAiCategory).toHaveValue("cctp");
  const inlineRow = received.getByRole("row", { name: /Confidence-format.txt/ });
  const inlineCategory = inlineRow.getByRole("combobox", { name: `Catégorie de ${documents[1].name}`, exact: true });
  const original = await client.from("affaire_intake_documents").select("storage_path,file_name,size_bytes,extracted_metadata")
    .eq("id", documents[1].id).single();
  expect(original.error).toBeNull();
  await inlineCategory.selectOption({ value: "annexes" });
  const beforeConfirmation = await client.from("affaire_intake_documents").select("document_kind,classification_source")
    .eq("id", documents[1].id).single();
  expect(beforeConfirmation.data).toEqual({ document_kind: "cctp", classification_source: "heuristic" });
  await inlineRow.getByRole("button", { name: `Valider la classification de ${documents[1].name}`, exact: true }).click();
  await expect(inlineRow.getByText("Classé à la main", { exact: true })).toBeVisible();
  await expect(inlineCategory).toHaveValue("annexes");
  const savedInline = await client.from("affaire_intake_documents")
    .select("document_kind,classification_source,classified_by,confidence,storage_path,file_name,size_bytes,extracted_metadata")
    .eq("id", documents[1].id).single();
  expect(savedInline.data).toEqual({ ...original.data, document_kind: "annexes", classification_source: "manual", classified_by: userId, confidence: 1 });
  await page.reload();
  await expect(inlineCategory).toHaveValue("annexes");
  await expect(inlineRow.getByText("Classé à la main", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Documents du dossier", exact: true })).not.toBeVisible();
  await expect(inlineRow).toContainText("Non analysée");
  await page.app.screenshot("inline-classification-saved-desktop");
  async function changeRequest(name: string, action: string) {
    await received.getByRole("button", { name: "Actions pour " + name, exact: true }).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  }
  await changeRequest(documents[1].name, "Définir comme document principal de la demande client");
  await expect(inlineRow).toContainText("Demande principale");
  await page.reload();
  await expect(inlineRow).toContainText("Demande principale");
  await expect(inlineRow).toContainText("Non analysée");
  await changeRequest(documents[0].name, "Remplacer le document principal de la demande client");
  await expect(inlineAiRow).toContainText("Demande principale");
  await expect(received.getByText(/Demande principale/)).toHaveCount(1);
  await changeRequest(documents[0].name, "Retirer le rôle de document principal");
  await expect(received.getByText(/Demande principale/)).toHaveCount(0);
  await expect(splitGrip).toBeVisible();
  await page.browser.setViewport({ width: 390, height: 844 });
  await expect(splitGrip).toHaveCount(0);
  await expect(inlineCategory).toBeVisible();
  expect(await page.browser.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.app.screenshot("inline-classification-saved-mobile");
});
