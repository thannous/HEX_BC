import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect } from "e2e";

import { apiRequest, armyTest, createLineViaApi, ownEstimate, recordEvidence, resolveDownload, type ArmyUi } from "../critical/fixtures";
import { ownedEstimateContext, querySql } from "./calculation-gate-support";
import { assertOwnedLocalBackend } from "./legacy-v1-draft-support";

type Entry = { id: string; text: string; kind: string; severity: string; status: string; metadata: object; updated_at: string };
const options = { session: "army", tags: ["critical", "local", "affaire-register"], trace: "off" as const, timeout: 180_000 };
const texts = ["DPGF manquant", "Plan des niveaux à compléter", "CCTP à recevoir", "Diamètres à confirmer", "Cheminement à valider"];

async function fixture(ui: ArmyUi) {
  assertOwnedLocalBackend();
  await ui.app.open("/dashboard/affaires");
  const response = await apiRequest<{ ok: boolean; data: { project: { id: string }; version: { id: string } } }>(
    ui.browser, "POST", "/api/estimates", { project: { name: "ARMY-" + ui.army.runPrefix.slice(-4) }, version: { expected_calc_engine_version: 3, title: "Revue compacte" } },
  );
  expect(response.status).toBe(201);
  expect(response.body.ok).toBe(true);
  const ids = { projectId: response.body.data.project.id, versionId: response.body.data.version.id };
  ownEstimate(ui.army, ids);
  await createLineViaApi(ui.browser, ids.versionId, "Base de travail du registre");
  const owner = await ownedEstimateContext(ids.projectId);
  const entries: Entry[] = texts.map((text, index) => ({
    id: randomUUID(), text, kind: index < 3 ? "missing_piece" : "assumption",
    severity: index === 0 ? "critical" : "warning", status: "open", metadata: {},
    updated_at: new Date(Date.now() - index * 1000).toISOString(),
  }));
  const result = { ...ids, ...owner, entries };
  await insertEntries(result, entries);
  return result;
}

async function insertEntries(owner: { projectId: string; tenantId: string; userId: string }, entries: Entry[]) {
  const literal = "'" + JSON.stringify(entries).replaceAll("'", "''") + "'::jsonb";
  await querySql(
    "INSERT INTO public.affaire_register_entries(id, tenant_id, project_id, kind, text, severity, status, scope_type, scope_label, created_by, updated_by, metadata, updated_at) " +
    "SELECT r.id, '" + owner.tenantId + "', '" + owner.projectId + "', r.kind, r.text, r.severity, r.status, 'project', 'Affaire ARMY', '" +
    owner.userId + "', '" + owner.userId + "', r.metadata, r.updated_at FROM jsonb_to_recordset(" + literal +
    ") AS r(id uuid, text text, kind text, severity text, status text, metadata jsonb, updated_at timestamptz);",
  );
}

