import { expect } from "e2e";

import { apiRequest, armyTest, ownEstimate, recordEvidence } from "../critical/fixtures";
import { querySql } from "./calculation-gate-support";
import { signUpDedicatedOwner } from "./dedicated-owner";
import {
  fillProjectStep, nextStep, openWizard, ownedProjectIdsNamed, readPricingStep, sentExpectation, sentVersion, submitWizard,
} from "./engine-v3-creators-support";
import { assertOwnedLocalBackend, inputValue, openSettings, type Envelope, type Ui } from "./engine-v3-editor-support";
import { setTenantCalcPolicy, type V3Owner } from "./engine-v3-persistence-support";

// The wizard and estimate API create with engine 3, using the company's
// coefficients or the documented defaults. A stale client or settings write
// cannot re-enable the retired engine. Each journey owns its company and data.
const options = { session: "army", tags: ["critical", "local", "engine-v3"], timeout: 240_000 } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NEUTRAL_VERSION = {
  margin_mode: "fixed", margin_multiplier: 1, margin_bp: 0, discount_bp: 0, discount_mode: "simple", discount_steps: [],
  global_coefficient: 1, tax_rate_bp: 2000, rounding_mode: "none", rounding_step_cents: 1, max_section_depth: 1,
  currency: "EUR", contractor_role: "principal",
} as const;
type Created = { project: { id: string }; version: { id: string; calc_engine_version: number } };

function uuid(value: string) {
  if (!UUID.test(value)) throw new Error("Invalid identity.");
  return value;
}

/** Policy row and journal of the owner's tenant, read as the native owner of the owned stack. */
async function policyState(owner: V3Owner) {
  const [row] = await querySql(`SELECT jsonb_build_object(
  'rows', (SELECT count(*) FROM public.tenant_calc_policies p WHERE p.tenant_id = '${uuid(owner.tenantId)}'),
  'engine', (SELECT p.new_estimate_calc_engine FROM public.tenant_calc_policies p WHERE p.tenant_id = '${owner.tenantId}'),
  'events', (SELECT count(*) FROM public.tenant_calc_policy_events e WHERE e.tenant_id = '${owner.tenantId}'))
WHERE current_user = 'postgres';
`);
  return JSON.parse(row ?? "null") as { rows: number; engine: number | null; events: number };
}

/** Versions of an affaire as stored: engine, sale coefficients (numeric text) and the three totals. */
async function storedVersions(projectId: string) {
  const [row] = await querySql(`SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id', v.id, 'number', v.version_number, 'engine', v.calc_engine_version,
  'coefficients', jsonb_build_array(v.sale_coefficient_fo::text, v.sale_coefficient_mo::text),
  'totals', jsonb_build_array(v.total_ht_cents, v.total_tax_cents, v.total_ttc_cents)) ORDER BY v.version_number), '[]'::jsonb)
FROM public.estimate_versions v WHERE v.project_id = '${uuid(projectId)}' AND current_user = 'postgres';
`);
  return JSON.parse(row ?? "[]") as Array<{ id: string; number: number; engine: number; coefficients: [string | null, string | null]; totals: number[] }>;
}

