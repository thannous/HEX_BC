import { randomUUID } from "node:crypto";

import { expect, type Locator } from "e2e";

import { apiRequest, readEstimate, recordEvidence, type ArmyItem, type ArmyState } from "../critical/fixtures";
import { createLaborRole, seedLegacyAffaire, createV3Version, openPolicy3, type Ui } from "./engine-v3-creators-support";
import {
  checkpoint, eur, lineView, lockVersion, normalized, openV3Editor, readConsistent, releaseVersion, switchToExpertMode,
  waitForDraftLease, type Envelope, type LineView, type V3Draft,
} from "./engine-v3-editor-support";
import type { V3Owner } from "./engine-v3-persistence-support";

// Reprise des prix d'un devis de référence (docs/metier/reprise-des-prix.md). Deux affaires du même propriétaire :
// la référence (marché « hydraulique » déjà chiffré) et la cible (consultation « plomberie » métrée, sans prix).
// Désignations fictives inspirées du format OPTIMA : DN, dimensions, épaisseurs et unités sont les pièges réels.

export const supply = (title: string, unit: string, quantity: number, prCents: number, extra: Record<string, unknown> = {}) => ({
  line_nature: "supply_only", title, unit_code: unit, pricing_status: "priced", quantity, unit_price_ht_cents: prCents,
  tax_rate_bp: 2000, k_fo: 1, h_mo_per_unit: 0, h_mo_majoration: 1, k_mo: 1, source_provider: "manual", ...extra,
});
const withLabor = (title: string, unit: string, quantity: number, prCents: number, hoursPerUnit: number, roleId: string) => ({
  ...supply(title, unit, quantity, prCents), line_nature: "supply_and_labor", h_mo_per_unit: hoursPerUnit, labor_role_id: roleId,
});

export const REFERENCE_SECTION = "EAU FROIDE - Distribution";
export const TARGET_SECTION = "PLOMBERIE R+8 Z1";

export type PriceReuseFixture = {
  target: { projectId: string; versionId: string };
  reference: { projectId: string; versionId: string };
  tuyauteurId: string;
  /** T1-T3 et T6 : reprises possibles ; T7 : raccord à vérifier (PRX01) ou incompatible (PRX02) ; T4, T5, T8 : sans correspondance. */
  lines: Record<"T1" | "T2" | "T3" | "T4" | "T5" | "T6" | "T7" | "T8", ArmyItem>;
  /** R3 (RBS) et R6 (papillon) : les deux candidats de T3, R3 proposé par le rapprochement. */
  references: Record<"R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7", ArmyItem>;
};

export async function seedSection(ui: Ui, army: ArmyState, versionId: string, title: string, lines: Array<Record<string, unknown>>, label: string) {
  await lockVersion(ui.browser, versionId);
  const empty = await readEstimate(ui.browser, versionId);
  const section = await apiRequest<Envelope<{ item: ArmyItem }>>(ui.browser, "POST", `/api/estimates/${versionId}/items`,
    { item_type: "section", position: Math.max(0, ...empty.items.filter((item) => !item.parent_id).map((item) => Number(item.position))) + 1, title }, { "if-match": empty.version.updated_at });
  expect([section.status, section.body.ok]).toEqual([201, true]);
  const before = await readEstimate(ui.browser, versionId);
  const request = { operation_key: randomUUID(), operations: lines.map((line, index) => ({
    op: "create", data: { item_type: "line", parent_id: section.body.data.item.id, position: index + 1, ...line } })) };
  const response = await apiRequest<Envelope<{ committed: boolean; results: Array<{ status: string }> }>>(ui.browser, "POST",
    `/api/estimates/${versionId}/batch`, request, { "if-match": before.version.updated_at });
  await recordEvidence(army, `${label}-seed`, { versionId, request, response });
  expect([response.status, response.body.ok, response.body.data?.committed]).toEqual([200, true, true]);
  await releaseVersion(ui.browser, versionId);
  const state = await readEstimate(ui.browser, versionId);
  return lines.map((line, index) => {
    const item = state.items.find((candidate) =>
      candidate.parent_id === section.body.data.item.id && candidate.item_type === "line" &&
      candidate.position === index + 1 && candidate.title === line.title);
    if (!item) throw new Error(`Seeded line ${String(line.title)} is missing.`);
    return item;
  });
}

