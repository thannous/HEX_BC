import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Locator } from "e2e";
import { createClient } from "@supabase/supabase-js";
import { readingReporter } from "../../../src/lib/takeoff/report-reading-progress";
import { dialogueSnapshot } from "../../../src/lib/takeoff/estimate-outline-dialogue";
import { outlineQuestions } from "../../../src/lib/takeoff/outline-questions";
import type { Database } from "@/types/database";

import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";

import { EMPTY_V3, openOwnedSqlSession, querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { apiRequest, armyTest, recordEvidence } from "./fixtures";

// A deposit being read holds the lease of its worker. Seeded without one, it is an abandoned deposit to the recovery
// worker ten minutes later: that worker takes two deposits per call, the oldest first, and the journeys of this shard's
// database that wait on it for their own deposit time out (INTFRESH01 and INTFRESH02, Full campaign of main 376fcac43).
const HELD_COLUMNS = "processing_lease_token, processing_lease_expires_at";
const HELD = "gen_random_uuid(), now() + interval '1 day'";

/**
 * The tab regains focus: the indicator reads the progress at once instead of at its next idle read, and shows an analysis in
 * progress. A focus during a read asks for no other one, and that read may predate the analysis: the tab regains it again.
 */
async function discoverOnFocus(browser: Parameters<typeof apiRequest>[0], indicator: Locator) {
  await expect.poll(async () => {
    await browser.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      return null;
    });
    return indicator.getAttribute("aria-description");
  }, { timeout: 40_000 }).toBe("Analyse en cours");
}

/** None of these tenants' deposits is due for recovery, now or once this campaign has run for an hour. */
async function expectNoAbandonedDeposit(...tenants: string[]) {
  const due = await querySql(`SELECT count(*) FROM public.list_due_affaire_intake_workflows(now() + interval '1 hour', 100) due
    JOIN public.affaire_intake_uploads upload ON upload.id = due.work_id
    WHERE upload.tenant_id IN (${tenants.map((tenant) => `'${tenant}'`).join(", ")});`);
  expect(due[0]?.trim()).toBe("0");
}

