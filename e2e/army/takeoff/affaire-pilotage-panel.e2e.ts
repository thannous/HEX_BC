import { nativeTest as test, describe, expect, getTenantIdForVersion, buildEstimateName, loginWithUi, localClient, seedHistoricalEstimate, ensureEstimatePdfReady, type NativeUi as Page } from "./native-ui";
import type { Locator } from "e2e";
import { randomUUID } from "node:crypto";
import { waitForHydration } from "../critical/hydration-support";
import { createLineViaApi } from "../critical/fixtures";
import { localTakeoffWorkerClient, seedOwnedSupplyType } from "./fixtures";


async function getAuthenticatedSupabaseClient() { return (await localClient()).client; }

async function createEstimateViaApi(
  page: Page,
  options: {
    projectName: string;
    title: string;
    dateDevis?: string;
    validiteJours?: number;
  }
) {
  const response = await page.request.post("/api/estimates", {
    failOnStatusCode: false,
    data: {
      project: {
        name: `${page.army.runPrefix} ${options.projectName}`,
      },
      version: {
        title: options.title,
        expected_calc_engine_version: 3,
        date_devis: options.dateDevis ?? "2026-03-10",
        validite_jours: options.validiteJours ?? 30,
      },
    },
  });
  const body = await response.text();

  expect(
    response.status(),
    `Failed to create estimate. status=${response.status()} body=${body}`
  ).toBe(201);

  const payload = JSON.parse(body) as {
    data?: {
      version?: {
        id?: string;
        project_id?: string;
      };
      version_id?: string;
      project_id?: string;
    };
    version_id?: string;
    project_id?: string;
  };

  const versionId =
    payload.data?.version?.id ??
    payload.data?.version_id ??
    payload.version_id ??
    null;
  const projectId =
    payload.data?.version?.project_id ??
    payload.data?.project_id ??
    payload.project_id ??
    null;

  if (!versionId || !projectId) {
    throw new Error(`Unable to extract estimate ids from payload: ${body}`);
  }

  return { versionId, projectId };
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

async function seedRegisterEntries(input: {
  projectId: string;
  tenantId: string;
  versionId: string;
  sourceDocumentId: string;
  sourceFileName: string;
}) {
  const sb = await getAuthenticatedSupabaseClient();
  const criticalEntryId = randomUUID();
  const clarifyEntryId = randomUUID();

  const { error: entriesError } = await sb.from("affaire_register_entries").insert([
    {
      id: criticalEntryId,
      tenant_id: input.tenantId,
      project_id: input.projectId,
      source_document_id: input.sourceDocumentId,
      kind: "assumption",
      code: "critical_scope_clarification",
      text: "Clarifier le perimetre exact avec le client",
      severity: "critical",
      status: "open",
      origin_kind: "ai",
      scope_type: "project",
      scope_label: "Dossier",
      source_file_name: input.sourceFileName,
      sync_key: `critical-${criticalEntryId}`,
      metadata: {},
    },
    {
      id: clarifyEntryId,
      tenant_id: input.tenantId,
      project_id: input.projectId,
      source_document_id: input.sourceDocumentId,
      kind: "missing_piece",
      code: "clarify_dpgf_detail",
      text: "DPGF detaille toujours absent pour fiabiliser le chiffrage",
      severity: "warning",
      status: "clarify_with_client",
      origin_kind: "ai",
      scope_type: "project",
      scope_label: "Dossier",
      source_file_name: input.sourceFileName,
      sync_key: `clarify-${clarifyEntryId}`,
      metadata: {},
    },
  ]);

  if (entriesError) {
    throw new Error(`Seed register entries failed: ${entriesError.message}`);
  }

  const { error: eventsError } = await sb.from("affaire_register_events").insert([
    {
      id: randomUUID(),
      tenant_id: input.tenantId,
      project_id: input.projectId,
      version_id: input.versionId,
      entry_id: criticalEntryId,
      event_type: "created",
      after_payload: { status: "open", severity: "critical" },
    },
    {
      id: randomUUID(),
      tenant_id: input.tenantId,
      project_id: input.projectId,
      version_id: input.versionId,
      entry_id: clarifyEntryId,
      event_type: "created",
      after_payload: { status: "clarify_with_client", severity: "warning" },
    },
  ]);

  if (eventsError) {
    throw new Error(`Seed register events failed: ${eventsError.message}`);
  }

  return {
    criticalEntryId,
    clarifyEntryId,
  };
}

async function seedPlanSetWithFile(input: {
  projectId: string;
  versionId: string;
  tenantId: string;
  name: string;
}) {
  const sb = await getAuthenticatedSupabaseClient();
  const planSetId = randomUUID();

  const { error: setError } = await sb.from("plan_sets").insert({
    id: planSetId,
    tenant_id: input.tenantId,
    project_id: input.projectId,
    estimate_version_id: input.versionId,
    name: input.name,
    description: "E2E pilotage panel",
  });

  if (setError) {
    throw new Error(`Seed plan set failed: ${setError.message}`);
  }

  const fileId = randomUUID();
  const { error: fileError } = await sb.from("plan_files").insert({
    id: fileId,
    tenant_id: input.tenantId,
    plan_set_id: planSetId,
    file_path: `${input.tenantId}/${planSetId}/${fileId}/plan-affaire.pdf`,
    file_name: "plan-affaire.pdf",
    file_type: "application/pdf",
    file_size_bytes: 245_760,
    page_count: 2,
  });

  if (fileError) {
    throw new Error(`Seed plan file failed: ${fileError.message}`);
  }

  return { planSetId };
}

async function seedCompletedTakeoffJob(page: Page, input: {
  versionId: string;
  tenantId: string;
  planSetId: string;
  sourceFileName: string;
}) {
  const { client: sb, tenantId } = await localTakeoffWorkerClient(page.army, input.versionId);
  expect(tenantId).toBe(input.tenantId);
  const nowIso = new Date().toISOString();
  const jobId = randomUUID();
  const resultId = randomUUID();

  const { error: jobError } = await sb.from("takeoff_jobs").insert({
    id: jobId,
    tenant_id: input.tenantId,
    estimate_version_id: input.versionId,
    plan_set_id: input.planSetId,
    level: "A",
    status: "completed",
    source_file_name: input.sourceFileName,
    source_file_type: "application/pdf",
    source_file_size_bytes: 1_024,
    schema_version: "v1",
    started_at: nowIso,
    completed_at: nowIso,
  });

  if (jobError) {
    throw new Error(`Seed takeoff job failed: ${jobError.message}`);
  }

  const { error: resultError } = await sb.from("takeoff_results").insert({
    id: resultId,
    tenant_id: input.tenantId,
    job_id: jobId,
    extracted_json: {},
    warnings: [],
    tables: [],
  });

  if (resultError) {
    throw new Error(`Seed takeoff result failed: ${resultError.message}`);
  }

  const { error: itemError } = await sb.from("takeoff_items").insert({
    id: randomUUID(),
    tenant_id: input.tenantId,
    job_id: jobId,
    result_id: resultId,
    designation: "Reserve technique inutile",
    quantity: 4,
    unit: "u",
    confidence: 0.94,
    evidence: "preuve e2e",
    source_file_name: input.sourceFileName,
    source_page: 1,
    metadata: {},
    is_excluded: false,
    is_verified: false,
  });

  if (itemError) {
    throw new Error(`Seed takeoff item failed: ${itemError.message}`);
  }

  return { jobId };
}

async function fetchSupplyTypeId(page: Page, versionId: string) {
  return seedOwnedSupplyType(page.army, versionId);
}

async function seedFinishLineLine(input: {
  tenantId: string;
  versionId: string;
  supplyTypeId: string;
  unitPriceHtCents?: number;
  puHtCents?: number;
  title?: string;
  quantity?: number;
}) {
  const sb = await getAuthenticatedSupabaseClient();
  const sectionId = randomUUID();
  const lineId = randomUUID();
  const quantity = input.quantity ?? 12;
  const puHtCents = input.puHtCents ?? 0;
  const { data: latestRootItems, error: latestRootItemsError } = await sb
    .from("estimate_items")
    .select("position")
    .eq("version_id", input.versionId)
    .is("parent_id", null)
    .order("position", { ascending: false })
    .limit(1);

  if (latestRootItemsError) {
    throw new Error(
      `Load finish line root position failed: ${latestRootItemsError.message}`
    );
  }

  const nextRootPosition = (latestRootItems?.[0]?.position ?? -1) + 1;

  const { error } = await sb.from("estimate_items").insert(
    [
      {
        id: sectionId,
        tenant_id: input.tenantId,
        version_id: input.versionId,
        item_type: "section",
        position: nextRootPosition,
        title: "Section finish line",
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
        title: input.title ?? "Tube cuivre 18",
        description: "ml",
        quantity,
        unit_price_ht_cents: input.unitPriceHtCents ?? 0,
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
        pu_ht_cents: input.puHtCents ?? 0,
        labor_role_id: null,
        category_id: null,
        supply_type_id: input.supplyTypeId,
        selected_supplier_price_id: null,
        line_total_ht_cents: puHtCents * quantity,
        line_tax_cents: Math.round((puHtCents * quantity * 2000) / 10000),
        line_total_ttc_cents:
          puHtCents * quantity +
          Math.round((puHtCents * quantity * 2000) / 10000),
      },
    ] as never
  );

  if (error) {
    throw new Error(`Seed finish line estimate items failed: ${error.message}`);
  }

  return { lineId };
}

async function seedDeliverySite(input: {
  tenantId: string;
  name: string;
  projectCode: string;
}) {
  const sb = await getAuthenticatedSupabaseClient();
  const siteId = randomUUID();
  const uniqueProjectCode = `${input.projectCode}-${siteId.slice(0, 8)}`;

  const { error } = await sb.from("delivery_sites").insert({
    id: siteId,
    tenant_id: input.tenantId,
    name: input.name,
    project_code: uniqueProjectCode,
    address: "1 rue du chantier",
    postal_code: "69000",
    city: "Lyon",
    contact_name: "Chef chantier",
    contact_phone: "0102030405",
    is_active: true,
  });

  if (error) {
    throw new Error(`Seed delivery site failed: ${error.message}`);
  }

  return { siteId };
}

async function seedSelectedSupplierPrice(input: {
  tenantId: string;
  lineId: string;
  supplierName: string;
  productDesignation: string;
  supplierReference: string;
  unitPriceCents: number;
}) {
  const sb = await getAuthenticatedSupabaseClient();
  const supplierId = randomUUID();
  const productId = randomUUID();
  const uniqueReference = `${input.supplierReference}-${productId.slice(0, 8)}`;

  const { error: supplierError } = await sb.from("suppliers").insert({
    id: supplierId,
    tenant_id: input.tenantId,
    name: input.supplierName,
    is_active: true,
  });

  if (supplierError) {
    throw new Error(`Seed supplier failed: ${supplierError.message}`);
  }

  const { error: productError } = await sb.from("products").insert({
    id: productId,
    tenant_id: input.tenantId,
    designation: input.productDesignation,
    reference: uniqueReference,
    unit_price_cents: input.unitPriceCents,
    is_active: true,
  });

  if (productError) {
    throw new Error(`Seed product failed: ${productError.message}`);
  }

  const { data: priceData, error: priceError } = await sb.rpc(
    "create_supplier_catalog_price",
    {
      payload: {
        supplier_id: supplierId,
        product_id: productId,
        supplier_sku: uniqueReference,
        product_url: null,
        price: {
          unit: "ml",
          min_quantity: 1,
          unit_price_cents: input.unitPriceCents,
          currency: "EUR",
          valid_from: new Date().toISOString().slice(0, 10),
          valid_to: null,
          is_active: true,
          notes: "Seed US-5.3",
        },
      },
    }
  );
  const supplierPriceId =
    priceData && typeof priceData === "object" && "id" in priceData
      ? String(priceData.id)
      : null;

  if (priceError || !supplierPriceId) {
    throw new Error(
      `Seed supplier price failed: ${priceError?.message ?? "missing id"}`
    );
  }

  const { error: lineError } = await sb
    .from("estimate_items")
    .update({
      selected_supplier_price_id: supplierPriceId,
      unit_price_ht_cents: input.unitPriceCents,
      pu_ht_cents: input.unitPriceCents,
    })
    .eq("id", input.lineId);

  if (lineError) {
    throw new Error(`Seed estimate line supplier selection failed: ${lineError.message}`);
  }

  return { supplierId, productId, supplierPriceId };
}

// The overview's « Avancement »: the steps from the plan to the price, the total, the points to handle and the pieces.
async function expectPilotageSection(page: Page) {
  await page
    .getByRole("heading", { name: "Du plan au prix" })
    .waitFor({ state: "visible", timeout: 30_000 });
  const pilotageSection = page.getByRole("tabpanel", { name: "Avancement", exact: true });
  await expect(pilotageSection).toBeVisible();
  return pilotageSection;
}

// The workbench shows one domain at a time: the journey and its steps are in « Vue d’ensemble ».
async function openAffaireHub(page: Page, projectId: string) {
  const hubUrl = `/dashboard/affaires/${projectId}?view=overview`;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (attempt === 1) {
      await page.goto(hubUrl, { waitUntil: "domcontentloaded" });
    } else if (attempt === 2) {
      await page.reload();
    } else {
      await page.goto(hubUrl, { waitUntil: "domcontentloaded" });
    }

    let section: Locator;
    try {
      await page.waitForURL(new RegExp(`/dashboard/affaires/${projectId}(?:$|[?#])`), {
        timeout: 15_000,
      });
      section = await expectPilotageSection(page);
    } catch (error) {
      if (attempt === 3) {
        throw error;
      }
      continue;
    }
    // The streamed overview is visible before the pilotage buttons handle clicks.
    await waitForHydration(page.browser);
    return section;
  }

  throw new Error("Affaire hub did not load.");
}

