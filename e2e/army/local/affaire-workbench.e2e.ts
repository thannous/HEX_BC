import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect } from "e2e";
import { apiRequest, armyTest, ownEstimate } from "../critical/fixtures";
import { signUpDedicatedOwner } from "./dedicated-owner";


// The owned runner seeds a dossier with a real document and brief. Navigation
// must expose the requested domain without exposing all the other domains or
// starting a confirmation. Reloads, old links and narrow screens must agree.
test("affaire workbench separates dossier, pricing and review without losing deep links", {
  session: "army",
  tags: ["critical", "local", "affaire-workbench"],
  trace: "off",
  timeout: 120_000,
}, async ({ app, browser, screen }) => {
  const projectId = process.env.E2E_BRIEF_EVIDENCE_PROJECT_ID;
  if (!projectId) throw new Error("The owned brief evidence fixture is required.");
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname)) {
    throw new Error("Workbench qualification requires the owned loopback stack.");
  }
  // Opening the affaire reconciles its plans and refreshes the page when they changed. An
  // address written during that refresh has once left the documents closed and the loading
  // indicator on (a race of the page, open and outside this journey's subject), so the
  // navigation below starts once the reconciliation and its refresh have landed.
  await browser.setViewport({ width: 1280, height: 900 });
  const reconciled = browser.waitForResponse(/\/api\/affaires\/[^/]+\/intake\/reconcile-plans$/, { timeout: 30_000 });
  await app.open(`/dashboard/affaires/${projectId}`);
  const reconciliation = await (await reconciled).json<{ data?: { changed?: boolean } }>();
  if (reconciliation.data?.changed) {
    // Watched in the page: an indicator shown and gone between two reads would be missed.
    await browser.evaluate(() => new Promise<boolean>((resolve) => {
      const indicator = { appeared: document.querySelector(".navigation-feedback") !== null };
      const observer = new MutationObserver(() => {
        if (document.querySelector(".navigation-feedback")) indicator.appeared = true;
        else if (indicator.appeared) { observer.disconnect(); resolve(true); }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => { observer.disconnect(); resolve(false); }, 5_000);
    }));
  }
  await expect(screen.getByRole("status", "Chargement en cours…", { exact: true })).not.toBeVisible();
  // One « Navigation de l'affaire » at a time: the shell's sidebar where it shows, the page's own rail elsewhere.
  const navigation = screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
  const railBounds = () => browser.evaluate(() => {
    const visible = [...document.querySelectorAll('nav[aria-label="Navigation de l\'affaire"]')].filter((nav) => nav.checkVisibility());
    const bounds = visible[0]?.getBoundingClientRect();
    // The sidebar is held in place; the page's rail moves with the page.
    const scroll = visible[0]?.closest("#app-sidebar") ? 0 : window.scrollY;
    return { count: visible.length, top: Math.round((bounds?.top ?? 0) + scroll), right: bounds?.right ?? 0 };
  });
  const { count, top: railTop } = await railBounds();
  expect(count).toBe(1);
  const owner = screen.getByRole("button", /Chargé d’affaires.*Accès à l’affaire/);
  const rights = screen.getByRole("table", "Accès à cette affaire par profil", { exact: true });
  await expect(owner).toBeVisible();
  await expect(rights).not.toBeVisible();
  await expect(screen.getByRole("button", "Affecter le chiffrage", { exact: true })).not.toBeVisible();
  await owner.focus();
  await browser.keyboard.press("Enter");
  await expect(rights).toBeVisible();
  await expect(rights.getByRole("rowheader", /Ingénieur/)).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(rights).not.toBeVisible();
  await expect(owner).toBeFocused();
  await screen.getByRole("button", "Modifier la fiche", { exact: true }).click();
  await expect(screen.getByRole("textbox", /^Nom du projet/)).toBeVisible();
  await expect.poll(async () => {
    const rail = await railBounds();
    const projectNameLeft = await browser.evaluate(() => document.getElementById("details-project-name")!.getBoundingClientRect().left);
    return { railTop: rail.top, editorBesideRail: projectNameLeft >= rail.right };
  }).toEqual({ railTop, editorBesideRail: true });
  await screen.getByRole("button", "Annuler", { exact: true }).click();
  await expect(screen.getByRole("button", "Modifier la fiche", { exact: true })).toBeVisible();
  await app.open(`/dashboard/affaires/${projectId}?view=overview#details-site-address`);
  await expect(screen.getByLabel("Adresse du chantier", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", "Ajouter un contact chantier", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Annuler", { exact: true }).click();
  await expect(screen.getByRole("button", "Modifier la fiche", { exact: true })).toBeVisible();
  await navigation.getByRole("link", "Dossier", { exact: true }).click();
  await expect(screen.getByRole("heading", "Pièces du dossier", { exact: true })).toBeVisible();
  const documentButton = screen.getByRole("button", "ARMY-CCTP-reference.txt", { exact: true });
  await expect(documentButton).toBeVisible();
  await documentButton.click();
  // The selected file is now previewed next to the list. Deep links still open the drawer.
  const preview = screen.getByRole("complementary", "Aperçu de la pièce sélectionnée", { exact: true });
  await expect(preview).toBeVisible();
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).not.toBeVisible();
  await screen.getByRole("button", /Brief de l’affaire/).click();
  const brief = screen.getByRole("region", "Brief affaire", { exact: true });
  await expect(brief).not.toBeVisible();
  await screen.getByRole("button", "Consulter le brief", { exact: true }).click();
  await expect(brief).toBeVisible();
  await expect(brief.getByRole("region", "Périmètre du brief", { exact: true })).toBeVisible();
  await expect(brief.getByRole("heading", "Objet de l’étude", { exact: true })).toBeVisible();
  await expect(brief.getByRole("region", "Pièces et rôles par lot", { exact: true })).toBeVisible();
  await expect(brief.getByRole("region", "Pièces reçues", { exact: true })).toBeVisible();
  await expect(brief.getByRole("region", "Hypothèses", { exact: true })).not.toBeVisible();
  await brief.getByRole("tab", /^Hypothèses/).click();
  await expect(brief.getByRole("region", "Périmètre du brief", { exact: true })).not.toBeVisible();
  await expect(brief.getByRole("region", "Hypothèses", { exact: true })).toBeVisible();
  await expect(screen.getByRole("region", "Préparer le métré", { exact: true })).not.toBeVisible();
  // The brief is now an exclusive dossier surface. Its URL and visible state
  // must agree in both directions of the browser history, not only on reload.
  await browser.back();
  await expect(screen.getByRole("heading", "Pièces du dossier", { exact: true })).toBeVisible();
  await expect(brief).not.toBeVisible();
  await browser.forward();
  await expect(brief).toBeVisible();
  await brief.getByRole("button", "Retour au dossier", { exact: true }).click();
  await expect(screen.getByRole("heading", "Pièces du dossier", { exact: true })).toBeVisible();
  await browser.back();
  await expect(brief).toBeVisible();
  await browser.forward();
  await expect(brief).not.toBeVisible();
  await screen.getByRole("button", "Consulter le brief", { exact: true }).click();
  await navigation.getByRole("link", "Chiffrage", { exact: true }).click();
  await expect(screen.getByRole("heading", "Résumé financier", { exact: true })).toBeVisible();
  await expect(brief).not.toBeVisible();
  await browser.reload();
  await expect(screen.getByRole("heading", "Résumé financier", { exact: true })).toBeVisible();
  await app.open(`/dashboard/affaires/${projectId}?registerStatus=open&registerSeverity=critical#register`);
  await expect(screen.getByRole("heading", "Points à traiter", { level: 1, exact: true })).toBeVisible();
  await expect(screen.getByRole("heading", "Résumé financier", { exact: true })).not.toBeVisible();
  await app.open(`/dashboard/affaires/${projectId}#finish-line-orders`);
  await expect(screen.getByRole("heading", "Préparation des achats", { exact: true })).toBeVisible();
  await app.open(`/dashboard/affaires/${projectId}#brief`);
  await expect(brief).toBeVisible();
  await browser.setViewport({ width: 390, height: 844 });
  await expect.poll(() => browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await navigation.getByRole("link", "Dossier", { exact: true }).click();
  await screen.getByRole("button", /Brief de l’affaire/).click();
  await expect(screen.getByRole("button", "Consulter le brief", { exact: true })).toBeVisible();
  await expect.poll(() => browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect.poll(() => browser.evaluate(() => {
    const rail = document.querySelector(".affaire-workbench-nav");
    const controls = [...(rail?.querySelectorAll("button, a") ?? [])];
    return controls.length > 0
      && new Set(controls.map((control) => control.getBoundingClientRect().top)).size === 1
      && controls.every((control) => control.getBoundingClientRect().height >= 44);
  })).toBe(true);
  const currentIsVisible = () => browser.evaluate(() => {
    const rail = document.querySelector(".affaire-workbench-nav");
    const current = rail?.querySelector('[aria-current="page"]');
    if (!rail || !current) return false;
    const bounds = rail.getBoundingClientRect();
    const active = current.getBoundingClientRect();
    return active.left >= bounds.left - 1 && active.right <= bounds.left + rail.clientWidth + 1;
  });
  const dossier = navigation.getByRole("link", "Dossier", { exact: true });
  const submission = navigation.getByRole("link", "Remise", { exact: true });
  await navigation.getByRole("link", "Vue d’ensemble", { exact: true }).focus();
  await browser.keyboard.press("Tab");
  await browser.keyboard.press("Enter");
  await navigation.getByRole("link", "Points à traiter", { exact: true }).focus();
  await browser.keyboard.press("Tab");
  await browser.keyboard.press("Enter");
  await expect(submission).toHaveAttribute("aria-current", "page");
  // This affaire has no line: nothing to send yet, but the remise says what is left and leads to the purchases.
  await expect(screen.getByRole("region", "Préparation de l’offre client", { exact: true })).toBeVisible();
  await expect(screen.getByRole("link", "Consulter les commandes existantes", { exact: true })).toBeVisible();
  await submission.focus();
  await expect.poll(currentIsVisible).toBe(true);
  await browser.back();
  await expect(dossier).toHaveAttribute("aria-current", "page");
  await expect.poll(currentIsVisible).toBe(true);
  await expect(dossier).toBeFocused();
  await browser.forward();
  await expect(submission).toHaveAttribute("aria-current", "page");
  await expect.poll(currentIsVisible).toBe(true);
  await expect(submission).toBeFocused();
  // While the only version is an engine 3 draft, « Achats » is the study's « Consultations ».
  const purchasing = navigation.getByRole("link", "Consultations", { exact: true });
  await browser.keyboard.press("Tab");
  await expect(purchasing).toBeFocused();
  await browser.back();
  await purchasing.tap();
  await expect(browser).toHaveURL(new RegExp(`/dashboard/affaires/${projectId}/demandes-materiel\\?consultations=1$`));
  await expect(screen.getByRole("heading", "Consultations", { exact: true })).toBeVisible();
  await browser.back();
  await expect(screen.getByRole("heading", "Pièces du dossier", { exact: true })).toBeVisible();
  // An anchor opened on the same address is an entry the router never wrote. Coming back to it through the history
  // from another page, past a section switched from it, shows the hub again with its brief, not the other page.
  await expect(browser).toHaveURL(new RegExp(`${projectId}\\?view=dossier$`));
  await app.open(`/dashboard/affaires/${projectId}?view=dossier#brief`);
  await expect(brief).toBeVisible();
  await navigation.getByRole("link", "Chiffrage", { exact: true }).click();
  await expect(screen.getByRole("heading", "Résumé financier", { exact: true })).toBeVisible();
  await purchasing.tap();
  await expect(screen.getByRole("heading", "Consultations", { exact: true })).toBeVisible();
  // The history restores the hub in the same document: a mark left on the page survives it, a reload would not.
  const sameDocument = () => browser.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument === true);
  await browser.evaluate(() => { (window as unknown as { sameDocument?: boolean }).sameDocument = true; return null; });
  await browser.evaluate(() => { window.history.go(-2); return null; });
  await expect(browser).toHaveURL(new RegExp(`${projectId}\\?view=dossier#brief$`));
  await expect(brief).toBeVisible();
  await expect(screen.getByRole("heading", "Consultations", { exact: true })).not.toBeVisible();
  expect(await sameDocument()).toBe(true);
  // An anchor followed straight to another page, without a section switch in between, comes back to the hub too.
  await app.open(`/dashboard/affaires/${projectId}?view=dossier#register`);
  await expect(screen.getByRole("heading", "Points à traiter", { level: 1, exact: true })).toBeVisible();
  await purchasing.tap();
  await expect(screen.getByRole("heading", "Consultations", { exact: true })).toBeVisible();
  await browser.back();
  await expect(browser).toHaveURL(new RegExp(`${projectId}\\?view=dossier#register$`));
  await expect(screen.getByRole("heading", "Points à traiter", { level: 1, exact: true })).toBeVisible();
  await expect(screen.getByRole("heading", "Consultations", { exact: true })).not.toBeVisible();
  expect(await sameDocument()).toBe(true);
  await navigation.getByRole("link", "Vue d’ensemble", { exact: true }).tap();
  await owner.tap();
  await expect(rights).toBeVisible();
  await expect.poll(() => browser.evaluate(() => {
    const table = [...document.querySelectorAll("table")].find(node => node.caption?.textContent === "Accès à cette affaire par profil");
    const bounds = table?.getBoundingClientRect();
    return !!bounds && bounds.left >= 0 && bounds.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
  })).toBe(true);
  await browser.keyboard.press("Escape");
});

