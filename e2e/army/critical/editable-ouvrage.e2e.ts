import { expect } from "e2e";
import { apiRequest, armyTest, createEstimateViaWizard, createLineViaApi, readEstimate, recordEvidence, saveLineEditsWithShortcut, setLineCoreValues } from "./fixtures";
import { basisLaborRole } from "./version-totals-support";

type Envelope<T> = { ok: boolean; data: T };
// The owned role is 40 EUR/h. Composition: 2 units × 10 EUR + 1 total hour = 60 EUR.
// At quantity 3: 6 units × 10 EUR + 3 hours = 180 EUR. The ordinary anchor is 10 EUR.
armyTest("TI718 ouvrage insertion from line menu preserves editable quantity and expandable detail", {
  session: "army", trace: "on", tags: ["critical", "estimates", "ouvrages"], timeout: 180000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await browser.setViewport({ width: 1122, height: 983 });
  const target = await createEstimateViaWizard(ui, { projectName: army.projectName, title: `${army.runPrefix} TI718` }, army);
  const role = await basisLaborRole(browser, target.versionId);
  const engine = (await readEstimate(browser, target.versionId)).version.calc_engine_version;
  const anchor = await createLineViaApi(browser, target.versionId, "Ligne de référence", engine === 3 ? { k_fo_manual: true, unit_code: "u" } : {});
  const name = `${army.runPrefix} ouvrage DN50 fictif`;
  const created = await apiRequest<Envelope<{ assembly: { id: string; review_state: string } }>>(browser, "POST", "/api/estimates/assemblies", {
    name, unit: "ml", items: [{ title: "Composant modifiable", position: 1, unit: "u", default_quantity: 2,
      unit_cost_ht_cents: 1000, h_mo: 1, k_fo: 1, k_mo: 1.15, labor_role_id: role.id, source_metadata: { k_fo_manual: true } }],
  });
  expect(created.status).toBe(201);
  expect(created.body.data.assembly.review_state).toBe("draft");
  const before = await apiRequest<Envelope<{ assemblies: unknown[] }>>(browser, "GET",
    "/api/estimates/assemblies?search=" + encodeURIComponent(name));
  expect(before.body.data.assemblies).toHaveLength(0);
  await app.open("/dashboard/estimates/assemblies");
  await screen.getByRole("button", "Fiabilité de " + name, { exact: true }).click();
  const review = screen.getByRole("dialog", "Fiabilité de l’ouvrage", { exact: true });
  await expect(review).toContainText("K MO 1,15");
  await expect(review).toContainText(/40[,.]00\s*€\s*\/\s*h/);
  for (const label of ["Composition, quantités et inclusions", "Prix, taux horaires et K FO", "Temps de pose, métiers et K MO"]) {
    await review.getByRole("checkbox", label, { exact: true }).click();
  }
  await review.getByRole("button", "Valider le kit", { exact: true }).click();
  await expect(screen.getByText("Kit validé pour les devis.", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Modifier " + name, { exact: true }).click();
  const editor = screen.getByRole("dialog", "Modifier l'ouvrage", { exact: true });
  await editor.getByLabel("Coefficient MO", { exact: true }).fill("1");
  await editor.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(editor).toBeHidden();
  await screen.getByRole("button", "Fiabilité de " + name, { exact: true }).click();
  await expect(review.getByRole("checkbox", "Composition, quantités et inclusions")).toBeChecked();
  await expect(review.getByRole("checkbox", "Prix, taux horaires et K FO")).toBeChecked();
  await expect(review).toContainText("K FO fixe 1");
  const time = review.getByRole("checkbox", "Temps de pose, métiers et K MO");
  await expect(time).not.toBeChecked();
  await expect(review.getByRole("button", "Valider le kit")).toBeDisabled();
  await time.click();
  await review.getByRole("button", "Valider le kit", { exact: true }).click();
  await expect(screen.getByText("Kit validé pour les devis.", { exact: true })).toBeVisible();
  await app.open(`/dashboard/estimates/${target.versionId}/edit`);
  const anchorRow = browser.locator(`[data-estimate-item-id="${anchor.id}"]`);
  await anchorRow.getByTestId("estimate-line-more-trigger").click();
  await screen.getByRole("button", "Insérer un ouvrage après cette ligne", { exact: true }).click();
  const dialog = screen.getByRole("dialog", "Ajouter un ouvrage", { exact: true });
  await expect(dialog).toContainText("après « Ligne de référence »");
  const parentTitle = (await readEstimate(browser, target.versionId)).items.find(item => item.id === anchor.parent_id)?.title;
  expect(parentTitle).toBeTruthy();
  await expect(dialog).toContainText(parentTitle!);
  await dialog.getByRole("button", "Fermer le sélecteur d'ouvrages", { exact: true }).click();
  expect((await readEstimate(browser, target.versionId)).items.some(item => item.title === name)).toBe(false);
  // Closing the picker does not insert anything; reopen from the same line.
  await anchorRow.getByTestId("estimate-line-more-trigger").click();
  await screen.getByRole("button", "Insérer un ouvrage après cette ligne", { exact: true }).click();
  await dialog.getByLabel("Rechercher", { exact: true }).fill(name);
  await dialog.getByRole("button", name, { exact: false }).click();
  await dialog.getByRole("button", `Ajouter « ${name} »`, { exact: false }).click();
  await expect(dialog).not.toBeVisible();
  const ouvrage = screen.getByTestId("estimate-ouvrage-row");
  await expect(ouvrage).toHaveCount(1);
  await expect(browser.locator('[data-testid="estimate-ouvrage-row"] [data-estimate-column="unit"]')).toHaveText("ml");
  const quantity = ouvrage.getByLabel(`Quantité de l’ouvrage ${name}`, { exact: true });
  await expect(quantity).toHaveValue("1");
  await expect(screen.getByLabel("Quantité pour Composant modifiable", { exact: true })).not.toBeVisible();
  let snapshot = await readEstimate(browser, target.versionId);
  const aggregate = snapshot.items.find(item => item.title === name)!;
  expect(aggregate.parent_id).toBe(anchor.parent_id);
  expect(aggregate.position).toBe(anchor.position + 1);
  expect(snapshot.version.total_ht_cents).toBe(7000);
  await quantity.fill("3"); await quantity.press("Tab");
  await expect.poll(async () => (await readEstimate(browser, target.versionId)).version.total_ht_cents).toBe(19000);
  await expect(quantity).toBeEnabled();
  await ouvrage.getByRole("button", `Déplier le détail de ${name}`, { exact: true }).click();
  const componentQuantity = screen.getByLabel("Quantité pour Composant modifiable", { exact: true });
  await expect(componentQuantity).toHaveValue("6");
  await setLineCoreValues(ui, "Composant modifiable", { quantity: "6", unitPriceHt: "12" });
  await saveLineEditsWithShortcut(ui, target.versionId, "Composant modifiable", army);
  await expect.poll(async () => (await readEstimate(browser, target.versionId)).version.total_ht_cents).toBe(20200);
  // Editing detail does not collapse it.
  await expect(componentQuantity).toBeVisible();
  await ouvrage.getByRole("button", `Replier le détail de ${name}`, { exact: true }).click();
  await expect(componentQuantity).not.toBeVisible();
  await quantity.fill("1"); await quantity.press("Tab");
  await expect.poll(async () => (await readEstimate(browser, target.versionId)).version.total_ht_cents).toBe(7400);
  await expect(quantity).toBeEnabled();
  await screen.getByTestId("estimate-editor-undo-button", { visible: true }).click();
  await expect.poll(async () => (await readEstimate(browser, target.versionId)).version.total_ht_cents).toBe(20200);
  // Release the real send check while a mouse press is in progress. Its warning moves the grid.
  const gatingPath = `**/api/estimates/${target.versionId}/gating`;
  const gating = Promise.withResolvers<void>();
  await browser.route(gatingPath, async (route) => {
    await gating.promise;
    await route.fallback();
  });
  try {
    await browser.reload();
    await expect(quantity).toHaveValue("3");
    const warning = screen.getByTestId("estimate-editor-alert-send-blocked");
    await expect(warning).not.toBeVisible();
    const point = await browser.evaluate(() => {
      const toggle = document.querySelector('[data-testid="estimate-ouvrage-row"] button[aria-expanded]');
      if (!toggle) throw new Error("The ouvrage toggle is missing.");
      const { x, y, width, height } = toggle.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
    const expand = ouvrage.getByRole("button", `Déplier le détail de ${name}`, { exact: true });

    await browser.mouse.move(point.x, point.y);
    await browser.mouse.down();
    await browser.mouse.move(point.x, point.y - 36);
    await browser.mouse.up();
    await expect(expand).toHaveAttribute("aria-expanded", "false");

    await browser.mouse.move(point.x, point.y);
    await browser.mouse.down();
    try {
      gating.resolve();
      await expect(warning).toBeVisible();
    } finally {
      await browser.mouse.up();
    }
    await expect(componentQuantity).toHaveValue("6");
  } finally {
    gating.resolve();
    await browser.unroute(gatingPath);
  }
  snapshot = await readEstimate(browser, target.versionId);
  const component = snapshot.items.find(item => item.title === "Composant modifiable")!;
  expect(component.unit_price_ht_cents).toBe(1200);
  expect(component.h_mo).toBe(3);
  expect(snapshot.version.total_ht_cents).toBe(20200);
  expect(component.source_provider).toBe("assembly_library");
  // A committed resize whose causal reread fails must block stale component writes.
  let failedReads = 0;
  await browser.route(`**/api/estimates/${target.versionId}`, async route => {
    if (route.request.method === "GET" && failedReads === 0) {
      failedReads += 1;
      await route.fulfill({ status: 503, json: { ok: false, error: { message: "Relecture interrompue (fixture)." } } });
    } else await route.fallback();
  });
  await quantity.fill("2"); await quantity.press("Tab");
  await expect.poll(() => failedReads).toBe(1);
  const recovery = screen.getByTestId("estimate-editor-alert-batch-recovery");
  await expect(recovery).toBeVisible();
  await expect(quantity).toBeDisabled();
  await expect(componentQuantity).toBeDisabled();
  expect((await readEstimate(browser, target.versionId)).version.total_ht_cents).toBe(13800);
  await recovery.getByRole("button", "Vérifier le résultat", { exact: true }).click();
  await expect(recovery).not.toBeVisible();
  await expect(screen.getByTestId("estimate-editor-alert-action-error")).not.toBeVisible();
  await expect(quantity).toBeEnabled();
  await expect(quantity).toHaveValue("2");
  await expect(componentQuantity).toHaveValue("4");
  snapshot = await readEstimate(browser, target.versionId);
  expect(snapshot.version.total_ht_cents).toBe(13800);
  await recordEvidence(army, "ti718-final", { target, engine: snapshot.version.calc_engine_version, aggregate, component,
    totals: [snapshot.version.total_ht_cents, snapshot.version.total_tax_cents, snapshot.version.total_ttc_cents] });
  await app.screenshot("ti718-expanded-1122");
  await app.open(`/dashboard/estimates/${target.versionId}/edit`);
});

armyTest("KIT01 linked article tabs and inline catalogue edit preserve an unsaved kit", {
  session: "army", tags: ["critical", "estimates", "ouvrages", "catalogue"], timeout: 180000,
}, async ({ app, screen, browser, army }) => {
  await app.open("/dashboard/estimates/assemblies");
  const designation = `${army.runPrefix} tube de démonstration`;
  const name = `${army.runPrefix} kit de démonstration`;
  const article = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", "/api/products", {
    action: "create", item: { designation, unit: "ml", dimensions: "DN 15", unit_price_cents: 500, default_k_fo: 1.1 },
  });
  expect(article.status).toBe(201);
  const productId = article.body.data.item.id;
  const kit = await apiRequest<Envelope<{ assembly: { id: string } }>>(browser, "POST", "/api/estimates/assemblies", {
    name, unit: "ml", items: [{ title: designation, position: 1, unit: "ml", default_quantity: 2,
      product_id: productId, unit_cost_ht_cents: 500, h_mo: 0, k_fo: 1.2, k_mo: 1,
      source_metadata: { k_fo_manual: true, labor_reason: "zero" } }],
  });
  expect(kit.status).toBe(201);
  await browser.reload();
  await screen.getByRole("button", "Modifier " + name, { exact: true }).click();
  const editor = screen.getByRole("dialog", "Modifier l'ouvrage", { exact: true });
  const quantity = editor.getByLabel("Quantité par défaut", { exact: true });
  await quantity.fill("3");
  await editor.getByRole("button", designation, { exact: true }).click();
  const drawer = screen.getByRole("dialog", "Article du kit", { exact: true });
  await expect(drawer.getByRole("tab", "Fiche")).toBeVisible();
  await drawer.getByRole("tab", "Coût").click();
  await expect(drawer.getByRole("tabpanel", "Coût")).toContainText(/18,00\s*€/);
  await drawer.getByRole("tab", "Écarts").click();
  await drawer.getByRole("button", "Reprendre les réglages du catalogue").click();
  await drawer.getByRole("tab", "Coût").click();
  await expect(drawer.getByRole("tabpanel", "Coût")).toContainText(/16,50\s*€/);
  await drawer.getByRole("tab", "Écarts").click();
  await drawer.getByRole("button", "Annuler la reprise").click();
  await drawer.getByRole("button", "Modifier l’article", { exact: true }).click();
  const form = screen.getByRole("dialog", "Modifier l’article", { exact: true });
  await form.getByLabel("Dimensions", { exact: true }).fill("DN 20");
  await form.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(drawer).toContainText("Article enregistré dans le catalogue.");
  await drawer.getByRole("tab", "Fiche").click();
  await expect(drawer).toContainText("DN 20");
  await drawer.getByRole("button", "Fermer", { exact: true }).click();
  await expect(quantity).toHaveValue("3");
  await expect(editor.getByLabel("Coefficient FO", { exact: true })).toHaveValue("1.2");
  const stored = await apiRequest<Envelope<{ assembly: { items: { default_quantity: number }[] } }>>(
    browser, "GET", "/api/estimates/assemblies/" + kit.body.data.assembly.id,
  );
  expect(stored.body.data.assembly.items[0].default_quantity).toBe(2);
});
