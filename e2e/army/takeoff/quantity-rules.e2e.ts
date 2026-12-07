import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, type JsonValue } from "e2e";
import type { Browser } from "@e2e-dev/web";
import * as XLSX from "xlsx";
import { PDFDocument } from "pdf-lib";

import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { toPreparationPlanSource } from "@/lib/takeoff/preparation-sources";
import { lineConfidence } from "@/lib/takeoff/quantity-review-policy";
import type { TakeoffJobDetailResponse } from "@/lib/takeoff/types";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

import {
  apiRequest, armyTest, createEstimateViaWizard, createLineViaApi, readEstimate, recordEvidence, resolveDownload,
} from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { ownedTakeoffJobs } from "../critical/plans-support";
import { TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS } from "../../../src/lib/takeoff/hypothesis";
import {
  TAKEOFF_SEND, TAKEOFF_SEND_CONFIRM, expectLandedOnTakeoffLine, localTakeoffFixture, localTakeoffWorkerClient, openTakeoffSend,
} from "./fixtures";
import { ownedWorkerJobOwner, signUpWorkerOwner, startOwnedWorker, type WorkerUi } from "./worker-support";
import { ZONE_PLANS, buildZonePlanPdf } from "./zone-plans-fixture";
import { OVERVIEW_DETAIL_PLANS, buildOverviewDetailPdf } from "../../../src/lib/takeoff/bench/fictional-plans/overview-detail";
import { readTi699Pdf, readTi757Pdf, TI757_FILE_NAME } from "../../../src/lib/takeoff/bench/fictional-plans/detail-scale-fixture";
import type { TakeoffReviewContext } from "../../../src/lib/takeoff/review-context-contracts";
import { waitForHydration } from "../critical/hydration-support";

// TI-664 (métré L5): the fixed rules decide, the user settles what fails. Two zone plans of one level, read by the
// real worker (vector reading and rules on) as two level C jobs of one estimate version, draw the same EF run over
// 1.00 m. The duplicate blocks the application with its reason; the user removes that length from one line; the
// choice is kept after a reload and the estimate counts the shared length once. TKR01 goes through the API the
// review uses (the application is the review's own call, with its page lease); TKR02 through the targeted review
// and the application wizard (TI-664 L5c). Fictional plans only.

const options = { session: "army", trace: "off" as const, tags: ["critical", "takeoff-worker", "local"], timeout: 240_000 };

type Item = TakeoffJobDetailResponse["items"]["data"][number];
type Envelope<T> = { ok: boolean; data: T; error?: { code: string; details?: { blocked_items?: Array<{ item_id: string; reasons: string[];
  rule_codes?: string[]; rule_reasons?: string[] }> } } };

async function applyWithLease(browser: Browser, versionId: string, jobId: string, body: unknown) {
  return browser.evaluate(async (input) => {
    const scope = globalThis as typeof globalThis & { __miaouffrageEstimateDraftLockSessions?: Map<string, string> };
    const sessionId = scope.__miaouffrageEstimateDraftLockSessions?.get(input.versionId) ??
      sessionStorage.getItem(`__miaouffrageEstimateDraftLockSession:${input.versionId}`);
    if (!sessionId) throw new Error("The owned page lease is missing.");
    const response = await fetch(`/api/takeoff/jobs/${input.jobId}/apply`, {
      method: "POST", credentials: "same-origin", body: input.body,
      headers: { "content-type": "application/json", "x-estimate-draft-lock-session-id": sessionId },
    });
    return { status: response.status, body: await response.json() as JsonValue };
  }, { versionId, jobId, body: JSON.stringify(body) });
}

async function readItems(ui: WorkerUi, jobId: string) {
  const read = await apiRequest<{ ok: boolean; data: TakeoffJobDetailResponse }>(ui.browser, "GET", `/api/takeoff/jobs/${jobId}?items_limit=200`);
  expect([read.status, read.body.ok]).toEqual([200, true]);
  return read.body.data.items.data;
}

async function patchItems(ui: WorkerUi, jobId: string, items: Array<{ item: Item; fields: Record<string, unknown> }>) {
  const patched = await apiRequest<{ ok: boolean; data: { results: Array<{ item_id: string; success: boolean; item?: Item; error?: string }> } }>(
    ui.browser, "PATCH", `/api/takeoff/jobs/${jobId}/items`,
    { items: items.map(({ item, fields }) => ({ item_id: item.id, updated_at: item.updated_at, fields,
      ...(fields.reduction_target ? { expected_rules_evaluated_at: item.rules_evaluated_at } : {}) })) });
  expect([patched.status, patched.body.ok]).toEqual([200, true]);
  expect(patched.body.data.results.map((result) => [result.item_id, result.success, result.error ?? null]))
    .toEqual(items.map(({ item }) => [item.id, true, null]));
  return new Map(patched.body.data.results.map((result) => [result.item_id, result.item as Item]));
}

/** TI-682 lot D: the pages of a takeoff the reviewed version already holds from another one, and whether another one is there at all. */
async function pagesAlreadyInEstimate(ui: WorkerUi, jobId: string, versionId: string) {
  const read = await apiRequest<{ ok: boolean; data: { pages: unknown[]; other_takeoff_line_count: number } }>(ui.browser, "GET",
    `/api/takeoff/jobs/${jobId}/page-contributions?version_id=${versionId}`);
  expect([read.status, read.body.ok]).toEqual([200, true]);
  return { pages: read.body.data.pages, seen: read.body.data.other_takeoff_line_count > 0 };
}

const zoneCode = (item: Item | undefined) => item?.rule_results?.find((entry) => entry.rule === "zone_overlap")?.code ?? null;

