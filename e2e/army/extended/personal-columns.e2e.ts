import { expect } from "e2e";

import {
  armyTest, createEstimateViaWizard, createLineViaApi, readEstimate,
  recordEvidence, setLineCoreValues, type ArmyEstimate,
} from "../critical/fixtures";
import { waitForAutoSave } from "../critical/wait-for-auto-save";

function financials(estimate: ArmyEstimate) {
  return {
    totals: [estimate.version.total_ht_cents, estimate.version.total_tax_cents, estimate.version.total_ttc_cents],
    lines: estimate.items.map(({ id, quantity, unit_price_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents }) =>
      ({ id, quantity, unit_price_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents })),
  };
}

armyTest("COL01 personal column order and width survive reload and another estimate without changing money", {
  session: "army", tags: ["critical", "extended", "personal-columns"], trace: "off", timeout: 240_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await ui.browser.emulateMedia({ reducedMotion: "reduce" });
  const first = await createEstimateViaWizard(ui, { projectName: ui.army.projectName, title: `${ui.army.runPrefix} columns A` }, ui.army);
  const lineTitle = `${ui.army.runPrefix} priced line`;
  const line = await createLineViaApi(ui.browser, first.versionId, lineTitle);
  await ui.browser.reload();
  await setLineCoreValues(ui, lineTitle, { quantity: "3", unitPriceHt: "15,00" });
  const before = await waitForAutoSave(ui, first.versionId, (snapshot) => snapshot.items.some((item) =>
    item.id === line.id && item.quantity === 3 && item.unit_price_ht_cents === 1500 && item.line_total_ht_cents === 4500), ui.army, { flush: true });
  expect(before.version.total_ht_cents).toBe(4500);
  const owner = (before.version.estimate_projects as { user_id?: string }).user_id;
  expect(owner).toMatch(/^[0-9a-f-]{36}$/i);
  const second = await createEstimateViaWizard(ui, { projectName: `${ui.army.projectName} B`, title: `${ui.army.runPrefix} columns B` }, ui.army);
  await ui.app.open(`/dashboard/estimates/${first.versionId}/edit`);
  const table = ui.screen.getByTestId("estimate-editor-table", { visible: true });
  await expect(table).toBeVisible();
  const total = ui.screen.getByRole("button", /^Total HT :/);
  const initialTotal = await total.textContent();
  if (!initialTotal) throw new Error("The priced estimate must expose its Total HT before changing columns.");
  const display = ui.screen.getByTestId("estimate-editor-display-button", { visible: true });
  const openDisplay = async () => {
    await display.click();
  };
  await openDisplay();
  await ui.screen.getByRole("button", "Réinitialiser les colonnes et leurs largeurs", { exact: true }).click();
  await ui.screen.getByRole("button", "Personnalisé", { exact: true }).click();
  for (const name of ["K FO", "Marque %", "Fournisseur"]) {
    const checkbox = ui.screen.getByRole("checkbox", name, { exact: true });
    const pointer = () => ui.browser.evaluate((labelText) => {
      const panel = document.getElementById("estimate-editor-display-panel");
      const label = Array.from(panel?.querySelectorAll("label") ?? [])
        .find((candidate) => candidate.textContent?.trim() === labelText);
      const input = label?.querySelector('input[type="checkbox"]');
      if (!panel || !label || !input) throw new Error(`Display checkbox not found: ${labelText}`);

      const box = input.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const panelBox = panel.getBoundingClientRect();
      const panelX = panelBox.left + panelBox.width / 2;
      const panelY = (Math.max(0, panelBox.top) + Math.min(window.innerHeight, panelBox.bottom)) / 2;
      return { actionable: hit !== null && label.contains(hit), panelX, panelY, deltaY: box.y + box.height / 2 - panelY };
    }, name);
    const target = await pointer();
    if (!target.actionable) {
      await ui.browser.mouse.move(target.panelX, target.panelY);
      await ui.browser.mouse.wheel(0, Math.round(target.deltaY));
      await expect.poll(async () => (await pointer()).actionable, {
        message: `${name} receives pointer input inside the display panel after scrolling`,
      }).toBe(true);
    }
    await checkbox.click();
    await expect(checkbox).toBeChecked();
  }
  await ui.screen.getByText("Ordre des colonnes, par groupe", { exact: true }).click();
  const moveLeft = ui.screen.getByRole("button", "Déplacer K FO vers la gauche", { exact: true });
  // Prix FO and Famille FO stand before it: « Provision FO » shares the group without being a column the member orders.
  await moveLeft.click();
  await moveLeft.click();
  await expect(moveLeft).toBeDisabled();
  await display.click();
  const designationWidth = () => ui.browser.evaluate(() =>
    document.querySelector('[data-testid="estimate-editor-table-head"] [data-estimate-column="designation"]')
      ?.getBoundingClientRect().width ?? 0);
  const originalWidth = await designationWidth();
  expect(originalWidth).toBeGreaterThan(0);
  await ui.screen.getByRole("button", "Ajuster la largeur de la colonne Désignation", { exact: true }).press("ArrowRight");
  await expect.poll(designationWidth, { message: "ArrowRight widens the rendered Désignation column" })
    .toBeGreaterThan(originalWidth + 1);
  const resizedWidth = await designationWidth();

  const readHeaders = () => ui.browser.evaluate(() =>
    document.querySelector('[data-testid="estimate-editor-table-head"]')?.textContent ?? "");
  const headers = await readHeaders();
  expect(headers).toContain("Marque %"); expect(headers).toContain("Fournisseur");
  expect(headers.indexOf("K FO")).toBeGreaterThanOrEqual(0);
  expect(headers.indexOf("K FO")).toBeLessThan(headers.indexOf("PR FO"));
  const readColumnOrder = () => ui.browser.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="estimate-editor-table-head"] [data-testid^="estimate-column-resize-"]'),
      (node) => node.getAttribute("data-testid")!.slice("estimate-column-resize-".length)));
  const expectedOrder = await readColumnOrder();
  expect(expectedOrder).toContain("k_fo");
  const layout = await ui.browser.evaluate(() => {
    const columns = (selector: string) => Array.from(document.querySelectorAll(`${selector} [data-estimate-column]`))
      .map((element) => element.getAttribute("data-estimate-column"));
    return {
      preferences: Object.fromEntries(Object.entries(localStorage).filter(([key]) => /^est-col-(vis|custom|override|widths-v1|order-v1):/.test(key))),
      footer: columns('[data-testid="estimate-editor-table-footer"]'),
      row: columns('[data-testid="estimate-line-row"]'),
    };
  });
  expect(Object.keys(layout.preferences).some((key) => key.startsWith("est-col-widths-v1:"))).toBe(true);
  expect(Object.keys(layout.preferences).every((key) => key.endsWith(`:${owner}`))).toBe(true);
  expect(layout.footer.indexOf("k_fo")).toBeGreaterThanOrEqual(0);
  expect(layout.footer.indexOf("k_fo")).toBeLessThan(layout.footer.indexOf("supply_price"));
  for (const key of ["k_fo", "marque", "supplier"]) expect(layout.row).toContain(key);
  await expect(ui.browser.locator('[data-testid="estimate-line-row"] [data-estimate-column="designation"] [data-testid="estimate-line-selected-supplier"]')).toHaveCount(0);
  const price = ui.browser.locator('[data-testid="estimate-line-row"] [data-cell-column-key="unit_price"]');
  await price.focus(); await price.press("ArrowRight");
  await expect(ui.browser.locator('[data-testid="estimate-line-row"] [data-cell-column-key="supplier"]')).toBeFocused();
  await expect(total).toHaveText(initialTotal);
  await ui.browser.reload();
  await expect(table).toBeVisible();
  await expect.poll(designationWidth, { message: "Désignation retains its rendered width after reload" })
    .toBeCloseTo(resizedWidth, 0);
  const reloadedWidth = await designationWidth();
  await expect.poll(readColumnOrder).toEqual(expectedOrder);
  await expect(total).toHaveText(initialTotal);
  await ui.app.open(`/dashboard/estimates/${second.versionId}/edit`);
  await expect(table).toBeVisible();
  await expect.poll(designationWidth, { message: "Désignation retains its rendered width on another estimate" })
    .toBeCloseTo(resizedWidth, 0);
  const secondEstimateWidth = await designationWidth();
  await expect.poll(readColumnOrder).toEqual(expectedOrder);
  await ui.app.open(`/dashboard/estimates/${first.versionId}/edit`);
  await expect(table).toBeVisible();
  await openDisplay();
  await ui.screen.getByRole("button", "Réinitialiser les colonnes et leurs largeurs", { exact: true }).click();
  await expect.poll(() => ui.browser.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("est-col-widths-v1:")).length)).toBe(0);
  await expect(total).toHaveText(initialTotal);
  const after = await readEstimate(ui.browser, first.versionId);
  expect(financials(after)).toEqual(financials(before));
  await recordEvidence(ui.army, "personal-columns", {
    first, second, expected: { htCents: 4500, accountScoped: true, resetWidthKeys: 0 },
    layout, designationWidthPx: { original: originalWidth, resized: resizedWidth, reloaded: reloadedWidth, secondEstimate: secondEstimateWidth },
    before: financials(before), after: financials(after),
  });
});
