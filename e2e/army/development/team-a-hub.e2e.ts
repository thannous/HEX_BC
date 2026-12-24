import { describe, expect } from "e2e";
import { nativeTest as test, buildEstimateName, loginWithUi, type NativeUi } from "../takeoff/native-ui";
import { waitForHydration } from "../critical/hydration-support";
import { compileDevelopmentPageReads } from "./development-compiles";


async function createTeamAHubEstimateViaApi(ui: NativeUi, options: { projectName: string; title: string }) {
 const response = await ui.request.post("/api/estimates", { data: { project: { name: options.projectName }, version: { title: options.title, expected_calc_engine_version: 3 } } });
 expect(response.status()).toBe(201);
 const payload = await response.json() as { data: { project: {id:string}; version: {id:string} } };
 return { projectId: payload.data.project.id, versionId: payload.data.version.id };
}
async function openTeamADevHubScenario(ui: NativeUi, input: { projectId: string; scenario: string }) {
 // A read the hub starts on mount, cold, would hold its register filter navigation behind its compile.
 await compileDevelopmentPageReads(ui.browser, "affaire-hub");
 // The workbench shows one domain at a time: the journey and its study panel are in « Vue d’ensemble ».
 await ui.goto(`/dashboard/affaires/${input.projectId}?view=overview&devHubScenario=${input.scenario}`);
 await expect(ui.getByRole("heading", { name: "Du plan au prix" })).toBeVisible();
 // goto returns at `load`, and `next dev` hydrates the page after it: a click before then never reaches React (the
 // section stays on « Vue d’ensemble ») and a <details> opened natively makes React warn about its `open` (TI-725).
 await waitForHydration(ui.browser);
 // Until the hub hands the shell its sections, the sidebar shows those read from the address: plain links. The hub's
 // switch the section in place and keep `devHubScenario`; they come with the version beside « Chiffrage ». A click
 // before then followed the link to `?view=register` without the scenario, onto the affaire's real empty register
 // (run 48045381348, both attempts).
 await expect(ui.getByRole("navigation", { name: "Navigation de l'affaire", exact: true }).getByRole("listitem")
  .filter({ has: ui.getByRole("link", { name: "Chiffrage", exact: true }) })).toContainText("V1");
}
function getTeamARegisterSection(ui: NativeUi) {
 return ui.locator("section").filter({ has: ui.getByRole("heading", { name: "Points à traiter" }) });
}
// The study panel (status, hero and dominant action) is folded under the steps « Du plan au prix ».
async function openTeamAStudyPanel(ui: NativeUi) {
 await expect(ui.getByRole("region", { name: "Du plan au prix" })).toBeVisible();
 const studyPanel = ui.locator('[data-slot="disclosure"]').filter({ has: ui.getByRole("button", { name: "Base du devis et métrés", exact: true }) });
 await studyPanel.getByRole("button", { name: "Base du devis et métrés", exact: true }).click();
 await expect(studyPanel.getByRole("region", { name: "Base du devis", exact: true })).toBeVisible();
 return studyPanel;
}
// The register is the « Points à traiter » section of the workbench.
async function openTeamARegisterSection(ui: NativeUi) {
 await ui.getByRole("navigation", { name: "Navigation de l'affaire", exact: true })
  .getByRole("link", { name: /^Points à traiter/ }).click();
 // The section's name is the page's title; the register's own heading keeps it for the outline only.
 await expect(ui.getByRole("heading", { name: "Points à traiter", level: 1, exact: true })).toBeVisible();
 return getTeamARegisterSection(ui);
}