/** Both affaires, the « Tuyauteur » role at 4 000 c/h, two v3 created under policy 3 (1,30 / 1,20). */
export async function preparePriceReuseFixture(ui: Ui, army: ArmyState, owner: V3Owner, label: string): Promise<PriceReuseFixture> {
  const target = await seedLegacyAffaire(army, owner, `ARMY-PRX-${label}-plomberie-${army.runPrefix}`);
  const reference = await seedLegacyAffaire(army, owner, `ARMY-PRX-${label}-hydraulique-${army.runPrefix}`);
  const tuyauteurId = await createLaborRole(ui, army, target.versionId, "Tuyauteur", 4000, `${label.toLowerCase()}-labor-role`);
  await openPolicy3(owner, army, label);
  const targetVersionId = await createV3Version(ui, army, target.projectId, `${army.runPrefix} ${label} consultation plomberie`);
  const referenceVersionId = await createV3Version(ui, army, reference.projectId, `${army.runPrefix} ${label} contrat hydraulique`,
    label === "PRX01" ? { sale_coefficient_fo: 1 } : {});
  const [R1, R2, R3, R4, R5, R6, R7] = await seedSection(ui, army, referenceVersionId, REFERENCE_SECTION, [
    withLabor("Tube cuivre Ø22x1 calorifugé ép. 13 mm", "ml", 1, 1250, 0.35, tuyauteurId),
    withLabor("Vanne d'arrêt RBS DN32x25", "u", 1, 2900, 0.65, tuyauteurId),
    withLabor("Vanne d'arrêt RBS DN40", "u", 1, 4100, 0.7, tuyauteurId),
    withLabor("Calorifuge laine nu 54x30mm - DN50", "m2", 1, 2812, 0.61, tuyauteurId),
    supply("Pompe de relevage", "u", 1, 0, { pricing_status: "included" }),
    withLabor("Vanne d'arrêt papillon DN40", "u", 1, 3600, 0.9, tuyauteurId),
    supply(label === "PRX01" ? "Raccord réduit 1/2 x 3/4 M/F" : "Raccord réduit 1/2 M x 3/4 F", "u", 2, 1720),
    supply("Tube 304L DN20", "ml", 3, 1900),
  ], `${label.toLowerCase()}-reference`);
  const [T1, T2, T3, T4, T5, T6, T7, T8] = await seedSection(ui, army, targetVersionId, TARGET_SECTION, [
    supply("Tube cuivre diam. 22 x 1 calorifuge epaisseur 13mm", "ml", 40, 0),
    supply("Vanne d'arret RBS DN 32 × DN 25", "u", 6, 0),
    supply("Vanne d'arrêt DN40", "u", 4, 0),
    supply("Pompe de relevage", "u", 2, 0),
    supply("Calorifuge laine nu 54x30mm - DN50", "ml", 12, 0),
    withLabor("Vanne d'arrêt RBS DN 32 x 25", "u", 2, 2500, 0.5, tuyauteurId),
    supply(label === "PRX01" ? "Raccord réduit 1/2 x 3/4 F/M" : "Raccord réduit 3/4 M x 1/2 F", "u", 8, 0),
    supply("Tube 316L DN20", "ml", 9, 0),
  ], `${label.toLowerCase()}-target`);
  return {
    target: { projectId: target.projectId, versionId: targetVersionId },
    reference: { projectId: reference.projectId, versionId: referenceVersionId },
    tuyauteurId, lines: { T1, T2, T3, T4, T5, T6, T7, T8 }, references: { R1, R2, R3, R4, R5, R6, R7 },
  };
}

