import { nativeTest as test, describe, expect, extractProjectId, buildEstimateName, createEstimateViaWizard, loginWithUi, localClient, seedHistoricalEstimate, type NativeUi as Page } from "./native-ui";

import { randomUUID } from "node:crypto";


async function getAuthenticatedSupabaseClient() { return (await localClient()).client; }

async function extractProjectContext(projectId: string) {
  const sb = await getAuthenticatedSupabaseClient();
  const { data, error } = await sb
    .from("estimate_projects")
    .select("tenant_id")
    .eq("id", projectId)
    .single();

  if (error) {
    throw new Error(`Cannot resolve project context: ${error.message}`);
  }

  const tenantId = (data as { tenant_id?: string }).tenant_id;
  if (!tenantId) {
    throw new Error("Missing tenant_id for project.");
  }

  return { tenantId };
}

async function seedReviewIntakeDocument(input: {
  projectId: string;
  tenantId: string;
  fileName?: string;
}) {
  const { client: sb, userId } = await localClient();
  const uploadId = randomUUID();
  const documentId = randomUUID();
  const nowIso = new Date().toISOString();
  const fileName = input.fileName ?? "piece-a-revoir.pdf";

  const { error: uploadError } = await sb.from("affaire_intake_uploads").insert({
    id: uploadId,
    created_by: userId,
    tenant_id: input.tenantId,
    project_id: input.projectId,
    status: "ready",
    completed_at: nowIso,
  });

  if (uploadError) {
    throw new Error(`Seed intake upload failed: ${uploadError.message}`);
  }

  const { error: documentError } = await sb.from("affaire_intake_documents").insert({
    id: documentId,
    created_by: userId,
    tenant_id: input.tenantId,
    project_id: input.projectId,
    upload_id: uploadId,
    storage_path: `e2e/intake/${documentId}.pdf`,
    file_name: fileName,
    mime_type: "application/pdf",
    size_bytes: 1_024,
    upload_status: "uploaded",
    classification_status: "ambiguous",
    document_kind: "a_classer",
    confidence: 0.42,
    issues: ["Faible confiance"],
    extracted_metadata: {
      projectName: null,
      clientName: null,
      deadlineAt: null,
      detectedLots: [],
      detectedVariants: [],
    },
    classification_source: "ai",
    classified_at: nowIso,
  });

  if (documentError) {
    throw new Error(`Seed intake document failed: ${documentError.message}`);
  }

  return { uploadId, documentId, fileName };
}

async function seedEstimateLine(input: {
  tenantId: string;
  versionId: string;
  title?: string;
}) {
  const sb = await getAuthenticatedSupabaseClient();
  const sectionId = randomUUID();
  const lineId = randomUUID();

  const { error } = await sb.from("estimate_items").insert(
    [
      {
        id: sectionId,
        tenant_id: input.tenantId,
        version_id: input.versionId,
        item_type: "section",
        position: 0,
        title: "Section cockpit",
        description: null,
        quantity: null,
        unit_price_ht_cents: null,
        tax_rate_bp: null,
        k_fo: null,
        h_mo: null,
        h_mo_majoration: 1,
        k_mo: null,
        h_mo_atelier: null,
        k_mo_atelier: 1,
        labor_role_atelier_id: null,
        h_mo_chantier: null,
        k_mo_chantier: 1,
        labor_role_chantier_id: null,
        pu_ht_cents: null,
        labor_role_id: null,
        category_id: null,
        supply_type_id: null,
        selected_supplier_price_id: null,
        line_total_ht_cents: null,
        line_tax_cents: null,
        line_total_ttc_cents: null,
      },
      {
        id: lineId,
        tenant_id: input.tenantId,
        version_id: input.versionId,
        parent_id: sectionId,
        item_type: "line",
        position: 1,
        title: input.title ?? "Ligne cockpit",
        description: "u",
        quantity: 1,
        unit_price_ht_cents: 1_500,
        tax_rate_bp: 2000,
        k_fo: 1,
        h_mo: 0,
        h_mo_majoration: 1,
        k_mo: 1,
        h_mo_atelier: null,
        k_mo_atelier: 1,
        labor_role_atelier_id: null,
        h_mo_chantier: null,
        k_mo_chantier: 1,
        labor_role_chantier_id: null,
        pu_ht_cents: 1_500,
        labor_role_id: null,
        category_id: null,
        supply_type_id: null,
        selected_supplier_price_id: null,
        line_total_ht_cents: 1_500,
        line_tax_cents: 300,
        line_total_ttc_cents: 1_800,
      },
    ] as never
  );

  if (error) {
    throw new Error(`Seed estimate line failed: ${error.message}`);
  }

  return { lineId };
}