/** Z1 then Z2: two level C jobs of one estimate version, each read by the real worker with the vector reading and the rules. */
async function seedZoneJobs(ui: WorkerUi, journey: string, tag: string, title: string, revision?: "A" | "C", diameterReview?: true) {
  if (process.env.E2E_ARMY_BLOCK_WORKERS !== "1") throw new Error("App Edge workers must remain blocked.");
  const owner = await signUpWorkerOwner(ui, tag);
  const ids = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-${journey}`, title }, ui.army);
  const target = await createLineViaApi(ui.browser, ids.versionId, `${ui.army.runPrefix} lot plomberie`);
  expect(target.parent_id).toMatch(/^[0-9a-f-]{36}$/i);
  const { client, tenantId } = await localTakeoffWorkerClient(ui.army, ids.versionId, owner.email, owner.password);
  expect(tenantId).toBe(owner.tenantId);
  const jobs: Record<"Z1" | "Z2", string> = { Z1: "", Z2: "" };
  async function addZone(zone: "Z1" | "Z2", revision?: "A" | "B" | "C") {
    const fileName = revision ? `revue-${revision}-R+1-${zone}.pdf` : ZONE_PLANS.zones[zone].fileName;
    const bytes = Buffer.from(await buildZonePlanPdf(zone, revision, { diameterReview }));
    const jobId = randomUUID();
    const sourcePath = `${tenantId}/${jobId}/${fileName}`;
    (ui.army.ownedTakeoffUploads ??= []).push({ projectId: ids.projectId, tenantId, jobId });
    expect((await client.storage.from("takeoff-files").upload(sourcePath, bytes, { contentType: "application/pdf" })).error).toBeNull();
    const inserted = await client.from("takeoff_jobs").insert({ id: jobId, tenant_id: tenantId, estimate_version_id: ids.versionId,
      created_by: owner.userId, level: "C", status: "pending", source_file_name: fileName, source_file_path: sourcePath,
      source_file_type: "application/pdf", source_file_size_bytes: bytes.length, ...await ownedWorkerJobOwner() } as never).select("id").single();
    expect(inserted.error).toBeNull();
    const completed = await startOwnedWorker(ui, ids, jobId, "success", { vectors: true, rules: true, owner }).done;
    expect(completed.job).toMatchObject({ status: "completed", level: "C" });
    return jobId;
  }
  for (const zone of ["Z1", "Z2"] as const) jobs[zone] = await addZone(zone, revision);
  expect((await ownedTakeoffJobs(ui.browser, ids).list()).map((job) => job.status)).toEqual(["completed", "completed"]);
  return { owner, ids, target, client, jobs, addZone };
}

armyTest("TKR01 a run drawn on two zone plans warns with its reason and can be corrected to count once", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    // Z1 then Z2: two level C jobs of the version, each read by the real worker with the vector reading and the rules.
    const { ids, target, client, jobs } = await seedZoneJobs(ui, "TKR01", "RUL", "Règles fixes Z1 Z2");

    // The vector EF line of each zone is excluded by default (TI-662); the provider's stub pipe names no network, so the
    // DN rule fails it (« Triplet absent : échec »): the user excludes it and includes the measured EF line.
    const lines: Record<"Z1" | "Z2", { ef: Item; stub: Item }> = { Z1: {} as never, Z2: {} as never };
    for (const zone of ["Z1", "Z2"] as const) {
      const items = await readItems(ui, jobs[zone]);
      const ef = items.find((item) => item.designation === ZONE_PLANS.designation);
      const stub = items.find((item) => item.designation === "ARMY worker pipe");
      expect(ef).toMatchObject({ quantity: ZONE_PLANS.zones[zone].length_m, unit: "ml", is_excluded: true, rules_stale: false });
      expect(ef?.rule_results?.find((entry) => entry.rule === "dn_network")).toMatchObject({ status: "pass", code: "DN_NETWORK_COMPATIBLE" });
      expect(stub?.rule_results?.find((entry) => entry.rule === "dn_network")).toMatchObject({ status: "fail", code: "DN_NETWORK_NETWORK_MISSING" });
      lines[zone] = { ef: ef as Item, stub: stub as Item };
      const saved = await patchItems(ui, jobs[zone], [
        { item: lines[zone].ef, fields: { is_excluded: false } },
        { item: lines[zone].stub, fields: { is_excluded: true, exclusion_reason: "Ligne du fournisseur fictif, sans réseau." } },
      ]);
      lines[zone].ef = saved.get(lines[zone].ef.id) as Item;
    }
    // Both EF lines included: each is the duplicate of the other over 1.00 m, the other zone's line named.
    const duplicate = (await readItems(ui, jobs.Z1)).find((item) => item.id === lines.Z1.ef.id) as Item;
    const reason = duplicate.rule_results?.find((entry) => entry.rule === "zone_overlap");
    expect(reason).toMatchObject({ status: "fail", code: "ZONE_OVERLAP_DUPLICATE", acceptable: true,
      details: { overlap_m: ZONE_PLANS.overlap_m, partners: [{ item_id: lines.Z2.ef.id, zone: "Z2", overlap_m: ZONE_PLANS.overlap_m, resolved: false }] } });
    expect(reason?.reason).toContain("1,00 m");
    expect(zoneCode(lines.Z2.ef)).toBe("ZONE_OVERLAP_DUPLICATE");
    // Registered from the building: Z2's page metres reach Z1's frame by +4 m (the sheet shift), written on its geometry.
    const geometry = await client.from("takeoff_item_geometries").select("geometry").eq("takeoff_item_id", lines.Z2.ef.id).single();
    expect((geometry.data as { geometry: { transform: number[] } } | null)?.geometry.transform).toEqual([1, 0, 0, 1, ZONE_PLANS.shift_m, 0]);
    await recordEvidence(ui.army, "TKR01-duplicate", { ids, jobs, z1: { id: duplicate.id, results: duplicate.rule_results },
      z2: { id: lines.Z2.ef.id, results: lines.Z2.ef.rule_results }, transform: (geometry.data as { geometry: unknown } | null)?.geometry,
      boundary: "Owned worker with MERGEONE_TAKEOFF_VECTORS=1 and MERGEONE_TAKEOFF_RULES=1 on two fictional zone plans uploaded directly." });

    // TI-681: the duplicate stays explained and localizable, without applying
    // this job before the optional correction exercised by this journey.
    const apply = { strategy: "append", target_section_id: target.parent_id };
    expect(reason?.code).toBe("ZONE_OVERLAP_DUPLICATE");
    await recordEvidence(ui.army, "TKR01-nonblocking-warning", { ids, jobs, itemId: duplicate.id, reason });

    // A second session still shows Z2 before Z1's decision. Its guided reduction must not deduct the same metre.
    const z2BeforeDecision = (await readItems(ui, jobs.Z2)).find((item) => item.id === lines.Z2.ef.id) as Item;
    // The user settles it: the Z1 line loses the shared length (5.00 → 4.00 m). Both lines are settled.
    const reductionTarget = reason?.details?.reduction_target;
    expect(reductionTarget).toMatchObject({ reason: "duplicate", partner_item_id: lines.Z2.ef.id });
    const corrected = (await patchItems(ui, jobs.Z1, [{ item: duplicate, fields: {
      quantity: ZONE_PLANS.zones.Z1.length_m - ZONE_PLANS.overlap_m, reduction_target: reductionTarget,
    } }])).get(duplicate.id) as Item;
    expect(corrected).toMatchObject({ quantity: 4, rules_stale: false, quantity_reductions: [{ ...reductionTarget, removed_mm: 1000 }] });
    expect(zoneCode(corrected)).toBe("ZONE_OVERLAP_RESOLVED");

    const staleTarget = z2BeforeDecision.rule_results?.find((rule) => rule.rule === "zone_overlap")?.details?.reduction_target;
    expect(staleTarget).toMatchObject({ reason: "duplicate", partner_item_id: duplicate.id });
    const staleDecision = await apiRequest<{ ok: boolean; data: { results: Array<{ success: boolean }> } }>(ui.browser,
      "PATCH", `/api/takeoff/jobs/${jobs.Z2}/items`, { items: [{ item_id: z2BeforeDecision.id,
        updated_at: z2BeforeDecision.updated_at, expected_rules_evaluated_at: z2BeforeDecision.rules_evaluated_at,
        fields: { quantity: 2, reduction_target: staleTarget } }] });
    expect([staleDecision.status, staleDecision.body.data.results[0]?.success]).toEqual([200, false]);
    expect((await readItems(ui, jobs.Z2)).find((item) => item.id === z2BeforeDecision.id)?.quantity).toBe(3);

    // An interrupted recomputation has an explicit recovery action; it changes no quantity, even with the worker
    // flag off on the web server (the existing rule inputs still have to be protected).
    expect((await client.from("takeoff_items").update({ rules_stale: true, rules_stale_at: new Date().toISOString() } as never)
      .eq("id", duplicate.id)).error).toBeNull();
    const recovered = await apiRequest<{ ok: boolean; data: { pending: boolean } }>(ui.browser,
      "POST", `/api/takeoff/jobs/${jobs.Z1}/rules/recompute`, {});
    expect([recovered.status, recovered.body.data.pending]).toEqual([200, false]);
    expect((await readItems(ui, jobs.Z1)).find((item) => item.id === duplicate.id)).toMatchObject({ quantity: 4, rules_stale: false });

    // Kept after a reload: both lines read back settled, the correction persisted.
    await ui.browser.reload();
    // The reloaded editor gives its draft lock back and takes it again: applying before it holds it is refused (409).
    await expect(ui.screen.getByTestId("estimate-page-toolbar-autosave-status")).toHaveText(/^(Sauvegardé|À jour)$/);
    const reread = (await readItems(ui, jobs.Z1)).find((item) => item.id === duplicate.id);
    expect(reread).toMatchObject({ quantity: 4, is_excluded: false });
    expect(zoneCode(reread)).toBe("ZONE_OVERLAP_RESOLVED");
    expect(zoneCode((await readItems(ui, jobs.Z2)).find((item) => item.id === lines.Z2.ef.id))).toBe("ZONE_OVERLAP_RESOLVED");

    // Both zones apply; the estimate counts the shared metre once: 4.00 + 3.00 = 7.00 m, never 8.00 m.
    for (const zone of ["Z1", "Z2"] as const) {
      const applied = await applyWithLease(ui.browser, ids.versionId, jobs[zone], apply);
      expect([zone, applied.status, (applied.body as Envelope<{ job: { status: string } }>).data?.job?.status]).toEqual([zone, 200, "applied"]);
    }
    // TI-682 lot D, negative control: two zone plans are two documents; neither page is reported, though each
    // takeoff sees the other's lines in the estimate.
    for (const zone of ["Z1", "Z2"] as const) expect([zone, await pagesAlreadyInEstimate(ui, jobs[zone], ids.versionId)]).toEqual([zone, { pages: [], seen: true }]);
    // Z2 applied after Z1: its last computation, just before its application, read Z1 as an applied (frozen) partner.
    const z2Applied = (await readItems(ui, jobs.Z2)).find((item) => item.id === lines.Z2.ef.id);
    expect(z2Applied?.rule_results?.find((entry) => entry.rule === "zone_overlap")).toMatchObject({ code: "ZONE_OVERLAP_RESOLVED",
      details: { partners: [expect.objectContaining({ item_id: lines.Z1.ef.id, zone: "Z1" })] } });
    const estimate = await readEstimate(ui.browser, ids.versionId);
    const runs = estimate.items.filter((item) => item.title === ZONE_PLANS.designation).map((item) => Number(item.quantity)).sort();
    expect(runs).toEqual([3, 4]);
    expect(runs.reduce((sum, quantity) => sum + quantity, 0)).toBe(ZONE_PLANS.zones.Z1.length_m + ZONE_PLANS.zones.Z2.length_m - ZONE_PLANS.overlap_m);
    await recordEvidence(ui.army, "TKR01-applied-once", { ids, jobs, estimateRuns: runs, target: target.parent_id });
  });

armyTest("TI-766 keeps ambiguous pipe lengths in review and applies proven diameters once across Z1 and Z2", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { ids, target, jobs } = await seedZoneJobs(ui, "TI-766", "DNZ", "Diamètres et limite de zone", undefined, true);
    const z1 = await readItems(ui, jobs.Z1);
    const z2 = await readItems(ui, jobs.Z2);
    const pipe = (items: Item[], dn: number) => items.find(item => item.designation === `EF cuivre DN ${dn}`)!;
    const unknown = z1.find(item => item.designation === "EF")!;
    const z1Pipes = [pipe(z1, 22), pipe(z1, 35), pipe(z1, 42)];
    const z2Pipe = pipe(z2, 22);
    expect(unknown).toMatchObject({ quantity: 3.25, unit: "ml", is_excluded: true, source_page: 1 });
    expect(lineConfidence(unknown)).toMatchObject({ reasons: expect.arrayContaining([
      "Une flèche de diamètre aboutit au croisement de deux conduites. Vérifiez le tronçon qu’elle désigne.",
    ]) });
    expect([...z1Pipes, z2Pipe].map(item => [item.quantity, item.unit, item.source_page])).toEqual([
      [3, "ml", 1], [2, "ml", 1], [2, "ml", 1], [3, "ml", 1],
    ]);

    const response = await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `/api/takeoff/jobs/${jobs.Z1}/vector-pages`);
    expect(response.status).toBe(200);
    const [page] = response.body.data.pages;
    const segments = page.items.map(({ geometry }) => [geometry.dn, geometry.zone, geometry.segments_m]);
    expect(segments).toEqual(expect.arrayContaining([
      // DN 35 and DN 22 share the reducer station. The DN 42 is 14 cm away.
      [35, "Z1", [[7.0584, 4.7916, 9.0583, 4.7916]]],
      [22, "Z1", [[9.0583, 4.7916, 12.0583, 4.7916]]],
      [42, "Z1", [[9.5583, 4.6517, 11.5584, 4.6517]]],
      // The riser projection is 1.5 m in the drawing. No run yields a vertical height.
      [null, "Z1", [[7.0584, 2.2916, 8.5584, 2.2916], [7.0584, 3.4916, 7.8084, 3.4916], [7.8084, 1.7916, 7.8084, 2.7917]]],
    ]));
    for (const [zone, items, confirmed] of [["Z1", z1, z1Pipes], ["Z2", z2, [z2Pipe]]] as const) {
      await patchItems(ui, jobs[zone], items.flatMap(item => {
        const keep = confirmed.includes(item);
        if (item.is_excluded === !keep) return [];
        return [{ item, fields: keep ? { is_excluded: false }
          : { is_excluded: true, exclusion_reason: "Ligne de lecture non confirmée pour ces postes." } }];
      }));
    }

    const boundary = (await readItems(ui, jobs.Z1)).find(item => item.id === z1Pipes[0].id)!;
    const overlap = boundary.rule_results?.find(rule => rule.rule === "zone_overlap");
    expect(overlap).toMatchObject({ code: "ZONE_OVERLAP_DUPLICATE",
      details: { overlap_m: 1, reduction_target: { partner_item_id: z2Pipe.id, reason: "duplicate" } } });
    const adjusted = await patchItems(ui, jobs.Z1, [{ item: boundary,
      fields: { quantity: 2, reduction_target: overlap?.details?.reduction_target } }]);
    expect(zoneCode(adjusted.get(boundary.id))).toBe("ZONE_OVERLAP_RESOLVED");

    await browser.reload();
    await expect(screen.getByTestId("estimate-page-toolbar-autosave-status")).toHaveText(/^(Sauvegardé|À jour)$/);
    expect((await readItems(ui, jobs.Z1)).find(item => item.id === unknown.id)).toMatchObject({ is_excluded: true, quantity: 3.25 });
    for (const job of [jobs.Z1, jobs.Z2]) {
      const applied = await applyWithLease(browser, ids.versionId, job, { strategy: "append", target_section_id: target.parent_id });
      expect([applied.status, (applied.body as Envelope<{ job: { status: string } }>).data?.job?.status]).toEqual([200, "applied"]);
    }
    const estimate = await readEstimate(browser, ids.versionId);
    const priced = estimate.items.filter(item => item.title.startsWith("EF"))
      .map(item => [item.title, Number(item.quantity)]).sort();
    expect(priced).toEqual([["EF cuivre DN 22", 2], ["EF cuivre DN 22", 3], ["EF cuivre DN 35", 2], ["EF cuivre DN 42", 2]]);
    await recordEvidence(army, "TI-766-diametres-limite-postes", { segments, priced, unknown: lineConfidence(unknown).reasons,
      overlap: overlap?.details ?? null });
  });

// TI-664 L5c: the same two zone plans, settled in the targeted review (tool layout) by keyboard: the duplicate is
// listed with its reason (1.00 m counted twice, the Z2 line), the application stays closed, the user removes the
// shared metre from the Z1 line using the guided button, the decision holds after a reload, both jobs apply through the
// wizard and the estimate counts the metre once. The providers' stub lines are settled in the UI too: excluded with
// a reason (E) on Z1, accepted (V) on Z2. Since TI-682 (D11) the application refuses a measured run beside a length
// the model read on the same page: the stub pipe names no network, nothing proves it is another run (TKQ03 asserts
// the refusal). Z2's accepted pipe is therefore left out before the application; the valve count stays beside the run.
armyTest("TKR02 the targeted review lists a Z1/Z2 duplicate with its reason, the user settles it by keyboard, kept after a reload, counted once", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { ids, target, jobs, client } = await seedZoneJobs(ui, "TKR02", "RUL2", "Revue ciblée Z1 Z2");
    // The drawings must reveal their overlap while both vector alternatives are still excluded. No setup
    // inclusion may be needed to find the duplicate, and finding it must not retain either quantity.
    const alternatives: Record<string, Item> = {};
    for (const zone of ["Z1", "Z2"] as const) {
      const ef = (await readItems(ui, jobs[zone])).find((item) => item.designation === ZONE_PLANS.designation) as Item;
      expect(ef).toMatchObject({ is_excluded: true, quantity: ZONE_PLANS.zones[zone].length_m });
      expect(ef.rule_results?.find((entry) => entry.rule === "zone_overlap")).toMatchObject({
        code: "ZONE_OVERLAP_DUPLICATE", details: { overlap_m: 1 } });
      alternatives[zone] = ef;
    }
    // The editor's draft lock goes back: the application takes its own from the review.
    expect((await apiRequest<{ data: { released: boolean } }>(ui.browser, "DELETE", `/api/estimates/${ids.versionId}/lock`)).status).toBe(200);
    const targeted = (jobId: string) => `/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review/targeted?versionId=${ids.versionId}`;
    for (const zone of ["Z2", "Z1"] as const) {
      const valve = (await readItems(ui, jobs[zone])).find((item) => item.designation === "ARMY worker valve");
      expect(valve?.is_excluded).toBe(true);
      await patchItems(ui, jobs[zone], [{ item: valve!, fields: { is_excluded: false } }]);
      await ui.app.open(`${targeted(jobs[zone])}&line=${alternatives[zone].id}`);
      const candidate = screen.getByRole("region", "Décision sur la ligne", { exact: true });
      await expect(candidate).toContainText("ZONE_OVERLAP_DUPLICATE");
      await expect(candidate).toContainText("Longueur commune à comparer : 1,00 m");
      await expect(candidate.getByRole("button", /^Accepter/)).toBeDisabled();
      await expect(candidate.getByRole("button", /^Retirer/)).toHaveCount(0);
      await ui.browser.reload();
      await expect(candidate).toContainText("Lecture non retenue au devis.");
      expect((await readItems(ui, jobs[zone])).find(item => item.id === alternatives[zone].id))
        .toMatchObject({ is_excluded: true, quantity: ZONE_PLANS.zones[zone].length_m });
      await recordEvidence(ui.army, `TKR02-unselected-${zone}`, { item: alternatives[zone],
        screenshot: await ui.app.screenshot(`takeoff-unselected-overlap-${zone}`) });
      if (zone === "Z2") {
        await browser.evaluate(() => { localStorage.setItem("mergeone.ui.language", "en"); return null; });
        await browser.reload();
        await expect.poll(() => browser.evaluate(() => document.documentElement.lang)).toBe("en");
        const keyHints = () => browser.evaluate(() =>
          [...document.querySelectorAll("[role='toolbar'] button[aria-keyshortcuts]")].map((button) =>
            [button.getAttribute("aria-keyshortcuts"), button.querySelector("kbd")?.textContent ?? null]));
        await expect.poll(keyHints).toEqual([["E", "E"], ["F2", "F2"], ["I", "I"], ["V", "V"]]);
      }
      const included = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs[zone]}/items`);
      if (zone === "Z2") {
        await screen.getByRole("listbox").focus();
        await browser.keyboard.press("i");
      } else {
        await candidate.getByRole("button", /^Inclure/).click();
      }
      expect((await included).status).toBe(200);
      expect((await readItems(ui, jobs[zone])).find(item => item.id === alternatives[zone].id)?.is_excluded).toBe(false);
      if (zone === "Z2") {
        await browser.evaluate(() => { localStorage.setItem("mergeone.ui.language", "fr"); return null; });
        await browser.reload();
        await expect.poll(() => browser.evaluate(() => document.documentElement.lang)).toBe("fr");
      }
    }

    // Recover an interrupted computation through the UI without changing a business quantity.
    expect((await client.from("takeoff_items").update({ rules_stale: true, rules_stale_at: new Date().toISOString() } as never)
      .eq("job_id", jobs.Z1)).error).toBeNull();
    await ui.browser.setViewport({ width: 1440, height: 900 });
    await ui.app.open(targeted(jobs.Z1));
    await expect(screen.getByRole("heading", "Revue ciblée", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Recalculer les règles", { exact: true }).click();
    await expect(screen.getByRole("button", "Recalculer les règles", { exact: true })).toHaveCount(0);
    expect((await readItems(ui, jobs.Z1)).find((item) => item.designation === ZONE_PLANS.designation))
      .toMatchObject({ quantity: 5, rules_stale: false });
    const list = screen.getByRole("listbox", "Lignes à trancher", { exact: true });
    await expect(list.getByRole("option")).toHaveCount(2);
    await expect(screen.getByRole("button", /^Règle en échec 2$/)).toBeVisible();
    const applyButton = screen.getByRole("button", TAKEOFF_SEND, { exact: true });
    await expect(applyButton).toBeEnabled();
    await expect(screen.getByText("2 lignes à trancher avant l’application.", { exact: true })).toHaveCount(0);

    // The stub line names no network: excluded with its reason (E).
    await list.getByRole("option", /^ARMY worker pipe/).click();
    await expect(screen.getByRole("region", "Décision sur la ligne", { exact: true })).toContainText("DN_NETWORK_NETWORK_MISSING");
    await ui.browser.keyboard.press("e");
    const dialog = screen.getByRole("dialog", "Exclure 1 item", { exact: true });
    await dialog.getByLabel("Motif d'exclusion (obligatoire)", { exact: true }).fill("Ligne du fournisseur fictif, sans réseau.");
    const excluded = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs.Z1}/items`);
    await dialog.getByRole("button", "Exclure", { exact: true }).click();
    expect((await excluded).status).toBe(200);
    await expect(list.getByRole("option")).toHaveCount(1);

    // The duplicate: its reason, the length counted twice and the Z2 line, the Z2 review one click away.
    const decision = screen.getByRole("region", "Décision sur la ligne", { exact: true });
    await list.getByRole("option", new RegExp(`^${ZONE_PLANS.designation}`)).click();
    await expect(decision).toContainText("ZONE_OVERLAP_DUPLICATE");
    await expect(decision.getByText(/^Longueur comptée deux fois/)).toContainText("1,00 m");
    const others = decision.getByRole("list", "Lignes des autres zones", { exact: true });
    await expect(others).toContainText("Z2");
    await expect(others).toContainText(ZONE_PLANS.designation);
    await expect(others.getByRole("link", "Ouvrir Z2", { exact: true })).toHaveAttribute("href", new RegExp(`/takeoff/${jobs.Z2}/review/targeted\\?versionId=${ids.versionId}&line=`));
    await expect(decision.getByRole("button", /^Retirer 1,00 m/)).toBeVisible();
    await expect(screen.getByText("1 ligne à trancher avant l’application.", { exact: true })).toHaveCount(0);
    // Tool layout (TI-658): the page never scrolls, only its panels, at 1440 × 900 and 1920 × 1080.
    const screenshots: string[] = [];
    for (const size of [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }]) {
      await ui.browser.setViewport(size);
      await expect(screen.getByRole("listbox", "Lignes à trancher", { exact: true })).toBeVisible();
      // Never the page, and nothing the screen needs cut off at its bottom: the application and the decisions are in view,
      // the plan has its height, the line is drawn in focus.
      const layout = await ui.browser.evaluate(() => {
        const bottom = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().bottom ?? Infinity;
        return { scroll: document.scrollingElement!.scrollHeight <= window.innerHeight,
          apply: [...document.querySelectorAll("button")].find((button) => button.textContent === "Envoyer au tableau de chiffrage")!.getBoundingClientRect().bottom <= window.innerHeight,
          decisions: bottom("[role='toolbar'][aria-label='Décisions']") <= window.innerHeight,
          plan: (document.querySelector("svg[aria-label='Géométrie mesurée']")?.getBoundingClientRect().height ?? 0) > 100,
          focus: document.querySelectorAll("[data-focus='true']").length > 0 };
      });
      expect([size.width, layout]).toEqual([size.width, { scroll: true, apply: true, decisions: true, plan: true, focus: true }]);
      screenshots.push(await ui.app.screenshot(`takeoff-targeted-review-duplicate-${size.width}`));
    }
    await recordEvidence(ui.army, "TKR02-blocked-in-review", { ids, jobs, reason: await decision.textContent(), screenshots });

    // Activate the displayed reduction by keyboard (5.00 → 4.00 m).
    await decision.getByRole("button", /^Retirer 1,00 m/).focus();
    const corrected = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs.Z1}/items`);
    await ui.browser.keyboard.press("Enter");
    const answer = await corrected;
    const patched = await answer.json<Envelope<{ results: Array<{ item: Item }>; rule_states?: Array<{ item_id: string; rule_results: Item["rule_results"] }> }>>();
    await recordEvidence(ui.army, "TKR02-settled", { ids, jobs, status: answer.status, body: patched });
    expect(answer.status).toBe(200);
    expect(patched.data.results[0]?.item).toMatchObject({ quantity: 4, rules_stale: false });
    expect(zoneCode(patched.data.results[0]?.item)).toBe("ZONE_OVERLAP_RESOLVED");
    const stateIds = patched.data.rule_states?.map((state) => state.item_id) ?? [];
    const z1Lines = await readItems(ui, jobs.Z1);
    expect(stateIds).toContain(patched.data.results[0]?.item.id);
    expect(stateIds).toContain(z1Lines.find((item) => item.designation === "ARMY worker pipe")?.id);
    expect(stateIds.filter((id) => !z1Lines.some((item) => item.id === id))).toEqual([]);
    await expect(list.getByRole("option")).toHaveCount(0);
    await expect(screen.getByText("Aucune recommandation affichée. Vérifiez aussi la couverture du périmètre attendu.", { exact: true })).toBeVisible();
    await expect(applyButton).toBeEnabled();

    // Kept after a reload: nothing left to settle, the line at 4.00 m on the server, both lines settled.
    await ui.browser.reload();
    await expect(screen.getByText("Aucune recommandation affichée. Vérifiez aussi la couverture du périmètre attendu.", { exact: true })).toBeVisible();
    await expect(screen.getByRole("button", TAKEOFF_SEND, { exact: true })).toBeEnabled();
    const z1 = (await readItems(ui, jobs.Z1)).find((item) => item.designation === ZONE_PLANS.designation);
    expect(z1).toMatchObject({ quantity: 4, is_excluded: false });
    expect(zoneCode(z1)).toBe("ZONE_OVERLAP_RESOLVED");
    expect(zoneCode((await readItems(ui, jobs.Z2)).find((item) => item.designation === ZONE_PLANS.designation))).toBe("ZONE_OVERLAP_RESOLVED");

    // Each job is sent through « Envoyer au tableau de chiffrage » of its targeted review, then lands in the estimate table. Z2's stub line is first accepted by keyboard (V) with
    // its coded reason, then left out: a length the model read on the page of the measured run cannot be applied with it.
    for (const zone of ["Z1", "Z2"] as const) {
      if (zone === "Z2") {
        await ui.app.open(targeted(jobs.Z2));
        // TI-682 lot D, negative control: Z1, applied, is another plan; Z2's page is not already in the estimate.
        expect(await pagesAlreadyInEstimate(ui, jobs.Z2, ids.versionId)).toEqual({ pages: [], seen: true });
        // Read where the banner would lie: « Couverture », folded on arrival, opened then folded again.
        const coverage = screen.getByRole("button", "Couverture", { exact: true });
        await coverage.click();
        await expect(screen.getByRole("region", "Couverture", { exact: true })).toBeVisible();
        await expect(screen.getByRole("region", "Pages déjà au devis", { exact: true })).toHaveCount(0);
        await coverage.click();
        await expect(list.getByRole("option")).toHaveCount(1);
        await list.getByRole("option", /^ARMY worker pipe/).click();
        const included = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs.Z2}/items`);
        await screen.getByRole("region", "Décision sur la ligne", { exact: true }).getByRole("button", /^Inclure/).click();
        expect((await included).status).toBe(200);
        await expect(screen.getByRole("region", "Décision sur la ligne", { exact: true }).getByRole("button", /^Accepter/)).toBeEnabled();
        const accepted = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs.Z2}/items`);
        await ui.browser.keyboard.press("v");
        const justification = screen.getByRole("dialog", "Justifier l’acceptation", { exact: true });
        await justification.getByLabel("Motif", { exact: true }).selectOption({ value: "system_documented" });
        await justification.getByLabel("Référence du système", { exact: true }).fill("Fabricant fictif, gamme G, certificat C : ligne vérifiée sur le plan.");
        await justification.getByRole("button", "Confirmer l’acceptation", { exact: true }).click();
        expect((await accepted).status).toBe(200);
        await expect(list.getByRole("option")).toHaveCount(0);
        const pipe = (await readItems(ui, jobs.Z2)).find((item) => item.designation === "ARMY worker pipe") as Item;
        expect(pipe).toMatchObject({ is_verified: true, is_excluded: false });
        await patchItems(ui, jobs.Z2, [{ item: pipe, fields: { is_excluded: true, exclusion_reason: "Lecture du plan écartée : tronçon mesuré retenu." } }]);
        await ui.app.open(targeted(jobs.Z2));
        await expect(screen.getByRole("button", TAKEOFF_SEND, { exact: true })).toBeEnabled();
      }
      const wizard = await openTakeoffSend(ui, String(target.parent_id), ZONE_PLANS.designation);
      const applied = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs[zone]}/apply`);
      await wizard.getByRole("button", TAKEOFF_SEND_CONFIRM).click();
      const response = await applied;
      const body = await response.json<Envelope<{ job: { status: string }; summary: { created_count: number; updated_count: number; ignored_count: number; created_ids: string[];
        item_links: Array<{ estimate_item_id: string }> } }>>();
      await recordEvidence(ui.army, `TKR02-applied-${zone}`, { ids, jobs, status: response.status, body });
      expect([zone, response.status, body.data?.job?.status]).toEqual([zone, 200, "applied"]);
      // Placed on the first line this job created (for Z1 its valve, for Z2 its run).
      const landed = await expectLandedOnTakeoffLine(ui, ids.versionId, body.data.summary);
      expect((await readEstimate(ui.browser, ids.versionId)).items.find((item) => item.id === landed))
        .toMatchObject({ source_job_id: jobs[zone] });
      // Its targeted review, opened again, says it is in the estimate.
      await ui.app.open(targeted(jobs[zone]));
      await expect(screen.getByText("Ce métré a déjà été appliqué au chiffrage.", { exact: true })).toBeVisible();
    }

    // The estimate counts the shared metre once: 4.00 + 3.00 = 7.00 m, never 8.00 m.
    const estimate = await readEstimate(ui.browser, ids.versionId);
    const runs = estimate.items.filter((item) => item.title === ZONE_PLANS.designation).map((item) => Number(item.quantity)).sort();
    expect(runs).toEqual([3, 4]);
    expect(runs.reduce((sum, quantity) => sum + quantity, 0)).toBe(ZONE_PLANS.zones.Z1.length_m + ZONE_PLANS.zones.Z2.length_m - ZONE_PLANS.overlap_m);
    // TI-682: the page counts one reading of its lengths, the measured run; the model's pipe never reached the estimate
    // (TKQ01 holds the rounding of a sold length).
    expect(estimate.items.filter((item) => item.title === "ARMY worker pipe")).toEqual([]);
    await recordEvidence(ui.army, "TKR02-applied-once", { ids, jobs, estimateRuns: runs, target: target.parent_id });
  });

armyTest("TKR03 corrects a weld unit without attesting its quantity and reopens a verified run on the revised zone plan", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { ids, jobs, addZone } = await seedZoneJobs(ui, "TKR03", "REV", "Revue détail unité", "A");
    const list = screen.getByRole("listbox", "Lignes à trancher", { exact: true });
    const panel = screen.getByRole("region", "Décision sur la ligne", { exact: true });
    const weld = (await readItems(ui, jobs.Z1)).find((item) => item.designation === "Soudures atelier")!;
    // TI-682 D11: the weld count is an hypothesis; it arrives excluded with its reason, and stays in the list to enter.
    expect(weld).toMatchObject({ quantity: 2, unit: "kg", is_excluded: true,
      exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable });
    const target = `/dashboard/affaires/${ids.projectId}/takeoff/${jobs.Z1}/review/targeted?versionId=${ids.versionId}&line=${weld.id}`;
    await ui.app.open(target);
    await expect(panel).toContainText("NON_OBSERVABLE_TO_ENTER");
    // The unit's button is server-rendered: a press before hydration opens nothing.
    await waitForHydration(ui.browser);
    const actions: string[] = [];
    const start = performance.now();
    const act = async (name: string, action: () => Promise<unknown>) => { await action(); actions.push(name); };

    await act("Ouvrir la correction d’unité", () => panel.getByRole("button", "Corriger l’unité (kg)", { exact: true }).click());
    const unitDialog = screen.getByRole("dialog", "Corriger l’unité", { exact: true });
    await act("Saisir l’unité", () => unitDialog.getByLabel("Unité", { exact: true }).fill("u"));
    await act("Enregistrer", () => unitDialog.getByRole("button", "Enregistrer", { exact: true }).click());
    await expect(unitDialog).toBeHidden();

    await expect(panel).toContainText("NON_OBSERVABLE_TO_ENTER");
    await expect(panel.getByRole("button", /^Accepter/)).toBeDisabled();
    const saved = (await readItems(ui, jobs.Z1)).find((item) => item.id === weld.id)!;
    expect(saved).toMatchObject({ quantity: 2, unit: "u", is_verified: false });
    await recordEvidence(ui.army, "TKR03-unit", { actions, durationMs: Math.round(performance.now() - start),
      line: weld.id, file: saved.source_file_name, result: [saved.quantity, saved.unit], boundary: "Actions automatisées, fiche atelier A-07, aucun chronométrage humain." });

    // TI-686 D12: the former attestation flag is refused with its request (422), never stored as an entry.
    const former = await apiRequest<{ ok: boolean; error?: { code?: string } }>(ui.browser, "PATCH", `/api/takeoff/jobs/${jobs.Z1}/items`,
      { items: [{ item_id: saved.id, updated_at: saved.updated_at, fields: { quantity: 2, quantity_entered: true } }] });
    expect([former.status, former.body.ok, former.body.error?.code]).toEqual([422, false, "VALIDATION_ERROR"]);
    expect((await readItems(ui, jobs.Z1)).find((item) => item.id === weld.id)).toMatchObject({ updated_at: saved.updated_at,
      quantity_entered_by: null, quantity_entry_category: null });

    // The workshop sheet confirms the proposed count. Only the quantity entry attests it, with what it rests on.
    await panel.getByLabel("Quantité à saisir", { exact: true }).click();
    await ui.browser.keyboard.press("Enter");
    const entry = screen.getByRole("dialog", "Justifier la quantité saisie", { exact: true });
    await entry.getByLabel("Justification", { exact: true }).selectOption({ value: "written_confirmation" });
    await entry.getByLabel("Ce qui fonde la quantité", { exact: true }).fill("Fiche atelier A-07");
    const attested = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs.Z1}/items`);
    await entry.getByRole("button", "Enregistrer la quantité", { exact: true }).click();
    expect((await attested).status).toBe(200);
    await expect(list.getByRole("option", /^Soudures atelier/)).toHaveCount(0);
    // Entering the quantity with what it rests on is the decision that includes the line (TI-682 D11).
    expect((await readItems(ui, jobs.Z1)).find((item) => item.id === weld.id)).toMatchObject({ is_excluded: false, exclusion_reason: null,
      quantity_entry_category: "written_confirmation" });

    await list.getByRole("option", /^ARMY worker pipe/).click();
    await panel.getByRole("button", /^Exclure/).click();
    const dialog = screen.getByRole("dialog", "Exclure 1 item", { exact: true });
    const exclude = dialog.getByRole("button", "Exclure", { exact: true });
    await expect(exclude).toBeDisabled();
    const motif = "Aucune canalisation supplémentaire sur le plan Z1.";
    await dialog.getByLabel("Motif d'exclusion (obligatoire)", { exact: true }).fill(motif);
    await exclude.click();
    await expect(list.getByRole("option", /^ARMY worker pipe/)).toHaveCount(0);

    const ef = async (jobId: string) => (await readItems(ui, jobId)).find((item) => item.designation === ZONE_PLANS.designation)!;
    const first = await ef(jobs.Z1);
    await patchItems(ui, jobs.Z1, [{ item: first, fields: { is_excluded: false } }]);
    await patchItems(ui, jobs.Z2, [{ item: await ef(jobs.Z2), fields: { is_excluded: false } }]);
    expect(zoneCode(await ef(jobs.Z1))).toBe("ZONE_OVERLAP_NONE");
    await patchItems(ui, jobs.Z1, [{ item: await ef(jobs.Z1), fields: { is_verified: true } }]);
    expect((await ef(jobs.Z1)).is_verified).toBe(true);

    // Z2/A ends at the joint. Z2/B replaces it and extends one metre into Z1.
    await patchItems(ui, jobs.Z2, [{ item: await ef(jobs.Z2), fields: { is_excluded: true, exclusion_reason: "Indice A remplacé par B." } }]);
    const revised = await addZone("Z2", "B");
    await patchItems(ui, revised, [{ item: await ef(revised), fields: { is_excluded: false } }]);
    await ui.browser.reload();
    await list.getByRole("option", new RegExp(`^${ZONE_PLANS.designation}`)).click();
    await expect(panel).toContainText("ZONE_OVERLAP_DUPLICATE");
    expect(await ef(jobs.Z1)).toMatchObject({ is_verified: false });
    await panel.getByRole("button", /^Retirer 1,00 m/).click();
    // The overlap is settled. The unrelated count still awaits its own inclusion decision.
    await expect(list.getByRole("option", new RegExp(`^${ZONE_PLANS.designation}`))).toHaveCount(0);
    await ui.browser.reload();
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option", /^ARMY worker valve/)).toContainText("Comptage");
    const final = await readItems(ui, jobs.Z1);
    expect(final.find((item) => item.id === weld.id)).toMatchObject({ unit: "u", quantity: 2,
      quantity_entry_category: "written_confirmation", quantity_entry_note: "Fiche atelier A-07",
      rule_results: expect.arrayContaining([expect.objectContaining({ code: "NON_OBSERVABLE_ENTERED" })]) });
    expect(final.find((item) => item.designation === "ARMY worker pipe")).toMatchObject({ is_excluded: true, exclusion_reason: motif });
    expect(await ef(jobs.Z1)).toMatchObject({ quantity: 4 });
    expect(await ef(revised)).toMatchObject({ quantity: 3 });
    expect(zoneCode(await ef(jobs.Z1))).toBe("ZONE_OVERLAP_RESOLVED");
    await recordEvidence(ui.army, "TKR03-reopened", { ids, jobs, revised, motif, lengths: [4, 3] });
  });