/** A write to the reference after the comparison (a renamed line): the comparison is stale for the apply. */
export async function renameReferenceLine(ui: Ui, army: ArmyState, versionId: string, itemId: string, title: string) {
  await lockVersion(ui.browser, versionId);
  const before = await readEstimate(ui.browser, versionId);
  const response = await apiRequest<Envelope<{ committed: boolean }>>(ui.browser, "POST", `/api/estimates/${versionId}/batch`,
    { operation_key: randomUUID(), operations: [{ op: "update", id: itemId, data: { title } }] }, { "if-match": before.version.updated_at });
  await recordEvidence(army, "prx-reference-changed", { versionId, itemId, response });
  expect([response.status, response.body.ok, response.body.data?.committed]).toEqual([200, true, true]);
  await releaseVersion(ui.browser, versionId);
}

export const priceReuseDialog = (ui: Ui) =>
  ui.screen.getByRole("dialog", "Reprendre les prix d’un devis de référence", { exact: true });

/** Opens the target editor, then the dialog from « Affichage & contrôle », and compares with the reference. */
export async function openAndCompare(ui: Ui, army: ArmyState, fixture: PriceReuseFixture, label: string) {
  await switchToExpertMode(ui);
  await openV3Editor(ui, army, { versionId: fixture.target.versionId } as V3Draft, label);
  await waitForDraftLease(ui);
  await ui.screen.getByTestId("estimate-editor-controls-button", { visible: true }).tap();
  await ui.screen.getByTestId("estimate-editor-price-reuse-button").tap();
  const dialog = priceReuseDialog(ui);
  const select = dialog.getByLabel("Devis de référence", { exact: true });
  await expect(select).toBeVisible({ timeout: 60_000 });
  await select.selectOption({ value: fixture.reference.versionId });
  await dialog.getByRole("button", "Comparer", { exact: true }).tap();
  await expect(dialog.getByTestId("price-reuse-summary")).toBeVisible({ timeout: 90_000 });
  return dialog;
}

/** The PU each row will impose (« PU imposé … repris au centime »), or null. */
export async function readImposedMarks(ui: Ui) {
  return ui.browser.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll("[data-testid=\"price-reuse-row\"]"))
    .map((row) => [row.getAttribute("data-line-id"),
      (row.querySelector("[data-testid=\"price-reuse-imposed\"]")?.textContent ?? "").replace(/\s+/g, " ").trim() || null])));
}

export async function readRows(ui: Ui) {
  return ui.browser.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll("[data-testid=\"price-reuse-row\"]"))
    .map((row) => {
      const checkbox = row.querySelector("input[type=\"checkbox\"]");
      const select = row.querySelector("select");
      return [row.getAttribute("data-line-id"), {
        status: row.getAttribute("data-status"),
        checked: checkbox instanceof HTMLInputElement ? checkbox.checked : null,
        reference: select instanceof HTMLSelectElement ? select.value || null : null,
        origin: (row.querySelector("[data-testid=\"price-reuse-origin\"]")?.textContent ?? "").replace(/\s+/g, " ").trim(),
      }];
    })));
}

export const rowCheckbox = (dialog: Locator, title: string) =>
  dialog.getByRole("checkbox", `Reprendre le prix pour « ${title} »`, { exact: true });

/**
 * PRX02, on the ChatGPT local server and its fixtures: each arbiter receives only the line to review (T3) with the
 * candidates found by the matcher, its answer stays a proposal until the user retains it, then the writer applies it.
 */