async function seedPendingBrief(input: {
  projectId: string;
  tenantId: string;
  uploadId: string;
  sourceDocumentId: string;
  sourceFileName: string;
}) {
  const sb = await getAuthenticatedSupabaseClient();
  const briefId = randomUUID();
  const nowIso = new Date().toISOString();

  const { error: briefError } = await sb.from("affaire_briefs").insert({
    id: briefId,
    tenant_id: input.tenantId,
    project_id: input.projectId,
    upload_id: input.uploadId,
    status: "a_confirmer",
    summary: "Brief E2E a confirmer",
    project_object: "Construction d'un local technique",
    scope: ["Lot GO"],
    lots: ["GO"],
    received_pieces: [input.sourceFileName],
    assumptions: ["Acces chantier standard"],
    vigilance_points: ["Verifier les interfaces"],
    missing_elements: [],
    generation_metadata: {},
    last_generated_at: nowIso,
  });

  if (briefError) {
    throw new Error(`Seed affaire brief failed: ${briefError.message}`);
  }

  const { error: sourceError } = await sb.from("affaire_brief_source_links").insert({
    id: randomUUID(),
    tenant_id: input.tenantId,
    project_id: input.projectId,
    brief_id: briefId,
    source_document_id: input.sourceDocumentId,
    block_key: "summary",
    entry_index: 0,
    source_file_name: input.sourceFileName,
  });

  if (sourceError) {
    throw new Error(`Seed affaire brief source failed: ${sourceError.message}`);
  }
}

async function openCommandPalette(page: Page) {
  // Prove the freshly navigated hub has attached its handlers before sending
  // a keyboard event (a visible server-rendered heading is insufficient).
  await page.getByRole("button", { name: "Plus", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).not.toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: /Recherche rapide/i });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function readPreviewText(page: Page) {
  const dialogs = page.getByRole("dialog");
  const count = await dialogs.count();
  expect(count).toBeGreaterThan(0);
  const preview = dialogs.nth(count - 1);
  await expect(preview).toBeVisible();
  return (await preview.textContent() ?? "").trim();
}

async function closePreview(page: Page) {
  const dialogs = page.getByRole("dialog");
  const count = await dialogs.count();
  expect(count).toBeGreaterThan(0);
  const preview = dialogs.nth(count - 1);
  await preview.getByRole("button", { name: /Annuler/i }).click();
}

async function clickCockpitAction(page: Page, label: string) {
  const inlineAction = page.locator(".cockpit-command-strip button").filter({ hasText: label });
  if (await inlineAction.isVisible().catch(() => false)) {
    await inlineAction.click();
    return;
  }

  const overflowToggle = page
    .locator(".cockpit-command-strip button")
    .filter({ hasText: /^\+\d+ autre/ })
    .first();
  await expect(overflowToggle).toBeVisible();
  await overflowToggle.click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
}