armyTest("TKR04 complete review preserves an unchanged verification and never reattests on exclusion or inclusion", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { ids, jobs, owner, client } = await seedZoneJobs(ui, "TKR04", "VRF", "Auteurs de la revue");
    const job = jobs.Z1;
    const readPipe = async () => (await readItems(ui, job)).find((item) => item.designation === "ARMY worker pipe")!;
    const pending = (await readItems(ui, job)).filter((item) =>
      item.designation === "ARMY worker pipe" || item.designation === "ARMY worker valve");
    expect(pending.map((item) => item.is_excluded)).toEqual([true, true]);
    // An included row is editable in the complete review. Start with A's inclusion before A's verification.
    await patchItems(ui, job, pending.map((item) => ({ item, fields: { is_excluded: false } })));
    const pipe = await readPipe();
    await patchItems(ui, job, [{ item: pipe, fields: { is_verified: true, verification_justification: { reason_code: "system_documented", system_reference: "Fabricant fictif, gamme G, certificat C" } } }]);
    const original = await readPipe();
    expect(original).toMatchObject({ is_verified: true, verified_by: owner.userId });
    const path = `/dashboard/affaires/${ids.projectId}/takeoff/${job}/review`;
    const full = `${path}?versionId=${ids.versionId}&reviewMode=production`;
    const targeted = `${path}/targeted?versionId=${ids.versionId}&line=${pipe.id}`;
    // Only the three fictional accounts and memberships of this owned stack participate.
    const asReviewer = async (tag: string) => {
      const reviewer = await signUpWorkerOwner(ui, tag);
      await querySql(`begin;
        update public.tenant_memberships set is_default=false where user_id='${reviewer.userId}' and tenant_id='${reviewer.tenantId}';
        insert into public.tenant_memberships (user_id,tenant_id,role,is_default)
          values ('${reviewer.userId}','${owner.tenantId}','admin',true);
        commit;`);
      await ui.app.open(full);
      return reviewer.userId;
    };
    const b = await asReviewer("VRFB");
    await ui.screen.getByRole("tab", /^Assisté/).click();
    await expect(ui.screen.getByText(/^Parcourez chaque item/)).toBeVisible();
    await ui.screen.getByRole("tab", /^Production/).click();
    const row = ui.screen.getByRole("row").filter({ hasText: "ARMY worker pipe" });
    // Commit an unchanged cell as B. Saving another actual edit later must not transfer A's signature.
    await row.getByText("m", { exact: true }).click();
    await ui.browser.keyboard.press("F2");
    await ui.browser.keyboard.press("Enter");
    const valve = ui.screen.getByRole("row").filter({ hasText: "ARMY worker valve" });
    await valve.getByText("u", { exact: true }).click();
    await ui.browser.keyboard.press("F2");
    const otherSaved = ui.browser.waitForResponse(`**/api/takeoff/jobs/${job}/items`);
    await valve.getByLabel("Unité", { exact: true }).fill("pièce");
    await ui.browser.keyboard.press("Enter");
    expect((await otherSaved).status).toBe(200);
    await ui.browser.reload();
    expect(await readPipe()).toMatchObject({ is_verified: true, verified_by: owner.userId, verified_at: original.verified_at });
    await expect(row.getByRole("button", "Exclure ARMY worker pipe", { exact: true })).toBeEnabled();
    await row.getByRole("button", "Exclure ARMY worker pipe", { exact: true }).click();
    const dialog = ui.screen.getByRole("dialog", "Exclure 1 item", { exact: true });
    const reason = "Absent du plan Z1.";
    await dialog.getByLabel("Motif d'exclusion (obligatoire)", { exact: true }).fill(reason);
    const saved = ui.browser.waitForResponse(`**/api/takeoff/jobs/${job}/items`);
    await dialog.getByRole("button", "Exclure", { exact: true }).click();
    expect((await saved).status).toBe(200);
    await ui.browser.reload();
    expect(await readPipe()).toMatchObject({ is_excluded: true, exclusion_reason: reason,
      is_verified: false, verified_by: null, verified_at: null });
    const c = await asReviewer("VRFC");
    const included = ui.browser.waitForResponse(`**/api/takeoff/jobs/${job}/items`);
    await row.getByRole("button", "Inclure ARMY worker pipe", { exact: true }).click();
    expect((await included).status).toBe(200);
    await ui.browser.reload();
    expect(await readPipe()).toMatchObject({ is_excluded: false, exclusion_reason: null, is_verified: false, verified_by: null });
    await ui.app.open(targeted);
    const line = ui.screen.getByRole("region", "Décision sur la ligne", { exact: true });
    await expect(line).toContainText("DN_NETWORK_NETWORK_MISSING");
    const applyButton = ui.screen.getByRole("button", TAKEOFF_SEND, { exact: true });
    await expect(applyButton).toBeEnabled();
    const accepted = ui.browser.waitForResponse(`**/api/takeoff/jobs/${job}/items`);
    await line.getByRole("button", /^Accepter/).click();
    const justification = ui.screen.getByRole("dialog", "Justifier l’acceptation", { exact: true });
    await justification.getByLabel("Motif", { exact: true }).selectOption({ value: "system_documented" });
    await justification.getByLabel("Référence du système", { exact: true }).fill("Fabricant fictif, gamme G, certificat C : confirmé par C.");
    await justification.getByRole("button", "Confirmer l’acceptation", { exact: true }).click();
    expect((await accepted).status).toBe(200);
    await ui.browser.reload();
    await expect(applyButton).toBeEnabled();
    expect(await readPipe()).toMatchObject({ is_verified: true, verified_by: c });
    const rows = await client.from("audit_logs").select("user_id,action,after_data").eq("record_id", job)
      .in("action", ["takeoff.item.modified", "takeoff.item.excluded"]).order("created_at");
    expect(rows.error).toBeNull();
    const events = (rows.data ?? []).map((event) => ({ actor: event.user_id, action: event.action,
      data: event.after_data.metadata })).filter((event) => event.data.item_id === pipe.id);
    expect(events.filter((event) => event.data.field === "is_verified").map((event) => [event.actor, event.data.previous_value, event.data.next_value]))
      .toEqual([[owner.userId, false, true], [b, true, false], [c, false, true]]);
    expect(events.filter((event) => event.action === "takeoff.item.excluded").map((event) => [event.actor, event.data.reason]))
      .toEqual([[b, reason]]);
    expect(events.filter((event) => event.data.field === "is_excluded").map((event) => [event.actor, event.data.next_value]))
      .toEqual([[owner.userId, false], [c, false]]);
    await recordEvidence(ui.army, "TKR04-verifications", { ids, job, pipe: pipe.id, events });
  });