export async function verifyPriceReuseArbitration(ui: Ui, army: ArmyState, owner: V3Owner,
  readTransport: () => Promise<Array<Record<string, unknown>>>) {
  const fixture = await preparePriceReuseFixture(ui, army, owner, "PRX02");
  const { T3 } = fixture.lines;
  const { R3, R6 } = fixture.references;
  const referenceBefore = await readEstimate(ui.browser, fixture.reference.versionId);
  const dialog = await openAndCompare(ui, army, fixture, "prx02");
  const status = dialog.getByTestId("price-reuse-ai-status");
  const settings = dialog.getByRole("button", "Réglages IA", { exact: true });
  const options = ui.screen.getByRole("dialog", "Réglages IA", { exact: true });
  const source = options.getByLabel("Source d’IA", { exact: true });
  const model = options.getByLabel("Modèle", { exact: true });
  await settings.tap();
  await expect(source).toHaveValue("chatgpt_plan");
  await expect(model).toHaveValue("army-plan-model");
  await settings.tap();
  const arbitrate = async (provider: "Decisions" | "ChatGPT", value: string) => {
    const start = (await readTransport()).length;
    await settings.tap();
    await source.selectOption({ value });
    if (value === "chatgpt_plan") await options.getByLabel("Effort de raisonnement", { exact: true }).selectOption({ value: "high" });
    else await expect(model).toHaveCount(0);
    await settings.tap();
    await dialog.getByRole("button", "Départager", { exact: true }).tap();
    await expect(status).toHaveText(`${provider} : 1 proposition pour 1 ligne à vérifier.`, { timeout: 120_000 });
    return { calls: (await readTransport()).slice(start), rows: await readRows(ui) };
  };
  // The matcher proposes R3 (tie, first); both fixtures answer the last candidate, R6: the row shows the AI's choice.
  expect((await readRows(ui))[T3.id]).toMatchObject({ reference: R3.id, origin: "À confirmer" });
  const decisions = await arbitrate("Decisions", "decisions");
  const chatgpt = await arbitrate("ChatGPT", "chatgpt_plan");
  await recordEvidence(army, "prx02-arbitrations", { decisions, chatgpt });
  expect({ calls: decisions.calls, t3: decisions.rows[T3.id] }).toEqual({
    calls: [{ provider: "decisions-fixture", questions: 1 }],
    t3: { status: "to_review", checked: false, reference: R6.id, origin: "Decisions · 80 %" },
  });
  expect({ calls: chatgpt.calls, t3: chatgpt.rows[T3.id] }).toEqual({
    calls: [{ provider: "chatgpt-fixture", task: "price-reuse", lines: 1, model: "army-plan-model", reasoningEffort: "high", sourceMatched: true }],
    t3: { status: "to_review", checked: false, reference: R6.id, origin: "ChatGPT · 70 %" },
  });
  await dialog.getByRole("button", "Retenir les propositions de l’IA (1)", { exact: true }).tap();
  await expect(rowCheckbox(dialog, T3.title)).toBeChecked();
  await dialog.getByRole("button", "Appliquer 3 reprises", { exact: true }).tap();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  // R6 « papillon » : PU ⌈3 600 × 1,02 × 1,30 + 0,9 × 4 000 × 1,20⌋ = 9 094, × 4 = 36 376.
  await verifyAppliedPrices(ui, army, fixture, "prx02", referenceBefore, { prFo: 3600, hPerUnit: 0.9, pu: 9094, net: 36376 });
}

const priceView = (view: LineView) => ({ title: view.title, unit: view.unit, quantity: view.quantity, prFo: view.prFo,
  hPerUnit: view.hPerUnit, roleId: view.roleId, pu: view.pu, net: view.net });

/**
 * After « Appliquer 3 reprises » (T1, T2 identiques, T3 confirmée) : prix de référence repris, quantités et désignations
 * du métré conservées, T6 (déjà chiffrée à la main) inchangée, T4/T5 intactes ; la référence n'est jamais écrite.
 * PU calculé ici = ⌈PR × 1,02 × 1,30 + h/u × 40 € × 1,20⌋ : T1 3 338, T2 6 965, T3 8 797, T6 5 715.
 * PRX01 : la référence vend à c_FO 1 (⌈PR × 1,02 + h/u × 40 € × 1,20⌋ : 2 955, 6 078, 7 542) ; « Reprendre les PU
 * vendus à l'identique » (par défaut) impose ces PU au centime, les saisies de coût restant celles de la référence.
 * PRX02 : mêmes coefficients des deux côtés, le PU calculé est le PU vendu : rien n'est imposé.
 */