armyTest("V3S01 without a policy row a new estimate is a v3 at the documented 1,30 / 1,20 and an old bundle fails closed", options,
  async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    assertOwnedLocalBackend();
    // The default of a new tenant: no policy row at all (since M8: engine 3).
    const dedicated = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "V3S01", calcPolicy: "absent" });
    const owner: V3Owner = { tenantId: dedicated.tenantId, userId: dedicated.userId };
    await app.open("/dashboard/affaires");
    const policyBefore = await policyState(owner);
    expect(policyBefore).toEqual({ rows: 0, engine: null, events: 0 });

    // F210-01: a blank creation stating engine 3, without sale coefficients: the absent policy gives them.
    const projectName = `ARMY-L2-V3S01-${army.runPrefix}`;
    const created = await apiRequest<Envelope<Created>>(browser, "POST", "/api/estimates", {
      project: { name: projectName }, version: { ...NEUTRAL_VERSION, title: `${army.runPrefix} V3S01 v3`, expected_calc_engine_version: 3 },
    });
    await recordEvidence(army, "v3s01-created", { owner, policyBefore, status: created.status, body: created.body });
    expect([created.status, created.body.ok, created.body.error?.code ?? null], "an absent policy creates engine 3").toEqual([201, true, null]);
    const projectId = created.body.data.project.id;
    const versionId = created.body.data.version.id;
    ownEstimate(army, { projectId, versionId });
    const stored = await storedVersions(projectId);
    const expected = [{ id: versionId, number: 1, engine: 3, coefficients: ["1.3000", "1.2000"], totals: [0, 0, 0] }];
    await recordEvidence(army, "v3s01-stored", { projectId, expected, actual: stored });
    expect(stored, "SQL read: one v3 at the absent policy's 1,30 / 1,20").toEqual(expected);

    // The settings drawer of the new version shows the same coefficients.
    const dialog = await openSettings(ui, versionId);
    const shown = {
      fo: await inputValue(dialog.getByLabel("Coefficient de vente FO", { exact: true })),
      mo: await inputValue(dialog.getByLabel("Coefficient de vente MO", { exact: true })),
    };
    await recordEvidence(army, "v3s01-settings", { versionId, expected: { fo: "1,30", mo: "1,20" }, actual: shown });
    expect(shown).toEqual({ fo: "1,30", mo: "1,20" });

    // F210-02: an old bundle states no engine: refused by name, nothing written.
    const legacy = await apiRequest<Envelope<Created>>(browser, "POST", "/api/estimates", {
      project_id: projectId, version: { ...NEUTRAL_VERSION, title: `${army.runPrefix} V3S01 sans attente` },
    });
    const afterLegacy = await storedVersions(projectId);
    await recordEvidence(army, "v3s01-old-bundle", { status: legacy.status, body: legacy.body, versions: afterLegacy.length });
    if (legacy.body.ok && legacy.body.data?.version?.id) ownEstimate(army, { projectId, versionId: legacy.body.data.version.id });
    expect([legacy.status, legacy.body.ok, legacy.body.error?.code]).toEqual([409, false, "CONTEXT_CHANGED"]);
    expect(afterLegacy.map((version) => version.id)).toEqual([versionId]);

    // F210-09: neither creation wrote a policy row or a journal event.
    const policyAfter = await policyState(owner);
    await recordEvidence(army, "v3s01-policy-after", { expected: policyBefore, actual: policyAfter });
    expect(policyAfter).toEqual(policyBefore);
  });

armyTest("V3S01b without a policy row the wizard offers, sends and stores the TS absent default 1,30 / 1,20 on a v3", options,
  async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    assertOwnedLocalBackend();
    const dedicated = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "V3S01B", calcPolicy: "absent" });
    const owner: V3Owner = { tenantId: dedicated.tenantId, userId: dedicated.userId };
    await app.open("/dashboard/affaires");
    const policyBefore = await policyState(owner);
    expect(policyBefore).toEqual({ rows: 0, engine: null, events: 0 });

    // F210-11: the pricing step is filled from the TS default the server page reads for an absent policy.
    const projectName = `ARMY-L2-V3S01B-${army.runPrefix}`;
    await openWizard(ui);
    await fillProjectStep(ui, { projectName, title: `${army.runPrefix} V3S01b assistant` });
    await nextStep(ui);
    const offered = await readPricingStep(ui);
    const expectedOffer = { saleCoefficientFo: "1,30", saleCoefficientMo: "1,20", marginControls: [], roundingOutsideV3: [] };
    await recordEvidence(army, "v3s01b-offered", { owner, expected: expectedOffer, actual: offered });
    expect(offered).toEqual(expectedOffer);
    await nextStep(ui);
    await expect(screen.getByRole("heading", "Import", { exact: true })).toBeVisible();

    // The wizard always sends its coefficients: what is stored is the TS default, not the SQL fallback.
    const outcome = await submitWizard(ui, army, "v3s01b", { trigger: "create", endpoint: "estimates" });
    const sent = sentVersion(outcome) ?? {};
    const projects = await ownedProjectIdsNamed(owner, projectName);
    const stored = projects.length === 1 ? await storedVersions(projects[0]!) : [];
    const observed = {
      status: outcome.status, code: outcome.code, expectation: sentExpectation(outcome),
      sent: [sent.sale_coefficient_fo ?? null, sent.sale_coefficient_mo ?? null], projects: projects.length,
      stored: stored.map(({ engine, coefficients, totals }) => ({ engine, coefficients, totals })),
      editorOpened: outcome.versionId !== null && outcome.versionId === stored[0]?.id,
    };
    const expected = {
      status: 201, code: null, expectation: 3, sent: [1.3, 1.2], projects: 1,
      stored: [{ engine: 3, coefficients: ["1.3000", "1.2000"], totals: [0, 0, 0] }], editorOpened: true,
    };
    await recordEvidence(army, "v3s01b-created", { owner, projectName, expected, actual: observed });
    expect(observed, "SQL read: the wizard's v3 at the TS absent default, equal to the M8 fallback").toEqual(expected);

    // F210-09: the creation wrote no policy row and no journal event.
    expect(await policyState(owner)).toEqual(policyBefore);
  });