armyTest("REG01 compact register reveals details, filters and exports without changing its decisions", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const f = await fixture(ui);
  const path = "/dashboard/affaires/" + f.projectId + "?view=register";
  await ui.browser.setViewport({ width: 805, height: 954 });
  await ui.app.open(path);
  const register = ui.screen.getByRole("region", "Points à traiter", { exact: true });
  await expect(register).toBeVisible();
  await expect(register.getByTestId("register-open-count")).toHaveText("5 points ouverts");
  await expect(register.getByText("1 point bloque la remise", { exact: true })).toBeVisible();
  await expect(register.getByTestId("register-entry")).toHaveCount(5);
  const desktopShot = await ui.app.screenshot("register-compact-805");
  const critical = register.getByRole("button", "Traiter DPGF manquant", { exact: true });
  const criticalCard = register.getByTestId("register-entry").filter({ hasText: texts[0] });
  await expect(critical).toHaveAttribute("aria-expanded", "false");
  await expect(criticalCard.getByText("Décision à prendre", { exact: true })).not.toBeVisible();
  await critical.click();
  await expect(critical).toHaveAttribute("aria-expanded", "true");
  await expect(criticalCard.getByText("Ce point concerne toute l'affaire Affaire ARMY.", { exact: true })).toBeVisible();
  await critical.click();

  await register.getByRole("button", "Bloquants 1", { exact: true }).click();
  await expect(register.getByTestId("register-entry")).toHaveCount(1);
  await expect(ui.browser).toHaveURL(/registerBlocking=1/);
  await ui.browser.reload();
  await expect(register.getByRole("button", "Bloquants 1", { exact: true })).toHaveAttribute("aria-pressed", "true");
  await register.getByRole("button", "Tous", { exact: true }).click();
  await expect(register.getByTestId("register-entry")).toHaveCount(5);
  await register.getByRole("button", "Filtres du registre", { exact: true }).click();
  await register.getByRole("combobox", "Filtrer par type", { exact: true }).selectOption({ value: "assumption" });
  await expect(register.getByTestId("register-entry")).toHaveCount(2);
  await register.getByRole("button", "Réinitialiser", { exact: true }).click();
  await expect(register.getByTestId("register-entry")).toHaveCount(5);
  await register.getByRole("button", "Filtres du registre", { exact: true }).click();

  await register.getByRole("button", "Actions du registre", { exact: true }).press("Enter");
  const exportItem = ui.screen.getByRole("menuitem", "Exporter la revue", { exact: true });
  await expect(exportItem).toBeVisible();
  await ui.browser.evaluate(async () => {
    await Promise.all(document.getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => null)));
    return true;
  });
  const menuShot = await ui.app.screenshot("register-export-menu");
  const downloads = await ui.browser.waitForDownloads(() => exportItem.click(), { count: 2 });
  expect(downloads.map((download) => download.suggestedFilename.split(".").at(-1)).sort()).toEqual(["csv", "txt"]);
  const contents = await Promise.all(downloads.map(async (download) => readFile(await resolveDownload(download), "utf8")));
  for (const text of texts) expect(contents.join("\n")).toContain(text);

  // Legacy links have no view parameter: clearing their filters must keep the
  // register selected, including after a real server reload.
  await ui.app.open("/dashboard/affaires/" + f.projectId + "?registerStatus=open&registerSeverity=critical#register");
  await expect(critical).toBeVisible();
  await register.getByRole("button", "Tous", { exact: true }).click();
  await expect(ui.browser).toHaveURL(/view=register/);
  await expect(register.getByTestId("register-entry")).toHaveCount(5);
  await ui.browser.reload();
  await expect(register).toBeVisible();

  const assumption = register.getByTestId("register-entry").filter({ hasText: texts[3] });
  // The whole row opens its point, as its one control does.
  await assumption.getByText(texts[3], { exact: true }).click();
  await expect(assumption.getByRole("button", "Traiter " + texts[3], { exact: true })).toHaveAttribute("aria-expanded", "true");
  await assumption.getByRole("button", "Marquer comme traité Le point est considéré comme levé ou accepté.", { exact: true }).click();
  const dialog = ui.screen.getByRole("dialog", "Marquer ce point comme traité", { exact: true });
  // The dialog opens in its comment: the member types the reason at once.
  await expect(dialog.getByRole("textbox")).toBeFocused();
  await ui.browser.keyboard.type("Pièce et hypothèse vérifiées pendant la recette ARMY.");
  await dialog.getByRole("button", "Marquer comme traité", { exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(register.getByTestId("register-open-count")).toHaveText("4 points ouverts");
  const [status] = await querySql("SELECT status FROM public.affaire_register_entries WHERE id = '" + f.entries[3].id + "' AND tenant_id = '" + f.tenantId + "';");
  expect(status).toBe("validated");
  await ui.browser.reload();
  await expect(register.getByTestId("register-open-count")).toHaveText("4 points ouverts");
  await assumption.getByRole("button", "Traiter " + texts[3], { exact: true }).click();
  await assumption.getByRole("button", "Rouvrir le point Le point redevient actif dans le registre.", { exact: true }).click();
  const reopen = ui.screen.getByRole("dialog", "Rouvrir cette entrée", { exact: true });
  await reopen.getByRole("button", "Confirmer la réouverture", { exact: true }).click();
  await expect(reopen).toBeHidden();
  await expect(register.getByTestId("register-open-count")).toHaveText("5 points ouverts");

  await ui.app.open(path + "&registerFocus=" + f.entries[0].id);
  await expect(critical).toHaveAttribute("aria-expanded", "true");
  await ui.browser.reload();
  await expect(critical).toHaveAttribute("aria-expanded", "true");
  await critical.click();
  await register.getByRole("button", "Ajouter un point", { exact: true }).click();
  await expect(register.getByRole("heading", "Ajouter un point manuel", { exact: true })).toBeVisible();
  await register.getByRole("button", "Fermer", { exact: true }).click();
  await ui.browser.setViewport({ width: 390, height: 844 });
  await ui.app.open(path);
  await expect(critical).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => ui.browser.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const mobileShot = await ui.app.screenshot("register-compact-mobile");
  await critical.click();
  await expect(critical).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => ui.browser.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await ui.browser.setViewport({ width: 1550, height: 980 });
  const piece = register.getByTestId("register-entry").filter({hasText: texts[2]});
  await piece.getByRole("button", "Traiter " + texts[2], {exact:true}).click();
  await ui.app.screenshot("register-documents-1550");
  await piece.getByRole("button", /^Écarter ce point/).click();
  await piece.getByRole("button", /^Document non fourni/).click();
  const decision = ui.screen.getByRole("dialog", "Document non fourni", {exact:true});
  await decision.getByRole("button", "Écarter le point", {exact:true}).click();
  await expect(register.getByTestId("register-open-count")).toHaveText("4 points ouverts");
  await ui.browser.reload();
  await register.getByRole("button", "Clôturés", {exact:true}).click();
  await expect(register.getByTestId("register-entry")).toHaveCount(1);
  await expect(piece.getByText("Document non fourni", {exact:true}).first()).toBeVisible();
  const [reason] = await querySql("SELECT metadata->'documentDecision'->'choices'->0->>'reason' FROM public.affaire_register_entries WHERE id = '" + f.entries[2].id + "' AND tenant_id = '" + f.tenantId + "';");
  expect(reason).toBe("not_supplied");
  await recordEvidence(ui.army, "register-compact", { ...f, downloads: downloads.map((d) => d.path), screenshots: { desktopShot, menuShot, mobileShot }, persistedStatus: status, mobileOverflow: false });
});

