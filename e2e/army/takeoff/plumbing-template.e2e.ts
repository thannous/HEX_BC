import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import * as XLSX from "xlsx";

import { recordEvidence } from "../critical/fixtures";
import { signIn, waitForHydration } from "../critical/hydration-support";
import { EMPTY_V3, querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readCountAnswers } from "./count-marks-support";
import { openTemplateSelection, selectNamedTemplate, showTemplatePreview } from "./item-template-application-support";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";
import { closePosteDetails, fictionalSendPlanPdf, openPosteDetails, seedItemSendAffaire } from "./poste-send-support";

// A publication changes the template of its tenant for every later list: this journey owns its account and tenant,
// never the campaign's (the POSTE journeys read the shipped version there).
const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "takeoff-template"], timeout: 180_000 };

async function affaire(tenantId: string, userId: string, name: string) {
  const id = randomUUID();
  await querySql(`insert into public.estimate_projects (id, tenant_id, user_id, name)
    values ('${id}', '${tenantId}', '${userId}', '${name.replaceAll("'", "''")}');`);
  return id;
}

async function rows(sql: string) {
  const output = await querySql(`select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) from (${sql}) t;`);
  return JSON.parse(output.at(-1) ?? "[]") as Array<Record<string, unknown>>;
}

async function openList(ui: NativeUi, projectId: string) {
  await ui.app.open(`/dashboard/affaires/${projectId}/takeoff`);
  return ui.screen.getByRole("table", "Postes à mesurer", { exact: true });
}

