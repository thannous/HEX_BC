import { randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { apiRequest, ownEstimate, readEstimate, recordEvidence, type ApiEnvelope, type ArmyEstimate } from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readCountAnswers } from "./count-marks-support";
import { expect, nativeTest as test } from "./native-ui";
import { acceptOnPlan, readOwnedVersions, seedItemSendAffaire } from "./poste-send-support";

const equipment = [
  { title: "Vanne VA-01", option: "Vanne VA-01 inox", page: 2, x: 0.3, unit: "u" },
  { title: "Vanne VA-02", option: "Vanne VA-02 inox", page: 7, x: 0.6, unit: "ens" },
  { title: "Clapet CL-03", option: null, page: 2, x: 0.7, unit: "u" },
] as const;
const fileName = "Réseau et repères R+1 fictifs.pdf";

async function equipmentPlan() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 9; page += 1) {
    const sheet = pdf.addPage([595, 842]);
    for (const item of equipment.filter((entry) => entry.page === page)) {
      sheet.drawCircle({ x: item.x * 595, y: 421, size: 12, borderWidth: 2 });
      sheet.drawText(item.title, { x: item.x * 595 + 18, y: 421, size: 12, font });
    }
  }
  return Buffer.from(await pdf.save());
}

const materialLines = (estimate: ArmyEstimate) => estimate.items.filter(({ item_type }) => item_type === "line");