armyTest("Analysis progress follows readable affaires while working elsewhere", {
  session: "army", tags: ["critical", "affaires"], timeout: 120_000,
}, async ({ app, browser, screen, army }) => {
  const other = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PROGOTH" });
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PROGOWN" });
  const path = "/api/affaires/analysis-progress";
  const button = screen.getByRole("button", "Suivi des analyses", { exact: true });
  const panel = screen.getByRole("dialog", "Suivi des analyses", { exact: true });
  const own = randomUUID();
  const denied = randomUUID();
  const foreign = randomUUID();
  const archived = randomUUID();
  const job = randomUUID();
  const version = randomUUID();
  const request = randomUUID();

  const [firstRead] = await Promise.all([
    browser.waitForResponse(new RegExp(path), { timeout: 15_000 }),
    app.open("/dashboard"),
  ]);
  expect(firstRead.status).toBe(200);
  expect(firstRead.headers["cache-control"]).toBe("private, no-store");
  await expect(button).toBeVisible();
  await expect(button).not.toHaveAttribute("aria-describedby", /.+/);

  await querySql(`BEGIN;
    INSERT INTO public.tenant_memberships (tenant_id, user_id, role)
      VALUES ('${member.tenantId}', '${other.userId}', 'engineer'),
             ('${other.tenantId}', '${member.userId}', 'director');
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${member.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    UPDATE public.tenant_memberships SET role = 'engineer'
      WHERE tenant_id = '${member.tenantId}' AND user_id = '${member.userId}';
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name, is_archived) VALUES
      ('${own}', '${member.tenantId}', '${member.userId}', 'Dossier fictif du membre', false),
      ('${denied}', '${member.tenantId}', '${other.userId}', 'Dossier fictif de la collègue', false),
      ('${foreign}', '${other.tenantId}', '${other.userId}', 'Dossier fictif autre tenant', false),
      ('${archived}', '${member.tenantId}', '${member.userId}', 'Dossier fictif archivé', false);
    INSERT INTO public.affaire_intake_uploads (project_id, created_by, status, ${HELD_COLUMNS})
      SELECT id, user_id, 'processing', ${HELD} FROM public.estimate_projects
      WHERE id IN ('${own}', '${denied}', '${foreign}', '${archived}');
    INSERT INTO public.affaire_intake_documents (upload_id, created_by, file_name, mime_type,
      size_bytes, storage_path, upload_status, classification_status)
      SELECT id, created_by, 'piece-fictive.txt', 'text/plain', 14, project_id || '/piece-fictive.txt', 'uploaded', 'processing'
      FROM public.affaire_intake_uploads WHERE project_id IN ('${own}', '${denied}', '${foreign}', '${archived}');
    INSERT INTO public.estimate_versions (id, project_id, version_number, ${EMPTY_V3.columns})
      VALUES ('${version}', '${own}', 1, ${EMPTY_V3.values});
    INSERT INTO public.takeoff_jobs (id, project_id, estimate_version_id, tenant_id, created_by, level, status, source_file_name)
      VALUES ('${job}', '${own}', '${version}', '${member.tenantId}', '${member.userId}', 'B', 'pending', 'plan-fictif.pdf');
    INSERT INTO public.estimate_versions (project_id, version_number, ${EMPTY_V3.columns})
      SELECT id, 1, ${EMPTY_V3.values} FROM public.estimate_projects WHERE id IN ('${denied}', '${foreign}', '${archived}');
    INSERT INTO public.takeoff_jobs (project_id, estimate_version_id, tenant_id, created_by, level, status, source_file_name)
      SELECT p.id, v.id, p.tenant_id, p.user_id, 'B', 'pending', 'plan-fictif-restreint.pdf'
      FROM public.estimate_projects p JOIN public.estimate_versions v ON v.project_id = p.id
      WHERE p.id IN ('${denied}', '${foreign}', '${archived}');
    UPDATE public.estimate_projects SET is_archived = true WHERE id = '${archived}';
    COMMIT;`);

  // Another member's change shows at the next idle read, within two minutes, and at once when the tab regains focus.
  await discoverOnFocus(browser, button);
  const engineer = await apiRequest<{ data: { affaires: { id: string }[] } }>(browser, "GET", path);
  expect(engineer.status).toBe(200);
  expect(engineer.body.data.affaires.map(({ id }) => id)).toEqual([own]);
  await button.tap();
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Dossier fictif du membre", { exact: true })).toBeVisible();
  await expect(panel.getByText("1 pièce en cours", { exact: true })).toBeVisible();
  await expect(panel.getByText("En attente du Mac", { exact: true })).toBeVisible();
  for (const name of ["Dossier fictif de la collègue", "Dossier fictif autre tenant", "Dossier fictif archivé", "plan-fictif.pdf", "piece-fictive.txt"]) {
    await expect(panel.getByText(name, { exact: true })).toBeHidden();
  }
  await browser.evaluate(async () => {
    const panel = document.querySelector("[data-slot='popover-content']");
    await Promise.all(panel?.getAnimations().map((motion) => motion.finished) ?? []);
    return null;
  });
  await app.screenshot("analysis-progress-desktop");
  await browser.setViewport({ width: 390, height: 844 });
  await expect(panel.getByText("En attente du Mac", { exact: true })).toBeVisible();
  // A text node can still be visible while half of the open panel is outside the viewport.
  await expect.poll(() => browser.evaluate(() => {
    const popup = Array.from(document.querySelectorAll('[role="dialog"]'))
      .find(element => element.textContent?.includes("Suivi des analyses"));
    const rect = popup?.getBoundingClientRect();
    return !!rect && rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight;
  })).toBe(true);
  await app.screenshot("analysis-progress-mobile");

  // Publish through the worker's real PostgREST client on a disposable lease, without an AI call.
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  if (backend.protocol !== "http:" || backend.hostname !== "127.0.0.1" ||
      backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST || !backend.port ||
      ["45585", "33485"].includes(backend.port) || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("The campaign's owned local database is required.");
  }
  const worker = createClient<Database>(backend.origin, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const lease = randomUUID();
  const report = readingReporter(worker, { id: job, tenant_id: member.tenantId, processing_lease_token: lease });
  await querySql(`BEGIN;
    SET LOCAL ROLE service_role;
    UPDATE public.takeoff_jobs SET status = 'processing', started_at = now(),
      processing_lease_token = '${lease}', processing_lease_expires_at = now() + interval '10 minutes'
      WHERE id = '${job}';
    COMMIT;`);
  await report({ stage: "measuring", part: 1, total: 2 });
  const measuring = "Identification et mesure IA · partie 1 sur 2";
  await expect(panel.getByText(measuring, { exact: true })).toBeVisible({ timeout: 20_000 });
  await browser.setViewport({ width: 1366, height: 900 });
  await app.open("/dashboard/notifications");
  await button.tap();
  await expect(panel.getByText(measuring, { exact: true })).toBeVisible({ timeout: 15_000 });
  // Only the live stage changes. The next poll must invalidate the old entity tag after navigation.
  await report({ stage: "checking", part: 1, total: 2 });
  await expect(panel.getByText("Contrôle indépendant · partie 1 sur 2", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByRole("list", "Étapes du plan")).toBeVisible();
  await app.screenshot("independent-check");
  await report({ stage: "consolidating" });
  await expect(panel.getByText("Consolidation des résultats", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByText(measuring, { exact: true })).toBeHidden();
  await app.screenshot("analysis-progress-after-navigation");

  await querySql(`BEGIN;
    UPDATE public.affaire_intake_documents SET classification_status = 'classified', document_kind = 'annexes', confidence = 0.9
      WHERE project_id = '${own}';
    UPDATE public.takeoff_jobs SET status = 'canceled', completed_at = clock_timestamp(),
      processing_lease_token = null, processing_lease_expires_at = null WHERE id = '${job}';
    COMMIT;`);
  await expect(panel.getByText("1 pièce classée", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByText("Analyse annulée", { exact: true })).toBeVisible();
  await expect(button).not.toHaveAttribute("aria-description", "Analyse en cours");
  await expect.poll(() => browser.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]").length,
    `mergeone:analysis-progress:completions:${member.tenantId}:${member.userId}`)).toBe(2);
  await panel.getByRole("link").filter({ hasText: "Dossier" }).tap();
  await expect(browser).toHaveURL(`/dashboard/affaires/${own}?view=dossier`);
  await expect(button).toBeVisible();
  await expect(button).not.toHaveAttribute("aria-describedby", /.+/);
  const [returned] = await Promise.all([
    browser.waitForResponse(new RegExp(path), { timeout: 15_000 }),
    app.open("/dashboard"),
  ]);
  expect(returned.status).toBe(200);
  const { data: returnedPage } = await returned.json<{ data: { affaires: { lines: { state: string }[] }[] } }>();
  expect(returnedPage.affaires.flatMap(({ lines }) => lines).filter(({ state }) => state === "finished")).toHaveLength(2);
  await expect(button).toBeVisible();
  await expect(button).not.toHaveAttribute("aria-describedby", /.+/);

  await querySql(`BEGIN;
    UPDATE public.tenant_memberships SET role = 'director'
      WHERE tenant_id = '${member.tenantId}' AND user_id = '${member.userId}';
    INSERT INTO public.takeoff_launch_requests
      (id, tenant_id, project_id, origin, intent, intent_key, state, confirmed_by, payer_id, mandate_kind,
       mandated_at, execution_host_id, mandate_selection, manifest, manifest_digest, preparation_snapshot,
       admitted_at, units_expected, units_succeeded, token_budget, cost_budget_cents)
      VALUES ('${request}', '${member.tenantId}', '${denied}', 'automatic', 'initial', '${request}', 'admitted',
        '${other.userId}', '${other.userId}', 'confirmation', now(), 'mac-fictif', '{"hostId":"mac-fictif"}',
        '{"format_version":2}', repeat('a', 64), '{}', now(), 5, 2, 1000, 0);
    COMMIT;`);
  const director = await apiRequest<{ data: { affaires: { id: string; lines: unknown[] }[] } }>(browser, "GET", path);
  expect(director.status).toBe(200);
  expect(director.body.data.affaires.map(({ id }) => id)).toEqual([own, denied]);
  expect(director.body.data.affaires[1].lines).toEqual(expect.arrayContaining([expect.objectContaining({
    kind: "takeoff", detail: expect.stringContaining("2 plans lus sur 5"),
    href: `/dashboard/affaires/${denied}/takeoff?request=${request}`,
  })]));
  await expectNoAbandonedDeposit(member.tenantId, other.tenantId);
  await recordEvidence(army, "analysis-progress", {
    own, denied, foreign, archived, reachedWithoutNavigation: true, completedWhileOpen: true,
    dismissedAcrossNavigation: true, directorOrder: [own, denied],
  });
});

armyTest("Analysis progress resolves only the held item, even after the plan left recent history", {
  session: "army", tags: ["critical", "affaires"], timeout: 90_000,
}, async ({ app, browser, screen, army }) => {
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "HOLDPLAN" });
  const project = randomUUID(), version = randomUUID(), job = randomUUID(), result = randomUUID();
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${owner.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id,tenant_id,user_id,name)
      VALUES ('${project}','${owner.tenantId}','${owner.userId}','Atelier fictif');
    INSERT INTO public.estimate_versions (id,project_id,version_number,${EMPTY_V3.columns}) VALUES ('${version}','${project}',1,${EMPTY_V3.values});
    INSERT INTO public.takeoff_jobs (id,tenant_id,project_id,estimate_version_id,created_by,level,status,created_at,completed_at)
      VALUES ('${job}','${owner.tenantId}','${project}','${version}','${owner.userId}','C','completed',now()-interval '3 days',now()-interval '2 days');
    INSERT INTO public.takeoff_results (id,tenant_id,job_id) VALUES ('${result}','${owner.tenantId}','${job}');
    INSERT INTO public.takeoff_items (tenant_id,job_id,result_id,designation,quantity,unit,evidence,source_page,metadata)
      SELECT '${owner.tenantId}','${job}','${result}',label,12,'ml','Deux cotes visibles',1,meta::jsonb
      FROM (VALUES ('Tube EU','{"interrupted_control":"Ouvrage omis"}'), ('Tube EP','{"interrupted_control":"Repère masqué"}'),
        ('Tube EF','{}')) AS lines(label,meta);
    COMMIT;`);
  const bell = screen.getByRole("button", "Suivi des analyses", { exact: true });
  await app.open("/dashboard/notifications");
  await expect(bell).toHaveAttribute("aria-description", "2 ouvrages à reprendre", { timeout: 25_000 });
  await bell.tap();
  const panel = screen.getByRole("dialog", "Suivi des analyses", { exact: true });
  await panel.getByRole("button", /Tube EU.*Reprendre/).tap();
  await expect(panel.getByText("Ouvrage omis", { exact: true })).toBeVisible();
  await panel.getByLabel(/Quantité retenue/).fill("12,5");
  await panel.getByLabel("Source de la vérification").selectOption({ value: "documented_calculation" });
  await panel.getByLabel(/Preuve ou calcul/).fill("Deux cotes et retour de 0,50 m.");
  await panel.getByRole("button", "Confirmer et valider cette quantité").tap();
  await expect(panel.getByText(/Tube EU · Quantité validée · 12,5 ml/)).toBeVisible();
  await expect(panel.getByText("1 ouvrage à reprendre", { exact: true })).toBeVisible();
  await app.open("/dashboard");
  await bell.tap();
  await panel.getByRole("button", /Tube EP.*Reprendre/).tap();
  await panel.getByRole("button", "Écarter cet ouvrage").tap();
  await panel.getByLabel(/Motif de mise à l’écart/).fill("Évacuation hors lot");
  await panel.getByRole("button", "Confirmer la mise à l’écart").tap();
  await expect(panel.getByText("Tube EP · Ouvrage écarté.", { exact: true })).toBeVisible();
  await expect(panel.getByText("1 ouvrage à reprendre", { exact: true })).toBeHidden();
  expect((await querySql(`SELECT count(*) FROM public.takeoff_items WHERE job_id='${job}' AND (
    (designation='Tube EF' AND NOT is_verified AND quantity=12 AND NOT is_excluded AND quantity_entered_by IS NULL) OR
    (designation='Tube EU' AND quantity=12.5 AND NOT is_excluded AND quantity_entered_by='${owner.userId}'
      AND is_verified AND verified_by='${owner.userId}' AND verified_at IS NOT NULL AND quantity_entry_note='Deux cotes et retour de 0,50 m.') OR
    (designation='Tube EP' AND NOT is_verified AND is_excluded AND exclusion_reason='Évacuation hors lot'))`))[0]?.trim()).toBe("3");
  expect((await querySql(`SELECT count(*) FROM public.estimate_items WHERE version_id='${version}'`))[0]?.trim()).toBe("0");
});

armyTest("Analysis progress opens a question without a quantity from another page and clears its badge", {
  session: "army", tags: ["critical", "affaires"], timeout: 90_000,
}, async ({ app, browser, screen, army }) => {
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ASKPLAN" });
  const project = randomUUID(), version = randomUUID(), job = randomUUID(), lease = randomUUID();
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${owner.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id,tenant_id,user_id,name)
      VALUES ('${project}','${owner.tenantId}','${owner.userId}','Atelier fictif');
    INSERT INTO public.estimate_versions (id,project_id,version_number,${EMPTY_V3.columns}) VALUES ('${version}','${project}',1,${EMPTY_V3.values});
    INSERT INTO public.takeoff_jobs (id,tenant_id,project_id,estimate_version_id,created_by,level,execution_provider,execution_host_id)
      VALUES ('${job}','${owner.tenantId}','${project}','${version}','${owner.userId}','C','chatgpt_local','urn:uuid:${job}');
    SELECT count(*) FROM public.claim_observed_local_takeoff_job('${job}','${owner.tenantId}',
      'urn:uuid:${job}',now(),'${lease}',now()+interval '10 minutes','fixture','fixture','pending',0);
    COMMIT;`);
  const bell = screen.getByRole("button", "Suivi des analyses", { exact: true });
  await app.open("/dashboard/notifications");
  await expect(bell).toHaveAttribute("aria-description", "Analyse en cours", { timeout: 20_000 });
  const rows = outlineQuestions({ jobId: job, part: 0, pages: 1, rows: [], explicit: [],
    raw: { items: [], metadata: { level: "C", file_type: "application/pdf", schema_version: "test", prompt_version: "test" },
      warnings: [{ severity: "warning", code: "QUANTITE_A_VERIFIER", message: "Page 1 : Lavabo LV-A2. Question au chiffreur : Conserver le lavabo ?" }] },
    source: () => ({ fileId: null, name: "RDC.pdf", page: 1 }) });
  const dialogue = dialogueSnapshot(job, rows, []);
  await querySql(`SELECT public.takeoff_outline_preview('${owner.tenantId}','${project}','${job}','${lease}',
    '${JSON.stringify({ rows, dialogue })}'::jsonb);`);
  await expect(bell).toHaveAttribute("aria-description", "1 question de l’IA en attente", { timeout: 25_000 });
  await bell.tap();
  await screen.getByRole("button", /Atelier fictif.*Répondre/).tap();
  await expect(screen.getByText("Conserver le lavabo ?", { exact: true })).toBeVisible();
  await expect(screen.getByText("RDC.pdf · p. 1", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Votre réponse")).toBeFocused();
  await screen.getByLabel("Votre réponse").fill("Conserver le lavabo existant.");
  await screen.getByRole("button", "Répondre", { exact: true }).tap();
  await expect(screen.getByText("Répondu", { exact: true })).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(bell).toHaveAttribute("aria-description", "Analyse en cours", { timeout: 20_000 });
  expect((await querySql(`select count(*) from public.estimate_items where version_id='${version}'`))[0]?.trim()).toBe("0");
  await querySql(`update public.takeoff_jobs set status='canceled',completed_at=now(),
    processing_lease_token=null,processing_lease_expires_at=null where id='${job}'`);
});

armyTest("Analysis progress groups three plans and preserves the open renamed chapter during reading", {
  session: "army", tags: ["critical", "affaires"], timeout: 90_000,
}, async ({ app, browser, screen, army }) => {
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "FAMILIES" });
  const project = randomUUID(), version = randomUUID(), job = randomUUID(), lease = randomUUID();
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${owner.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id,tenant_id,user_id,name,lot_name)
      VALUES ('${project}','${owner.tenantId}','${owner.userId}','École fictive','08 · Plomberie sanitaire');
    INSERT INTO public.estimate_versions (id,project_id,version_number,${EMPTY_V3.columns}) VALUES ('${version}','${project}',1,${EMPTY_V3.values});
    INSERT INTO public.takeoff_jobs (id,tenant_id,project_id,estimate_version_id,created_by,level,execution_provider,execution_host_id)
      VALUES ('${job}','${owner.tenantId}','${project}','${version}','${owner.userId}','C','chatgpt_local','urn:uuid:${job}');
    SELECT count(*) FROM public.claim_observed_local_takeoff_job('${job}','${owner.tenantId}',
      'urn:uuid:${job}',now(),'${lease}',now()+interval '10 minutes','fixture','fixture','pending',0);
    COMMIT;`);
  const rows = ["Lot 08 – Appareils sanitaires", "Appareils sanitaires", "Lot 08 — Plomberie sanitaire — Appareils sanitaires"]
    .map((category, i) => ({ id: randomUUID(), itemId: null, fileId: null, name: "N0" + i + ".pdf", page: 1,
      label: "Lavabo", category, unit: "u", quantity: i + 1, note: null, stage: "first" }));
  const publish = (count: number) => querySql(`SELECT public.takeoff_outline_preview('${owner.tenantId}','${project}','${job}','${lease}',
    '${JSON.stringify({ rows: rows.slice(0, count), limited: false })}'::jsonb);`);
  await publish(1);
  await app.open("/dashboard/notifications");
  const bell = screen.getByRole("button", "Suivi des analyses", { exact: true });
  await expect(bell).toHaveAttribute("aria-description", "Analyse en cours", { timeout: 20_000 });
  await bell.tap();
  await screen.getByRole("button", "Structure du devis", { exact: true }).tap();
  await screen.getByRole("button", /^Appareils sanitaires 1$/).tap();
  await screen.getByRole("button", /^Comptages 1$/).tap();
  await screen.getByRole("button", "Organiser Comptages", { exact: true }).tap();
  await screen.getByLabel("Nom de la rubrique").fill("Équipements retenus");
  await screen.getByRole("button", "Renommer", { exact: true }).tap();
  await expect(screen.getByRole("button", /^Équipements retenus 1$/)).toHaveAttribute("aria-expanded", "true");
  await publish(3);
  await expect(screen.getByRole("button", /^Équipements retenus 3$/)).toHaveAttribute("aria-expanded", "true", { timeout: 25_000 });
  await expect(screen.getByRole("button", /^Appareils sanitaires 3$/)).toHaveAttribute("aria-expanded", "true");
  for (const row of rows) {
    const line = screen.getByRole("listitem").filter({ hasText: row.name });
    await expect(line).toContainText(row.quantity + " u");
  }
  const screenshot = await app.screenshot("structure-trois-plans");
  expect((await querySql(`SELECT count(*) FROM public.estimate_items WHERE version_id='${version}'`))[0]?.trim()).toBe("0");
  await querySql(`UPDATE public.takeoff_jobs SET status='canceled',completed_at=now(),
    processing_lease_token=null,processing_lease_expires_at=null WHERE id='${job}'`);
  await recordEvidence(army, "outline-families", { project, job, screenshot });
});

armyTest("Analysis progress adds a provisional replacement after completion without another reading", {
  session: "army", tags: ["critical", "affaires"], timeout: 90_000,
}, async ({ app, browser, screen, army }) => {
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "AFTERLV" });
  const project = randomUUID(), version = randomUUID(), job = randomUUID();
  const rows = outlineQuestions({ jobId: job, part: 0, pages: 1, rows: [],
    explicit: [{ page: 1, work: "Lavabo avec mitigeur existant – LV-A2", zone: "Vestiaires",
      question: "Faut-il remplacer le lavabo ?", category: null, outline_section: null }],
    raw: { items: [], metadata: { level: "C", file_type: "application/pdf", schema_version: "test", prompt_version: "test" }, warnings: [] },
    source: () => ({ fileId: null, name: "RDC.pdf", page: 1 }) });
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${owner.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id,tenant_id,user_id,name)
      VALUES ('${project}','${owner.tenantId}','${owner.userId}','Vestiaires fictifs');
    INSERT INTO public.estimate_versions (id,project_id,version_number,${EMPTY_V3.columns}) VALUES ('${version}','${project}',1,${EMPTY_V3.values});
    INSERT INTO public.takeoff_jobs (id,tenant_id,project_id,estimate_version_id,created_by,level,status,completed_at)
      VALUES ('${job}','${owner.tenantId}','${project}','${version}','${owner.userId}','C','completed',now());
    INSERT INTO private.takeoff_outline_dialogues (job_id,tenant_id,project_id,body)
      VALUES ('${job}','${owner.tenantId}','${project}','${JSON.stringify(dialogueSnapshot(job, rows, []))}'::jsonb);
    COMMIT;`);
  await app.open("/dashboard/notifications");
  const bell = screen.getByRole("button", "Suivi des analyses", { exact: true });
  await expect(bell).toHaveAttribute("aria-description", "1 question de l’IA en attente", { timeout: 25_000 });
  await bell.tap();
  await screen.getByRole("button", /Vestiaires fictifs.*Répondre/).tap();
  const answer = "Remplacer le lavabo existant par un lavabo neuf avec mitigeur.";
  await screen.getByLabel("Votre réponse").fill(answer);
  await expect(screen.getByLabel("Dans la structure")).toHaveValue("replace");
  await screen.getByRole("button", "Répondre", { exact: true }).tap();
  await expect(screen.getByText("Remplacement · Lavabo avec mitigeur – LV-A2", { exact: true })).toBeVisible();
  await expect(screen.getByText(/1 ouvrage · À valider en revue/)).toBeVisible();
  await expect(screen.getByText("À mesurer", { exact: true })).toBeVisible();
  await screen.getByRole("button", /RDC\.pdf.*Vestiaires.*Répondu/i).tap();
  await expect(screen.getByText(answer, { exact: true })).toBeVisible();
  const screenshot = await app.screenshot("structure-apres-reponse");
  await browser.keyboard.press("Escape");
  await expect(bell).not.toHaveAttribute("aria-description", /question de l’IA/, { timeout: 20_000 });
  expect((await querySql(`select count(*) from public.takeoff_jobs where project_id='${project}'`))[0]?.trim()).toBe("1");
  expect((await querySql(`select count(*) from public.takeoff_items where job_id='${job}'`))[0]?.trim()).toBe("0");
  expect((await querySql(`select count(*) from public.estimate_items where version_id='${version}'`))[0]?.trim()).toBe("0");
  await recordEvidence(army, "outline-replacement", { project, job, screenshot });
});