armyTest("REG02 blocking register includes old client decisions and revalidations before pagination", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const f = await fixture(ui);
  const old = "2026-01-01T12:00:00.000Z";
  const extra: Entry[] = Array.from({ length: 12 }, (_, index) => ({
    id: randomUUID(), text: "Point non bloquant " + index, kind: "assumption", severity: "warning", status: "open", metadata: {},
    updated_at: new Date(Date.now() + index * 1000).toISOString(),
  }));
  extra.push(
    { id: randomUUID(), text: "Retour client critique ancien", kind: "assumption", severity: "critical", status: "clarify_with_client", metadata: {}, updated_at: old },
    { id: randomUUID(), text: "Pièce non critique attendue du client", kind: "missing_piece", severity: "warning", status: "clarify_with_client", metadata: {}, updated_at: old },
    { id: randomUUID(), text: "Revalidation ancienne non critique", kind: "assumption", severity: "warning", status: "open", updated_at: old,
      metadata: { revalidationRequest: { status: "required", requestedAt: old, requestedByUserId: f.userId, previousStatus: "validated", cause: "addendum_received", impactedStages: ["submission_readiness"] } } },
    { id: randomUUID(), text: "Critique déjà traité", kind: "assumption", severity: "critical", status: "validated", metadata: {}, updated_at: new Date().toISOString() },
  );
  await insertEntries(f, extra);
  await ui.app.open("/dashboard/affaires/" + f.projectId + "?view=register");
  const register = ui.screen.getByRole("region", "Points à traiter", { exact: true });
  await expect(register.getByRole("button", "Charger les points suivants", { exact: true })).toBeEnabled();
  await expect(register.getByRole("button", "Traiter Retour client critique ancien", { exact: true })).toHaveCount(0);
  await register.getByRole("button", "Bloquants 4", { exact: true }).click();
  await expect(register.getByTestId("register-entry")).toHaveCount(4);
  await expect(register.getByRole("button", "Traiter DPGF manquant", { exact: true })).toBeVisible();
  await expect(register.getByRole("button", "Traiter Retour client critique ancien", { exact: true })).toBeVisible();
  const waitingDocument = register.getByTestId("register-entry").filter({ hasText: "Pièce non critique attendue du client" });
  await expect(waitingDocument).toBeVisible();
  await expect(waitingDocument).toHaveAttribute("data-blocking", "true");
  await expect(register.getByRole("button", "Traiter Revalidation ancienne non critique", { exact: true })).toBeVisible();
  await expect(register.getByRole("button", "Traiter Critique déjà traité", { exact: true })).toHaveCount(0);
  await ui.browser.reload();
  await expect(register.getByTestId("register-entry")).toHaveCount(4);
  await expect(register.getByText("4 points bloquent la remise", { exact: true })).toBeVisible();
  await recordEvidence(ui.army, "register-blocking-pages", { projectId: f.projectId, oldBlockers: extra.slice(12, 15).map((entry) => entry.id), expectedBlockers: 4, excludesResolvedCritical: true });
});

