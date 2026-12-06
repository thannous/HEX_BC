import { verifyDesktopSheet } from "./desktop-bridge-support";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readDxf } from "@/lib/cad/dxf";

import { expect } from "e2e";

import type { TakeoffActivityCenterResponse, TakeoffJobActionResponse, TakeoffJobDetailResponse } from "@/lib/takeoff/types";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

import { apiRequest, armyTest, createLineViaApi, ownEstimate, readEstimate, recordEvidence, resolveDownload } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { ownedEstimateContext, querySql } from "../local/calculation-gate-support";
import { TAKEOFF_SEND, TAKEOFF_SEND_CONFIRM, localTakeoffFixture, localTakeoffWorkerClient, openTakeoffSend } from "./fixtures";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS } from "../../../src/lib/takeoff/hypothesis";
import { CALIBRATION_DIMENSIONS, calibrationDimensionEnd, VECTOR_PLAN } from "./vector-plan-fixture";
import { activateOwnedTakeoffNotices, openWorkerNotice, readOwnedTakeoffNotice, startTakeoffEmailCollector } from "./completion-support";
import {
  launchWorkerCsv, launchWorkerPdf, launchWorkerVectorPlan, launchWorkerVectorUpload, readVectorViewerDrawing, readVectorViewerFit,
  ownedWorkerJobOwner, signUpWorkerOwner, startOwnedWorker,
} from "./worker-support";

const options = { session: "army", trace: "off" as const, tags: ["critical", "takeoff-worker", "local"], timeout: 180_000 };
/** The detail of one job (GET /api/takeoff/jobs/<id>), which the activity page must never read to decide a row. */
const JOB_DETAIL_READ = /\/api\/takeoff\/jobs\/[0-9a-f-]{36}(?:\?[^/]*)?$/;

armyTest("TKW01 a stored CSV publishes one success and applies exact quantities through the UI", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await activateOwnedTakeoffNotices();
  const { ids, jobId, fileName } = await launchWorkerCsv(ui, "TKW01", "local");
  const collector = await startTakeoffEmailCollector({ loseFirstResponse: true });
  const worker = startOwnedWorker(ui, ids, jobId, "hold", { mailCollector: collector.origin });
  let completed: Awaited<typeof worker.done>;
  try {
    await worker.provider;
    const applicationTab = ui.browser.tabs().find((tab) => tab.isActive());
    if (!applicationTab) throw new Error("The recorded app tab is missing.");
    const blank = await ui.browser.newTab();
    await blank.activate();
    await applicationTab.close();
    worker.release();
    completed = await worker.done;

    expect(await readOwnedTakeoffNotice(jobId)).toMatchObject({ outcome: "success", deliveryState: "pending", isRead: false });
    // Age only the due time on this owned fixture. The first attempt already
    // reached the collector, and the persisted original envelope must be reused.
    await querySql(`update public.takeoff_completion_notifications set next_attempt_at = clock_timestamp() where subject_kind = 'job' and job_id = '${jobId}'`);
    const recovered = await startOwnedWorker(ui, ids, jobId, "success", { mailCollector: collector.origin }).done;
    expect(recovered.providerCalls).toBe(0);
    expect(collector.requests).toBe(2);
    expect(collector.receipts.size).toBe(1);
    const [receipt] = [...collector.receipts.values()];
    expect(receipt.message).toMatchObject({
      to: "collecteur@fixture.invalid",
      subject: expect.stringMatching(/^\[TEST → .*\] Votre métré est terminé$/),
      text: expect.stringContaining(`/dashboard/affaires/${ids.projectId}`),
    });
    expect(receipt.message.cc).toBeUndefined();
    expect(receipt.message.attachments).toBeUndefined();
    expect(receipt.message.text).not.toContain("12.5");
    expect(await readOwnedTakeoffNotice(jobId)).toMatchObject({ outcome: "success", deliveryState: "sent", isRead: false });

    await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
    const savedNotice = await readOwnedTakeoffNotice(jobId);
    if (!savedNotice) throw new Error("The success notice is missing.");
    expect(savedNotice.id).not.toBe(jobId);
    const notice = await openWorkerNotice(ui, savedNotice.id);
    await expect(notice).toHaveCount(1);
    await expect(notice.getByRole("heading")).toContainText("Analyse terminée");
    await expect(notice.getByRole("link", "Ouvrir la revue")).toHaveAttribute(
      "href", `/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`,
    );
    await notice.getByRole("button", "Marquer comme lue").click();
    await expect(notice.getByRole("button", "Marquer comme lue")).toHaveCount(0);
    expect(await readOwnedTakeoffNotice(jobId)).toMatchObject({ outcome: "success", deliveryState: "sent", isRead: true });
  } finally {
    worker.stop();
    await collector.close();
  }
  expect(completed.outcome.status).toBe("completed");
  expect(completed.job.status).toBe("completed");
  expect(completed.providerCalls).toBe(1);
  expect(completed.resultIds).toHaveLength(1);
  expect(completed.items.map(({ designation, quantity, unit, source_file_name, source_page }) =>
    ({ designation, quantity, unit, source_file_name, source_page }))).toEqual([
    { designation: "ARMY worker pipe", quantity: 12.5, unit: "m", source_file_name: fileName, source_page: 1 },
    { designation: "ARMY worker valve", quantity: 3, unit: "u", source_file_name: fileName, source_page: 1 },
  ]);
  const replay = await startOwnedWorker(ui, ids, jobId).done;
  expect(replay.outcome.status).toBe("noop_terminal");
  expect(replay.providerCalls).toBe(0);
  expect(replay.resultIds).toEqual(completed.resultIds);
  expect(replay.items).toEqual(completed.items);

  // The baseline is an API fixture, so it owns and releases its own lease.
  // Do not mount the editor, whose separate UI lease would race the apply flow.
  const target = await createLineViaApi(ui.browser, ids.versionId, `${ui.army.runPrefix} existing line`);
  const released = await apiRequest<{ data: { released: boolean } }>(ui.browser, "DELETE", `/api/estimates/${ids.versionId}/lock`);
  expect(released.status).toBe(200);
  expect(released.body.data.released).toBe(true);
  const before = await readEstimate(ui.browser, ids.versionId);
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
  // Seeded without a launch request, this job's tracking list never folds (it folds only beside the request it repeats).
  await expect(ui.screen.getByRole("list", "Fins d’analyse de l’affaire", { exact: true })).toContainText(fileName);
  const reviewPath = `/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`;
  // The review is the next step: the reading card offers it, and the step's card leaves it the control.
  const resultsLink = ui.screen.getByRole("link", "Ouvrir la revue de cette lecture", { exact: true });
  await expect(resultsLink).toBeVisible();
  await expect(resultsLink).toHaveAttribute("href", reviewPath);
  await resultsLink.click();
  await expect(ui.browser).toHaveURL(reviewPath);
  await expect(ui.screen.getByRole("heading", "Revue des exceptions & preuves", { exact: true })).toBeVisible();
  await ui.screen.getByRole("tab", "Assisté : Revue guidée carte par carte", { exact: true }).click();
  for (const item of completed.items) {
    const card = ui.screen.getByRole("article", item.designation, { exact: true });
    await expect(card).toBeVisible();
    await expect(card).toContainText(`${item.quantity} ${item.unit}`);
    await expect(card.getByText(fileName, { exact: true })).toBeVisible();
    await expect(card.getByText(`p. ${item.source_page}`, { exact: true })).toBeVisible();
  }
  await recordEvidence(ui.army, "TKW01-affaire-results-review", {
    ids, jobId, reviewPath, items: completed.items,
    boundary: "The owned worker uses the real processor and a controlled provider response.",
  });
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  const dialog = await openTakeoffSend(ui, String(target.parent_id), "ARMY worker pipe");
  const [applied] = await Promise.all([
    ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobId}/apply`),
    dialog.getByRole("button", TAKEOFF_SEND_CONFIRM).click(),
  ]);
  const application = await applied.json<{ ok: boolean }>();
  await recordEvidence(ui.army, "TKW01-apply-response", { status: applied.status, body: application });
  expect(applied.status).toBe(200);
  expect(application.ok).toBe(true);
  await expect(dialog).toBeHidden();
  await ui.browser.reload();
  const after = await readEstimate(ui.browser, ids.versionId);
  // TI-681 (docs/metier/regles-metre.md): a sold length is summed per line, then rounded up once to the
  // metre. The 12.5 m of pipe are sold as 13; the count of valves is kept.
  const soldQuantities: Record<string, number> = { "ARMY worker pipe": 13, "ARMY worker valve": 3 };
  for (const item of completed.items) {
    expect(after.items.filter((line) => line.title === item.designation)).toHaveLength(1);
    expect(after.items.find((line) => line.title === item.designation)).toMatchObject({
      quantity: soldQuantities[item.designation], parent_id: target.parent_id, source_job_id: jobId, source_file_name: fileName, source_page: 1,
    });
  }
  for (const item of before.items) expect(after.items.find((line) => line.id === item.id)).toMatchObject({
    title: item.title, quantity: item.quantity, unit_price_ht_cents: item.unit_price_ht_cents,
  });
  const reviewHref = `/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`;
  const line = after.items.find(item => item.source_job_id === jobId)!;
  await ui.app.open(`/dashboard/estimates/${ids.versionId}/edit`);
  const row = ui.browser.locator(`[data-estimate-item-id="${line.id}"]`);
  await row.getByTestId("estimate-line-more-trigger").click();
  await ui.screen.getByRole("button", "Afficher la provenance IA", { exact: true }).click();
  await expect(ui.screen.getByRole("link", "Ouvrir l'extraction", { exact: true })).toHaveAttribute("href", reviewHref);
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
  await ui.screen.getByRole("tab", "Historique", { exact: true }).click();
  for (const width of [1280, 390]) {
    await ui.browser.setViewport({ width, height: 844 });
    await expect(ui.screen.getByRole("link", "Ouvrir la revue", { exact: true })).toHaveAttribute("href", reviewHref);
  }
  const appliedReplay = await startOwnedWorker(ui, ids, jobId).done;
  expect(appliedReplay.job.status).toBe("applied");
  expect(appliedReplay.providerCalls).toBe(0);
  expect(appliedReplay.resultIds).toEqual(completed.resultIds);
  const savedNotice = await readOwnedTakeoffNotice(jobId);
  if (!savedNotice) throw new Error("The applied analysis lost its completion notice.");
  expect(savedNotice).toMatchObject({ outcome: "success", deliveryState: "sent", isRead: true });
  const activity = await apiRequest<{ data: { jobs: Array<{
    jobId: string; analysisCompletion: { eventId: string; outcome: string } | null;
  }>; analysisCompletions: Array<{ eventId: string; outcome: string; finishedAt: string }> } }>(ui.browser, "GET", `/api/takeoff/activity-center?project_id=${ids.projectId}`);
  expect(activity.status).toBe(200);
  expect(activity.body.data.jobs.find((job) => job.jobId === jobId)?.analysisCompletion)
    .toMatchObject({ eventId: savedNotice.id, outcome: "success" });
  const colleague = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "NOTIF" });
  await querySql(`update public.tenant_memberships set is_default = false where user_id = '${colleague.userId}';
    insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
    select tenant_id, '${colleague.userId}', 'director', true from public.estimate_projects where id = '${ids.projectId}'`);
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
  await expect(ui.screen.getByRole("list", "Fins d’analyse de l’affaire", { exact: true })).toContainText("Analyse terminée");
  const shared = await apiRequest<typeof activity.body>(ui.browser, "GET", `/api/takeoff/activity-center?project_id=${ids.projectId}`);
  expect(shared.status).toBe(200);
  expect(shared.body.data.analysisCompletions.find((event) => event.eventId === savedNotice.id)).toEqual({ eventId: savedNotice.id, outcome: "success",
    finishedAt: expect.any(String), failureReason: null });
  const colleagueNotice = await openWorkerNotice(ui, savedNotice.id);
  await expect(colleagueNotice).toHaveCount(0);
  await querySql(`update public.estimate_projects set is_archived = true where id = '${ids.projectId}'`);
  try {
    const archived = await apiRequest<typeof activity.body>(ui.browser, "GET", `/api/takeoff/activity-center?project_id=${ids.projectId}`);
    expect(archived.status).toBe(404);
  } finally {
    await querySql(`update public.estimate_projects set is_archived = false where id = '${ids.projectId}'`);
  }
  await recordEvidence(ui.army, "TKW01-worker-application", { ids, jobId, completed, replay, appliedReplay,
    items: after.items.map(({ id, title, quantity, source_job_id }) => ({ id, title, quantity, source_job_id })) });
});

armyTest("TKW12 a worker exit after storing the lines cannot turn success into failure", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await activateOwnedTakeoffNotices();
  const owner = await signUpWorkerOwner(ui, "CRASH");
  const { ids, jobId, before } = await launchWorkerCsv(ui, "TKW12", "local", owner);
  const worker = startOwnedWorker(ui, ids, jobId, "crash-after-result", { owner });
  const workerExit = await worker.done.then(() => "Worker returned a result", (error: unknown) => String(error));
  expect(workerExit).toContain("Owned worker failed (70)");
  const detail = await apiRequest<{ data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}`);
  expect(detail.body.data.items.data).toEqual(expect.arrayContaining([
    expect.objectContaining({ designation: "ARMY worker pipe", quantity: 12.5 }),
  ]));
  // Age the lease only if a two-write processor left one. The owned recovery
  // call must never publish a failure for rows that were committed as a result.
  await querySql(`update public.takeoff_jobs set processing_lease_expires_at = clock_timestamp() - interval '1 second'
    where id = '${jobId}' and status = 'processing';
    select count(*) from public.recover_stale_local_takeoff_jobs(clock_timestamp());`);
  expect(await readOwnedTakeoffNotice(jobId)).toMatchObject({ outcome: "success" });
  expect((await readEstimate(ui.browser, ids.versionId)).items).toEqual(before.items);
});