armyTest("Analysis progress round 2 keeps a late completion visible after reloading", {
  session: "army", tags: ["critical", "affaires"],
}, async ({ app, browser, screen, army }) => {
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "LATEJOB" });
  const project = randomUUID(), version = randomUUID(), job = randomUUID();
  const path = "/api/affaires/analysis-progress";
  await querySql(`
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${member.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name)
      VALUES ('${project}', '${member.tenantId}', '${member.userId}', 'Affaire fictive hors instantané');
    INSERT INTO public.estimate_versions (id, project_id, version_number, ${EMPTY_V3.columns}) VALUES ('${version}', '${project}', 1, ${EMPTY_V3.values});
    INSERT INTO public.takeoff_jobs (id, project_id, estimate_version_id, tenant_id, created_by, level, status)
      VALUES ('${job}', '${project}', '${version}', '${member.tenantId}', '${member.userId}', 'B', 'processing');
  `);
  const button = screen.getByRole("button", "Suivi des analyses", { exact: true });
  const panel = screen.getByRole("dialog", "Suivi des analyses", { exact: true });

  // The cancellation is written before the first read and committed after it.
  // The database owns the completion timestamp and event.
  const writerTag = `army_progress_${job}`;
  const writer = openOwnedSqlSession(30_000);
  writer.write(`SET application_name = '${writerTag}'; BEGIN;
    UPDATE public.takeoff_jobs SET status = 'canceled', completed_at = clock_timestamp() WHERE id = '${job}'
    RETURNING 'finished=' || floor(extract(epoch from coalesce(analysis_finished_at, completed_at)) * 1000)::bigint;\n`);
  try {
    await expect.poll(async () => (await querySql(`SELECT count(*) FROM pg_stat_activity
      WHERE application_name = '${writerTag}' AND state = 'idle in transaction';`))[0]).toBe("1");
    const [previous] = await Promise.all([browser.waitForResponse(new RegExp(path)), app.open("/dashboard")]);
    expect(previous.status).toBe(200);
    const { data: { observedAt } } = await previous.json<{ data: { observedAt: string } }>();
    await button.tap();
    await expect(panel.getByText("En cours", { exact: true })).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    writer.end("COMMIT;\n");
    const { code, stdout } = await writer.done;
    expect(code).toBe(0);
    const finishedAt = Number(stdout.find((line) => line.startsWith("finished="))?.slice("finished=".length));
    expect(finishedAt).toBeLessThan(Date.parse(observedAt));
  } finally {
    writer.kill();
    await writer.done;
  }

  const [next] = await Promise.all([browser.waitForResponse(new RegExp(path)), app.open("/dashboard")]);
  expect(next.status).toBe(200);
  await expect(button).toHaveAttribute("aria-describedby", /.+/);
  await button.tap();
  await expect(panel.getByText("Analyse annulée", { exact: true })).toBeVisible();
});

