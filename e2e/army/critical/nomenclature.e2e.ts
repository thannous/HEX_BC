import { randomUUID } from "node:crypto";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { querySql } from "../local/calculation-gate-support";
import { editAffaireFiche, openFicheDialog } from "../local/customer-fiche-support";
import { waitForHydration } from "./hydration-support";
import { expect } from "e2e";
import { armyTest } from "./fixtures";

// Explore the form without activating a new company policy for other journeys.
armyTest("NOM01 the admin previews document numbers, short codes and the annual reset", {
  session: "army", tags: ["critical", "dashboard-ux"], timeout: 120_000,
}, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 1440, height: 960 });
  await app.open("/dashboard/admin");
  await screen.getByRole("link", /Nomenclature/).click();
  await expect(screen.getByRole("heading", "Nomenclature", { level: 1 })).toBeVisible();
  await screen.getByRole("tab", "Codes", { exact: true }).click();
  await screen.getByLabel("Code entreprise").fill("xyz");
  await screen.getByRole("tab", "Documents", { exact: true }).click();
  const types = screen.getByRole("group", "Type de document", { exact: true });
  await expect(types.getByRole("button", /Avenant/)).toHaveCount(0);
  await expect(types.getByRole("button", "Bon de livraison", { exact: true })).toBeDisabled();
  for (const code of ["SIT", "FAC", "AVO"]) {
    await types.getByRole("button", new RegExp(code)).click();
    await expect(screen.getByText(new RegExp("^XYZ-" + code + "-\\d{4}-\\d+$"))).toBeVisible();
  }
  await types.getByRole("button", /Bon de commande/).click();
  await expect(screen.getByText(/^XYZ-COM-\d{4}-\d+_ORION_TUBEX\.pdf$/)).toBeVisible();
  await expect(screen.getByText("Confirmation de commande", { exact: true })).toBeVisible();
  await app.screenshot("NOM01-fiche");
  await screen.getByRole("checkbox", "Fournisseur").click();
  await expect(screen.getByText(/^XYZ-COM-\d{4}-\d+_ORION\.pdf$/)).toBeVisible();
  await types.getByRole("button", /^Devis/).click();
  await screen.getByRole("button", "Avenant", { exact: true }).click();
  await expect(screen.getByText(/^XYZ-DEV-.*_AVT_1_/)).toBeVisible();
  await screen.getByRole("tab", "Codes", { exact: true }).click();
  await expect(screen.getByLabel("Code entreprise")).toHaveValue("XYZ");
  await screen.getByLabel("Code entreprise").fill("abc");
  await screen.getByLabel("Longueur maximale", { exact: true }).selectOption({ value: "4" });
  await expect(screen.getByLabel("Longueur visée", { exact: true })).toHaveValue("4");
  await screen.getByRole("checkbox", "Attribuer automatiquement un code à la création").click();
  await screen.getByRole("button", "Fournisseurs").click();
  await expect(screen.getByLabel("Longueur maximale", { exact: true })).toHaveValue("4");
  await expect(screen.getByLabel("Rechercher une fiche (nom, référence, code)", { exact: true })).toBeVisible();
  await screen.getByRole("tab", "Numérotation", { exact: true }).click();
  await screen.getByRole("button", "Simuler janvier prochain").click();
  await expect(screen.getByText(/^ABC-COM-\d{2}01-1$/)).toBeVisible();
  await screen.getByRole("button", "Annuler", { exact: true }).click();
  await browser.setViewport({ width: 390, height: 844 });
  await screen.getByRole("tab", "Documents", { exact: true }).click();
  await screen.getByRole("button", /Bon de commande/).click();
  await expect(screen.getByRole("heading", "Bon de commande", { exact: true })).toBeVisible();
  await expect(screen.getByText("Confirmation de commande", { exact: true })).toBeVisible();
  expect(await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await app.screenshot("NOM01-mobile");
});

armyTest("NOM02 the three sheets and Nomenclature edit the same codes", {
  session: "army", tags: ["critical", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army }) => {
  const { tenantId, userId } = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "NOM02", uiMode: "expert" });
  await browser.setViewport({ width: 1440, height: 960 });
  const button = (label: string) => screen.getByRole("button", label, { exact: true });
  const open = async (path: string) => {
    await app.open(path);
    await waitForHydration(browser);
  };
  const page = "/dashboard/admin/nomenclature";
  await open(page);
  await screen.getByRole("tab", "Codes", { exact: true }).click();
  await screen.getByLabel("Code entreprise").fill("XYZ");
  await button("Enregistrer").click();
  await expect(screen.getByText("Nomenclature enregistrée.")).toBeVisible();

  const automatic = randomUUID();
  const project = randomUUID(), customer = randomUUID(), supplier = randomUUID();
  await querySql(`
    insert into public.estimate_projects(id, tenant_id, user_id, name)
      values ('${automatic}', '${tenantId}', '${userId}', 'Projet fictif automatique');
    insert into public.customers(id, tenant_id, name) values ('${customer}', '${tenantId}', 'SCI Les Pins');
    insert into public.suppliers(id, tenant_id, name) values ('${supplier}', '${tenantId}', 'SAS Azur Métal');
    insert into public.estimate_projects(id, tenant_id, user_id, customer_id, name, reference)
      values ('${project}', '${tenantId}', '${userId}', '${customer}', 'Résidence des dunes', 'SA-260001');
  `);
  const edit = async (label: string, before: string, after: string) => {
    const field = screen.getByLabel(label, { exact: true });
    await expect(field).toHaveValue(before);
    await field.fill(after);
    await button("Enregistrer le code").click();
    await expect(field).toHaveValue(after);
    await expect(button("Enregistrer le code")).toHaveCount(0);
  };
  const supplierPath = "/dashboard/suppliers?fiche=" + supplier;
  await open(supplierPath);
  await edit("Code fournisseur", "AZURMETAL", "AZUR");
  await app.screenshot("NOM02-fournisseur");
  await editAffaireFiche({ app, screen, browser }, automatic);
  const ref = screen.getByLabel("Référence", { exact: true });
  await expect(ref).toHaveValue(/^XYZ-DEV-\d{4}-\d+$/);
  await editAffaireFiche({ app, screen, browser }, project);
  await expect(ref).toHaveValue("SA-260001");
  await edit("Code affaire", "SA-260001", "DUNES");
  await openFicheDialog({ app, screen, browser }, "SCI Les Pins");
  await edit("Code client", "LESPINS", "PINS");
  await open(page);
  await screen.getByRole("tab", "Codes", { exact: true }).click();
  await expect(screen.getByRole("textbox", /Résidence des dunes/)).toHaveValue("DUNES");
  await button("Clients").click();
  await expect(screen.getByLabel("SCI Les Pins", { exact: true })).toHaveValue("PINS");
  await button("Fournisseurs").click();
  const code = screen.getByLabel("SAS Azur Métal", { exact: true });
  await expect(code).toHaveValue("AZUR");
  await code.fill("AZM");
  await button("Enregistrer").click();
  await expect(screen.getByText("Nomenclature enregistrée.")).toBeVisible();
  await open(supplierPath);
  await expect(screen.getByLabel("Code fournisseur", { exact: true })).toHaveValue("AZM");
});