armyTest("TKW02 a transient failure publishes only the later successful analysis", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await activateOwnedTakeoffNotices();
  const { ids, jobId } = await launchWorkerCsv(ui, "TKW02", "local");
  const failed = await startOwnedWorker(ui, ids, jobId, "transient").done;
  expect(failed.outcome).toMatchObject({ status: "failed_retryable", retryable: true, should_requeue: true });
  expect(failed.job).toMatchObject({ status: "failed", errorCode: "AI_TIMEOUT" });
  expect(failed.job.nextRetryAt).toBeTruthy();
  const detail = await apiRequest<{ data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}`);
  expect(detail.status).toBe(200);
  expect(detail.body.data.job).toMatchObject({ status: "failed", error_code: "AI_TIMEOUT", next_retry_at: failed.job.nextRetryAt });
  expect(detail.body.data.job.last_error_at).toBe(detail.body.data.job.completed_at);
  // The real processor retains one failure diagnostic, never extracted rows.
  expect(failed.resultIds).toHaveLength(1);
  expect(failed.results).toEqual([{ id: failed.resultIds[0], failed: true,
    errorCode: "AI_TIMEOUT", extractedJson: {}, warningCodes: ["PROCESSING_FAILED"] }]);
  expect(failed.items).toEqual([]);
  expect(await readOwnedTakeoffNotice(jobId)).toBeUndefined();

  await expect.poll(async () => (await querySql(
    `select (next_retry_at <= clock_timestamp())::text from public.takeoff_jobs where id = '${jobId}'`,
  ))[0], { timeout: 15_000 }).toBe("true");
  const collector = await startTakeoffEmailCollector();
  try {
    const retried = await startOwnedWorker(ui, ids, jobId, "success", { trigger: "retry", mailCollector: collector.origin }).done;
    expect(retried.job).toMatchObject({ status: "completed", retryCount: 1 });
    expect(retried.providerCalls).toBe(1);
    expect(await readOwnedTakeoffNotice(jobId)).toMatchObject({ outcome: "success", deliveryState: "sent", isRead: false });
    expect(collector.requests).toBe(1);
    await recordEvidence(ui.army, "TKW02-failure-retry", { ids, jobId, failed, retried, logicalEmails: collector.receipts.size });
  } finally {
    await collector.close();
  }
});

armyTest("TKW03 cancel during the real provider boundary prevents late result persistence", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await activateOwnedTakeoffNotices();
  const { ids, jobId, before } = await launchWorkerCsv(ui, "TKW03", "local");
  const worker = startOwnedWorker(ui, ids, jobId, "hold");
  try {
    expect(await worker.provider).toMatchObject({ jobId, status: "processing" });
    await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
    const [canceled] = await Promise.all([
      ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobId}/cancel`),
      ui.screen.getByRole("button", "Annuler", { exact: true }).click(),
    ]);
    expect(canceled.status).toBe(200);
    worker.release();
    const result = await worker.done;
    expect(result.outcome.status).toBe("canceled");
    expect(result.job.status).toBe("canceled");
    expect(result.resultIds).toEqual([]);
    expect(result.items).toEqual([]);
    expect((await readEstimate(ui.browser, ids.versionId)).items).toEqual(before.items);
    const replay = await startOwnedWorker(ui, ids, jobId).done;
    expect(replay.outcome.status).toBe("canceled");
    expect(replay.providerCalls).toBe(0);
    await ui.browser.reload();
    await expect(ui.screen.getByRole("button", "Relancer", { exact: true })).toHaveCount(0);
    const savedNotice = await readOwnedTakeoffNotice(jobId);
    if (!savedNotice) throw new Error("The cancellation notice is missing.");
    expect(savedNotice).toMatchObject({ outcome: "canceled", deliveryState: "suppressed", isRead: false });
    const notice = await openWorkerNotice(ui, savedNotice.id);
    await expect(notice.getByRole("heading")).toContainText("Analyse annulée");
    await recordEvidence(ui.army, "TKW03-canceled-in-flight", { ids, jobId, result, replay });
  } finally { worker.stop(); }
});

armyTest("TKW04 a retained PDF runs the real level-B processor and exposes persisted page provenance", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, jobId, fileName } = await launchWorkerPdf(ui);
  const completed = await startOwnedWorker(ui, ids, jobId).done;
  expect(completed.outcome.status).toBe("completed");
  expect(completed.job).toMatchObject({ status: "completed", level: "B" });
  expect(completed.resultIds).toHaveLength(1);
  expect(completed.items.map(({ designation, quantity, source_file_name, source_page }) => ({ designation, quantity, source_file_name, source_page }))).toEqual([
    { designation: "ARMY worker pipe", quantity: 12.5, source_file_name: fileName, source_page: 1 },
    { designation: "ARMY worker valve", quantity: 3, source_file_name: fileName, source_page: 1 },
  ]);
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  await expect(ui.screen.getByRole("button", TAKEOFF_SEND, { exact: true })).toBeVisible();
  const replay = await startOwnedWorker(ui, ids, jobId).done;
  expect(replay.outcome.status).toBe("noop_terminal");
  expect(replay.providerCalls).toBe(0);
  expect(replay.items).toEqual(completed.items);
  await recordEvidence(ui.army, "TKW04-PDF-worker-persisted", { ids, jobId, completed, replay });
});

armyTest("TKW05 terminal provider failure retains its diagnostic without extracted items or automatic retry", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await activateOwnedTakeoffNotices();
  const { ids, jobId, before } = await launchWorkerCsv(ui, "TKW05", "local");
  const collector = await startTakeoffEmailCollector();
  let failed: Awaited<ReturnType<typeof startOwnedWorker>["done"]>;
  try {
    failed = await startOwnedWorker(ui, ids, jobId, "terminal", { mailCollector: collector.origin }).done;
    expect(await readOwnedTakeoffNotice(jobId)).toMatchObject({ outcome: "failure", deliveryState: "sent", isRead: false });
    const [receipt] = [...collector.receipts.values()];
    expect(collector.requests).toBe(1);
    expect(receipt.message.text).toContain(`/dashboard/affaires/${ids.projectId}/takeoff?job=${jobId}`);
    expect(receipt.message.text).not.toContain("ARMY controlled terminal provider failure");
  } finally {
    await collector.close();
  }
  expect(failed.outcome).toMatchObject({ status: "failed_terminal", retryable: false, should_requeue: false });
  expect(failed.job).toMatchObject({ status: "failed", errorCode: "AI_PROVIDER", nextRetryAt: null });
  // The real processor retains one failure diagnostic, never extracted rows.
  expect(failed.resultIds).toHaveLength(1);
  expect(failed.results).toEqual([{ id: failed.resultIds[0], failed: true,
    errorCode: "AI_PROVIDER", extractedJson: {}, warningCodes: ["PROCESSING_FAILED"] }]);
  expect(failed.items).toEqual([]);
  const savedFailure = await readOwnedTakeoffNotice(jobId);
  if (!savedFailure) throw new Error("The failed analysis has no completion notice.");
  const failureNotice = await openWorkerNotice(ui, savedFailure.id);
  const reason = "Le service d’analyse n’a pas pu terminer le métré.";
  await expect(failureNotice).toContainText(reason);
  // The link names its job, so an older failure is never beyond the first page of the activity.
  const failureLink = failureNotice.getByRole("link", "Ouvrir le suivi du métré", { exact: true });
  const failureHref = `/dashboard/affaires/${ids.projectId}/takeoff?job=${jobId}`;
  await expect(failureLink).toHaveAttribute("href", failureHref);
  await failureLink.click();
  await expect(ui.browser).toHaveURL(failureHref);
  const detail = await apiRequest<{ data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}`);
  expect(detail.body.data.job.error_message).toBe("ARMY controlled terminal provider failure");
  await expect(ui.screen.getByRole("heading", "Analyse à reprendre", { exact: true })).toBeVisible();
  const fixture = await localTakeoffFixture(ui.army, ids);
  await fixture.seed("A", [{ designation: "ARMY nouvelle analyse", quantity: 1, unit: "u", confidence: 1 }]);
  // Lot 3 (one resume policy): the row says why from the list alone; before it, each failed row read its job's detail.
  const detailReads: string[] = [];
  await ui.browser.route(JOB_DETAIL_READ, async (route) => {
    if (route.request.method === "GET") detailReads.push(new URL(route.request.url).pathname);
    await route.fallback();
  });
  const failedRow = ui.screen.getByRole("row").filter({ hasText: "Échec :" });
  try {
    await ui.browser.reload();
    await expect(failedRow).toContainText(reason);
    // The newer analysis seeded above is not listed beside the job the link names; « Voir toutes les analyses » lists both.
    const listedRows = ui.screen.getByRole("tabpanel").getByRole("row");
    await expect(listedRows).toHaveCount(2);
    await ui.screen.getByRole("button", "Voir toutes les analyses", { exact: true }).click();
    await expect(listedRows).toHaveCount(3);
    await ui.app.open(failureHref);
    await failedRow.getByText("Détails", { exact: true }).click();
    await expect(failedRow).toContainText(`Relances utilisées : ${detail.body.data.job.retry_count} sur 3`);
    expect(detail.body.data.job.can_resubmit).toBe(false);
    expect(detail.body.data.job.resume).toEqual({ action: "new_analysis", reason: "analysis_closed", available_at: null });
    await expect(failedRow).toContainText("Cette analyse est close. Préparez une nouvelle analyse depuis l’affaire.");
    await expect(failedRow.getByRole("button", "Relancer", { exact: true })).toHaveCount(0);
    await expect(ui.screen.getByText("Démarrage immédiat indisponible, reprise automatique active.", { exact: true })).toHaveCount(0);
    expect(detailReads).toEqual([]);
  } finally {
    await ui.browser.unroute(JOB_DETAIL_READ);
  }
  expect((await readEstimate(ui.browser, ids.versionId)).items).toEqual(before.items);
  await recordEvidence(ui.army, "TKW05-terminal-error", { ids, jobId, failed, estimateUnchanged: true });
  const worker = await localTakeoffWorkerClient(ui.army, ids.versionId);
  const exhausted = await worker.client.from("takeoff_jobs").update({ error_code: "AI_SAFETY", retry_count: 3 })
    .eq("tenant_id", worker.tenantId).eq("id", jobId).select("id").single();
  expect(exhausted.error).toBeNull();
  await ui.browser.reload();
  await expect(failedRow).toContainText("Document bloqué pendant l'analyse.");
  await failedRow.getByText("Détails", { exact: true }).click();
  await expect(failedRow).toContainText("Relances utilisées : 3 sur 3");
  await expect(failedRow).toContainText("Le nombre maximal de relances est atteint.");
  await expect(failedRow.getByRole("button", "Relancer", { exact: true })).toHaveCount(0);
  const savedNotice = await readOwnedTakeoffNotice(jobId);
  if (!savedNotice) throw new Error("The failure notice is missing.");
  const notice = await openWorkerNotice(ui, savedNotice.id);
  await expect(notice.getByRole("heading")).toContainText("Analyse échouée");

  // A director reads the affaire but not this job: the same link shows its end and the reason it ended with.
  const director = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "FAIL" });
  await querySql(`update public.tenant_memberships set is_default = false where user_id = '${director.userId}';
    insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
    select tenant_id, '${director.userId}', 'director', true from public.estimate_projects where id = '${ids.projectId}'`);
  const hidden = await apiRequest<unknown>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}`);
  expect(hidden.status).toBe(404);
  await ui.app.open(failureHref);
  const selected = ui.screen.getByRole("list", "Analyse sélectionnée", { exact: true });
  await expect(selected).toContainText("Analyse échouée");
  await expect(selected).toContainText(reason);
});

