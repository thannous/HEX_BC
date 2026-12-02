import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

import type { SurfaceDeductionReport } from "@/lib/takeoff/surface-deduction-contracts";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import type { VectorItemRecord, VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

import { apiRequest, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

const W = 1190.55;
const H = 841.89;
const PT_PER_M = 20 * 72 / 25.4;
const planA = "P-101-rev-A.pdf";
const planB = "P-101-rev-B.pdf";
const text = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const json = (value: unknown) => text(JSON.stringify(value)) + "::jsonb";

async function fictionalSheet(revision: "A" | "B", calibrated = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 9; number += 1) {
    const page = pdf.addPage([W, H]);
    const rectangle = (x: number, y: number, width: number, height: number, borderColor = rgb(0, 0, 0)) =>
      page.drawRectangle({
        x: x * PT_PER_M, y: H - (y + height) * PT_PER_M, width: width * PT_PER_M, height: height * PT_PER_M,
        borderWidth: 0.75, borderColor,
      });
    if (number === 2 || number === 7) {
      rectangle(1, 1, 10, 10);
      rectangle(2, 2, 2, 2, rgb(0.65, 0.12, 0.12));
      rectangle(3, 3, 3, 1, rgb(0.65, 0.12, 0.12));
      const room = number === 7 ? "Sol fictif" : "Sol témoin";
      page.drawText(`${room} 100 m²`, { font, x: 7 * PT_PER_M, y: H - 5 * PT_PER_M, size: 12 });
    }
    if (calibrated && number === 7) {
      rectangle(13, 1, 5, 5);
      rectangle(14, 2, 2, 1, rgb(0.65, 0.12, 0.12));
      page.drawText("Sol voisin 25 m²", { font, x: 15 * PT_PER_M, y: H - 4.5 * PT_PER_M, size: 12 });
      for (const y of [5.5, 6]) page.drawLine({
        start: { x: 2 * PT_PER_M, y: H - y * PT_PER_M }, end: { x: 6 * PT_PER_M, y: H - y * PT_PER_M },
        thickness: 0.5, color: rgb(0.18, 0.25, 0.65),
      });
      page.drawText("Echelles 1/50 - 1/75", { font, x: 920, y: 80, size: 10 });
    } else page.drawText("Echelle 1/50", { font, x: 950, y: 80, size: 10 });
    page.drawText("Format A3", { font, x: 950, y: 62, size: 10 });
    page.drawText(`Indice ${revision} · page ${number}`, { font, x: 950, y: 44, size: 10 });
  }
  return Buffer.from(await pdf.save());
}

async function publishVectorSurface(tenantId: string, plan: { fileId: string; jobId: string; name: string },
  pdf: Buffer, sourcePage: number, calibrated = false) {
  // Seed the completed read, using the worker's real vector extraction and persistence shapes.
  const child = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "--input-type=module", "--eval", `
    import { readFileSync } from "node:fs";
    import { extractVectorPage } from "./src/lib/takeoff/vectors/extraction.ts";
    import { locationFromFileName, vectorItemRecords, vectorPageRecord } from "./src/lib/takeoff/vectors/persistence.ts";
    import { readVectorPage } from "./src/lib/takeoff/vectors/pipeline.ts";
    const page = Number(process.argv[1]);
    const calibration = process.argv[3] === "true"
      ? { page, denominator: 50, source: "Calage de la feuille fictive", span_pt: 80 * 72 / 25.4, reference_m: 4 }
      : null;
    const source = readVectorPage(await extractVectorPage(readFileSync(0), page), { calibration });
    const location = locationFromFileName(process.argv[2]);
    console.log("ARMY_SURFACE " + JSON.stringify({
      reading: vectorPageRecord(source, location),
      records: vectorItemRecords(source, location).filter((item) => item.geometry.kind === "surface")
    }));
  `, "--", String(sourcePage), plan.name, String(calibrated)], { input: pdf, encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH, NODE_ENV: "test" } });
  const result = child.stdout?.split("\n").find((line) => line.startsWith("ARMY_SURFACE "))?.slice("ARMY_SURFACE ".length);
  if (child.status !== 0 || !result) throw new Error(`Fixture vectorielle indisponible (${child.status}) : ${child.stderr}`);
  const { reading, records } = JSON.parse(result) as { reading: VectorPageRecord; records: VectorItemRecord[] };
  expect(reading.scale.denominator).toBe(50);
  if (calibrated) expect(reading.scale.calibration?.multiple_scales).toBe(true);
  const items = (calibrated ? [100, 25] : [100]).map((area) => {
    const record = records.find((item) => item.geometry.area_m2 === area);
    if (!record) throw new Error(`Fixture vectorielle sans surface de ${area} m² : ${records.map(r => r.geometry.area_m2)}`);
    return { id: randomUUID(), ...record };
  });
  const pageId = randomUUID();
  const job = text(plan.jobId);
  const file = text(plan.fileId);
  const name = text(plan.name);
  const tenant = text(tenantId);
  const page = text(pageId);
  await querySql(`begin;
    insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version)
      select ${page}, ${tenant}, ${job}, r.id, ${file}, ${name}, ${sourcePage}, ${json(reading)}, 1
      from public.takeoff_results r where r.job_id = ${job};
    ${items.map(({ id, item, geometry }) => `
      insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, quantity, unit, confidence, evidence,
        source_file_name, source_page, is_excluded, rules_stale, rule_results, rules_evaluated_at)
        select ${text(id)}, ${tenant}, ${job}, r.id, ${text(item.designation)}, ${item.quantity}, 'm2', ${item.confidence}, ${text(item.evidence ?? "")},
          ${name}, ${sourcePage}, false, false, '[]', now()
        from public.takeoff_results r where r.job_id = ${job};
      insert into public.takeoff_item_geometries(takeoff_item_id, tenant_id, job_id, vector_page_id, geometry, schema_version)
        values (${text(id)}, ${tenant}, ${job}, ${page}, ${json(geometry)}, 1);`).join("\n")}
    commit;`);
  return { itemId: items[0].id, neighbourId: items[1]?.id, pageId };
}