test("affaire workbench keeps its sections in the affaire's column from 64rem and in one row on a phone", {
  session: "army",
  tags: ["critical", "local", "affaire-workbench"],
  trace: "off",
}, async ({ app, browser, screen }) => {
  const projectId = process.env.E2E_BRIEF_EVIDENCE_PROJECT_ID;
  const projectName = process.env.E2E_BRIEF_EVIDENCE_PROJECT_NAME;
  if (!projectId || !projectName) throw new Error("The owned brief evidence fixture is required.");
  await browser.setViewport({ width: 1280, height: 900 });
  await app.open("/dashboard");
  await screen.getByRole("navigation", "Navigation globale", { exact: true })
    .getByRole("link", "Affaires", { exact: true }).click();
  await expect(browser).toHaveURL("/dashboard/affaires");
  await screen.getByRole("searchbox", "Rechercher par nom, référence ou client…", { exact: true }).fill(projectName);
  await expect.poll(() => browser.evaluate(() => new URLSearchParams(location.search).get("q"))).toBe(projectName);
  const projectPath = `/dashboard/affaires/${projectId}`;
  const project = browser.locator(`[aria-label="Liste des affaires"] a[href="${projectPath}"]`);
  await expect(project).toHaveCount(1);
  await project.click();
  await expect(browser).toHaveURL(projectPath);

  const navigation = screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
  const purchases = navigation.getByRole("link", "Consultations", { exact: true });
  const visibleNavigations = () => browser.evaluate(() =>
    [...document.querySelectorAll('nav[aria-label="Navigation de l\'affaire"]')].filter((nav) => nav.checkVisibility())
      .map((nav) => (nav.closest("#app-sidebar") ? "sidebar" : "page")));
  // From 64rem the affaire's column lists the sections and the page's own row never shows, whether the member folds
  // the columns or not: the fold brings the column back, never a second list in the page.
  const foldColumns = screen.getByRole("button", "Colonnes de gauche", { exact: true });
  await expect.poll(visibleNavigations).toEqual(["sidebar"]);
  await foldColumns.click();
  await expect(foldColumns).toHaveAttribute("aria-expanded", "false");
  await expect.poll(visibleNavigations).toEqual([]);
  await foldColumns.click();
  await expect(foldColumns).toHaveAttribute("aria-expanded", "true");
  await expect.poll(visibleNavigations).toEqual(["sidebar"]);
  await navigation.getByRole("link", "Remise", { exact: true }).focus();
  await browser.keyboard.press("Tab");
  await expect(purchases).toBeFocused();
  await expect(purchases).toHaveAttribute("href", `/dashboard/affaires/${projectId}/demandes-materiel?consultations=1`);

  // Under 64rem the page's own row is the way through the sections (besides the shell's « Menu »): one scrollable row
  // above the dossier, inside the screen, its targets 44 px.
  const layout = () => browser.evaluate(() => {
    const navigation = [...document.querySelectorAll('nav[aria-label="Navigation de l\'affaire"]')].filter((nav) => nav.checkVisibility());
    const rail = navigation[0];
    const frame = document.querySelector(".affaire-workbench-frame");
    const content = document.getElementById("affaire-workbench-content");
    // The purchasing link the member focused stays in view, whatever the rail scrolled past.
    const link = rail?.querySelector('a[href*="/demandes-materiel"]');
    if (navigation.length !== 1 || !rail || !frame || !content || !link) return null;

    const railBounds = rail.getBoundingClientRect();
    const frameBounds = frame.getBoundingClientRect();
    const contentBounds = content.getBoundingClientRect();
    const linkBounds = link.getBoundingClientRect();
    const controls = [...rail.querySelectorAll("button, a")].map((control) => control.getBoundingClientRect());
    return {
      frameWidth: frameBounds.width,
      viewport: innerWidth,
      view: {
        columns: railBounds.right < contentBounds.left && railBounds.top === contentBounds.top,
        // Beside the dossier the navigation is a narrow column; above it, a row across the whole frame.
        fullRow: Math.abs(railBounds.width - frameBounds.width) <= 1,
        narrowColumn: railBounds.width < frameBounds.width / 2,
        oneRow: controls.every((control) => control.top === controls[0].top),
        insideViewport: railBounds.left >= 0 && railBounds.right <= innerWidth,
        linkVisible: linkBounds.left >= railBounds.left - 1 && linkBounds.right <= railBounds.right + 1,
        targets44: controls.every((control) => control.width >= 44 && control.height >= 44),
      },
    };
  });
  const expected = (columns: boolean) => ({
    columns, fullRow: !columns, narrowColumn: columns, oneRow: !columns, insideViewport: true, linkVisible: true, targets44: true,
  });
  // A phone keeps the navigation as one row inside the screen, clear of its edges.
  await browser.setViewport({ width: 390, height: 844 });
  await expect.poll(visibleNavigations).toEqual(["page"]);
  await navigation.getByRole("link", "Remise", { exact: true }).focus();
  await browser.keyboard.press("Tab");
  await expect(purchases).toBeFocused();
  await expect.poll(async () => (await layout())?.view).toEqual(expected(false));
  expect(await browser.evaluate(() => {
    const rail = [...document.querySelectorAll('nav[aria-label="Navigation de l\'affaire"]')]
      .find((nav) => nav.checkVisibility())!.getBoundingClientRect();
    return rail.left > 0 && rail.right < innerWidth && document.documentElement.scrollWidth <= innerWidth;
  })).toBe(true);
  await expect(purchases).toBeFocused();
});