type ActionEnvelope = {
  ok: boolean;
  data: TakeoffJobActionResponse;
  error?: { code: string; details?: { provider_batch_id?: string; provider_batch_state?: string } };
};

armyTest("TKW06 concurrent resubmissions cannot restart a canceled historical job", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, jobId } = await launchWorkerCsv(ui, "TKW06", "historical");
  const before = await readEstimate(ui.browser, ids.versionId);
  const canceled = await apiRequest<ActionEnvelope>(ui.browser, "POST", `/api/takeoff/jobs/${jobId}/cancel`);
  expect(canceled.status).toBe(200);
  const attempts = await Promise.all([0, 1].map(() =>
    apiRequest<{ error: { code: string } }>(ui.browser, "POST", `/api/takeoff/jobs/${jobId}/resubmit`)));
  expect(attempts.map(response => [response.status, response.body.error.code])).toEqual([[422, "AI_PROVIDER"], [422, "AI_PROVIDER"]]);
  const detail = await apiRequest<{ data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}`);
  expect(detail.body.data.job).toMatchObject({ id: jobId, status: "canceled", retry_count: 0, can_resubmit: false });
  expect((await readEstimate(ui.browser, ids.versionId)).items).toEqual(before.items);
  await recordEvidence(ui.army, "TKW06-historical-resubmit", { ids, jobId, attempts: attempts.map(response => response.status), unchanged: true,
    boundary: "Historical provider is blocked. LOCAL05 checks two relaunch refusals after a definitive ChatGPT end." });
});

armyTest("TKW07 a historical batch keeps its reference and cannot be requeued", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, jobId, fileName } = await launchWorkerCsv(ui, "TKW07", "historical");
  await createLineViaApi(ui.browser, ids.versionId, `${ui.army.runPrefix} retained batch estimate line`, { quantity: 2, unit_price_ht_cents: 1250 });
  expect((await apiRequest(ui.browser, "DELETE", `/api/estimates/${ids.versionId}/lock`)).status).toBe(200);
  const before = await readEstimate(ui.browser, ids.versionId);
  expect([before.version.total_ht_cents, before.version.total_tax_cents, before.version.total_ttc_cents]).toEqual([2500, 500, 3000]);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (process.env.E2E_ARMY_BLOCK_WORKERS !== "1" || process.env.E2E_ARMY_TAKEOFF_WORKER !== "1" ||
    !/^ARMY-[A-Za-z0-9-]+$/.test(ui.army.runPrefix) || ![ids.projectId, ids.versionId, jobId].every(value => uuid.test(value)) ||
    !ui.army.ownedEstimates.some(owned => owned.projectId === ids.projectId && owned.versionId === ids.versionId)) {
    throw new Error("Batch scheduling requires this invocation's exact owned worker fixture.");
  }
  let backend: URL, database: URL;
  try {
    backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    database = new URL(process.env.E2E_ARMY_LOCAL_DB_URL ?? "");
  } catch { throw new Error("Batch scheduling requires explicit owned loopback transports; values withheld."); }
  if (backend.protocol !== "http:" || !["postgres:", "postgresql:"].includes(database.protocol) ||
    [backend, database].some(url => !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || ["45585", "33485"].includes(url.port)) ||
    backend.hostname !== process.env.E2E_ALLOWED_SUPABASE_HOST) {
    throw new Error("Batch scheduling cannot target a shared or non-loopback backend.");
  }
  const owner = await ownedEstimateContext(ids.projectId);
  const batchId = `batches/army-${randomUUID()}`;
  const ownedJob = `j.id = '${jobId}'::uuid AND j.tenant_id = '${owner.tenantId}'::uuid
    AND j.estimate_version_id = '${ids.versionId}'::uuid AND j.created_by = '${owner.userId}'::uuid
    AND EXISTS (SELECT 1 FROM public.estimate_versions v JOIN public.estimate_projects p ON p.id = v.project_id
      JOIN public.tenants t ON t.id = p.tenant_id AND t.is_active AND t.name ~ '^ARMY\\y'
      WHERE v.id = j.estimate_version_id AND v.tenant_id = j.tenant_id AND v.calc_engine_version = 3
        AND p.id = '${ids.projectId}'::uuid AND p.user_id = '${owner.userId}'::uuid AND p.name = '${ui.army.runPrefix}-TKW07')`;
  type BatchState = {
    id: string; status: string; retryCount: number; attempts: number; batchId: string; batchState: string; fileName: string;
    dueAt: string | null;
    errorCode: string | null; completedAt: string | null; lastErrorAt: string | null; leaseToken: string | null; leaseExpiresAt: string | null;
    dispatch: { status: string; trigger: string; correlationId: string }; resultIds: string[]; itemIds: string[];
  };
  const readState = async () => {
    const rows = await querySql(`SELECT jsonb_build_object('id', j.id, 'status', j.status, 'retryCount', j.retry_count,
      'attempts', j.provider_reconcile_attempt_count, 'batchId', j.provider_batch_id, 'batchState', j.provider_batch_state,
      'fileName', j.source_file_name, 'errorCode', j.error_code, 'completedAt', j.completed_at, 'lastErrorAt', j.last_error_at,
      'dueAt', j.provider_reconcile_due_at, 'leaseToken', j.provider_reconcile_lease_token, 'leaseExpiresAt', j.provider_reconcile_lease_expires_at,
      'dispatch', jsonb_build_object('status', j.dispatch_status, 'outcome', j.dispatch_outcome, 'trigger', j.dispatch_trigger,
        'correlationId', j.dispatch_correlation_id, 'updatedAt', j.dispatch_updated_at),
      'resultIds', coalesce((SELECT jsonb_agg(r.id ORDER BY r.id) FROM public.takeoff_results r WHERE r.job_id = j.id), '[]'::jsonb),
      'itemIds', coalesce((SELECT jsonb_agg(i.id ORDER BY i.id) FROM public.takeoff_items i WHERE i.job_id = j.id), '[]'::jsonb))
      FROM public.takeoff_jobs j WHERE ${ownedJob} AND current_user = 'postgres';\n`);
    expect(rows).toHaveLength(1);
    return JSON.parse(rows[0]) as BatchState;
  };
  const prepared = await querySql(`BEGIN;
    DO $army_tkw07$ DECLARE affected integer; BEGIN
      IF current_user <> 'postgres' THEN RAISE EXCEPTION 'Native fixture owner required'; END IF;
      UPDATE public.takeoff_jobs j SET status = 'failed', processing_strategy = 'batch', provider_batch_id = '${batchId}',
        provider_batch_state = 'running', provider_batch_updated_at = clock_timestamp(), retry_count = 1,
        completed_at = clock_timestamp() - interval '10 minutes', last_error_at = clock_timestamp() - interval '10 minutes',
        error_code = 'AI_TIMEOUT', error_message = 'ARMY controlled batch scheduling timeout', next_retry_at = null,
        provider_reconcile_due_at = clock_timestamp() - interval '10 minutes', provider_reconcile_attempt_count = 3,
        provider_reconcile_lease_token = null, provider_reconcile_lease_expires_at = null
        WHERE ${ownedJob} AND j.status = 'pending' AND j.processing_lease_token IS NULL;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected <> 1 THEN RAISE EXCEPTION 'Exactly one owned UI upload must be prepared'; END IF;
    END $army_tkw07$;
    COMMIT;
    SELECT 'ARMY_BATCH_SCHEDULING_PREPARED';\n`);
  expect(prepared).toContain("ARMY_BATCH_SCHEDULING_PREPARED");
  const seeded = await readState();
  expect(seeded).toMatchObject({ id: jobId, status: "failed", retryCount: 1, attempts: 3, batchId, batchState: "running", fileName,
    errorCode: "AI_TIMEOUT", leaseToken: null, leaseExpiresAt: null, resultIds: [], itemIds: [] });
  const resubmit = await apiRequest<{ error: { code: string } }>(ui.browser, "POST", `/api/takeoff/jobs/${jobId}/resubmit`);
  expect([resubmit.status, resubmit.body.error.code]).toEqual([422, "AI_PROVIDER"]);
  expect(await readState()).toEqual(seeded);
  const refused = [{ command: "resubmit", status: resubmit.status }];
  const detail = await apiRequest<{ data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}`);
  expect(detail.body.data.job).toMatchObject({ id: jobId, status: "failed", can_resubmit: false });
  // The failed row of a former provider's job says so and offers no recovery action (a later analysis lists it, as in TKW05).
  await (await localTakeoffFixture(ui.army, ids)).seed("A", [{ designation: "ARMY nouvelle analyse", quantity: 1, unit: "u", confidence: 1 }]);
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
  const failedRow = ui.screen.getByRole("row").filter({ hasText: "Échec :" });
  await failedRow.getByText("Détails", { exact: true }).click();
  await expect(failedRow).toContainText("Ce fournisseur IA ne permet plus de relancer cette analyse.");
  await expect(failedRow.getByRole("button", "Relancer", { exact: true })).toHaveCount(0);
  await expect(failedRow.getByRole("button", "Vérifier la reprise", { exact: true })).toHaveCount(0);
  expect(await readState()).toEqual(seeded);
  expect((await readEstimate(ui.browser, ids.versionId)).items).toEqual(before.items);
  await recordEvidence(ui.army, "TKW07-historical-batch", { ids, jobId, batchId, seeded, refused, unchanged: true,
    boundary: "An owned historical batch reference is preserved; no provider or remote dispatch is invoked." });
});