async function clickWithin(section: Locator, role: "button" | "link", name: string) {
  const target = section.getByRole(role, { name });
  await expect(target).toBeVisible();
  await target.click();
}

describe("US-1.3 - pilotage affaire centre sur les exceptions", { session: "army", tags: ["critical", "extended"], timeout: 180_000 }, () => {
  test.beforeEach(async ({ ui: page }) => {
    await loginWithUi(page);
  });

  test("le cockpit guide vers intake, brief, registre et revue takeoff sans dispersion", async ({ ui: page }) => {
    const { versionId, projectId } = await createEstimateViaApi(page, {
      projectName: buildEstimateName("US13-PILOTAGE"),
      title: "US-1.3 Pilotage exceptions",
    });
    const tenantId = await getTenantIdForVersion(versionId);
    const intakeDocument = await seedReviewIntakeDocument({
      projectId,
      tenantId,
    });

    await seedPendingBrief({
      projectId,
      tenantId,
      uploadId: intakeDocument.uploadId,
      sourceDocumentId: intakeDocument.documentId,
      sourceFileName: intakeDocument.fileName,
    });
    const { criticalEntryId } = await seedRegisterEntries({
      projectId,
      tenantId,
      versionId,
      sourceDocumentId: intakeDocument.documentId,
      sourceFileName: intakeDocument.fileName,
    });

    const { planSetId } = await seedPlanSetWithFile({
      projectId,
      versionId,
      tenantId,
      name: "Plans E2E pilotage",
    });
    const { jobId } = await seedCompletedTakeoffJob(page, {
      versionId,
      tenantId,
      planSetId,
      sourceFileName: "plan-affaire.pdf",
    });

    let pilotageSection = await openAffaireHub(page, projectId);

    // Each open point of the register is its own item, the blocking ones first and the only ones marked.
    const points = pilotageSection.getByRole("region", { name: "Points à traiter", exact: true });
    // The pending brief contributes one assumption alongside the two explicitly seeded points.
    // Technical checks join the register only when the brief is confirmed.
    await expect(points.getByRole("listitem")).toHaveCount(4);
    await expect(points.getByText("Acces chantier standard", { exact: true })).toHaveCount(1);
    await expect(points.getByText("Verifier les interfaces", { exact: true })).toHaveCount(0);
    const criticalPoint = points.getByRole("listitem").filter({ hasText: "Clarifier le perimetre exact avec le client" });
    await expect(criticalPoint.getByText("Bloquant", { exact: true })).toBeVisible();
    await expect(pilotageSection.getByRole("link", { name: "Consulter le brief" })).toBeVisible();
    await expect(
      criticalPoint.getByRole("link", { name: "Clarifier le perimetre exact avec le client" })
    ).toHaveAttribute(
      "href",
      `/dashboard/affaires/${projectId}?registerStatus=open&registerSeverity=critical&registerFocus=${criticalEntryId}#register`
    );
    await clickWithin(pilotageSection, "button", "Ouvrir les documents");
    await expect(page.getByRole("dialog", { name: "Documents du dossier", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    pilotageSection = await openAffaireHub(page, projectId);
    await clickWithin(pilotageSection, "link", "Consulter le brief");
    await expect(page.locator("#brief")).toBeVisible();

    pilotageSection = await openAffaireHub(page, projectId);
    await clickWithin(pilotageSection.getByRole("listitem").filter({ hasText: "Clarifier le perimetre exact avec le client" }), "link", "Clarifier le perimetre exact avec le client");
    await expect(
      page.locator("#register").getByText("Clarifier le perimetre exact avec le client", { exact: true }).first()
    ).toBeVisible();

    pilotageSection = await openAffaireHub(page, projectId);
    await expect(pilotageSection).toContainText("1 écart majeur sur les métrés");
    await clickWithin(pilotageSection, "link", "Revoir les exceptions");
    await expect(page.browser).toHaveURL(
      new RegExp(
        `/dashboard/affaires/${projectId}/takeoff/${jobId}/review\\?versionId=${versionId}&view=dpgf&dpgfView=exceptions_only$`
      )
    );
    await expect(
      page.getByRole("heading", { name: /Revue du métré/i })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Revoir les écarts DPGF/i })).toBeVisible();
    // The validation mode offers the DPGF gaps once, beside its summary; the detailed review is the tab « Production ».
    await expect(page.getByRole("tab", { name: /^Production/ })).toBeVisible();
  });

  test("regroupe la remise et masque les achats prématurés", async ({ ui: page }) => {
    const { versionId, projectId } = await seedHistoricalEstimate(page, {
      projectName: buildEstimateName("US51-FINISH"),
      title: "US-5.1 Finish line",
    });
    const tenantId = await getTenantIdForVersion(versionId);
    const supplyTypeId = await fetchSupplyTypeId(page, versionId);

    await seedFinishLineLine({
      tenantId,
      versionId,
      supplyTypeId,
    });

    const overview = await openAffaireHub(page, projectId);
    // The zero-total draft stays in the estimate. Sending is available for inspection in Remise.
    await expect(page.getByRole("link", { name: "Ouvrir le chiffrage", exact: true })).toBeVisible();
    await expect(overview.getByText("1 ligne", { exact: true })).toBeVisible();
    await expect(page.locator("#finish-line-output")).toHaveCount(0);
    await page.getByRole("navigation", { name: "Navigation de l'affaire", exact: true })
      .getByRole("link", { name: "Remise", exact: true }).click();
    const pilotageSection = page.getByRole("region", { name: "Remise et commandes", exact: true });
    await expect(pilotageSection.getByRole("heading", { name: "Documents et envoi", exact: true })).toBeVisible();
    await expect(page.locator("#finish-line-output")).toHaveCount(1);
    await expect(page.locator("#finish-line-orders")).toHaveCount(0);
    await expect(pilotageSection.getByText("Finish line", { exact: true })).toHaveCount(0);
    await expect(pilotageSection.getByRole("button", { name: "Préparer l'envoi", exact: true })).toBeDisabled();
    await expect(pilotageSection.getByRole("list", { name: "Contrôles avant envoi" })).toContainText("PDF du devis à générer");

  });

  test("regroupe PDF, email et BDC dans une seule zone de sortie affaire", async ({ ui: page }) => {
    const projectName = buildEstimateName("US52-SORTIE");
    const { versionId, projectId } = await createEstimateViaApi(page, {
      projectName,
      title: "US-5.2 Sortie finish line",
    });
    const supplyTypeId = await fetchSupplyTypeId(page, versionId);

    await createLineViaApi(page.browser, versionId, `${page.army.runPrefix} fournitures`, {
      supply_type_id: supplyTypeId, unit_code: "u", unit_price_ht_cents: 2_500,
    });
    await ensureEstimatePdfReady(page, versionId);

    const pilotageSection = await openAffaireHub(page, projectId);

    await expect(
      pilotageSection.getByText("Documents et envoi", { exact: true })
    ).toBeVisible();
    await expect(
      pilotageSection.getByRole("button", { name: "Générer le PDF", exact: true })
    ).toBeVisible();
    await expect(
      pilotageSection.getByRole("button", { name: "Préparer l'envoi" })
    ).toBeVisible();
    await expect(
      pilotageSection.getByRole("button", { name: "Exporter le BDC" })
    ).toBeVisible();

    await clickWithin(pilotageSection, "button", "Préparer l'envoi");
    await expect(
      page.getByRole("heading", { name: /Envoyer le devis par e-mail/i })
    ).toBeVisible();
    await expect(page.getByLabel("Objet *")).toHaveValue(`Devis - ${page.army.runPrefix} ${projectName} V1`);
    await page.getByRole("button", { name: "Annuler" }).click();
    await expect(
      page.getByRole("heading", { name: /Envoyer le devis par e-mail/i })
    ).not.toBeVisible();
  });

  test("prepare des brouillons commandes par fournisseur sans cacher les lignes bloquees", async ({ ui: page }) => {
    const { versionId, projectId } = await seedHistoricalEstimate(page, {
      projectName: buildEstimateName("US53-COMMANDES"),
      title: "US-5.3 Brouillons commandes",
    });
    const tenantId = await getTenantIdForVersion(versionId);
    const supplyTypeId = await fetchSupplyTypeId(page, versionId);

    const { lineId: selectedLineId } = await seedFinishLineLine({
      tenantId,
      versionId,
      supplyTypeId,
      title: "Tube cuivre 18",
      quantity: 12,
      unitPriceHtCents: 2_100,
      puHtCents: 2_100,
    });
    await seedFinishLineLine({
      tenantId,
      versionId,
      supplyTypeId,
      title: "Ligne sans prix fournisseur",
      quantity: 4,
      unitPriceHtCents: 1_000,
      puHtCents: 1_000,
    });
    await seedSelectedSupplierPrice({
      tenantId,
      lineId: selectedLineId,
      supplierName: "Best Supplier",
      productDesignation: "Tube cuivre 18",
      supplierReference: "TC18-LIVE",
      unitPriceCents: 2_100,
    });
    const { siteId } = await seedDeliverySite({
      tenantId,
      name: "Chantier Lyon",
      projectCode: "LY-42",
    });

    // The purchase anchor opens « Remise », where the drafts are prepared.
    await page.goto(`/dashboard/affaires/${projectId}#finish-line-orders`, { waitUntil: "domcontentloaded" });
    const pilotageSection = page.getByRole("region", { name: "Remise et commandes", exact: true });
    await expect(pilotageSection).toBeVisible({ timeout: 30_000 });

    await expect(
      pilotageSection.getByRole("heading", { name: "Préparation des achats", exact: true })
    ).toBeVisible();
    await expect(pilotageSection.getByText("À traiter avant la création")).toBeVisible();
    await expect(
      pilotageSection.getByRole("heading", { name: "Brouillons proposés · 1 fournisseur", exact: true })
    ).toBeVisible();
    await expect(pilotageSection.getByText("Best Supplier")).toBeVisible();

    await pilotageSection
      .getByRole("combobox", { name: "Chantier de livraison" })
      .selectOption({ value: siteId });
    const createDraft = pilotageSection.getByRole("button", { name: "Créer le brouillon", exact: true });
    await expect(createDraft).toBeDisabled();
    await pilotageSection.getByRole("checkbox", { name: "J’ai vérifié les lignes, les montants et la livraison.", exact: true }).check();
    await expect(createDraft).toBeEnabled();
    await clickWithin(pilotageSection, "button", "Créer le brouillon");

    await expect(pilotageSection.getByText(/^\d+ brouillons? créés? pour \d+ lignes?\.$/)).toBeVisible();
    await expect(
      pilotageSection.getByRole("link", { name: "Ouvrir le brouillon" })
    ).toHaveAttribute("href", /\/dashboard\/orders\/.+/);
    await expect(pilotageSection.getByText("À traiter avant la création")).toBeVisible();
    await expect(
      pilotageSection.getByText("Aucun prix fournisseur exploitable", { exact: true })
    ).toBeVisible();
    await expect(
      pilotageSection.getByText("Ligne sans prix fournisseur")
    ).toBeVisible();
  });

  test("ouvre les métrés historiques depuis l’affaire", async ({ ui: page }) => {
    const { versionId, projectId } = await createEstimateViaApi(page, {
      projectName: buildEstimateName("US63-HIERARCHIE"),
      title: "US-6.3 Hierarchie des flux",
    });
    const tenantId = await getTenantIdForVersion(versionId);

    const { planSetId } = await seedPlanSetWithFile({
      projectId,
      versionId,
      tenantId,
      name: "Plans de la première version",
    });

    await page.goto(`/dashboard/affaires/${projectId}?view=overview`, { waitUntil: "domcontentloaded" });

    // The study's tools stay folded under the steps, whatever the step.
    await page.getByText("Base du devis et métrés", { exact: true }).click();
    await expect(page.getByRole("region", { name: "Base du devis", exact: true })).toBeVisible();
    await expect(page.getByText("Reprise par l’ancien parcours")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Ouvrir l’ancien parcours" })).toHaveCount(0);
    // The action bar and its link to the affaire's takeoffs belong to « Chiffrage ».
    const navigation = page.getByRole("navigation", { name: "Navigation de l'affaire", exact: true });
    await navigation.getByRole("link", { name: "Chiffrage", exact: true }).click();
    await page.getByRole("button", { name: "Plus", exact: true }).click();
    const affaireTakeoffLink = page.getByRole("menuitem", { name: "Ouvrir les métrés", exact: true });
    await expect(affaireTakeoffLink).toBeVisible();
    await expect(affaireTakeoffLink).toHaveAttribute("href", `/dashboard/affaires/${projectId}?view=takeoff`);
    await page.keyboard.press("Escape");
    await expect(affaireTakeoffLink).not.toBeVisible();

    // The Métrés tab keeps the affaire's navigation visible after a version has been created.
    const metres = navigation.getByRole("link", { name: "Métrés", exact: true });
    await metres.click();
    await expect(page.browser).toHaveURL(`/dashboard/affaires/${projectId}?view=takeoff`);
    await expect(page.getByRole("heading", { name: "Métrés", level: 1, exact: true })).toBeVisible();
    await expect(metres).toHaveAttribute("aria-current", "page");
    await expect(navigation.getByRole("link", { name: "Chiffrage", exact: true })).toBeVisible();
    const firstTakeoff = page.getByRole("link", { name: "Préparer le métré", exact: true });
    await expect(firstTakeoff).toBeVisible();
    await firstTakeoff.click();
    const preparation = page.getByRole("region", { name: "Préparer le métré", exact: true });
    await expect(preparation.getByRole("navigation", { name: "Étapes de préparation du métré", exact: true })).toBeVisible();
    const copy = await page.request.post(`/api/estimates/${versionId}/duplicate`, { failOnStatusCode: false });
    expect(copy.status()).toBe(201);
    const bookmark = `/dashboard/estimates/${versionId}/takeoff/new?plan_set_id=${planSetId}`;
    await page.goto(bookmark);
    // The old bookmark of a version leads to the affaire's options, on its plan set: the launch names no version.
    await expect(page.browser).toHaveURL(`/dashboard/affaires/${projectId}?view=takeoff&metreOptions=1&launchPlanSet=${planSetId}#metre`);
    await expect(preparation.getByLabel("Jeu de plans à analyser")).toHaveValue(planSetId);
    await expect(preparation.getByLabel("Version cible")).toHaveCount(0);
    await page.goto(`/dashboard/affaires/${projectId}/plans`);
    await expect(page.getByRole("heading", { name: "Plans de la première version", exact: true })).toBeVisible();
  });
});
