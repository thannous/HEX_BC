import { createHash, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect } from "e2e";

import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { getPreparationPlanSourceVersion } from "@/lib/takeoff/preparation-sources";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

import type { TakeoffJobDetailResponse } from "@/lib/takeoff/job-response-contracts";

import { apiRequest, armyTest, recordEvidence, saveLineEditsWithShortcut, setLineCoreValues} from "../critical/fixtures";
import { waitForAutoSave } from "../critical/wait-for-auto-save";
import { querySql } from "../local/calculation-gate-support";
import { setTenantCalcPolicy } from "../local/engine-v3-persistence-support";
import { launchOwnedPlans } from "./affaire-admission-support";
import { readOwnedPlanJobs } from "./plan-dispatch-support";
import { ownedWorkerSelection, signUpWorkerOwner, startOwnedWorker, type WorkerOwner, type WorkerUi } from "./worker-support";
import { ZONE_PLANS, buildZonePlanPdf } from "./zone-plans-fixture";

// Lot 2 M2, fix round 1: what an estimator confirms when sending a takeoff of an affaire is what the estimate holds,
// through the real screens. TKAW03 (points 5, 6, 10): plan A sends 3 washbasins to a first draft of engine 3, the
// estimator types a price, plan B adds its 2 to that line (3 → 5, the price unchanged), then a takeoff that reads plan
// B's page again finds that page in the estimate: the estimator keeps both measures, sees what that gives, replaces
// instead (5 → 7) and confirms; each receipt names the line changed and its real target. TKAW04 (point 4): takeoff A
// sent to a first draft, the draft copied (A stays on the version it was applied to, carried over to the copy), takeoff
// B of the next zone sent to the copy: its duplicate with A is found only against that destination and shown before the
// administrator confirms (a zone duplicate is a recommended control, not a blocker), counted once then put back; the first
// zone is then read again and sent to the copy in A's place, which leaves the band to count once (#1673: A, out of the
// estimate, was still compared, and the band was counted twice with no way to settle it). Written before the fix: red on
// 986aea27 (B's page was not found, historical and copied drafts compared nothing, the preview showed the measures, not the
// lines). TKAW05 (a follow-up of the send): takeoff B of zone Z2 reads a PE gas run whose technical failure the member
// accepted with a justification; sent to a copy that carries takeoff A of zone Z1, its overlap with A is found, which by
// itself only recommends a check, but it is a failure the acceptance did not cover: the line is no longer accepted and its
// technical failure blocks it again. An engineer is told why and offered no forcing; an administrator forces it with a
// coded reason and a justification, and the audit row and the receipt hold them. Fictional plans and values only.

const options = { session: "army", trace: "off" as const, tags: ["critical", "takeoff-worker", "local"], timeout: 300_000 };
const SEND = "Envoyer au tableau de chiffrage";
const SEND_DIALOG = "Envoyer le métré au devis";
// The confirmation says what goes where: « Créer le devis et y envoyer 2 lignes », « Envoyer 1 ligne dans V1 ».
const CREATE_AND_SEND = /^Créer le devis et y envoyer \d+ lignes?$/;
const CONFIRM_SEND = /^Envoyer \d+ lignes? dans /;
const LINES = "Lignes du devis après l’envoi";
const PAGES = "Pages déjà au devis";

type Plan = { planSetId: string; planFileId: string; fileName: string; row: { id: string; plan_set_id: string; file_path: string;
  file_name: string; file_size_bytes: number; file_hash: string | null; page_count: number; updated_at: string }; hash: string };
type Affaire = { owner: WorkerOwner; projectId: string; setup: SupabaseClient };