// The contextual strip and the action bar belong to « Chiffrage »: the workbench shows one domain at a time.
describe("EST-374 — Command bar contextuelle du cockpit affaire", { session: "army", tags: ["critical", "extended"], timeout: 180_000 }, () => {
  test.beforeEach(async ({ ui: page }) => {
    await loginWithUi(page);
  });

  test("ouvre le meme preview Prepare validation depuis le strip inline et Ctrl+K", async ({ ui: page }) => {
    const { versionId } = await seedHistoricalEstimate(page, {
      projectName: buildEstimateName("EST374-PREVIEW"),
      title: "EST-374 Preview",
    });
    const projectId = await extractProjectId(page, versionId);
    const { tenantId } = await extractProjectContext(projectId);
    await seedEstimateLine({
      tenantId,
      versionId,
      title: "Ligne validation",
    });

    await page.goto(`/dashboard/affaires/${projectId}?view=estimate`);
    await expect(page.locator(".cockpit-command-strip")).toBeVisible();
    await clickCockpitAction(page, "Préparer la validation");

    const inlinePreviewText = await readPreviewText(page);
    expect(inlinePreviewText).toContain("Préparer la validation");
    expect(inlinePreviewText).toContain(
      "Soumettre le chiffrage pour validation par la direction.",
    );
    await closePreview(page);

    const palette = await openCommandPalette(page);
    await palette.getByRole("option", { name: /Préparer la validation/i }).click();

    const palettePreviewText = await readPreviewText(page);
    expect(palettePreviewText).toBe(inlinePreviewText);
  });

  test("propose le parcours intake a revoir et route le hub avec le filtre adequat", async ({ ui: page }) => {
    const { versionId } = await createEstimateViaWizard(page, {
      projectName: buildEstimateName("EST374-INTAKE"),
      title: "EST-374 Intake review",
    });
    const projectId = await extractProjectId(page, versionId);
    const { tenantId } = await extractProjectContext(projectId);

    await seedReviewIntakeDocument({
      projectId,
      tenantId,
    });

    await page.goto(`/dashboard/affaires/${projectId}?view=estimate`);

    const palette = await openCommandPalette(page);
    await palette.getByRole("option", { name: /Confirmer 1 pièce à revoir/i }).click();

    await expect(page.browser).toHaveURL(
      new RegExp(`/dashboard/affaires/${projectId}\\?intakeFilter=a_revoir`),
    );
    const documents = page.getByRole("dialog", { name: "Documents du dossier", exact: true });
    // The drawer opens on the pieces to review. The file name is both the row's button and the
    // title of the side preview of the selected row, so the row is reached by its button.
    await expect(documents.getByRole("button", { name: /^À vérifier/ })).toHaveAttribute("aria-pressed", "true");
    await expect(documents.getByRole("button", { name: "piece-a-revoir.pdf", exact: true })).toBeVisible();
    await expect(documents.getByRole("complementary", { name: "Aperçu de la pièce sélectionnée", exact: true }))
      .toContainText("piece-a-revoir.pdf");
  });

  test("propose le brief a confirmer puis ouvre le panneau brief apres validation du preview", async ({ ui: page }) => {
    const { versionId } = await createEstimateViaWizard(page, {
      projectName: buildEstimateName("EST374-BRIEF"),
      title: "EST-374 Brief confirm",
    });
    const projectId = await extractProjectId(page, versionId);
    const { tenantId } = await extractProjectContext(projectId);
    const seededDocument = await seedReviewIntakeDocument({
      projectId,
      tenantId,
      fileName: "brief-source.pdf",
    });

    await seedPendingBrief({
      projectId,
      tenantId,
      uploadId: seededDocument.uploadId,
      sourceDocumentId: seededDocument.documentId,
      sourceFileName: seededDocument.fileName,
    });

    await page.goto(`/dashboard/affaires/${projectId}?view=estimate`);

    const palette = await openCommandPalette(page);
    await palette.getByRole("option", { name: /Confirmer le brief affaire/i }).click();

    const preview = page.getByRole("dialog").last();
    await expect(preview).toContainText("Confirmer le brief affaire");
    await expect(preview).toContainText(
      "Valider le cadrage du dossier pour debloquer la suite du chiffrage assiste.",
    );
    await preview.getByRole("button", { name: /Confirmer/i }).click();

    const confirmBrief = page.getByRole("region", { name: "Brief affaire", exact: true })
      .getByRole("button", { name: "Préparer le métré", exact: true });
    await expect(confirmBrief).toBeDisabled();
    for (const label of ["Périmètre", "Hypothèses", "Points de vigilance", "Réserves"]) {
      await page.getByRole("button", { name: `Valider la rubrique – ${label}`, exact: true }).click();
    }
    await confirmBrief.click();
    await expect(page.getByRole("heading", { name: "Préparer le métré", exact: true })).toBeVisible();
  });
});