// TI-685: a technical failure needs a coded reason and system reference; V cannot erase it silently.
armyTest("TKR05 network material justification persists and blocked gas cannot be accepted", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { ids, client, jobs } = await seedZoneJobs(ui, "TKR05", "MAT", "Justification réseau matériau");
  for (const job of Object.values(jobs)) {
    const items = await readItems(ui, job);
    await patchItems(ui, job, items.map((item) => ({ item, fields: { is_excluded: true, exclusion_reason: "Hors cas matériau fictif." } })));
  }
  const peId = randomUUID();
  const blockedId = randomUUID();
  const items = [
    { id: peId, designation: "GAZ PEHD Ø 32", material: "pehd", dn: "Ø 32" },
    { id: blockedId, designation: "GAZ multicouche Ø 26", material: "multicouche", dn: "Ø 26" },
  ];
  const job = await client.from("takeoff_jobs").select("tenant_id").eq("id", jobs.Z1).single();
  expect(job.error).toBeNull();
  expect((await client.from("takeoff_items").insert(items.map(({ id, designation, material, dn }) => ({
    id, tenant_id: job.data!.tenant_id, job_id: jobs.Z1, designation, quantity: 5, unit: "ml", confidence: 0.95,
    evidence: "Tronçon fictif sur la page 1", source_page: 1, source_file_name: "plan-fictif.pdf", rules_stale: true,
    metadata: { rule_inputs: { version: 1, source: "designation", kind: "network", network: "GAZ", material, dn,
      non_observable: null, model_quantity: 5 } },
  })) as never)).error).toBeNull();
  let pe = (await readItems(ui, jobs.Z1)).find((item) => item.id === peId)!;
  await patchItems(ui, jobs.Z1, [{ item: pe, fields: { quantity: 5 } }]);
  pe = (await readItems(ui, jobs.Z1)).find((item) => item.id === peId)!;
  expect(pe.rule_results?.find((entry) => entry.rule === "dn_network")).toMatchObject({ status: "fail", acceptable: true });
  const unqualified = await apiRequest<{ data: { failed: number } }>(ui.browser, "PATCH", `/api/takeoff/jobs/${jobs.Z1}/items`,
    { items: [{ item_id: pe.id, updated_at: pe.updated_at, fields: { is_verified: true } }] });
  expect(unqualified.body.data.failed).toBe(1);
  const url = `/dashboard/affaires/${ids.projectId}/takeoff/${jobs.Z1}/review/targeted?versionId=${ids.versionId}`;
  await ui.app.open(`${url}&line=${peId}`);
  await ui.screen.getByRole("button", "Accepter", { exact: false }).click();
  const dialog = ui.screen.getByRole("dialog");
  await expect(dialog.getByRole("heading", "Justifier l’acceptation")).toBeVisible();
  await expect(dialog.getByRole("button", "Confirmer l’acceptation")).toBeDisabled();
  await dialog.getByLabel("Motif").selectOption({ value: "gas_pe_buried_outside" });
  await dialog.getByLabel("Référence du système").fill("Fabricant fictif, gamme G, certificat C, enterré hors emprise");
  await dialog.getByRole("button", "Confirmer l’acceptation").click();
  await expect(ui.screen.getByText("Ligne acceptée avec justification", { exact: true })).toBeVisible();
  await ui.app.open(`${url}&line=${peId}`);
  const stored = await client.from("takeoff_items").select("is_verified,verification_justification").eq("id", peId).single();
  expect(stored.data).toMatchObject({ is_verified: true, verification_justification: { reason_code: "gas_pe_buried_outside" } });
  await ui.app.open(`${url}&line=${blockedId}`);
  await expect(ui.screen.getByRole("button", "Accepter", { exact: false })).toBeDisabled();
  const blocked = (await readItems(ui, jobs.Z1)).find((item) => item.id === blockedId)!;
  expect(blocked.rule_results?.find((entry) => entry.rule === "dn_network")).toMatchObject({ status: "fail", acceptable: false });
  await recordEvidence(ui.army, "network-material-justification", { peId, blockedId, stored: stored.data, blocked: blocked.rule_results });
});

