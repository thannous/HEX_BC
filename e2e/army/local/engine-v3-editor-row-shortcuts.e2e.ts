import { randomUUID } from "node:crypto";

import { expect } from "e2e";

import { apiRequest, armyTest, recordEvidence, type ArmyEstimate, type ArmyState } from "../critical/fixtures";
import { connectedApi } from "../extended/connected-support";
import { querySql } from "./calculation-gate-support";
import {
  lockVersion, openV3Editor, pause, prepareV3Draft, readConsistent, releaseVersion, seedLines, switchToExpertMode,
  waitForDraftLease, type Envelope, type Ui, type V3Draft,
} from "./engine-v3-editor-support";

// Editor row shortcuts (owner request of 2026-11-22, on a Mac): ⌘/Ctrl+Entrée adds a line below the active one,
// ⌘/Ctrl+Maj+D duplicates it with all its inputs, ⌘/Ctrl+Maj+Entrée adds a section after the active section and
// ⌥/Alt+Maj+↑/↓ moves the line. Failure modes: the row lands at the end of the section instead of below the active
// line, the copy loses an input (K FO typed by hand, unit, price), a field being typed is lost when the shortcut
// fires from it, the order is not stored (back after a reload), and the insertion cannot be undone in one step.
// Meta (⌘ on a Mac) and Control are both pressed: the editor must answer to either.

const options = (timeout: number) => ({ session: "army", tags: ["critical", "local", "engine-v3", "editor-shortcuts"], timeout }) as const;

const supply = (title: string, quantity: number, prCents: number, extra: Record<string, unknown> = {}) => ({
  line_nature: "supply_only", title, unit_code: "u", pricing_status: "priced", quantity, unit_price_ht_cents: prCents, tax_rate_bp: 2000,
  k_fo: 1, h_mo_per_unit: 0, h_mo_majoration: 1, k_mo: 1, source_provider: "manual", ...extra,
});

const cell = (ui: Ui, id: string, column: string) => ui.browser.locator(`[data-cell-id="${id}::${column}"]`);
const childrenOf = (state: ArmyEstimate, parentId: string | null) => state.items
  .filter((item) => (item.parent_id ?? null) === parentId)
  .sort((left, right) => left.position - right.position);
const titlesOf = (state: ArmyEstimate, parentId: string | null) => childrenOf(state, parentId).map((item) => item.title);
const activeCellId = (ui: Ui) => ui.browser.evaluate(() =>
  document.activeElement?.closest("[data-cell-id]")?.getAttribute("data-cell-id") ?? null);
const COPIED_INPUTS = [
  "line_nature", "quantity", "unit_code", "pricing_status", "unit_price_ht_cents", "k_fo", "k_fo_manual", "fo_provision",
  "h_mo_per_unit", "h_mo_majoration", "k_mo", "tax_rate_bp", "line_total_ht_cents",
] as const;
const inputsOf = (item: Record<string, unknown> | undefined) =>
  Object.fromEntries(COPIED_INPUTS.map((key) => [key, item?.[key] ?? null]));

async function waitState(ui: Ui, versionId: string, ready: (state: ArmyEstimate) => boolean, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let state = await readConsistent(ui, versionId);
  while (!ready(state) && Date.now() < deadline) {
    await pause(500);
    state = await readConsistent(ui, versionId);
  }
  return state;
}

function waitForStoredTitles(ui: Ui, versionId: string, parentId: string, expected: string[]) {
  // The create can already be visible to a GET while the shortcut's separate reorder is still in flight.
  return waitState(ui, versionId, (state) => {
    const actual = titlesOf(state, parentId);
    return actual.length === expected.length && actual.every((title, index) => title === expected[index]);
  });
}