describe("Team A hub synthetic dev scenarios", { session: "army", tags: ["critical", "development"], timeout: 180_000 }, () => {


  test.beforeEach(async ({ ui: page }) => {
    await loginWithUi(page);
  });

  test("keeps a readable under-reservations path with explicit register trace", async ({ ui: page }) => {
    const { projectId } = await createTeamAHubEstimateViaApi(page, {
      projectName: buildEstimateName("TEAMA-HYP"),
      title: "Team A accepted with hypothesis",
    });

    await openTeamADevHubScenario(page, {
      projectId,
      scenario: "accepted-with-hypothesis",
    });
    const studyPanel = await openTeamAStudyPanel(page);

    // The overview now shows the actual assumption in the points list and the plan action in the study tools.
    const points = page.getByRole("region", { name: "Points à traiter", exact: true });
    await expect(points.getByText("Prix fournisseurs à confirmer après la première passe de chiffrage.", { exact: true })).toBeVisible();
    // It is to decide, like every point of the list; only a blocking one is marked.
    await expect(points.getByText("Bloquant", { exact: true })).toHaveCount(0);
    await expect(studyPanel.getByRole("button", { name: "Voir l’état du métré", exact: true })).toBeVisible();
    // The contextual actions of the affaire are offered in « Chiffrage ».
    await page.getByRole("navigation", { name: "Navigation de l'affaire", exact: true })
      .getByRole("link", { name: "Chiffrage", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Traiter 1 hypothèse ouverte" }),
    ).toBeVisible();
    const registerSection = await openTeamARegisterSection(page);
    await expect(
      registerSection.getByText(
        "Prix fournisseurs à confirmer après la première passe de chiffrage.",
        { exact: true },
      ).first(),
    ).toBeVisible();
    await expect(page.getByText("Nadia Martin")).toHaveCount(0);
    await expect(page.getByText("Affaire test")).toHaveCount(0);
    await registerSection.getByRole("button", { name: "Bloquants 0", exact: true }).click();
    await expect(registerSection.getByText("Aucun point ne correspond à ces filtres.", { exact: true })).toBeVisible();
    await registerSection.getByRole("button", { name: "Tous", exact: true }).click();
    await expect(registerSection.getByText("Prix fournisseurs à confirmer après la première passe de chiffrage.", { exact: true }).first()).toBeVisible();
  });

  test("prioritises the clarification CTA and removes competing plan launch actions", async ({ ui: page }) => {
    const { projectId } = await createTeamAHubEstimateViaApi(page, {
      projectName: buildEstimateName("TEAMA-CLARIFY"),
      title: "Team A clarify with client",
    });

    await openTeamADevHubScenario(page, {
      projectId,
      scenario: "clarify-client",
    });
    const studyPanel = await openTeamAStudyPanel(page);

    await expect(studyPanel.getByRole("button", { name: "Traiter 1 clarification client", exact: true })).toBeVisible();
    await expect(studyPanel.getByRole("button", { name: /^(?:Voir l’)?état du métré$/iu })).toHaveCount(0);
    const registerSection = await openTeamARegisterSection(page);
    await expect(
      registerSection.getByText(
        "Le client doit confirmer le phasage et la variante retenue avant remise.",
        { exact: true },
      ).first(),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Préparer le métré" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Démarrer l'analyse" })).toHaveCount(0);
    await expect(page.getByText("Nadia Martin")).toHaveCount(0);
    await expect(page.getByText("Affaire test")).toHaveCount(0);
  });

  test("keeps the revalidation CTA dominant and removes competing plan launch actions", async ({ ui: page }) => {
    const { projectId } = await createTeamAHubEstimateViaApi(page, {
      projectName: buildEstimateName("TEAMA-REVAL"),
      title: "Team A revalidation required",
    });

    await openTeamADevHubScenario(page, {
      projectId,
      scenario: "revalidation-required",
    });
    const studyPanel = await openTeamAStudyPanel(page);

    await expect(studyPanel.getByRole("button", { name: "Relancer 1 revalidation critique", exact: true })).toBeVisible();
    await expect(studyPanel.getByRole("button", { name: /^(?:Voir l’)?état du métré$/iu })).toHaveCount(0);
    const registerSection = await openTeamARegisterSection(page);
    await expect(
      registerSection.getByText(
        "Le dossier a change; la revue documentaire et la pré-remise doivent être rejouees.",
        { exact: true },
      ).first(),
    ).toBeVisible();
    await registerSection.getByRole("button", { name: "Bloquants 1", exact: true }).click();
    await expect(registerSection.getByText("1 point bloque la remise", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Préparer le métré" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Démarrer l'analyse" })).toHaveCount(0);
    await expect(page.getByText("Nadia Martin")).toHaveCount(0);
    await expect(page.getByText("Affaire test")).toHaveCount(0);
  });
});