// TI-686 D9: a cote that contradicts the title block's scale fails every length of its page. V settles it only with a
// coded reason and what was checked; the dialog asks for nothing else, and the quantity stays as read. The model's stub
// pipe names no network (TKR01: its DN rule fails too), so the line here is a run of that page whose network, material
// and DN agree: the scale is its only failure.
armyTest("TKR06 a contradicted scale is accepted with a coded reason and what was checked, the quantity unchanged", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { ids, client, jobs } = await seedZoneJobs(ui, "TKR06", "SCL", "Échelle contredite", "C");
    // The worker read Z1 revision C with its cote: the page's scale is contradicted.
    const pages = await client.from("takeoff_vector_pages").select("source_file_name,source_page,reading").eq("job_id", jobs.Z1);
    expect(pages.error).toBeNull();
    expect((pages.data ?? []).map((page) => (page.reading as { scale?: { status?: string; reason?: string } }).scale))
      .toEqual([expect.objectContaining({ status: "unverified", reason: "dimension_mismatch" })]);
    const page = pages.data![0]!;
    // Setup only: an EF copper DN 22 run of that page (its upload and page number, no other document named), read again.
    const job = await client.from("takeoff_jobs").select("tenant_id").eq("id", jobs.Z1).single();
    expect(job.error).toBeNull();
    const runId = randomUUID();
    expect((await client.from("takeoff_items").insert({ id: runId, tenant_id: job.data!.tenant_id, job_id: jobs.Z1,
      designation: "EF cuivre DN 22 sous la cote", quantity: 5, unit: "ml", confidence: 0.95,
      evidence: "Tronçon fictif sous la cote 4,00 de la page 1", source_page: page.source_page, source_file_name: page.source_file_name,
      rules_stale: true, metadata: { rule_inputs: { version: 1, source: "designation", kind: "network", network: "EF",
        material: "cuivre", dn: "DN 22", non_observable: null, model_quantity: 5 } } } as never)).error).toBeNull();
    await patchItems(ui, jobs.Z1, [{ item: (await readItems(ui, jobs.Z1)).find((item) => item.id === runId)!, fields: { quantity: 5 } }]);
    const run = (await readItems(ui, jobs.Z1)).find((item) => item.id === runId)!;
    expect(run).toMatchObject({ quantity: 5, rules_stale: false, is_verified: false });
    expect(run.rule_results?.find((entry) => entry.rule === "dn_network")).toMatchObject({ status: "pass", code: "DN_NETWORK_COMPATIBLE" });
    expect(run.rule_results?.filter((entry) => entry.status === "fail")).toEqual([expect.objectContaining({ rule: "scale_dimension",
      code: "SCALE_DIMENSION_MISMATCH", version: 2, acceptable: true })]);

    const bare = await apiRequest<{ ok: boolean; data: { results: Array<{ success: boolean; error?: string }> } }>(ui.browser, "PATCH",
      `/api/takeoff/jobs/${jobs.Z1}/items`, { items: [{ item_id: run.id, updated_at: run.updated_at, fields: { is_verified: true } }] });
    expect([bare.status, bare.body.ok]).toEqual([200, true]);
    expect(bare.body.data.results[0]).toMatchObject({ success: false,
      error: "Une cote de la page contredit l’échelle : un motif codé et ce qui a été vérifié (10 à 500 caractères) sont obligatoires." });

    await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobs.Z1}/review/targeted?versionId=${ids.versionId}&line=${run.id}`);
    const panel = ui.screen.getByRole("region", "Décision sur la ligne", { exact: true });
    await expect(panel).toContainText("SCALE_DIMENSION_MISMATCH");
    await expect(panel).toContainText("Accepter (V) exige un motif.");
    await panel.getByRole("button", /^Accepter/).click();
    const dialog = ui.screen.getByRole("dialog");
    await expect(dialog.getByRole("heading", "Justifier l’acceptation")).toBeVisible();
    await expect(dialog.getByLabel("Référence du système")).toHaveCount(0);
    await expect(dialog.getByLabel("Motif de surface")).toHaveCount(0);
    const confirm = dialog.getByRole("button", "Confirmer l’acceptation", { exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Motif d’échelle", { exact: true }).selectOption({ value: "dimension_not_to_scale" });
    const note = "Cote 4,00 du plan Z1 indice C relue : tronçon interrompu, hors échelle.";
    await dialog.getByLabel("Ce qui a été vérifié", { exact: true }).fill(note);
    await confirm.click();
    await expect(ui.screen.getByText("Ligne acceptée avec justification", { exact: true })).toBeVisible();

    const stored = (await readItems(ui, jobs.Z1)).find((item) => item.id === run.id)!;
    expect(stored).toMatchObject({ is_verified: true, quantity: 5,
      verification_justification: { scale_dimension: { reason_code: "dimension_not_to_scale", note } } });
    await recordEvidence(ui.army, "TKR06-scale-reason", { ids, jobs, run: run.id, page: { source_file_name: page.source_file_name,
      source_page: page.source_page }, failure: run.rule_results, stored: stored.verification_justification ?? null });
  });

// TI-686 D12: a quantity the plan cannot show is entered with what it rests on; an hypothesis says what it assumes
// and what remains to confirm. The complete review never enters a quantity still to enter by a bare edit: it sends it
// to the targeted review, unsaved, where it is justified.
armyTest("TKR07 the complete review sends a weld count to the targeted review, where an hypothesis says what it assumes", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { ids, jobs } = await seedZoneJobs(ui, "TKR07", "HYP", "Saisie sur hypothèse", "A");
    const panel = screen.getByRole("region", "Décision sur la ligne", { exact: true });
    const weld = (await readItems(ui, jobs.Z1)).find((item) => item.designation === "Soudures atelier")!;
    expect(weld).toMatchObject({ quantity: 2, unit: "kg", quantity_entry_category: null, is_excluded: true,
      exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable });

    // The complete review: a new count typed on the line leads to the targeted review, unsaved.
    await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobs.Z1}/review?versionId=${ids.versionId}&reviewMode=production`);
    const row = screen.getByRole("row").filter({ hasText: "Soudures atelier" });
    // The line's quantity cell, by its grid identity (row id and column), never by a text another cell could show.
    await ui.browser.locator(`[data-cell-id="${weld.id}::quantity"]`).click();
    await ui.browser.keyboard.press("F2");
    await row.getByLabel("Quantité", { exact: true }).fill("6");
    await expect(screen.getByText("Une quantité à saisir se justifie dans la revue ciblée.", { exact: true })).toBeVisible();
    await expect(ui.browser).toHaveURL(new RegExp(`/dashboard/affaires/${ids.projectId}/takeoff/${jobs.Z1}/review/targeted\\?`
      + `versionId=${ids.versionId}&line=${weld.id}$`));
    await expect(panel).toContainText("NON_OBSERVABLE_TO_ENTER");
    expect((await readItems(ui, jobs.Z1)).find((item) => item.id === weld.id)).toMatchObject({ quantity: 2,
      updated_at: weld.updated_at, quantity_entry_category: null });
    await recordEvidence(ui.army, "TKR07-redirected", { ids, jobs, line: weld.id });

    // The targeted review: F2, 6, Enter, then what the count rests on. An hypothesis without its note is not saved.
    await ui.browser.keyboard.press("F2");
    await ui.browser.keyboard.press("6");
    await expect(panel.getByLabel("Quantité à saisir", { exact: true })).toHaveValue("6");
    await ui.browser.keyboard.press("Enter");
    const dialog = screen.getByRole("dialog", "Justifier la quantité saisie", { exact: true });
    const save = dialog.getByRole("button", "Enregistrer la quantité", { exact: true });
    await dialog.getByLabel("Justification", { exact: true }).selectOption({ value: "hypothesis" });
    await expect(save).toBeDisabled();
    const assumed = "6 soudures supposées : 3 piquages × 2, à confirmer au relevé.";
    await dialog.getByLabel("Ce qui fonde la quantité", { exact: true }).fill(assumed);
    await expect(save).toBeEnabled();
    const entered = ui.browser.waitForResponse(`**/api/takeoff/jobs/${jobs.Z1}/items`);
    await save.click();
    expect((await entered).status).toBe(200);
    const stored = (await readItems(ui, jobs.Z1)).find((item) => item.id === weld.id)!;
    // An hypothesis its reviewer entered and justified is included by that decision (TI-682 D11); it reaches the
    // estimate as an internal provision (TI-686 D12).
    expect(stored).toMatchObject({ quantity: 6, quantity_entry_category: "hypothesis", quantity_entry_note: assumed,
      is_excluded: false, exclusion_reason: null,
      rule_results: expect.arrayContaining([expect.objectContaining({ code: "NON_OBSERVABLE_ENTERED" })]) });
    await recordEvidence(ui.army, "TKR07-hypothesis", { ids, jobs, line: weld.id, quantity: stored.quantity,
      category: stored.quantity_entry_category ?? null, note: stored.quantity_entry_note ?? null });
  });