armyTest("ROWKEYS01 keyboard shortcuts add a line below, duplicate a line, move it and add a section: stored in place, kept after a reload, undone in one step",
  options(420_000), async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    await browser.onDialog(async (dialog) => { await dialog.accept(); });
    const draft = await prepareV3Draft(ui, army, "ROWKEYS01");
    const title = (ref: string) => `${army.runPrefix} ${ref}`;
    const section = draft.sectionId;
    // A carries a K FO typed by hand (1,15): a copy that took the company base back would show 1,02.
    const [lineA, lineB] = await seedLines(ui, army, draft, "rowkeys01", [
      supply(title("A"), 2, 10000, { k_fo: 1.15, k_fo_manual: true }), supply(title("B"), 1, 5000)]);
    await openV3Editor(ui, army, draft, "rowkeys01");
    await waitForDraftLease(ui);

    // 1. Ctrl+Entrée from A's quantity cell: a blank line right below A, its designation ready to be typed.
    await cell(ui, lineA.id, "quantity").focus();
    await browser.keyboard.press("Control+Enter");
    const insertedTitles = [title("A"), "Nouvelle ligne", title("B")];
    const inserted = await waitForStoredTitles(ui, draft.versionId, section, insertedTitles);
    expect(titlesOf(inserted, section), "Ctrl+Entrée inserts below the active line").toEqual(insertedTitles);
    const lineN = childrenOf(inserted, section)[1];
    await expect.poll(() => activeCellId(ui)).toBe(`${lineN.id}::title`);
    await browser.keyboard.type(title("N"));

    // 2. ⌘+Entrée while the designation is still being typed: the designation is stored, then a line comes below N.
    await browser.keyboard.press("Meta+Enter");
    const typedThenInsertedTitles = [title("A"), title("N"), "Nouvelle ligne", title("B")];
    const typedThenInserted = await waitForStoredTitles(ui, draft.versionId, section, typedThenInsertedTitles);
    expect(titlesOf(typedThenInserted, section), "⌘+Entrée commits the field being typed, then inserts below it")
      .toEqual(typedThenInsertedTitles);
    const lineX = childrenOf(typedThenInserted, section)[2];
    await expect.poll(() => activeCellId(ui)).toBe(`${lineX.id}::title`);
    await browser.keyboard.press("Escape");

    // 3. ⌘+Maj+D from A's price cell: a copy of A right below it, with all its inputs; the price cell of the copy is active.
    await cell(ui, lineA.id, "unit_price").focus();
    await browser.keyboard.press("Meta+Shift+D");
    const duplicatedTitles = [title("A"), ...typedThenInsertedTitles];
    const duplicated = await waitForStoredTitles(ui, draft.versionId, section, duplicatedTitles);
    const copy = childrenOf(duplicated, section)[1];
    const original = duplicated.items.find((item) => item.id === lineA.id);
    const duplicateView = {
      titles: titlesOf(duplicated, section),
      newRow: copy.id !== lineA.id,
      copyInputs: inputsOf(copy as unknown as Record<string, unknown>),
    };
    await recordEvidence(army, "rowkeys01-duplicate", { versionId: draft.versionId, actual: duplicateView });
    expect(duplicateView, "⌘+Maj+D duplicates the line below it with its inputs").toEqual({
      titles: duplicatedTitles,
      newRow: true,
      copyInputs: inputsOf(original as unknown as Record<string, unknown>),
    });
    expect(Number(copy.k_fo), "the K FO typed by hand travels with the copy").toBe(1.15);
    await expect.poll(() => activeCellId(ui)).toBe(`${copy.id}::unit_price`);

    // 4. One undo removes the copy and nothing else.
    await screen.getByTestId("estimate-editor-undo-button", { visible: true }).click();
    const undone = await waitState(ui, draft.versionId, (state) => childrenOf(state, section).length === 4);
    expect(titlesOf(undone, section), "the duplication is undone in one step")
      .toEqual([title("A"), title("N"), "Nouvelle ligne", title("B")]);
    await expect(screen.getByTestId("estimate-editor-redo-button", { visible: true })).toBeEnabled();

    // 5. Alt+Maj+↑ from B: B goes above the blank line, and only B moves.
    await cell(ui, lineB.id, "quantity").focus();
    await browser.keyboard.press("Alt+Shift+ArrowUp");
    const moved = await waitState(ui, draft.versionId, (state) => titlesOf(state, section)[2] === title("B"));
    expect(titlesOf(moved, section), "Alt+Maj+↑ moves the active line up one row")
      .toEqual([title("A"), title("N"), title("B"), "Nouvelle ligne"]);
    await expect.poll(() => activeCellId(ui)).toBe(`${lineB.id}::quantity`);

    // 6. Ctrl+Maj+Entrée from B: a section of the same level right after B's section, its title ready to be typed.
    await browser.keyboard.press("Control+Shift+Enter");
    const withSection = await waitState(ui, draft.versionId, (state) => childrenOf(state, null).length === 2);
    const roots = childrenOf(withSection, null);
    expect([roots.map((item) => item.id)[0], roots[1].item_type, roots[1].title], "Ctrl+Maj+Entrée adds a section after the active one")
      .toEqual([section, "section", "Nouveau lot"]);
    await expect.poll(() => activeCellId(ui)).toBe(`${roots[1].id}::title`);
    await browser.keyboard.press("Escape");

    // 7. After a reload, the grid shows the stored order.
    await browser.reload();
    await waitForDraftLease(ui);
    const gridOrder = () => browser.evaluate(() => Array.from(document.querySelectorAll("[data-estimate-item-id]"))
      .map((row) => row.getAttribute("data-estimate-item-id")));
    const expectedOrder = [section, lineA.id, lineN.id, lineB.id, lineX.id, roots[1].id];
    await expect.poll(gridOrder, { timeout: 30_000 }).toEqual(expectedOrder);
    await recordEvidence(army, "rowkeys01-after-reload", {
      versionId: draft.versionId, expectedOrder, screenshot: await app.screenshot("rowkeys01-after-reload"),
    });
  });