armyTest("REG03 confirmed brief connects controls to the register once after reload", options, async ({ app, screen, browser, army }) => {
  const f = await fixture({ app, screen, browser, army });
  const root = "/dashboard/affaires/" + f.projectId;
  await querySql(`
    insert into public.affaire_briefs(tenant_id,project_id,status,summary,project_object,assumptions)
      values('${f.tenantId}','${f.projectId}','a_confirmer','Bâtiment fictif','Équipement','["Ancienne zone"]');
    update public.affaire_briefs set status='confirme',confirmed_at=now(),confirmed_by='${f.userId}',
      assumptions='["Vérifier les repères"]',vigilance_points='["Vérifier les repères"]'
      where project_id='${f.projectId}';
  `);
  await app.open(root + "?view=dossier#brief");
  const brief = screen.getByRole("region", "Brief affaire", { exact: true });
  await brief.getByRole("tab", /^Points à vérifier/).click();
  await brief.getByRole("link", "À traiter · Voir le point", { exact: true }).click();
  const register = screen.getByRole("region", "Points à traiter", { exact: true });
  await expect(register.getByTestId("register-open-count")).toHaveText("6 points ouverts");
  await expect(register.getByRole("button", "Traiter Vérifier les repères")).toHaveAttribute("aria-expanded", "true");
  await browser.reload();
  await expect(register.getByText("Contrôle technique", { exact: true }).first()).toBeVisible();
  await expect(register.getByTestId("register-entry").filter({ hasText: "Vérifier les repères" })).toHaveCount(1);
  await expect(register.getByRole("button", "Traiter Ancienne zone")).toHaveCount(0);
  const response = "Repères contrôlés sur la coupe fictive, page 2.";
  await register.getByRole("textbox", "Votre réponse").fill(response);
  await register.getByRole("button", "Enregistrer la réponse et traiter").click();
  await expect(register.getByTestId("register-open-count")).toHaveText("5 points ouverts");
  await app.open(root + "?view=dossier#brief");
  await brief.getByRole("tab", /^Points à vérifier/).click();
  await expect(brief.getByText("Réponse retenue · " + response, { exact: true })).toBeVisible();
  await brief.getByRole("link", "Traité · Voir le point", { exact: true }).click();
  await expect(register.getByText(response, { exact: true }).first()).toBeVisible();
  await app.open(root + "?view=register");
  const piece = register.getByTestId("register-entry").filter({hasText: texts[2]});
  await piece.getByRole("button", "Traiter " + texts[2], {exact:true}).click();
  const answer = "Prescriptions décrites dans le courrier fictif.";
  await piece.getByRole("textbox", "Votre réponse").fill(answer);
  await piece.getByRole("button", "Enregistrer la réponse et traiter").click();
  await expect(register.getByTestId("register-open-count")).toHaveText("4 points ouverts");
  await browser.reload();
  await register.getByRole("button", "Clôturés", {exact:true}).click();
  await expect(piece.getByText(answer, {exact:true}).first()).toBeVisible();
  await recordEvidence(army, "register-confirmed-brief", { projectId: f.projectId, open: 4, technical: 1 });
});