async function affaire(ui: WorkerUi, tag: string, name: string): Promise<Affaire> {
  await ui.app.open("/dashboard/affaires");
  const owner = await signUpWorkerOwner(ui, tag);
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const workerKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  if (process.env.E2E_ARMY_TAKEOFF_WORKER !== "1" || !["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname)
    || backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST || !workerKey) {
    throw new Error("An owned local worker stack is required.");
  }
  const setup = createClient(backend.origin, workerKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const projectId = randomUUID();
  expect((await setup.from("estimate_projects").insert({ id: projectId, tenant_id: owner.tenantId, user_id: owner.userId,
    name: `${ui.army.runPrefix} ${name}` })).error).toBeNull();
  (ui.army.ownedTakeoffAffaires ??= []).push(projectId);
  return { owner, projectId, setup };
}

async function plan(ui: WorkerUi, { owner, projectId, setup }: Affaire, setName: string, fileName: string, bytes: Uint8Array): Promise<Plan> {
  const planSetId = randomUUID();
  const planFileId = randomUUID();
  const filePath = `${owner.tenantId}/${planSetId}/${planFileId}/${fileName}`;
  expect((await setup.from("plan_sets").insert({ id: planSetId, tenant_id: owner.tenantId, project_id: projectId, name: setName })).error).toBeNull();
  expect((await setup.storage.from("plan-files").upload(filePath, bytes, { contentType: "application/pdf" })).error).toBeNull();
  const row = await setup.from("plan_files").insert({ id: planFileId, tenant_id: owner.tenantId, plan_set_id: planSetId, file_name: fileName,
    file_path: filePath, file_type: "application/pdf", file_size_bytes: bytes.length, page_count: 1 })
    .select("id,plan_set_id,file_path,file_name,file_size_bytes,file_hash,page_count,updated_at").single();
  expect(row.error).toBeNull();
  (ui.army.ownedPlanSets ??= []).push({ projectId, planSetId, tenantId: owner.tenantId });
  return { planSetId, planFileId, fileName, row: row.data as unknown as Plan["row"], hash: createHash("sha256").update(bytes).digest("hex") };
}

/** A takeoff of the affaire: its preparation confirmed on this plan at this revision, admitted, read by the owned worker. */
async function launch(ui: WorkerUi, seed: Affaire, source: Plan, revision: number, worker: { vectors: boolean; rules: boolean;
  providerItems?: Array<{ designation: string; quantity: number; unit: string; source_page: number; confidence: number; evidence: string }> }) {
  const { owner, projectId, setup } = seed;
  const preparation = createEmptyTakeoffPreparation({ estimateVersionId: null });
  // No list of items: the automatic method, as the options seal it.
  preparation.measurement_method = { kind: "automatic", list_revision: 0 };
  preparation.objective = "measure_length";
  preparation.objective_confirmed = true;
  preparation.scope = { ...preparation.scope, lots: ["Plomberie"], networks: ["EF"], confirmed: true };
  preparation.sources = [{ document_id: source.planFileId, document_name: source.fileName, kind: "plan", revision: "A",
    source_version: getPreparationPlanSourceVersion(source.row), content_hash: source.hash, pages: [1], active: true, confirmed: true,
    plan_set_id: source.planSetId, file_path: source.row.file_path, page_count: 1, logical_document_id: null,
    source_updated_at: source.row.updated_at, mime_type: "application/pdf", page_triage: null }];
  preparation.conventions = { unit: "m", measurement_basis: "dimensioned", calibration: null, purchase: null, confirmed: true };
  preparation.destination = { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true };
  preparation.processing = { level: "C", provider: "chatgpt" };
  const confirmedAt = new Date().toISOString();
  // A confirmation pins the member's ChatGPT selection; the admission script connects this profile on the worker host.
  const snapshot = { ...createTakeoffPreparationSnapshot({ preparation, revision, confirmedAt, confirmedBy: owner.userId }),
    execution_selection: await ownedWorkerSelection() };
  expect((await setup.from("takeoff_preparations").upsert({ tenant_id: owner.tenantId, project_id: projectId, revision, draft: preparation,
    confirmed_snapshot: snapshot, confirmed_at: confirmedAt, confirmed_by: owner.userId, updated_by: owner.userId },
    { onConflict: "tenant_id,project_id" })).error).toBeNull();
  // After the first, a launch names its plan and the analysis it extends.
  const earlier = (await readOwnedPlanJobs(projectId)).at(-1);
  const { jobs: [{ id: jobId }] } = await launchOwnedPlans(owner, { projectId, planSetId: source.planSetId, revision,
    ...(earlier && { after: { jobId: earlier.id, planFileIds: [source.planFileId] } }) });
  const completed = await startOwnedWorker(ui, { projectId, versionId: null }, jobId, "success", { owner, ...worker }).done;
  return { jobId, items: completed.items };
}

type Item = TakeoffJobDetailResponse["items"]["data"][number];

/**
 * The review's own choice of quantity sources (as quantity-rules.e2e.ts makes it): the vector EF line of a zone plan is
 * an excluded alternative of the controlled provider's stub lines; the estimator includes it and sets the stubs aside.
 */
async function retainVectorLine(ui: WorkerUi, jobId: string, designation: string = ZONE_PLANS.designation) {
  const read = await apiRequest<{ ok: boolean; data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}?items_limit=200`);
  expect([read.status, read.body.ok]).toEqual([200, true]);
  const items = read.body.data.items.data;
  const ef = items.find((item) => item.designation === designation) as Item;
  expect(ef).toMatchObject({ is_excluded: true });
  const stubs = items.filter((item) => item.designation === "ARMY worker pipe" || item.designation === "ARMY worker valve");
  const patched = await apiRequest<{ ok: boolean; data: { results: Array<{ item_id: string; success: boolean }> } }>(ui.browser, "PATCH",
    `/api/takeoff/jobs/${jobId}/items`, { items: [{ item_id: ef.id, updated_at: ef.updated_at, fields: { is_excluded: false } },
      ...stubs.map((stub) => ({ item_id: stub.id, updated_at: stub.updated_at,
        fields: { is_excluded: true, exclusion_reason: "Ligne du fournisseur fictif, sans réseau." } }))] });
  expect([patched.status, patched.body.ok, patched.body.data.results.every((result) => result.success)]).toEqual([200, true, true]);
  return ef;
}

async function openSend(ui: WorkerUi, projectId: string, jobId: string) {
  await ui.app.open(takeoffReviewHref({ projectId, jobId }));
  await ui.screen.getByRole("button", SEND, { exact: true }).click();
  const dialog = ui.screen.getByRole("dialog", SEND_DIALOG, { exact: true });
  await expect(dialog.getByRole("region", "Contenu de l’envoi", { exact: true })).toBeVisible({ timeout: 30_000 });
  return dialog;
}

/** Confirms, lands in the estimate table of the version the receipt names, and returns that version. */
async function confirmAndLand(ui: WorkerUi, dialog: Awaited<ReturnType<typeof openSend>>, button: RegExp, jobId: string) {
  await dialog.getByRole("button", button).click();
  await expect(ui.browser).toHaveURL(/\/dashboard\/estimates\/[0-9a-f-]{36}\/edit/, { timeout: 60_000 });
  const [versionId] = await querySql(`select target_version_id from public.takeoff_send_receipts where job_id = '${jobId}';`);
  await expect(ui.browser).toHaveURL(new RegExp(`/dashboard/estimates/${versionId}/edit`));
  return versionId;
}

async function receiptOf(jobId: string) {
  const [row] = await querySql(`select jsonb_build_object('result', r.result, 'parts', r.write_plan -> 'parts')
    from public.takeoff_send_receipts r where r.job_id = '${jobId}';`);
  return JSON.parse(row) as { result: { lines_created: string[]; lines_changed: string[]; lines_removed: Array<{ id: string }>;
    sections_changed: string[]; outcome: { lines: Array<{ change: string; quantity: number; quantity_before: number | null }> } };
    parts: Array<{ takeoff_item_id: string; estimate_item_id: string; section_id: string; target: { kind: string; quantity_before?: number } }> };
}

async function linesOf(versionId: string) {
  const [row] = await querySql(`select coalesce(jsonb_agg(jsonb_build_array(i.id, i.title, i.quantity::float8, i.unit_price_ht_cents,
    i.parent_id) order by i.title, i.position), '[]'::jsonb) from public.estimate_items i where i.version_id = '${versionId}' and i.item_type = 'line';`);
  return JSON.parse(row) as Array<[string, string, number, number, string]>;
}

armyTest("TKAW03 plan A then plan B feed one priced line of engine 3, and a re-read of B's page is decided and confirmed as shown", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const seed = await affaire(ui, "AWB", "A puis B");
    await setTenantCalcPolicy(seed.owner, { engine: 3, fo: "1.30", mo: "1.20", reason: "ARMY-TKAW03 plan A then plan B on engine 3" });
    // Two different documents (another file of the same bytes would be the same plan, its page already in the estimate).
    const planA = await plan(ui, seed, "Plans A", "plan-fictif-A.pdf", Buffer.from(await buildZonePlanPdf("Z1")));
    const planB = await plan(ui, seed, "Plans B", "plan-fictif-B.pdf", Buffer.from(await buildZonePlanPdf("Z2")));
    const washbasins = (quantity: number) => [{ designation: "Lavabo", quantity, unit: "u", source_page: 1, confidence: 0.99,
      evidence: `${quantity} lavabos, page 1` }];
    // This journey exercises the send after the estimator has included the count.
    async function readAndIncludeWashbasins(source: Plan, revision: number, quantity: number) {
      const reading = await launch(ui, seed, source, revision, { vectors: false, rules: false, providerItems: washbasins(quantity) });
      expect(reading.items).toHaveLength(1);
      const item = await itemOf(ui, reading.jobId, reading.items[0].id);
      const included = await apiRequest<{ data: { succeeded: number } }>(ui.browser, "PATCH", `/api/takeoff/jobs/${reading.jobId}/items`, {
        items: [{ item_id: item.id, updated_at: item.updated_at, fields: { is_excluded: false } }],
      });
      expect([included.status, included.body.data.succeeded]).toEqual([200, 1]);
      return reading;
    }

    // A: three washbasins, to the first draft of engine 3. Its lines carry no rule input: the controls say so.
    const a = await readAndIncludeWashbasins(planA, 1, 3);
    let dialog = await openSend(ui, seed.projectId, a.jobId);
    await expect(dialog.getByRole("button", "Créer le devis et y envoyer 1 ligne", { exact: true })).toBeVisible();
    await expect(dialog.getByText(/non évalués : aucune ligne de ce métré ne porte les repères qu’ils comparent/)).toBeVisible();
    await expect(dialog.getByRole("list", LINES, { exact: true }).getByRole("listitem", "Lavabo", { exact: true })).toContainText(/3 u$/);
    const versionId = await confirmAndLand(ui, dialog, CREATE_AND_SEND, a.jobId);
    const [[lineId]] = await linesOf(versionId);
    // The estimator types the washbasin's price in the estimate table.
    await setLineCoreValues(ui, "Lavabo", { quantity: "3", unitPriceHt: "45" });
    await saveLineEditsWithShortcut(ui, versionId, "Lavabo", ui.army);
    await waitForAutoSave(ui, versionId, (snapshot) => snapshot.items.some((item) => item.id === lineId && item.unit_price_ht_cents === 4500),
      ui.army);

    // B: two more washbasins, to the same draft: the preview shows the line going from 3 to 5, its price unchanged.
    const b = await readAndIncludeWashbasins(planB, 2, 2);
    dialog = await openSend(ui, seed.projectId, b.jobId);
    const fed = dialog.getByRole("list", LINES, { exact: true }).getByRole("listitem", "Lavabo", { exact: true });
    await expect(fed).toContainText("ligne modifiée");
    await expect(fed).toContainText(/3 → 5 u$/);
    const shownB = await ui.app.screenshot("takeoff-affaire-send-b-adds-to-a");
    expect(await confirmAndLand(ui, dialog, CONFIRM_SEND, b.jobId)).toBe(versionId);
    expect((await linesOf(versionId)).map(([id, title, quantity, price]) => [id, title, quantity, price]))
      .toEqual([[lineId, "Lavabo", 5, 4500]]);
    const receiptB = await receiptOf(b.jobId);
    expect(receiptB.result.lines_changed).toEqual([lineId]);
    expect(receiptB.parts).toMatchObject([{ takeoff_item_id: b.items[0].id, estimate_item_id: lineId, target: { kind: "existing_line",
      quantity_before: 3 } }]);

    // C reads plan B's page again (4 washbasins): the page is in the estimate through the line A and B feed. The estimator
    // first keeps both measures, with its reason: a new line of 4 beside the 5.
    const c = await readAndIncludeWashbasins(planB, 3, 4);
    dialog = await openSend(ui, seed.projectId, c.jobId);
    const decision = dialog.getByRole("region", PAGES, { exact: true }).getByRole("group", `Page ${planB.fileName}, page 1`, { exact: true });
    await expect(decision.getByRole("radio", "Remplacer la mesure précédente (recommandé)", { exact: true })).toBeChecked();
    await decision.getByRole("radio", "Garder les deux", { exact: true }).check();
    await decision.getByLabel(`Motif pour ${planB.fileName}, page 1`, { exact: true }).selectOption({ value: "other_zone" });
    const kept = dialog.getByRole("list", LINES, { exact: true });
    await expect(kept).toContainText("nouvelle ligne", { timeout: 30_000 });
    await expect(kept.getByRole("listitem", "Lavabo", { exact: true })).toContainText(/4 u$/);
    // Then replaces the earlier measure of that page instead: the line goes from 5 to 7 (A's 3 and C's 4).
    await decision.getByRole("radio", "Remplacer la mesure précédente (recommandé)", { exact: true }).check();
    const replaced = dialog.getByRole("list", LINES, { exact: true }).getByRole("listitem", "Lavabo", { exact: true });
    await expect(replaced).toContainText(/5 → 7 u$/, { timeout: 30_000 });
    const shownC = await ui.app.screenshot("takeoff-affaire-send-page-reread-replaced");
    expect(await confirmAndLand(ui, dialog, CONFIRM_SEND, c.jobId)).toBe(versionId);
    expect((await linesOf(versionId)).map(([id, title, quantity, price]) => [id, title, quantity, price]))
      .toEqual([[lineId, "Lavabo", 7, 4500]]);
    const receiptC = await receiptOf(c.jobId);
    expect([receiptC.result.lines_changed, receiptC.result.lines_created, receiptC.result.lines_removed]).toEqual([[lineId], [], []]);
    expect(receiptC.result.outcome.lines).toMatchObject([{ change: "changed", quantity_before: 5, quantity: 7 }]);
    expect(receiptC.parts).toMatchObject([{ takeoff_item_id: c.items[0].id, estimate_item_id: lineId, target: { kind: "existing_line",
      quantity_before: 5 } }]);
    await recordEvidence(ui.army, "TKAW03-plan-a-then-b-then-reread", { projectId: seed.projectId, versionId, lineId,
      jobs: { a: a.jobId, b: b.jobId, c: c.jobId }, receiptB, receiptC, screenshots: [shownB, shownC] });
  });

armyTest("TKAW04 a copied draft compares a takeoff with the takeoff carried over to it, before its administrator confirms", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const seed = await affaire(ui, "AWC", "copie et doublon");
    const z1 = await plan(ui, seed, "Plans Z1", ZONE_PLANS.zones.Z1.fileName, Buffer.from(await buildZonePlanPdf("Z1")));
    const z2 = await plan(ui, seed, "Plans Z2", ZONE_PLANS.zones.Z2.fileName, Buffer.from(await buildZonePlanPdf("Z2")));

    // A reads zone Z1 and is sent to the first draft; the draft is then copied, as « Dupliquer » does: A stays on the
    // version it was applied to, carried over to the copy.
    const a = await launch(ui, seed, z1, 1, { vectors: true, rules: true });
    const runA = await retainVectorLine(ui, a.jobId);
    let dialog = await openSend(ui, seed.projectId, a.jobId);
    const first = await confirmAndLand(ui, dialog, CREATE_AND_SEND, a.jobId);
    const copied = await ui.browser.evaluate(async (versionId) => {
      const response = await fetch(`/api/estimates/${versionId}/duplicate`, { method: "POST", credentials: "same-origin" });
      return { status: response.status, body: await response.json() as { data?: { version_id?: string } } };
    }, first);
    expect(copied.status).toBe(201);
    const copyId = copied.body.data!.version_id!;
    const [carried] = await querySql(`select count(*) from public.takeoff_version_links where takeoff_job_id = '${a.jobId}'
      and target_version_id = '${copyId}';`);
    expect(carried).toBe("1");

    // B reads zone Z2, which draws 1.00 m of the same EF run. On its own, B is compared with its own lines only: the
    // comparison between takeoffs waits for a destination.
    const b = await launch(ui, seed, z2, 2, { vectors: true, rules: true });
    const runB = await retainVectorLine(ui, b.jobId);
    const overlapOf = async () => {
      const [row] = await querySql(`select coalesce((select r from public.takeoff_items i, jsonb_array_elements(i.rule_results) r
        where i.id = '${runB.id}' and r ->> 'rule' = 'zone_overlap'), 'null'::jsonb);`);
      return JSON.parse(row) as { status: string; code: string; details?: { cross_job_comparison?: string;
        partners?: Array<{ item_id: string }> } } | null;
    };
    expect((await overlapOf())?.details?.cross_job_comparison).toBe("deferred");

    // Sent to the copy, B is compared with A, carried over: the duplicate is shown before anything is confirmed, with A's
    // run named, and the administrator confirms knowingly. (A zone duplicate is a recommended control: it does not block.)
    dialog = await openSend(ui, seed.projectId, b.jobId);
    await expect(dialog.getByText("Plusieurs brouillons peuvent recevoir ce métré : choisissez la destination.", { exact: true }))
      .toBeVisible();
    await dialog.getByLabel("Devis qui reçoit le métré", { exact: true }).selectOption({ value: `draft:${copyId}` });
    await expect(dialog.getByText(/vérifiés avec les métrés de ce brouillon/)).toBeVisible({ timeout: 30_000 });
    const band = dialog.getByRole("region", "En double sur une autre feuille", { exact: true });
    const sentRun = dialog.getByRole("list", LINES, { exact: true }).getByRole("listitem", ZONE_PLANS.designation, { exact: true });
    await expect(band).toContainText("1 m · 1 ligne");
    await band.getByRole("button", "Détail", { exact: true }).click();
    await expect(band).toContainText("« EF Inox 316L DN 22 » (Z1)");
    await expect(sentRun).toContainText(/3 ml?$/);
    // One gesture counts the shared length once, another puts it back: here the administrator keeps both.
    await band.getByRole("button", "Compter une seule fois", { exact: true }).click();
    await expect(band).toContainText("1 ligne comptée une seule fois", { timeout: 60_000 });
    await expect(sentRun).toContainText(/2 ml?$/);
    await band.getByRole("button", "Rétablir", { exact: true }).click();
    await expect(band.getByRole("button", "Compter une seule fois", { exact: true })).toBeEnabled({ timeout: 60_000 });
    await expect(sentRun).toContainText(/3 ml?$/);
    const shown = await ui.app.screenshot("takeoff-affaire-send-copy-carried-duplicate");
    expect(await confirmAndLand(ui, dialog, CONFIRM_SEND, b.jobId)).toBe(copyId);

    // What was shown is what is stored: B's line on the copy fails the overlap control against A's line.
    const overlap = await overlapOf();
    expect(overlap).toMatchObject({ status: "fail", code: "ZONE_OVERLAP_DUPLICATE" });
    expect(overlap?.details?.cross_job_comparison).toBeUndefined();
    expect(overlap?.details?.partners?.map((partner) => partner.item_id)).toEqual([runA.id]);
    const lengths = async () => (await linesOf(copyId)).map(([, , quantity]) => quantity).sort((left, right) => left - right);
    expect(await lengths()).toEqual([3, 5]);

    // C reads zone Z1 again and takes A's place in the copy: B's run is the only other drawing of the band the copy counts.
    // Counted once, the copy holds the 7 m the two sheets draw together.
    const c = await launch(ui, seed, z1, 3, { vectors: true, rules: true });
    await retainVectorLine(ui, c.jobId);
    dialog = await openSend(ui, seed.projectId, c.jobId);
    await dialog.getByLabel("Devis qui reçoit le métré", { exact: true }).selectOption({ value: `draft:${copyId}` });
    await expect(dialog.getByRole("region", PAGES, { exact: true }).getByRole("group", `Page ${z1.fileName}, page 1`, { exact: true })
      .getByRole("radio", "Remplacer la mesure précédente (recommandé)", { exact: true })).toBeChecked({ timeout: 30_000 });
    await expect(band).toContainText("1 m · 1 ligne", { timeout: 30_000 });
    await band.getByRole("button", "Compter une seule fois", { exact: true }).click();
    await expect(band).toContainText("1 ligne comptée une seule fois", { timeout: 60_000 });
    await expect(sentRun).toContainText(/5 → 4 ml?$/);
    const shownAgain = await ui.app.screenshot("takeoff-affaire-send-copy-sheet-read-again");
    expect(await confirmAndLand(ui, dialog, CONFIRM_SEND, c.jobId)).toBe(copyId);
    expect(await lengths()).toEqual([3, 4]);
    await recordEvidence(ui.army, "TKAW04-copy-carried-peer", { projectId: seed.projectId, first, copyId,
      jobs: { a: a.jobId, b: b.jobId, c: c.jobId }, overlap, screenshots: [shown, shownAgain] });
  });

/** A line of the takeoff as the review reads it, its rules computed again after the last edit. */
async function itemOf(ui: WorkerUi, jobId: string, itemId: string) {
  const read = await apiRequest<{ ok: boolean; data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}?items_limit=200`);
  expect([read.status, read.body.ok]).toEqual([200, true]);
  return read.body.data.items.data.find((item) => item.id === itemId) as Item;
}

async function setRole(seed: Affaire, role: "admin" | "engineer") {
  const changed = await seed.setup.from("tenant_memberships").update({ role }).eq("tenant_id", seed.owner.tenantId)
    .eq("user_id", seed.owner.userId).select("role").single();
  expect(changed.data?.role).toBe(role);
}

armyTest("TKAW05 a PE gas line accepted on its own is blocked again by the overlap its destination reveals, and only an administrator forces it",
  options, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const seed = await affaire(ui, "AWG", "PE gaz forcé");
    const gas = (zone: "Z1" | "Z2") => buildZonePlanPdf(zone, undefined, { network: "GAZ" });
    const z1 = await plan(ui, seed, "Plans gaz Z1", ZONE_PLANS.zones.Z1.fileName, Buffer.from(await gas("Z1")));
    const z2 = await plan(ui, seed, "Plans gaz Z2", ZONE_PLANS.zones.Z2.fileName, Buffer.from(await gas("Z2")));
    const failure = (item: Item, rule: string) => item.rule_results?.find((result) => result.rule === rule);

    // A reads the PE gas run of zone Z1. Its technical failure is accepted with a justification (as the targeted review
    // records it), so that A is sent to the first draft without any forcing; the draft is then copied, as « Dupliquer »
    // does: A stays on the version it was applied to, carried over to the copy.
    const a = await launch(ui, seed, z1, 1, { vectors: true, rules: true });
    const retainedA = await retainVectorLine(ui, a.jobId, ZONE_PLANS.gas.designation);
    const runA = await itemOf(ui, a.jobId, retainedA.id);
    expect(failure(runA, "dn_network")).toMatchObject({ status: "fail", code: "DN_NETWORK_GAS_PE_REQUIRES_JUSTIFICATION",
      acceptable: true });
    const acceptedA = await apiRequest<{ data: { succeeded: number } }>(ui.browser, "PATCH", `/api/takeoff/jobs/${a.jobId}/items`, {
      items: [{ item_id: runA.id, updated_at: runA.updated_at, fields: { is_verified: true, verification_justification: {
        reason_code: "gas_pe_buried_outside", system_reference: "Fabricant fictif, gamme G, pose enterrée hors emprise" } } }] });
    expect([acceptedA.status, acceptedA.body.data.succeeded]).toEqual([200, 1]);
    let dialog = await openSend(ui, seed.projectId, a.jobId);
    const first = await confirmAndLand(ui, dialog, CREATE_AND_SEND, a.jobId);
    const copied = await ui.browser.evaluate(async (versionId) => {
      const response = await fetch(`/api/estimates/${versionId}/duplicate`, { method: "POST", credentials: "same-origin" });
      return { status: response.status, body: await response.json() as { data?: { version_id?: string } } };
    }, first);
    expect(copied.status).toBe(201);
    const copyId = copied.body.data!.version_id!;

    // B reads the PE gas run of zone Z2, 1.00 m of which zone Z1 draws too. The member accepts its technical failure in
    // the targeted review, with its coded reason and the system's reference: on its own, B's line is accepted, and its
    // comparison with other takeoffs waits for a destination.
    const b = await launch(ui, seed, z2, 2, { vectors: true, rules: true });
    const retainedB = await retainVectorLine(ui, b.jobId, ZONE_PLANS.gas.designation);
    await ui.app.open(takeoffReviewHref({ projectId: seed.projectId, jobId: b.jobId, targeted: true, line: retainedB.id }));
    await ui.screen.getByRole("button", "Accepter", { exact: false }).click();
    const acceptance = ui.screen.getByRole("dialog");
    await expect(acceptance.getByRole("heading", "Justifier l’acceptation")).toBeVisible();
    await acceptance.getByLabel("Motif").selectOption({ value: "gas_pe_buried_outside" });
    await acceptance.getByLabel("Référence du système").fill("Fabricant fictif, gamme G, enterré hors emprise du bâtiment");
    await acceptance.getByRole("button", "Confirmer l’acceptation").click();
    await expect(ui.screen.getByText("Ligne acceptée avec justification", { exact: true })).toBeVisible();
    const runB = await itemOf(ui, b.jobId, retainedB.id);
    expect(runB).toMatchObject({ is_verified: true, verification_justification: { reason_code: "gas_pe_buried_outside" } });
    expect(failure(runB, "dn_network")).toMatchObject({ status: "fail", code: "DN_NETWORK_GAS_PE_REQUIRES_JUSTIFICATION" });
    expect((failure(runB, "zone_overlap")?.details as { cross_job_comparison?: string } | undefined)?.cross_job_comparison)
      .toBe("deferred");
    const sentB = () => querySql(`select count(*) from public.takeoff_send_receipts where job_id = '${b.jobId}';
      select count(*) from public.estimate_items where version_id = '${copyId}' and source_job_id = '${b.jobId}';
      select coalesce(estimate_version_id::text, 'none') from public.takeoff_jobs where id = '${b.jobId}';`);

    // An engineer who owns the affaire: sent to the copy, B is compared with A, carried over. The overlap only recommends
    // a check, but the acceptance did not cover it: the line is no longer accepted, and its PE gas failure blocks it. The
    // engineer is told why, is offered no forcing, and nothing is written.
    await setRole(seed, "engineer");
    dialog = await openSend(ui, seed.projectId, b.jobId);
    await dialog.getByLabel("Devis qui reçoit le métré", { exact: true }).selectOption({ value: `draft:${copyId}` });
    await expect(dialog.getByText(/vérifiés avec les métrés de ce brouillon/)).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByText("Des lignes sont bloquées par les contrôles : seul un administrateur peut forcer leur envoi.",
      { exact: true })).toBeVisible();
    const blockedRow = dialog.getByRole("row", new RegExp(ZONE_PLANS.gas.designation));
    await expect(blockedRow).toContainText("Règle en échec");
    await expect(blockedRow).toContainText(/PE gaz : justifier une pose enterrée/);
    await expect(dialog.getByText("Forcer l'application", { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", /^Forcer l'application/)).toHaveCount(0);
    await expect(dialog.getByRole("button", CONFIRM_SEND)).toBeDisabled();
    const refusedShown = await ui.app.screenshot("takeoff-affaire-send-gas-engineer-refused");
    // Asked directly, the server refuses it with the same reason, and writes nothing.
    const previewed = await apiRequest<{ data: { fingerprint: string; section: { kind: "new" } | { kind: "existing"; id: string };
      outcome_pending: string | null; controls: { cross_takeoff: { duplicates: string } | null;
        blocked_items: Array<{ item_id: string; is_verified: boolean; reasons: string[]; rule_failures?: Array<{ rule: string; code: string }> }>;
        medium_items: Array<{ item_id: string }> } } }>(
      ui.browser, "POST", `/api/takeoff/jobs/${b.jobId}/send-to-estimate/preview`,
      { destination: { kind: "existing_draft", version_id: copyId } });
    expect(previewed.status).toBe(200);
    const shownSection = previewed.body.data.section;
    // What blocks it is its PE gas failure alone, no longer accepted: the overlap, evaluated for this copy, is not among
    // the failures that block it.
    expect(previewed.body.data).toMatchObject({ outcome_pending: "blocked", controls: { cross_takeoff: { duplicates: "evaluated" } } });
    expect(previewed.body.data.controls.blocked_items.map((item) => [item.item_id, item.is_verified, item.reasons,
      item.rule_failures?.map((entry) => [entry.rule, entry.code])]))
      .toEqual([[runB.id, false, ["rule_failed"], [["dn_network", "DN_NETWORK_GAS_PE_REQUIRES_JUSTIFICATION"]]]]);
    const forcedByEngineer = await apiRequest<{ error: { code: string; details?: { blocked_items?: Array<{ item_id: string;
      reasons: string[] }> } } }>(ui.browser, "POST", `/api/takeoff/jobs/${b.jobId}/send-to-estimate`, {
      request_id: randomUUID(), fingerprint: previewed.body.data.fingerprint, destination: { kind: "existing_draft", version_id: copyId },
      section: shownSection.kind === "existing" ? { kind: "existing", id: shownSection.id } : { kind: "new" }, override: true,
      forced_justifications: ["Contrôlé sur le plan fictif, pose enterrée vérifiée."],
      forced_items: [{ item_id: runB.id, reason_code: "additional_evidence", justification_index: 0 }] });
    expect([forcedByEngineer.status, forcedByEngineer.body.error.code]).toEqual([422, "TAKEOFF_APPLY_GUARD_FAILED"]);
    expect(forcedByEngineer.body.error.details?.blocked_items?.map((item) => [item.item_id, item.reasons]))
      .toEqual([[runB.id, ["rule_failed"]]]);
    expect(await sentB()).toEqual(["0", "0", "none"]);
    expect(await itemOf(ui, b.jobId, runB.id)).toMatchObject({ is_verified: true });

    // An administrator: the same line, the same reason, and the forcing — a coded reason and a justification.
    await setRole(seed, "admin");
    dialog = await openSend(ui, seed.projectId, b.jobId);
    await dialog.getByLabel("Devis qui reçoit le métré", { exact: true }).selectOption({ value: `draft:${copyId}` });
    await expect(dialog.getByText(/vérifiés avec les métrés de ce brouillon/)).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByRole("row", new RegExp(ZONE_PLANS.gas.designation))).toContainText(/PE gaz : justifier une pose enterrée/);
    const force = dialog.getByRole("button", "Forcer l'application (1 ligne)", { exact: true });
    await expect(force).toBeDisabled();
    const justification = "Pose enterrée hors emprise contrôlée sur le plan fictif ; doublon de zone vérifié avec le métré Z1.";
    await dialog.getByLabel(`Motif : ${ZONE_PLANS.gas.designation}`, { exact: true }).selectOption({ value: "additional_evidence" });
    await dialog.getByLabel(`Justification : ${ZONE_PLANS.gas.designation}`, { exact: true }).fill(justification);
    await expect(force).toBeEnabled({ timeout: 30_000 });
    const forcedShown = await ui.app.screenshot("takeoff-affaire-send-gas-admin-forces");
    await force.click();
    await expect(ui.browser).toHaveURL(new RegExp(`/dashboard/estimates/${copyId}/edit`), { timeout: 60_000 });

    // The audit row of the forcing, written with the send, and consumed by it; the receipt of the send to the copy.
    const [audit] = await querySql(`select jsonb_build_object('user', a.user_id, 'version', a.estimate_version_id,
        'forced', a.after_data #> '{metadata,forced_items}', 'justifications', a.after_data #> '{metadata,forced_justifications}',
        'consumed', (select count(*) from public.takeoff_apply_override_consumptions c where c.audit_log_id = a.id),
        'completed', (select count(*) from public.audit_logs d where d.record_id = a.record_id and d.action = 'takeoff.apply.completed'))
      from public.audit_logs a where a.record_id = '${b.jobId}' and a.action = 'takeoff.apply.override';`);
    expect(JSON.parse(audit)).toEqual({ user: seed.owner.userId, version: copyId,
      forced: [{ item_id: runB.id, reason_code: "additional_evidence", justification_index: 0 }],
      justifications: [justification], consumed: 1, completed: 1 });
    const receipt = await receiptOf(b.jobId);
    expect(receipt.parts).toMatchObject([{ takeoff_item_id: runB.id, target: { kind: "new_line" } }]);
    expect(receipt.result.lines_created).toHaveLength(1);
    expect(await sentB()).toEqual(["1", "1", copyId]);
    const [overlap] = await querySql(`select jsonb_build_object('verified', i.is_verified, 'overlap', (select r ->> 'code'
        from jsonb_array_elements(i.rule_results) r where r ->> 'rule' = 'zone_overlap'),
      'partners', (select jsonb_agg(p ->> 'item_id') from jsonb_array_elements(i.rule_results) r,
        jsonb_array_elements(r #> '{details,partners}') p where r ->> 'rule' = 'zone_overlap'))
      from public.takeoff_items i where i.id = '${runB.id}';`);
    expect(JSON.parse(overlap)).toEqual({ verified: false, overlap: "ZONE_OVERLAP_DUPLICATE", partners: [runA.id] });
    await recordEvidence(ui.army, "TKAW05-gas-destination-blocker-forced", { projectId: seed.projectId, first, copyId,
      jobs: { a: a.jobId, b: b.jobId }, refused: forcedByEngineer.status, audit: JSON.parse(audit), receipt,
      screenshots: [refusedShown, forcedShown] });
  });