// « Annuler » after an insertion (24/12/2026): engine 3 refuses the direct deletion of an item, so the undo of an
// ouvrage or of a template must go through the batch writer. Failure modes: the refusal, which leaves the inserted rows
// in place; one root removed without the others; the rows below kept shifted down; an amount that does not come back.

/**
 * Three lots, 403,00 HT at a sale coefficient of 1,30 and K FO 1:
 * lot 1 = 2 × 130,00 + 65,00 + 13,00 = 338,00; lot 2 = 26,00; lot 3 = 3 × 13,00 = 39,00.
 */
async function prepareThreeLots(ui: Ui, army: ArmyState, label: string) {
  const draft = await prepareV3Draft(ui, army, label);
  const title = (ref: string) => `${army.runPrefix} ${ref}`;
  // Typed by hand, a K FO of 1 stays: the company base would make it 1,02.
  const handSet = { k_fo_manual: true };
  await lockVersion(ui.browser, draft.versionId);
  const empty = await readConsistent(ui, draft.versionId);
  const created = await apiRequest<Envelope<{ committed: boolean }>>(ui.browser, "POST", `/api/estimates/${draft.versionId}/batch`, {
    operation_key: randomUUID(),
    operations: [2, 3].map((position) => ({ op: "create", data: { item_type: "section", parent_id: null, position, title: title(`lot ${position}`) } })),
  }, { "if-match": empty.version.updated_at });
  expect([created.status, created.body.data?.committed]).toEqual([200, true]);
  await releaseVersion(ui.browser, draft.versionId);
  const [, lot2, lot3] = childrenOf(await readConsistent(ui, draft.versionId), null);
  const [, lineB] = await seedLines(ui, army, draft, `${label}-lot1`,
    [supply(title("A"), 2, 10000, handSet), supply(title("B"), 1, 5000, handSet), supply(title("C"), 1, 1000, handSet)]);
  await seedLines(ui, army, draft, `${label}-lot2`, [supply(title("D"), 1, 2000, handSet)], lot2.id);
  await seedLines(ui, army, draft, `${label}-lot3`, [supply(title("E"), 3, 1000, handSet)], lot3.id);
  return { draft, lineB };
}

/** Everything stored on the items, and the totals of the version; the write dates alone may move. */
const storedState = (state: ArmyEstimate) => ({
  totals: [state.version.total_ht_cents, state.version.total_tax_cents, state.version.total_ttc_cents],
  items: state.items.map((item) => Object.fromEntries(Object.entries(item).filter(([key]) => key !== "updated_at")))
    .sort((left, right) => String(left.id).localeCompare(String(right.id))),
});
/** The same rows whatever their identifiers: a redo creates new ones. */
const outline = (state: ArmyEstimate, parentId: string | null = null): unknown[] => childrenOf(state, parentId)
  .map((item) => [item.position, item.title, item.line_total_ht_cents, outline(state, item.id)]);

async function undoThenRedo(ui: Ui, army: ArmyState, draft: V3Draft, label: string, insert: () => Promise<void>, insertedTotals: number[]) {
  const totalsOf = async () => storedState(await readConsistent(ui, draft.versionId)).totals;
  const button = (action: "undo" | "redo") => ui.screen.getByTestId(`estimate-editor-${action}-button`, { visible: true });
  const footer = ui.browser.locator('[data-testid="estimate-editor-table-footer"] [data-estimate-column="total_price"]');
  const shown = (cents: number) => new RegExp(`${Math.floor(cents / 100)}[,.]${String(cents % 100).padStart(2, "0")}`);
  const before = await readConsistent(ui, draft.versionId);
  expect(storedState(before).totals).toEqual([40300, 8060, 48360]);

  await insert();
  await expect.poll(totalsOf, { timeout: 30_000 }).toEqual(insertedTotals);
  const inserted = await readConsistent(ui, draft.versionId);
  await expect(footer).toHaveText(shown(insertedTotals[0]));

  await button("undo").click();
  await expect(button("redo")).toBeEnabled();
  const undone = await readConsistent(ui, draft.versionId);
  await recordEvidence(army, `${label}-undone`, { before: outline(before), inserted: outline(inserted), undone: outline(undone) });
  expect(storedState(undone), "« Annuler » gives the estimate back as it was").toEqual(storedState(before));
  await expect(footer).toHaveText(shown(40300));

  await button("redo").click();
  await expect.poll(totalsOf, { timeout: 30_000 }).toEqual(insertedTotals);
  expect(outline(await readConsistent(ui, draft.versionId)), "« Rétablir » puts the insertion back").toEqual(outline(inserted));
  await expect(footer).toHaveText(shown(insertedTotals[0]));

  // The rows of the redo carry new identifiers: a second undo must find those.
  await expect(button("undo")).toBeEnabled();
  await button("undo").click();
  await expect(button("redo")).toBeEnabled();
  expect(storedState(await readConsistent(ui, draft.versionId))).toEqual(storedState(before));

  await ui.browser.reload();
  await waitForDraftLease(ui);
  await expect(footer).toHaveText(shown(40300));
}