// Lot 3 (one resume policy): the list, the detail and the retry command decide with the same policy. Three analyses of one
// affaire stopped as the previous application version leaves them (no recorded end): the list says what each member may do
// and why, from its own rows; the command reads the role and the affaire again when it is called. This application is a
// production build, which runs no local ChatGPT analysis: before this policy it offered « Soumettre à nouveau » on a local
// job and refused the click (422); it now says where the retry runs. The retry on the Mac is LOCAL05's and the unit tests'.
armyTest("TKW13 the list decides the resume of several stopped analyses without reading them, and the retry command agrees", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const owner = await signUpWorkerOwner(ui, "RESUME");
  const { ids, jobId: localId, fileName, before } = await launchWorkerCsv(ui, "TKW13", "local", owner);
  const { client, tenantId } = await localTakeoffWorkerClient(ui.army, ids.versionId, owner.email, owner.password);
  const bytes = Buffer.from("designation;quantity;unit\nARMY worker pipe;12.5;m\n");
  const seed = async (provider: "local" | "historical") => {
    const jobId = randomUUID();
    const sourcePath = `${tenantId}/${jobId}/${fileName}`;
    expect((await client.storage.from("takeoff-files").upload(sourcePath, bytes, { contentType: "text/csv" })).error).toBeNull();
    const inserted = await client.from("takeoff_jobs").insert({ id: jobId, tenant_id: tenantId, estimate_version_id: ids.versionId,
      created_by: owner.userId, level: "A", status: "pending", source_file_name: fileName, source_file_path: sourcePath,
      source_file_type: "text/csv", source_file_size_bytes: bytes.length,
      ...provider === "historical" ? { execution_provider: "gemini" } : await ownedWorkerJobOwner() }).select("id").single();
    expect(inserted.error).toBeNull();
    return jobId;
  };
  // Created oldest first: the list shows the newest first.
  const scheduledId = await seed("local");
  const legacyId = await seed("historical");
  const stop = async (jobId: string, failure: string) => expect(await querySql(`update public.takeoff_jobs set status = 'failed',
      started_at = clock_timestamp() - interval '2 minutes', completed_at = clock_timestamp() - interval '1 minute',
      last_error_at = clock_timestamp() - interval '1 minute', ${failure}
    where id = '${jobId}' and tenant_id = '${tenantId}' and status = 'pending' and analysis_outcome is null and current_user = 'postgres'
    returning id;\n`)).toEqual([jobId]);
  await stop(localId, "error_code = 'AI_PROVIDER', error_message = 'ARMY controlled terminal provider failure', next_retry_at = null");
  await stop(scheduledId, "error_code = 'AI_TIMEOUT', error_message = 'ARMY controlled timeout', next_retry_at = clock_timestamp() + interval '1 hour'");
  await stop(legacyId, "error_code = 'AI_TIMEOUT', error_message = 'ARMY historical timeout', next_retry_at = null");
  const stored = async (jobId: string) => querySql(`select status || ':' || retry_count from public.takeoff_jobs where id = '${jobId}'`);
  type Refusal = { error: { code: string; details: { resume: unknown } } };
  const resubmit = (jobId: string) => apiRequest<Refusal>(ui.browser, "POST", `/api/takeoff/jobs/${jobId}/resubmit`);

  const rows = ui.screen.getByRole("row").filter({ hasText: "Échec :" });
  const [legacyRow, scheduledRow, localRow] = [0, 1, 2].map((index) => rows.nth(index));
  const retry = (row: typeof localRow) => row.getByRole("button", "Relancer", { exact: true });
  const unavailable = "Pour soumettre cette analyse à nouveau, ouvrez MergeOne sur le Mac connecté.";
  const detailReads: string[] = [];
  await ui.browser.route(JOB_DETAIL_READ, async (route) => {
    if (route.request.method === "GET") detailReads.push(new URL(route.request.url).pathname);
    await route.fallback();
  });
  try {
    await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
    await expect(rows).toHaveCount(3);
    for (const row of [legacyRow, scheduledRow, localRow]) await row.getByText("Détails", { exact: true }).click();
    await expect(localRow).toContainText("Le service d’analyse n’a pas pu terminer le métré.");
    await expect(localRow).toContainText("Relances utilisées : 0 sur 3");
    await expect(localRow).toContainText(unavailable);
    // The failure says what happened; only the decision says what to do (fix round 1): no « Relancez » beside a wait.
    await expect(scheduledRow).toContainText("Délai dépassé.");
    await expect(scheduledRow).not.toContainText("Relancez");
    await expect(scheduledRow).toContainText(/Une reprise automatique est programmée à partir du \d/);
    await expect(legacyRow).toContainText("Ce fournisseur IA ne permet plus de relancer cette analyse. Préparez une nouvelle analyse depuis l’affaire.");
    for (const row of [legacyRow, scheduledRow, localRow]) {
      await expect(retry(row)).toHaveCount(0);
      await expect(row).not.toContainText(/AI_PROVIDER|AI_TIMEOUT|\(code /);
    }
    // The banner follows the newest analysis's decision (a new analysis, for an operator who may write the affaire).
    await expect(ui.screen.getByRole("button", "Préparer un nouveau métré", { exact: true })).toBeVisible();
    expect(detailReads).toEqual([]);
  } finally {
    await ui.browser.unroute(JOB_DETAIL_READ);
  }

  // The list, each detail and the command give the same decision.
  const decided = { [localId]: ["none", "execution_unavailable"], [scheduledId]: ["wait_retry", "retry_scheduled"],
    [legacyId]: ["new_analysis", "legacy_provider"] };
  const activity = await apiRequest<{ data: TakeoffActivityCenterResponse }>(ui.browser, "GET", `/api/takeoff/activity-center?project_id=${ids.projectId}`);
  expect(activity.status).toBe(200);
  for (const [jobId, [action, reason]] of Object.entries(decided)) {
    const row = activity.body.data.jobs.find((job) => job.jobId === jobId);
    expect(row?.resume, jobId).toMatchObject({ action, reason });
    const detail = await apiRequest<{ data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}`);
    expect(detail.body.data.job.resume, jobId).toEqual({ action, reason, available_at: row!.resume?.availableAt });
    expect(detail.body.data.job.can_resubmit, jobId).toBe(false);
  }
  const refusedHere = await resubmit(localId);
  expect([refusedHere.status, refusedHere.body.error.code]).toEqual([422, "AI_PROVIDER"]);
  expect(refusedHere.body.error.details.resume).toEqual({ action: "none", reason: "execution_unavailable", available_at: null });
  const refusedScheduled = await resubmit(scheduledId);
  expect([refusedScheduled.status, refusedScheduled.body.error.code]).toEqual([409, "CONFLICT"]);
  expect(refusedScheduled.body.error.details.resume).toMatchObject({ action: "wait_retry", reason: "retry_scheduled" });

  // The role changes after the read: the command reads it again and refuses with the reason the list then gives.
  const [role] = await querySql(`select role from public.tenant_memberships where user_id = '${owner.userId}' and tenant_id = '${tenantId}'`);
  expect(["admin", "engineer"]).toContain(role);
  await querySql(`update public.tenant_memberships set role = 'viewer' where user_id = '${owner.userId}' and tenant_id = '${tenantId}'`);
  try {
    const refusedRole = await resubmit(localId);
    expect([refusedRole.status, refusedRole.body.error.code]).toEqual([403, "FORBIDDEN"]);
    expect(refusedRole.body.error.details.resume).toEqual({ action: "none", reason: "read_only", available_at: null });
    await ui.browser.reload();
    for (const row of [legacyRow, localRow]) await row.getByText("Détails", { exact: true }).click();
    await expect(localRow).toContainText("Ce profil ne peut pas relancer l’analyse. Contactez un ingénieur ou un administrateur.");
    // The job's own facts come first, for a reader too; the banner offers the reader no launch either.
    await expect(legacyRow).toContainText("Ce fournisseur IA ne permet plus de relancer cette analyse. Un ingénieur ou un administrateur peut préparer une nouvelle analyse.");
    await expect(ui.screen.getByRole("button", "Préparer un nouveau métré", { exact: true })).toHaveCount(0);
  } finally {
    await querySql(`update public.tenant_memberships set role = '${role}' where user_id = '${owner.userId}' and tenant_id = '${tenantId}'`);
  }

  // Another administrator of the tenant: only the launcher may spend the plan of an existing job.
  const colleague = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "OTHER" });
  await querySql(`update public.tenant_memberships set is_default = false where user_id = '${colleague.userId}';
    insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values ('${tenantId}', '${colleague.userId}', 'admin', true)`);
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
  await expect(rows).toHaveCount(3);
  await localRow.getByText("Détails", { exact: true }).click();
  await expect(localRow).toContainText(
    "Seule la personne qui a lancé cette analyse peut la démarrer avec son forfait. Préparez une nouvelle analyse avec votre forfait.");
  await expect(retry(localRow)).toHaveCount(0);
  const refusedOther = await resubmit(localId);
  expect([refusedOther.status, refusedOther.body.error.code]).toEqual([403, "FORBIDDEN"]);
  expect(refusedOther.body.error.details.resume).toEqual({ action: "new_analysis", reason: "launched_by_other", available_at: null });

  for (const jobId of [localId, scheduledId, legacyId]) expect(await stored(jobId), jobId).toEqual(["failed:0"]);
  expect((await readEstimate(ui.browser, ids.versionId)).items).toEqual(before.items);
  await recordEvidence(ui.army, "TKW13-resume-policy", { ids, localId, scheduledId, legacyId, detailReads, decided,
    refused: { here: "execution_unavailable", scheduled: "retry_scheduled", role: "read_only", other: "launched_by_other" },
    boundary: "Stopped analyses seeded on the owned stack as the previous version leaves them; production app without local analysis; "
      + "no provider call, no job or estimate write." });
});

// TI-662 (L3): the vector reading of a level C plan is persisted beside its result, read back by the review
// viewer under the user's session, and invisible to another tenant (API and RLS). Fictional plan, no model.
// Review of PR #147: the room measured on its closed polygon is persisted and drawn with the networks.
// CI of PR #147 (written before the fix): TKW08 and TKW09 seeded their pending jobs as the campaign account, whose
// admission budget (10 per user and tenant in 24 h, never freed) the other takeoff journeys of the stack also spend:
// after one earlier job in its CI shard, TKW09 was refused TAKEOFF_JOB_ADMISSION_LIMIT (it alone was the account's
// 10th admission of the file). Each now runs as its own dedicated owner and spends none of the campaign's budget.
armyTest("TKW08 a vector plan read at level C persists its measured networks and room, shows them in the review and stays invisible to another tenant", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, jobId, fileName, tenantId, planFileId, seedJob, owner: jobOwner } = await launchWorkerVectorPlan(ui);
  const completed = await startOwnedWorker(ui, ids, jobId, "success", { vectors: true, owner: jobOwner }).done;
  expect(completed.outcome.status).toBe("completed");
  expect(completed.job).toMatchObject({ status: "completed", level: "C" });
  expect(completed.providerCalls).toBe(1);
  expect(completed.resultIds).toHaveLength(1);
  const [resultId] = completed.resultIds;
  // Both readings stay available as evidence. The model lines await inclusion, and the format-only
  // scale keeps the vector lines as alternative readings.
  expect(completed.items.map(({ designation, quantity, unit, source_file_name, source_page, is_excluded, exclusion_reason }) =>
    ({ designation, quantity, unit, source_file_name, source_page, is_excluded, exclusion_reason }))).toEqual([
    { designation: "ARMY worker pipe", quantity: 12.5, unit: "m", source_file_name: fileName, source_page: 1,
      is_excluded: true, exclusion_reason: expect.stringContaining("lue par le modèle") },
    { designation: "ARMY worker valve", quantity: 3, unit: "u", source_file_name: fileName, source_page: 1,
      is_excluded: true, exclusion_reason: expect.stringContaining("Comptage à vérifier") },
    ...VECTOR_PLAN.networks.map((entry) => ({ designation: entry.designation, quantity: entry.length_m, unit: "ml", source_file_name: fileName, source_page: 1,
      is_excluded: true, exclusion_reason: "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut." })),
    // The room: its closed polygon's area (4.00 × 3.50 m), never the printed 13.80 m².
    { designation: VECTOR_PLAN.room.designation, quantity: VECTOR_PLAN.room.area_m2, unit: "m2", source_file_name: fileName, source_page: 1,
      is_excluded: true, exclusion_reason: "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut." },
  ]);
  const vectorItemIds = Object.fromEntries(completed.items.filter((item) => item.unit === "ml").map((item) => [item.designation, item.id]));
  const roomItemId = completed.items.find((item) => item.designation === VECTOR_PLAN.room.designation)!.id;
  expect(completed.vectorPages).toEqual([{ id: expect.any(String), tenantId, resultId, planFileId, sourceFileName: fileName, sourcePage: 1,
    scale: { status: "format", denominator: VECTOR_PLAN.denominator }, detection: 1, classes: ["mur", "EF", "EUV"],
    // Classes read by keywords; without MERGEONE_TAKEOFF_DECISIONS, no Decisions summary (TI-662 L3d).
    sources: ["keyword", "keyword", "keyword"], confidences: [null, null, null], decisions: null }]);
  const [vectorPage] = completed.vectorPages;
  expect([...completed.geometries].sort((left, right) => (left.network ?? "").localeCompare(right.network ?? ""))).toEqual([
    { itemId: roomItemId, tenantId, pageId: vectorPage.id, kind: "surface", network: null, lengthM: null, segments: 0 },
    ...VECTOR_PLAN.networks.map((entry) => ({ itemId: vectorItemIds[entry.designation], tenantId, pageId: vectorPage.id, kind: "network",
      network: entry.network, lengthM: entry.length_m, segments: 1 }))]);

  // The API the viewer reads, under the owner's session.
  const read = await apiRequest<{ ok: boolean; data: TakeoffVectorReadingResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
  expect([read.status, read.body.ok]).toEqual([200, true]);
  // A plan-set job's pages go through their plan file: the job's own source is never signed for them.
  expect(read.body.data.source_download_url).toBeNull();
  expect(read.body.data.pages).toHaveLength(1);
  const [page] = read.body.data.pages;
  expect(page).toMatchObject({ id: vectorPage.id, plan_file_id: planFileId, source_file_name: fileName, source_page: 1 });
  expect(page.reading).toMatchObject({ mode: "layers", size_pt: VECTOR_PLAN.pageSize, location: { zone: "Z2", level: "R+1", source: "file_name" },
    scale: { status: "format", reason: null, denominator: 50, format: { cartouche: "Format A3", page_mm: [420, 297], matches: true } }, detection: 1 });
  expect(page.items.filter((item) => item.geometry.kind === "network").map(({ takeoff_item_id, geometry }) => ({ takeoff_item_id, network: geometry.network,
    material: geometry.material, dn: geometry.dn, length_m: geometry.length_m, zone: geometry.zone, level: geometry.level }))
    .sort((left, right) => (left.network ?? "").localeCompare(right.network ?? ""))).toEqual([
    { takeoff_item_id: vectorItemIds["EF PER DN 16"], network: "EF", material: "per", dn: 16, length_m: 5, zone: "Z2", level: "R+1" },
    { takeoff_item_id: vectorItemIds["EU/EV PVC DN 40"], network: "EUV", material: "pvc", dn: 40, length_m: 3, zone: "Z2", level: "R+1" },
  ]);
  // Centreline of the EF pipe: 100 mm from x = 200 pt at y = 500 pt (PDF), i.e. 341.89 pt from the top, in metres at 1/50.
  const metres = (points: number) => Math.round(((points * 25.4) / 72) * 50) / 1000;
  const ef = page.items.find((item) => item.geometry.network === "EF")!;
  expect(ef.geometry.segments_m).toHaveLength(1);
  const [x0, y0, x1, y1] = ef.geometry.segments_m[0];
  expect([x0, y0, x1, y1].map((value) => Math.round(value * 100) / 100)).toEqual([metres(200), metres(841.89 - 500), metres(200) + 5, metres(841.89 - 500)]
    .map((value) => Math.round(value * 100) / 100));
  // The room: area and outline in metres from the page's top-left corner (80 × 70 mm from x = 650 pt, y = 400 pt), its printed surface as control.
  const room = page.items.find((item) => item.geometry.kind === "surface")!;
  expect(room).toMatchObject({ takeoff_item_id: roomItemId, geometry: { network: null, material: null, dn: null, zone: "Z2", level: "R+1",
    groups: [page.reading.groups.find((group) => group.class === "mur")!.id], segments_m: [], length_m: null, area_m2: VECTOR_PLAN.room.area_m2, transform: null } });
  const left = metres(VECTOR_PLAN.room.x), bottom = metres(841.89 - VECTOR_PLAN.room.y);
  expect(room.geometry.polygon_m!.map((value) => Math.round(value * 100) / 100)).toEqual([left, bottom, left + 4, bottom, left + 4, bottom - 3.5, left, bottom - 3.5, left, bottom]
    .map((value) => Math.round(value * 100) / 100));
  expect(page.reading.surfaces).toEqual([{ room: VECTOR_PLAN.room.room, printed_m2: VECTOR_PLAN.room.printed_m2, polygon_m2: VECTOR_PLAN.room.area_m2, deviation: 0.0145 }]);

  // The review viewer: plan, scale, detection, networks and their toggles.
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  const viewer = ui.screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(viewer.getByText("Échelle 1/50 format conforme", { exact: true })).toBeVisible();
  const exportButton = viewer.getByRole("button", "Exporter le métré de la feuille (DXF)", { exact: true });
  await exportButton.click();
  await expect(viewer.getByText("Aucune géométrie retenue et exportable sur cette feuille.", { exact: true })).toBeVisible();
  const detail = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", `/api/takeoff/jobs/${jobId}?items_limit=100`);
  const retained = detail.body.data.items.data.filter(item => item.id === ef.takeoff_item_id || item.id === roomItemId);
  expect(retained).toHaveLength(2);
  const update = await apiRequest<{ data: { results: {success: boolean}[] } }>(browser, "PATCH", `/api/takeoff/jobs/${jobId}/items`, {
    items: retained.map(item => ({ item_id: item.id, updated_at: item.updated_at, fields: { is_excluded: false, exclusion_reason: null } })),
  });
  expect(update.body.data.results.map(result => result.success)).toEqual([true,true]);
  const download = await browser.waitForDownload(() => exportButton.click());
  const exported = readDxf(await readFile(await resolveDownload(download)));
  expect(exported.units.metresPerUnit).toBe(1);
  expect(Array.from(exported.paths.length).some(value => Math.abs(value - 5) < 0.001)).toBe(true);
  expect(Array.from(exported.paths.area).some(value => Math.abs(value - 14) < 0.01)).toBe(true);
  await verifyDesktopSheet(ui, roomItemId);
  const variant = await apiRequest<{data:{version_id:string}}>(browser,"POST",`/api/estimates/${ids.versionId}/variants`,{});
  expect(variant.status).toBe(201);
  const variantId = variant.body.data.version_id;
  ownEstimate(army,{projectId:ids.projectId,versionId:variantId});
  await querySql(`insert into public.takeoff_version_links(tenant_id,takeoff_job_id,source_version_id,target_version_id) values ('${tenantId}','${jobId}','${ids.versionId}','${variantId}') on conflict(takeoff_job_id,target_version_id) do nothing`);
  await viewer.getByRole("button","Exploiter les tracés",{exact:true}).click();
  const workbench=screen.getByRole("dialog","Exploiter les tracés du métré");
  await workbench.getByLabel("Tracé retenu").selectOption({value:roomItemId});
  await workbench.getByLabel("Hauteur ou épaisseur (m)").fill("0.3");
  await workbench.getByRole("button","Afficher cet ouvrage en 3D").click();
  await expect(workbench.getByRole("img","Projection 3D des ouvrages mesurés")).toBeVisible();
  await workbench.getByLabel("Outil",{exact:true}).selectOption({value:"commande"});
  await workbench.getByRole("button","Calculer les quantités").click();
  const orderFile=await browser.waitForDownload(()=>workbench.getByRole("button","Exporter le quantitatif de commande").click());
  const order=JSON.parse(await readFile(await resolveDownload(orderFile),"utf8"));
  expect(order.source.page).toBe(1);
  expect(order.data.result.netArea).toBeCloseTo(14,2);
  await workbench.getByLabel("Outil",{exact:true}).selectOption({value:"prix"});
  await workbench.getByLabel("Poste mesuré").selectOption({value:ef.takeoff_item_id});
  await workbench.getByRole("button","Charger les devis de l’affaire").click();
  await workbench.getByLabel("Brouillon",{exact:true}).selectOption({value:variantId});
  await workbench.getByLabel("Prix unitaire HT (EUR)").fill("12.34");
  await workbench.getByLabel("Libellé au devis").fill("Portion EF fictive");
  await workbench.getByRole("button","Simuler dans le devis").click();
  await workbench.getByRole("button","Confirmer l’affectation du tracé").click();
  await expect(workbench.getByText("Affectation enregistrée dans le devis.",{exact:true})).toBeVisible();
  const proof=await querySql(`select count(*) from public.estimate_items where version_id='${variantId}' and source_job_id='${jobId}' and title='Option · Portion EF fictive' and quantity>0 and source_metadata ? 'geometry_price'`);
  expect(String(proof).trim()).toBe("1");
  const copy = await apiRequest<{data:{version_id:string}}>(browser, "POST", `/api/estimates/${variantId}/variants`, {});
  expect(copy.status).toBe(201);
  const copyId=copy.body.data.version_id;
  ownEstimate(army,{projectId:ids.projectId,versionId:copyId});
  await workbench.getByRole("button","Charger les devis de l’affaire").click();
  await workbench.getByLabel("Brouillon",{exact:true}).selectOption({value:copyId});
  await workbench.getByLabel("Libellé au devis").fill("Reprise fictive");
  await workbench.getByRole("button","Simuler dans le devis").click();
  await expect(workbench.getByText("Cette version reprend déjà l’affectation de ce tracé.",{exact:true})).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(viewer.getByText("Détection 100 %", { exact: true })).toBeVisible();
  const networks = viewer.getByRole("group", "Réseaux", { exact: true });
  await expect(networks).toContainText("EF 5.00 m");
  await expect(networks).toContainText("EUV 3.00 m");
  await expect(networks).not.toContainText("à revoir");
  await expect(viewer.getByRole("group", "Surfaces", { exact: true })).toContainText("Surfaces (1) 14.00 m²");
  const shown = viewer.getByText(/éléments affichés$/);
  await expect(shown).toHaveText("3 / 3 éléments affichés");
  // The plan itself is drawn under the geometry: a painted canvas, no rendering error, the EF centreline where the PDF draws it.
  await expect(viewer.getByText(/n’a pas pu être (affiché|chargée)|n’est pas disponible/)).toHaveCount(0);
  const drawn = await readVectorViewerDrawing(ui);
  expect(drawn.canvasWidth).toBeGreaterThan(0);
  expect(drawn.inked).toBeGreaterThan(0); // the blue pipes of the PDF, painted by pdfjs
  expect(drawn.lines.map((line) => line.network).sort()).toEqual(["EF", "EUV"]);
  const efLine = drawn.lines.find((line) => line.network === "EF")!;
  // In page fractions: from x = 200 pt over 283.46 pt (100 mm), at 341.89 pt from the top, on a 1190.55 × 841.89 pt page.
  expect([efLine.x1 / drawn.width, (efLine.x2 - efLine.x1) / drawn.width, efLine.y1 / drawn.height, efLine.y2 / drawn.height].map((value) => Math.round(value * 1000) / 1000))
    .toEqual([200 / 1190.55, 283.46 / 1190.55, 341.89 / 841.89, 341.89 / 841.89].map((value) => Math.round(value * 1000) / 1000));
  // The room's outline where the PDF draws it, in page fractions (x over the width, y over the height, from the top).
  expect(drawn.polygons).toHaveLength(1);
  const roomCorners = [650, 441.89, 876.77, 441.89, 876.77, 243.47, 650, 243.47, 650, 441.89];
  expect(drawn.polygons[0].map((value, index) => Math.round((value / (index % 2 === 0 ? drawn.width : drawn.height)) * 1000) / 1000))
    .toEqual(roomCorners.map((value, index) => Math.round((value / (index % 2 === 0 ? 1190.55 : 841.89)) * 1000) / 1000));
  // The page fits its frame, which appears with the reading after the loading message; on a phone the frame narrows
  // and the page fits it again (review of PR #317: the first page kept 0.25 px per point, measured before the frame).
  const fit = async () => { const { plan, frame } = await readVectorViewerFit(ui); return { plan, frame, fits: plan === frame }; };
  await expect.poll(fit).toMatchObject({ fits: true });
  const desktopFit = await fit();
  expect(desktopFit.frame).toBeGreaterThan(400);
  await ui.browser.setViewport({ width: 390, height: 844 });
  await expect.poll(async () => { const now = await fit(); return { ...now, narrower: now.frame > 0 && now.frame < desktopFit.frame }; })
    .toMatchObject({ fits: true, narrower: true });
  await ui.browser.setViewport({ width: 1280, height: 800 });
  await expect.poll(fit).toMatchObject({ fits: true, frame: desktopFit.frame });
  const efToggle = viewer.getByRole("checkbox", "Afficher EF", { exact: true });
  const euvToggle = viewer.getByRole("checkbox", "Afficher EUV", { exact: true });
  const surfacesToggle = viewer.getByRole("checkbox", "Afficher les surfaces", { exact: true });
  const roomPolygon = ui.browser.locator("section[aria-label='Lecture vectorielle du plan'] svg polygon[data-kind='surface']");
  await efToggle.click({ modifiers: ["Alt"] });
  await expect(shown).toHaveText("1 / 3 éléments affichés");
  await expect(efToggle).toBeChecked();
  await expect(euvToggle).not.toBeChecked();
  await expect(surfacesToggle).not.toBeChecked();
  await expect(roomPolygon).toHaveCount(0);
  await euvToggle.click();
  await expect(shown).toHaveText("2 / 3 éléments affichés");
  await surfacesToggle.click();
  await expect(shown).toHaveText("3 / 3 éléments affichés");
  await expect(roomPolygon).toHaveCount(1);
  await efToggle.click();
  await expect(shown).toHaveText("2 / 3 éléments affichés");
  await expect(efToggle).not.toBeChecked();
  await recordEvidence(ui.army, "TKW08-vector-review", { ids, jobId, resultId, vectorPage, geometries: completed.geometries, items: completed.items,
    reading: { scale: page.reading.scale, detection: page.reading.detection, location: page.reading.location },
    boundary: "Owned worker with MERGEONE_TAKEOFF_VECTORS=1, real extraction and persistence; level C provider controlled; fictional vector plan." });

  await app.open("/dashboard/profile");
  await waitForHydration(browser);
  await screen.getByRole("button", /^Compte de /).click();
  await screen.getByLabel("Langue de l’interface", { exact: true }).selectOption({ value: "en" });
  await expect(screen.getByRole("heading", "My profile", { exact: true })).toBeVisible();
  await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  await screen.getByRole("button", "Work with measured shapes", { exact: true }).click();
  const toolsEn = screen.getByRole("dialog", "Measured shapes and quantities");
  await toolsEn.getByLabel("Tool", { exact: true }).selectOption({ value: "3d" });
  await toolsEn.getByLabel("Retained shape").selectOption({ value: roomItemId });
  await toolsEn.getByLabel("Height or thickness (m)").fill("0.3");
  await toolsEn.getByRole("button", "Show this building element in 3D").click();
  await expect(toolsEn.getByRole("img", "3D view of measured building elements")).toBeVisible();
  await toolsEn.getByLabel("Tool", { exact: true }).selectOption({ value: "commande" });
  await toolsEn.getByLabel("Work item", { exact: true }).selectOption({ value: "terre" });
  await toolsEn.getByLabel(/Successive cross-sections/).fill("0;2;1\n10;4;0");
  await toolsEn.getByRole("button", "Calculate the quantities").click();
  await expect(toolsEn.getByText("Cut volume (m³)", { exact: true })).toBeVisible();
  await expect(toolsEn.getByRole("button", "Export quantities to order")).toBeVisible();
  const quantities = await browser.evaluate(() => Array.from(
    document.querySelectorAll('[role="dialog"] dl dt'), (label) => [label.textContent, label.nextElementSibling?.textContent ?? null],
  ));
  expect(quantities).toEqual([["Cut volume (m³)", "30"], ["Fill volume (m³)", "5"], ["Surplus cut volume (m³)", "25"]]);
  await app.open("/dashboard/profile");
  await screen.getByRole("button", /^Account for /).click();
  await screen.getByLabel("Interface language", { exact: true }).selectOption({ value: "fr" });
  await expect(screen.getByRole("heading", "Mon profil", { exact: true })).toBeVisible();

  // Control: the same plan read without MERGEONE_TAKEOFF_VECTORS writes no vector row and no vector item.
  const controlJobId = await seedJob();
  const control = await startOwnedWorker(ui, ids, controlJobId, "success", { owner: jobOwner }).done;
  expect(control.outcome.status).toBe("completed");
  expect(control.job).toMatchObject({ status: "completed", level: "C" });
  expect([control.vectorPages, control.geometries, control.items.map((item) => item.designation)])
    .toEqual([[], [], ["ARMY worker pipe", "ARMY worker valve"]]);
  const controlRead = await apiRequest<{ ok: boolean; data: TakeoffVectorReadingResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${controlJobId}/vector-pages`);
  expect([controlRead.status, controlRead.body.data.pages]).toEqual([200, []]);
  await recordEvidence(ui.army, "TKW08-flag-off-control", { controlJobId, items: control.items, vectorPages: control.vectorPages });

  // Another tenant: its owner sees neither the job nor its vector reading, through the API or the RLS.
  const owner = await ownedEstimateContext(ids.projectId);
  expect(owner).toMatchObject({ tenantId, userId: jobOwner.userId });
  const foreign = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "VEC" });
  expect(foreign.tenantId).not.toBe(tenantId);
  const denied = await apiRequest<{ ok: boolean; data?: unknown; error?: { code: string } }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
  expect([denied.status, denied.body.ok, denied.body.data, denied.body.error?.code]).toEqual([404, false, undefined, "TAKEOFF_JOB_NOT_FOUND"]);
  const deniedFinancial = await apiRequest(ui.browser, "GET", `/api/takeoff/jobs/${jobId}/review-context`);
  expect(deniedFinancial.status).toBe(404);
  const rows = async (userId: string) => {
    const claims = JSON.stringify({ sub: userId, role: "authenticated" });
    const output = await querySql(`BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '${claims}', true) IS NOT NULL;
SELECT 'ARMY_TKW08 ' || jsonb_build_object('pages', (SELECT count(*) FROM public.takeoff_vector_pages WHERE job_id = '${jobId}'::uuid),
  'geometries', (SELECT count(*) FROM public.takeoff_item_geometries WHERE job_id = '${jobId}'::uuid))::text;
ROLLBACK;\n`);
    const line = output.find((entry) => entry.startsWith("ARMY_TKW08 "));
    expect(line).toBeDefined();
    return JSON.parse(line!.slice("ARMY_TKW08 ".length)) as { pages: number; geometries: number };
  };
  expect(await rows(owner.userId)).toEqual({ pages: 1, geometries: 3 });
  expect(await rows(foreign.userId)).toEqual({ pages: 0, geometries: 0 });
  await recordEvidence(ui.army, "TKW08-foreign-tenant", { jobId, foreignTenant: foreign.tenantId, api: denied.status, ownerRows: { pages: 1, geometries: 3 },
    foreignRows: { pages: 0, geometries: 0 } });
});