armyTest("Analysis progress round 2 bounds the poll on a large tenant and offers the next page", {
  session: "army", tags: ["critical", "affaires"], timeout: 120_000,
}, async ({ app, browser, screen, army }) => {
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PROGSIZE" });
  const path = "/api/affaires/analysis-progress";
  await app.open("/analysis-progress-probe");
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${member.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    CREATE TEMP TABLE progress_projects ON COMMIT DROP AS
      SELECT n, gen_random_uuid() project, gen_random_uuid() version FROM generate_series(1,240) n;
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name)
      SELECT project, '${member.tenantId}', '${member.userId}', 'Affaire fictive ' || n FROM progress_projects;
    INSERT INTO public.estimate_versions (id, project_id, version_number, ${EMPTY_V3.columns})
      SELECT version, project, 1, ${EMPTY_V3.values} FROM progress_projects;
    INSERT INTO public.takeoff_jobs (project_id, estimate_version_id, tenant_id, created_by, level, status, created_at, completed_at)
      SELECT project, version, '${member.tenantId}', '${member.userId}', 'B', 'completed',
        now() - interval '3 hours', CASE WHEN j = 10 THEN now() - interval '2 days' ELSE now() - interval '1 hour' END
      FROM progress_projects CROSS JOIN generate_series(1,10) j;
    INSERT INTO public.affaire_intake_uploads (project_id, created_by, status, ${HELD_COLUMNS})
      SELECT project, '${member.userId}', 'processing', ${HELD} FROM progress_projects WHERE n = 1;
    INSERT INTO public.affaire_intake_documents (upload_id, created_by, file_name, size_bytes, storage_path, upload_status, classification_status)
      SELECT id, created_by, 'lecture-fictive.pdf', 14, project_id || '/lecture.pdf', 'uploaded', 'processing'
      FROM public.affaire_intake_uploads WHERE tenant_id = '${member.tenantId}';
    COMMIT;
    ANALYZE public.takeoff_jobs;
    ANALYZE public.estimate_projects;`);
  type Page = { data: { affaires: Array<{ lines: Array<{ id: string; state: string; completionKeys: string[] }> }>; nextCursor: string | null } };
  const networkLog = process.env.E2E_COVERAGE_NETWORK_LOG;
  if (!networkLog) throw new Error("The owned server network log is required for the poll budget");
  const measure = async () => {
    const poll = randomUUID();
    const start = performance.now();
    const response = await apiRequest<Page>(browser, "GET", path, undefined, { "x-army-analysis-progress-poll": poll });
    return { poll, httpMs: performance.now() - start, response };
  };
  // The first pair exercises the attribution with two identical concurrent polls.
  const samples = await Promise.all([measure(), measure()]);
  while (samples.length < 7) samples.push(await measure());
  // The browser sends back the entity tag of the page it holds: an unchanged page costs the marker read alone.
  const conditionalPolls = [randomUUID(), randomUUID()] as const;
  const conditional = await browser.evaluate(async ({ path, polls }) => {
    const first = await fetch(path, { headers: { "x-army-analysis-progress-poll": polls[0] } });
    const etag = first.headers.get("etag");
    const second = await fetch(path, { headers: { "x-army-analysis-progress-poll": polls[1], ...etag ? { "if-none-match": etag } : {} } });
    return { first: first.status, etag, second: second.status, cacheControl: second.headers.get("cache-control"), body: await second.text() };
  }, { path, polls: conditionalPolls });
  const reads = (await readFile(networkLog, "utf8")).trim().split("\n")
    .map((line) => JSON.parse(line) as { kind: string; poll?: string; pathname: string; allowed: boolean })
    .filter(({ kind, poll, allowed }) => kind === "fetch" && poll && allowed);
  const measured = samples.map(({ poll, httpMs }) => {
    // Each traced PostgREST read executes one top-level data statement.
    const statements = reads.filter((read) => read.poll === poll).map(({ pathname }) => pathname);
    return { httpMs, calls: statements.length, statements };
  });
  const first = samples[0].response;
  const firstLines = first.body.data.affaires.flatMap(({ lines }) => lines);
  const statementCounts = measured.map(({ calls }) => calls).sort((first, second) => first - second);
  const medianStatements = statementCounts[Math.floor(statementCounts.length / 2)];
  await recordEvidence(army, "analysis-progress-budget", { projects: 240, jobs: 2400, olderThanWindow: 240,
    returned: firstLines.length, medianStatements, samples: measured });
  for (const { response } of samples) expect(response.status).toBe(200);
  expect(firstLines.length).toBe(17);
  expect(statementCounts[0]).toBeGreaterThan(0);
  expect(medianStatements).toBeLessThanOrEqual(12);
  expect(statementCounts.at(-1)).toBeLessThanOrEqual(12);
  // The marker and the five standalone job lanes are each one request on the member's tenant row.
  for (const { statements } of measured) {
    expect(statements.filter((path) => path === "/rest/v1/tenants")).toHaveLength(2);
    expect(statements.filter((path) => path === "/rest/v1/takeoff_jobs")).toHaveLength(0);
  }
  expect(conditional.first).toBe(200);
  expect(conditional.etag).toMatch(/^"ap1\./);
  expect(conditional.second).toBe(304);
  expect(conditional.cacheControl).toBe("private, no-store");
  expect(conditional.body).toBe("");
  // Besides the member's authentication, the unchanged poll reads only the marker.
  const unchanged = reads.filter((read) => read.poll === conditionalPolls[1]).map(({ pathname }) => pathname)
    .filter((pathname) => pathname !== "/rest/v1/tenant_memberships");
  await recordEvidence(army, "analysis-progress-unchanged-poll", { statements: unchanged });
  expect(unchanged).toEqual(["/rest/v1/tenants"]);
  expect(firstLines.some(({ state }) => state === "reading")).toBe(true);
  expect(typeof first.body.data.nextCursor).toBe("string");
  const next = await apiRequest<Page>(browser, "GET", `${path}?cursor=${encodeURIComponent(first.body.data.nextCursor!)}`);
  expect(next.status).toBe(200);
  const prior = new Set(firstLines.map(({ id }) => id));
  const nextLines = next.body.data.affaires.flatMap(({ lines }) => lines);
  expect(nextLines).toHaveLength(16);
  expect(nextLines.every(({ id }) => !prior.has(id))).toBe(true);

  await browser.setViewport({ width: 390, height: 650 });
  await app.open("/dashboard");
  const button = screen.getByRole("button", "Suivi des analyses", { exact: true });
  const panel = screen.getByRole("dialog", "Suivi des analyses", { exact: true });
  await button.tap();
  await expect(panel.getByRole("button", "Afficher la suite", { exact: true })).toBeVisible();
  const viewed = () => browser.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]").length as number,
    `mergeone:analysis-progress:completions:${member.tenantId}:${member.userId}`);
  await expect.poll(viewed).toBeGreaterThan(0);
  expect(await viewed()).toBeLessThan(firstLines.flatMap(({ completionKeys }) => completionKeys).length);
  await panel.getByRole("button", "Afficher la suite", { exact: true }).tap();
  await expect(panel.getByRole("button", "Première page des analyses", { exact: true })).toBeVisible();
  await expectNoAbandonedDeposit(member.tenantId);
});

armyTest("Analysis progress round 2 names the plan of a one-plan relaunch", {
  session: "army", tags: ["critical", "affaires"],
}, async ({ app, browser, army }) => {
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PROGPLAN" });
  const project = randomUUID(), initial = randomUUID(), rerun = randomUUID();
  const set = randomUUID(), first = randomUUID(), second = randomUUID();
  const host = `urn:uuid:${randomUUID()}`;
  const source = `${member.tenantId}/${set}/${first}/plan-nord.pdf`;
  await app.open("/analysis-progress-probe");
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${member.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name)
      VALUES ('${project}', '${member.tenantId}', '${member.userId}', 'Affaire fictive à deux plans');
    INSERT INTO public.plan_sets (id, tenant_id, project_id, name, created_by)
      VALUES ('${set}', '${member.tenantId}', '${project}', 'Plans fictifs', '${member.userId}');
    INSERT INTO public.plan_files (id, tenant_id, plan_set_id, file_path, file_name, file_size_bytes, file_type)
      VALUES ('${first}', '${member.tenantId}', '${set}', '${source}', 'plan-nord.pdf', 10, 'application/pdf'),
        ('${second}', '${member.tenantId}', '${set}', '${member.tenantId}/${set}/${second}/plan-sud.pdf', 'plan-sud.pdf', 10, 'application/pdf');
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.takeoff_launch_requests
      (id, tenant_id, project_id, origin, intent, intent_key, state, confirmed_by, payer_id, mandate_kind,
       mandated_at, execution_host_id, mandate_selection, manifest, manifest_digest, preparation_snapshot,
       admitted_at, units_expected, units_succeeded, token_budget, cost_budget_cents, closed_at, outcome, completion_event_id,
       predecessor_request_id, command_digest)
      VALUES ('${initial}', '${member.tenantId}', '${project}', 'automatic', 'initial', '${initial}', 'closed',
        '${member.userId}', '${member.userId}', 'confirmation', now(), '${host}', '{"hostId":"${host}"}',
        '{"format_version":2}', repeat('a', 64), '{}', now(), 2, 2, 1000, 0, now(), 'success', gen_random_uuid(), null, null),
      ('${rerun}', '${member.tenantId}', '${project}', 'manual', 'reread_plans', '${rerun}', 'admitted',
        '${member.userId}', '${member.userId}', 'command', now(), '${host}', '{"hostId":"${host}"}',
        '{"format_version":2}', repeat('a', 64), '{}', now(), 1, 0, 1000, 0, null, null, null, '${initial}', repeat('b', 64));
    INSERT INTO public.takeoff_jobs
      (project_id, tenant_id, created_by, level, status, launch_request_id, launch_unit_key,
       plan_set_id, source_file_name, preparation_snapshot, execution_provider, execution_host_id, processing_strategy)
      VALUES ('${project}', '${member.tenantId}', '${member.userId}', 'C', 'processing', '${rerun}', 'plan:${first}',
        '${set}', 'nom du job à ignorer.pdf', '{"preparation":{"sources":[{"kind":"plan","active":true,"document_id":"${first}"}]}}',
        'chatgpt_local', '${host}', 'sync');
    COMMIT;`);
  const response = await apiRequest<{ data: { affaires: Array<{ lines: Array<{ href: string; detail: string; status: string }> }> } }>(
    browser, "GET", "/api/affaires/analysis-progress");
  expect(response.status).toBe(200);
  const lines = response.body.data.affaires.flatMap(({ lines }) => lines);
  expect(lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ detail: expect.stringContaining("2 plans lus sur 2") }),
    expect.objectContaining({
      href: `/dashboard/affaires/${project}/takeoff?request=${rerun}`,
      detail: expect.stringContaining("Relance de l’analyse — plan-nord.pdf"),
    }),
  ]));
});