// TI-682 lot C: an estimate (metadata.quantity_nature « estimated ») arrives excluded as an hypothesis (lot B). Its
// reviewer includes it with « I » in the targeted review, without entering its quantity, and applies the job: the line
// reaches the estimate as an hypothesis provision. The internal line truth and the internal CSV say « Hypothèse » and why;
// the line measured beside it stays measured; the printed estimate shows an ordinary priced line (H9). No worker: the
// job is seeded as the worker writes it, and the insert trigger excludes the estimate.
armyTest("TKR08 an estimate included with I, without entry, reaches the estimate as an hypothesis in its line truth and the CSV", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    await browser.emulateMedia({ reducedMotion: "reduce" });
    const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-TKR08`, title: "Inclusion sans saisie" }, army);
    const target = await createLineViaApi(browser, ids.versionId, `${army.runPrefix} lot supports`);
    expect(target.parent_id).toMatch(/^[0-9a-f-]{36}$/i);
    // Forty lines already in the section, before the takeoff's: the line the estimator lands on lies below the fold until
    // the editor scrolls to it (the independent review of eea9e030: no journey landed on a line out of view).
    const filled = await readEstimate(browser, ids.versionId);
    const filler = await apiRequest<Envelope<{ committed: boolean }>>(browser, "POST", `/api/estimates/${ids.versionId}/batch`,
      { operation_key: randomUUID(), operations: Array.from({ length: 40 }, (_, index) => ({ op: "create", data: {
        item_type: "line", line_nature: "supply_only", parent_id: target.parent_id, position: index + 2,
        title: `${army.runPrefix} poste existant ${index + 1}`, quantity: 1, unit_price_ht_cents: 1000, tax_rate_bp: 2000,
        unit_code: "u", k_fo: 1, h_mo_per_unit: 0, h_mo_majoration: 1, k_mo: 1 } })) }, { "if-match": filled.version.updated_at });
    expect([filler.status, filler.body.ok, filler.body.data?.committed]).toEqual([200, true, true]);
    const estimated = `${army.runPrefix} Supports estimés`;
    const measured = `${army.runPrefix} Vannes relevées`;
    const seed = await (await localTakeoffFixture(army, ids)).seed("B", [
      { designation: estimated, quantity: 14, unit: "u", confidence: 0.9, metadata: { quantity_nature: "estimated" } },
      { designation: measured, quantity: 3, unit: "u", confidence: 0.9 },
    ]);
    const arrived = await readItems(ui, seed.jobId);
    const line = (designation: string) => arrived.find((item) => item.designation === designation)!;
    expect([estimated, measured].map((designation) => ({ designation, is_excluded: line(designation).is_excluded,
      exclusion_reason: line(designation).exclusion_reason, quantity_entry_category: line(designation).quantity_entry_category })))
      .toEqual([
        { designation: estimated, is_excluded: true, exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.estimated,
          quantity_entry_category: null },
        { designation: measured, is_excluded: false, exclusion_reason: null, quantity_entry_category: null },
      ]);

    // The targeted review: the estimate is listed as an hypothesis; « I » includes it, unentered.
    expect((await apiRequest<{ data: { released: boolean } }>(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`)).status).toBe(200);
    await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${seed.jobId}/review/targeted?versionId=${ids.versionId}`);
    await expect(screen.getByRole("heading", "Revue ciblée", { exact: true })).toBeVisible();
    const list = screen.getByRole("listbox", "Lignes à trancher", { exact: true });
    const option = list.getByRole("option", new RegExp(`^${estimated}`));
    await expect(option).toContainText("Hypothèse");
    await option.click();
    await expect(screen.getByRole("region", "Décision sur la ligne", { exact: true }))
      .toContainText(TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.estimated);
    const included = browser.waitForResponse(`**/api/takeoff/jobs/${seed.jobId}/items`);
    await browser.keyboard.press("i");
    expect((await included).status).toBe(200);
    await expect(list.getByRole("option", new RegExp(`^${estimated}`))).toHaveCount(0);
    const decided = (await readItems(ui, seed.jobId)).find((item) => item.designation === estimated)!;
    expect(decided).toMatchObject({ quantity: 14, is_excluded: false, exclusion_reason: null, quantity_entry_category: null,
      quantity_entry_note: null });
    await recordEvidence(army, "TKR08-included", { ids, jobId: seed.jobId, line: decided.id, quantity: decided.quantity,
      category: decided.quantity_entry_category ?? null });

    // Sent through « Envoyer au tableau de chiffrage » of the targeted review: the estimator lands on its line.
    const wizard = await openTakeoffSend(ui, String(target.parent_id), estimated);
    const applied = browser.waitForResponse(`**/api/takeoff/jobs/${seed.jobId}/apply`);
    await wizard.getByRole("button", TAKEOFF_SEND_CONFIRM).click();
    const response = await applied;
    const body = await response.json<Envelope<{ job: { status: string }; summary: { created_count: number; updated_count: number; ignored_count: number; created_ids: string[];
      item_links: Array<{ estimate_item_id: string }> } }>>();
    await recordEvidence(army, "TKR08-applied", { ids, jobId: seed.jobId, status: response.status, job: body.data?.job ?? null,
      errorCode: body.error?.code ?? null });
    expect([response.status, body.data?.job?.status]).toEqual([200, "applied"]);
    const landed = await expectLandedOnTakeoffLine(ui, ids.versionId, body.data.summary, { offscreen: true });

    // The line truth of the internal estimate: « Hypothèse », because the quantity is estimated and was not entered.
    const estimate = await readEstimate(browser, ids.versionId);
    const truth = (title: string) => (estimate.items.find((item) => item.title === title)?.line_truth as
      { qtyStatus?: { code?: string; label?: string; detail?: string } } | null | undefined)?.qtyStatus;
    expect(estimate.items.filter((item) => item.title === estimated).map((item) => Number(item.quantity))).toEqual([14]);
    expect(truth(estimated)).toEqual({ code: "hypothesis", label: "Hypothèse",
      detail: "Quantité estimée au métré, sans mesure sur un plan, comptée sans saisie : provision à confirmer ; le client voit une "
        + "ligne ordinaire." });
    expect(truth(measured)?.code).toBe("measured");
    expect(estimate.items.find((item) => item.id === landed)).toMatchObject({ source_job_id: seed.jobId });
    expect([estimated, measured]).toContain(estimate.items.find((item) => item.id === landed)?.title);
    await recordEvidence(army, "TKR08-line-truth", { ids, lines: [estimated, measured].map((title) => ({ title, qtyStatus: truth(title) ?? null })) });

    // The internal CSV the editor downloads names the estimate « Hypothèse »; the measured line and the line created by
    // hand stay empty.
    await app.open(`/dashboard/estimates/${ids.versionId}/edit`);
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(screen.getByTestId("estimate-page-toolbar-autosave-status")).toHaveText(/^(À jour|Sauvegardé)$/);
    const exportMenu = screen.getByRole("button", "Exporter", { exact: true });
    await expect(exportMenu).toBeEnabled({ timeout: 30_000 });
    await exportMenu.tap();
    const csvItem = screen.getByRole("button", "Fichier CSV (.csv)", { exact: true });
    await expect(csvItem).toBeEnabled({ timeout: 30_000 });
    const csvFile = await browser.waitForDownload(() => csvItem.tap(), { timeout: 60_000 });
    const csvPath = await resolveDownload(csvFile);
    const csvBytes = await readFile(csvPath);
    const book = XLSX.read(csvBytes, { type: "buffer", raw: true, FS: ";" });
    const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1, raw: true, defval: "" });
    const header = (rows[0] ?? []).map((cell) => String(cell));
    const provisionOf = (title: string) =>
      rows.find((row) => row[header.indexOf("Désignation")] === title)?.[header.indexOf("Provision métré")] ?? null;
    const titles = [estimated, measured, `${army.runPrefix} lot supports`];
    const csv = { column: header.at(-1) ?? null, lines: titles.map((title) => [title, provisionOf(title)]) };
    await recordEvidence(army, "TKR08-csv", { ids, engine: estimate.version.calc_engine_version, path: csvPath,
      bytes: csvBytes.length, csv });
    expect(csv).toEqual({ column: "Mention provisionnelle", lines: [[titles[0], "Hypothèse"], [titles[1], ""], [titles[2], ""]] });

    // The printed estimate: an ordinary priced line, never the hypothesis (H9).
    await browser.goto(`/dashboard/estimates/${ids.versionId}/print?price_mode=unit_and_total&detail_level=lines`, { waitUntil: "domcontentloaded" });
    await expect(screen.getByRole("heading", "Devis", { exact: true })).toBeVisible();
    const printed = await browser.evaluate(() => Array.from(document.querySelectorAll(".estimate-document"))
      .filter((element) => element.getClientRects().length > 0).map((element) => element.textContent ?? "").join(" "));
    await recordEvidence(army, "TKR08-print", { versionId: ids.versionId, printed });
    expect(printed).toContain(estimated);
    expect(printed).not.toMatch(/Provision interne|Hypothèse|provision à confirmer|forç|dérogation/);
  });

async function seedOverviewDetailJobReader(ui: WorkerUi, journey: string, tag: string, title: string) {
  const { army, browser } = ui;
  if (process.env.E2E_ARMY_BLOCK_WORKERS !== "1") throw new Error("App Edge workers must remain blocked.");
  const owner = await signUpWorkerOwner(ui, tag);
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-${journey}`, title }, army);
  const target = await createLineViaApi(browser, ids.versionId, `${army.runPrefix} lot plomberie`);
  expect(target.parent_id).toMatch(/^[0-9a-f-]{36}$/i);
  const { client, tenantId } = await localTakeoffWorkerClient(army, ids.versionId, owner.email, owner.password);
  expect(tenantId).toBe(owner.tenantId);
  // The Level C processor requires a nonempty answer before starting the real vector reader.
  const stub = { designation: "ARMY fictitious document count", quantity: 1, unit: "u", source_page: 1,
    confidence: 0.99, evidence: "Controlled answer from the owned worker" };

  async function readPlan(fileName: string, pdf: Uint8Array) {
    const bytes = Buffer.from(pdf);
    const job = randomUUID();
    (army.ownedTakeoffUploads ??= []).push({ projectId: ids.projectId, tenantId, jobId: job });
    const path = `${tenantId}/${job}/${fileName}`;
    expect((await client.storage.from("takeoff-files").upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
    const inserted = await client.from("takeoff_jobs").insert({
      id: job, tenant_id: tenantId, estimate_version_id: ids.versionId, created_by: owner.userId,
      level: "C", status: "pending", source_file_name: fileName, source_file_path: path,
      source_file_type: "application/pdf", source_file_size_bytes: bytes.length, ...await ownedWorkerJobOwner(),
    } as never).select("id").single();
    expect(inserted.error).toBeNull();
    const worked = await startOwnedWorker(ui, ids, job, "success", { vectors: true, rules: true, owner, providerItems: [stub] }).done;
    expect(worked.job).toMatchObject({ status: "completed", level: "C" });
    return { job, items: await readItems(ui, job) };
  }
  return { ids, target, client, stub, readPlan };
}

for (const [journey, coverageFirst] of [["TKR09", false], ["TKR12", true]] as const) {
  armyTest(`${journey} the overview removes ${coverageFirst ? "coverage first" : "the duplicate first"} and sends 43 m`, options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { designation, expected, sheets } = OVERVIEW_DETAIL_PLANS;
    const { ids, target, client, stub, readPlan } = await seedOverviewDetailJobReader(ui, journey, journey, "Ensemble et détail fictifs");

    async function includePlan(sheet: keyof typeof sheets, length: number) {
      const { job, items } = await readPlan(sheets[sheet].fileName, await readTi699Pdf(sheet));
      const measured = items.find((item) => item.designation === designation);
      const stubItem = items.find((item) => item.designation === stub.designation);
      if (!measured || !stubItem) throw new Error(`Incomplete worker result for ${sheet}.`);
      expect(measured).toMatchObject({ quantity: length, is_excluded: true });
      if (sheet === "detail") {
        expect(items.filter((item) => item.id !== measured.id && item.id !== stubItem.id)
          .map((item) => [item.designation, item.quantity, item.is_excluded]))
          .toEqual([["EF Inox 316L DN 28", OVERVIEW_DETAIL_PLANS.runs.legend.length_m, true]]);
      }
      await patchItems(ui, job, [
        { item: measured, fields: { is_excluded: false } },
        { item: stubItem, fields: { is_excluded: true, exclusion_reason: "Réponse fictive du worker de test." } },
      ]);
      return { job, itemId: measured.id };
    }

    const overview = await includePlan("overview", expected.overview_m);
    const detail = await includePlan("detail", expected.detail_m);
    const readMeasured = async ({ job, itemId }: typeof overview) => {
      const item = (await readItems(ui, job)).find((candidate) => candidate.id === itemId);
      if (!item) throw new Error("The measured line is missing.");
      return item;
    };
    const original = await readMeasured(overview);
    const scaleContext = await apiRequest<Envelope<TakeoffReviewContext>>(browser, "GET", `/api/takeoff/jobs/${overview.job}/review-context`);
    expect([scaleContext.status, scaleContext.body.data.detail_scale_warnings ?? []]).toEqual([200, []]);
    expect(original.rule_results?.find((rule) => rule.rule === "zone_overlap")).toMatchObject({
      code: "ZONE_OVERLAP_DUPLICATE", details: { overlap_m: expected.shared_m },
    });
    const uncovered = original.rule_results?.find((rule) => rule.rule === "zone_coverage");
    expect(uncovered).toMatchObject({ code: "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN", acceptable: true,
      details: { uncovered_m: expected.uncovered_m, reduction_target: { reason: "coverage", geometry_key: expect.stringMatching(/^[0-9a-f]{64}$/) } } });
    expect(uncovered?.reason).toContain("Z2");

    expect((await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`)).status).toBe(200);
    const targeted = ({ job, itemId }: typeof overview) =>
      `/dashboard/affaires/${ids.projectId}/takeoff/${job}/review/targeted?versionId=${ids.versionId}&line=${itemId}`;
    await browser.setViewport({ width: 1440, height: 900 });
    const review = screen.getByRole("region", "Décision sur la ligne", { exact: true });
    if (coverageFirst) {
      const historicalDetail = (await patchItems(ui, detail.job, [{ item: await readMeasured(detail), fields: { quantity: 31 } }])).get(detail.itemId)!;
      expect(historicalDetail).toMatchObject({ quantity: 31, quantity_reductions: [] });
      const historicalOverview = await readMeasured(overview);
      expect(historicalOverview).toMatchObject({ quantity: expected.overview_m, quantity_reductions: [], rules_stale: false });
      expect(zoneCode(historicalOverview)).toBe("ZONE_OVERLAP_DUPLICATE");
      await app.open(targeted(overview));
      const overlap = review.getByRole("region", "Doublon entre zones", { exact: true });
      await expect(overlap).toContainText("36,00 m");
      await expect(overlap.getByRole("button", /^Retirer/)).toHaveCount(0);
      await recordEvidence(army, `${journey}-historical-partner`, { historicalOverview, historicalDetail });
      await patchItems(ui, detail.job, [{ item: historicalDetail, fields: { quantity: expected.detail_m } }]);
    }
    await app.open(targeted(overview));
    const coverage = review.getByRole("region", "Couverture des plans agrandis", { exact: true });
    await expect(coverage).toContainText("3,00 m");
    await expect(coverage.getByRole("button", /^Retirer 3,00 m/)).toBeEnabled();
    await expect(screen.getByRole("button", TAKEOFF_SEND, { exact: true })).toBeEnabled();

    async function reduce(button: ReturnType<typeof review.getByRole>, quantity: number) {
      const saved = browser.waitForResponse(`**/api/takeoff/jobs/${overview.job}/items`);
      await button.click();
      expect((await saved).status).toBe(200);
      const item = await readMeasured(overview);
      expect(item).toMatchObject({ quantity, rules_stale: false });
      return item;
    }
    const overlapButton = review.getByRole("button", /^Retirer 36,00 m/);
    const coverageButton = coverage.getByRole("button", /^Retirer 3,00 m/);
    const duplicateTarget = original.rule_results?.find((rule) => rule.rule === "zone_overlap")?.details?.reduction_target;
    const coverageTarget = uncovered?.details?.reduction_target;
    expect(duplicateTarget).toMatchObject({ reason: "duplicate", partner_item_id: detail.itemId });
    const duplicateDecision = { ...duplicateTarget, removed_mm: expected.shared_m * 1000 };
    const coverageDecision = { ...coverageTarget, removed_mm: expected.uncovered_m * 1000 };
    const first = await reduce(coverageFirst ? coverageButton : overlapButton,
      expected.overview_m - (coverageFirst ? expected.uncovered_m : expected.shared_m));
    expect(first.quantity_reductions).toEqual([coverageFirst ? coverageDecision : duplicateDecision]);
    expect(zoneCode(first)).toBe(coverageFirst ? "ZONE_OVERLAP_DUPLICATE" : "ZONE_OVERLAP_RESOLVED");
    expect(first.rule_results?.find((rule) => rule.rule === "zone_coverage")?.code)
      .toBe(coverageFirst ? "ZONE_COVERAGE_RESOLVED" : "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN");

    if (!coverageFirst) {
      // The other decision is still available: keep the 3 m if they exist and the detail omitted them.
      const accepted = browser.waitForResponse(`**/api/takeoff/jobs/${overview.job}/items`);
      await browser.keyboard.press("v");
      expect((await accepted).status).toBe(200);
      const verified = await readMeasured(overview);
      expect(verified).toMatchObject({ is_verified: true, quantity: first.quantity, quantity_reductions: [duplicateDecision] });
      expect(verified.rule_results?.find((rule) => rule.rule === "zone_coverage")?.code).toBe("ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN");
      await recordEvidence(army, `${journey}-coverage-accepted`, { ids, overview, verified });
      await patchItems(ui, overview.job, [{ item: verified, fields: { is_verified: false } }]);
    }

    await browser.reload();
    await expect(coverageFirst ? overlapButton : coverageButton).toBeEnabled();
    await expect(coverageFirst ? coverageButton : overlapButton).toHaveCount(0);
    const reduced = await reduce(coverageFirst ? overlapButton : coverageButton, expected.overview_after_removal_m);
    expect(reduced.quantity_reductions).toEqual(coverageFirst ? [coverageDecision, duplicateDecision] : [duplicateDecision, coverageDecision]);
    expect(zoneCode(reduced)).toBe("ZONE_OVERLAP_RESOLVED");
    expect(reduced.rule_results?.find((rule) => rule.rule === "zone_coverage")?.code).toBe("ZONE_COVERAGE_RESOLVED");
    await recordEvidence(army, `${journey}-both-reductions`, { ids, overview, detail, uncovered, reduced });

    for (const plan of [overview, detail]) {
      await app.open(targeted(plan));
      const dialog = await openTakeoffSend(ui, String(target.parent_id), designation);
      const applied = browser.waitForResponse(`**/api/takeoff/jobs/${plan.job}/apply`);
      await dialog.getByRole("button", TAKEOFF_SEND_CONFIRM).click();
      const response = await applied;
      const body = await response.json<Envelope<{ job: { status: string }; summary: Parameters<typeof expectLandedOnTakeoffLine>[2] }>>();
      expect([response.status, body.data?.job?.status]).toEqual([200, "applied"]);
      await expectLandedOnTakeoffLine(ui, ids.versionId, body.data.summary);
      // Leaving the editor releases its document-scoped lease before the next plan is sent.
      await app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
      await expect.poll(async () => {
        const { count, error } = await client.from("draft_locks").select("version_id", { count: "exact", head: true })
          .eq("version_id", ids.versionId);
        if (error) throw error;
        return count;
      }, { timeout: 30_000 }).toBe(0);
    }
    const estimate = await readEstimate(browser, ids.versionId);
    const appliedRuns = estimate.items.filter((item) => item.source_job_id === overview.job || item.source_job_id === detail.job);
    expect(appliedRuns.map((item) => [item.source_job_id, item.title, Number(item.quantity)]).sort())
      .toEqual([[overview.job, designation, expected.overview_after_removal_m], [detail.job, designation, expected.detail_m]].sort());
    expect(appliedRuns.reduce((sum, item) => sum + Number(item.quantity), 0)).toBe(expected.estimate_after_removal_m);
    await recordEvidence(army, `${journey}-counted-once`, { ids, overview, detail, appliedRuns });
  });
}

armyTest("TKR10 review names linked details with an unreadable scale and still applies the overview", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const { designation, expected } = OVERVIEW_DETAIL_PLANS;
    const { ids, target, client, stub, readPlan } = await seedOverviewDetailJobReader(ui, "TKR10", "SCL", "Échelles des détails fictifs");

    const overview = await readPlan(TI757_FILE_NAME, await readTi757Pdf());
    const measured = overview.items.find(item => item.designation === designation);
    const outside = overview.items.find(item => item.designation === "EF Inox 316L DN 28");
    const stubItem = overview.items.find(item => item.designation === stub.designation);
    if (!measured || !outside || !stubItem) throw new Error("The overview reading is incomplete.");
    expect(measured.quantity).toBe(expected.overview_m);
    expect(outside.quantity).toBe(3);
    await patchItems(ui, overview.job, [
      { item: measured, fields: { is_excluded: false } },
      { item: outside, fields: { is_excluded: false } },
      { item: stubItem, fields: { is_excluded: false } },
    ]);
    const included = (await readItems(ui, overview.job)).filter(item => !item.is_excluded);
    expect(included.map(item => [item.id, item.source_page]).sort())
      .toEqual([measured, outside, stubItem].map(item => [item.id, 1]).sort());

    const ambiguous = "plan-detail-R+1-Z2-deux-echelles.pdf";
    const unrelated = "plan-detail-R+1-Z3.pdf";
    for (const [fileName, variant] of [[ambiguous, "ambiguous"], [unrelated, "unrelated"]] as const) {
      const read = await readPlan(fileName, await readTi699Pdf("detail", variant));
      expect(read.items.map(item => item.designation)).toEqual([stub.designation]);
      const persisted = await client.from("takeoff_vector_pages").select("reading, rule_anchors").eq("job_id", read.job).single();
      expect(persisted.error).toBeNull();
      expect(persisted.data).toMatchObject({ reading: { location: { level: "R+1" },
        scale: { denominator: null, reason: variant === "ambiguous" ? "ambiguous_scale" : "no_scale" } },
        rule_anchors: { paper: { texts: expect.any(Array), lines: expect.any(Array) } } });
    }

    const context = await apiRequest<Envelope<TakeoffReviewContext>>(browser, "GET", `/api/takeoff/jobs/${overview.job}/review-context`);
    expect([context.status, context.body.ok]).toEqual([200, true]);
    expect(context.body.data.detail_scale_warnings).toEqual([{
      overview: { plan_file_id: null, file_name: TI757_FILE_NAME, page: 1 },
      details: [
        { file_name: ambiguous, page: 1, reason: "ambiguous_scale", item_ids: [measured.id] },
        { file_name: TI757_FILE_NAME, page: 2, reason: "no_scale", item_ids: [measured.id] },
      ],
    }]);

    expect((await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`)).status).toBe(200);
    await app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${overview.job}/review/targeted?versionId=${ids.versionId}&line=${measured.id}`);
    const review = screen.getByRole("region", "Décision sur la ligne", { exact: true });
    await expect(review.getByText(`${TI757_FILE_NAME} (p. 2) · Échelle manquante`, { exact: true })).toBeVisible();
    await expect(review.getByText(`${ambiguous} (p. 1) · Échelle ambiguë (plusieurs échelles lues)`, { exact: true })).toBeVisible();
    await expect(review.getByText(new RegExp(unrelated))).toHaveCount(0);
    const lines = screen.getByRole("listbox", "Lignes à trancher", { exact: true });
    await expect(lines.getByText(outside.designation, { exact: true })).toHaveCount(0);
    await expect(lines.getByText(stubItem.designation, { exact: true })).toHaveCount(0);
    const dialog = await openTakeoffSend(ui, String(target.parent_id), designation);
    const applied = browser.waitForResponse(`**/api/takeoff/jobs/${overview.job}/apply`);
    await dialog.getByRole("button", TAKEOFF_SEND_CONFIRM).click();
    const response = await applied;
    const body = await response.json<Envelope<{ job: { status: string }; summary: Parameters<typeof expectLandedOnTakeoffLine>[2] }>>();
    expect([response.status, body.data?.job?.status]).toEqual([200, "applied"]);
    await expectLandedOnTakeoffLine(ui, ids.versionId, body.data.summary);
    const estimate = await readEstimate(browser, ids.versionId);
    const appliedRuns = estimate.items.filter(item => item.source_job_id === overview.job);
    expect(appliedRuns.map(item => [item.title, Number(item.quantity)]).sort())
      .toEqual([[designation, expected.overview_m], [outside.designation, 3], [stubItem.designation, 1]].sort());
    await recordEvidence(army, "TKR10-detail-scale", { ids, overview: overview.job, appliedRuns, warnings: context.body.data.detail_scale_warnings });
  });

for (const journey of ["TKR11", "TKR13"] as const) {
  const pendingWithdrawal = journey === "TKR13";
  const title = pendingWithdrawal ? "a pending withdrawal is refused after another reviewer replaces its detail"
    : "successive detail replacements reopen the verified line and name the read and retained indices";
  armyTest(`${journey} ${title}`, options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    if (process.env.E2E_ARMY_BLOCK_WORKERS !== "1") throw new Error("App Edge workers must remain blocked.");
    const owner = await signUpWorkerOwner(ui, "REV");
    const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-${journey}`, title: "Indices de feuilles fictives" }, army);
    const { client, tenantId } = await localTakeoffWorkerClient(army, ids.versionId, owner.email, owner.password);
    const planSetId = randomUUID();
    expect((await client.from("plan_sets").insert({ id: planSetId, tenant_id: tenantId, project_id: ids.projectId, name: "Feuilles fictives" })).error).toBeNull();
    (army.ownedPlanSets ??= []).push({ projectId: ids.projectId, planSetId, tenantId });

    async function addSheet(sheet: "overview" | "detail", index: string, previous?: Uint8Array) {
      const fileName = OVERVIEW_DETAIL_PLANS.sheets[sheet].fileName.replace(".pdf", `-indice-${index}.pdf`);
      const id = randomUUID();
      const path = `${tenantId}/${planSetId}/${id}/${fileName}`;
      const bytes = previous ? await PDFDocument.load(previous).then((pdf) => {
        pdf.setTitle(`Plan fictif, indice ${index}`);
        return pdf.save({ useObjectStreams: false });
      }) : await buildOverviewDetailPdf(sheet);
      const hash = createHash("sha256").update(bytes).digest("hex");
      expect((await client.storage.from("plan-files").upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
      const { data: row, error } = await client.from("plan_files").insert({ id, tenant_id: tenantId, plan_set_id: planSetId,
        file_path: path, file_name: fileName, file_type: "application/pdf", file_size_bytes: bytes.length,
        page_count: 1, file_hash: hash, metadata: { revision: index, logical_document_id: sheet } })
        .select("id,plan_set_id,file_path,file_name,file_size_bytes,file_hash,page_count,updated_at,metadata").single();
      if (error || !row) throw new Error(`Impossible de créer la feuille fictive (${error?.code ?? "absente"}).`);
      return { bytes, source: { ...toPreparationPlanSource(row), active: true, confirmed: true, content_hash: hash } };
    }

    const { source: overview } = await addSheet("overview", "A");
    const { source: detail, bytes } = await addSheet("detail", "D");
    const preparation = createEmptyTakeoffPreparation({ estimateVersionId: ids.versionId });
    preparation.objective = "measure_length";
    preparation.objective_confirmed = true;
    preparation.scope = { ...preparation.scope, lots: ["Plomberie"], networks: ["EF"], confirmed: true };
    preparation.sources = [overview, detail];
    preparation.conventions = { unit: "m", measurement_basis: "dimensioned", calibration: null, purchase: null, confirmed: true };
    preparation.destination = { ...preparation.destination, kind: "estimate_review", reviewer: "Réviseur ARMY", confirmed: true };
    preparation.processing = { level: "C", provider: "auto" };
    const confirmedAt = new Date().toISOString();
    const snapshot = createTakeoffPreparationSnapshot({ preparation, confirmedBy: owner.userId, confirmedAt, revision: 1 });
    expect((await client.from("takeoff_preparations").insert({ tenant_id: tenantId, project_id: ids.projectId, revision: 1,
      draft: preparation, confirmed_snapshot: snapshot, confirmed_at: confirmedAt, confirmed_by: owner.userId, updated_by: owner.userId })).error).toBeNull();
    const job = randomUUID();
    expect((await client.from("takeoff_jobs").insert({ id: job, tenant_id: tenantId, estimate_version_id: ids.versionId, plan_set_id: planSetId,
      created_by: owner.userId, level: "C", status: "pending", source_file_name: overview.document_name, source_file_type: "application/pdf",
      preparation_snapshot: snapshot, ...await ownedWorkerJobOwner() } as never)).error).toBeNull();
    const worker = await startOwnedWorker(ui, ids, job, "success", { vectors: true, rules: true, owner,
      providerItems: [{ designation: "ARMY fictitious count", quantity: 1, unit: "u", source_page: 1,
        confidence: 0.99, evidence: "Controlled answer from the owned worker" }] }).done;
    expect(worker.job.status).toBe("completed");
    const measured = (await readItems(ui, job)).filter((item) => item.designation === OVERVIEW_DETAIL_PLANS.designation);
    expect(measured).toHaveLength(2);
    await patchItems(ui, job, measured.map((item) => ({ item, fields: { is_excluded: false } })));
    const readOverview = async () => {
      const item = (await readItems(ui, job)).find((candidate) => candidate.designation === OVERVIEW_DETAIL_PLANS.designation
        && candidate.source_file_name === overview.document_name);
      if (!item) throw new Error("La ligne du plan d’ensemble est absente.");
      return item;
    };
    const before = await readOverview();
    expect(before.rule_results?.find((rule) => rule.rule === "zone_overlap")?.details?.partners?.[0]?.plan).toBe("enlarged");
    expect(before.rule_results?.find((rule) => rule.rule === "zone_coverage")).toMatchObject({
      code: "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN", details: { uncovered_m: OVERVIEW_DETAIL_PLANS.expected.uncovered_m },
    });
    const targeted = `/dashboard/affaires/${ids.projectId}/takeoff/${job}/review/targeted?versionId=${ids.versionId}&line=${before.id}`;
    await app.open(`/dashboard/affaires/${ids.projectId}/takeoff`);
    const coverage = screen.getByRole("region", "Couverture des plans agrandis", { exact: true });
    const removeThree = coverage.getByRole("button", /^Retirer 3,00 m/);
    if (pendingWithdrawal) {
      await app.open(targeted);
      await expect(removeThree).toBeEnabled();
      expect(await readOverview()).toMatchObject({ quantity: 46, quantity_reductions: [], is_verified: false });
    } else {
      await patchItems(ui, job, [{ item: before, fields: { is_verified: true } }]);
      expect((await readOverview()).is_verified).toBe(true);
    }

    const { source: intermediate } = await addSheet("detail", "E", bytes);
    const { source: retained } = await addSheet("detail", "F", bytes);
    const fingerprint = ({ document_id, content_hash }: typeof detail) => ({ document_id, content_hash });
    const latest = { ...preparation, sources: [overview, { ...detail, active: false, alternate_of: intermediate.document_id },
      { ...intermediate, active: false, alternate_of: retained.document_id }, retained],
      plan_revision_decisions: [
        { left: fingerprint(detail), right: fingerprint(intermediate), choice: "right" as const },
        { left: fingerprint(intermediate), right: fingerprint(retained), choice: "right" as const },
      ] };
    const replacedAt = new Date().toISOString();
    const replaced = createTakeoffPreparationSnapshot({ preparation: latest, confirmedBy: owner.userId, confirmedAt: replacedAt, revision: 2 });
    expect((await client.from("takeoff_preparations").update({ draft: latest, revision: 2, confirmed_snapshot: replaced, confirmed_at: replacedAt })
      .eq("tenant_id", tenantId).eq("project_id", ids.projectId)).error).toBeNull();

    if (pendingWithdrawal) {
      // The first reviewer still sees D while a colleague has just retained F.
      const saving = browser.waitForResponse(`**/api/takeoff/jobs/${job}/items`);
      await removeThree.click();
      const saved = await saving;
      expect(saved.status).toBe(200);
      const { data } = await saved.json<Envelope<{ results: Array<{ item_id: string; success: boolean; error?: string }> }>>();
      expect(data.results).toEqual([expect.objectContaining({ item_id: before.id, success: false,
        error: expect.stringMatching(/conflit de concurrence|rechargez la revue/i) })]);
      const preserved = await readOverview();
      expect(preserved).toMatchObject({ quantity: 46, quantity_reductions: [] });
      await recordEvidence(army, `${journey}-stale-reduction`, { revisionShown: "D", retainedRevision: "F",
        result: data.results[0], quantity: preserved.quantity, reductions: preserved.quantity_reductions });

      await expect(removeThree).toHaveCount(0);
      const refresh = browser.waitForResponse(`**/api/takeoff/jobs/${job}/rules/recompute`);
      await screen.getByRole("button", "Recalculer les règles", { exact: true }).click();
      const response = await refresh;
      expect(response.status).toBe(200);
      expect((await response.json<Envelope<{ pending: boolean }>>()).data.pending).toBe(false);
    } else {
      const recomputed = await apiRequest<Envelope<{ pending: boolean }>>(browser, "POST", `/api/takeoff/jobs/${job}/rules/recompute`);
      expect([recomputed.status, recomputed.body.data.pending]).toEqual([200, false]);
      await app.open(targeted);
    }
    const after = await readOverview();
    const warning = after.rule_results?.find((rule) => rule.rule === "plan_revision");
    expect(after).toMatchObject({ is_verified: false, rules_stale: false });
    expect(warning?.code).toBe("PLAN_REVISION_CONFLICT");
    expect(warning?.details?.plan_revision_issues).toEqual([expect.objectContaining({
      issue: "replaced",
      read: expect.objectContaining({ document_id: detail.document_id, revision: "D" }),
      other: expect.objectContaining({ document_id: retained.document_id, revision: "F" }),
    })]);
    expect(after.rule_results?.find((rule) => rule.rule === "zone_coverage")).toBeUndefined();
    const decision = screen.getByRole("region", "Décision sur la ligne", { exact: true });
    await expect(decision).toContainText("le détail ne peut faire foi");
    await expect(decision).toContainText(`« ${detail.document_name} » (indice D)`);
    await expect(decision).toContainText(`« ${retained.document_name} » (indice F)`);
    await expect(decision).not.toContainText(intermediate.document_name);
    await recordEvidence(army, `${journey}-detail-replaced`, { ids, job, line: before.id, previouslyVerified: !pendingWithdrawal, warning });
  });
}
