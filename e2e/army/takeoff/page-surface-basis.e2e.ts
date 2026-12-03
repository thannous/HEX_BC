import { randomUUID } from "node:crypto";

import type { PageSurfaceBasis } from "@/lib/takeoff/page-surface-basis";
import type { CalibrationCheck, CalibrationCheckInput } from "@/lib/takeoff/vectors/calibration-check";
import { ruleInputsFromVector } from "@/lib/takeoff/rules/inputs";
import type { TakeoffJobDetailResponse } from "@/lib/takeoff/types";
import type { TakeoffSendPreviewResponse, TakeoffSendResponse } from "@/lib/takeoff/send-contracts";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

import { apiRequest, recordEvidence } from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest as test } from "./native-ui";
import { fictionalSendPlanPdf, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";

const sheet = "Surfaces-fictives.pdf";
const floors = [
  { title: "Chape atelier", room: "Atelier", page: 2, measured: 49.6, printed: 50 },
  { title: "Chape réserve", room: "Réserve", page: 2, measured: 49.6, printed: 51 },
  { title: "Carrelage accueil", room: "Accueil SHAB", page: 2, measured: 15, printed: 16 },
  { title: "Parquet bureau", room: "Bureau", page: 7, measured: 18, printed: 19 },
  { title: "Plancher chauffant hall", room: "Hall", page: 7, measured: 18, printed: 19 },
];
const reading: VectorPageRecord = {
  schema_version: 1, reading_version: 1, mode: "colours", size_pt: [595, 842], rotate: 0,
  location: { level: null, zone: null, source: null },
  scale: { status: "verified", denominator: 50, reason: null, cartouche: null,
    format: { cartouche: null, page_mm: [210, 297], matches: true }, cotes: [], calibration: null },
  legend: [], detection: null, groups: [], groups_total: 0, labels: null, surfaces: [],
};
const calibrationLine: CalibrationCheckInput["calibration_line"] = [{ x: 10, y: 10 }, { x: 110, y: 10 }];
const calibrated: VectorPageRecord = { ...reading, scale: { ...reading.scale, status: "calibrated",
  calibration: { denominator: 50, source: "Cote fictive", reference_span_pt: 100, reference_line: calibrationLine, multiple_scales: false } } };
const inputsFor = (line: { measured: number; room: string; printed: number }) => ruleInputsFromVector({
  kind: "surface", network: null, material: null, dn: null, quantity: line.measured, room: line.room, printed_m2: line.printed,
});
const sqlText = (value: string) => `'${value.replaceAll("'", "''")}'`;
const sqlJson = (value: unknown) => `${sqlText(JSON.stringify(value))}::jsonb`;
type Item = TakeoffJobDetailResponse["items"]["data"][number];
const area = (item: Item) => item.rule_results?.find(rule => rule.rule === "area_printed");
type Saved = { data: { page_basis: PageSurfaceBasis; reopened: number } };

describe("TI-705 · Bases de surfaces par page", () => {
  test("déclare la source par feuille, rouvre une acceptation et requiert la surface équipée justifiée", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
  }, async ({ ui: { app, army, browser, screen } }) => {
    await app.open("/dashboard");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "TI705" });
    const fixture = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-TI705`, labels: floors.map(line => line.title), unit: "m2",
      plans: [{ name: sheet, revision: "A", pdf: await fictionalSendPlanPdf("Surfaces"),
        measures: Object.fromEntries(floors.map(line => [line.title, { quantity: line.measured, page: line.page }])) }],
    });
    const { jobId, fileId } = fixture.plans[0];
    const pageIds = { 2: randomUUID(), 7: randomUUID() };
    await querySql(`begin;
      ${Object.entries(pageIds).map(([number, id]) => `
        insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version)
          select '${id}', tenant_id, job_id, id, '${fileId}', ${sqlText(sheet)}, ${Number(number)}, ${sqlJson(reading)}, 1
          from public.takeoff_results where job_id = '${jobId}';`).join("\n")}
      ${floors.slice(0, -1).map(line => `
        update public.takeoff_items set metadata = metadata || jsonb_build_object('rule_inputs', ${sqlJson(inputsFor(line))})
          where job_id = '${jobId}' and designation = ${sqlText(line.title)};`).join("\n")}
      insert into public.takeoff_item_geometries(takeoff_item_id, tenant_id, job_id, vector_page_id, geometry, schema_version)
        select id, tenant_id, job_id, '${pageIds[2]}', ${sqlJson({ schema_version: 1, kind: "surface", network: null, material: null, dn: null,
          zone: null, level: null, groups: [], segments_m: [], polygon_m: [0, 0, 8, 0, 8, 6.2, 0, 6.2],
          length_m: null, area_m2: 49.6, transform: null })}, 1
        from public.takeoff_items where job_id = '${jobId}' and designation = 'Chape atelier';
      update public.takeoff_items set source_page = 7, source_file_name = 'Repere-corrige.pdf'
        where job_id = '${jobId}' and designation = 'Chape atelier';
      commit;`);
    const jobPath = `/api/takeoff/jobs/${jobId}`;
    const pagePath = `${jobPath}/vector-pages/${pageIds[2]}/surface-basis`;
    const recomputed = await apiRequest<{ data: { pending: boolean } }>(browser, "POST", `${jobPath}/rules/recompute`);
    expect([recomputed.status, recomputed.body.data.pending]).toEqual([200, false]);
    async function readItem(title: string) {
      const response = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", jobPath);
      expect(response.status).toBe(200);
      const item = response.body.data.items.data.find(row => row.designation === title);
      if (!item) throw new Error(`Ligne fictive introuvable : ${title}`);
      return item;
    }

    await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff/${jobId}/review/targeted`);
    const declarations = screen.getByRole("region", "Bases des surfaces par page", { exact: true });
    await expect(declarations.getByText(/Quelle est la base des surfaces imprimées/)).toHaveCount(2);
    await expect(declarations.getByText("2 lignes attendent la déclaration.", { exact: true })).toHaveCount(1);
    await expect(declarations.getByText(`${sheet} · indice A · p. 2`, { exact: true })).toHaveCount(1);
    await expect(declarations.getByText(/Repere-corrige/)).toHaveCount(0);
    const list = screen.getByRole("listbox", "Lignes à trancher", { exact: true });
    await expect(list.getByRole("option", /^Chape atelier/)).toHaveCount(0);
    await declarations.getByRole("button", /^Déclarer la base.*p\. 2$/).click();
    const dialog = screen.getByRole("dialog", "Base des surfaces imprimées", { exact: true });
    const save = dialog.getByRole("button", "Enregistrer la déclaration", { exact: true });
    async function declare(basis: string, reference: string) {
      await dialog.getByLabel("Base des surfaces", { exact: true }).selectOption({ value: basis });
      if (basis !== "remove") {
        await dialog.getByLabel("Source", { exact: true }).selectOption({ value: "area_schedule" });
        await dialog.getByLabel("Référence de la source", { exact: true }).fill(reference);
      }
      const recorded = browser.waitForResponse(`**${pagePath}`);
      await save.click();
      const response = await recorded;
      expect(response.status).toBe(200);
      await expect(dialog).toHaveCount(0);
      return (await response.json<Saved>()).data;
    }
    const saved = await declare("net_floor", "Tableau A, rangée sol net");
    expect(saved.page_basis.declaration).toEqual({ basis: "net_floor", source: "area_schedule", reference: "Tableau A, rangée sol net" });
    await expect(declarations.getByText(/Quelle est la base des surfaces imprimées/)).toHaveCount(1);
    const atelier = await readItem("Chape atelier");
    expect([atelier.quantity, area(atelier)?.status, area(atelier)?.details?.measured_m2]).toEqual([50, "pass", 49.6]);
    const reserve = await readItem("Chape réserve");
    expect([reserve.quantity, area(reserve)?.details?.measured_m2, area(reserve)?.details?.cause]).toEqual([51, 49.6, "quantity_gap"]);
    expect(area(await readItem("Carrelage accueil"))?.details?.printed_basis).toBe("shab");
    expect(area(await readItem("Parquet bureau"))?.code).toBe("AREA_PRINTED_BASIS_TO_DECLARE");

    const decision = screen.getByRole("region", "Décision sur la ligne", { exact: true });
    await list.getByRole("option", /^Chape réserve/).click();
    await browser.keyboard.press("F2");
    await decision.getByLabel("Quantité", { exact: true }).fill("49,6");
    const correctedRequest = browser.waitForResponse(`**${jobPath}/items`);
    await browser.keyboard.press("Enter");
    const corrected = await correctedRequest;
    expect(corrected.status).toBe(200);
    expect((await corrected.json<{ data: { results: Array<{ success: boolean }> } }>()).data.results[0].success).toBe(true);
    expect((await apiRequest(browser, "POST", `${jobPath}/rules/recompute`)).status).toBe(200);
    await browser.reload();
    expect((await readItem("Chape réserve")).quantity).toBe(49.6);
    await list.getByRole("option", /^Chape réserve/).click();
    await browser.keyboard.press("v");
    const acceptance = screen.getByRole("dialog", "Justifier l’acceptation", { exact: true });
    await acceptance.getByLabel("Motif de surface", { exact: true }).selectOption({ value: "measured_outline_retained" });
    await acceptance.getByLabel("Note", { exact: true }).fill("Écart du dessin expliqué par le décroché fictif.");
    const acceptedRequest = browser.waitForResponse(`**${jobPath}/items`);
    await acceptance.getByRole("button", "Confirmer l’acceptation", { exact: true }).click();
    expect((await acceptedRequest).status).toBe(200);
    await expect(list.getByRole("option", /^Chape réserve/)).toHaveCount(0);
    await browser.reload();
    const acceptedOutline = await readItem("Chape réserve");
    expect([acceptedOutline.is_verified, acceptedOutline.quantity, acceptedOutline.verification_justification?.area_printed?.reason_code])
      .toEqual([true, 49.6, "measured_outline_retained"]);
    await declarations.getByRole("button", /^Modifier la déclaration.*p\. 2$/).click();
    const revised = await declare("shab", "Tableau B, rangée habitable");
    expect(revised.reopened).toBe(1);
    const stale = await apiRequest(browser, "POST", pagePath, { expected_revision: saved.page_basis.revision,
      declaration: { basis: "other", source: "legend", reference: "Ancienne décision fictive" } });
    expect(stale.status).toBe(409);
    await browser.reload();
    await expect(declarations).toContainText("SHAB · Tableau des surfaces · Tableau B, rangée habitable");
    const reopened = await readItem("Chape réserve");
    expect([reopened.is_verified, reopened.quantity, area(reopened)?.details?.cause]).toEqual([false, 49.6, "basis_mismatch"]);
    expect((await readItem("Chape atelier")).quantity).toBe(49.6);
    await declarations.getByRole("button", /^Modifier la déclaration.*p\. 2$/).click();
    await declare("net_floor", "Tableau A, rangée sol net");
    await declarations.getByRole("button", /^Modifier la déclaration.*p\. 2$/).click();
    await declare("remove", "");
    const withdrawn = await readItem("Chape atelier");
    expect([withdrawn.quantity, area(withdrawn)?.code]).toEqual([49.6, "AREA_PRINTED_BASIS_TO_DECLARE"]);

    await list.getByRole("option", /^Plancher chauffant hall/).click();
    await expect(decision.getByRole("button", /^Accepter/)).toBeDisabled();
    await browser.keyboard.press("F2");
    await decision.getByLabel("Surface réellement équipée", { exact: true }).fill("11");
    await browser.keyboard.press("Enter");
    const entry = screen.getByRole("dialog", "Justifier la quantité saisie", { exact: true });
    await entry.getByLabel("Justification", { exact: true }).selectOption({ value: "other_drawing" });
    const saveQuantity = entry.getByRole("button", "Enregistrer la quantité", { exact: true });
    await expect(saveQuantity).toBeDisabled();
    await entry.getByLabel("Ce qui fonde la quantité", { exact: true }).fill("Calepinage fictif PC-02, zone du hall.");
    const enteredRequest = browser.waitForResponse(`**${jobPath}/items`);
    await saveQuantity.click();
    expect((await enteredRequest).status).toBe(200);
    await expect(list.getByRole("option", /^Plancher chauffant hall/)).toHaveCount(0);
    const equipped = await readItem("Plancher chauffant hall");
    expect([equipped.quantity, equipped.quantity_entry_note, area(equipped)?.code]).toEqual([11, "Calepinage fictif PC-02, zone du hall.", "AREA_EQUIPPED_ENTERED"]);
    await recordEvidence(army, "TI-705-surface-bases", { initialQuantity: atelier.quantity, originalMeasure: 49.6,
      reopened: revised.reopened, obsoleteRevisionStatus: stale.status, heatingQuantity: equipped.quantity,
      restoredOnWithdrawal: withdrawn.quantity, acceptedCorrectedOutline: acceptedOutline.quantity });
  });

  test("retire la protection D17 quand une seconde cote contredit la calibration, puis rouvre l’acceptation à sa correction", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
  }, async ({ ui: { app, army, browser } }) => {
    await app.open("/dashboard");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "TI705CAL" });
    const title = "Chape étalon";
    const fixture = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-TI705CAL`, labels: [title], unit: "m2", pages: [2],
      calibration: { planName: sheet, page: 2, referenceMetres: 1.764, paperMillimetres: 35.278 },
      plans: [{ name: sheet, revision: "B", pdf: await fictionalSendPlanPdf("Cote de contrôle"),
        measures: { [title]: { quantity: 49.6, page: 2 } } }],
    });
    const { jobId, fileId, digest } = fixture.plans[0];
    const pageId = randomUUID();
    await querySql(`begin;
      insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version)
        select '${pageId}', tenant_id, job_id, id, '${fileId}', ${sqlText(sheet)}, 2, ${sqlJson(calibrated)}, 1
        from public.takeoff_results where job_id = '${jobId}';
      update public.takeoff_items set metadata = metadata || jsonb_build_object('rule_inputs', ${sqlJson(inputsFor({
        room: "Atelier sol net", measured: 49.6, printed: 50,
      }))}) where job_id = '${jobId}';
      commit;`);
    const jobPath = `/api/takeoff/jobs/${jobId}`;
    const readItem = async () => {
      const read = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", jobPath);
      expect(read.status).toBe(200);
      return read.body.data.items.data[0];
    };
    const recomputed = await apiRequest<{ data: { pending: boolean } }>(browser, "POST", `${jobPath}/rules/recompute`);
    expect([recomputed.status, recomputed.body.data.pending]).toEqual([200, false]);
    expect((await readItem()).quantity).toBe(50);

    const check = (expected: string, replaces_check_id?: string) => apiRequest<{ data: { check: CalibrationCheck; reopened: number } }>(
      browser, "POST", `${jobPath}/vector-pages/${pageId}/calibration-check`, {
        source_sha256: digest, calibration_line: calibrationLine, check_line: [{ x: 10, y: 30 }, { x: 110, y: 30 }],
        zone: null, expected, unit: "m", ...(replaces_check_id ? { replaces_check_id } : {}),
      });
    const contradicted = await check("3.500");
    expect(contradicted.status).toBe(200);
    expect(contradicted.body.data.check.comparison.consistent).toBe(false);
    const unprotected = await readItem();
    expect([unprotected.quantity, area(unprotected)?.details?.comparable]).toEqual([49.6, false]);
    const acceptWithoutMaximum = await apiRequest<{ data: { results: Array<{ success: boolean }> } }>(browser, "PATCH", `${jobPath}/items`,
      { items: [{ item_id: unprotected.id, updated_at: unprotected.updated_at, fields: {
        is_verified: true, verification_justification: {
          scale_dimension: { reason_code: "quantity_from_dimensions", note: "Contour confirmé à partir de la cote fictive." },
          area_printed: { reason_code: "deviation_explained", retained_basis: "net_floor", note: "Le contrôle suspend la comparaison de surfaces." },
        },
      } }] });
    expect(acceptWithoutMaximum.status).toBe(200);
    expect(acceptWithoutMaximum.body.data.results[0].success).toBe(true);
    const recalibrated = await check("1.764", contradicted.body.data.check.id);
    expect(recalibrated.status).toBe(200);
    expect([recalibrated.body.data.check.comparison.consistent, recalibrated.body.data.reopened]).toEqual([true, 1]);
    const protectedAgain = await readItem();
    expect([protectedAgain.quantity, protectedAgain.is_verified]).toEqual([50, false]);
    await recordEvidence(army, "TI-705-calibration-surfaces", {
      restoredOnContradiction: unprotected.quantity, recalibratedQuantity: protectedAgain.quantity, reopened: recalibrated.body.data.reopened,
    });
  });

  for (const change of ["déclaration", "calibration"] as const) {
    test(`recalcule et rouvre une contribution DPGF d’une autre feuille après un changement de ${change}`, {
      session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
    }, async ({ ui: { app, army, browser } }) => {
      await app.open("/dashboard");
      const byDeclaration = change === "déclaration";
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: byDeclaration ? "T705DECL" : "T705COTE" });
      const title = "Chape groupée";
      const peerFile = "Autre-feuille-fictive.pdf";
      const fixture = await seedItemSendAffaire(owner, {
        name: `${army.runPrefix}-TI705GROUPE`, labels: [title], unit: "m2", pages: [2],
        dpgfLabels: [title], referenceQuantities: { [title]: 100 },
        calibration: { planName: sheet, page: 2, referenceMetres: 1.764, paperMillimetres: 35.278 },
        plans: [{ name: sheet, revision: "A", pdf: await fictionalSendPlanPdf("Contribution DPGF"),
          measures: { [title]: { quantity: 49.4, page: 2 } } }],
      });
      const { jobId, fileId, digest } = fixture.plans[0];
      const { version, line: target } = await seedRetainDestination(fixture.projectId, fixture.items[title],
        owner.tenantId, owner.userId, 100, { label: title, unit: "m2" });
      const [pageId, peerJob, peerResult, peerPage, revision] = Array.from({ length: 5 }, () => randomUUID());
      const declaration = { basis: "net_floor", source: "legend", reference: "Légende fictive, sol net" };
      await querySql(`begin;
        select set_config('miaouffrage.estimate_v3_writer','${version}',true);
        update public.estimate_items set source_metadata = source_metadata || '{"dpgf_source_unit":"m2"}'::jsonb
          where id = '${target}';
        select public.estimate_v3_complete_entry_for_writer('${version}',array['${target}'::uuid]);
        -- Separate readings: a calibration seals one page. The second fixture is a historical job on the same draft.
        set local session_replication_role = replica;
        update public.takeoff_jobs set estimate_version_id = '${version}' where id = '${jobId}';
        insert into public.takeoff_jobs(id, tenant_id, project_id, plan_set_id, estimate_version_id, level, status, created_by, source_file_name)
          values ('${peerJob}', '${owner.tenantId}', '${fixture.projectId}', '${fixture.planSetId}', '${version}', 'C', 'completed',
            '${owner.userId}', ${sqlText(peerFile)});
        set local session_replication_role = origin;
        insert into public.takeoff_results(id, tenant_id, job_id) values ('${peerResult}', '${owner.tenantId}', '${peerJob}');
        insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version, surface_basis)
          select '${pageId}', tenant_id, job_id, id, '${fileId}', ${sqlText(sheet)}, 2, ${sqlJson(calibrated)}, 1,
            ${byDeclaration ? "null" : sqlJson({ revision, declaration })}
          from public.takeoff_results where job_id = '${jobId}';
        insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_file_name, source_page, reading, schema_version)
          values ('${peerPage}', '${owner.tenantId}', '${peerJob}', '${peerResult}', ${sqlText(peerFile)}, 7, ${sqlJson(reading)}, 1);
        update public.takeoff_items set metadata = metadata || jsonb_build_object('rule_inputs', ${sqlJson(inputsFor({
          room: "Atelier", measured: 49.4, printed: 50,
        }))}) where job_id = '${jobId}';
        insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, unit, quantity, source_file_name, source_page, evidence, confidence, metadata)
          values ('${randomUUID()}', '${owner.tenantId}', '${peerJob}', '${peerResult}', ${sqlText(title)}, 'm2', 50.6,
            ${sqlText(peerFile)}, 7, 'Contour de la seconde feuille fictive', 0.99,
            jsonb_build_object('rule_inputs', ${sqlJson(inputsFor({ room: "Réserve sol net", measured: 50.6, printed: 50 }))}));
        commit;`);
      const jobPath = `/api/takeoff/jobs/${jobId}`;
      const peerPath = `/api/takeoff/jobs/${peerJob}`;
      const readPeer = async () => {
        const read = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", peerPath);
        expect(read.status).toBe(200);
        return read.body.data.items.data[0];
      };
      expect(await apiRequest(browser, "POST", `${jobPath}/rules/recompute`)).toMatchObject({ status: 200, body: { data: { pending: false } } });
      const before = await readPeer();
      expect(area(before)?.status).toBe(byDeclaration ? "pass" : "fail");
      const accepted = await apiRequest(browser, "PATCH", `${peerPath}/items`, {
        items: [{ item_id: before.id, updated_at: before.updated_at, fields: {
          is_verified: true,
          ...(!byDeclaration && { verification_justification: {
            area_printed: { reason_code: "deviation_explained", retained_basis: "net_floor", note: "Écart cumulé expliqué par le plan fictif." },
          } }),
        } }],
      });
      expect(accepted).toMatchObject({ status: 200, body: { data: { results: [{ success: true }] } } });
      expect((await readPeer()).is_verified).toBe(true);

      const changed = byDeclaration
        ? await apiRequest<{ data: { reopened: number } }>(browser, "POST", `${jobPath}/vector-pages/${pageId}/surface-basis`,
          { expected_revision: null, declaration })
        : await apiRequest<{ data: { reopened: number } }>(browser, "POST", `${jobPath}/vector-pages/${pageId}/calibration-check`, {
          source_sha256: digest, calibration_line: calibrationLine, check_line: [{ x: 10, y: 30 }, { x: 110, y: 30 }],
          zone: null, expected: "3.500", unit: "m",
        });
      expect(changed.status).toBe(200);
      const after = await readPeer();
      expect([area(after)?.status, after.is_verified, changed.body.data.reopened]).toEqual([byDeclaration ? "fail" : "pass", false, 1]);
      await recordEvidence(army, `TI-705-groupe-DPGF-${byDeclaration ? "declaration" : "calibration"}`,
        { before: area(before)?.status, after: area(after)?.status, reopened: changed.body.data.reopened, quantity: after.quantity });
    });
  }

  test("borne les feuilles au métré actif et reporte au devis les bases comparables et la saisie équipée", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
  }, async ({ ui: { app, army, browser } }) => {
    await app.open("/dashboard");
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "T705SEND" });
    const otherTenant = randomUUID();
    const makeScope = (tenantId: string) => ({ tenantId, project: randomUUID(), set: randomUUID(),
      job: randomUUID(), result: randomUUID(), page: randomUUID() });
    const own = makeScope(owner.tenantId);
    const otherProject = makeScope(owner.tenantId);
    const other = makeScope(otherTenant);
    const conflictPage = randomUUID();
    const countPage = randomUUID();
    const heat = randomUUID();
    const correction = randomUUID();
    const beforeDeclaration = randomUUID();
    const floorsToSend = [
      { id: randomUUID(), title: "Chape étalon", room: "Atelier sol net", page: 2, quantity: 49.6 },
      { id: randomUUID(), title: "Carrelage sans échelle", room: "Local sol net", page: 7, quantity: 50 },
      { id: correction, title: "Parquet corrigé en unités", room: "Réserve", page: 3, quantity: 49.6 },
      { id: beforeDeclaration, title: "Carrelage corrigé avant déclaration", room: "Accueil", page: 3, quantity: 49.6 },
    ];
    await querySql(`begin;
      insert into public.tenants(id, name, slug) values ('${otherTenant}', 'Tenant fictif secondaire', 'ti705-${otherTenant}');
      insert into public.tenant_memberships(tenant_id, user_id, role, is_default)
        values ('${otherTenant}', '${owner.userId}', 'admin', false);
      ${[own, otherProject, other].map(scope => `
        insert into public.estimate_projects(id, tenant_id, user_id, name) values
          ('${scope.project}', '${scope.tenantId}', '${owner.userId}', 'Affaire fictive ${scope.project}');
        insert into public.plan_sets(id, tenant_id, project_id, name)
          values ('${scope.set}', '${scope.tenantId}', '${scope.project}', 'Plan surfaces');
        -- Historical rows predate the job admission contract. Only fixture insertion bypasses it.
        set local session_replication_role = replica;
        insert into public.takeoff_jobs(id, tenant_id, project_id, plan_set_id, level, status, created_by, source_file_name)
          values ('${scope.job}', '${scope.tenantId}', '${scope.project}', '${scope.set}', 'C', 'completed', '${owner.userId}', ${sqlText(sheet)});
        set local session_replication_role = origin;
        insert into public.takeoff_results(id, tenant_id, job_id) values ('${scope.result}', '${scope.tenantId}', '${scope.job}');
        insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_file_name, source_page, reading, schema_version)
          values ('${scope.page}', '${scope.tenantId}', '${scope.job}', '${scope.result}', ${sqlText(sheet)}, 2, ${sqlJson(reading)}, 1);
      `).join("\n")}
      insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_file_name, source_page, reading, schema_version)
        values ('${conflictPage}', '${own.tenantId}', '${own.job}', '${own.result}', ${sqlText(sheet)}, 7,
          ${sqlJson({ ...reading, scale: { ...reading.scale, status: "unverified", reason: "dimension_mismatch" } })}, 1),
          ('${countPage}', '${own.tenantId}', '${own.job}', '${own.result}', ${sqlText(sheet)}, 3, ${sqlJson(reading)}, 1);
      insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, unit, quantity, source_file_name, source_page, evidence, confidence)
        values ('${heat}', '${own.tenantId}', '${own.job}', '${own.result}', 'Plancher chauffant sans entrée historique',
          'm2', 18, ${sqlText(sheet)}, 7, 'Surface du local sur le plan fictif', 0.99);
      ${floorsToSend.map(line => `
        insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, unit, quantity, source_file_name, source_page, evidence, confidence, metadata)
          values ('${line.id}', '${own.tenantId}', '${own.job}', '${own.result}', ${sqlText(line.title)}, 'm2', ${line.quantity},
            ${sqlText(sheet)}, ${line.page}, 'Contour du plan fictif', 0.99,
            jsonb_build_object('rule_inputs', ${sqlJson(inputsFor({ ...line, measured: 49.6, printed: 50 }))}));
      `).join("\n")}
      commit;`);
    const path = `/api/takeoff/jobs/${own.job}`;
    const destination = { kind: "first_draft" as const };
    const preview = () => apiRequest<{ data: TakeoffSendPreviewResponse }>(browser, "POST", `${path}/send-to-estimate/preview`, { destination });
    const send = (fingerprint: string, extra?: Record<string, unknown>) => apiRequest<{ data: TakeoffSendResponse }>(browser, "POST",
      `${path}/send-to-estimate`, { request_id: randomUUID(), fingerprint, destination, section: { kind: "new" }, ...extra });
    const saveBasis = (job: string, pageId: string) => apiRequest(browser, "POST", `/api/takeoff/jobs/${job}/vector-pages/${pageId}/surface-basis`,
      { expected_revision: null, declaration: { basis: "net_floor", source: "legend", reference: "Légende fictive, ligne sol net" } });

    // The operator owns both tenants. The active tenant and the job owning the page still bind the operation.
    expect((await saveBasis(own.job, otherProject.page)).status).toBe(404);
    expect((await saveBasis(other.job, other.page)).status).toBe(404);
    expect(await querySql(`select count(*) from public.takeoff_vector_pages where id in ('${otherProject.page}','${other.page}')
      and surface_basis is not null;`)).toEqual(["0"]);
    const blocked = await preview();
    expect(blocked.status).toBe(200);
    expect(blocked.body.data.outcome_pending).toBe("blocked");
    expect(blocked.body.data.controls.blocked_items).toEqual(expect.arrayContaining([expect.objectContaining({ item_id: heat,
      rule_failures: expect.arrayContaining([expect.objectContaining({ code: "AREA_EQUIPPED_TO_ENTER" })]) })]));
    const item = async (id: string) => {
      const read = await apiRequest<{ data: TakeoffJobDetailResponse }>(browser, "GET", path);
      expect(read.status).toBe(200);
      const row = read.body.data.items.data.find(line => line.id === id);
      if (!row) throw new Error("Une ligne du métré fictif manque.");
      return row;
    };
    const patch = async (id: string, fields: Record<string, unknown>) => {
      const changed = await apiRequest<{ data: { results: Array<{ success: boolean }> } }>(browser, "PATCH", `${path}/items`,
        { items: [{ item_id: id, updated_at: (await item(id)).updated_at, fields }] });
      expect(changed.status).toBe(200);
      return changed.body.data.results[0].success;
    };
    expect(await patch(heat, { is_verified: true })).toBe(false);
    expect(await patch(beforeDeclaration, { unit: "u", quantity: 49.6 })).toBe(true);
    expect((await saveBasis(own.job, countPage)).status).toBe(200);
    expect((await item(correction)).quantity).toBe(50);
    expect(await patch(correction, { unit: "u", quantity: 50 })).toBe(true);
    for (const [id, quantity] of [[correction, 50], [beforeDeclaration, 49.6]] as const) {
      const row = await item(id);
      expect([row.unit, row.quantity, area(row), row.metadata?.page_surface_measure]).toEqual(["u", quantity, undefined, undefined]);
    }

    const onlyHeating = await preview();
    expect(onlyHeating.status).toBe(200);
    expect(onlyHeating.body.data.controls.blocked_items.map(line => line.item_id)).toEqual([heat]);
    const refused = await send(onlyHeating.body.data.fingerprint, { override: true,
      forced_justifications: ["Hypothèse chiffrée sur le plan fictif."],
      forced_items: [{ item_id: heat, reason_code: "priced_hypothesis", justification_index: 0 }] });
    expect(refused.status).toBe(422);
    expect(await querySql(`select count(*) from public.takeoff_send_receipts where job_id = '${own.job}';`)).toEqual(["0"]);
    expect(await patch(heat, { quantity: 11, quantity_entry: { category: "other_drawing", note: "Calepinage fictif PC-02, zone du hall." } })).toBe(true);

    // Historically saved vector amounts were written before destination comparability was considered.
    await querySql(`update public.takeoff_items set metadata = metadata - 'page_surface_measure',
      quantity = case when source_page = 2 then 49.6 else 50 end
      where id in ('${floorsToSend[0].id}', '${floorsToSend[1].id}');`);
    const ready = await preview();
    expect(ready.status).toBe(200);
    expect(ready.body.data.estimate_lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "Chape étalon", quantity: 50 }),
      expect.objectContaining({ title: "Carrelage sans échelle", quantity: 49.6 }),
      expect.objectContaining({ title: "Plancher chauffant sans entrée historique", quantity: 11 }),
    ]));
    const sent = await send(ready.body.data.fingerprint);
    expect(sent.status).toBe(200);
    const persisted = await querySql(`select title || '|' || quantity::text from public.estimate_items
      where source_job_id = '${own.job}' and item_type = 'line' order by title;`);
    expect(persisted.map(line => line.replace(/\.0+$/, "").replace(/(\.\d*?[1-9])0+$/, "$1"))).toEqual(expect.arrayContaining([
      "Chape étalon|50", "Carrelage sans échelle|49.6", "Plancher chauffant sans entrée historique|11",
    ]));
    const { version_id: versionId, lines_created: created } = sent.body.data;
    expect(created).toHaveLength(5);
    await app.open(`/dashboard/estimates/${versionId}/edit?focusItemId=${created[0]}`);
    await expect(browser.locator(`[data-estimate-item-id="${created[0]}"]`)).toBeVisible({ timeout: 30_000 });
    await recordEvidence(army, "TI-705-envoi-surfaces", { blockedStatus: refused.status, sentStatus: sent.status, persisted });
  });
});
