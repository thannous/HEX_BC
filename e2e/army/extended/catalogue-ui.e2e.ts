import { expect } from "e2e";

import { armyTest, recordEvidence, type ArmyUi } from "../critical/fixtures";

const productId = "33333333-3333-4333-8333-333333333333";
const supplierId = "22222222-2222-4222-8222-222222222222";
const product = {
  id: productId, created_at: "2026-10-01T10:00:00Z", reference: "ART-000001",
  designation: "ARMY synthetic catalogue article", unit: "m", unit_price_cents: 1000,
  is_active: true, _status: "active", _priceStatus: "fresh", _supplierPriceCount: 2,
  _bestSupplierPriceCents: 1000, _bestSupplierName: "ARMY Supplier Alpha",
};
const offer = {
  id: "44444444-4444-4444-8444-444444444444", supplier_id: supplierId, product_id: productId,
  supplier_catalog_item_id: "55555555-5555-4555-8555-555555555555",
  supplier_sku: "AL-018", product_url: "https://example.invalid/alpha",
  unit: "m", min_quantity: 5, unit_price_cents: 1000, currency: "EUR", transport_mode: null,
  valid_from: "2026-10-02", valid_to: "2027-04-02", _supplierName: "ARMY Supplier Alpha",
  _productName: product.designation, _freshnessLevel: "fresh", _ageDays: 0,
};
const options = { session: "army", tags: ["critical", "extended", "catalogue-ui"], trace: "off" as const, timeout: 120_000 };

const naming = {
  enabled: true,
  patterns: {
    tube: "TUB-{matiere}-{dimension}-{variante}-{epaisseur}", coude: "COU-{angle}-{matiere}-{dimension}-{variante}",
    reduction: "RED-{matiere}-{dimension}-{variante}", vanne: "VAN-{variante}-{dimension}-{pression}",
  },
  abbreviations: { multicouche: "MEC" },
};

