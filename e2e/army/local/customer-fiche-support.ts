import type { Browser } from "@e2e-dev/web";
import { expect, type App, type Locator, type Screen } from "e2e";

import { waitForHydration } from "../critical/hydration-support";

/**
 * TI-768 : la fiche client d'une affaire, par l'écran « Vue d'ensemble → Modifier la fiche » : le champ « Client »
 * cherche les fiches de l'espace et crée celle d'un nom qu'aucune ne porte, « Destinataire de l'offre » choisit l'un de
 * ses interlocuteurs, « Fiche client » les ajoute ou les modifie, enregistrés aussitôt. Données fictives seulement.
 */
type Ui = { app: App; screen: Screen; browser: Browser };

export type FicheContact = { lastName: string; firstName: string; jobTitle: string; phone: string; email: string };

/** « Prénom Nom » d'un interlocuteur, comme l'offre l'imprime. */
export const contactName = (contact: FicheContact) => `${contact.firstName} ${contact.lastName}`;
/** L'interlocuteur tel que la liste « Destinataire de l'offre » le propose. */
export const contactLabel = (contact: FicheContact) => `${contactName(contact)}, ${contact.jobTitle.toLocaleLowerCase("fr")}`;
/** Les lignes que le bloc « Client » du devis imprime sous le nom du client. */
export const printedContact = (contact: FicheContact) =>
  [`À l'attention de ${contactName(contact)}`, contact.jobTitle, `Tél. ${contact.phone}`, contact.email];

/** Ouvre l'affaire sur sa vue d'ensemble, hydratée, puis « Modifier la fiche ». */
export async function editAffaireFiche(ui: Ui, projectId: string) {
  await ui.app.open(`/dashboard/affaires/${projectId}`);
  await waitForHydration(ui.browser);
  await ui.screen.getByRole("button", "Modifier la fiche", { exact: true }).click();
  const client = ui.screen.getByRole("combobox", "Client", { exact: true });
  await expect(client).toBeVisible({ timeout: 30_000 });
  return client;
}

/** Choisit la fiche `name` dans « Client » : existante, ou créée par « Créer la fiche « … » ». */
export async function chooseFiche(ui: Ui, name: string, how: "create" | "existing") {
  const client = ui.screen.getByRole("combobox", "Client", { exact: true });
  await client.fill(name);
  await ui.screen.getByRole("option", how === "create" ? `Créer la fiche « ${name} »` : name, { exact: true }).click({ timeout: 30_000 });
  await expect(client).toHaveValue(name, { timeout: 30_000 });
  await expect(ui.screen.getByRole("combobox", "Destinataire de l'offre", { exact: true })).toBeVisible({ timeout: 30_000 });
}

/** Choisit l'interlocuteur du devis de l'affaire (« Aucun » pour aucun). */
export async function chooseInterlocutor(ui: Ui, label: string) {
  const select = ui.screen.getByRole("combobox", "Destinataire de l'offre", { exact: true });
  await select.selectOption({ label });
}

/** Enregistre la fiche d'affaire et attend son retour en lecture. */
export async function saveAffaireFiche(ui: Ui) {
  await ui.screen.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(ui.screen.getByRole("combobox", "Client", { exact: true })).toHaveCount(0, { timeout: 30_000 });
}

/**
 * Ouvre « Fiche client » de la fiche choisie, nommée par elle ; la fenêtre rendue la suit sous son nom suivant (un
 * renommage change le nom de la fenêtre).
 */
export async function openFicheDialog(ui: Ui, name: string) {
  await ui.screen.getByRole("button", "Fiche client", { exact: true }).click();
  await expect(ui.screen.getByRole("dialog", `Fiche client « ${name} »`, { exact: true })).toBeVisible({ timeout: 30_000 });
  return ui.screen.getByRole("dialog", /^Fiche client « /);
}

async function fillContact(form: Locator, contact: FicheContact) {
  await form.getByLabel(/^Nom/).fill(contact.lastName);
  await form.getByLabel("Prénom", { exact: true }).fill(contact.firstName);
  await form.getByLabel("Fonction", { exact: true }).fill(contact.jobTitle);
  await form.getByLabel("Téléphone", { exact: true }).fill(contact.phone);
  await form.getByLabel("E-mail", { exact: true }).fill(contact.email);
  await form.getByRole("button", "Enregistrer l'interlocuteur", { exact: true }).click();
}

/** Ajoute un interlocuteur à la fiche ouverte ; il est enregistré aussitôt. */
export async function addInterlocutor(dialog: Locator, contact: FicheContact) {
  await dialog.getByRole("button", "Ajouter un interlocuteur", { exact: true }).click();
  await fillContact(dialog.getByRole("form", "Nouvel interlocuteur", { exact: true }), contact);
  await expect(dialog.getByText(contactLabel(contact), { exact: true })).toBeVisible({ timeout: 30_000 });
}

/** Modifie l'interlocuteur `before` de la fiche ouverte en `after`. */
export async function editInterlocutor(dialog: Locator, before: FicheContact, after: FicheContact) {
  await dialog.getByRole("button", `Modifier ${contactName(before)}`, { exact: true }).click();
  await fillContact(dialog.getByRole("form", `Modifier ${contactName(before)}`, { exact: true }), after);
  await expect(dialog.getByText(`${after.phone} ou ${after.email}`, { exact: true })).toBeVisible({ timeout: 30_000 });
}

/** Renomme la fiche ouverte. */
export async function renameFiche(dialog: Locator, name: string) {
  await dialog.getByRole("textbox", "Nom du client", { exact: true }).fill(name);
  await dialog.getByRole("button", "Renommer", { exact: true }).click();
  await expect(dialog.getByText(`Fiche renommée « ${name} ».`, { exact: true })).toBeVisible({ timeout: 30_000 });
}

/** Ferme la fiche : « Terminer ». */
export async function closeFicheDialog(dialog: Locator) {
  await dialog.getByRole("button", "Terminer", { exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
}
