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
  await screen.getByLabel("Code entreprise").fill("xyz");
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
  await screen.getByRole("button", "Code entreprise", { exact: true }).click();
  await expect(screen.getByLabel("Code entreprise")).toHaveValue("XYZ");
  await screen.getByLabel("Code entreprise").fill("abc");
  await screen.getByLabel("Longueur maximale", { exact: true }).selectOption({ value: "4" });
  await expect(screen.getByLabel("Longueur visée", { exact: true })).toHaveValue("4");
  await screen.getByRole("checkbox", "Attribuer automatiquement un code à la création").click();
  await screen.getByRole("button", "Fournisseurs").click();
  await expect(screen.getByLabel("Longueur maximale", { exact: true })).toHaveValue("4");
  await expect(screen.getByLabel("Rechercher une fiche")).toBeVisible();
  await screen.getByRole("button", "Numérotation").click();
  await screen.getByRole("button", "Simuler janvier prochain").click();
  await expect(screen.getByText(/^ABC-COM-\d{2}01-1$/)).toBeVisible();
  await screen.getByRole("button", "Annuler", { exact: true }).click();
  await browser.setViewport({ width: 390, height: 844 });
  await screen.getByRole("button", "Documents", { exact: true }).click();
  await screen.getByRole("button", /Bon de commande/).click();
  await expect(screen.getByRole("heading", "Bon de commande", { exact: true })).toBeVisible();
  await expect(screen.getByText("Confirmation de commande", { exact: true })).toBeVisible();
  expect(await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await app.screenshot("NOM01-mobile");
});