describe("Gabarit de postes de l’entreprise", () => {
  test("GABARIT une correction publiée par l’administrateur sert la prochaine affaire et se propose à l’affaire existante", options, async ({ ui }) => {
    const { app, browser, screen, army } = ui;
    await app.open("/dashboard/affaires");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "GABARIT" });
    const existing = await affaire(owner.tenantId, owner.userId, `${army.runPrefix} affaire existante`);

    // The existing affaire keeps the list it recorded when the shipped template was still proposed to every affaire: only
    // such a list follows the template's corrections, one applied by a member stays put.
    const listUrl = `/api/affaires/${existing}/takeoff/item-list`;
    const { data: proposed } = await (await ui.request.get(listUrl)).json() as { data: { proposal: { digest: string } } };
    expect((await ui.request.post(`${listUrl}/revisions`, { data: { expected_revision: 0, proposal_digest: proposed.proposal.digest,
      intent_key: randomUUID(), continuities: [] } })).status()).toBe(200);
    let table = await openList(ui, existing);
    await expect(screen.getByText("Gabarit Plomberie · version 1 livrée avec l’application", { exact: true })).toBeVisible();
    await expect(screen.getByText("23 postes · révision 1", { exact: false })).toBeVisible();
    const lavabo = table.getByRole("row", /^Lavabo Plomberie/);
    const lavaboId = await lavabo.getAttribute("id");

    // The administrator corrects one line, sees what publishing changes, and publishes version 2.
    await app.open("/dashboard/admin/takeoff/item-template");
    await expect(screen.getByText("Version publiée : 1 (livrée avec l’application).", { exact: false })).toBeVisible();
    // A draft saved then discarded leaves nothing: the editor starts again from the published version, and the next
    // draft is saved without a reload, never refused as a stale one.
    const lavaboDetails = screen.getByRole("button", /^Discriminants et synonymes du poste lavabo : /);
    const synonyms = screen.getByRole("textbox", "Synonymes du poste lavabo", { exact: true });
    await lavaboDetails.click();
    await expect(synonyms).toHaveValue("Vasque, Lave-mains");
    await synonyms.fill("Évier provisoire, Vasque provisoire");
    await screen.getByRole("textbox", "Désignation du poste lavabo", { exact: true }).fill("Lavabo provisoire");
    await screen.getByRole("button", "Enregistrer le brouillon", { exact: true }).click();
    await expect(screen.getByText("Brouillon enregistré (révision 1).", { exact: false })).toBeVisible();
    await screen.getByRole("button", "Abandonner le brouillon", { exact: true }).click();
    await expect(screen.getByText("Aucun brouillon enregistré.", { exact: false })).toBeVisible();
    if (!(await synonyms.isVisible())) await lavaboDetails.click();
    await expect(synonyms).toHaveValue("Vasque, Lave-mains");
    await expect(screen.getByRole("textbox", "Désignation du poste lavabo", { exact: true })).toHaveValue("Lavabo");
    expect(await rows(`select revision from public.takeoff_item_template_drafts where tenant_id = '${owner.tenantId}'`)).toEqual([]);
    await screen.getByRole("textbox", "Désignation du poste lavabo", { exact: true }).fill("Lavabo sur colonne");
    await expect(screen.getByText("Modifié : Lavabo → Lavabo sur colonne", { exact: true })).toBeVisible();
    // A second line changes its unit only, from metres to units.
    await screen.getByRole("textbox", "Unité du poste eu-pvc-40", { exact: true }).fill("u");
    await expect(screen.getByRole("button", "Publier la version 2", { exact: true })).toBeDisabled();
    await screen.getByRole("button", "Enregistrer le brouillon", { exact: true }).click();
    await expect(screen.getByText("Brouillon enregistré (révision 1).", { exact: false })).toBeVisible();
    expect(await rows(`select revision, definition::text like '%Lavabo sur colonne%' as corrected
      from public.takeoff_item_template_drafts where tenant_id = '${owner.tenantId}'`)).toEqual([{ revision: 1, corrected: true }]);
    await screen.getByRole("button", "Publier la version 2", { exact: true }).click();
    await expect(screen.getByText("Version publiée : 2.", { exact: false })).toBeVisible();
    expect(await rows(`select version, based_on_version, line_count from public.takeoff_item_template_versions
      where tenant_id = '${owner.tenantId}'`)).toEqual([{ version: 2, based_on_version: 1, line_count: 23 }]);

    // The next affaire is offered version 2.
    const next = await affaire(owner.tenantId, owner.userId, `${army.runPrefix} prochaine affaire`);
    await openList(ui, next);
    await expect(screen.getByText("Gabarit Plomberie · version 2 publiée le", { exact: false })).toBeVisible();
    await waitForHydration(browser);
    await selectNamedTemplate(await openTemplateSelection(screen), "Entreprise", "Plomberie");
    const preview = await showTemplatePreview(screen);
    await expect(preview.getByText("Lavabo sur colonne", { exact: true })).toBeVisible();
    await expect(preview.getByText("Lavabo", { exact: true })).toHaveCount(0);

    // The existing affaire keeps revision 1 until its operator accepts the proposed one; the item keeps its identity.
    table = await openList(ui, existing);
    await expect(screen.getByText("23 postes · révision 1", { exact: false })).toBeVisible();
    await expect(table.getByRole("rowheader", "Lavabo", { exact: true })).toBeVisible();
    const proposal = screen.getByRole("region", "Révision proposée", { exact: true });
    await expect(proposal).toContainText("Révision proposée : 0 ajouté, 0 retiré, 2 modifiés");
    await expect(proposal.getByText("Modifié : Lavabo → Lavabo sur colonne", { exact: true })).toBeVisible();
    // A change of unit alone is told before it is accepted, its value before and after.
    await expect(proposal.getByText("Modifié : Évacuation eaux usées PVC Ø 40 mm", { exact: true })).toBeVisible();
    await expect(proposal.getByText("Unité : m → u", { exact: true })).toBeVisible();
    // The server records the acceptance but its answer never arrives: the form is released with a French message and
    // the choice kept; the next click sends the same gesture, answered by its receipt (never a second revision).
    const revisionsRoute = `**/api/affaires/${existing}/takeoff/item-list/revisions`;
    await browser.route(revisionsRoute, async (route) => {
      await route.fetch();
      await route.abort();
    });
    await proposal.getByRole("button", "Accepter la révision proposée", { exact: true }).click();
    await expect(proposal.getByText("La réponse du serveur n’est pas arrivée. Vérifiez votre connexion puis réessayez : la "
      + "révision ne sera pas enregistrée deux fois.", { exact: true })).toBeVisible();
    await expect(proposal.getByRole("button", "Accepter la révision proposée", { exact: true })).toBeEnabled();
    await browser.unroute(revisionsRoute);
    expect(await rows(`select revision from public.takeoff_list_revisions where project_id = '${existing}' order by revision`))
      .toEqual([{ revision: 1 }, { revision: 2 }]);
    await proposal.getByRole("button", "Accepter la révision proposée", { exact: true }).click();
    await expect(screen.getByText("23 postes · révision 2", { exact: false })).toBeVisible();
    const corrected = table.getByRole("row", /^Lavabo sur colonne Plomberie/);
    expect(await corrected.getAttribute("id")).toBe(lavaboId);
    expect(await rows(`select r.revision, r.cause, r.item_count from public.takeoff_list_revisions r
      where r.project_id = '${existing}' order by r.revision`)).toEqual([
      { revision: 1, cause: "initial", item_count: 23 }, { revision: 2, cause: "proposal", item_count: 23 },
    ]);
    expect(await rows(`select id from public.takeoff_list_revisions where project_id = '${next}'`)).toEqual([]);
    expect(await rows(`select id from public.estimate_versions where project_id in ('${existing}', '${next}')`)).toEqual([]);

    // Retired, `lavabo` is never given again: « Lavabo » added to another family gets an identifier of its own.
    await app.open("/dashboard/admin/takeoff/item-template");
    await screen.getByRole("button", "Retirer le poste lavabo", { exact: true }).click();
    await screen.getByRole("textbox", "Nouveau poste de Robinetterie", { exact: true }).fill("Lavabo");
    await screen.getByRole("button", "Ajouter à Robinetterie", { exact: true }).click();
    await expect(screen.getByRole("textbox", "Désignation du poste lavabo", { exact: true })).toHaveCount(0);
    await screen.getByRole("textbox", "Désignation du poste lavabo-2", { exact: true }).fill("Lavabo sur colonne");
    await screen.getByRole("textbox", "Unité du poste lavabo-2", { exact: true }).fill("u");
    await screen.getByRole("textbox", "Base de mesure du poste lavabo-2", { exact: true }).fill("Comptage des éléments distincts");
    await screen.getByRole("button", "Enregistrer le brouillon", { exact: true }).click();
    await expect(screen.getByText("Brouillon enregistré (révision 1).", { exact: false })).toBeVisible();

    // Another tab discards this draft and saves its own: « Publier » in this one is refused, nothing is published.
    const [draft] = await rows(`select token, definition from public.takeoff_item_template_drafts
      where tenant_id = '${owner.tenantId}' and template_key = 'plomberie'`);
    const base = "/api/takeoff/item-templates/plomberie/draft";
    expect((await ui.request.delete(base, { data: { expected_token: draft.token } })).status()).toBe(200);
    expect((await ui.request.put(base, { data: { expected_token: null, base_version: 2, definition: draft.definition } }))
      .status()).toBe(200);
    await screen.getByRole("button", "Publier la version 3", { exact: true }).click();
    await expect(screen.getByText("Le gabarit a changé depuis votre lecture : rechargez la page avant d’enregistrer.",
      { exact: true })).toBeVisible();
    expect(await rows(`select max(version) as version from public.takeoff_item_template_versions
      where tenant_id = '${owner.tenantId}'`)).toEqual([{ version: 2 }]);
    await browser.reload();
    await screen.getByRole("button", "Publier la version 3", { exact: true }).click();
    await expect(screen.getByText("Version publiée : 3.", { exact: false })).toBeVisible();

    // The affaire is asked whether the new line is the item it had, with what tells the two apart, never told.
    table = await openList(ui, existing);
    const pairing = "« Lavabo sur colonne » (Plomberie / Appareils sanitaires · Gabarit, version 2) devient « Lavabo sur "
      + "colonne » (Plomberie / Robinetterie · Gabarit, version 3)";
    await expect(screen.getByRole("checkbox", pairing, { exact: true })).not.toBeChecked();
    const listed = await ui.request.get(`/api/affaires/${existing}/takeoff/item-list`);
    const { proposal: offered } = (await listed.json() as { data: { proposal: {
      digest: string; continuities: Array<{ previousItemId: string; nextItemId: string }> } } }).data;
    expect(offered.continuities).toEqual([{ previousItemId: lavaboId!.replace(/^poste-/, ""), nextItemId: expect.any(String),
      ambiguous: false }]);
    const pair = { previous_item_id: offered.continuities[0].previousItemId, next_item_id: offered.continuities[0].nextItemId };
    const acceptance = randomUUID();
    const accept = (continuities: unknown[]) => ui.request.post(`/api/affaires/${existing}/takeoff/item-list/revisions`, {
      data: { expected_revision: 2, proposal_digest: offered.digest, intent_key: acceptance, continuities },
      failOnStatusCode: false });
    const accepted = await accept([pair]);
    expect(accepted.status()).toBe(200);
    // The same key with another selection is another gesture: refused, never the first one's receipt.
    const otherSelection = await accept([]);
    expect(otherSelection.status()).toBe(409);
    expect((await otherSelection.json() as { error: { code: string } }).error.code).toBe("TAKEOFF_ITEM_LIST_INTENT_CONFLICT");
    const replayed = await accept([pair]);
    expect((await replayed.json() as { data: unknown }).data)
      .toEqual({ ...(await accepted.json() as { data: object }).data, replayed: true });
    table = await openList(ui, existing);
    await expect(screen.getByText("23 postes · révision 3", { exact: false })).toBeVisible();
    expect(await table.getByRole("row", /^Lavabo sur colonne Plomberie \/ Robinetterie/).getAttribute("id")).toBe(lavaboId);

    // A member who is not an administrator neither opens the form nor reads the draft through the API.
    await querySql(`update public.tenant_memberships set role = 'engineer'
      where user_id = '${owner.userId}' and tenant_id = '${owner.tenantId}';`);
    try {
      const refused = await ui.request.get("/api/takeoff/item-templates/plomberie");
      expect(refused.status()).toBe(403);
      await app.open("/dashboard/admin/takeoff/item-template");
      await expect.poll(async () => new URL(await browser.url()).pathname).toBe("/dashboard/profile");
    } finally {
      await querySql(`update public.tenant_memberships set role = 'admin'
        where user_id = '${owner.userId}' and tenant_id = '${owner.tenantId}';`);
    }
    await recordEvidence(army, "GABARIT", { tenantId: owner.tenantId, existing, next, lavaboId });
  });

  test("AJOUT un poste s’ajoute à la main avant, pendant et après une analyse, puis après un premier envoi", options, async ({ ui }) => {
    const { app, browser, screen, army } = ui;
    await app.open("/dashboard/affaires");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "AJOUT" });
    const projectId = await affaire(owner.tenantId, owner.userId, `${army.runPrefix} ajouts`);
    const add = async (label: string, recorded: string) => {
      await app.open(`/dashboard/affaires/${projectId}/takeoff?postes=liste`);
      await screen.getByText("Ajouter un poste", { exact: true }).click();
      const form = screen.getByRole("form", "Ajouter un poste", { exact: true });
      await form.getByRole("textbox", "Désignation", { exact: true }).fill(label);
      await form.getByRole("textbox", "Unité (vide : à préciser)", { exact: true }).fill("u");
      await form.getByRole("button", "Ajouter le poste", { exact: true }).click();
      await expect(screen.getByText(recorded, { exact: false })).toBeVisible();
    };

    // Before any analysis: the first list is recorded with the item. The server records its first click but the answer
    // never arrives: the form is released with a French message and what was typed stays; the next click sends the same
    // gesture, answered by its receipt (the item is added once).
    await app.open(`/dashboard/affaires/${projectId}/takeoff?postes=liste`);
    await screen.getByText("Ajouter un poste", { exact: true }).click();
    const form = screen.getByRole("form", "Ajouter un poste", { exact: true });
    await form.getByRole("textbox", "Désignation", { exact: true }).fill("Robinet de puisage");
    await form.getByRole("textbox", "Unité (vide : à préciser)", { exact: true }).fill("u");
    const additions = `**/api/affaires/${projectId}/takeoff/item-list/items`;
    await browser.route(additions, async (route) => {
      await route.fetch();
      await route.abort();
    });
    await form.getByRole("button", "Ajouter le poste", { exact: true }).click();
    await expect(form.getByText("La réponse du serveur n’est pas arrivée. Vérifiez votre connexion puis réessayez : le poste ne "
      + "sera pas ajouté deux fois.", { exact: true })).toBeVisible();
    await expect(form.getByRole("button", "Ajouter le poste", { exact: true })).toBeEnabled();
    await expect(form.getByRole("textbox", "Désignation", { exact: true })).toHaveValue("Robinet de puisage");
    await browser.unroute(additions);
    expect(await rows(`select revision from public.takeoff_list_revisions where project_id = '${projectId}' order by revision`))
      .toEqual([{ revision: 1 }, { revision: 2 }]);
    await form.getByRole("button", "Ajouter le poste", { exact: true }).click();
    await expect(screen.getByText("24 postes · révision 2", { exact: false })).toBeVisible();
    // During an analysis: a job of the affaire's estimate is running (fixture rows, no worker, no model).
    const versionId = randomUUID();
    const jobId = randomUUID();
    await querySql(`insert into public.estimate_versions (id, project_id, version_number, ${EMPTY_V3.columns}) values ('${versionId}', '${projectId}', 1, ${EMPTY_V3.values});
      insert into public.takeoff_jobs (id, estimate_version_id, tenant_id, created_by, level, status, source_file_name)
      values ('${jobId}', '${versionId}', '${owner.tenantId}', '${owner.userId}', 'B', 'processing', 'plan-fictif-AJOUT.pdf');`);
    await add("Clapet anti-retour", "25 postes · révision 3");
    // After it: the job completed.
    await querySql(`update public.takeoff_jobs set status = 'completed', completed_at = now() where id = '${jobId}';`);
    await add("Purgeur automatique", "26 postes · révision 4");
    // After a first send: the job's send receipt exists (written as a fixture, without the send's own checks).
    const digest = "0".repeat(64);
    await querySql(`set session_replication_role = replica;
      insert into public.takeoff_send_receipts (tenant_id, project_id, job_id, request_id, format_version, actor_id,
        payload_hash, preview_fingerprint, destination, target_version_id, write_plan, result)
      values ('${owner.tenantId}', '${projectId}', '${jobId}', '${randomUUID()}', 1, '${owner.userId}', '${digest}',
        '${digest}', '{}', '${versionId}', '{}', '{}');`);
    await add("Disconnecteur", "27 postes · révision 5");

    expect(await rows(`select revision, cause, item_count from public.takeoff_list_revisions
      where project_id = '${projectId}' order by revision`)).toEqual([
      { revision: 1, cause: "initial", item_count: 23 }, { revision: 2, cause: "item_added", item_count: 24 },
      { revision: 3, cause: "item_added", item_count: 25 }, { revision: 4, cause: "item_added", item_count: 26 },
      { revision: 5, cause: "item_added", item_count: 27 },
    ]);
    // Each item is the member's, without quantity, filed under « Postes ajoutés ».
    expect(await rows(`select e.label, e.reference_quantity, e.origin ->> 'addedBy' as added_by, e.sections -> 0 ->> 'title' as section
      from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
      where r.project_id = '${projectId}' and r.revision = 5 and e.origin ->> 'kind' = 'manual' order by e.position`)).toEqual(
      ["Robinet de puisage", "Clapet anti-retour", "Purgeur automatique", "Disconnecteur"].map((label) =>
        ({ label, reference_quantity: null, added_by: owner.userId, section: "Postes ajoutés" })));
    // The job and its receipt are as they were, and no launch was requested.
    expect(await rows(`select j.status, (select count(*)::int from public.takeoff_send_receipts r where r.job_id = j.id) as receipts
      from public.takeoff_jobs j where j.id = '${jobId}'`)).toEqual([{ status: "completed", receipts: 1 }]);
    expect(await rows(`select count(*)::int as launches from public.takeoff_launch_requests where project_id = '${projectId}'`))
      .toEqual([{ launches: 0 }]);
    await recordEvidence(army, "AJOUT", { tenantId: owner.tenantId, projectId, jobId, versionId });
  });
});