armyTest("INSUNDO01 undoing an inserted ouvrage gives the estimate back as it was, redoing puts it back",
  options(300_000), async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    const { draft, lineB } = await prepareThreeLots(ui, army, "INSUNDO01");
    // The ouvrage goes inside lot 1: the draft allows that second section level.
    await querySql(`select set_config('miaouffrage.estimate_v3_writer','${draft.versionId}',false); update public.estimate_versions set max_section_depth=3 where id='${draft.versionId}';`);
    const details = await connectedApi<{ supply_types: Array<{ id: string; code: string }> }>({ ...ui, army }, "GET", `/api/estimates/${draft.versionId}`);
    const family = (code: string) => details.supply_types.find((row) => row.code === code)!.id;
    const name = `${army.runPrefix} ouvrage`;
    const { assembly } = await connectedApi<{ assembly: { id: string; updated_at: string } }>({ ...ui, army }, "POST", "/api/estimates/assemblies", { name, unit: "ens", items: [
      { title: `${army.runPrefix} tube`, unit: "ml", default_quantity: 1, unit_cost_ht_cents: 10000, supply_type_id: family("tube"),
        h_mo: 0.2, labor_role_id: draft.tuyauteurId, position: 1, cost_type: "material" },
      { title: `${army.runPrefix} raccord`, unit: "u", default_quantity: 1, unit_cost_ht_cents: 3000, supply_type_id: family("raccord"),
        position: 2, cost_type: "material", source_metadata: { labor_reason: "included" } },
    ] });
    // The picker offers validated ouvrages only.
    await connectedApi({ ...ui, army }, "POST", "/api/estimates/assemblies/review", { validate: true,
      entries: [{ id: assembly.id, updated_at: assembly.updated_at, checks: { composition: true, prices: true, time: true } }] });
    await openV3Editor(ui, army, draft, "insundo01");
    await waitForDraftLease(ui);
    // 100 × 1,13 × 1,30 + 0,2 h × 40 × 1,20 = 156,50; 30 × 1,02 × 1,30 = 39,78; so 403,00 + 196,28 = 599,28 HT, VAT 119,86.
    await undoThenRedo(ui, army, draft, "insundo01", async () => {
      // Right below B: C moves down one place.
      await browser.locator(`[data-estimate-item-id="${lineB.id}"] [data-testid="estimate-line-title-input"]`).click();
      await screen.getByTestId("estimate-editor-insert-button", { visible: true }).click();
      await screen.getByTestId("estimate-editor-assemblies-button", { visible: true }).click();
      const picker = screen.getByRole("dialog", "Ajouter un ouvrage", { exact: true });
      await picker.getByLabel("Rechercher", { exact: true }).fill(name);
      await picker.getByRole("button", name, { exact: false }).click();
      await picker.getByRole("button", `Ajouter « ${name} »`, { exact: false }).click();
      await expect(picker).toBeHidden();
    }, [59928, 11986, 71914]);
  });

/** Inserts the template right below lot 1: lots 2 and 3 move down three places. */
async function insertTemplateBelowLot1(ui: Ui, draft: V3Draft, name: string) {
  await ui.browser.locator(`[data-estimate-item-id="${draft.sectionId}"] [data-testid="estimate-section-title-input"]`).click();
  await ui.screen.getByTestId("estimate-editor-insert-button", { visible: true }).click();
  await ui.screen.getByTestId("estimate-editor-quick-template-button", { visible: true }).click();
  const picker = ui.screen.getByRole("dialog", "Insérer un modèle", { exact: true });
  await picker.getByRole("button", name, { exact: false }).click();
  await expect(picker).toBeHidden();
}

armyTest("INSUNDO02 undoing an inserted template removes all its lots at once, redoing puts them back",
  options(300_000), async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    const { draft } = await prepareThreeLots(ui, army, "INSUNDO02");
    const name = `${army.runPrefix} modele`;
    // The template is the estimate itself: three lots, 403,00 HT once more.
    await connectedApi({ ...ui, army }, "POST", "/api/estimates/templates", { source_version_id: draft.versionId, name });
    await openV3Editor(ui, army, draft, "insundo02");
    await switchToExpertMode(ui);
    await waitForDraftLease(ui);
    await undoThenRedo(ui, army, draft, "insundo02", () => insertTemplateBelowLot1(ui, draft, name), [80600, 16120, 96720]);
  });
