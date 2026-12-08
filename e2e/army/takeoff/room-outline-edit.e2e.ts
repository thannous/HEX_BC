import { randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";

import type { RoomOutlineResponse } from "@/lib/takeoff/room-outline-contracts";
import type { TakeoffJobDetailResponse } from "@/lib/takeoff/types";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

import { apiRequest, recordEvidence } from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest as test } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

const reading: VectorPageRecord = {
  schema_version: 1, reading_version: 1, mode: "colours", size_pt: [595, 842], rotate: 0,
  location: { level: null, zone: null, source: null },
  scale: { status: "verified", denominator: 50, reason: null, cartouche: null,
    format: { cartouche: null, page_mm: [210, 297], matches: true }, cotes: [], calibration: null },
  legend: [], detection: null, groups: [], groups_total: 0, labels: null, surfaces: [],
};

describe("Contours de pièces", () => {
  test("enregistre un contour, départage deux éditions et réutilise le jeton pour l’exclure", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
  }, async ({ ui: { app, army, browser } }) => {
    await app.open("/dashboard");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PIECE" });
    const name = "Locaux-fictifs.pdf";
    const document = await PDFDocument.create();
    document.addPage([595, 842]).drawRectangle({ x: 100, y: 460, width: 120, height: 100, borderWidth: 1 });
    const fixture = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-PIECE`, labels: ["Sol du local"], unit: "m2", pages: [1],
      plans: [{ name, revision: "A", pageCount: 1, pdf: Buffer.from(await document.save()),
        measures: { "Sol du local": { quantity: 5, page: 1 } } }],
    });
    const { jobId, fileId } = fixture.plans[0];
    const pageId = randomUUID();
    await querySql(`
      insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version)
        select '${pageId}', tenant_id, job_id, id, '${fileId}', '${name}', 1, '${JSON.stringify(reading)}'::jsonb, 1
        from public.takeoff_results where job_id = '${jobId}';
    `);
    const jobPath = `/api/takeoff/jobs/${jobId}`;
    const request = (command: Record<string, unknown>) => apiRequest<{ data: RoomOutlineResponse }>(
      browser, "POST", `${jobPath}/room-outlines`, { page_id: pageId, ...command },
    );
    const batch = await request({ action: "propose_batch" });
    expect(batch.status).toBe(200);
    const draft = batch.body.data;
    if (draft.action !== "propose_batch" || !draft.candidates[0]) throw new Error("Contour fictif non détecté.");

    const stored = await request({ action: "save", intent: randomUUID(), designation: "Bureau fictif",
      outline: draft.candidates[0].outline });
    expect(stored.status).toBe(200);
    if (stored.body.data.action !== "saved") throw new Error("Contour fictif non enregistré.");
    const { item_id } = stored.body.data;
    const readItem = async () => {
      const res = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", jobPath);
      expect(res.status).toBe(200);
      const item = res.body.data.items.data.find(({ id }) => id === item_id);
      if (!item) throw new Error("Pièce fictive introuvable.");
      return item;
    };
    const initial = await readItem();
    const accepted = await apiRequest<{ data: { results: { success: boolean }[] } }>(browser, "PATCH", `${jobPath}/items`, {
      items: [{ item_id, updated_at: initial.updated_at, fields: { is_verified: true } }],
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.results[0]?.success).toBe(true);
    const before = await readItem();
    expect(before.is_verified).toBe(true);

    const change = { action: "update", item_id, expected_updated_at: before.updated_at };
    const commands = [
      { ...change, intent: randomUUID(), outline: [[1, 1], [4, 1], [4, 4], [1, 4]] },
      { ...change, intent: randomUUID(), outline: [[5, 1], [9, 1], [9, 4], [5, 4]] },
    ];
    const responses = await Promise.all(commands.map(request));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = responses.findIndex(({ status }) => status === 200);
    const edited = responses[winner].body.data;
    if (edited.action !== "updated") throw new Error("Édition fictive non enregistrée.");
    expect(edited.geometry.polygon_m).toEqual(commands[winner].outline.flat());
    expect(await readItem()).toMatchObject({ quantity: edited.area_m2, is_verified: false, updated_at: edited.updated_at });

    const replay = await request(commands[winner]);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toMatchObject({ action: "updated", replayed: true, geometry: edited.geometry });
    const removed = await request({ action: "remove", item_id, intent: randomUUID(), reason: "Doublon fictif",
      expected_updated_at: edited.updated_at });
    expect(removed.status).toBe(200);
    expect(await readItem()).toMatchObject({ is_excluded: true, exclusion_reason: "Doublon fictif" });
    await recordEvidence(army, "room-outline-atomic-edit", { jobId, pageId, item_id, area_m2: edited.area_m2,
      concurrentEditStatuses: responses.map(({ status }) => status), replayed: replay.body.data, removalStatus: removed.status });
  });

  test("détecte les pièces d’une feuille en lot, modifie une pièce enregistrée et la retire avec motif depuis la revue", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
  }, async ({ ui: { app, army, browser, getByLabel, getByRole, getByText } }) => {
    await app.open("/dashboard");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PIECEUI" });
    const name = "Locaux-lot-fictif.pdf";
    const document = await PDFDocument.create();
    const font = await document.embedFont(StandardFonts.Helvetica);
    const sheet = document.addPage([595, 842]);
    sheet.drawRectangle({ x: 60, y: 500, width: 180, height: 140, borderWidth: 1 });
    sheet.drawText("Bureau 101", { font, x: 90, y: 580, size: 10 });
    sheet.drawText("LVT-1", { font, x: 90, y: 560, size: 10 });
    sheet.drawRectangle({ x: 300, y: 500, width: 180, height: 140, borderWidth: 1 });
    sheet.drawText("Salle reunion", { font, x: 330, y: 580, size: 10 });
    sheet.drawText("CAR-2", { font, x: 330, y: 560, size: 10 });

    const fixture = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-PIECEUI`, labels: ["Revêtement sol"], unit: "m2", pages: [1],
      plans: [{ name, revision: "A", pageCount: 1, pdf: Buffer.from(await document.save()),
        measures: { "Revêtement sol": { quantity: 10, page: 1 } } }],
    });
    const { jobId, fileId } = fixture.plans[0];
    const pageId = randomUUID();
    await querySql(`
      insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version)
        select '${pageId}', tenant_id, job_id, id, '${fileId}', '${name}', 1, '${JSON.stringify(reading)}'::jsonb, 1
        from public.takeoff_results where job_id = '${jobId}';
    `);

    await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff/${jobId}/review/targeted`);
    await getByRole("button", "Réglages et preuves", { exact: true }).click();

    const detectButton = getByRole("button", "Détecter les pièces de la feuille", { exact: true });
    await expect(detectButton).toBeEnabled({ timeout: 30_000 });
    await detectButton.click();

    await expect(getByText("2 pièces détectées")).toBeVisible({ timeout: 20_000 });
    await expect(getByLabel("Désignation pièce détectée 1")).toHaveValue("Bureau 101");
    await expect(getByLabel("Repère pièce détectée 1")).toHaveValue("LVT-1");
    await expect(getByLabel("Désignation pièce détectée 2")).toHaveValue("Salle reunion");
    await expect(getByLabel("Repère pièce détectée 2")).toHaveValue("CAR-2");

    await getByLabel("Désignation pièce détectée 2").fill("Salle réunion");
    await getByRole("button", "Valider la sélection (2)", { exact: true }).click();

    const summary = getByRole("region", "Synthèse des pièces par finition", { exact: true });
    await expect(getByText("2 pièces enregistrées.")).toBeVisible({ timeout: 20_000 });
    await expect(summary).toBeVisible({ timeout: 20_000 });
    await expect(summary).toContainText("2 pièces");
    await expect(summary).toContainText("LVT-1");
    await expect(summary).toContainText("CAR-2");

    // Expand LVT-1 group and edit Bureau 101
    const lvtGroup = summary.getByRole("listitem", "LVT-1", { exact: true });
    await lvtGroup.getByText("1 pièce", { exact: true }).click();
    const editRoomButton = lvtGroup.getByRole("button", "Modifier Bureau 101", { exact: true });
    await expect(editRoomButton).toBeVisible({ timeout: 15_000 });
    await expect(editRoomButton).toBeEnabled({ timeout: 15_000 });
    await editRoomButton.click();

    await getByLabel("Désignation de la pièce").fill("Bureau 101 rénové");
    await getByLabel("Repère de finition (facultatif)").fill("CAR-2");
    await getByLabel("Remarque (facultatif)").fill("Seuil acoustique");
    await getByRole("button", "Enregistrer les modifications", { exact: true }).click();

    await expect(getByText("Pièce mise à jour.")).toBeVisible({ timeout: 20_000 });
    const carGroup = summary.getByRole("listitem", "CAR-2", { exact: true });
    await expect(carGroup).toContainText("2 pièces");

    // Expand CAR-2 and remove Bureau 101 rénové with motif
    await carGroup.getByText("2 pièces", { exact: true }).click();
    const removeRoomButton = carGroup.getByRole("button", "Retirer Bureau 101 rénové", { exact: true });
    await expect(removeRoomButton).toBeVisible({ timeout: 15_000 });
    await expect(removeRoomButton).toBeEnabled({ timeout: 15_000 });
    await removeRoomButton.click();

    await getByLabel("Motif du retrait (facultatif)").fill("Local hors périmètre");
    await getByRole("button", "Confirmer le retrait", { exact: true }).click();

    await expect(getByText("Pièce retirée du relevé.")).toBeVisible({ timeout: 20_000 });
    await expect(summary).toContainText("1 pièce");

    // Reload the review to verify the removed room does not reappear from GET /vector-pages
    await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff/${jobId}/review/targeted`);
    await getByRole("button", "Réglages et preuves", { exact: true }).click();
    const reloadedSummary = getByRole("region", "Synthèse des pièces par finition", { exact: true });
    await expect(reloadedSummary).toBeVisible({ timeout: 20_000 });
    await expect(reloadedSummary).toContainText("1 pièce");
    await expect(reloadedSummary).toContainText("CAR-2");
    await expect(reloadedSummary).not.toContainText("LVT-1");

    const jobDetail = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", `/api/takeoff/jobs/${jobId}`);
    expect(jobDetail.status).toBe(200);
    const removedItem = jobDetail.body.data.items.data.find((item) => item.designation === "Bureau 101 rénové");
    expect(removedItem).toMatchObject({ is_excluded: true, exclusion_reason: "Local hors périmètre" });
    const keptItem = jobDetail.body.data.items.data.find((item) => item.designation === "Salle réunion");
    expect(keptItem).toMatchObject({ is_excluded: false });

    await recordEvidence(army, "room-outline-batch-and-ui-edit", {
      jobId,
      pageId,
      removedId: removedItem?.id,
      keptId: keptItem?.id,
    });
  });
});