const personalTemplatesPath = "/dashboard/takeoff/gabarits";
const companyTemplatePath = "/dashboard/admin/takeoff/item-template";
const personalTemplatesUrl = /\/dashboard\/takeoff\/gabarits$/;
const exact = { exact: true } as const;

async function signUpTemplateMember(ui: NativeUi, tenantId: string, role: "director" | "engineer", tag: string) {
  const account = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, {
    tag, password: process.env.E2E_LOGIN_PASSWORD!,
  });
  await querySql(`begin;
    update public.tenant_memberships set is_default = false where user_id = '${account.userId}';
    insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
    values ('${tenantId}', '${account.userId}', '${role}', true);
    commit;`);
  return account;
}

async function switchTemplateMember(ui: NativeUi, email: string) {
  await ui.screen.getByRole("button", "Se déconnecter", exact).click();
  await expect(ui.browser).toHaveURL(/\/login(?:[?#].*)?$/);
  await signIn(ui, ui.app.baseUrl!, email);
}

async function openPersonalTemplates(ui: NativeUi) {
  await ui.app.open(personalTemplatesPath);
  await expect(ui.screen.getByRole("heading", "Gabarits de postes", exact)).toBeVisible();
}

function personalTemplateLink(ui: NativeUi, title: string) {
  return ui.screen.getByRole("link", title, exact);
}

async function savePersonalTemplate(ui: NativeUi, title: string) {
  await ui.screen.getByRole("textbox", "Nom du gabarit", exact).fill(title);
  await ui.screen.getByRole("button", "Enregistrer mon gabarit", exact).click();
  await expect(ui.browser).toHaveURL(personalTemplatesUrl);
  await expect(personalTemplateLink(ui, title)).toBeVisible();
}

async function createSinglePostTemplate(ui: NativeUi, title: string, designation: string, unit: string) {
  const { screen } = ui;
  await openPersonalTemplates(ui);
  await screen.getByRole("link", "Créer un gabarit", exact).click();
  await screen.getByRole("textbox", "Nouveau poste de Postes", exact).fill(designation);
  await screen.getByRole("button", "Ajouter à Postes", exact).click();
  await screen.getByRole("textbox", /^Unité du poste /).fill(unit);
  await savePersonalTemplate(ui, title);
}

async function switchFixtureTenant(userId: string, tenantId: string) {
  // The fixture changes the default membership of the same authenticated user.
  await querySql(`begin;
    update public.tenant_memberships set is_default = false where user_id = '${userId}';
    update public.tenant_memberships set is_default = true where user_id = '${userId}' and tenant_id = '${tenantId}';
    commit;`);
}

async function openTemplateDossier(ui: NativeUi, projectId: string) {
  await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff&postes=liste`);
  return ui.screen.getByRole("table", "Postes à mesurer", exact);
}

describe("Gabarits personnels de postes", () => {
  test("TI741-01 un directeur crée son gabarit et copie le repli, puis les retrouve sur écran étroit", options, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    await app.open("/dashboard/affaires");
    const company = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "T741V1A" });
    await signUpTemplateMember(ui, company.tenantId, "director", "T741V1D");

    await app.open("/dashboard/profile");
    await screen.getByRole("link", "Mes gabarits de postes", exact).click();
    await expect(browser).toHaveURL(personalTemplatesUrl);
    await waitForHydration(browser);
    await expect(screen.getByRole("link", "Gérer la publication", exact)).toHaveCount(0);

    const created = "Robinetterie de précision";
    await screen.getByRole("link", "Créer un gabarit", exact).click();
    await expect(screen.getByRole("heading", "Nouveau gabarit personnel", exact)).toBeVisible();
    // One designation field per template line: it counts the lines of the table.
    const designation = screen.getByRole("textbox", /^Désignation du poste /);
    await expect(designation).toHaveCount(0);
    await screen.getByRole("textbox", "Nouveau poste de Postes", exact).fill("Brise-jet");
    await screen.getByRole("button", "Ajouter à Postes", exact).click();
    const unit = screen.getByRole("textbox", /^Unité du poste /);
    await unit.fill("u");
    await savePersonalTemplate(ui, created);

    const copied = "Plomberie de l’atelier";
    await screen.getByRole("link", "Dupliquer le gabarit d’entreprise", exact).click();
    await expect(screen.getByRole("textbox", "Désignation du poste lavabo", exact)).toHaveValue("Lavabo");
    await savePersonalTemplate(ui, copied);

    await browser.setViewport({ width: 1440, height: 900 });
    await openPersonalTemplates(ui);
    await expect(personalTemplateLink(ui, copied)).toBeVisible();
    await expect(personalTemplateLink(ui, created)).toBeVisible();
    const desktop = await app.screenshot("ti741-gabarits-gestion-1440");
    await personalTemplateLink(ui, copied).click();
    await expect(designation).toHaveCount(23);
    await expect(screen.getByRole("textbox", "Désignation du poste lavabo", exact)).toHaveValue("Lavabo");
    await screen.getByRole("link", "Retour aux gabarits", exact).click();

    await browser.setViewport({ width: 390, height: 844 });
    await expect(personalTemplateLink(ui, copied)).toBeVisible();
    await expect(personalTemplateLink(ui, created)).toBeVisible();
    // On a phone the list does not scroll sideways.
    expect(await browser.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const phone = await app.screenshot("ti741-gabarits-gestion-390");
    await personalTemplateLink(ui, created).click();
    await expect(designation).toHaveValue("Brise-jet");
    await expect(unit).toHaveValue("u");
    await designation.fill("Brise-jet orientable");
    await savePersonalTemplate(ui, created);
    await openPersonalTemplates(ui);
    await expect(personalTemplateLink(ui, copied)).toBeVisible();
    await personalTemplateLink(ui, created).click();
    await expect(designation).toHaveValue("Brise-jet orientable");
    await recordEvidence(army, "TI741-01", { copied, created, editedLine: "Brise-jet orientable", screenshots: [desktop, phone] });
  });

  test("TI741-02 un ingénieur copie la publication, seul retrouve sa copie et fige ses postes dans une affaire", options, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    await app.open("/dashboard/affaires");
    const admin = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, {
      tag: "T741V2A", password: process.env.E2E_LOGIN_PASSWORD!,
    });
    const companyDesignation = "Lavabo suspendu collectif";
    await app.open(companyTemplatePath);
    await screen.getByRole("textbox", "Désignation du poste lavabo", exact).fill(companyDesignation);
    await screen.getByRole("button", "Enregistrer le brouillon", exact).click();
    await screen.getByRole("button", "Publier la version 2", exact).click();
    await expect(screen.getByText("Version publiée : 2.", { exact: false })).toBeVisible();

    const author = await signUpTemplateMember(ui, admin.tenantId, "engineer", "T741V2E");
    const projectId = await affaire(admin.tenantId, author.userId, `${army.runPrefix} affaire gabarit personnel`);
    await openPersonalTemplates(ui);
    const title = "Sanitaires du petit atelier";
    const designation = "Lavabo à double vasque";
    await screen.getByRole("link", "Dupliquer le gabarit d’entreprise", exact).click();
    const lavabo = screen.getByRole("textbox", "Désignation du poste lavabo", exact);
    await expect(lavabo).toHaveValue(companyDesignation);
    await lavabo.fill(designation);
    await screen.getByRole("textbox", "Unité du poste lavabo", exact).fill("m");
    await savePersonalTemplate(ui, title);

    let table = await openTemplateDossier(ui, projectId);
    const picker = await openTemplateSelection(screen);
    const company = await selectNamedTemplate(picker, "Entreprise", "Plomberie");
    await expect(company).toContainText("Version 2");
    await selectNamedTemplate(picker, "Mes gabarits", title);
    const preview = await showTemplatePreview(screen);
    await expect(preview).toContainText("23 postes à ajouter · 0 poste de l’affaire à conserver");
    const sanitary = preview.getByRole("region", "Appareils sanitaires", exact);
    const bathroom = sanitary.getByRole("listitem").filter({ hasText: designation });
    await expect(bathroom.getByText("m", exact)).toBeVisible();
    await expect(bathroom.getByText("À ajouter", exact)).toBeVisible();
    await preview.getByRole("button", "Annuler", exact).click();
    await expect(preview).toHaveCount(0);
    expect(await rows(`select revision from public.takeoff_list_revisions where project_id = '${projectId}'`)).toEqual([]);

    await selectNamedTemplate(await openTemplateSelection(screen), "Mes gabarits", title);
    await showTemplatePreview(screen);
    await preview.getByRole("button", "Confirmer l’application", exact).click();
    const origin = screen.getByText(`Gabarit personnel appliqué · ${title} · version 1.`, exact);
    const applied = async () => {
      await expect(origin).toBeVisible();
      await expect(screen.getByText("23 postes · révision 1", { exact: false })).toBeVisible();
      await expect(table.getByRole("rowheader", designation, exact)).toBeVisible();
      await expect(table.getByRole("rowheader", companyDesignation, exact)).toHaveCount(0);
    };
    await applied();
    const screenshot = await app.screenshot("ti741-affaire-gabarit-personnel-applique");

    const savedTitle = "Sanitaires révisés de l’atelier";
    const revisedDesignation = "Lavabo double suspendu";
    await openTemplateSelection(screen);
    await picker.getByRole("tab", "Mes gabarits", exact).click();
    await picker.getByRole("link", "Mes gabarits de postes", exact).click();
    await personalTemplateLink(ui, title).click();
    await expect(lavabo).toHaveValue(designation);
    await lavabo.fill(revisedDesignation);
    await screen.getByRole("textbox", "Unité du poste lavabo", exact).fill("u");
    await savePersonalTemplate(ui, savedTitle);
    table = await openTemplateDossier(ui, projectId);
    await applied();
    await expect(table.getByRole("rowheader", revisedDesignation, exact)).toHaveCount(0);

    const otherTitle = "Accessoires de secours";
    await openPersonalTemplates(ui);
    await screen.getByRole("link", "Dupliquer le gabarit d’entreprise", exact).click();
    await savePersonalTemplate(ui, otherTitle);

    const colleague = await signUpTemplateMember(ui, admin.tenantId, "engineer", "T741V2C");
    const colleagueProject = await affaire(admin.tenantId, colleague.userId, `${army.runPrefix} affaire d’un collègue`);
    await openPersonalTemplates(ui);
    await expect(personalTemplateLink(ui, savedTitle)).toHaveCount(0);
    const withoutMyChoice = async (project: string) => {
      await openTemplateDossier(ui, project);
      const otherPicker = await openTemplateSelection(screen);
      await otherPicker.getByRole("tab", "Mes gabarits", exact).click();
      await expect(otherPicker.getByText("Vous n’avez pas encore de gabarit personnel.", exact)).toBeVisible();
      await expect(otherPicker.getByRole("button", savedTitle, exact)).toHaveCount(0);
      await expect(otherPicker.getByRole("button", otherTitle, exact)).toHaveCount(0);
      return otherPicker;
    };
    const colleaguePicker = await withoutMyChoice(colleagueProject);
    await expect(await selectNamedTemplate(colleaguePicker, "Entreprise", "Plomberie")).toContainText("Version 2");
    await colleaguePicker.getByRole("button", "Annuler", exact).click();

    await switchTemplateMember(ui, admin.email);
    await openPersonalTemplates(ui);
    await expect(personalTemplateLink(ui, savedTitle)).toHaveCount(0);
    await screen.getByRole("link", "Gérer la publication", exact).click();
    await expect(screen.getByText("Version publiée : 2.", { exact: false })).toBeVisible();
    await expect(lavabo).toHaveValue(companyDesignation);
    const adminPicker = await withoutMyChoice(projectId);
    await adminPicker.getByRole("button", "Annuler", exact).click();

    await switchTemplateMember(ui, author.email);
    const otherCompanyProject = await affaire(author.tenantId, author.userId, `${army.runPrefix} affaire de la seconde entreprise`);
    await switchFixtureTenant(author.userId, author.tenantId);
    await openPersonalTemplates(ui);
    await expect(personalTemplateLink(ui, savedTitle)).toHaveCount(0);
    const otherCompanyPicker = await withoutMyChoice(otherCompanyProject);
    await expect(await selectNamedTemplate(otherCompanyPicker, "Entreprise", "Plomberie")).toContainText("Version 1");
    await showTemplatePreview(screen);
    await expect(preview.getByText("Lavabo", exact)).toBeVisible();
    await expect(preview.getByText(companyDesignation, exact)).toHaveCount(0);
    await preview.getByRole("button", "Annuler", exact).click();

    await switchFixtureTenant(author.userId, admin.tenantId);
    await openPersonalTemplates(ui);
    await personalTemplateLink(ui, savedTitle).click();
    await expect(lavabo).toHaveValue(revisedDesignation);
    await screen.getByRole("button", "Supprimer mon gabarit", exact).click();
    await screen.getByRole("button", "Confirmer la suppression", exact).click();
    await expect(browser).toHaveURL(personalTemplatesUrl);

    await openPersonalTemplates(ui);
    await expect(personalTemplateLink(ui, savedTitle)).toHaveCount(0);
    await expect(personalTemplateLink(ui, otherTitle)).toBeVisible();

    // Several templates go at once from the list: the remaining copy, then every template through « Tout sélectionner ».
    const spareTitle = "Raccords de chantier";
    await createSinglePostTemplate(ui, spareTitle, "Raccord union", "u");
    await waitForHydration(browser);
    const deleteSelection = screen.getByRole("button", /^Supprimer la sélection/);
    await expect(deleteSelection).toBeDisabled();
    await screen.getByRole("checkbox", `Sélectionner « ${otherTitle} »`, exact).check();
    await expect(screen.getByRole("button", "Supprimer la sélection (1)", exact)).toBeEnabled();
    await screen.getByRole("checkbox", "Tout sélectionner", exact).check();
    await screen.getByRole("button", "Supprimer la sélection (2)", exact).click();
    const bulkConfirmation = screen.getByRole("region", "Confirmer la suppression des gabarits", exact);
    await expect(bulkConfirmation.getByText("Supprimer tous vos gabarits personnels (2) ?", exact)).toBeVisible();
    await bulkConfirmation.getByRole("button", "Confirmer la suppression", exact).click();
    await expect(screen.getByRole("status").filter({ hasText: "2 gabarits supprimés." })).toBeVisible();
    await expect(personalTemplateLink(ui, otherTitle)).toHaveCount(0);
    await expect(personalTemplateLink(ui, spareTitle)).toHaveCount(0);
    await expect(screen.getByText("Vous n’avez pas encore de gabarit personnel.", exact)).toBeVisible();
    expect(await rows(`select id from public.takeoff_personal_item_templates
      where tenant_id = '${admin.tenantId}' and owner_id = '${author.userId}'`)).toEqual([]);
    table = await openTemplateDossier(ui, projectId);
    await applied();
    const stored = await rows(`select r.revision, r.item_count, r.sources, e.label, e.expected_unit
      from public.takeoff_list_revisions r
      join public.takeoff_list_revision_entries e on e.revision_id = r.id
      where r.project_id = '${projectId}' and e.label = '${designation}'`);
    expect(stored).toEqual([{ revision: 1, item_count: 23, label: designation, expected_unit: "m", sources: {
      kind: "template", templateScope: "personal", title, version: 1, fallback: true,
    } }]);
    expect(await rows(`select id from public.estimate_versions where project_id = '${projectId}'`)).toEqual([]);
    await recordEvidence(army, "TI741-02", { projectId, colleagueProject, otherCompanyProject, stored, screenshot });
  });


  test("TI741-03 applique un gabarit après un métré et conserve la lecture, la correction et sa preuve", options, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "T741MES" });
    const label = "Lavabo";
    const planName = "TI741-niveau-a.pdf";
    const { projectId, items, plans } = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix} affaire déjà mesurée`, labels: [label], shippedTemplateEntries: true,
      plans: [{ name: planName, pdf: await fictionalSendPlanPdf(planName), measures: { [label]: { quantity: 3, page: 2 } } }],
    });
    const itemId = items[label];
    const plan = plans[0];
    const entries = () => rows(`select e.item_id, e.label, e.expected_unit, e.reference_quantity, e.origin
      from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
      where r.project_id = '${projectId}' and r.revision = (select max(revision) from public.takeoff_list_revisions
        where project_id = '${projectId}') order by e.label`);
    const observations = () => rows(`select a.item_id, a.job_id, a.quantity as observed, o.id as proof_id, o.page, o.evidence
      from public.takeoff_item_answers a join public.takeoff_item_answer_observations o on o.answer_id = a.id
      where a.project_id = '${projectId}' order by o.id`);
    const corrections = () => rows(`select d.answer_id, d.item_id, d.kind, d.quantity_source, d.command_id, d.marks_revision,
      private.takeoff_verified_count(d.answer_id) as verified,
      (select jsonb_agg(jsonb_build_object('id', m.id, 'x', m.x, 'y', m.y) order by m.x)
        from public.takeoff_count_marks m where m.project_id = d.project_id) as points
      from public.takeoff_item_answer_decisions d where d.project_id = '${projectId}' order by d.answer_id`);
    const detail = screen.getByTestId("poste-detail");
    const evidence = screen.getByRole("complementary", "Preuve et décisions du poste", exact);
    const openProof = async () => {
      await app.open(`/dashboard/affaires/${projectId}/takeoff?postePlan=${plan.fileId}`);
      await screen.getByRole("link", `Détail de « ${label} » sur le plan`, exact).click();
      await expect(screen.getByRole("img", `${planName}, page 2`, exact)).toBeVisible({ timeout: 30_000 });
      // A narrow workspace folds the « Poste sélectionné » panel into a sheet: it is opened when folded.
      const posteToggle = detail.getByRole("button", "Poste sélectionné", exact);
      if (await posteToggle.getAttribute("aria-expanded") === "false") await posteToggle.click();
      await expect(evidence.getByRole("heading", label, exact)).toBeVisible();
      // What is known of the bytes shown is under « Source », in « Détails du poste » (ⓘ in the window's heading).
      const summary = await openPosteDetails(browser, "Résumé");
      await expect(summary.getByText("Octets lus par cette analyse, servis et vérifiés (empreinte conforme).",
        { exact: false })).toBeVisible();
      await closePosteDetails(browser);
    };
    await openProof();
    // The proof of the measure sits in the same bubble, its « Preuve » tab.
    await expect(await openPosteDetails(browser, "Preuve")).toContainText("Mesuré · 3 u");
    await closePosteDetails(browser);

    const answerId = (await readCountAnswers(projectId))[itemId];
    expect(answerId).toBeTruthy();
    const points = [0.2, 0.35, 0.5, 0.65, 0.8];
    const marked = await ui.request.post(`/api/affaires/${projectId}/takeoff/count-marks`, { data: {
      intentKey: randomUUID(), revisions: { [answerId]: 0 },
      gestures: [
        ...points.map(x => ({ op: "add", answer_id: answerId, key: randomUUID(), page: 2, x, y: 0.5,
          geometry: { version: 1, view_box: [0, 0, 595, 842], rotation: 0, user_unit: 1, width: 595, height: 842 } })),
        { op: "verify", answer_id: answerId, pages: [2, 7] },
      ],
    } });
    expect(marked.status()).toBe(200);
    await openProof();
    await detail.getByRole("button", "Retenir le comptage vérifié (5 u)", exact).click();
    await expect(evidence).toContainText("Comptage vérifié retenu · 5 u");
    const before = {
      entries: await entries(), measurements: await observations(), corrections: await corrections(),
    };
    expect(before.entries).toEqual([expect.objectContaining({ item_id: itemId, label, expected_unit: "u",
      reference_quantity: null, origin: expect.objectContaining({ kind: "template", templateId: "plomberie", lineId: "lavabo" }) })]);
    expect(before.measurements).toEqual([expect.objectContaining({ item_id: itemId, job_id: plan.jobId, observed: 3, page: 2,
      evidence: "Symboles relevés (fictif)", proof_id: expect.any(String) })]);
    expect(before.corrections).toEqual([expect.objectContaining({ answer_id: answerId, item_id: itemId, kind: "accepted",
      quantity_source: "verified_count", verified: expect.objectContaining({ quantity: 5, unit: "u", pages: [2] }),
      points: points.map(x => ({ id: expect.any(String), x, y: 0.5 })) })]);

    const title = "Compléments du sanitaire";
    const added = "Tronçon EF témoin";
    await createSinglePostTemplate(ui, title, added, "m");
    await app.open(companyTemplatePath);
    await screen.getByRole("textbox", "Unité du poste lavabo", exact).fill("m");
    await screen.getByRole("button", "Enregistrer le brouillon", exact).click();
    await screen.getByRole("button", "Publier la version 2", exact).click();
    await expect(screen.getByText("Version publiée : 2.", { exact: false })).toBeVisible();

    await browser.setViewport({ width: 1440, height: 900 });
    await openTemplateDossier(ui, projectId);
    const picker = await openTemplateSelection(screen);
    const company = await selectNamedTemplate(picker, "Entreprise", "Plomberie");
    await expect(company).toContainText("Version 2");
    const captureCompanyPicker = async (name: string) => {
      await expect(picker.getByRole("tab", "Entreprise", exact)).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => browser.evaluate(() => {
        const tabs = document.querySelector('[role="tablist"][aria-label="Origine du gabarit"]');
        return tabs?.getAnimations({ subtree: true })
          .every(animation => animation.playState !== "running" && !animation.pending) ?? false;
      })).toBe(true);
      return app.screenshot(name);
    };
    const desktopPicker = await captureCompanyPicker("ti741-selecteur-bureau-1440");
    const preview = await showTemplatePreview(screen);
    await expect(preview).toContainText("22 postes à ajouter · 1 poste de l’affaire à conserver");
    const conflict = preview.getByRole("region", "Appareils sanitaires", exact).getByRole("listitem")
      .filter({ has: screen.getByText(label, exact) });
    await expect(conflict.getByText("m", exact)).toBeVisible();
    await expect(conflict.getByText("Unité conservée dans l’affaire · u", exact)).toBeVisible();
    await conflict.scrollIntoView();
    const desktopPreview = await app.screenshot("ti741-apercu-bureau-1440");
    await preview.getByRole("button", "Retour aux gabarits", exact).click();
    await expect(company).toHaveAttribute("aria-pressed", "true");
    await browser.setViewport({ width: 820, height: 1180 });
    const tabletPicker = await captureCompanyPicker("ti741-selecteur-tablette-820");
    await showTemplatePreview(screen);
    await expect(conflict.getByText("Unité conservée dans l’affaire · u", exact)).toBeVisible();
    await conflict.scrollIntoView();
    const tabletPreview = await app.screenshot("ti741-apercu-tablette-820");
    await preview.getByRole("button", "Confirmer l’application", exact).click();
    await expect(screen.getByText("23 postes · révision 2", { exact: false })).toBeVisible();
    await expect(screen.getByText("Gabarit d’entreprise appliqué · Plomberie · version 2.", exact)).toBeVisible();
    const withCompany = await entries();
    expect(withCompany).toHaveLength(23);
    expect(withCompany.every(entry => entry.reference_quantity === null)).toBe(true);
    expect(withCompany.find(entry => entry.item_id === itemId)).toEqual(before.entries[0]);
    expect(await observations()).toEqual(before.measurements);
    expect(await corrections()).toEqual(before.corrections);
    await openProof();
    await expect(evidence).toContainText("Comptage vérifié retenu · 5 u");

    let table = await openTemplateDossier(ui, projectId);
    await selectNamedTemplate(await openTemplateSelection(screen), "Mes gabarits", title);
    await showTemplatePreview(screen);
    await expect(preview).toContainText("1 poste à ajouter · 23 postes de l’affaire à conserver");
    const line = preview.getByRole("region", "Postes", exact).getByRole("listitem").filter({ hasText: added });
    await expect(line.getByText("m", exact)).toBeVisible();
    await expect(line.getByText("À ajouter", exact)).toBeVisible();
    await preview.getByRole("button", "Confirmer l’application", exact).click();
    await expect(screen.getByText("24 postes · révision 3", { exact: false })).toBeVisible();
    await expect(table.getByRole("rowheader", added, exact)).toBeVisible();

    await openPersonalTemplates(ui);
    await personalTemplateLink(ui, title).click();
    const edited = "Tronçon EF révisé dans le gabarit";
    await screen.getByRole("textbox", /^Désignation du poste /).fill(edited);
    await savePersonalTemplate(ui, title);
    table = await openTemplateDossier(ui, projectId);
    await expect(screen.getByText(`Gabarit personnel appliqué · ${title} · version 1.`, exact)).toBeVisible();
    await expect(table.getByRole("rowheader", added, exact)).toBeVisible();
    await expect(table.getByRole("rowheader", edited, exact)).toHaveCount(0);
    const after = {
      entries: await entries(), measurements: await observations(), corrections: await corrections(),
    };
    expect(after.entries).toHaveLength(24);
    expect(after.entries.find(entry => entry.item_id === itemId)).toEqual(before.entries[0]);
    expect(after.entries.find(entry => entry.label === added)).toMatchObject({ expected_unit: "m", reference_quantity: null });
    expect(after.measurements).toEqual(before.measurements);
    expect(after.corrections).toEqual(before.corrections);
    expect(await rows(`select id from public.estimate_versions where project_id = '${projectId}'`)).toEqual([]);
    await openProof();
    await expect(evidence).toContainText("Comptage vérifié retenu · 5 u");
    await recordEvidence(army, "TI741-03", { projectId, plan, before, after,
      screenshots: { desktopPicker, desktopPreview, tabletPicker, tabletPreview } });
  });

  test("TI741-04 laisse une DPGF exploitable fournir les postes de l’affaire", options, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "T741DPG" });
    const projectId = await affaire(owner.tenantId, owner.userId, `${army.runPrefix} affaire avec une DPGF`);
    await createSinglePostTemplate(ui, "Gabarit personnel disponible", "Raccord de repli", "u");
    const designation = "Conduite réservée au DPGF";
    const filename = "ti741-dpgf-fictive.csv";
    const imported = await ui.request.post("/api/imports", { data: {
      filename, sourceFormat: "csv", projectId,
      rows: [{ Designation: designation, Unite: "m", Qte: "17" }],
    } });
    expect(imported.status()).toBe(201);
    const importId = (await imported.json() as { data: { id: string } }).data.id;
    const mapped = await ui.request.post("/api/mappings", { data: { action: "create", import_id: importId,
      mapping: { Designation: "designation", Unite: "unit", Qte: "quantity" } } });
    expect(mapped.status()).toBe(201);
    const table = await openTemplateDossier(ui, projectId);
    await expect(screen.getByText(`DPGF · ${filename}`, exact)).toBeVisible();
    await expect(table.getByRole("rowheader", designation, exact)).toBeVisible();
    await expect(screen.getByRole("button", "Appliquer un gabarit", exact)).toHaveCount(0);
    await screen.getByRole("button", "Enregistrer la liste proposée", exact).click();
    await expect(screen.getByText("1 poste · révision 1", { exact: false })).toBeVisible();
    const stored = await rows(`select e.label, e.expected_unit, e.reference_quantity, e.origin_kind
      from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
      where r.project_id = '${projectId}'`);
    expect(stored).toEqual([{ label: designation, expected_unit: "ml", reference_quantity: 17, origin_kind: "dpgf" }]);
    await recordEvidence(army, "TI741-04", { projectId, importId, stored });
  });
  test("GABARIT-IMPORT01 un chiffreur importe sa liste Excel, la vérifie et l’enregistre avec ses références", options, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    await app.open("/dashboard/affaires");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "GABIMP" });
    // A fictional quote-like list: a title block, chapters without a unit, quantities and prices the template ignores,
    // one row without a designation, one row repeating the line above it (same reference, designation and unit), and one
    // line sharing that reference under another designation, which stays a line of its own.
    const sheet = [
      ["Bordereau fictif de l’atelier"],
      [],
      ["Code", "Désignation", "U", "Qté", "PU HT"],
      ["", "Évacuations", "", "", ""],
      ["K_TuyPVCDi_100", "Tube PVC Ø 100", "ml", "12", "8,50"],
      ["", "Regard 40 × 40", "u", "2", "40"],
      ["", "", "m", "3", "5"],
      ["", "Appareils", "", "", ""],
      ["Car.bri.250", "Lavabo céramique", "u", "6", "90"],
      ["Car.bri.250", "Lavabo céramique", "u", "1", "90"],
      ["Car.bri.250", "Lavabo céramique sur colonne", "u", "2", "120"],
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet), "Bordereau");
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
    await mkdir(directory, { recursive: true });
    const filename = "gabarit-fictif.xlsx";
    const filePath = path.join(directory, filename);
    await writeFile(filePath, Buffer.from(XLSX.write(workbook, { bookType: "xlsx", type: "buffer" })));

    await openPersonalTemplates(ui);
    await screen.getByRole("link", "Créer un gabarit", exact).click();
    await expect(screen.getByRole("heading", "Nouveau gabarit personnel", exact)).toBeVisible();
    await waitForHydration(browser);
    await screen.getByRole("button", "Importer un fichier", exact).click();
    const dialog = screen.getByRole("dialog", "Importer un fichier", exact);
    await expect(dialog).toBeVisible();
    await browser.locator('[role="dialog"] input[type="file"]').setInputFiles(filePath);
    await expect(dialog.getByLabel("Contenu de la colonne Code", exact)).toHaveValue("reference");
    await expect(dialog.getByLabel("Contenu de la colonne Désignation", exact)).toHaveValue("label");
    await expect(dialog.getByLabel("Contenu de la colonne Qté", exact)).toHaveValue("");
    await expect(dialog.getByLabel("Ligne des intitulés", exact)).toHaveValue("3");
    await expect(dialog.getByText("Ligne 7 : Désignation manquante.", exact)).toBeVisible();
    await expect(dialog.getByText("Ligne 10 : Même poste que la ligne 9 : regroupé.", exact)).toBeVisible();
    // The file has no column of base de mesure: each poste takes the one its unit gives, and the dialog says so.
    await expect(dialog.getByText("4 postes lus dans 2 familles. 1 ligne en erreur non reprise. 1 doublon regroupé. Base de mesure déduite de l’unité pour 4 postes.", exact)).toBeVisible();
    await dialog.getByRole("button", "Reprendre 4 postes", exact).click();
    await expect(dialog).toHaveCount(0);

    // Review: the lines fill the editor unsaved, each with its reference in its row.
    await expect(screen.getByText(`4 postes repris de « ${filename} » (4 ajoutés) : vérifiez-les, puis enregistrez votre gabarit.`, exact)).toBeVisible();
    const evacuations = screen.getByRole("region", "Évacuations", exact);
    const references = evacuations.getByRole("textbox", /^Référence du poste /);
    await expect(references).toHaveCount(2);
    await expect(references.first()).toHaveValue("K_TuyPVCDi_100");
    // One reference, two lines: the repeated row is collapsed, the other designation is kept.
    const sanitaryReferences = screen.getByRole("region", "Appareils", exact).getByRole("textbox", /^Référence du poste /);
    await expect(sanitaryReferences).toHaveCount(2);
    await expect(sanitaryReferences.first()).toHaveValue("Car.bri.250");
    await expect(sanitaryReferences.nth(1)).toHaveValue("Car.bri.250");
    expect(await rows(`select id from public.takeoff_personal_item_templates where owner_id = '${owner.userId}'`)).toEqual([]);

    const title = "Gabarit importé de l’atelier";
    await savePersonalTemplate(ui, title);
    const [stored] = await rows(`select definition from public.takeoff_personal_item_templates where owner_id = '${owner.userId}'`);
    const definition = stored!.definition as { families: Array<{ title: string;
      lines: Array<{ label: string; expectedUnit: string; measurementBasis: string | null; reference?: string }> }> };
    const length = "Longueur suivant l’axe du réseau", count = "Comptage des éléments distincts";
    expect(definition.families.filter(({ lines }) => lines.length).map(({ title: family, lines }) =>
      [family, lines.map(({ label, expectedUnit, measurementBasis, reference }) => [label, expectedUnit, measurementBasis, reference ?? null])])).toEqual([
      ["Évacuations", [["Tube PVC Ø 100", "ml", length, "K_TuyPVCDi_100"], ["Regard 40 × 40", "u", count, null]]],
      ["Appareils", [["Lavabo céramique", "u", count, "Car.bri.250"], ["Lavabo céramique sur colonne", "u", count, "Car.bri.250"]]],
    ]);
    await personalTemplateLink(ui, title).click();
    await expect(screen.getByRole("region", "Appareils", exact).getByRole("textbox", /^Référence du poste /)).toHaveCount(2);
    await expect(screen.getByRole("region", "Appareils", exact).getByRole("textbox", /^Référence du poste /).nth(1))
      .toHaveValue("Car.bri.250");
    await recordEvidence(army, "GABARIT-IMPORT01", { filename, sheet, definition });
  });
});
