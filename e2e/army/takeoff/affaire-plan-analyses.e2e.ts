import { planActions, planHistory } from "./plan-sheet-actions";
import { createHash, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { expect } from "e2e";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { buildPlanFileStoragePath, sanitizePlanPdfFilename } from "@/lib/takeoff/plan-file-display-name";
import { getPreparationPlanSourceVersion } from "@/lib/takeoff/preparation-sources";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

import { armyTest, recordEvidence } from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { acceptElsewhere, seedPublishedItemTable, type SeededAnswer } from "./item-table-support";
import { activateOwnedPlanDispatch,deactivateOwnedPlanDispatch } from "./plan-dispatch-support";
import { map, pipeFixture, PIPE_SHEET } from "./pipe-trace-fixture";
import { fictionalSendPlanPdf, seedItemSendAffaire } from "./poste-send-support";
import { ownedWorkerHostId, ownedWorkerSelection, signUpWorkerOwner } from "./worker-support";

// Lot 3, « Centre d'activité et revue anticipée »: plan A is reviewed while plan B is read and plan C waits, without a
// manual reload, from one light read of the affaire's launch requests. The request and its analyses are written as the
// dispatcher of lot 3 writes them (manifest of format 2, one job per plan) and lot 2's grouped request as its admission
// writes it (format 1): fixtures on the owned stack, with the triggers off, since the dispatcher is not on main yet. What
// this proves is what a member sees and what the page reads. Fictional PDFs; no AI call, no e-mail, no worker.

const NAMES = { a: "P-201_RDC.pdf", b: "P-202_R+1.pdf", c: "P-203_R+2.pdf", d:"P-204_SS1.pdf" } as const;
type Plan = keyof typeof NAMES;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const literal = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

function ownedLocalClient() {
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const workerKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  if (process.env.E2E_ARMY_TAKEOFF_WORKER !== "1" || !["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname)
    || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST || !workerKey) {
    throw new Error("An owned local worker stack is required.");
  }
  return createClient(backend.origin, workerKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function buildPlanPdf(label: string, pages: number) {
  const doc = await PDFDocument.create();
  doc.setTitle("ARMY plan fictif");
  doc.setCreationDate(new Date("2026-01-01T00:00:00Z"));
  doc.setModificationDate(new Date("2026-01-01T00:00:00Z"));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= pages; page += 1) {
    const sheet = doc.addPage([1190.55, 841.89]);
    sheet.drawLine({ start: { x: 200, y: 500 }, end: { x: 600, y: 500 }, thickness: 1 });
    sheet.drawText(`${label} · feuille ${page}`, { x: 980, y: 160, size: 9, font });
  }
  return doc.save({ useObjectStreams: false });
}

armyTest("TKPA01 plan A is reviewed while plan B is read and C waits, without a reload: one light poll, no read per plan, readers without actions", {
  session: "army", trace: "off", tags: ["critical", "takeoff-worker", "local"], timeout: 300_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await ui.app.open("/dashboard/affaires");
  const owner = await signUpWorkerOwner(ui, "APA");
  const { tenantId, userId } = owner;
  const setup = ownedLocalClient();
  expect((await setup.from("feature_flags").upsert({tenant_id:tenantId,flag_key:"TAKEOFF_HAND_ANALYSIS_ENABLED",enabled:false},
    {onConflict:"tenant_id,flag_key"})).error).toBeNull();
  const projectId = randomUUID();
  const planSetId = randomUUID();
  const ids = { a: randomUUID(), b: randomUUID(), c: randomUUID(),d:randomUUID() } as Record<Plan, string>;
  const jobs = { a: randomUUID(), b: randomUUID(), c: randomUUID(), grouped: randomUUID(), olderA: randomUUID() };
  const requestId = randomUUID();
  const olderId = randomUUID();
  const earlierAttemptId = randomUUID();
  const host = await ownedWorkerHostId();

  expect((await setup.from("estimate_projects").insert({ id: projectId, tenant_id: tenantId, user_id: userId,
    name: `${ui.army.runPrefix} plans en lecture` })).error).toBeNull();
  expect((await setup.from("plan_sets").insert({ id: planSetId, tenant_id: tenantId, project_id: projectId, name: "Plans fictifs" })).error).toBeNull();
  (ui.army.ownedPlanSets ??= []).push({ projectId, planSetId, tenantId });
  (ui.army.ownedTakeoffAffaires ??= []).push(projectId);
  const pageCounts: Record<Plan, number> = { a: 7, b: 1, c: 1, d:1 };
  const sources: Record<Plan, TakeoffPreparationSource> = {} as Record<Plan, TakeoffPreparationSource>;
  for (const plan of ["a", "b", "c","d"] as const) {
    const bytes = await buildPlanPdf(NAMES[plan], pageCounts[plan]);
    // Stored as the application stores an upload: a sanitized name at the path its identity gives (the location reader
    // reads no other), the name the member gave in its metadata.
    const storedName = sanitizePlanPdfFilename(NAMES[plan]);
    const filePath = buildPlanFileStoragePath({ tenantId, setId: planSetId, fileId: ids[plan], fileName: storedName });
    expect((await setup.storage.from("plan-files").upload(filePath, bytes, { contentType: "application/pdf" })).error).toBeNull();
    const row = await setup.from("plan_files").insert({ id: ids[plan], tenant_id: tenantId, plan_set_id: planSetId, file_name: storedName,
      file_path: filePath, file_type: "application/pdf", file_size_bytes: bytes.length, page_count: pageCounts[plan],
      metadata: { original_file_name: NAMES[plan] } })
      .select("id,plan_set_id,file_path,file_name,file_size_bytes,file_hash,page_count,updated_at").single();
    expect(row.error).toBeNull();
    sources[plan] = { document_id: ids[plan], document_name: NAMES[plan], kind: "plan", revision: "A",
      source_version: getPreparationPlanSourceVersion(row.data!), content_hash: sha256(bytes), pages: plan === "a" ? [2, 7] : [1],
      active: true, confirmed: true, plan_set_id: planSetId, file_path: filePath, page_count: pageCounts[plan], logical_document_id: null,
      source_updated_at: row.data!.updated_at, mime_type: "application/pdf", page_triage: null };
  }
  const confirmedAt = new Date().toISOString();
  const snapshotOf = (plans: Plan[], basis: "dimensioned" | "documented" = "dimensioned") => {
    const preparation = createEmptyTakeoffPreparation({ estimateVersionId: null });
    preparation.objective = basis === "documented" ? "extract_quantities" : "measure_length";
    preparation.objective_confirmed = true;
    preparation.scope = { ...preparation.scope, lots: ["Plomberie"], networks: ["EF"], confirmed: true };
    preparation.sources = plans.map((plan) => sources[plan]);
    preparation.conventions = { unit: "m", measurement_basis: basis, calibration: null, purchase: null, confirmed: true };
    preparation.destination = { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true };
    preparation.processing = { level: "C", provider: "chatgpt" };
    return createTakeoffPreparationSnapshot({ preparation, revision: 1, confirmedAt, confirmedBy: userId });
  };
  const selection = await ownedWorkerSelection();
  const entry = (plan: Plan) => ({ entry_key: ids[plan], name: NAMES[plan], logical_id: ids[plan], intake_document_id: null,
    plan_file_id: ids[plan], generation: null, content_sha256: sources[plan].content_hash, pages: sources[plan].pages,
    page_count: pageCounts[plan] });
  const common = { intent: "initial", order: { kind: "free_extraction", version: 1, list: null }, references: [],
    preparation: { revision: 1, rule_version: 1 }, budget: { tokens: 400_000, cost_cents: 2_500 },
    coverage: { plans_retained: 3, plans_omitted: [], references_omitted: [] } };
  // Format 2, as buildTakeoffPlanLaunchManifest seals it: one unit per plan, in the order of their names.
  const perPlan = { ...common, format_version: 2, dispatch: { order: "display_name", version: 1 }, plans: (["a", "b", "c"] as const).map(entry),
    units: (["a", "b", "c"] as const).map((plan, index) => ({ key: `plan:${ids[plan]}`, ordinal: index + 1, plans: [ids[plan]],
      pages: sources[plan].pages, page_count: pageCounts[plan], budget: { tokens: 133_334, cost_cents: 834 } })) };
  const earlierAttempt = { ...perPlan, plans: [entry("a")], units: [perPlan.units[0]] };
  // Format 1, lot 2's admission: one grouped unit holding the three plans.
  const grouped = { ...common, format_version: 1, plans: (["a", "b", "c"] as const).map(entry),
    units: [{ key: "grouped", plans: (["a", "b", "c"] as const).map((plan) => ids[plan]) }] };

  const at = (minutesAgo: number) => `clock_timestamp() - interval '${minutesAgo} minutes'`;
  const job = (id: string, unitKey: string, request: string, plans: Plan[], state: "completed" | "processing" | "pending", started: number) => `
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, created_by, level, status, execution_provider, execution_host_id,
  processing_strategy, source_file_name, launch_request_id, launch_unit_key, preparation_snapshot, created_at, started_at, completed_at,
  analysis_outcome, analysis_finished_at, analysis_completion_event_id, updated_at)
values ('${id}', '${tenantId}', '${projectId}', '${planSetId}', '${userId}', 'C', '${state}', 'chatgpt_local', '${host}', 'sync',
  '${plans.length === 1 ? NAMES[plans[0]] : "Plans fictifs.pdf"}', '${request}', '${unitKey}', ${literal(snapshotOf(plans, request === olderId ? "documented" : "dimensioned"))}, ${at(started + 1)},
  ${state === "pending" ? "null" : at(started)}, ${state === "completed" ? at(started - 1) : "null"},
  ${state === "completed" ? "'success'" : "null"}, ${state === "completed" ? at(started - 1) : "null"},
  ${state === "completed" ? "gen_random_uuid()" : "null"}, ${state === "completed" ? at(started - 1) : at(started)});`;
  const items = (jobId: string, plan: Plan, pages: number[]) => {
    const resultId = randomUUID();
    return `
insert into public.takeoff_results (id, tenant_id, job_id, extracted_json, provider_meta, tables, warnings)
values ('${resultId}', '${tenantId}', '${jobId}', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb);
${pages.map((page, index) => `insert into public.takeoff_items (id, tenant_id, job_id, result_id, designation, quantity, unit, confidence,
  evidence, source_file_name, source_page, metadata)
values ('${randomUUID()}', '${tenantId}', '${jobId}', '${resultId}', 'ARMY vanne ${plan.toUpperCase()}${index + 1}', ${index + 2}, 'u', 0.93,
  'Vanne repérée page ${page}', '${NAMES[plan]}', ${page},
  jsonb_build_object('source_document', jsonb_build_object('kind', 'plan_file', 'plan_file_id', '${ids[plan]}')));`).join("\n")}`;
  };
  const request = (id: string, input: { origin: "automatic" | "manual"; manifest: unknown; plans: Plan[]; created: number; closed: boolean }) => `
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, command_digest, state, confirmed_by, payer_id,
  mandate_kind, execution_host_id, mandate_selection, mandated_at, mandate_revision, manifest, manifest_digest, preparation_snapshot,
  units_expected, units_succeeded, token_budget, cost_budget_cents, outcome, completion_event_id, created_at, updated_at, evaluated_at,
  admitted_at, closed_at)
values ('${id}', '${tenantId}', '${projectId}', '${input.origin}', '${input.origin === "automatic" ? "initial" : "reread_plans"}',
  '${input.origin === "automatic" ? id : randomUUID()}', ${input.origin === "automatic" ? "null" : `'${"d".repeat(64)}'`},
  '${input.closed ? "closed" : "admitted"}', '${userId}', '${userId}', '${input.origin === "automatic" ? "confirmation" : "command"}', '${host}',
  ${literal(selection)}, ${at(input.created)}, 1, ${literal(input.manifest)}, '${sha256(Buffer.from(JSON.stringify(input.manifest)))}',
  ${literal(snapshotOf(input.plans, id === olderId ? "documented" : "dimensioned"))}, ${(input.manifest as { units: unknown[] }).units.length}, ${input.closed ? 1 : 0}, 400000, 2500,
  ${input.closed ? "'success'" : "null"}, ${input.closed ? "gen_random_uuid()" : "null"}, ${at(input.created)}, ${at(input.created)},
  ${at(input.created)}, ${at(input.created)}, ${input.closed ? at(input.created - 5) : "null"});`;
  const archived = Array.from({ length: 6 }, (_, index) => {
    const age = 700 + index;
    return `
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, created_by, level, status, execution_provider, execution_host_id,
  processing_strategy, source_file_name, preparation_snapshot, created_at, started_at, completed_at, updated_at)
values ('${randomUUID()}', '${tenantId}', '${projectId}', '${planSetId}', '${userId}', 'C', 'completed', 'chatgpt_local', '${host}', 'sync',
  'Ancienne lecture ${index + 1}.pdf', ${literal(snapshotOf(["a"]))}, ${at(age)}, ${at(age)}, ${at(age - 1)}, ${at(age - 1)});`;
  }).join("\n");
  await querySql(`begin;
set local session_replication_role = replica;
insert into public.takeoff_preparations(tenant_id,project_id,revision,draft,confirmed_snapshot,confirmed_at,confirmed_by,updated_by)
values ('${tenantId}','${projectId}',2,${literal(snapshotOf(["a","b","c"]).preparation)},${literal({...snapshotOf(["a","b","c"]),preparation_revision:2})},clock_timestamp(),'${userId}','${userId}');
${archived}
${request(olderId, { origin: "manual", manifest: grouped, plans: ["a", "b", "c"], created: 600, closed: true })}
${job(jobs.grouped, "grouped", olderId, ["a", "b", "c"], "completed", 599)}
${items(jobs.grouped, "a", [2])}
${request(earlierAttemptId, { origin: "manual", manifest: earlierAttempt, plans: ["a"], created: 500, closed: true })}
${job(jobs.olderA, `plan:${ids.a}`, earlierAttemptId, ["a"], "completed", 499)}
${request(requestId, { origin: "automatic", manifest: perPlan, plans: ["a", "b", "c"], created: 10, closed: false })}
${job(jobs.a, `plan:${ids.a}`, requestId, ["a"], "completed", 9)}
${items(jobs.a, "a", [2, 7])}
${job(jobs.b, `plan:${ids.b}`, requestId, ["b"], "processing", 1)}
${job(jobs.c, `plan:${ids.c}`, requestId, ["c"], "pending", 10)}
commit;`);
  const auditCount = async () => Number((await querySql(`select count(*) from public.audit_logs where tenant_id = '${tenantId}';`))[0]);
  const auditsBefore = await auditCount();

  // Every read of the page's own API, by kind: the affaire's takeoff marker, the light read, the list of analyses, and a
  // job's detail (read per plan).
  const reads: Array<{ at: number; kind: "marker" | "light" | "list" | "detail" | "other" }> = [];
  await ui.browser.route(/\/api\/takeoff\//, async (route) => {
    const url = new URL(route.request.url);
    if (route.request.method === "GET") {
      reads.push({ at: Date.now(), kind: url.pathname === "/api/takeoff/activity-center/marker" ? "marker"
        : url.pathname === "/api/takeoff/activity-center/requests" && url.searchParams.get("view") === "current"
          ? "light" : url.pathname === "/api/takeoff/activity-center" ? "list"
            : /^\/api\/takeoff\/jobs\/[0-9a-f-]{36}$/.test(url.pathname) ? "detail" : "other" });
    }
    return route.fallback();
  });
  const count = (kind: (typeof reads)[number]["kind"]) => reads.filter((read) => read.kind === kind).length;
  await activateOwnedPlanDispatch();
  try {
  const table = ui.screen.getByRole("table", "Plans du métré", { exact:true });
  const row = (plan: Plan) => table.getByRole("row").filter({hasText:NAMES[plan]});
  const open = (plan: Plan) => row(plan).getByRole("link","Ouvrir le plan",{exact:true});
  await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff`);
  await expect(table.getByRole("row")).toHaveCount(5);
  await expect(table.getByRole("row").nth(1)).toContainText(NAMES.d);
  await expect(row("d")).toContainText("Jamais analysé");
  await expect(row("d").getByRole("button","Analyser ce plan",{exact:true})).toBeVisible();
  await expect(row("d").getByText("Mesurer ce plan à la main",{exact:true})).toHaveCount(0);
  await expect(row("a")).toContainText("Réglages modifiés depuis cette analyse");
  await expect(row("a")).toContainText("Analysé le");
  await expect(open("a")).toHaveAttribute("href",new RegExp(jobs.a));
  for (const [plan, stage] of [["b", "Traitement en cours"], ["c", "En file d’attente"]] as const) {
    await expect(row(plan).getByText(stage, { exact: true })).toBeVisible();
    await expect(open(plan)).toHaveAttribute("href",new RegExp(jobs.grouped + ".*planLu=" + ids[plan]));
  }
  const history = await planHistory(ui.screen, NAMES.a);
  await expect(history.getByRole("link","Consulter cette lecture",{exact:true}).first()).toBeVisible();
  await history.getByText("Détails de la lecture",{exact:true}).first().click();
  await expect(history).toContainText("2 ligne(s) extraite(s)");
  await history.getByRole("button", "Fermer", { exact: true }).click();
  await expect(history).toBeHidden();
  await ui.browser.setViewport({width:390,height:844});
  expect(await ui.browser.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await ui.browser.setViewport({width:1280,height:800});
  const screenshotRunning = await ui.app.screenshot("takeoff-plans-running");
  const markerBefore = count("marker");
  await expect.poll(() => count("marker"),{timeout:40000}).toBeGreaterThan(markerBefore);
  await querySql(`begin;
set local session_replication_role = replica;
update public.takeoff_jobs set status='failed',error_code='AI_PROVIDER',analysis_outcome='failure',analysis_completion_event_id=gen_random_uuid(),
  analysis_finished_at=clock_timestamp(),updated_at=clock_timestamp() where id='${jobs.b}';
commit;`);
  await expect(row("b").getByText("Le service d’analyse n’a pas pu terminer le métré.", { exact: true }))
    .toBeVisible({ timeout: 40000 });
  await expect(row("b")).not.toContainText("Traitement en cours");
  await expect(row("c")).toContainText("En file d’attente");
  await expect(open("b")).toHaveAttribute("href",new RegExp(jobs.grouped));
  const actions = await planActions(ui.screen, NAMES.b);
  await expect(actions.getByText("Mesurer ce plan à la main",{exact:true})).toHaveCount(0);
  await actions.getByRole("menuitem","Relancer ce plan",{exact:true}).click();
  const dialog = ui.screen.getByRole("dialog","Relancer ce plan",{exact:true});
  await dialog.getByLabel(/Consigne du chiffreur/).fill("Vérifier les colonnes.");
  await dialog.getByRole("button","Repartir des réglages de l’affaire",{exact:true}).click();
  await expect(dialog.getByLabel(/Consigne du chiffreur/)).toHaveValue("");
  await dialog.getByRole("button","Annuler",{exact:true}).click();
  await open("a").click();
  await expect(ui.browser).toHaveURL(new RegExp(jobs.a));
  const screenshotReview = await ui.app.screenshot("takeoff-review-plan");
  await ui.app.open(takeoffReviewHref({ projectId, jobId: jobs.a, targeted:true }));
  await expect(ui.screen.getByRole("heading","Revue ciblée",{exact:true})).toBeVisible({timeout:60000});
  const reader = await signUpWorkerOwner(ui,"APR");
  await querySql(`update public.tenant_memberships set is_default=false where user_id='${reader.userId}';
    insert into public.tenant_memberships (tenant_id,user_id,role,is_default) values ('${tenantId}','${reader.userId}','director',true);`);
  await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff`);
  await expect(open("b")).toHaveAttribute("href",new RegExp(jobs.grouped));
  const readerActions = await planActions(ui.screen, NAMES.b);
  await expect(readerActions.getByRole("menuitem","Relancer ce plan",{exact:true})).toHaveCount(0);
  await expect(table.getByRole("button","Relancer ce plan",{exact:true})).toHaveCount(0);
  // Before immutable manifests, the path names only the first PDF. The other PDF is attested by its observation.
  await querySql(`begin;
    set local session_replication_role=replica;
    update public.takeoff_jobs set preparation_snapshot=null,launch_request_id=null,launch_unit_key=null,
      source_file_path=(select file_path from public.plan_files where id='${ids.a}') where id='${jobs.grouped}';
    update public.plan_files set created_at=clock_timestamp()-interval '1 day' where id='${ids.c}';
    insert into public.takeoff_items (id,tenant_id,job_id,result_id,designation,quantity,unit,source_file_name,source_page,metadata)
      select gen_random_uuid(),tenant_id,job_id,id,'Vanne fictive ouest',2,'u','${NAMES.b}',1,
        jsonb_build_object('source_document',jsonb_build_object('kind','plan_file','plan_file_id','${ids.b}'))
      from public.takeoff_results where job_id='${jobs.grouped}';
    commit;`);
  await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff`);
  await expect(row("c")).toContainText("Couverture des anciennes lectures inconnue");
  await expect(open("b")).toHaveAttribute("href",new RegExp(jobs.grouped + ".*planLu=" + ids.b));
  await open("b").click();
  await expect(ui.screen.getByText("Plan sélectionné", {exact:false})).toContainText(NAMES.b);
  expect(await auditCount()).toBe(auditsBefore);
  await recordEvidence(ui.army,"TKPA01-plan-analyses",{projectId,requestId, screenshots:[screenshotRunning,screenshotReview]});
  } finally { await deactivateOwnedPlanDispatch(); }
});

armyTest("TKPA02 l’onglet Métrés distingue le suivi opérateur des résultats de la lecture IA", {
  session: "army", trace: "off", tags: ["critical", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army }) => {
  const owner = await signUpWorkerOwner({ app, screen, browser, army }, "APROG");
  const seed = (name: string, answers: SeededAnswer[]) => seedPublishedItemTable(owner, {
    name: `${army.runPrefix} ${name}`,
    labels: answers.map((_, index) => `Poste fictif ${index + 1}`),
    answers,
  });
  const empty = await seed("Métré sans poste mesuré", [
    ...Array<SeededAnswer>(12).fill("uncertain"), ...Array<SeededAnswer>(11).fill("not_found"),
  ]);
  const partial = await seed("Métré avec un poste mesuré", ["measured", "uncertain", "uncertain", "not_found"]);
  const reading = screen.getByRole("region", /^Lecture du /);
  const progress = reading.getByRole("progressbar", "Postes mesurés", { exact: true });
  const openReadingResults = () => reading.getByText("Résultats de la lecture IA", { exact: true }).click();
  const findings = reading.getByRole("link", "Voir les signalements", { exact: true });
  const counter = (label: string) => browser.locator(`main dt:text-is("${label}") + dd`);

  await app.open(`/dashboard/affaires/${empty.projectId}?view=takeoff`);
  const sheet = screen.getByRole("table","Plans du métré",{exact:true});
  const openAttempts = async () => {
    const history = await planHistory(screen);
    await history.getByRole("link","Consulter cette lecture",{exact:true}).first().click();
  };
  await expect(sheet.getByRole("cell","12",{exact:true})).toBeVisible();
  await openAttempts();
  await expect(counter("Plans lus")).toHaveText("1 / 1");
  await expect(counter("Postes à décider")).toHaveText("12");
  await expect(counter("Plans envoyés au devis")).toHaveText("0");
  await expect(reading.getByRole("link", /^Commencer la revue/)).toBeVisible();
  await expect(reading.getByRole("link", /^Reprendre la revue/)).toHaveCount(0);
  await expect(progress).toHaveCount(0);
  await expect(findings).toHaveCount(0);
  await openReadingResults();
  await expect(reading.getByRole("status").filter({ hasText: "0 mesuré · 12 à vérifier · 11 non mesurés" })).toBeVisible();
  await expect(progress).toHaveAttribute("value", "0");
  await expect(progress).toHaveAttribute("max", "23");
  await expect(reading.getByText(/^0\s+\/\s+23$/)).toBeVisible();
  const emptyScreenshot = await app.screenshot("takeoff-measured-zero");
  await expect(findings).toHaveAttribute("href", "#takeoff-review-points-heading");
  await findings.click();
  await expect(browser).toHaveURL(/#takeoff-review-points-heading$/);
  await expect(screen.getByRole("heading", "Postes à vérifier", { exact: true })).toBeFocused();

  await app.open(`/dashboard/affaires/${partial.projectId}?view=takeoff`);
  await expect(sheet.getByRole("cell","3",{exact:true})).toBeVisible();
  await openAttempts();
  // The measured IA answer still awaits the member, alongside the two uncertain answers.
  await expect(counter("Postes à décider")).toHaveText("3");
  await expect(progress).toHaveCount(0);
  await openReadingResults();
  await expect(reading.getByRole("status").filter({ hasText: "1 mesuré · 2 à vérifier · 1 non mesuré" })).toBeVisible();
  await expect(progress).toHaveAttribute("value", "1");
  await expect(progress).toHaveAttribute("max", "4");
  await expect(reading.getByText(/^1\s+\/\s+4$/)).toBeVisible();
  const partialScreenshot = await app.screenshot("takeoff-measured-partial");

  await acceptElsewhere(owner, partial.projectId, partial.itemIds[0]);
  await browser.reload();
  await expect(counter("Postes à décider")).toHaveText("2");
  await openReadingResults();
  await expect(progress).toHaveAttribute("value", "1");
  await expect(progress).toHaveAttribute("max", "4");

  await recordEvidence(army, "TKPA02-part-mesuree", { screenshots: [emptyScreenshot, partialScreenshot] });
});

armyTest("TKPA03 ouvre les preuves d’une lecture sur liste depuis les postes à vérifier", {
  session: "army", trace: "off", tags: ["critical", "local"], timeout: 150_000,
}, async ({ app, screen, browser, army }) => {
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "APREPER" });
  const pipe = "Conduite EF à vérifier";
  const pageOnly = "Gaine à vérifier sur la feuille";
  const unlocated = "Tronçon illisible";
  const pdfName = "P-202-fictif.pdf";
  const sheet = await pipeFixture();
  const vectors = sheet.vectors.filter(({ record }) => record.geometry.kind === "network");
  const seeded = await seedItemSendAffaire(owner, {
    name: `${army.runPrefix} Preuves de la lecture`, labels: [pipe, pageOnly, unlocated], unit: "m",
    plans: [
      { name: PIPE_SHEET.name, pdf: sheet.pdf, revision: PIPE_SHEET.revision,
        measures: { [pipe]: { outcome: "uncertain", quantity: 6, page: 2 }, [unlocated]: { outcome: "uncertain", quantity: null, page: null } },
        vectorSurfaces: vectors.map(vector => ({ ...vector, itemLabel: pipe })) },
      { name: pdfName, pdf: await fictionalSendPlanPdf(pdfName), measures: { [pageOnly]: { outcome: "uncertain", quantity: 2, page: 2 } } },
    ],
  });
  const summary = screen.getByRole("table", "Postes à vérifier", { exact: true });
  const link = (label: string) => summary.getByRole("link", label, { exact: true });
  const back = screen.getByRole("link", "Revenir aux analyses", { exact: true });
  const focus = browser.locator(`${map} [data-focus]`);

  await app.open(`/dashboard/affaires/${seeded.projectId}`);
  await screen.getByRole("navigation", "Navigation de l'affaire", { exact: true }).getByRole("link", "Métrés", { exact: true }).click();

  const plans = screen.getByRole("table","Plans du métré",{exact:true});
  const history = await planHistory(screen);
  await history.getByRole("link","Consulter cette lecture",{exact:true}).first().click();
  await expect(summary.getByRole("columnheader", "Plan", { exact: true })).toBeVisible();
  await expect(summary.getByRole("columnheader", "Quantité", { exact: true })).toHaveCount(0);
  await expect(summary.getByRole("row").filter({ hasText: pipe })).toContainText(PIPE_SHEET.name);
  await expect(summary.getByRole("row").filter({ hasText: pageOnly })).toContainText(pdfName);

  await link(pipe).click();
  await expect(screen.getByLabel(`${PIPE_SHEET.name} · page 2`, { exact: true })).toBeVisible();
  await expect(focus).toHaveAttribute("data-workshop-geometry", vectors[0]!.vectorId);
  await expect(browser.locator("[data-workshop-frame] canvas:not([hidden])").first()).toBeVisible();
  const answerId = await browser.evaluate(() => new URLSearchParams(location.search).get("pointAnalyse"));
  expect(answerId).toBeTruthy();
  expect(answerId).not.toBe(seeded.items[pipe]);
  const screenshotLocated = await app.screenshot("takeoff-list-geometry");

  await back.press("Enter");
  await expect(link(pipe)).toBeFocused();
  await link(pageOnly).press("Enter");
  const source = screen.getByRole("region", "PDF source de la preuve", { exact: true });
  await expect(source.getByRole("img", `${pdfName}, page 2`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(source).toContainText("Aucun emplacement repéré pour ce poste sur cette feuille.");
  await expect(focus).toHaveCount(0);
  const screenshotPageOnly = await app.screenshot("takeoff-list-page-without-geometry");

  await back.click();
  await expect(link(pageOnly)).toBeFocused();
  await link(unlocated).click();
  await expect(screen.getByText(`${unlocated} · Aucun emplacement repéré pour ce poste.`, { exact: true })).toBeVisible();
  await expect(source).toHaveCount(0);
  const screenshotMissing = await app.screenshot("takeoff-list-without-location");
  await browser.back();
  await expect(link(unlocated)).toBeFocused();
  await expect(browser).toHaveURL(/[?&]view=takeoff(?:&|$)/);

  await browser.setViewport({ width: 1280, height: 800 });
  await app.open(`/dashboard/affaires/${seeded.projectId}?view=takeoff`);
  const [plan] = seeded.plans;
  const reviewPlan = plans.getByRole("row").filter({hasText:plan.name}).getByRole("link","Ouvrir le plan",{exact:true});
  const pendingOnly = screen.getByRole("group", "Filtrer les plans", { exact: true })
    .getByRole("button", /^À vérifier/);
  const sort = screen.getByRole("combobox", "Trier les plans", { exact: true });
  await sort.selectOption({ value: "remaining" });
  await pendingOnly.click();
  await expect(pendingOnly).toHaveAttribute("aria-pressed", "true");
  await expect(reviewPlan).toHaveAttribute("href", /plansAVerifier%3D1%26triPlans%3Dpostes/);
  await reviewPlan.click();
  // From 64rem the review opens on its « Poste sélectionné » window alone: the list is a window of the rail at the right.
  const postesWindow = screen.getByRole("button", "Liste des postes", { exact: true });
  if (await postesWindow.getAttribute("aria-expanded") !== "true") await postesWindow.click();
  const postes = screen.getByRole("listbox", "Liste des postes", { exact: true });
  await postes.getByRole("option", /^Tronçon illisible/).click();
  const currentPoste = () => browser.evaluate(() => new URLSearchParams(location.search).get("poste"));
  await expect.poll(currentPoste).toBe(seeded.items[unlocated]);
  await screen.getByRole("navigation", "Fil d'Ariane", { exact: true })
    .getByRole("link", "Suivi des analyses", { exact: true }).click();
  await expect(plans).toBeVisible();
  await expect(reviewPlan).toBeFocused();
  await expect(pendingOnly).toHaveAttribute("aria-pressed", "true");
  await expect(sort).toHaveValue("remaining");
  // An interruption: the browser returns to the filtered sheet, with the last plan and poste ready to resume.
  await browser.reload();
  await expect(pendingOnly).toHaveAttribute("aria-pressed", "true");
  const resume = screen.getByRole("link", /^Reprendre /).filter({ hasText: plan.name });
  await expect(resume).toHaveAttribute("href", new RegExp(`posteRepris=${seeded.items[unlocated]}`));
  await expect(sort).toHaveValue("remaining");
  await expect(resume).toContainText(unlocated);
  await expect(resume).toContainText(/postes? à vérifier/);
  const screenshotFilter = await app.screenshot("takeoff-pending-resume");
  await resume.click();
  // A saved position uses a soft resume hint; the reader checks that this poste still belongs to the plan.
  await expect.poll(async () => new URL(await browser.url()).searchParams.get("posteAnalyse")).toBe(plan.jobId);
  await expect(screen.getByRole("complementary", "Preuve et décisions du poste", { exact: true })
    .getByRole("heading", unlocated, { exact: true })).toBeVisible();
  const screenshotResumed = await app.screenshot("takeoff-resume-saved-poste");
  await recordEvidence(army, "TKPA03-preuves-liste", { screenshots: [screenshotLocated, screenshotPageOnly, screenshotMissing, screenshotFilter, screenshotResumed] });
});