armyTest("REG04 a motivated decision enters one review and the user chooses the technical instruction", options, async ({ app, screen, browser, army }) => {
  const f = await fixture({ app, screen, browser, army });
  const root = "/dashboard/affaires/" + f.projectId;
  await app.open(root + "?view=register");
  const register = screen.getByRole("region", "Points à traiter", { exact: true });
  const row = register.getByTestId("register-entry").filter({ hasText: texts[3] });
  await row.getByText(texts[3], { exact: true }).click();
  await row.getByRole("button", "Marquer comme traité Le point est considéré comme levé ou accepté.", { exact: true }).click();
  const dialog = screen.getByRole("dialog", "Marquer ce point comme traité", { exact: true });
  const close = dialog.getByRole("button", "Marquer comme traité", { exact: true });
  await expect(close).toBeDisabled();
  await dialog.getByRole("textbox").fill("Seuls les réseaux du hall sont demandés.");
  await close.click();
  await expect(dialog).toBeHidden();
  // The dialog closes before the decision is saved: the count is read again once it is.
  await expect(register.getByTestId("register-open-count")).toHaveText("4 points ouverts");
  // Use the real reservation and locked publication with a fixed, fictional model response.
  // Never run an external analysis in a browser test.
  const upload = randomUUID();
  await querySql(`
    begin;
    select set_config('request.jwt.claim.sub','${f.userId}',true);
    insert into public.affaire_intake_uploads(id,project_id,created_by,status)
      values('${upload}','${f.projectId}','${f.userId}','deposited');
    insert into public.affaire_intake_documents(upload_id,file_name,upload_status,classification_status,classification_source,document_kind)
      values('${upload}','Atelier.pdf','uploaded','classified','manual','cctp');
    do $$
    declare press record; s jsonb; draft jsonb; lease uuid:=gen_random_uuid();
    begin
      select * into strict press from public.start_affaire_intake_analysis('${f.projectId}',false);
      if press.outcome<>'brief_only' then raise exception 'expected a brief only'; end if;
      perform public.claim_affaire_intake_analysis_launch(lease,press.launch_id);
      s:=public.read_affaire_intake_brief_inputs('${f.projectId}');
      if s#>'{register_decisions,0}' is null then raise exception 'expected the saved decision'; end if;
      draft:=jsonb_build_object('summary','Synthèse','project_object','Atelier','last_generated_at',now(),
        'generation_metadata',jsonb_build_object('input_revision',s->>'revision',
          'decision_review',jsonb_build_object('method','ai','items',jsonb_build_array(
            (s#>'{register_decisions,0}')||'{"target":"takeoff","effect":"Limiter les réseaux au hall.","conflict":null}'::jsonb))));
      perform public.publish_affaire_intake_brief(press.launch_id,lease,null,s->>'revision',null,draft,'[]');
      perform public.finish_affaire_intake_upload_attempt(press.launch_id,lease,'ready',now());
    end;
    $$;
    commit;
  `);
  await app.open(root + "?view=dossier#brief");
  const brief = screen.getByRole("region", "Brief affaire", { exact: true });
  await expect(brief.getByText(/Votre motif.*Seuls les réseaux/)).toBeVisible();
  await brief.getByRole("checkbox", "Ajouter à ma consigne de chiffrage").click();
  const proposed = brief.getByRole("textbox", /Consigne après validation/);
  await expect(proposed).toHaveValue("Limiter les réseaux au hall.");
  await proposed.fill("Limiter les réseaux au hall nord.");
  await brief.getByRole("button", "Appliquer ma sélection au brief").click();
  // The field already holds this text before the save: only the saved selection counts as retained.
  await expect(brief.getByRole("button", /1 proposition retenue/)).toBeVisible();
  await expect(brief.getByText("Limiter les réseaux au hall nord.", { exact:true })).toBeVisible();
  await browser.reload();
  await expect(brief.getByText("Limiter les réseaux au hall nord.", { exact:true })).toBeVisible();
  await brief.getByRole("button", /Ce que l’IA a compris/).click();
  await brief.getByRole("button", "Revoir ma sélection").click();
  await brief.getByRole("button", "Annuler la révision").click();
  await expect(brief.getByRole("button", "Revoir ma sélection")).toBeVisible();
  await recordEvidence(army, "register-decision-review", { projectId: f.projectId, reviewed: 1, simulatedModel: true });
});