async function catalogue(ui: ArmyUi, companyNaming?: typeof naming) {
  const writes: Array<{ action?: string; id?: string; item: Record<string, unknown> }> = [];
  const lookups: string[] = [];
  await ui.browser.route("**/api/**", async (route) => {
    const url = new URL(route.request.url);
    const success = async (data: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data }) });
    if (url.pathname === "/api/catalogue") {
      if (url.searchParams.has("id")) return success({ items: [product] });
      return success({
        items: Array.from({ length: 40 }, (_, index) => ({ ...product,
          id: index === 0 ? productId : `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
          designation: index === 0 ? product.designation : `ARMY synthetic article ${index}`,
        })),
        pagination: { page: 1, size: 50, totalItems: 40, totalPages: 1 },
        counters: { active: 40, covered: 40, withoutSupplierPrice: 0, stale: 0, draft: 0, archived: 0, withReferencePrice: 40, withoutReferencePrice: 0 },
        facets: { materials: [], categories: [], units: ["m"] },
      });
    }
    if (url.pathname === "/api/products/reference-suggestion") {
      return success({ reference: "ART-000002", ...(companyNaming ? { naming: companyNaming } : {}) });
    }
    if (url.pathname === "/api/products" && route.request.method === "POST") {
      const body = JSON.parse(route.request.postData ?? "{}") as (typeof writes)[number];
      writes.push(body);
      return success({ item: { ...product, reference: body.item.reference || "ART-000003" } });
    }
    if (url.pathname === "/api/prices/lookups") {
      const kind = url.searchParams.get("kind"); lookups.push(kind ?? "");
      return success({ suppliers: [{ id: supplierId, name: "ARMY Supplier Alpha" }], products: [{ id: productId, designation: product.designation, reference: product.reference }] });
    }
    if (url.pathname === "/api/prices") {
      if (route.request.method === "POST") {
        const body = JSON.parse(route.request.postData ?? "{}") as (typeof writes)[number];
        writes.push(body); return success({ item: { ...offer, ...body.item } });
      }
      return success({ items: [offer], pagination: { page: 1, size: 25, totalItems: 1, totalPages: 1 },
        counters: { total: 1, fresh: 1, aging: 0, stale: 0, uniqueSuppliers: 1 } });
    }
    if (url.pathname === "/api/catalogue/reference-price" || url.pathname.startsWith("/api/catalogue/reference-price/")) return route.fulfill({
      status: 503, json: { ok: false, error: { message: "Synthetic reference-price panel unavailable." } },
    });
    // Only synthetic endpoints above may mutate during this UI contract.
    if (!["GET", "HEAD", "OPTIONS"].includes(route.request.method)) {
      await route.abort(); throw new Error(`Unexpected catalogue UI write: ${route.request.method} ${url.pathname}`);
    }
    await route.fallback();
  });
  return { writes, lookups };
}

armyTest("CAT01 reference suggestion preserves human input and confirms automatic allocation", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { writes } = await catalogue(ui);
  await ui.app.open("/dashboard/products");
  await ui.screen.getByRole("button", "Ajouter", { exact: true }).click();
  const dialog = ui.screen.getByRole("dialog", "Ajouter un produit", { exact: true });
  await expect(dialog.getByText("ART-000002", { exact: true })).toBeVisible();
  await dialog.getByRole("button", "Utiliser", { exact: true }).click();
  await expect(dialog.getByLabel("Référence", { exact: true })).toHaveValue("ART-000002");
  await dialog.getByLabel("Référence", { exact: true }).fill("ARMY-MANUAL-1");
  await dialog.getByLabel("Désignation *", { exact: true }).fill("ARMY manual article");
  await dialog.getByRole("button", "Ajouter le produit", { exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(1); expect(writes[0].item.reference).toBe("ARMY-MANUAL-1");
  await ui.screen.getByRole("button", "Ajouter", { exact: true }).click();
  await dialog.getByLabel("Désignation *", { exact: true }).fill("ARMY automatic article");
  await dialog.getByRole("button", "Ajouter le produit", { exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(2); expect(writes[1].item.reference).toBeNull();
  await expect(ui.screen.getByText(/Référence : ART-000003/)).toBeVisible();
  await recordEvidence(ui.army, "catalogue-reference-ui", { writes, scope: "real page, synthetic API; no allocation SQL proof" });
});

armyTest("CAT03 repeated offer-to-product navigation releases scroll and inert state", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { writes } = await catalogue(ui);
  const observations: Array<{ overflow: string; inert: boolean; scrollY: number }> = [];
  for (let index = 0; index < 3; index++) {
    await ui.app.open(`/dashboard/prices?product_id=${productId}`);
    await ui.screen.getByRole("button", /^Actions pour le tarif /).click();
    await ui.screen.getByRole("menuitem", "Modifier le tarif", { exact: true }).click();
    await ui.screen.getByRole("dialog", "Modifier l’offre fournisseur", { exact: true }).getByRole("button", "Annuler", { exact: true }).click();
    await ui.screen.getByRole("link", "Ouvrir la fiche article", { exact: true }).click();
    const dialog = ui.screen.getByRole("dialog", "Modifier le produit", { exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", "Fermer le formulaire produit", { exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect.poll(() => ui.browser.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
    await expect.poll(() => ui.browser.evaluate(() => Boolean(document.querySelector("main")?.closest("[inert]")))).toBe(false);
    await ui.browser.evaluate(() => { window.scrollTo(0, 400); return true; });
    await expect.poll(() => ui.browser.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    observations.push(await ui.browser.evaluate(() => ({ overflow: document.body.style.overflow, inert: Boolean(document.querySelector("main")?.closest("[inert]")), scrollY: window.scrollY })));
  }
  expect(writes).toEqual([]);
  await recordEvidence(ui.army, "catalogue-scroll-ui", { observations, writes, databaseWrites: 0 });
});

armyTest("CAT04 a new article takes the company's reference format, and an existing reference stays fixed", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { writes } = await catalogue(ui, naming);
  await ui.app.open("/dashboard/products");
  await ui.screen.getByRole("button", "Ajouter", { exact: true }).click();
  const dialog = ui.screen.getByRole("dialog", "Ajouter un produit", { exact: true });
  // No family yet: the automatic number is the only proposal.
  await expect(dialog.getByText("ART-000002", { exact: true })).toBeVisible();
  await dialog.getByLabel("Désignation *", { exact: true }).fill("Tube multicouche");
  await expect(dialog.getByText(/renseignez la dimension et l’épaisseur/)).toBeVisible();
  await dialog.getByText(/Détails techniques/).click();
  await dialog.getByLabel("Dimensions", { exact: true }).fill("16x2");
  await expect(dialog.getByText("TUB-MEC-D16-E2", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/renseignez/)).toHaveCount(0);
  await dialog.getByRole("button", "Utiliser", { exact: true }).click();
  await expect(dialog.getByLabel("Référence", { exact: true })).toHaveValue("TUB-MEC-D16-E2");
  await dialog.getByRole("button", "Ajouter le produit", { exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].item).toMatchObject({ reference: "TUB-MEC-D16-E2", designation: "Tube multicouche", dimensions: "16x2" });

  await ui.app.open(`/dashboard/products?product_id=${productId}`);
  const editing = ui.screen.getByRole("dialog", "Modifier le produit", { exact: true });
  await expect(editing.getByLabel("Référence", { exact: true })).toHaveValue("ART-000001");
  await expect(editing.getByText(/Référence interne figée après la création/)).toBeVisible();
  await expect(editing.getByText(/Référence suggérée/)).toHaveCount(0);
  await recordEvidence(ui.army, "catalogue-reference-naming-ui", { writes, scope: "real page, synthetic API; no naming or allocation SQL proof" });
});

armyTest("CAT05 the products table shows the columns a person chooses, keeps them after a reload and scrolls inside its region on a phone", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { writes } = await catalogue(ui);
  await ui.browser.setViewport({ width: 390, height: 844 });
  await ui.app.open("/dashboard/products");
  const table = ui.screen.getByRole("region", "Produits", { exact: true });
  await expect(table.getByRole("columnheader", "Désignation", { exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", "Matière", { exact: true })).toHaveCount(0);

  const chosen = ["Famille", "Matière", "Nuance", "Dimensions", "Unité", "Dernière mise à jour"];
  await ui.screen.getByRole("button", "Colonnes", { exact: true }).click();
  for (const name of chosen) await ui.screen.getByRole("menuitemcheckbox", name, { exact: true }).click();
  await expect(ui.screen.getByRole("menuitemcheckbox", "Référence", { exact: true })).toHaveAttribute("aria-disabled", "true");
  await ui.browser.keyboard.press("Escape");
  for (const name of [...chosen, "Référence"]) await expect(table.getByRole("columnheader", name, { exact: true })).toHaveCount(1);

  const widths = () => ui.browser.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Produits"]');
    return {
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      region: region ? region.scrollWidth - region.clientWidth : -1,
    };
  });
  const phone = await widths();
  expect(phone.page).toBeLessThanOrEqual(1);
  expect(phone.region).toBeGreaterThan(0);

  await ui.browser.reload();
  for (const name of chosen) await expect(table.getByRole("columnheader", name, { exact: true })).toHaveCount(1);

  await ui.screen.getByRole("button", "Colonnes", { exact: true }).click();
  await ui.screen.getByRole("menuitem", "Rétablir les colonnes par défaut", { exact: true }).click();
  await expect(table.getByRole("columnheader", "Matière", { exact: true })).toHaveCount(0);
  for (const name of ["Prix de référence", "État du prix"]) await expect(table.getByRole("columnheader", name, { exact: true })).toHaveCount(1);
  // A phone leaves the characteristics out so that the list fits its region; a wider screen shows them.
  await expect(table.getByRole("columnheader", "Caractéristiques", { exact: true })).toBeHidden();
  await ui.browser.setViewport({ width: 1280, height: 900 });
  await expect(table.getByRole("columnheader", "Caractéristiques", { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  await recordEvidence(ui.army, "catalogue-column-chooser-ui", { phone, chosen, writes, scope: "real page, synthetic API, browser storage only" });
});
