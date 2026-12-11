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
  await screen.getByLabel("Code émetteur").fill("xyz");
  await expect(screen.getByText(/^XYZ-COM-\d{4}-\d+_ORION_TUBEX\.pdf$/)).toBeVisible();
  await expect(screen.getByText("Confirmation de commande", { exact: true })).toBeVisible();
  await app.screenshot("NOM01-fiche");
  await screen.getByRole("checkbox", "Fournisseur").click();
  await expect(screen.getByText(/^XYZ-COM-\d{4}-\d+_ORION\.pdf$/)).toBeVisible();
  await screen.getByRole("button", /Avenant/).click();
  await expect(screen.getByText(/^XYZ-DEV-.*_AVT_1_/)).toBeVisible();
  await screen.getByRole("button", "Codes courts").click();
  await screen.getByRole("button", "Fournisseurs").click();
  await expect(screen.getByLabel("Rechercher une fiche")).toBeVisible();
  await screen.getByRole("button", "Numérotation").click();
  await screen.getByRole("button", "Simuler janvier prochain").click();
  await expect(screen.getByText(/^XYZ-COM-\d{2}01-1$/)).toBeVisible();
  await screen.getByRole("button", "Annuler", { exact: true }).click();
  await browser.setViewport({ width: 390, height: 844 });
  await screen.getByRole("button", "Documents", { exact: true }).click();
  await screen.getByRole("button", /Bon de commande/).click();
  await expect(screen.getByRole("heading", "Bon de commande", { exact: true })).toBeVisible();
  await expect(screen.getByText("Confirmation de commande", { exact: true })).toBeVisible();
  expect(await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await app.screenshot("NOM01-mobile");
});