armyTest("V3S02 rejects a retired calculation policy and refuses to create its estimate", options,
  async ({ app, browser, army }) => {
    assertOwnedLocalBackend();
    const dedicated = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "V3S02", calcPolicy: "absent" });
    const owner: V3Owner = { tenantId: dedicated.tenantId, userId: dedicated.userId };
    const before = await policyState(owner);

    const policyRefusal = await setTenantCalcPolicy(owner, {
      engine: 2, fo: "1.30", mo: "1.20", reason: `${army.runPrefix} tentative moteur retire`,
    }).then(() => null, (error: unknown) => error instanceof Error ? error.message : String(error));
    expect(policyRefusal).toContain("SQLSTATE=22023");

    const projectName = `ARMY-L2-V3S02-${army.runPrefix}`;
    const refused = await apiRequest<Envelope<Created>>(browser, "POST", "/api/estimates", {
      project: { name: projectName }, version: { ...NEUTRAL_VERSION, expected_calc_engine_version: 2 },
    });
    const projects = await ownedProjectIdsNamed(owner, projectName);
    const after = await policyState(owner);
    await recordEvidence(army, "v3s02-retired-engine", { status: refused.status, code: refused.body.error?.code, projects, before, after });

    expect([refused.status, refused.body.ok, refused.body.error?.code]).toEqual([409, false, "CONTEXT_CHANGED"]);
    expect(projects).toEqual([]);
    expect(after).toEqual(before);
  });

/** Policy row of the owner's tenant with its journal, read as the native owner (V3S03). */
async function policyDetails(owner: V3Owner) {
  const [row] = await querySql(`SELECT jsonb_build_object(
  'engine', p.new_estimate_calc_engine, 'fo', p.default_sale_coefficient_fo::text, 'mo', p.default_sale_coefficient_mo::text,
  'rates', to_jsonb(p.allowed_tax_rates_bp), 'reason', p.change_reason, 'updatedBy', p.updated_by,
  'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('changedBy', e.changed_by, 'reason', e.change_reason,
    'previousEngine', e.previous_policy -> 'new_estimate_calc_engine', 'engine', e.new_policy -> 'new_estimate_calc_engine')
    ORDER BY e.created_at), '[]'::jsonb) FROM public.tenant_calc_policy_events e WHERE e.tenant_id = p.tenant_id))
FROM public.tenant_calc_policies p WHERE p.tenant_id = '${uuid(owner.tenantId)}' AND current_user = 'postgres';
`);
  return JSON.parse(row ?? "null") as {
    engine: number; fo: string; mo: string; rates: number[]; reason: string; updatedBy: string;
    events: Array<{ changedBy: string; reason: string; previousEngine: number | null; engine: number }>;
  } | null;
}

