import { PDFDocument } from "pdf-lib";
import { reviewBriefSections } from "../critical/brief-review-support";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect } from "e2e";

import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { apiRequest, armyTest, createEstimateViaWizard, readEstimate, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { readPlanFiles, readPlanSets } from "../critical/plans-support";
import { localClient } from "./native-ui";

armyTest("INT01 real dossier upload survives unavailable AI and manual classification primary selection and brief confirmation persist", {
  session: "army", trace: "off", tags: ["critical", "intake-dossier", "local"], timeout: 240_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-INT01`, title: "Dossier de consultation" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  const fixtures = [
    { name: `${army.runPrefix}-DPGF.csv`, bytes: Buffer.from("designation;quantity;unit\nTube cuivre;12;m\n") },
    { name: `${army.runPrefix}-plan.pdf`, bytes: await readFile(path.resolve("e2e/fixtures/sample-plan.pdf")) },
    { name: `${army.runPrefix}-CCTP-original.txt`, bytes: Buffer.from("CCTP plomberie : tube cuivre et calorifuge.") },
    { name: `${army.runPrefix}-piece-a-classer.txt`, bytes: Buffer.from("CCTP corrige : calorifuge et supports a confirmer.") },
  ];
  const empty = path.join(directory, "vide.csv");
  await writeFile(empty, "");
  for (const file of fixtures) await writeFile(path.join(directory, file.name), file.bytes);
  const documents = async () => {
    const result = await client.from("affaire_intake_documents").select("id,file_name,storage_path,size_bytes,upload_status,classification_status,classification_source,document_kind,document_priority")
      .eq("project_id", ids.projectId).order("file_name");
    if (result.error) throw new Error(`Owned dossier read failed: ${result.error.code}`);
    return result.data;
  };
  // An empty dossier's overview: its pieces' step in small, the dossier's upload (and its messages) beside it.
  await app.open(`/dashboard/affaires/${ids.projectId}?view=overview`);
  await expect(screen.getByRole("region", "Du plan au prix", { exact: true }).getByRole("group", "Ajouter les pièces", { exact: true })).toBeVisible();
  // The upload's input reads its files only once React handles it: an earlier choice is lost.
  await waitForHydration(browser);
  const upload = browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first();
  await upload.setInputFiles(empty);
  await expect(screen.getByText('"vide.csv" est vide.', { exact: true })).toBeVisible();
  expect(await documents()).toEqual([]);
  await upload.setInputFiles(fixtures.slice(0, 2).map((file) => path.join(directory, file.name)));
  await expect.poll(async () => (await documents()).map(doc => doc.classification_status)).toEqual(["awaiting_launch", "awaiting_launch"]);
  await app.open(`/dashboard/affaires/${ids.projectId}?view=overview`);
  await expect(screen.getByRole("region", "Du plan au prix", { exact: true })).toBeVisible();
  await expect(screen.getByRole("region", "Analyse du dossier", { exact: true })).toHaveCount(0);
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  await screen.getByRole("button", "Ajouter des pièces", { exact: true }).click();
  await screen.getByRole("dialog", "Ajouter des documents", { exact: true })
    .getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(fixtures.slice(2).map((file) => path.join(directory, file.name)));
  await expect.poll(async () => (await documents()).filter(doc => doc.classification_status === "awaiting_launch").length).toBe(4);
  const before = await client.from("affaire_briefs").select("id").eq("project_id", ids.projectId);
  expect(before.error).toBe(null);
  expect(before.data).toEqual([]);
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier#intake`);
  const drawer = screen.getByRole("dialog", "Documents du dossier", { exact: true });
  await expect(drawer.getByRole("button", "Classer les pièces", { exact: true })).toHaveCount(0);
  // « Tous » no longer repeats the count of the head: the rows say that every piece is listed.
  await drawer.getByRole("button", "Tous", { exact: true }).click();
  await expect(drawer.getByRole("checkbox", /^Sélectionner .+\.(?:csv|pdf|txt)$/)).toHaveCount(4);
  await expect(drawer.getByRole("columnheader", "Type", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("row").filter({ hasText: fixtures[0].name }).getByRole("cell", "CSV", { exact: true })).toBeVisible();
  for (const file of fixtures.slice(0, 2)) {
    await drawer.getByRole("checkbox", `Sélectionner ${file.name}`, { exact: true }).click();
  }
  await drawer.getByRole("button", "Analyser la sélection (2)", { exact: true }).click();
  await screen.getByRole("dialog", "Analyser les pièces", { exact: true })
    .getByRole("button", "Lancer l’analyse", { exact: true }).click();
  for (const [index, category] of ["dpgf", "plans"].entries()) {
    await expect(drawer.getByLabel(`Catégorie de ${fixtures[index].name}`, { exact: true })).toHaveValue(category);
  }
  expect((await documents()).filter(doc => doc.classification_status === "awaiting_launch")
    .map(doc => doc.file_name).sort()).toEqual(fixtures.slice(2).map(file => file.name).sort());
  await expect.poll(async () => {
    const [set] = await readPlanSets(browser, ids.projectId);
    return set ? (await readPlanFiles(browser, set.id)).map(file => file.file_name) : [];
  }, { timeout: 30_000 }).toEqual([fixtures[1].name]);
  await drawer.getByRole("button", /^Non validés\s*2$/).click();
  const waitingScreenshot = await app.screenshot("intake-awaiting-launch");
  await drawer.getByRole("button", "Classer les pièces", { exact: true }).click();
  await expect.poll(async () => {
    const found = await documents();
    return found.length === fixtures.length && found.every((doc) => !["awaiting_launch", "queued", "processing"].includes(doc.classification_status));
  }, { timeout: 60_000 }).toBe(true);
  const uploaded = await documents();
  expect(uploaded.map((doc) => doc.file_name).sort()).toEqual(fixtures.map((file) => file.name).sort());
  for (const doc of uploaded) {
    const fixture = fixtures.find((file) => file.name === doc.file_name)!;
    expect(doc).toMatchObject({ upload_status: "uploaded", size_bytes: fixture.bytes.length, classification_source: "heuristic" });
    const stored = await client.storage.from("affaire-intake").download(doc.storage_path!);
    expect(stored.error).toBe(null);
    expect(createHash("sha256").update(Buffer.from(await stored.data!.arrayBuffer())).digest("hex"))
      .toBe(createHash("sha256").update(fixture.bytes).digest("hex"));
  }
  expect((await client.from("affaire_briefs").select("id").eq("project_id", ids.projectId)).data).toEqual([]);
  await expect(screen.getByRole("button", "Préparer le brief", { exact: true })).toHaveCount(0);
  const ambiguous = uploaded.find((doc) => doc.file_name.endsWith("-piece-a-classer.txt"))!;
  expect(ambiguous.document_kind).toBe("a_classer");
  // The deep link highlights the piece's row in the dossier table; its actions live in the row's details dialog.
  const row = browser.locator(`[aria-label="Dossier de consultation"] tr[data-document-id="${ambiguous.id}"]`);
  const openDetails = async () => {
    await expect(row).toHaveAttribute("aria-selected", "true");
    await row.getByRole("button", `Détails de ${ambiguous.file_name}`, { exact: true }).click();
    return screen.getByRole("dialog", "Document et détails", { exact: true });
  };
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${ambiguous.id}#intake`);
  let details = await openDetails();
  await details.getByRole("button", "Reclasser", { exact: true }).click();
  await details.getByLabel("Nouvelle catégorie", { exact: true }).selectOption({ value: "cctp" });
  await details.getByRole("button", "Valider", { exact: true }).click();
  await expect.poll(async () => (await documents()).find((doc) => doc.id === ambiguous.id)).toMatchObject({
    document_kind: "cctp", classification_status: "classified", classification_source: "manual",
  });
  // Reopening the same deep link is an in-page hash navigation that keeps the modal open: reload instead,
  // which also shows the manual category after a fresh read.
  await browser.reload();
  details = await openDetails();
  await expect(details.getByText("CCTP", { exact: true })).toBeVisible();
  await details.getByRole("button", "Définir comme principal", { exact: true }).click();
  await expect.poll(async () => (await documents()).filter((doc) => doc.document_kind === "cctp" && doc.document_priority === "primary").map((doc) => doc.id)).toEqual([ambiguous.id]);
  const sets = await readPlanSets(browser, ids.projectId);
  expect(sets).toHaveLength(1);
  expect(sets[0].project_id).toBe(ids.projectId);
  (army.ownedPlanSets ??= []).push({ projectId: ids.projectId, planSetId: sets[0].id, tenantId: sets[0].tenant_id });
  const plans = await readPlanFiles(browser, sets[0].id);
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatchObject({ file_name: fixtures[1].name, file_size_bytes: fixtures[1].bytes.length });

  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  const table = screen.getByRole("table", "Documents reçus", { exact: true });
  for (const piece of uploaded.filter(piece => piece.id !== ambiguous.id)) {
    await table.getByRole("button", `Valider la classification de ${piece.file_name}`, { exact: true }).click();
  }
  await screen.getByRole("button", "Préparer le brief", { exact: true }).click();
  await expect.poll(async () => {
    const response = await apiRequest<{ data?: { workspace: Pick<AffaireIntakeWorkspace, "briefDraft" | "launchRunning"> } }>(
      browser, "GET", `/api/affaires/${ids.projectId}/intake`);
    const workspace = response.body?.data?.workspace;
    return { status: response.status, brief: workspace?.briefDraft?.status, launchRunning: workspace?.launchRunning };
  }, { timeout: 60_000 }).toEqual({ status: 200, brief: "a_confirmer", launchRunning: false });

  await app.open(`/dashboard/affaires/${ids.projectId}#brief`);
  const brief = screen.getByRole("region", "Brief affaire", { exact: true });
  await expect(brief).toBeVisible();
  await brief.getByRole("button", "Définir ma consigne", { exact: true }).click();
  const instruction = "Atelier technique uniquement";
  await brief.getByLabel("Ma consigne de chiffrage", { exact: true }).fill(instruction);
  await brief.getByRole("button", "Enregistrer la consigne", { exact: true }).click();
  // Text inside the editor is visible before the save finishes. Wait for the persisted view.
  await expect(brief.getByRole("button", "Modifier la consigne", { exact: true })).toBeEnabled();
  await browser.reload();
  await expect(brief.getByText(instruction, { exact: true })).toBeVisible();
  await brief.getByRole("link", "Vérifier le périmètre des plans", { exact: true }).click();
  const preparation = screen.getByRole("region", "Préparer le métré", { exact: true });
  await expect(preparation.getByRole("button", /Plans et périmètre$/)).toHaveAttribute("aria-current", "step");
  const contour = screen.getByRole("dialog", "Préparation du plan", { exact: true });
  await expect(contour).toHaveCount(0);
  const perimeter = preparation.getByRole("combobox", /^Lecture de /);
  await expect(perimeter).toHaveValue("whole");
  const roleProposal = preparation.getByRole("button", "Proposer les rôles avec l’IA", { exact: true });
  await expect(roleProposal).toHaveCount(0);
  await perimeter.selectOption({ value: "zone" });
  await expect(contour.getByText(instruction, { exact: true })).toBeVisible();
  await contour.getByLabel("Nom de la zone", { exact: true }).fill("Atelier");
  const drawing = contour.getByRole("button", "Pointer sur le plan, page 1", { exact: true });
  await expect(drawing).toBeEnabled({ timeout: 45_000 });
  await drawing.focus();
  await browser.keyboard.press("Enter");
  await expect(contour.getByText("1 sommet", { exact: true })).toBeVisible();
  const view = () => browser.evaluate(() => {
    const frame = document.querySelector('[aria-label="Vue du périmètre"]')!;
    const rect = frame.getBoundingClientRect();
    const sheet = frame.querySelector("canvas")!.getBoundingClientRect();
    const handle = frame.querySelector('[aria-label="Sommet 1"]')!.getBoundingClientRect();
    return { x: rect.left + rect.width * 0.6, y: rect.top + rect.height * 0.6, width: sheet.width,
      top: frame.scrollTop, point: (handle.x + handle.width / 2 - sheet.left) / sheet.width };
  });
  const start = await view();
  await contour.getByRole("button", "Agrandir le plan", { exact: true }).click();
  await expect.poll(async () => (await view()).width).toBeGreaterThan(start.width * 1.8);
  const hand = contour.getByRole("button", "Déplacer", { exact: true });
  await hand.click();
  const enlarged = await view();
  await browser.mouse.move(enlarged.x, enlarged.y);
  await browser.mouse.down();
  try {
    await browser.mouse.move(enlarged.x - 24, enlarged.y - 44);
  } finally {
    await browser.mouse.up();
  }
  await expect.poll(async () => (await view()).top).toBeGreaterThan(enlarged.top + 30);
  expect((await view()).point).toBeCloseTo(start.point, 2);
  await expect(contour.getByText("1 sommet", { exact: true })).toBeVisible();
  await hand.click();
  await contour.getByRole("button", "Ajuster", { exact: true }).click();
  await expect.poll(async () => (await view()).width).toBeCloseTo(start.width, 0);
  await expect(drawing).toBeEnabled();
  await drawing.focus();
  for (const key of ["Shift+ArrowRight", "Enter", "Shift+ArrowDown", "Enter", "Shift+ArrowLeft", "Enter"]) {
    await browser.keyboard.press(key);
  }
  await contour.getByRole("button", "Retenir le périmètre", { exact: true }).click();
  await expect(contour.getByText("Tracé retenu", { exact: true })).toBeVisible();
  await contour.getByRole("button", "Liste des plans", { exact: true }).click();
  await expect(perimeter).toHaveValue("zone");
  const filters = preparation.getByRole("button", /^Filtres, zones et exclusions/);
  if (await filters.getAttribute("aria-expanded") !== "true") await filters.click();
  const scope = preparation.getByRole("region", "Périmètre retenu", { exact: true });
  const zones = preparation.getByRole("region", "Zones délimitées sur plan", { exact: true });
  const retainedContour = zones.getByRole("list").getByRole("listitem");
  await expect(retainedContour).toBeVisible();
  await expect(retainedContour).toContainText("Atelier · À mesurer");
  const thumbnail = scope.getByRole("button", /^Agrandir le tracé de Atelier/);
  await expect(thumbnail).toBeEnabled();
  await expect.poll(() => browser.evaluate(() => {
    const preview = document.querySelector('[aria-label^="Agrandir le tracé"]');
    const sheet = preview?.querySelector("canvas");
    const frame = preview?.getBoundingClientRect();
    const trace = preview?.querySelector("svg polygon")?.getBoundingClientRect();
    return Boolean(sheet?.width && frame && trace && trace.width > 0 && trace.height > 0
      && trace.left >= frame.left && trace.right <= frame.right && trace.top >= frame.top && trace.bottom <= frame.bottom);
  }), { timeout: 45_000 }).toBe(true);
  await thumbnail.focus();
  await app.screenshot("intake-perimetre-retenu");
  await zones.getByRole("button", "Modifier la zone Atelier", { exact: true }).click();
  await expect(screen.getByRole("dialog", "Délimiter une zone sur le plan", { exact: true }).getByRole("status").getByText("4 sommets", { exact: true })).toBeVisible({ timeout: 45_000 });
  await browser.keyboard.press("Escape");
  await preparation.getByRole("button", "Revoir le brief", { exact: true }).click();
  await reviewBriefSections(screen);
  await brief.getByRole("button", "Préparer le métré", { exact: true }).click();
  await expect(roleProposal).toBeVisible();
  await preparation.getByRole("button", "Confirmer le brief sans lancer", { exact: true }).click();
  await expect(brief.getByText("Brief de référence", { exact: true })).toBeVisible();
  await browser.reload();
  await expect(brief.getByText("Brief de référence", { exact: true })).toBeVisible();
  const persisted = await client.from("affaire_briefs").select("id,status,confirmed_at").eq("project_id", ids.projectId).single();
  expect(persisted.error).toBe(null);
  expect(persisted.data?.status).toBe("confirme");
  expect(persisted.data?.confirmed_at).toBeTruthy();
  expect((await documents()).filter((doc) => doc.document_kind === "cctp" && doc.document_priority === "primary").map((doc) => doc.id)).toEqual([ambiguous.id]);
  expect(await readPlanFiles(browser, sets[0].id)).toEqual(plans);
  expect((await readEstimate(browser, ids.versionId)).items).toEqual([]);

  // Deleting the last plan reopens its gap wherever the dossier is derived: the register's
  // advisory question, the synced plan set and the confirmed brief that listed it.
  const plan = (await documents()).find((doc) => doc.file_name === fixtures[1].name)!;
  const plansGap = async () => (await client.from("affaire_register_entries").select("severity,is_active")
    .eq("project_id", ids.projectId).eq("kind", "missing_piece").eq("code", "missing_plans").eq("is_active", true)).data;
  const readBrief = async () => (await client.from("affaire_briefs").select("status,confirmed_at,received_pieces")
    .eq("project_id", ids.projectId).single()).data!;
  expect(await plansGap()).toEqual([]);
  expect((await readBrief()).received_pieces).toContain(`Plans · ${plan.file_name}`);
  // The dossier table lives in the « Documents du dossier » drawer, which #brief leaves closed
  // (f63d9cd6): the piece's link opens it on its row, as for the reclassification above.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${plan.id}#intake`);
  const planRow = browser.locator(`[aria-label="Dossier de consultation"] tr[data-document-id="${plan.id}"]`);
  await expect(planRow).toHaveAttribute("aria-selected", "true");
  await planRow.getByRole("button", `Détails de ${plan.file_name}`, { exact: true }).click();
  await screen.getByRole("dialog", "Document et détails", { exact: true }).getByRole("button", "Supprimer la copie", { exact: true }).click();
  await screen.getByRole("button", "Confirmer la suppression", { exact: true }).click();
  await expect(planRow).toHaveCount(0);
  expect((await documents()).find((doc) => doc.id === plan.id)).toMatchObject({ upload_status: "rejected", storage_path: null });
  await expect.poll(plansGap).toEqual([{ severity: "warning", is_active: true }]);
  await screen.getByRole("button", "Actualiser le brief", { exact: true }).click();
  await expect.poll(async () => (await readBrief()).received_pieces).not.toContain(`Plans · ${plan.file_name}`);
  const reopened = await readBrief();
  expect(reopened.confirmed_at).toBeNull();
  expect(reopened.received_pieces.filter((entry: string) => entry.includes(plan.file_name))).toEqual([]);
  expect(await readPlanFiles(browser, sets[0].id)).toEqual([]);

  // Deleting the principal CCTP while another CCTP remains hands it the principal role.
  const remainingCctp = (await documents()).find((doc) => doc.file_name === fixtures[2].name)!;
  const primaryRow = browser.locator(`[aria-label="Dossier de consultation"] tr[data-document-id="${ambiguous.id}"]`);
  await primaryRow.getByRole("button", `Détails de ${ambiguous.file_name}`, { exact: true }).click();
  await screen.getByRole("dialog", "Document et détails", { exact: true }).getByRole("button", "Supprimer la copie", { exact: true }).click();
  await screen.getByRole("button", "Confirmer la suppression", { exact: true }).click();
  await expect(primaryRow).toHaveCount(0);
  expect((await documents()).find((doc) => doc.id === ambiguous.id)).toMatchObject({ upload_status: "rejected", document_priority: "secondary", storage_path: null });
  const primaryCctp = (await documents()).filter((doc) => doc.document_kind === "cctp" && doc.document_priority === "primary").map((doc) => doc.id);
  expect(primaryCctp).toEqual([remainingCctp.id]);
  await recordEvidence(army, "INT01-dossier-complete", { ids, waitingScreenshot, documents: await documents(), planSetId: sets[0].id, plans, brief: persisted.data,
    afterPlanDeletion: { deletedDocumentId: plan.id, plansGap: await plansGap(), brief: reopened },
    afterPrimaryCctpDeletion: { deletedDocumentId: ambiguous.id, primaryCctp },
    uploadedBytesVerified: true, emptyFileRejected: true, boundary: "Real upload, Storage, heuristic fallback, manual classification/primary, brief confirmation, last-plan and principal-CCTP deletion. External AI disabled by owned campaign." });
});

armyTest("INTV01 preanalysis distinguishes layout schematic section and shows the conflicting source pages", {
  session: "army", trace: "off", tags: ["critical", "intake-dossier", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ids = await createEstimateViaWizard({ app, screen, browser },
    { projectName: `${army.runPrefix}-INTV01`, title: "Comparaison des vues" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  const fixtures = [
    { name: "Implantation.pdf", title: "Plan d'implantation", kind: "implantation", label: "Vanne V-01 EFS DN 50" },
    { name: "Synoptique.pdf", title: "Schema de principe", kind: "synoptique", label: "Vanne V-01 EFS DN 40" },
    { name: "Coupe.pdf", title: "Coupe A-A", kind: "coupe", label: "Pompe P-02" },
  ];
  for (const file of fixtures) {
    const pdf = await PDFDocument.create();
    if (file.kind === "synoptique") pdf.addPage().drawText("Synoptique");
    const page = pdf.addPage([900, 750]);
    if (file.kind === "implantation") {
      page.drawText("ECHELLE 1/100", { x: 45, y: 545 });
      page.drawText("ECHELLE 1/50", { x: 500, y: 545 });
      page.drawLine({ start: { x: 90, y: 450 }, end: { x: 270, y: 450 }, thickness: 2 });
    }
    page.drawText(file.title, { x: 30, y: 680 });
    page.drawText(file.label, { x: 30, y: 620 });
    await writeFile(path.join(directory, file.name), await pdf.save());
  }
  await app.open(`/dashboard/affaires/${ids.projectId}?view=overview`);
  await waitForHydration(browser);
  await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first()
    .setInputFiles(fixtures.map(file => path.join(directory, file.name)));
  const documents = async () => {
    const result = await client.from("affaire_intake_documents").select("file_name,upload_status,classification_status,extracted_metadata").eq("project_id", ids.projectId);
    if (result.error) throw new Error(result.error.code);
    return result.data;
  };
  // Rows exist before their bytes finish uploading. Wait for all three before opening a fresh view.
  await expect.poll(async () => (await documents()).filter(doc =>
    doc.upload_status === "uploaded" && doc.classification_status === "awaiting_launch").length).toBe(3);
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier#intake`);
  const drawer = screen.getByRole("dialog", "Documents du dossier", { exact: true });
  await drawer.getByRole("button", "Tous", { exact: true }).click();
  await expect(drawer.getByRole("checkbox", /^Sélectionner .+\.pdf$/)).toHaveCount(3);
  for (const file of fixtures) await drawer.getByRole("checkbox", `Sélectionner ${file.name}`, { exact: true }).click();
  await drawer.getByRole("button", "Analyser la sélection (3)", { exact: true }).click();
  await screen.getByRole("dialog", "Analyser les pièces", { exact: true })
    .getByRole("button", "Lancer l’analyse", { exact: true }).click();
  for (const file of fixtures) {
    await expect(drawer.getByLabel(`Catégorie de ${file.name}`, { exact: true })).toHaveValue(`plans:${file.kind}`, { timeout: 30_000 });
  }
  await drawer.getByText(/1 écart possible/).click();
  await expect(drawer.getByText(/DN · (40 \/ 50|50 \/ 40)/)).toBeVisible();
  await drawer.getByRole("button", "Synoptique · Synoptique.pdf · p. 2", { exact: true }).click();
  await expect(drawer.getByText("2 / 2", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("img", "Synoptique.pdf — page 2", { exact: true })).toBeVisible();
  const enlargePdf = drawer.getByRole("button", "Agrandir le document", { exact: true });
  const plus = "Agrandir le PDF";
  await drawer.getByRole("button", plus, { exact: true }).click();
  await drawer.getByRole("button", plus, { exact: true }).click();
  await enlargePdf.click();
  const synoptic = screen.getByRole("dialog", "Synoptique.pdf", { exact: true });
  await expect(synoptic.getByRole("img", "Synoptique.pdf — page 2", { exact: true })).toBeVisible();
  await expect(synoptic.getByRole("button", "150 %", { exact: true })).toBeVisible();
  // Go well past the full-page backing budget. The tile must add real PDF pixels and
  // disappear after reset, leaving the ordinary canvas and the original reading position.
  for (let step = 0; step < 9; step++) await synoptic.getByRole("button", plus, { exact: true }).click();
  const magnified = synoptic.getByRole("button", "1600 %", { exact: true });
  await expect(magnified).toBeVisible();
  await expect.poll(() => browser.evaluate(() => {
    const sheet = document.querySelector('[role="dialog"] .document-pdf-sheet');
    const base = sheet?.querySelector<HTMLCanvasElement>('canvas[role="img"]');
    const tile = sheet?.querySelector<HTMLCanvasElement>('canvas[aria-hidden="true"]:not([hidden])');
    return !!base && !!tile && tile.width / tile.getBoundingClientRect().width >
      base.width / base.getBoundingClientRect().width && tile.width * tile.height <= 4194304;
  })).toBe(true);
  await magnified.click();
  for (let step = 0; step < 2; step++) await synoptic.getByRole("button", plus, { exact: true }).click();
  await synoptic.getByRole("button", "Page PDF précédente", { exact: true }).click();
  await expect(synoptic.getByRole("img", "Synoptique.pdf — page 1", { exact: true })).toBeVisible();
  await synoptic.getByRole("button", plus, { exact: true }).click();
  await synoptic.getByRole("button", "Fermer", { exact: true }).click();
  await expect(drawer.getByRole("img", "Synoptique.pdf — page 1", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("button", "175 %", { exact: true })).toBeVisible();
  const comparison = await app.screenshot("intake-drawing-views");
  await drawer.getByText(/1 écart possible/).click();
  await drawer.getByLabel("Catégorie de Coupe.pdf", { exact: true }).selectOption({ value: "plans:synoptique" });
  await drawer.getByRole("row").filter({ hasText: "Coupe.pdf" }).getByRole("button", /^(Valider|Enregistrer)$/).click();
  await expect.poll(async () => (await documents()).find(doc => doc.file_name === "Coupe.pdf")?.extracted_metadata)
    .toMatchObject({ drawingView: { kind: "synoptique", manual: true } });
  const layout = drawer.getByRole("row").filter({ hasText: "Implantation.pdf" });
  await expect(layout.getByRole("cell", "PDF", { exact: true })).toBeVisible();
  await expect(layout.getByRole("combobox")).toHaveCount(1);
  await layout.getByRole("button", "Actions pour Implantation.pdf", { exact: true }).click();
  await screen.getByRole("menuitem", "Voir les échelles", { exact: true }).click();
  const controls = drawer.getByRole("region", "Échelles par zone", { exact: true });
  await expect(controls.getByText("2 échelles · 2 zones", { exact: true })).toBeVisible({ timeout: 30_000 });
  await drawer.getByRole("button", "Agrandir le document", { exact: true }).click();
  const expanded = screen.getByRole("dialog", "Implantation.pdf", { exact: true });
  await expect(expanded.getByRole("button", "Zone 1 · 1:100", { exact: true })).toBeVisible();
  const planView = () => browser.evaluate(() => {
    const viewport = document.querySelector(".document-pdf-pages:has(.plan-zone-layer)")!;
    const box = viewport.getBoundingClientRect();
    const dialog = viewport.closest("[data-modal]")!.getBoundingClientRect();
    return { fullSize: dialog.width > innerWidth * .96 && dialog.height > innerHeight * .95,
      x: box.x + box.width / 2, y: box.y + box.height / 2, left: viewport.scrollLeft, top: viewport.scrollTop,
      width: viewport.querySelector("canvas")!.clientWidth };
  });
  await expect.poll(async () => (await planView()).fullSize).toBe(true);
  const enlarged = await app.screenshot("intake-plan-agrandi");
  const fitted = await planView();
  await expanded.getByRole("button", "Agrandir le PDF", { exact: true }).click();
  await expect.poll(async () => (await planView()).width).toBeGreaterThan(fitted.width);
  const zoomed = await planView();
  await browser.mouse.move(zoomed.x, zoomed.y);
  // Horizontal trackpad swipes often include a small vertical component.
  await browser.mouse.wheel(115, 6);
  await expect.poll(async () => (await planView()).left).toBeGreaterThan(zoomed.left + 70);
  expect((await planView()).width).toBe(zoomed.width);
  await browser.mouse.wheel(-75, -5);
  await expect.poll(async () => (await planView()).left).toBeLessThan(zoomed.left + 65);
  await browser.mouse.wheel(0, 120);
  await expect.poll(async () => (await planView()).top).toBeGreaterThan(zoomed.top + 60);
  expect((await planView()).width).toBe(zoomed.width);
  await expanded.getByRole("button", "Zone 1 · 1:100", { exact: true }).click();
  const activeFrame = () => browser.evaluate(() => {
    const frame = document.querySelector(".plan-zone-box[data-active=true]")!;
    const rect = frame.getBoundingClientRect();
    const viewport = frame.closest(".document-pdf-pages")!.getBoundingClientRect();
    return { position: rect.left - frame.parentElement!.getBoundingClientRect().left,
      x: (Math.max(viewport.left, rect.left) + Math.min(viewport.right, rect.right)) / 2,
      y: (Math.max(viewport.top, rect.top) + Math.min(viewport.bottom, rect.bottom)) / 2 };
  });
  const zone = await activeFrame();
  const beforeDrag = await planView();
  await browser.mouse.move(zone.x, zone.y);
  await browser.keyboard.down("Space");
  try {
    await browser.mouse.down();
    await browser.mouse.move(zone.x - 48, zone.y);
  } finally {
    await browser.mouse.up();
    await browser.keyboard.up("Space");
  }
  await expect.poll(async () => (await planView()).left).toBeGreaterThan(beforeDrag.left + 40);
  expect((await activeFrame()).position).toBeCloseTo(zone.position, 1);
  const selectedZone = expanded.getByRole("button", "Zone 1 · 1:100", { exact: true });
  await expanded.getByRole("button", plus, { exact: true }).click();
  await expect(selectedZone).toHaveAttribute("aria-pressed", "true");
  const keptInView = await browser.evaluate(() => {
    const zone = document.querySelector(".plan-zone-box[data-active=true]")!;
    const view = zone.closest(".document-pdf-pages")!.getBoundingClientRect();
    const bounds = zone.getBoundingClientRect();
    return Math.min(view.bottom, bounds.bottom) > Math.max(view.top, bounds.top) &&
      Math.min(view.right, bounds.right) > Math.max(view.left, bounds.left);
  });
  expect(keptInView).toBe(true);
  await browser.keyboard.press("Escape");
  await expect(expanded).toBeHidden();
  const first = drawer.getByRole("button", "Zone 1 · 1:100", { exact: true });
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await drawer.getByRole("button", "150 %", { exact: true }).click();
  await first.click();
  const point = async (x: number) => {
    const pos = await browser.evaluate(left => {
      const layer = document.querySelector(".affaire-documents-drawer .plan-zone-layer")!;
      const viewport = layer.closest(".document-pdf-pages")!;
      // The toolbar wraps at narrower widths. Bring the labelled test line back into the scrollport.
      const clip = viewport.getBoundingClientRect();
      const bounds = layer.getBoundingClientRect();
      viewport.scrollTop += bounds.y + bounds.height * .4 - (clip.y + clip.height / 2);
      const rect = layer.getBoundingClientRect();
      return { x: rect.x + rect.width * left, y: rect.y + rect.height * .4 };
    }, x);
    await browser.mouse.move(pos.x, pos.y);
    await browser.mouse.down();
    await browser.mouse.up();
  };
  await controls.getByRole("button", "Pointer une cote", { exact: true }).click();
  await point(.1);
  await expect(controls.getByText(/pointez la seconde extrémité/)).toBeVisible();
  await enlargePdf.click();
  await expect(expanded.getByText(/pointez la seconde extrémité/)).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(expanded).toBeHidden();
  await expect(controls.getByText(/pointez la seconde extrémité/)).toBeVisible();
  await point(.82);
  await expect(controls.getByRole("alert")).toContainText("dans la zone sélectionnée");
  await point(.3);
  await controls.getByLabel("Cote réelle en mètres", { exact: true }).fill("6.35");
  await expect(controls.getByText(/Échelle contrôlée/)).toBeVisible();
  await controls.getByRole("checkbox", "Inclure au métré automatique").click();
  const second = drawer.getByRole("button", "Zone 2 · 1:50", { exact: true });
  await second.click();
  await second.press("Shift+ArrowLeft");
  await second.press("ArrowRight");
  // Leave room on the left, then drag the selected frame inside the visible part of the sheet.
  for (let i = 0; i < 10; i++) await second.press("Alt+ArrowRight");
  const framePosition = () => browser.evaluate(() => {
    const rect = document.querySelector(".affaire-documents-drawer .plan-zone-box[data-active=true]")!.getBoundingClientRect();
    const clip = document.querySelector(".affaire-documents-drawer .document-pdf-pages")!.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: (Math.max(clip.top, rect.top) + Math.min(clip.bottom, rect.bottom)) / 2,
      width: rect.width, left: rect.left };
  });
  const start = await framePosition();
  await browser.mouse.move(start.x, start.y);
  await browser.mouse.down();
  await browser.mouse.move(start.x - 6, start.y);
  await browser.mouse.up();
  await expect.poll(async () => Math.round(start.left - (await framePosition()).left)).toBe(6);
  expect(Math.round((await framePosition()).width)).toBe(Math.round(start.width));
  await controls.getByLabel("Dénominateur de l’échelle").fill("25");
  const frames = await app.screenshot("intake-cadres");
  await controls.getByRole("button", "Enregistrer les cadres").click();
  await expect(controls.getByText("Cadres enregistrés", { exact: true })).toBeVisible();
  await expect.poll(async () => (await documents()).find(doc => doc.file_name === "Implantation.pdf")?.extracted_metadata)
    .toMatchObject({ drawingView: { scaleSheets: { sheets: [{ page: 1, zones: [
      { ratio: 100, include: true, reference: { metres: 6.35 } }, { ratio: 25, include: false },
    ] }] } } });
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier#intake`);
  await drawer.getByRole("button", "Tous", { exact: true }).click();
  await expect(drawer.getByRole("checkbox", /^Sélectionner .+\.pdf$/)).toHaveCount(3);
  await layout.getByRole("button", "Actions pour Implantation.pdf", { exact: true }).click();
  await screen.getByRole("menuitem", "Voir les échelles", { exact: true }).click();
  await expect(drawer.getByRole("button", "Zone 2 · 1:25", { exact: true })).toBeVisible();
  await expect(controls.getByText("Cadres enregistrés", { exact: true })).toBeVisible();
  for (const file of fixtures.slice(0, 2)) await drawer.getByRole("checkbox", `Sélectionner ${file.name}`, { exact: true }).click();
  await drawer.getByLabel("Catégorie de la sélection", { exact: true }).selectOption({ value: "plans:mixte" });
  await drawer.getByRole("button", "Valider la sélection", { exact: true }).click();
  for (const file of fixtures.slice(0, 2)) {
    await expect.poll(async () => (await documents()).find(doc => doc.file_name === file.name)?.extracted_metadata)
      .toMatchObject({ drawingView: { kind: "mixte", manual: true } });
  }
  expect((await documents()).find(doc => doc.file_name === "Implantation.pdf")?.extracted_metadata)
    .toMatchObject({ drawingView: { scaleSheets: { sheets: [{ page: 1, zones: [{ ratio: 100 }, { ratio: 25 }] }] } } });
  await recordEvidence(army, "INTV01-vues", { ids, comparison, enlarged, frames });
});
