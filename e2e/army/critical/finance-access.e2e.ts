import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { querySql } from "../local/calculation-gate-support";
import { waitForHydration } from "./hydration-support";
import { expect } from "e2e";
import { armyTest } from "./fixtures";

// The journey owns its company. Changing its only member's role never touches the campaign account.
armyTest("FIN01 only the company admin opens Finance and saves its worksheet", {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const { tenantId, userId } = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "FIN01" });
  const desktop = () => browser.setViewport({ width: 1440, height: 960 });
  const open = async (path: string) => {
    await app.open(path);
    await waitForHydration(browser);
  };
  const button = (label: string) => screen.getByRole("button", label, { exact: true });
  const rail = screen.getByRole("navigation", "Navigation globale", { exact: true });
  // Row count first: a worksheet saved without a balance must never read as "no worksheet".
  const saved = async () => (await querySql(
    `select count(*) || coalesce(' ' || string_agg(coalesce(plan#>>'{company,balance}', 'null') || ' ' || updated_by, ','), '')
     from public.finance_plans where tenant_id = '${tenantId}';`,
  )).at(-1);

  await desktop();
  await open("/dashboard");
  await rail.getByRole("link", "Finance", { exact: true }).click();
  await expect(screen.getByRole("heading", "Finance", { level: 1, exact: true })).toBeVisible();
  await expect(screen.getByText(/Les calculs restent à valider/)).toBeVisible();
  await waitForHydration(browser);

  // The example stays in the page: nothing reaches the database.
  await button("Essayer un exemple").click();
  await expect(screen.getByText(/Atelier Boréal · Données fictives/)).toBeVisible();
  await button("Données entreprise").click();
  const sample = screen.getByRole("dialog");
  await sample.getByLabel("Solde disponible (€)").fill("390000");
  await sample.getByRole("button", "Appliquer à l’exemple", { exact: true }).click();
  // The browser groups thousands with a narrow no-break space, which \s matches.
  await expect(screen.getByText(/Départ · 390\s000/)).toBeVisible();
  await button("Quitter l’exemple").click();
  await expect(screen.getByText(/Départ · 390\s000/)).toHaveCount(0);
  expect(await saved()).toBe("0");

  // The admin's own entry is saved under the admin's name and survives a reload.
  await button("Données entreprise").click();
  const sheet = screen.getByRole("dialog");
  await sheet.getByLabel("Solde disponible (€)").fill("125000");
  await sheet.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(screen.getByText(/Départ · 125\s000/)).toBeVisible();
  expect(await saved()).toBe(`1 12500000 ${userId}`);
  await open("/dashboard/finance");
  await expect(screen.getByText(/Départ · 125\s000/)).toBeVisible();
  await app.screenshot("FIN01-administrateur");

  // A profile lowered while the worksheet is still open cannot save from it.
  await querySql(`update public.tenant_memberships set role = 'director' where user_id = '${userId}' and tenant_id = '${tenantId}';`);
  await button("Données entreprise").click();
  const stale = screen.getByRole("dialog");
  await stale.getByLabel("Solde disponible (€)").fill("999000");
  await stale.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(
    stale.getByRole("alert").or(screen.getByRole("heading", "Page introuvable", { level: 1, exact: true })),
  ).toBeVisible();
  expect(await saved()).toBe(`1 12500000 ${userId}`);

  for (const role of ["director", "engineer", "viewer"]) {
    await querySql(`update public.tenant_memberships set role = '${role}' where user_id = '${userId}' and tenant_id = '${tenantId}';`);
    await desktop();
    await open("/dashboard/finance");
    await expect(screen.getByRole("heading", "Page introuvable", { level: 1, exact: true })).toBeVisible();
    await expect(rail.getByRole("button", /Finance.*À venir/)).toBeDisabled();
    await expect(rail.getByRole("link", "Finance", { exact: true })).toHaveCount(0);
    await browser.setViewport({ width: 390, height: 844 });
    await open("/dashboard");
    await button("Ouvrir le menu principal").click();
    const menu = screen.getByRole("dialog", "MergeOne — Menu", { exact: true });
    await expect(menu.getByRole("button", /Finance.*À venir/)).toBeDisabled();
    await expect(menu.getByRole("link", "Finance", { exact: true })).toHaveCount(0);
    if (role === "director") await app.screenshot("FIN01-directeur-mobile");
  }
  // The refused visits left the worksheet as the admin saved it.
  expect(await saved()).toBe(`1 12500000 ${userId}`);
});