export async function verifyAppliedPrices(ui: Ui, army: ArmyState, fixture: PriceReuseFixture, label: string,
  referenceBefore: Awaited<ReturnType<typeof readEstimate>>,
  t3 = { prFo: 4100, hPerUnit: 0.7, pu: 7542, net: 30168 }) {
  const summary = ui.screen.getByTestId("estimate-editor-alert-import-summary");
  await expect(summary).toBeVisible({ timeout: 60_000 });
  const { T1, T2, T3, T4, T5, T6, T7, T8 } = fixture.lines;
  const message = normalized(await summary.textContent());
  const sold = label === "prx01";
  expect(message).toBe(sold
    ? "3 prix repris depuis le devis de référence. 3 PU imposé(s) au PU de la référence."
    : "3 prix repris depuis le devis de référence.");
  const role = fixture.tuyauteurId;
  const after = await readConsistent(ui, fixture.target.versionId);
  const view = (item: ArmyItem) => priceView(lineView(after.items.find((candidate) => candidate.id === item.id)!));
  const actual = { T1: view(T1), T2: view(T2), T3: view(T3), T4: view(T4), T5: view(T5), T6: view(T6) };
  const imposed = Object.fromEntries([T1, T2, T3, T6].map((line) =>
    [line.id, after.items.find((candidate) => candidate.id === line.id)?.imposed_pu_ht_cents ?? null]));
  await recordEvidence(army, `${label}-applied`, { versionId: fixture.target.versionId, actual, imposed });
  const t1 = sold ? { pu: 2955, net: 118200 } : { pu: 3338, net: 133520 };
  const t2 = sold ? { pu: 6078, net: 36468 } : { pu: 6965, net: 41790 };
  expect(imposed).toEqual(sold
    ? { [T1.id]: 2955, [T2.id]: 6078, [T3.id]: 7542, [T6.id]: null }
    : { [T1.id]: null, [T2.id]: null, [T3.id]: null, [T6.id]: null });
  expect(actual).toEqual({
    T1: { title: T1.title, unit: "ml", quantity: 40, prFo: 1250, hPerUnit: 0.35, roleId: role, ...t1 },
    T2: { title: T2.title, unit: "u", quantity: 6, prFo: 2900, hPerUnit: 0.65, roleId: role, ...t2 },
    T3: { title: T3.title, unit: "u", quantity: 4, roleId: role, ...t3 },
    T4: { title: T4.title, unit: "u", quantity: 2, prFo: 0, hPerUnit: 0, roleId: null, pu: 0, net: 0 },
    T5: { title: T5.title, unit: "ml", quantity: 12, prFo: 0, hPerUnit: 0, roleId: null, pu: 0, net: 0 },
    T6: { title: T6.title, unit: "u", quantity: 2, prFo: 2500, hPerUnit: 0.5, roleId: role, pu: 5715, net: 11430 },
  });
  for (const [line, quantity] of [[T7, 8], [T8, 9]] as const) {
    expect(view(line)).toMatchObject({ quantity, prFo: 0, pu: 0, net: 0 });
  }
  const referenceAfter = await readEstimate(ui.browser, fixture.reference.versionId);
  expect({ token: referenceAfter.version.updated_at, lines: referenceAfter.items.map((item) => [item.id, item.unit_price_ht_cents]) })
    .toEqual({ token: referenceBefore.version.updated_at, lines: referenceBefore.items.map((item) => [item.id, item.unit_price_ht_cents]) });
  const totalHt = t1.net + t2.net + t3.net + 11430;
  const tax = Math.round(totalHt * 0.2);
  await checkpoint(ui, army, `${label}-final`, fixture.target.versionId, {
    api: { version: { totals: [totalHt, tax, totalHt + tax] }, lines: { [T1.id]: { net: t1.net }, [T3.id]: { net: t3.net } } },
    screen: { chips: [`Total HT : ${eur(totalHt)}`] },
  });
}