armyTest("Analysis progress discovers new work while an older result is unread", {
  session: "army", tags: ["critical", "affaires"], timeout: 120_000,
}, async ({ app, browser, screen, army }) => {
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PROGDISC" });
  const history = randomUUID(), active = randomUUID();
  const path = "/api/affaires/analysis-progress";
  const button = screen.getByRole("button", "Suivi des analyses", { exact: true });
  const panel = screen.getByRole("dialog", "Suivi des analyses", { exact: true });
  await app.open("/analysis-progress-probe");
  await querySql(`BEGIN;
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name) VALUES
      ('${history}', '${member.tenantId}', '${member.userId}', 'Affaire aux résultats anciens'),
      ('${active}', '${member.tenantId}', '${member.userId}', 'Affaire avec une nouvelle lecture');
    INSERT INTO public.affaire_intake_uploads (project_id, created_by, status) VALUES ('${history}', '${member.userId}', 'ready');
    INSERT INTO public.affaire_intake_uploads (project_id, created_by, status, ${HELD_COLUMNS})
      VALUES ('${active}', '${member.userId}', 'processing', ${HELD});
    INSERT INTO public.affaire_intake_documents (upload_id, created_by, file_name, size_bytes, storage_path,
      upload_status, classification_status, classified_at, created_at)
      SELECT u.id, u.created_by, 'pièce-fictive-' || n || '.txt', 14, u.project_id || '/pièce-' || n || '.txt',
        'uploaded', 'classified', now() - n * interval '1 minute', now() - n * interval '1 minute'
      FROM public.affaire_intake_uploads u CROSS JOIN generate_series(1, 17) n WHERE u.project_id = '${history}';
    COMMIT;`);
  const first = await apiRequest<{ data: AnalysisProgress }>(browser, "GET", path);
  expect(first.status).toBe(200);
  const seen = first.body.data.affaires.flatMap(({ lines }) => lines.flatMap(({ completionKeys }) => completionKeys));
  expect(seen).toHaveLength(16);
  await browser.evaluate(({ key, seen }) => {
    localStorage.setItem(key, JSON.stringify(seen.map(completion => [completion, Date.now() + 3_600_000])));
    return null;
  }, { key: `mergeone:analysis-progress:completions:${member.tenantId}:${member.userId}`, seen });

  const [older] = await Promise.all([
    browser.waitForResponse(new RegExp(`${path}\\?cursor=`), { timeout: 45_000 }),
    app.open("/dashboard"),
  ]);
  const { data: olderPage } = await older.json<{ data: AnalysisProgress }>();
  expect(olderPage.affaires.map(({ id }) => id)).toEqual([history]);
  const olderKeys = olderPage.affaires.flatMap(({ lines }) => lines.flatMap(({ completionKeys }) => completionKeys));
  expect(olderKeys).toHaveLength(1);
  expect(seen).not.toContain(olderKeys[0]);
  await expect(button).toBeVisible();
  await expect(panel).toBeHidden();

  await querySql(`INSERT INTO public.affaire_intake_documents
    (upload_id, created_by, file_name, size_bytes, storage_path, upload_status, classification_status, issues)
    SELECT id, created_by, 'nouvelle-pièce-fictive.txt', 14, project_id || '/nouvelle-pièce.txt', 'uploaded', 'processing',
      ARRAY['Analyse IA en cours.', '[Sélection] Pièce 15 sur 28']
    FROM public.affaire_intake_uploads WHERE project_id = '${active}';`);

  await discoverOnFocus(browser, button);
  const { body: { data: discovered } } = await apiRequest<{ data: AnalysisProgress }>(browser, "GET", path);
  expect(discovered.affaires.find(({ id }) => id === active)?.lines.map(({ state }) => state)).toEqual(["reading"]);
  await expect(panel).toBeHidden();
  await button.tap();
  await expect(panel.getByText("Affaire avec une nouvelle lecture", { exact: true })).toBeVisible();
  await expect(panel.getByText("Pièce 15 sur 28", { exact: true })).toBeVisible();
  await expectNoAbandonedDeposit(member.tenantId);
});