async function addZone({ browser, screen }: NativeUi, reason: string, x: number, y: number) {
  const map = screen.getByRole("region", "Sur la feuille", { exact: true });
  await map.getByRole("button", "Déduire une zone", { exact: true }).click();
  const svg = await browser.evaluate(() => {
    const area = document.querySelector('svg[aria-label="Géométrie mesurée"]')!.getBoundingClientRect();
    return { left: area.left, top: area.top, width: area.width };
  });
  const pixelsPerMetre = (svg.width / W) * PT_PER_M;
  await browser.mouse.move(svg.left + x * pixelsPerMetre, svg.top + y * pixelsPerMetre);
  await browser.mouse.down();
  await browser.mouse.up();
  await expect(screen.getByTestId("deduction-draft-outline")).toBeVisible();
  await map.getByLabel("Motif de la déduction").fill(reason);
  await map.getByRole("button", "Valider la déduction", { exact: true }).click();
  await expect(map.getByRole("button", new RegExp(reason))).toBeVisible();
}

describe("Déductions de surface sur le plan", () => {
  test("déduit 6 m² de 100 m², retrouve les contours en révision B et recalcule dans les deux ordres", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SURFACE" });
    const [pdfA, pdfB] = await Promise.all([fictionalSheet("A"), fictionalSheet("B")]);
    const seeded = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-SURFACES`, labels: ["Sol fictif"],
      plans: [
        { name: planA, revision: "A", pdf: pdfA, measures: {} },
        { name: planB, revision: "B", pdf: pdfB, measures: {} },
      ],
    });
    const [a, b] = seeded.plans;
    await querySql(`begin;
      update public.plan_files set file_hash = ${text(a.digest)} where id = ${text(a.fileId)};
      update public.plan_files set file_hash = ${text(b.digest)} where id = ${text(b.fileId)};
      update public.takeoff_preparations set revision = revision + 1,
        confirmed_snapshot = null, confirmed_at = null, confirmed_by = null,
        draft = jsonb_set(draft, '{plan_revision_decisions}', ${json([{
        left: { document_id: a.fileId, content_hash: a.digest },
        right: { document_id: b.fileId, content_hash: b.digest }, choice: "right",
      }])}) where project_id = ${text(seeded.projectId)};
      commit;`);
    const displacedRevision = await publishVectorSurface(owner.tenantId, a, pdfA, 7);
    await publishVectorSurface(owner.tenantId, b, pdfB, 2);
    const target = await publishVectorSurface(owner.tenantId, b, pdfB, 7);

    const review = (jobId: string) => `/dashboard/affaires/${seeded.projectId}/takeoff/${jobId}/review/targeted`;
    const open = async (jobId: string) => {
      await app.open(review(jobId));
      await waitForHydration(browser);
    };
    const planPage = screen.getByLabel("Page lue");
    const surface = screen.getByLabel("Surface du poste");
    const map = screen.getByRole("region", "Sur la feuille", { exact: true });
    const reportButton = screen.getByRole("button", "Rapport des surfaces", { exact: true });
    const report = screen.getByRole("dialog", "Rapport des surfaces", { exact: true });
    const amounts = (inReport: boolean) => ui.locator(inReport
      ? '[role="dialog"] section[aria-label^="Surface « Sol fictif »"] dl dd'
      : 'section[aria-label="Sur la feuille"] dl dd');
    const expectAreas = async (gross: string, deduction: string, net: string, inReport = false) => {
      const values = amounts(inReport);
      await expect(values.nth(0)).toHaveText(`${gross} m²`);
      await expect(values.nth(1)).toHaveText(`${deduction} m²`);
      await expect(values.nth(2)).toHaveText(`${net} m²`);
    };
    const selected = ui.locator("svg path[data-zone][data-selected]");
    async function remove(reason: string) {
      await map.getByRole("button", new RegExp(reason)).click();
      await map.getByRole("button", "Retirer la zone", { exact: true }).click();
      await screen.getByRole("dialog", "Retirer cette déduction ?", { exact: true })
        .getByRole("button", "Retirer la déduction", { exact: true }).click();
      await expect(map.getByRole("button", new RegExp(reason))).toHaveCount(0);
    }
    async function chooseB() {
      await planPage.selectOption({ value: target.pageId });
      await surface.selectOption({ value: target.itemId });
      await expect(map).toContainText("Révision B · page 7");
    }

    await open(a.jobId);
    await surface.selectOption({ value: displacedRevision.itemId });
    await expect(map).toContainText("Révision A · page 7");
    await expect(map.getByRole("button", "Déduire une zone", { exact: true })).toHaveCount(0);

    await open(b.jobId);
    await chooseB();
    await addZone(ui, "Trémie", 2.5, 2.5);
    await expectAreas("100", "4", "96");
    await addZone(ui, "Réservation", 5, 3.5);
    await expectAreas("100", "6", "94");

    await map.getByRole("button", /Réservation/).click();
    await map.getByRole("button", "Modifier la zone", { exact: true }).click();
    await map.getByLabel("Motif de la déduction").fill("Réservation technique");
    await map.getByRole("button", "Valider la déduction", { exact: true }).click();
    await expect(map.getByRole("button", /Réservation technique/)).toBeVisible();

    await open(b.jobId);
    await reportButton.click();
    await expectAreas("100", "6", "94", true);
    await expect(report.getByRole("listitem").filter({ hasText: "Trémie" })).toContainText("4 m² dans la surface · 4 m² déduits");
    await expect(report.getByRole("listitem").filter({ hasText: "Réservation technique" })).toContainText("3 m² dans la surface · 2 m² déduits");
    await expect(report).toContainText("hors pertes d’achat");
    await report.getByRole("link", "Voir « Réservation technique » sur le plan", { exact: true }).click();
    await expect(planPage).toHaveValue(target.pageId);
    await expect(surface).toHaveValue(target.itemId);
    await expect(map).toContainText("Révision B · page 7");
    await expect(selected).toBeVisible();
    const linkedReview = await browser.evaluate(() => window.location.pathname + window.location.search);
    const linkedParams = new URL(linkedReview, app.baseUrl!).searchParams;
    expect(linkedParams.get("zoneDeduite")).toBe(await selected.getAttribute("data-zone"));
    expect(linkedParams.get("surface")).toBe(target.itemId);
    await app.open(linkedReview);
    await waitForHydration(browser);
    await expect(planPage).toHaveValue(target.pageId);
    await expect(surface).toHaveValue(target.itemId);
    await expect(map).toContainText("Révision B · page 7");
    await expect(selected).toBeVisible();
    await expectAreas("100", "6", "94");
    const savedNet = await querySql(`select surface_deductions ->> 'net_m2' from public.takeoff_item_geometries where takeoff_item_id = ${text(target.itemId)};`);
    expect(savedNet.map(Number)).toEqual([94]);

    await map.getByRole("button", "Modifier la zone", { exact: true }).click();
    const draft = screen.getByTestId("deduction-draft-outline");
    const before = await draft.getAttribute("d");
    await expect(screen.getByRole("button", "Déplacer le sommet 1", { exact: true })).toBeVisible();
    const point = await browser.evaluate(() => {
      const box = document.querySelector('[aria-label="Déplacer le sommet 1"]')!.getBoundingClientRect();
      const pageWidth = document.querySelector('svg[aria-label="Géométrie mesurée"]')!.getBoundingClientRect().width;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, pageWidth };
    });
    await browser.mouse.move(point.x, point.y);
    await browser.mouse.down();
    await browser.mouse.move(point.x, point.y - (0.4 * PT_PER_M * point.pageWidth) / W);
    await browser.mouse.up();
    // If the handle never moved, this comparison and the saved net both fail.
    expect(await draft.getAttribute("d")).not.toBe(before);
    await map.getByRole("button", "Valider la déduction", { exact: true }).click();
    await expect(draft).toHaveCount(0);
    const corrected = (await amounts(false).nth(2).textContent())?.replace(/\s+/gu, " ").trim();
    expect(corrected).not.toBe("94 m²");
    await app.open(linkedReview);
    await waitForHydration(browser);
    await expect(amounts(false).nth(2)).toHaveText(corrected!);

    // Recreate the original reservation before running both removal orders from 94 m².
    await remove("Réservation technique");
    await screen.getByRole("button", "Ajuster", { exact: true }).click();
    await addZone(ui, "Réservation technique", 5, 3.5);
    await expectAreas("100", "6", "94");
    await remove("Réservation technique");
    await expectAreas("100", "4", "96");
    await remove("Trémie");
    await expectAreas("100", "0", "100");

    // Refit after coming from the report so these coordinates denote the original sheet again.
    await screen.getByRole("button", "Ajuster", { exact: true }).click();
    await addZone(ui, "Trémie", 2.5, 2.5);
    await addZone(ui, "Réservation", 5, 3.5);
    await expectAreas("100", "6", "94");
    await remove("Trémie");
    await expectAreas("100", "3", "97");
    await remove("Réservation");
    await expectAreas("100", "0", "100");

    const persisted = await querySql(`select quantity from public.takeoff_items where id = ${text(target.itemId)};`);
    expect(persisted.map(Number)).toEqual([100]);
    await recordEvidence(army, "surface-deductions", {
      fixture: "Sol 10 m × 10 m · révision B p. 7", gross: 100, deducted: 6, net: 94,
      report: [{ reason: "Trémie", inside: 4, deducted: 4 }, { reason: "Réservation technique", inside: 3, deducted: 2 }],
      corrected, persistedNet: Number(savedNet[0]), linkedReview, removeReservationThenOpening: [96, 100], removeOpeningThenReservation: [97, 100], target,
    });
  });

  test("garde le bilan à revoir du sol touché et laisse la déduction voisine modifiable", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SURFSCAL" });
    const pdf = await fictionalSheet("B", true);
    const seeded = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-SURFACES-ECHELLE`, labels: ["Sol fictif", "Sol voisin"],
      plans: [{ name: planB, revision: "B", pdf, measures: {} }],
      calibration: { planName: planB, page: 7, referenceMetres: 4, paperMillimetres: 80 },
    });
    const [plan] = seeded.plans;
    const { pageId, itemId, neighbourId } = await publishVectorSurface(owner.tenantId, plan, pdf, 7, true);
    if (!neighbourId) throw new Error("La seconde surface fictive manque sur la feuille.");
    await querySql(`update public.takeoff_items set is_verified = true, verified_at = now(), verified_by = ${text(owner.userId)}
      where id in (${text(itemId)}, ${text(neighbourId)});`);

    const review = `/dashboard/affaires/${seeded.projectId}/takeoff/${plan.jobId}/review/targeted`;
    const api = `/api/takeoff/jobs/${plan.jobId}`;
    const surface = screen.getByLabel("Surface du poste");
    const map = screen.getByRole("region", "Sur la feuille", { exact: true });
    const add = map.getByRole("button", "Déduire une zone", { exact: true });
    const edit = map.getByRole("button", "Modifier la zone", { exact: true });
    const remove = map.getByRole("button", "Retirer la zone", { exact: true });
    const warning = "Échelle à revoir · bilan antérieur";
    const readPage = async () => {
      const result = await apiRequest<{ data: TakeoffVectorReadingResponse }>(browser, "GET", `${api}/vector-pages`);
      expect(result.status).toBe(200);
      const page = result.body.data.pages.find(entry => entry.id === pageId);
      if (!page) throw new Error("La feuille contrôlée manque dans la lecture persistée.");
      return page;
    };
    const savedSurface = (page: Awaited<ReturnType<typeof readPage>>, id: string): SurfaceDeductionReport => {
      const saved = page.items.find(item => item.takeoff_item_id === id)?.surface_deductions;
      if (!saved) throw new Error("Le bilan de déduction manque dans la lecture persistée.");
      return saved;
    };

    await app.open(review);
    await waitForHydration(browser);
    await surface.selectOption({ value: itemId });
    await addZone(ui, "Trémie du sol contrôlé", 2.5, 2.5);
    await surface.selectOption({ value: neighbourId });
    await addZone(ui, "Réservation du sol voisin", 15, 2.5);
    const before = await readPage();
    const historical = savedSurface(before, itemId);
    expect(historical).toMatchObject({ gross_m2: 100, deducted_m2: 4, net_m2: 96 });
    expect(savedSurface(before, neighbourId)).toMatchObject({ gross_m2: 25, deducted_m2: 2, net_m2: 23 });

    const control = screen.getByRole("region", "Contrôle de la calibration", { exact: true });
    await control.getByRole("button", "Vérifier une seconde cote", { exact: true }).click();
    const points = [
      { x: 0.75, y: 0.75, label: "Premier coin de la zone d’échelle" },
      { x: 11.5, y: 6.5, label: "Coin opposé de la zone d’échelle" },
      { x: 2, y: 5.5, label: "Début de la première cote" }, { x: 6, y: 5.5, label: "Fin de la première cote" },
      { x: 2, y: 6, label: "Début de la seconde cote" }, { x: 6, y: 6, label: "Fin de la seconde cote" },
    ];
    for (const point of points) {
      await expect(control.getByText(point.label, { exact: true })).toBeVisible();
      await browser.evaluate(({ x, y, pageWidth, pointsPerMetre }) => {
        const frame = document.querySelector<HTMLElement>('[aria-label="Pointage de la cote sur le plan"]');
        const svg = frame?.querySelector("svg");
        if (!frame || !svg) throw new Error("Le plan à calibrer manque.");
        const rect = svg.getBoundingClientRect();
        const scale = pointsPerMetre * rect.width / pageWidth;
        const coord = { clientX: rect.left + x * scale, clientY: rect.top + y * scale, button: 0, bubbles: true };
        frame.dispatchEvent(new PointerEvent("pointerdown", coord));
        frame.dispatchEvent(new PointerEvent("pointerup", coord));
        return null;
      }, { ...point, pageWidth: W, pointsPerMetre: PT_PER_M });
    }
    await control.getByLabel("Longueur attendue de la seconde cote").fill("3,700");
    await control.getByRole("button", "Enregistrer le contrôle", { exact: true }).click();
    await expect(control.getByText("Cote de contrôle enregistrée.", { exact: true })).toBeVisible();
    await expect(control.getByText("Hors tolérance", { exact: true })).toBeVisible();
    await expect(map.getByText(warning, { exact: true })).toHaveCount(0);

    const verifyAffected = async () => {
      await surface.selectOption({ value: itemId });
      await expect(map.getByText(warning, { exact: true })).toBeVisible();
      await expect(ui.locator('section[aria-label="Sur la feuille"] dl dd').nth(2)).toHaveText("96 m²");
      await map.getByRole("button", /Trémie du sol contrôlé/).click();
      await expect(add).toHaveCount(0);
      await expect(edit).toHaveCount(0);
      await expect(remove).toHaveCount(0);
    };
    await verifyAffected();
    const zone = historical.zones[0];
    const refused = await apiRequest<{ error: { message: string } }>(browser, "POST", `${api}/surface-deductions`, {
      action: "save", page_id: pageId, item_id: itemId, revision: historical.revision, intent: randomUUID(),
      zone: { id: zone.id, reason: "Motif refusé", outline: zone.outline },
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe("L’échelle de cette surface est à revoir.");

    await app.open(review);
    await waitForHydration(browser);
    await verifyAffected();
    await screen.getByRole("button", "Rapport des surfaces", { exact: true }).click();
    const report = screen.getByRole("dialog", "Rapport des surfaces", { exact: true });
    await expect(report.getByRole("region", /^Surface « Sol fictif »/)).toContainText(warning);
    await expect(report.getByRole("region", /^Surface « Sol voisin »/).getByText(warning, { exact: true })).toHaveCount(0);
    await report.getByRole("link", "Voir « Réservation du sol voisin » sur le plan", { exact: true }).click();
    await expect(surface).toHaveValue(neighbourId);
    await expect(edit).toBeEnabled();
    await edit.click();
    await map.getByLabel("Motif de la déduction").fill("Réservation voisine vérifiée");
    await map.getByRole("button", "Valider la déduction", { exact: true }).click();
    await expect(map.getByRole("button", /Réservation voisine vérifiée/)).toBeVisible();
    const after = await readPage();
    expect(savedSurface(after, itemId)).toEqual(historical);
    const neighbour = savedSurface(after, neighbourId);
    expect(neighbour).toMatchObject({ gross_m2: 25, deducted_m2: 2, net_m2: 23, revision: 2,
      zones: [expect.objectContaining({ reason: "Réservation voisine vérifiée" })] });
    const reviewed = await querySql(`select is_verified, rule_results @> '[{"code":"SCALE_DIMENSION_MISMATCH","status":"fail"}]'
      from public.takeoff_items where id in (${text(itemId)}, ${text(neighbourId)}) order by id = ${text(neighbourId)};`);
    expect(reviewed).toEqual(["f|t", "t|f"]);
    await recordEvidence(army, "surface-deduction-calibration", {
      page: 7, revision: "B", pageId, check: after.reading.scale.calibration?.checks?.[0] ?? null,
      affected: { itemId, historicalNet: historical.net_m2, reportStatus: warning, writeStatus: refused.status, verified: false },
      neighbour: { itemId: neighbourId, net: neighbour.net_m2, reason: neighbour.zones[0].reason, verified: true },
    });
  });
});