armyTest("V3S03 an admin sets the default sale coefficients and VAT rates of new v3 estimates; using the current engine", options,
  async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    assertOwnedLocalBackend();
    // A new tenant (no policy row, engine 3 since M8) whose owner is its admin.
    const dedicated = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "V3S03", calcPolicy: "absent" });
    const owner: V3Owner = { tenantId: dedicated.tenantId, userId: dedicated.userId };

    // F32-05a: the administration hub leads to the tenant's calculation defaults.
    await app.open("/dashboard/admin");
    await screen.getByRole("link", /Calcul des devis/).click();
    await expect(screen.getByRole("heading", "Calcul des devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    const fo = screen.getByLabel("Coefficient de vente FO par défaut", { exact: true });
    const mo = screen.getByLabel("Coefficient de vente MO par défaut", { exact: true });
    const rates = screen.getByLabel("Taux de TVA autorisés", { exact: true });
    const reason = screen.getByLabel("Motif du changement", { exact: true });
    const engine = screen.getByTestId("tenant-calc-policy-engine");
    const shownBefore = { fo: await inputValue(fo), mo: await inputValue(mo), rates: await inputValue(rates), engine: await engine.textContent() };
    await recordEvidence(army, "v3s03-shown-before", { owner, actual: shownBefore });
    expect(shownBefore).toEqual({ fo: "1,30", mo: "1,20", rates: "20 ; 10 ; 5,5 ; 2,1", engine: "Moteur 3 (coefficients de vente)" });

    // F32-05b: a coefficient outside ]0 ; 10] is refused by name and nothing is written.
    await fo.fill("12");
    await reason.fill(`${army.runPrefix} V3S03 coefficient refusé`);
    await screen.getByRole("button", "Enregistrer les réglages", { exact: true }).tap();
    await expect(screen.getByText(/Coefficient de vente FO invalide/)).toBeVisible({ timeout: 30_000 });
    expect(await policyDetails(owner), "a refused input writes no policy row").toBeNull();

    // The admin's defaults: 1,35 / 1,25 and three rates, with a reason kept in the journal.
    const changeReason = `${army.runPrefix} V3S03 coefficients de l'agence`;
    await fo.fill("1,35");
    await mo.fill("1,25");
    await rates.fill("20 ; 10 ; 5,5");
    await reason.fill(changeReason);
    await screen.getByRole("button", "Enregistrer les réglages", { exact: true }).tap();
    await expect(screen.getByText("Réglages enregistrés. Les coefficients valent pour les prochains devis, les taux de TVA dès le prochain gel d'un devis v3.", { exact: true }))
      .toBeVisible({ timeout: 30_000 });
    const stored = await policyDetails(owner);
    const expectedPolicy = {
      engine: 3, fo: "1.3500", mo: "1.2500", rates: [2000, 1000, 550], reason: changeReason, updatedBy: owner.userId,
      events: [{ changedBy: owner.userId, reason: changeReason, previousEngine: null, engine: 3 }],
    };
    await recordEvidence(army, "v3s03-stored", { owner, expected: expectedPolicy, actual: stored });
    expect(stored, "SQL read: the admin's defaults, engine 3 kept, one journal event").toEqual(expectedPolicy);

    // A fresh page shows what is stored.
    await app.open("/dashboard/admin/calc-policy");
    await expect(screen.getByRole("heading", "Calcul des devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    const shownAfter = { fo: await inputValue(fo), mo: await inputValue(mo), rates: await inputValue(rates) };
    expect(shownAfter).toEqual({ fo: "1,35", mo: "1,25", rates: "20 ; 10 ; 5,5" });

    // The next v3 estimate: the wizard offers the new defaults and a creation without coefficients stores them.
    await openWizard(ui);
    await fillProjectStep(ui, { projectName: `ARMY-L3-V3S03-W-${army.runPrefix}`, title: `${army.runPrefix} V3S03 assistant` });
    await nextStep(ui);
    const offered = await readPricingStep(ui);
    expect([offered.saleCoefficientFo, offered.saleCoefficientMo]).toEqual(["1,35", "1,25"]);
    const created = await apiRequest<Envelope<Created>>(browser, "POST", "/api/estimates", {
      project: { name: `ARMY-L3-V3S03-${army.runPrefix}` },
      version: { ...NEUTRAL_VERSION, title: `${army.runPrefix} V3S03 v3`, expected_calc_engine_version: 3 },
    });
    expect([created.status, created.body.ok]).toEqual([201, true]);
    ownEstimate(army, { projectId: created.body.data.project.id, versionId: created.body.data.version.id });
    const versions = await storedVersions(created.body.data.project.id);
    await recordEvidence(army, "v3s03-created", { owner, versions });
    expect(versions.map(({ engine, coefficients }) => ({ engine, coefficients })))
      .toEqual([{ engine: 3, coefficients: ["1.3500", "1.2500"] }]);
  });