armyTest("Analysis progress round 2 keeps the same completion after a priority edit", {
  session: "army", tags: ["critical", "affaires"],
}, async ({ app, browser, army }) => {
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PRIOPROG" });
  const project = randomUUID(), document = randomUUID();
  await app.open("/analysis-progress-probe");
  await querySql(`BEGIN;
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name)
      VALUES ('${project}', '${member.tenantId}', '${member.userId}', 'Affaire fictive de classement');
    INSERT INTO public.affaire_intake_uploads (project_id, created_by, status)
      VALUES ('${project}', '${member.userId}', 'ready');
    INSERT INTO public.affaire_intake_documents
      (id, upload_id, created_by, file_name, size_bytes, storage_path, upload_status, classification_status, document_kind, classified_at)
      SELECT '${document}', id, created_by, 'dpgf-fictif.xlsx', 20, project_id || '/dpgf.xlsx', 'uploaded', 'classified', 'dpgf', now()
      FROM public.affaire_intake_uploads WHERE project_id = '${project}';
    COMMIT;`);
  const read = async () => {
    const response = await apiRequest<{ data: { affaires: Array<{ lines: Array<{ updatedAt: string; completionKeys?: string[] }> }> } }>(
      browser, "GET", "/api/affaires/analysis-progress");
    expect(response.status).toBe(200);
    return response.body.data.affaires[0].lines[0];
  };
  const before = await read();
  await querySql(`UPDATE public.affaire_intake_documents SET document_priority = 'primary' WHERE id = '${document}';`);
  const after = await read();
  expect(after.updatedAt).toBe(before.updatedAt);
  expect(after.completionKeys?.length).toBe(1);
  expect(after.completionKeys).toEqual(before.completionKeys);
});