test("VARIANTE-PLAN remplace deux équipements chiffrés et retrouve leurs repères", {
  session: "army", tags: ["critical", "local"], timeout: 240_000,
}, async ({ ui: page }) => {
  const { app, army, browser } = page;
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "VARPLAN" });
  const seeded = await seedItemSendAffaire(owner, {
    name: `${army.runPrefix}-Variante de robinetterie`, labels: equipment.map(({ title }) => title),
    itemUnits: Object.fromEntries(equipment.map(({ title, unit }) => [title, unit])),
    plans: [{ name: fileName, pdf: await equipmentPlan(), intakePiece: true, measures: Object.fromEntries(equipment.map(({ title, page, option }) =>
      [title, { quantity: option ? 2 : 1, page }])) }],
  });
  const [plan] = seeded.plans;
  (army.ownedTakeoffAffaires ??= []).push(seeded.projectId);
  (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: seeded.planSetId, projectId: seeded.projectId });
  const answers = await readCountAnswers(seeded.projectId);
  const planPath = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.documentId}`;
  await acceptOnPlan(owner, seeded.projectId, plan, [seeded.items[equipment[2].title]]);
  await app.open(planPath);
  for (const item of equipment.filter(({ option }) => option)) {
    const answerId = answers[seeded.items[item.title]];
    const authored = await apiRequest(browser, "POST", `/api/affaires/${seeded.projectId}/takeoff/count-marks`, {
      intentKey: randomUUID(), revisions: { [answerId]: 0 }, gestures: [
        { op: "add", answer_id: answerId, key: randomUUID(), page: item.page, x: item.x, y: 0.5,
          geometry: { version: 1, view_box: [0, 0, 595, 842], rotation: 0, user_unit: 1, width: 595, height: 842 } },
        { op: "verify", answer_id: answerId, pages: [2, 7] },
      ],
    });
    expect(authored.status).toBe(200);
    await app.open(planPath);
    await page.getByRole("link", { name: `Détail de « ${item.title} » sur le plan`, exact: true }).click();
    const detail = page.getByTestId("poste-detail");
    await detail.getByRole("button", { name: `Retenir le comptage vérifié (1 ${item.unit})`, exact: true }).click();
    await expect(detail).toContainText("Comptage vérifié retenu");
  }

  await app.open(planPath);
  await page.getByTestId("poste-plan-send").getByRole("button", { name: "Envoyer ce plan au devis", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Créer le devis et y envoyer \d+ postes?$/ }).click();
  await expect(browser).toHaveURL(/\/dashboard\/estimates\/[0-9a-f-]{36}\/edit\?focusItemId=/, { timeout: 60_000 });
  const [base] = await readOwnedVersions(seeded.projectId);
  ownEstimate(army, { projectId: seeded.projectId, versionId: base.id });
  const basePath = `/dashboard/estimates/${base.id}`;

  async function editDraft(versionId: string, edit: () => Promise<void>) {
    await app.open(`/dashboard/estimates/${versionId}`);
    await expect.poll(async () => Number((await querySql(`select count(*) from public.draft_locks where version_id='${versionId}';`)).at(-1)),
      { timeout: 30_000 }).toBe(0);
    const lockPath = `/api/estimates/${versionId}/lock`;
    const lock = await apiRequest(browser, "POST", lockPath);
    expect([200, 201]).toContain(lock.status);
    try {
      await edit();
    } finally {
      const released = await apiRequest(browser, "DELETE", lockPath);
      expect([200, 204]).toContain(released.status);
    }
  }

  async function price(versionId: string, changes: ReadonlyMap<string, { title?: string; amount: number }>) {
    await editDraft(versionId, async () => {
      let estimate = await readEstimate(browser, versionId);
      if (versionId === base.id) {
        const settings = await apiRequest(browser, "PATCH", `/api/estimates/${versionId}`, {
          expected_content_revision: estimate.version.content_revision, sale_coefficient_fo: 1,
        }, { "if-match": estimate.version.updated_at });
        expect(settings.status).toBe(200);
        estimate = await readEstimate(browser, versionId);
      }
      const operations = materialLines(estimate).flatMap(({ id, title }) => {
        const change = changes.get(title);
        return change ? [{ op: "update", id, data: { unit_price_ht_cents: change.amount, k_fo: 1,
          ...(change.title && { title: change.title }) } }] : [];
      });
      expect(operations).toHaveLength(changes.size);
      const save = await apiRequest(browser, "POST", `/api/estimates/${versionId}/batch`, { operation_key: randomUUID(), operations },
        { "if-match": estimate.version.updated_at });
      expect(save.status).toBe(200);
    });
  }

  await price(base.id, new Map(equipment.map(({ title }) => [title, { amount: 5000 }])));
  await app.open(basePath);
  await page.getByRole("button", { name: "Plus d'actions", exact: true }).click();
  await page.getByRole("button", { name: "Créer une variante", exact: true }).click();
  await expect(browser).toHaveURL(/\/dashboard\/estimates\/[0-9a-f-]{36}\/edit$/, { timeout: 45_000 });
  const [, variant] = await readOwnedVersions(seeded.projectId);
  ownEstimate(army, { projectId: seeded.projectId, versionId: variant.id });
  await price(variant.id, new Map(equipment.flatMap(({ title, option }) => option ? [[title, { title: option, amount: 7000 }]] : [])));
  const ordinaryCopy = await apiRequest(browser, "POST", `/api/estimates/${base.id}/duplicate`);
  expect(ordinaryCopy.status).toBe(201);

  const baseEstimate = await readEstimate(browser, base.id);
  const variantEstimate = await readEstimate(browser, variant.id);
  expect(baseEstimate.version.total_ht_cents).toBe(15000);
  expect(variantEstimate.version.total_ht_cents).toBe(19000);
  expect(materialLines(baseEstimate).map(({ title, quantity }) => [title, quantity])).toEqual(equipment.map(({ title }) => [title, 1]));
  expect(materialLines(variantEstimate).map(({ title, quantity }) => [title, quantity])).toEqual(equipment.map(({ title, option }) => [option ?? title, 1]));

  const variantPath = `/dashboard/estimates/${variant.id}`;
  await app.open(`${variantPath}/edit`);
  await page.getByTestId("estimate-page-toolbar-more-actions-button").click();
  await page.getByRole("menuitem", { name: "Options avancées d’envoi…", exact: true }).click();
  const gate = page.getByRole("dialog", { name: "Vérification avant envoi", exact: true });
  await expect(gate.getByText("PDF absent", { exact: true })).toBeVisible();
  await expect(gate.getByRole("button", { name: "Envoyer", exact: true })).toBeDisabled();
  await gate.getByRole("button", { name: "Fermer", exact: true }).click();
  expect((await readEstimate(browser, variant.id)).version.status).toBe("draft");
  await app.open(variantPath);
  await page.getByTestId("estimate-detail-more-actions").click();
  await page.getByRole("link", { name: "Comparer", exact: true }).click();
  const amounts = page.getByRole("region", { name: "Montants par version", exact: true });
  await expect(amounts.getByRole("columnheader", { name: "Écart", exact: true })).toBeVisible();
  // The net HT of the reference, of the variant, then what separates them.
  await expect(amounts.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "HT net", exact: true }) }))
    .toContainText(/150,00\s*€\s*190,00\s*€\s*\+40,00\s*€/);
  const comparison = await app.screenshot("variante-equipements-ecart-ht");
  const openedProofs = new Map<string, string>();
  for (const item of equipment.filter(({ option }) => option)) {
    const answerId = answers[seeded.items[item.title]];
    const link = page.getByRole("link", { name: new RegExp(`p\\. ${item.page} · Comptage envoyé pour ${item.option}`) });
    await expect(link).toContainText(fileName);
    await expect(link).toHaveAttribute("href", new RegExp(`reponse=${answerId}`));
    await expect(link).toHaveAttribute("href", new RegExp(`versionId=${variant.id}`));
    // The proof's own entry, the last one: the changed line that holds it is a list entry too.
    await expect(page.getByRole("listitem").filter({ hasText: `p. ${item.page} · Comptage envoyé` }).last()).toContainText("Deux versions");
    await link.click();
    const detail = page.getByTestId("poste-detail");
    await expect(detail.getByRole("img", { name: `${fileName}, page ${item.page}`, exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(detail.getByTestId("reperes-calque")).toHaveAttribute("data-drawn", "1");
    const position = await browser.evaluate(() => {
      const reader = document.querySelector("[data-testid='poste-detail']")!;
      const sheet = reader.querySelector("canvas[role='img']:not([hidden])")!.getBoundingClientRect();
      const marker = reader.querySelector("[data-testid='reperes-calque'] [data-testid='repere']")!.getBoundingClientRect();
      return {
        x: (marker.left + marker.width / 2 - sheet.left) / sheet.width,
        y: (marker.top + marker.height / 2 - sheet.top) / sheet.height,
      };
    });
    expect(position.x).toBeCloseTo(item.x, 2);
    expect(position.y).toBeCloseTo(0.5, 2);
    openedProofs.set(item.title, await browser.url());
    await app.open(`${variantPath}/diff`);
  }
  const changedAnswer = answers[seeded.items[equipment[0].title]];
  const revisionsPath = `/api/takeoff/jobs/${plan.jobId}/item-send/revision`;
  const read = await apiRequest<ApiEnvelope<{ versions: { version_id: string; receipt_id: string }[] }>>(
    browser, "POST", revisionsPath, { action: "read", items: [seeded.items[equipment[0].title]] });
  expect(read.status).toBe(200);
  const sent = read.body.data.versions.find(({ version_id }) => version_id === base.id);
  expect(sent).toBeDefined();
  const beforeMove = await apiRequest<ApiEnvelope<{ revision: number; marks: { markId: string; x: number }[] }>>(
    browser, "GET", `/api/affaires/${seeded.projectId}/takeoff/count-marks?reponse=${changedAnswer}&page=2`);
  expect(beforeMove.status).toBe(200);
  const [mark] = beforeMove.body.data.marks;
  expect(mark.x).toBe(0.3);
  const correction = await apiRequest(browser, "POST", revisionsPath, {
    action: "marks", version_id: base.id, receipt_id: sent!.receipt_id,
    command: { intentKey: randomUUID(), revisions: { [changedAnswer]: beforeMove.body.data.revision },
      gestures: [{ op: "move", mark_id: mark.markId, x: 0.39, y: 0.5 }] },
  });
  expect(correction.status, JSON.stringify(correction.body)).toBe(200);
  await app.open(`${variantPath}/diff`);
  await expect(page.getByText(/p\. 2 · Repères corrigés après l’envoi/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Comptage envoyé pour Vanne VA-01 inox/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Comptage envoyé pour Vanne VA-02 inox/ })).toBeVisible();
  await app.open(openedProofs.get(equipment[0].title)!);
  const sentDetail = page.getByTestId("poste-detail");
  await expect(sentDetail.getByText("Repères corrigés après l’envoi.", { exact: true })).toBeVisible();
  await expect(sentDetail.getByTestId("reperes-calque")).toHaveCount(0);
  await expect(sentDetail.getByRole("button", { name: "Repères du poste", exact: true })).toHaveCount(0);
  const wrongRevision = new URL(openedProofs.get(equipment[0].title)!);
  wrongRevision.searchParams.set("revisionReperes", String(beforeMove.body.data.revision + 1));
  await app.open(wrongRevision.href);
  await expect(page.getByText("La preuve du comptage envoyé est indisponible.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("reperes-calque")).toHaveCount(0);
  const deleted = await querySql(`delete from public.takeoff_item_answers where id='${changedAnswer}' and project_id='${seeded.projectId}' returning id;`);
  expect(deleted).toContain(changedAnswer);
  await app.open(`${variantPath}/diff`);
  await expect(page.getByText("Plan · p. 2 · Source du comptage envoyé indisponible", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Comptage envoyé pour Vanne VA-02 inox/ })).toBeVisible();
  expect((await readEstimate(browser, base.id)).version.total_ht_cents).toBe(15000);
  expect((await readEstimate(browser, variant.id)).version.total_ht_cents).toBe(19000);
  expect((await readEstimate(browser, base.id)).version.status).toBe("draft");
  expect((await readEstimate(browser, variant.id)).version.status).toBe("draft");
  await editDraft(variant.id, async () => {
    const estimate = await readEstimate(browser, variant.id);
    const line = materialLines(estimate).find(({ title }) => title === equipment[1].option);
    expect(line).toBeDefined();
    const removed = await apiRequest(browser, "POST", `/api/estimates/${variant.id}/batch`, {
      operation_key: randomUUID(), operations: [{ op: "delete", id: line!.id }],
    }, { "if-match": estimate.version.updated_at });
    expect(removed.status).toBe(200);
  });
  const variantProof = openedProofs.get(equipment[1].title)!;
  await app.open(variantProof);
  await expect(page.getByText("La preuve du comptage envoyé est indisponible.", { exact: true })).toBeVisible();
  const baseProof = new URL(variantProof);
  baseProof.searchParams.set("versionId", base.id);
  await app.open(baseProof.href);
  await expect(page.getByTestId("reperes-calque")).toHaveAttribute("data-drawn", "1");
  expect((await readEstimate(browser, base.id)).version.total_ht_cents).toBe(15000);
  expect((await readEstimate(browser, variant.id)).version.total_ht_cents).toBe(12000);
  await recordEvidence(army, "VARIANTE-PLAN", { baseHtCents: 15000, variantHtCents: 19000, deltaHtCents: 4000,
    replacedEquipment: 2, openedPages: [2, 7], correctedMarkFlagged: true, missingSourceFlagged: true, wrongRevisionRefused: true, deletedLineProofRefused: true,
    normalSendGate: "PDF absent", screenshots: [comparison] });
});