// TI-662 (review of PR #147): a plan uploaded directly (no plan set) is measured at the page calibration confirmed in
// its preparation, which names it `upload:<SHA-256>`; its review draws the uploaded PDF itself, signed for the
// user's session, and says so when that file is gone. The plan prints no scale. Fictional plan, no model.
armyTest("TKW09 a directly uploaded vector plan is measured at its confirmed calibration and its review draws the uploaded PDF", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, jobId, fileName, tenantId, sourcePath, sha256, client, owner } = await launchWorkerVectorUpload(ui);
  const completed = await startOwnedWorker(ui, ids, jobId, "success", { vectors: true, owner }).done;
  expect(completed.outcome.status).toBe("completed");
  expect(completed.job).toMatchObject({ status: "completed", level: "C" });
  const [resultId] = completed.resultIds;
  // Without the calibration the page would be « échelle non vérifiée » (no printed scale) and give no measure.
  expect(completed.vectorPages).toEqual([{ id: expect.any(String), tenantId, resultId, planFileId: null, sourceFileName: fileName, sourcePage: 1,
    scale: { status: "calibrated", denominator: VECTOR_PLAN.denominator }, detection: 1, classes: ["mur", "EF", "EUV"],
    // Classes read by keywords; without MERGEONE_TAKEOFF_DECISIONS, no Decisions summary (TI-662 L3d).
    sources: ["keyword", "keyword", "keyword"], confidences: [null, null, null], decisions: null }]);
  expect(completed.items.filter((item) => item.is_excluded).map(({ designation, quantity, unit }) => ({ designation, quantity, unit }))).toEqual([
    { designation: "ARMY worker pipe", quantity: 12.5, unit: "m" },
    { designation: "ARMY worker valve", quantity: 3, unit: "u" },
    ...VECTOR_PLAN.networks.map((entry) => ({ designation: entry.designation, quantity: entry.length_m, unit: "ml" })),
    { designation: VECTOR_PLAN.room.designation, quantity: VECTOR_PLAN.room.area_m2, unit: "m2" },
  ]);
  expect(completed.geometries.map(({ kind, network, lengthM }) => ({ kind, network, lengthM }))
    .sort((left, right) => (left.network ?? "").localeCompare(right.network ?? ""))).toEqual([
    { kind: "surface", network: null, lengthM: null }, { kind: "network", network: "EF", lengthM: 5 }, { kind: "network", network: "EUV", lengthM: 3 }]);

  // The API the viewer reads: the calibrated page, and the uploaded PDF signed for this session (its bytes, never recorded).
  const read = await apiRequest<{ ok: boolean; data: TakeoffVectorReadingResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
  expect([read.status, read.body.ok]).toEqual([200, true]);
  const [page] = read.body.data.pages;
  expect(page).toMatchObject({ plan_file_id: null, source_file_name: fileName, source_page: 1 });
  expect(page.reading.scale).toMatchObject({ status: "calibrated", reason: null, denominator: 50, cartouche: null,
    calibration: { denominator: 50, source: "conventions.calibration de la préparation" } });
  const signed = read.body.data.source_download_url;
  expect(signed).toEqual(expect.stringContaining(`/storage/v1/object/sign/takeoff-files/${tenantId}/${jobId}/`));
  const downloaded = await fetch(signed!);
  expect(downloaded.status).toBe(200);
  expect(createHash("sha256").update(Buffer.from(await downloaded.arrayBuffer())).digest("hex")).toBe(sha256);

  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  const viewer = ui.screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(viewer.getByText("Échelle 1/50 calibrée", { exact: true })).toBeVisible();
  const networks = viewer.getByRole("group", "Réseaux", { exact: true });
  await expect(networks).toContainText("EF 5.00 m");
  await expect(networks).toContainText("EUV 3.00 m");
  await expect(viewer.getByText(/éléments affichés$/)).toHaveText("3 / 3 éléments affichés");
  // The uploaded plan is painted under the geometry, without any message.
  const drawn = await readVectorViewerDrawing(ui);
  expect(drawn.canvasWidth).toBeGreaterThan(0);
  expect(drawn.inked).toBeGreaterThan(0);
  expect(drawn.lines.map((line) => line.network).sort()).toEqual(["EF", "EUV"]);
  expect(drawn.polygons).toHaveLength(1);
  await expect(viewer.getByText(/n’a pas pu être (affiché|chargée)|n’est pas disponible/)).toHaveCount(0);
  await recordEvidence(ui.army, "TKW09-vector-upload-review", { ids, jobId, resultId, vectorPages: completed.vectorPages, geometries: completed.geometries,
    scale: page.reading.scale, sourceSha256: sha256, canvas: { width: drawn.canvasWidth, inked: drawn.inked },
    boundary: "Owned worker with MERGEONE_TAKEOFF_VECTORS=1 on a direct upload; preparation confirmed by the product's snapshot builder; fictional plan." });

  // The uploaded file gone, the reading stays readable and the viewer says the plan is unavailable instead of an empty canvas.
  const removed = await client.storage.from("takeoff-files").remove([sourcePath]);
  expect(removed.error).toBeNull();
  const after = await apiRequest<{ ok: boolean; data: TakeoffVectorReadingResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
  expect([after.status, after.body.data.source_download_url, after.body.data.pages.length]).toEqual([200, null, 1]);
  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(viewer.getByText("Le plan source de cette page n’est pas disponible ; la géométrie reste visible.", { exact: true })).toBeVisible();
  await expect(viewer.getByText(/éléments affichés$/)).toHaveText("3 / 3 éléments affichés");

  // Another tenant: neither the reading nor a signed URL.
  const foreign = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "VEU" });
  expect(foreign.tenantId).not.toBe(tenantId);
  const denied = await apiRequest<{ ok: boolean; data?: unknown; error?: { code: string } }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`);
  expect([denied.status, denied.body.ok, denied.body.data, denied.body.error?.code]).toEqual([404, false, undefined, "TAKEOFF_JOB_NOT_FOUND"]);
  await recordEvidence(ui.army, "TKW09-source-missing-and-foreign", { jobId, sourceRemoved: true, sourceDownloadUrl: null, foreignTenant: foreign.tenantId,
    api: denied.status });
});

armyTest("TKW20 a second calibration dimension reopens only its zone after reload", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, jobId, client, owner, tenantId } = await launchWorkerVectorUpload(ui, true);
  const completed = await startOwnedWorker(ui, ids, jobId, "success", { vectors: true, rules: true, owner }).done;
  expect(completed.outcome.status).toBe("completed");

  const itemByName = (name: string) => {
    const item = completed.items.find(entry => entry.designation === name);
    if (!item) throw new Error(`Fixture item missing: ${name}`);
    return item;
  };
  const length = itemByName(VECTOR_PLAN.networks[0].designation);
  const otherZone = itemByName(VECTOR_PLAN.networks[1].designation);
  const surface = itemByName(VECTOR_PLAN.room.designation);
  const count = itemByName("ARMY worker valve");
  const floor = await client.from("takeoff_item_geometries").select("vector_page_id, geometry")
    .eq("tenant_id", tenantId).eq("job_id", jobId).eq("takeoff_item_id", surface.id).single();
  expect(floor.error).toBeNull();
  const floorGeometry = floor.data?.geometry as { polygon_m: null; calibration_outline_m: number[] };
  expect(floorGeometry?.polygon_m).toBeNull();
  expect(floorGeometry?.calibration_outline_m?.length ?? 0).toBeGreaterThan(4000);
  const otherSheet = randomUUID();
  const unlocated = randomUUID();
  const added = await client.from("takeoff_items").insert([{ id: otherSheet, tenant_id: tenantId, job_id: jobId,
    designation: "Autre feuille", quantity: 6, unit: "ml", confidence: 0.95, evidence: "Longueur confirmée sur la feuille 2",
    source_page: 2, source_file_name: length.source_file_name, metadata: { source_document: { kind: "job_upload" } } }, {
    id: unlocated, tenant_id: tenantId, job_id: jobId, designation: "Surface historique sans contour",
    quantity: 7, unit: "m²", confidence: 0.95, evidence: "Surface consignée sans tracé sur la feuille 1",
    source_page: 1, source_file_name: length.source_file_name, metadata: { source_document: { kind: "job_upload" } },
  }] as never);
  expect(added.error).toBeNull();
  const olderGeometry = await client.from("takeoff_item_geometries").insert({
    takeoff_item_id: unlocated, tenant_id: tenantId, job_id: jobId, vector_page_id: floor.data!.vector_page_id,
    schema_version: 1, geometry: {
      schema_version: 1, kind: "surface", network: null, material: null, dn: null, zone: null, level: null,
      groups: [], segments_m: [], polygon_m: null, length_m: null, area_m2: 7, transform: null,
    },
  });
  expect(olderGeometry.error).toBeNull();
  // Set up previously reviewed quantities. Only the subsequent check and confirmation are the actions under test.
  const selected = await client.from("takeoff_items").update({ is_excluded: false, exclusion_reason: null })
    .eq("tenant_id", tenantId).eq("job_id", jobId).in("id", [length.id, surface.id, otherZone.id]);
  expect(selected.error).toBeNull();
  const recovered = await apiRequest<{ data: { pending: boolean } }>(browser, "POST", `/api/takeoff/jobs/${jobId}/rules/recompute`);
  expect([recovered.status, recovered.body.data.pending]).toEqual([200, false]);
  const seeded = await client.from("takeoff_items").update({ is_verified: true, verified_by: owner.userId,
    verified_at: new Date().toISOString() }).eq("tenant_id", tenantId).eq("job_id", jobId)
    .in("id", [length.id, surface.id, otherZone.id, count.id, otherSheet, unlocated]).select("id");
  expect(seeded.error).toBeNull();
  expect(seeded.data).toHaveLength(6);

  const readItems = async () => {
    const read = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", `/api/takeoff/jobs/${jobId}?items_limit=100`);
    expect(read.status).toBe(200);
    return new Map(read.body.data.items.data.map(item => [item.id, item]));
  };
  const reviewedBefore = await readItems();
  for (const id of [length.id, surface.id, otherZone.id, count.id, otherSheet, unlocated]) expect(reviewedBefore.get(id)?.is_verified).toBe(true);

  await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
  const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
  const control = viewer.getByRole("region", "Contrôle de la calibration", { exact: true });
  await expect(control.getByText("Aucune seconde cote vérifiée.", { exact: true })).toBeVisible({ timeout: 30_000 });

  const enterCheck = async (second: typeof CALIBRATION_DIMENSIONS[number], expected = "2,4384") => {
    const start = control.getByRole("button", "Vérifier une seconde cote", { exact: true });
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await start.click();
    await control.getByRole("checkbox", "Délimiter une zone d’échelle").check();
    // Exact viewport positions of the fixture's known line endpoints. This sends the same pointer events
    // as a plan click while keeping subpixels reproducible at every browser width.
    const points = [
      { x: 100, y: 85, label: "Premier coin de la zone d’échelle" },
      { x: 950, y: 410, label: "Coin opposé de la zone d’échelle" },
      { x: second.x, y: second.y, label: "Début de la seconde cote" },
      { x: calibrationDimensionEnd(second), y: second.y, label: "Fin de la seconde cote" },
    ];
    for (const point of points) {
      await expect(control.getByText(point.label, { exact: true })).toBeVisible();
      await browser.evaluate(({ point, width }) => {
        const frame = document.querySelector<HTMLElement>('[aria-label="Pointage de la cote sur le plan"]');
        const overlay = frame?.querySelector("svg");
        if (!frame || !overlay) throw new Error("The measurement page is not rendered.");
        const rect = overlay.getBoundingClientRect();
        const scale = rect.width / width;
        const coord = { clientX: rect.left + point.x * scale, clientY: rect.top + point.y * scale, button: 0, bubbles: true,
          // One primary mouse: the workshop ignores a pointer that is not primary, and matches the release to its press.
          pointerId: 1, pointerType: "mouse", isPrimary: true };
        frame.dispatchEvent(new PointerEvent("pointerdown", coord));
        frame.dispatchEvent(new PointerEvent("pointerup", coord));
        return null;
      }, { point, width: VECTOR_PLAN.pageSize[0] });
    }
    await control.getByLabel("Longueur attendue de la seconde cote").fill(expected);
    await control.getByRole("button", "Enregistrer le contrôle", { exact: true }).click();
  };
  const tolerance = /±48,8 mm \(2\s%\)/u;
  await enterCheck(CALIBRATION_DIMENSIONS[0], "4,8768");
  await expect(control.getByRole("alert")).toContainText("deux lignes de cote différentes");
  await control.getByRole("button", "Annuler", { exact: true }).click();
  await expect(control.getByText("Aucune seconde cote vérifiée.", { exact: true })).toBeVisible();
  await enterCheck(CALIBRATION_DIMENSIONS[1]);
  await expect(control.getByText("Cote de contrôle enregistrée.", { exact: true })).toBeVisible();
  const passing = control.getByRole("listitem").filter({ hasText: "Dans la tolérance" });
  await expect(passing).toContainText("2,4384 m");
  await expect(passing).toContainText("2,4638 m");
  await expect(passing).toContainText(/\+25,4 mm \(\+1,0417\s%\)/u);
  await expect(passing).toContainText(tolerance);
  const within = await readItems();
  expect([length.id, surface.id, otherZone.id, count.id, otherSheet, unlocated].map(id => within.get(id)?.is_verified))
    .toEqual([true, true, true, true, true, true]);

  await enterCheck(CALIBRATION_DIMENSIONS[2]);
  const failing = control.getByRole("listitem").filter({ hasText: "Hors tolérance" });
  await expect(failing).toContainText("2,5146 m");
  await expect(failing).toContainText(/\+76,2 mm \(\+3,125\s%\)/u);
  await expect(failing).toContainText(tolerance);
  await expect(failing).toContainText("Une surface restait à situer lors du contrôle.");
  const after = await readItems();
  for (const item of [length, surface]) {
    expect(after.get(item.id)).toMatchObject({ is_verified: false, quantity: item.quantity, rules_stale: false,
      rule_results: expect.arrayContaining([expect.objectContaining({ code: "SCALE_DIMENSION_MISMATCH", status: "fail" })]) });
  }
  expect(after.get(unlocated)).toMatchObject({ is_verified: false, quantity: 7, rules_stale: false,
    rule_results: expect.arrayContaining([expect.objectContaining({ code: "SCALE_DIMENSION_SCOPE_UNLOCATED", status: "fail", acceptable: false })]) });
  for (const id of [otherZone.id, count.id, otherSheet]) {
    expect(after.get(id)).toMatchObject({ is_verified: true, quantity: reviewedBefore.get(id)?.quantity,
      updated_at: reviewedBefore.get(id)?.updated_at });
  }

  await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review/targeted?versionId=${ids.versionId}&line=${unlocated}`);
  const panel = screen.getByRole("region", "Décision sur la ligne", { exact: true });
  await expect(panel).toContainText("Surface à situer sur le plan pour retenir la quantité.");
  await expect(panel.getByRole("button", /^Accepter/)).toBeDisabled();
  await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review/targeted?versionId=${ids.versionId}&line=${length.id}`);
  await waitForHydration(browser);
  // The calibration's control lives in the workshop's « Réglages et preuves » panel, folded on arrival.
  await viewer.getByRole("button", "Réglages et preuves", { exact: true }).click();
  await expect(control.getByText("Dans la tolérance", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(control.getByText("Hors tolérance", { exact: true })).toBeVisible();
  await expect(panel).toContainText("SCALE_DIMENSION_MISMATCH");
  await expect(panel).toContainText("Accepter (V) exige un motif.");
  await panel.getByRole("button", /^Accepter/).click();
  const confirmation = screen.getByRole("dialog");
  await expect(confirmation.getByRole("button", "Confirmer l’acceptation")).toBeDisabled();
  await expect(confirmation.getByLabel("Motif d’échelle", { exact: true })).toBeVisible();

  const bare = await apiRequest<{ data: { results: Array<{ success: boolean; error?: string }> } }>(browser,
    "PATCH", `/api/takeoff/jobs/${jobId}/items`, { items: [
      { item_id: length.id, updated_at: after.get(length.id)?.updated_at, fields: { is_verified: true } },
    ] });
  expect(bare.body.data.results[0]).toMatchObject({ success: false, error: expect.stringContaining("un motif codé") });
  await confirmation.getByLabel("Motif d’échelle", { exact: true }).selectOption({ value: "dimension_not_to_scale" });
  await confirmation.getByLabel("Ce qui a été vérifié", { exact: true }).fill("Le détail indique un tronçon dessiné hors échelle.");
  await confirmation.getByRole("button", "Confirmer l’acceptation").click();
  await expect(screen.getByText("Ligne acceptée avec justification", { exact: true })).toBeVisible();
  expect((await readItems()).get(length.id)).toMatchObject({ is_verified: true, quantity: length.quantity,
    verification_justification: { scale_dimension: { reason_code: "dimension_not_to_scale" } } });

  const readPages = async () => (await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `/api/takeoff/jobs/${jobId}/vector-pages`)).body.data.pages;
  const [reloaded] = await readPages();
  const checks = reloaded?.reading.scale.calibration?.checks;
  expect(checks?.map(check => [check.comparison.measured_m, check.comparison.consistent])).toEqual([[2.4638, true], [2.5146, false]]);
  const floorInReader = reloaded?.items.find(item => item.takeoff_item_id === surface.id)?.geometry;
  expect(floorInReader).toMatchObject({ polygon_m: null, area_m2: VECTOR_PLAN.room.area_m2 });
  expect(floorInReader).not.toHaveProperty("calibration_outline_m");

  await failing.getByRole("button", "Remplacer ce contrôle", { exact: true }).click();
  const replacement = control.getByRole("form", "Remplacement d’un contrôle d’échelle", { exact: true });
  const expectedLength = replacement.getByLabel("Longueur attendue de la seconde cote", { exact: true });
  await expect(expectedLength).toHaveValue("2,4384");
  await expectedLength.fill("2,5146");
  await replacement.getByRole("button", "Enregistrer le remplacement", { exact: true }).click();
  await expect(control.getByText("Contrôle remplacé.", { exact: true })).toBeVisible();
  await browser.reload();
  await waitForHydration(browser);
  // Folded again on arrival.
  await viewer.getByRole("button", "Réglages et preuves", { exact: true }).click();
  const active = control.getByRole("list", "Résultats du contrôle d’échelle", { exact: true });
  await expect(active.getByText("Dans la tolérance", { exact: true })).toHaveCount(2, { timeout: 30_000 });
  await expect(active.getByText("Hors tolérance", { exact: true })).toHaveCount(0);
  await control.getByRole("button", "Contrôles remplacés (1)", { exact: true }).click();
  await expect(control.getByRole("list", "Historique des contrôles remplacés", { exact: true })
    .getByText("Hors tolérance", { exact: true })).toBeVisible();
  const [correctedPage] = await readPages();
  const history = correctedPage?.reading.scale.calibration?.checks;
  expect(history?.map(check => check.comparison.consistent)).toEqual([true, false, true]);
  expect(history?.[2]?.replaces_check_id).toBe(checks?.[1]?.id);
  const corrected = await readItems();
  for (const id of [length.id, surface.id, unlocated]) {
    expect(corrected.get(id)?.rule_results?.filter(rule => rule.rule === "scale_dimension" && rule.status === "fail")).toEqual([]);
  }
  expect(corrected.get(length.id)?.is_verified).toBe(true);
  expect(corrected.get(surface.id)?.is_verified).toBe(false);
  expect(corrected.get(count.id)?.is_verified).toBe(true);
  await recordEvidence(army, "TKW20-calibration-check", { jobId, reference_m: 4.8768,
    comparisons: checks?.map(check => check.comparison),
    surface_outline_points: floorGeometry.calibration_outline_m.length / 2,
    items: [...after.values()].filter(item => [length.id, surface.id, otherZone.id, count.id, otherSheet, unlocated].includes(item.id))
      .map(({ designation, unit, quantity, is_verified }) => ({ designation, unit, quantity, is_verified })),
    corrected: history?.[2], confirmation: "Existing coded scale reason required" });
});

armyTest("TKW11 a non-observable quantity awaits justified entry and a count awaits inclusion", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, jobId } = await launchWorkerPdf(ui);
  const completed = await startOwnedWorker(ui, ids, jobId, "success", { rules: true, providerItems: [
    { designation: "Soudures inox", quantity: 48, unit: "u", source_page: 1, confidence: 0.99, evidence: "Supposées, page 1" },
    { designation: "ARMY worker valve", quantity: 3, unit: "u", source_page: 1, confidence: 0.99, evidence: "Valve row, page 1" },
  ] }).done;
  expect(completed.outcome.status).toBe("completed");
  expect(completed.items.map(({ designation, quantity, is_excluded, exclusion_reason }) => ({ designation, quantity, is_excluded, exclusion_reason }))
    .sort((left, right) => right.designation.localeCompare(left.designation))).toEqual([
    { designation: "Soudures inox", quantity: 48, is_excluded: true, exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable },
    { designation: "ARMY worker valve", quantity: 3, is_excluded: true, exclusion_reason: expect.stringContaining("Comptage à vérifier") },
  ]);
  const weld = completed.items.find((item) => item.designation === "Soudures inox")!;

  await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review/targeted?versionId=${ids.versionId}&line=${weld.id}`);
  const list = ui.screen.getByRole("listbox", "Lignes à trancher", { exact: true });
  const panel = ui.screen.getByRole("region", "Décision sur la ligne", { exact: true });
  await expect(list.getByRole("option", /^Soudures inox/)).toContainText("Hypothèse");
  await expect(panel).toContainText(TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable);
  await expect(panel).toContainText("NON_OBSERVABLE_TO_ENTER");
  await expect(panel.getByRole("button", /^Accepter/)).toBeDisabled();
  await expect(panel.getByRole("button", /^Inclure/)).toHaveCount(0);

  await panel.getByLabel("Quantité à saisir", { exact: true }).click();
  await ui.browser.keyboard.press("Enter");
  const entry = ui.screen.getByRole("dialog", "Justifier la quantité saisie", { exact: true });
  await entry.getByLabel("Justification", { exact: true }).selectOption({ value: "site_survey" });
  const attested = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobId}/items`);
  await entry.getByRole("button", "Enregistrer la quantité", { exact: true }).click();
  expect((await attested).status).toBe(200);
  await expect(list.getByRole("option", /^Soudures inox/)).toHaveCount(0);
  const stored = await apiRequest<{ ok: boolean; data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}?items_limit=200`);
  expect([stored.status, stored.body.ok]).toEqual([200, true]);
  const entered = stored.body.data.items.data.find((item) => item.id === weld.id);
  expect(entered).toMatchObject({ quantity: 48, is_excluded: false, exclusion_reason: null, quantity_entry_category: "site_survey" });
  await recordEvidence(ui.army, "TKW11-hypothesis-not-preselected", { ids, jobId, arrived: completed.items, entered,
    boundary: "Real level B processor with the fixed rules on; controlled provider answer; the entry goes through the targeted review." });
});
