import { editAffaireFiche, saveAffaireFiche } from "./customer-fiche-support";
import { reviewBriefSections } from "../critical/brief-review-support";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect } from "e2e";

import { recordEvidence } from "../critical/fixtures";

const UNSOURCED_TEXT = "ARMY calorifuge sans justificatif";
const ASSOCIATED_TEXT = "ARMY supportage associé au document";
const EDITED_TEXT = "ARMY supportage corrigé sans justificatif";
const FILE_NAME = "ARMY-CCTP-reference.txt";
const NO_SOURCE_LABEL = "Aucune pièce associée";

// The original seed contract and failure modes are in the history of docs/testing/brief-evidence.md.
// The owned native runner provisions this brief and its source document for each run.
test("brief document associations remain distinct from proof after edit and reload", {
  session: "army",
  tags: ["critical", "local", "brief-evidence"],
  trace: "off",
  timeout: 120_000,
}, async ({ app, browser, screen }) => {
  const projectId = process.env.E2E_BRIEF_EVIDENCE_PROJECT_ID;
  const documentId = process.env.E2E_BRIEF_EVIDENCE_DOCUMENT_ID;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!projectId || !documentId || !uuid.test(projectId) || !uuid.test(documentId)) {
    throw new Error("A preseeded ARMY brief and document are required; provide E2E_BRIEF_EVIDENCE_PROJECT_ID and E2E_BRIEF_EVIDENCE_DOCUMENT_ID.");
  }
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  if (!(["127.0.0.1", "localhost", "[::1]"].includes(backend.hostname))) {
    throw new Error("The brief evidence journey requires an isolated loopback Supabase.");
  }
  const origin = new URL(app.baseUrl!).origin;
  await browser.route("**/*", async (route) => {
    const url = new URL(route.request.url);
    if (url.hostname === "api.fontshare.com" && route.request.method === "GET") {
      await route.fulfill({ headers: { "content-type": "text/css" }, body: "" });
      return;
    }
    const localRead = url.origin === backend.origin && ["GET", "HEAD", "OPTIONS"].includes(route.request.method);
    const localAuth = url.origin === backend.origin && url.pathname.startsWith("/auth/v1/");
    if (url.origin !== origin && !localRead && !localAuth) {
      await route.abort();
      throw new Error("Brief evidence journey blocked a request outside the isolated application.");
    }
    await route.continue();
  });

  const brief = screen.getByRole("region", "Brief affaire", { exact: true });
  const unsourcedRow = brief.getByRole("region", "Périmètre du brief", { exact: true }).getByRole("listitem").filter({ hasText: UNSOURCED_TEXT });
  const associatedRow = brief.getByRole("region", "Périmètre du brief", { exact: true }).getByRole("listitem").filter({ hasText: ASSOCIATED_TEXT });
  const editedRow = brief.getByRole("region", "Périmètre du brief", { exact: true }).getByRole("listitem").filter({ hasText: EDITED_TEXT });
  const inventory = brief.getByRole("region", "Pièces reçues", { exact: true });
  const sources = screen.getByRole("dialog", "Pièces associées", { exact: true });
  await app.open(`/dashboard/affaires/${projectId}#brief`);
  await browser.setViewport({ width: 390, height: 844 });
  await expect(brief).toBeVisible();
  await expect.poll(() => browser.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(unsourcedRow).toBeVisible();
  await expect(associatedRow).toBeVisible();
  await associatedRow.getByRole("button", "1 pièce", { exact: true }).tap();
  const associatedLink = sources.getByRole("link", FILE_NAME, { exact: true });
  await expect(associatedLink).toBeVisible();
  await app.screenshot("brief-review-mobile-sources");
  await browser.keyboard.press("Escape");
  await expect(sources).not.toBeVisible();

  await browser.setViewport({ width: 1440, height: 1024 });
  await expect(brief.getByText("Brief de référence", { exact: true })).toBeVisible();
  await associatedRow.getByRole("button", "1 pièce", { exact: true }).click();
  await expect(associatedLink).toHaveAttribute(
    "href",
    `/dashboard/affaires/${projectId}?intakeDocument=${documentId}&briefBlock=scope&briefEntry=1#intake`
  );
  await associatedLink.tap();
  await expect(browser).toHaveURL(new RegExp(`intakeDocument=${documentId}.*briefEntry=1#intake$`));
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true }).getByRole("button", FILE_NAME, { exact: true })).toBeVisible();

  await screen.getByRole("dialog", "Documents du dossier", { exact: true }).getByRole("button", "Fermer", { exact: true }).tap();
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).not.toBeVisible();
  await expect(brief).toBeVisible();
  await expect(inventory.getByText("1 CCTP", { exact: true })).toBeVisible();
  await expect(unsourcedRow).toContainText(NO_SOURCE_LABEL);
  await expect(unsourcedRow.getByRole("button")).toHaveCount(0);
  await app.screenshot("brief-review-desktop");
  await brief.getByRole("button", "Modifier – Périmètre", { exact: true }).click();
  await brief.getByLabel("Périmètre 2", { exact: true }).fill("ARMY modification abandonnée");
  await brief.getByRole("button", "Annuler", { exact: true }).click();
  await expect(associatedRow).toContainText(ASSOCIATED_TEXT);
  await expect(brief.getByText("Brief de référence", { exact: true })).toBeVisible();
  await brief.getByRole("button", "Modifier – Périmètre", { exact: true }).click();
  await brief.getByLabel("Périmètre 2", { exact: true }).fill(EDITED_TEXT);
  await brief.getByRole("button", "Enregistrer", { exact: true }).tap();
  await expect(editedRow).toContainText(NO_SOURCE_LABEL);
  await expect(editedRow.getByRole("button")).toHaveCount(0);
  await browser.reload();
  await expect(editedRow).toContainText(NO_SOURCE_LABEL);
  await expect(editedRow.getByRole("button")).toHaveCount(0);
  await expect(unsourcedRow).toContainText(NO_SOURCE_LABEL);
  await expect(brief.getByText("À confirmer", { exact: true })).toBeVisible();
  // Older drafts should offer the fiche lot once, with no automatic edit on open.
  const ui = { app, screen, browser };
  await editAffaireFiche(ui, projectId);
  await screen.getByRole("textbox", "Lot à chiffrer", { exact: true }).fill("Plomberie");
  await saveAffaireFiche(ui);
  await screen.getByRole("button", "Ouvrir le brief", { exact: true }).click();
  const lot = brief.getByRole("region", "Lot à chiffrer", { exact: true });
  await expect(lot).toContainText("Plomberie");
  await lot.getByRole("button", "Appliquer au brief", { exact: true }).click();
  await expect(lot.getByRole("button", "Appliquer au brief", { exact: true })).toHaveCount(0);
  await expect(brief.getByRole("button", "Modifier – Lots concernés", { exact: true })).toBeEnabled();
  await app.open(`/dashboard/affaires/${projectId}?view=dossier#brief`);
  await browser.reload();
  await expect(lot).toContainText("Plomberie");
  await expect(lot.getByRole("button", "Appliquer au brief", { exact: true })).toHaveCount(0);
  await expect(editedRow).toContainText(NO_SOURCE_LABEL);
  await app.screenshot("brief-lot-fiche");

  await browser.evaluate(() => {
    const originalGet = Storage.prototype.getItem;
    const originalSet = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key) {
      if (key.startsWith("brief-review:")) throw new DOMException("Brief storage unavailable", "SecurityError");
      return originalGet.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("brief-review:")) throw new DOMException("Brief storage unavailable", "SecurityError");
      originalSet.call(this, key, value);
    };
    return null;
  });
  await reviewBriefSections(screen);
  await brief.getByRole("button", "Préparer le métré", { exact: true }).tap();
  const confirmation = screen.getByRole("region", "Préparer le métré", { exact: true });
  await confirmation.getByText("Contenu du brief", { exact: true }).tap();
  await expect(confirmation.getByText("À la confirmation, le registre reprend les décisions existantes et les contrôles à effectuer.", { exact: true })).toBeVisible();
  await confirmation.getByRole("button", "Retour au brief", { exact: true }).tap();
  await expect(brief.getByText("À confirmer", { exact: true })).toBeVisible();
  await reviewBriefSections(screen);
  await brief.getByRole("button", "Confirmer sans métré", { exact: true }).tap();
  await expect(confirmation).not.toBeVisible();
  await expect(brief.getByText("Brief de référence", { exact: true })).toBeVisible();
  await browser.reload();
  await expect(brief.getByText("Brief de référence", { exact: true })).toBeVisible();
  await expect(editedRow).toContainText(NO_SOURCE_LABEL);
  await expect(editedRow.getByRole("button")).toHaveCount(0);
  await expect(unsourcedRow).toContainText(NO_SOURCE_LABEL);

  await recordEvidence({ runPrefix: `ARMY-brief-${Date.now()}`, projectName: "ARMY brief evidence", ownedEstimates: [] }, "brief-evidence", {
    projectId, documentId, sourceFileName: FILE_NAME,
    expected: { editedText: EDITED_TEXT, editedSourceControls: 0, uncertaintyAfterConfirmation: true },
    actual: { editedText: await editedRow.textContent(), editedSourceControls: await editedRow.getByRole("button").count(), unsourcedText: await unsourcedRow.textContent(), confirmed: await brief.getByText("Brief de référence", { exact: true }).isVisible() },
    environment: "isolated-loopback", backendOrigin: backend.origin,
  });
});