armyTest("Analysis progress excludes archived jobs before paging", {
  session: "army", tags: ["critical", "affaires"],
}, async ({ app, browser, army }) => {
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PROGARCH" });
  const open = randomUUID(), archived = randomUUID(), openVersion = randomUUID(), archivedVersion = randomUUID();
  await app.open("/analysis-progress-probe");
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${member.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name) VALUES
      ('${open}', '${member.tenantId}', '${member.userId}', 'Affaire fictive lisible'),
      ('${archived}', '${member.tenantId}', '${member.userId}', 'Affaire fictive archivée');
    INSERT INTO public.estimate_versions (id, project_id, version_number, ${EMPTY_V3.columns}) VALUES
      ('${openVersion}', '${open}', 1, ${EMPTY_V3.values}), ('${archivedVersion}', '${archived}', 1, ${EMPTY_V3.values});
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status,
      created_at, completed_at, updated_at)
    SELECT ('10000000' || substr(gen_random_uuid()::text, 9))::uuid, '${member.tenantId}', '${open}', '${openVersion}',
      '${member.userId}', 'B', 'completed', now() - interval '2 hours', now() - interval '1 hour', now()
    FROM generate_series(1, 18);
    INSERT INTO public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status,
      created_at, completed_at, updated_at)
    SELECT ('f0000000' || substr(gen_random_uuid()::text, 9))::uuid, '${member.tenantId}', '${archived}', '${archivedVersion}',
      '${member.userId}', 'B', 'completed', now() - interval '1 hour', now() - interval '30 minutes', now()
    FROM generate_series(1, 34);
    UPDATE public.estimate_projects SET is_archived = true WHERE id = '${archived}';
    COMMIT;`);

  type Page = { data: { affaires: Array<{ id: string; lines: Array<{ id: string }> }>; nextCursor: string | null } };
  const path = "/api/affaires/analysis-progress";
  const first = await apiRequest<Page>(browser, "GET", path);
  expect(first.status).toBe(200);
  expect(first.body.data.affaires.map(({ id }) => id)).toEqual([open]);
  const firstIds = first.body.data.affaires.flatMap(({ lines }) => lines.map(({ id }) => id));
  expect(firstIds).toHaveLength(16);
  const cursor = first.body.data.nextCursor;
  if (!cursor) throw new Error("Expected a second page");
  const positions: Record<string, { id: string } | null> = JSON.parse(Buffer.from(cursor, "base64url").toString());
  expect(Object.values(positions).flatMap((value) => value ? [value.id] : [])).toEqual([firstIds.at(-1)]);

  const second = await apiRequest<Page>(browser, "GET", `${path}?cursor=${encodeURIComponent(cursor)}`);
  expect(second.status).toBe(200);
  expect(second.body.data.affaires.map(({ id }) => id)).toEqual([open]);
  const secondIds = second.body.data.affaires.flatMap(({ lines }) => lines.map(({ id }) => id));
  expect(secondIds).toHaveLength(2);
  expect(new Set([...firstIds, ...secondIds]).size).toBe(18);
  expect(second.body.data.nextCursor).toBeNull();
});

armyTest("Analysis progress bounds undated job history and keeps recently restarted work", {
  session: "army", tags: ["critical", "affaires"],
}, async ({ app, browser, army }) => {
  const member = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PROGOLD" });
  const project = randomUUID(), version = randomUUID();
  const restarted = randomUUID(), dormant = randomUUID(), recentEnd = randomUUID(), oldEnd = randomUUID();
  await app.open("/analysis-progress-probe");
  await querySql(`BEGIN;
    UPDATE public.feature_flags SET enabled = true WHERE tenant_id = '${member.tenantId}' AND flag_key = 'TAKEOFF_MODULE_ENABLED';
    INSERT INTO public.estimate_projects (id, tenant_id, user_id, name)
      VALUES ('${project}', '${member.tenantId}', '${member.userId}', 'Affaire fictive historique');
    INSERT INTO public.estimate_versions (id, project_id, version_number, ${EMPTY_V3.columns}) VALUES ('${version}', '${project}', 1, ${EMPTY_V3.values});
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status, created_at, updated_at)
    SELECT id::uuid, '${member.tenantId}', '${project}', '${version}', '${member.userId}', 'B', status::public.takeoff_job_status,
      now() - interval '2 years', now() - age::interval
    FROM (VALUES ('${restarted}', 'pending', '1 hour'), ('${dormant}', 'pending', '8 days'),
      ('${recentEnd}', 'completed', '1 hour'), ('${oldEnd}', 'completed', '2 years')) jobs(id, status, age);
    COMMIT;`);
  const result = await apiRequest<{ data: { affaires: Array<{ lines: Array<{ id: string; state: string }> }> } }>(
    browser, "GET", "/api/affaires/analysis-progress");
  expect(result.status).toBe(200);
  const states = Object.fromEntries(result.body.data.affaires.flatMap(({ lines }) => lines.map(({ id, state }) => [id, state])));
  expect(states).toEqual({ [restarted]: "waiting", [recentEnd]: "finished" });
});