// Settings are organisation-wide. This test owns its account and company on the
// disposable loopback stack, never the default account shared by the workers.
armyTest("An administrator confirms a profile change and the affaire reflects it after reopening", {
  session: "army", tags: ["critical", "local", "affaire-workbench"], trace: "off", timeout: 120_000,
}, async ({ app, browser, screen, army }) => {
  await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ROLE01" });
  await browser.setViewport({ width: 1280, height: 900 });
  await app.open("/dashboard/admin");
  await screen.getByRole("link", /Rôles et permissions/).click();
  const director = screen.getByLabel("Nom du profil Directeur", { exact: true });
  await expect(director).toHaveValue("Directeur");
  await director.fill("Pilotage");
  const assignment = screen.getByLabel("Affecter le chiffrage · Pilotage", { exact: true });
  await expect(assignment).not.toBeChecked();
  await assignment.click();
  await screen.getByRole("button", "Voir les changements", { exact: true }).click();
  await expect(screen.getByText("Directeur → Pilotage", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Confirmer les changements", { exact: true }).click();
  await expect(screen.getByText("Réglages enregistrés", { exact: true })).toBeVisible();
  await app.open("/dashboard/admin/roles");
  await expect(director).toHaveValue("Pilotage");
  await expect(assignment).toBeChecked();
  await screen.getByRole("button", "Historique des modifications", { exact: true }).click();
  await expect(screen.getByText("Pilotage · Affecter le chiffrage · autorisé", { exact: true })).toBeVisible();

  const created = await apiRequest<{ data: { project: { id: string }; version: { id: string } } }>(
    browser, "POST", "/api/estimates", {
      project: { name: army.projectName }, version: { title: "Affaire fictive", expected_calc_engine_version: 3 },
    });
  expect(created.status).toBe(201);
  const { project, version } = created.body.data;
  ownEstimate(army, { projectId: project.id, versionId: version.id });
  await app.open(`/dashboard/affaires/${project.id}?view=overview`);
  await screen.getByRole("button", /Chargé d’affaires.*Accès à l’affaire/).click();
  const table = screen.getByRole("table", "Accès à cette affaire par profil", { exact: true });
  await expect(table.getByRole("row", /Pilotage\s*Oui\s*Non\s*Oui/)).toBeVisible();
});
