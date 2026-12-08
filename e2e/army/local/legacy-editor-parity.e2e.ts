import { expect, type Locator } from "e2e";

import {
  apiRequest, armyTest, createEstimateViaWizard, createLineViaApi, expectEditorSavedByShortcut, readEstimate, recordEvidence,
  saveLineEditsWithShortcut,
  type ArmyEstimate, type ArmyItem, type ArmyState, type OwnedEstimate,
} from "../critical/fixtures";
import { waitForAutoSave } from "../critical/wait-for-auto-save";
import { createBlankEstimateFixture } from "./blank-estimate-fixture";
import { signUpDedicatedOwner } from "./dedicated-owner";
import { showLeftColumns } from "../shell-columns-support";

type Ui = Parameters<typeof createEstimateViaWizard>[0];
type Envelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const options = { session: "army", tags: ["critical", "legacy-editor-parity"], timeout: 240_000 };

// Parity gaps before implementation:
// EST-101: actual Tab/Shift+Tab/Enter/arrows/caret movement and Enter-only creation.
// EST-103: actual Shift range, exact selected IDs, requested category/role UUIDs,
// bulk move and confirmed deletion of only those IDs, retained after reload.
// EST-105: automatic title persistence, saved badge, leave/reopen, without Ctrl+S.
// EST-102: read-only PU/total navigation and nonmutation, keyboard replacement,
// local edit undo, and Enter commit persisted on the same line ID.
// EST-106: actual keyboard drag, exact sibling positions, undo/redo and reload.
// TI-142: real section/line creation without console.error or uncaught errors.
// Existing bulk-move and bulk-edit-sync journeys retain their undo/totals oracles.
// These new cases do not replace any legacy journey before executed proof exists.
async function prepare(ui: Ui, army: ArmyState, tag: string, count: number,
  observeWizard?: (stage: "fixture" | "wizard" | "api-seed") => Promise<void>) {
  await ui.app.open("/dashboard/affaires");
  await observeWizard?.("fixture");
  const owner = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, army.runPrefix, { tag, uiMode: "expert" });
  await ui.browser.emulateMedia({ reducedMotion: "reduce" });
  await observeWizard?.("wizard");
  const title = `${army.runPrefix} ${tag}`;
  // LEP01 observes errors from the wizard through the final editor reload.
  const ids = observeWizard
    ? await createEstimateViaWizard(ui, { projectName: army.projectName, title }, army)
    : await createBlankEstimateFixture(ui, army, title);
  await observeWizard?.("api-seed");
  const lines: ArmyItem[] = [];
  for (let index = 0; index < count; index++) {
    lines.push(await createLineViaApi(ui.browser, ids.versionId, `${army.runPrefix} ${tag} ${index + 1}`, {
      line_nature: "supply_and_labor", h_mo: 1,
    }));
  }
  expect((await readEstimate(ui.browser, ids.versionId)).version.calc_engine_version).toBe(3);
  expect(lines.every((line) => UUID.test(line.id))).toBe(true);
  await recordEvidence(army, `${tag.toLowerCase()}-fixture`, {
    ...ids, owner: { tenantId: owner.tenantId, userId: owner.userId },
    engine: 3, lineIds: lines.map((line) => line.id), sourceSectionId: lines[0].parent_id,
  });
  return { ids, lines, owner };
}

const grid = (ui: Ui) => ui.screen.getByRole("grid", "Lignes de devis", { exact: true });
const row = (ui: Ui, id: string) => ui.browser.locator(`[data-estimate-item-id="${id}"]`);
const cell = (ui: Ui, id: string, column: string) => ui.browser.locator(`[data-cell-id="${id}::${column}"]`);
const select = (ui: Ui, line: ArmyItem) => ui.screen.getByLabel(`Sélectionner la ligne ${line.title}`, { exact: true });

async function openSeededEditor(ui: Ui, ids: OwnedEstimate) {
  const release = await apiRequest(ui.browser, "DELETE", `/api/estimates/${ids.versionId}/lock`);
  expect(release.status).toBe(200);
  await ui.app.open(`/dashboard/estimates/${ids.versionId}/edit`);
  await expect(grid(ui)).toBeVisible();
  await expect(ui.screen.getByTestId("estimate-page-toolbar-autosave-status"))
    .toHaveText(/^(À jour|Sauvegardé)$/, { timeout: 30_000 });
}

async function reloadAcknowledgedEditor(ui: Ui, army: ArmyState, ids: OwnedEstimate, label: string,
  onBeforeReload?: () => Promise<void>) {
  const status = ui.screen.getByTestId("estimate-page-toolbar-autosave-status");
  const beforeAck = await readEstimate(ui.browser, ids.versionId);
  let afterAck: ArmyEstimate | null = null;
  const startedAt = Date.now();
  // A structural write can already be acknowledged by the batch. Flush only a pending edit.
  try {
    if ((await status.textContent())?.trim() === "En attente") await expectEditorSavedByShortcut(ui);
    await expect(status).toHaveText(/^(À jour|Sauvegardé)$/);
    afterAck = await readEstimate(ui.browser, ids.versionId);
  } finally {
    await recordEvidence(army, `${label}-reload-ack`, {
      ...ids, badge: await status.textContent(), elapsedMs: Date.now() - startedAt,
      trigger: "ControlOrMeta+S while pending", beforeAck, afterAck,
    });
  }
  let nativeDialogs = 0;
  const stopDialogObservation = await ui.browser.onDialog(async (dialog) => {
    nativeDialogs++;
    // Complete this requested reload for diagnosis; zero is still required.
    await dialog.accept();
  });
  try {
    await onBeforeReload?.();
    await ui.browser.reload();
  } finally {
    await stopDialogObservation();
    await recordEvidence(army, `${label}-reload-dialogs`, { ...ids, nativeDialogs });
  }
  expect(nativeDialogs, "An acknowledged editor must not trigger a native dialog on reload").toBe(0);
  await expect(grid(ui)).toBeVisible();
}

async function selectedIds(ui: Ui) {
  return ui.browser.evaluate(() => Array.from(document.querySelectorAll<HTMLInputElement>(
    '[data-testid="estimate-line-checkbox"]:checked',
  )).map((checkbox) => checkbox.closest("[data-estimate-item-id]")?.getAttribute("data-estimate-item-id"))
    .filter((id): id is string => Boolean(id)).sort());
}

async function expectSelection(ui: Ui, ids: string[]) {
  await expect.poll(() => selectedIds(ui)).toEqual([...ids].sort());
}

async function activeCellId(ui: Ui) {
  return ui.browser.evaluate(() => document.activeElement?.closest("[data-cell-id]")?.getAttribute("data-cell-id") ?? null);
}

async function caret(ui: Ui) {
  return ui.browser.evaluate(() => document.activeElement instanceof HTMLInputElement ? document.activeElement.selectionStart : null);
}

async function observeKeyboardDrag(ui: Ui, army: ArmyState, ids: OwnedEstimate) {
  // KeyboardSensor defers its native listener after drag activation. Observe
  // that registration while forwarding all native calls and keys unchanged.
  await ui.browser.evaluate(() => {
    const registrations: Array<{ action: string; listener: string; at: number }> = [];
    const events: Array<{ code: string; at: number; defaultPrevented: boolean }> = [];
    const installed = new Set<EventListenerOrEventListenerObject>();
    const originalAdd = document.addEventListener;
    const originalRemove = document.removeEventListener;
    document.addEventListener = function (this: Document, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      const result = Reflect.apply(originalAdd, this, [type, listener, options]);
      if (type === "keydown") {
        const name = typeof listener === "function" ? listener.name : "object";
        registrations.push({ action: "add", listener: name, at: performance.now() });
        if (listener && name === "bound handleKeyDown") installed.add(listener);
      }
      return result;
    } as Document["addEventListener"];
    document.removeEventListener = function (this: Document, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
      const result = Reflect.apply(originalRemove, this, [type, listener, options]);
      if (type === "keydown") {
        registrations.push({ action: "remove", listener: typeof listener === "function" ? listener.name : "object", at: performance.now() });
        if (listener) installed.delete(listener);
      }
      return result;
    } as Document["removeEventListener"];
    const onKey = (event: KeyboardEvent) => {
      if (["Space", "ArrowDown"].includes(event.code)) events.push({ code: event.code, at: performance.now(), defaultPrevented: event.defaultPrevented });
    };
    window.addEventListener("keydown", onKey);
    (window as unknown as { __armyLegacyDndAudit: { ready: () => boolean; read: () => string; restore: () => void } }).__armyLegacyDndAudit = {
      ready: () => installed.size > 0,
      read: () => JSON.stringify({ registrations, events }),
      restore: () => {
        document.addEventListener = originalAdd;
        document.removeEventListener = originalRemove;
        window.removeEventListener("keydown", onKey);
      },
    };
    return null;
  });
  return {
    waitForReady: async () => {
      await expect.poll(() => ui.browser.evaluate(() =>
        (window as unknown as { __armyLegacyDndAudit?: { ready: () => boolean } }).__armyLegacyDndAudit?.ready() ?? false),
      { message: "KeyboardSensor must install its real keydown listener before the one ArrowDown is sent" }).toBe(true);
    },
    finish: async () => {
      const raw = await ui.browser.evaluate(() => {
        const observed = window as unknown as { __armyLegacyDndAudit?: { read: () => string; restore: () => void } };
        const audit = observed.__armyLegacyDndAudit;
        if (!audit) return null;
        try { return audit.read(); } finally { audit.restore(); delete observed.__armyLegacyDndAudit; }
      });
      await recordEvidence(army, "lep05-keyboard-native-diagnostics", { ...ids, observed: raw ? JSON.parse(raw) : null });
    },
  };
}

armyTest("LEP01 keyboard navigation and Enter create exactly one persisted line with add undo and redo", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const errorKey = `${army.runPrefix}-LEP01-errors`;
    const diagnosticsKey = `${errorKey}-diagnostics`;
    await browser.addInitScript(({ key, diagnosticsKey }) => {
      if (!/^https?:$/.test(location.protocol)) return;
      const counts = () => JSON.parse(sessionStorage.getItem(key) ?? "{}") as Record<string, number>;
      type SafeError = { type: string; name: string | null; code: string | number | null; status: number | null };
      type Trace = {
        stage: string; stages: Array<{ stage: string; at: number }>;
        events: Array<{ at: number; stage: string; kind: string; classification: string; reactCode: number | null; first: SafeError; detail: SafeError | null }>;
        unknown: number; dropped: number;
      };
      const readTrace = () => JSON.parse(sessionStorage.getItem(diagnosticsKey) ??
        '{"stage":"fixture","stages":[],"events":[],"unknown":0,"dropped":0}') as Trace;
      // Only labels from these source literals are retained. Trailing values,
      // unknown messages, URLs, payloads and stacks never enter this trace.
      const prefixes: Array<[string, string]> = [
        ["Impossible de restaurer l'ordre exact après annulation de suppression.", "undo-delete-order"],
        ["Impossible de charger les apprentissages de suggestions.", "load-suggestion-learnings"],
        ["Impossible d'enregistrer le feedback de suggestion.", "save-suggestion-feedback"],
        ["Impossible d'envoyer les corrections de suggestion.", "send-suggestion-corrections"],
        ["Impossible de rafraichir le jeton de version après insertion d'ouvrage.", "refresh-assembly-insert"],
        ["Impossible de rafraichir le jeton de version après reinsertion d'ouvrage.", "refresh-assembly-reinsert"],
        ["Impossible de rafraichir le jeton de version après insertion de template.", "refresh-template-insert"],
        ["Impossible de rafraichir le jeton de version après reinsertion de template.", "refresh-template-reinsert"],
        ["Impossible de rafraichir le jeton de version après duplication de section.", "refresh-section-duplicate"],
        ["Erreur lors du chargement des comparaisons fournisseur pour l'export.", "load-export-supplier-comparisons"],
        ["Erreur lors de l'export CSV.", "export-csv"],
        ["Save as assembly failed:", "save-assembly-failed"],
        ["Save as assembly error:", "save-assembly-error"],
        ["useToast called without ToastProvider. Toasts will be ignored.", "missing-toast-provider"],
      ];
      const property = (value: unknown, name: string): unknown => {
        if ((typeof value !== "object" || value === null) && typeof value !== "function") return undefined;
        try { return Reflect.get(value as object, name); } catch { return undefined; }
      };
      const metadata = (value: unknown): SafeError => {
        const name = property(value, "name"), code = property(value, "code"), status = property(value, "status");
        return {
          type: value === null ? "null" : typeof value,
          name: typeof name === "string" && ["Error", "TypeError", "AbortError"].includes(name) ? name : null,
          code: typeof code === "string" && ["VERSION_CONFLICT", "ESTIMATE_BATCH_STALE", "ESTIMATE_BATCH_CONTEXT_CHANGED"].includes(code)
            ? code : typeof code === "number" && [0, 18, 20].includes(code) ? code : null,
          status: typeof status === "number" && [400, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503, 504].includes(status) ? status : null,
        };
      };
      const count = (kind: string, first: unknown, detail?: unknown) => {
        const current = counts();
        current[kind] = (current[kind] ?? 0) + 1;
        sessionStorage.setItem(key, JSON.stringify(current));
        const trace = readTrace();
        const message = kind === "console.error" ? typeof first === "string" ? first : property(first, "message") : undefined;
        const known = typeof message === "string" ? prefixes.find(([prefix]) => message.startsWith(prefix))?.[1] : undefined;
        const react = typeof message === "string" ? /^(?:Error: )?Minified React error #(\d{1,5})\b/u.exec(message) : null;
        const classification = known ?? (react ? "react-minified" : "unknown");
        if (classification === "unknown") trace.unknown++;
        if (trace.events.length < 16) trace.events.push({
          at: Date.now(), stage: trace.stage, kind, classification,
          reactCode: react ? Number(react[1]) : null, first: metadata(first), detail: detail === undefined ? null : metadata(detail),
        });
        else trace.dropped++;
        sessionStorage.setItem(diagnosticsKey, JSON.stringify(trace));
      };
      const originalError = console.error.bind(console);
      console.error = (...args: unknown[]) => {
        try { count("console.error", args[0], args[1]); } finally { originalError(...args); }
      };
      window.addEventListener("error", (event) => count("error", event.error));
      window.addEventListener("unhandledrejection", (event) => count("unhandledrejection", event.reason));
    }, { key: errorKey, diagnosticsKey });
    const markStage = async (stage: "fixture" | "wizard" | "api-seed" | "open" | "navigation" | "create" | "undo" | "redo" | "ack" | "reload") => {
      await browser.evaluate(({ key, stage }) => {
        const trace = JSON.parse(sessionStorage.getItem(key) ?? '{"stages":[],"events":[],"unknown":0,"dropped":0}') as {
          stage: string; stages: Array<{ stage: string; at: number }>;
        };
        trace.stage = stage;
        if (trace.stages.length < 16) trace.stages.push({ stage, at: Date.now() });
        sessionStorage.setItem(key, JSON.stringify(trace));
        return null;
      }, { key: diagnosticsKey, stage });
    };
    const { ids, lines } = await prepare(ui, army, "LEP01", 2, markStage);
    await markStage("open");
    await openSeededEditor(ui, ids);
    await markStage("navigation");
    const firstTitle = row(ui, lines[0].id).getByTestId("estimate-line-title-input");
    const sectionTitle = row(ui, lines[0].parent_id!).getByTestId("estimate-section-title-input");
    await sectionTitle.focus();
    await sectionTitle.press("Tab");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[0].id}::title`);
    await firstTitle.click();
    await firstTitle.press("Tab");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[0].id}::quantity`);
    await browser.keyboard.press("Shift+Tab");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[0].id}::title`);
    await browser.keyboard.press("Enter");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[1].id}::title`);
    await browser.keyboard.press("Escape");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[1].id}::title`);

    await cell(ui, lines[0].id, "quantity").focus();
    // Native focus can precede React's committed roving focus. Send the one
    // navigation key only after this synthetic starting cell is ready.
    await expect.poll(() => browser.evaluate((id) => {
      const target = document.querySelector<HTMLElement>(`[data-cell-id="${id}"]`);
      return { focused: target === document.activeElement, active: target?.tabIndex === 0 };
    }, `${lines[0].id}::quantity`)).toEqual({ focused: true, active: true });
    await browser.keyboard.press("ArrowDown");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[1].id}::quantity`);
    await browser.keyboard.press("ArrowUp");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[0].id}::quantity`);
    for (const line of lines) await expect(screen.getByLabel(`Quantité pour ${line.title}`, { exact: true })).toHaveValue("1");

    await firstTitle.focus();
    // On a Mac, End scrolls a page that can scroll and leaves the caret where it is: the end of the line is ⌘→ there.
    await firstTitle.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await expect.poll(() => caret(ui)).toBe(lines[0].title.length);
    await firstTitle.press("ArrowLeft");
    await expect.poll(() => caret(ui)).toBe(lines[0].title.length - 1);
    await firstTitle.press("ArrowRight");
    await expect.poll(() => caret(ui)).toBe(lines[0].title.length);

    await markStage("create");
    const before = await readEstimate(browser, ids.versionId);
    const beforeIds = before.items.filter((item) => item.item_type === "line").map((item) => item.id).sort();
    const source = before.items.find((item) => item.id === lines[0].parent_id)!;
    expect(source.parent_id).toMatch(UUID);
    const sectionIds = before.items.filter((item) => item.item_type === "section").map((item) => item.id);
    const sectionTrigger = row(ui, source.parent_id!).getByTestId("estimate-section-quick-actions-trigger");
    await sectionTrigger.focus();
    await expect(sectionTrigger).toBeFocused();
    await sectionTrigger.press("Enter");
    const addSection = screen.getByTestId("estimate-section-add-section-button", { visible: true });
    await expect(addSection).toBeVisible();
    await addSection.focus();
    await addSection.press("Enter");
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => item.item_type === "section").length).toBe(sectionIds.length + 1);
    const addedSections = (await readEstimate(browser, ids.versionId)).items
      .filter((item) => item.item_type === "section" && !sectionIds.includes(item.id));
    expect(addedSections).toHaveLength(1);
    const addedSection = addedSections[0];
    expect(addedSection.id).toMatch(UUID);
    expect(addedSection.parent_id).toBe(source.parent_id);
    // Keyboard activation leaves the first popover open. Close it before
    // opening another section's portalled menu, so its still-visible line
    // action cannot be mistaken for the new section's action during render.
    await browser.keyboard.press("Escape");
    await expect(addSection).toBeHidden();
    const trigger = row(ui, addedSection.id).getByTestId("estimate-section-quick-actions-trigger");
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await trigger.press("Enter");
    const addLine = screen.getByRole("button", "+ Ligne Sous-chapitre", { exact: true, visible: true });
    await expect(addLine).toBeVisible();
    await addLine.focus();
    await addLine.press("Enter");
    await expect(screen.getByTestId("estimate-line-row")).toHaveCount(lines.length + 1);
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => item.item_type === "line").length).toBe(lines.length + 1);
    const after = await readEstimate(browser, ids.versionId);
    const added = after.items.filter((item) => item.item_type === "line" && !beforeIds.includes(item.id));
    expect(added).toHaveLength(1);
    expect(added[0].id).toMatch(UUID);
    expect(added[0].parent_id).toBe(addedSection.id);
    for (const line of lines) expect(after.items.find((item) => item.id === line.id)?.quantity).toBe(1);
    const undoAdd = screen.getByTestId("estimate-editor-undo-button", { visible: true });
    await expect(undoAdd).toBeEnabled();
    await markStage("undo");
    await undoAdd.click();
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => item.item_type === "line").map((item) => item.id).sort()).toEqual(beforeIds);
    await expect(screen.getByTestId("estimate-line-row")).toHaveCount(lines.length);
    const redoAdd = screen.getByTestId("estimate-editor-redo-button", { visible: true });
    await expect(redoAdd).toBeEnabled();
    await markStage("redo");
    await redoAdd.click();
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => item.item_type === "line").length).toBe(lines.length + 1);
    const redone = (await readEstimate(browser, ids.versionId)).items
      .filter((item) => item.item_type === "line" && !beforeIds.includes(item.id));
    expect(redone).toHaveLength(1);
    expect(redone[0].id).toMatch(UUID);
    expect(redone[0]).toMatchObject({ title: added[0].title, parent_id: addedSection.id, position: added[0].position,
      quantity: added[0].quantity, unit_price_ht_cents: added[0].unit_price_ht_cents, h_mo: added[0].h_mo,
      k_fo: added[0].k_fo, k_mo: added[0].k_mo, line_total_ht_cents: added[0].line_total_ht_cents });
    await expect(screen.getByTestId("estimate-line-row")).toHaveCount(lines.length + 1);
    await markStage("ack");
    await reloadAcknowledgedEditor(ui, army, ids, "lep01", () => markStage("reload"));
    const reloaded = await readEstimate(browser, ids.versionId);
    expect(reloaded.items.find((item) => item.id === addedSection.id)).toMatchObject({ item_type: "section", parent_id: source.parent_id });
    expect(reloaded.items.filter((item) => item.item_type === "line")
      .map((item) => item.id).sort()).toEqual([...beforeIds, redone[0].id].sort());
    expect(reloaded.items.find((item) => item.id === redone[0].id)).toMatchObject({ title: added[0].title,
      parent_id: addedSection.id, position: added[0].position, quantity: added[0].quantity });
    const errors = await browser.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? "{}") as Record<string, number>, errorKey);
    const errorDiagnosticsRaw = await browser.evaluate((key) => sessionStorage.getItem(key), diagnosticsKey);
    const errorDiagnostics: unknown = errorDiagnosticsRaw ? JSON.parse(errorDiagnosticsRaw) : null;
    await recordEvidence(army, "lep01-error-diagnostics", { ...ids, errors, errorDiagnostics });
    await recordEvidence(army, "lep01-keyboard-persisted", {
      ...ids, inputMethod: "Tab, Shift+Tab, Enter, Escape, ArrowDown/Up, ArrowLeft/Right; Enter on real section trigger and add-line button",
      beforeIds, addedSection, added: { id: added[0].id, parentId: added[0].parent_id }, redone: redone[0], after, reloaded, errors,
    });
    expect(errors, "TI-142: this real section/line creation must not emit console.error or uncaught errors").toEqual({});
  });

async function applyBulk(ui: Ui, control: Locator, value: string, button: string) {
  await control.selectOption({ value });
  await ui.screen.getByTestId(button).click();
}

armyTest("LEP02 Shift range and bulk actions preserve exact row and resource identities after reload", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids, lines } = await prepare(ui, army, "LEP02", 4);
    const category = await apiRequest<Envelope<{ category: { id: string; name: string } }>>(browser,
      "POST", `/api/estimates/${ids.versionId}/categories`, { name: `${army.runPrefix} catégorie`, color: "#008080", position: 0 });
    expect(category.status).toBe(201);
    expect(category.body.ok).toBe(true);
    const categoryId = category.body.data.category.id;
    const labor = await apiRequest<Envelope<{ labor_role: { id: string; name: string } }>>(browser,
      "POST", `/api/estimates/${ids.versionId}/labor-roles`, { name: `${army.runPrefix} tuyauteur`, hourly_rate_cents: 4000, is_active: true, position: 0 });
    expect(labor.status).toBe(201);
    expect(labor.body.ok).toBe(true);
    const roleId = labor.body.data.labor_role.id;
    const source = (await readEstimate(browser, ids.versionId)).items.find((item) => item.id === lines[0].parent_id)!;
    const target = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${ids.versionId}/items`, {
      item_type: "section", parent_id: source.parent_id, title: `${army.runPrefix} cible`,
    });
    expect(target.status).toBe(201);
    expect(target.body.ok).toBe(true);
    const targetId = target.body.data.item.id;
    for (const id of [categoryId, roleId, targetId]) expect(id).toMatch(UUID);
    await openSeededEditor(ui, ids);

    // Control+click opens the native context menu on macOS; the SDK resolves
    // the platform's additive selection modifier (Meta on Mac, Control elsewhere).
    await select(ui, lines[0]).click({ modifiers: ["ControlOrMeta"] });
    await select(ui, lines[2]).click({ modifiers: ["ControlOrMeta"] });
    await expectSelection(ui, [lines[0].id, lines[2].id]);
    await select(ui, lines[2]).press("Escape");
    await expectSelection(ui, []);
    await select(ui, lines[0]).click();
    await select(ui, lines[2]).click({ modifiers: ["Shift"] });
    await expectSelection(ui, lines.slice(0, 3).map((line) => line.id));
    await select(ui, lines[0]).press("ControlOrMeta+a");
    await expectSelection(ui, lines.map((line) => line.id));
    await select(ui, lines[0]).press("Escape");
    await expectSelection(ui, []);

    const selected = lines.slice(0, 2);
    for (const line of selected) await select(ui, line).check();
    const selectedLineIds = selected.map((line) => line.id);
    await expectSelection(ui, selectedLineIds);
    const bar = screen.getByTestId("estimate-editor-bulk-selection-bar");
    await expect(bar).toBeVisible();
    await bar.getByText("Modifier les attributs", { exact: true }).click();
    await screen.getByLabel("Majoration MO en pourcentage", { exact: true }).fill("150");
    await screen.getByTestId("estimate-editor-bulk-majoration-apply-button").click();
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => selectedLineIds.includes(item.id)).map((item) => [item.id, item.h_mo_majoration]).sort())
      .toEqual(selectedLineIds.map((id) => [id, 1.5]).sort());
    await applyBulk(ui, bar.getByLabel("Catégorie", { exact: true }), categoryId, "estimate-editor-bulk-category-apply-button");
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => selectedLineIds.includes(item.id)).map((item) => [item.id, item.category_id]).sort())
      .toEqual(selectedLineIds.map((id) => [id, categoryId]).sort());
    await applyBulk(ui, bar.getByLabel("Rôle de main-d’œuvre", { exact: true }), roleId, "estimate-editor-bulk-labor-role-apply-button");
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => selectedLineIds.includes(item.id)).map((item) => [item.id, item.labor_role_id]).sort())
      .toEqual(selectedLineIds.map((id) => [id, roleId]).sort());
    await expectSelection(ui, selectedLineIds);

    await applyBulk(ui, bar.getByLabel("Déplacer les lignes sélectionnées vers", { exact: true }), targetId,
      "estimate-editor-bulk-move-apply-button");
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => selectedLineIds.includes(item.id)).map((item) => [item.id, item.parent_id]).sort())
      .toEqual(selectedLineIds.map((id) => [id, targetId]).sort());
    const changed = await readEstimate(browser, ids.versionId);
    for (const line of selected) expect(changed.items.find((item) => item.id === line.id)).toMatchObject({
      parent_id: targetId, h_mo_majoration: 1.5, category_id: categoryId, labor_role_id: roleId,
    });
    for (const line of lines.slice(2)) expect(changed.items.find((item) => item.id === line.id)).toMatchObject({
      parent_id: line.parent_id, h_mo_majoration: 1, category_id: null, labor_role_id: null,
    });
    await reloadAcknowledgedEditor(ui, army, ids, "lep02-move");
    const reloaded = await readEstimate(browser, ids.versionId);
    for (const line of selected) expect(reloaded.items.find((item) => item.id === line.id)).toMatchObject({
      parent_id: targetId, h_mo_majoration: 1.5, category_id: categoryId, labor_role_id: roleId,
    });
    for (const line of selected) await select(ui, line).check();
    await expectSelection(ui, selectedLineIds);
    await select(ui, selected[0]).focus();
    await browser.keyboard.press("Delete");
    const dialog = screen.getByRole("dialog", "Confirmer la suppression", { exact: true });
    await expect(dialog).toBeVisible();
    // The selected rows must still exist before confirmation.
    expect((await readEstimate(browser, ids.versionId)).items.filter((item) => item.item_type === "line")
      .map((item) => item.id).sort()).toEqual(lines.map((line) => line.id).sort());
    await dialog.getByRole("button", "Supprimer", { exact: true }).click();
    const retainedIds = lines.slice(2).map((line) => line.id).sort();
    await expect.poll(async () => (await readEstimate(browser, ids.versionId)).items
      .filter((item) => item.item_type === "line").map((item) => item.id).sort()).toEqual(retainedIds);
    await expect(dialog).toBeHidden();
    await expectSelection(ui, []);
    await expect(screen.getByTestId("estimate-editor-undo-button", { visible: true })).toBeEnabled();
    await reloadAcknowledgedEditor(ui, army, ids, "lep02-delete");
    const afterDeletion = await readEstimate(browser, ids.versionId);
    expect(afterDeletion.items.filter((item) => item.item_type === "line").map((item) => item.id).sort()).toEqual(retainedIds);
    // The two unselected fixture lines each retain 1 × 10 EUR, no labor role,
    // and 20% VAT. The document sale coefficient is 1.30. A stale pre-deletion footer must fail even if the badge says saved.
    for (const line of lines.slice(2)) expect(afterDeletion.items.find((item) => item.id === line.id)).toMatchObject({
      parent_id: line.parent_id, quantity: 1, unit_price_ht_cents: 1000, h_mo: 1, h_mo_majoration: 1,
      category_id: null, labor_role_id: null, line_total_ht_cents: 1300, line_tax_cents: 260, line_total_ttc_cents: 1560,
    });
    expect([afterDeletion.version.total_ht_cents, afterDeletion.version.total_tax_cents, afterDeletion.version.total_ttc_cents])
      .toEqual([2600, 520, 3120]);
    await recordEvidence(army, "lep02-selection-bulk-reloaded", {
      ...ids, selectedLineIds, retainedIds, categoryId, roleId, sourceSectionId: source.id, targetSectionId: targetId,
      methods: ["ControlOrMeta click", "Shift range", "ControlOrMeta+A", "Escape", "Delete then explicit confirmation"],
      expectedAfterDeletionTotals: [2600, 520, 3120],
      changed, reloaded, afterDeletion,
    });
  });

armyTest("LEP03 automatic title save reaches the saved badge and survives leave and reopen without a manual save", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids, lines } = await prepare(ui, army, "LEP03", 1);
    await openSeededEditor(ui, ids);
    const lineId = lines[0].id;
    const updatedTitle = `${army.runPrefix} autosave sans raccourci`;
    const title = row(ui, lineId).getByTestId("estimate-line-title-input");
    const status = screen.getByTestId("estimate-page-toolbar-autosave-status");
    const startedAt = Date.now();
    await title.fill(updatedTitle);
    await title.press("Tab");
    await expect(status).toHaveText("En attente");
    let observed: ArmyEstimate | null = null;
    let readConflictCount = 0;
    try {
      // Product cadence, not a sleep: AUTOSAVE_DEBOUNCE_MS and MAX_WAIT_MS
      // are 60_000 in useEstimateEditorSyncController.types.ts, used by
      // useEstimateEditorAutoSave. The existing save oracle allows 90 seconds.
      await expect.poll(async () => {
        const response = await apiRequest<Envelope<{ version: ArmyEstimate["version"]; items: ArmyItem[] }>>(
          browser, "GET", `/api/estimates/${ids.versionId}`);
        if (response.status === 409 && response.body.error?.code === "VERSION_CONFLICT") {
          readConflictCount++;
          return null;
        }
        expect(response.status).toBe(200);
        expect(response.body.ok).toBe(true);
        observed = { project: response.body.data.version.estimate_projects, ...response.body.data };
        return observed.items.find((item) => item.id === lineId)?.title ?? null;
      }, { timeout: 90_000, intervals: [1000], message: "The automatic save must persist this exact line title without Ctrl+S or a manual save." })
        .toBe(updatedTitle);
      await expect(status).toHaveText("Sauvegardé");
    } finally {
      await recordEvidence(army, "lep03-autosave-observed", {
        ...ids, lineId, expectedTitle: updatedTitle, elapsedMs: Date.now() - startedAt,
        trigger: "title edit and blur only", readConflictCount, actual: observed, badge: await status.textContent(),
      });
    }
    // The trail the member sees: the ribbon's own, at the start of its top bar, at every width.
    const breadcrumb = screen.getByRole("navigation", /^Fil d'Ariane/).getByRole("link").last();
    await breadcrumb.click();
    await expect(browser).not.toHaveURL(`/dashboard/estimates/${ids.versionId}/edit`);
    await app.open(`/dashboard/estimates/${ids.versionId}/edit`);
    await expect(grid(ui)).toBeVisible();
    await expect(row(ui, lineId).getByTestId("estimate-line-title-input")).toHaveValue(updatedTitle);
    const reloaded = await readEstimate(browser, ids.versionId);
    expect(reloaded.items.find((item) => item.id === lineId)?.title).toBe(updatedTitle);
    expect(reloaded.items.filter((item) => item.item_type === "line").map((item) => item.id)).toEqual([lineId]);
    await recordEvidence(army, "lep03-autosave-reopened", { ...ids, lineId, expectedTitle: updatedTitle, reloaded });
  });

armyTest("LEP04 computed cells remain read-only and keyboard replacement, local undo and Enter commit preserve the exact line", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids, lines } = await prepare(ui, army, "LEP04", 2);
    await openSeededEditor(ui, ids);
    const line = lines[0];
    const before = await readEstimate(browser, ids.versionId);
    const original = before.items.find((item) => item.id === line.id)!;
    // Engine 3 (asserted by prepare): the PU cell imposes a typed PU (PU imposé); the total stays computed.
    const pu = screen.getByLabel(`Prix de vente unitaire HT pour ${line.title}`, { exact: true });
    await expect(pu).toBeEnabled();
    await expect(pu).not.toHaveAttribute("readonly");
    await expect(pu).not.toHaveAttribute("aria-readonly", "true");
    const puBefore = await pu.inputValue();
    const totalBefore = await cell(ui, line.id, "line_total_ht").textContent();
    expect(puBefore.trim().length).toBeGreaterThan(0);
    expect(totalBefore?.trim().length).toBeGreaterThan(0);

    // Expert mode automatically selects Standard, whose last cost column is
    // K MO, followed by the PU cell and the focusable read-only total gridcell.
    await cell(ui, line.id, "k_mo").focus();
    await browser.keyboard.press("Tab");
    await expect.poll(() => activeCellId(ui)).toBe(`${line.id}::pu_ht`);
    // Typing replaces the PU like any editable cell; Escape abandons it and imposes nothing.
    await browser.keyboard.press("9");
    await expect(pu).toBeFocused();
    await expect(pu).toHaveValue("9");
    await pu.press("Escape");
    await expect(pu).toHaveValue(puBefore);
    await cell(ui, line.id, "pu_ht").focus();
    await browser.keyboard.press("Tab");
    await expect.poll(() => activeCellId(ui)).toBe(`${line.id}::line_total_ht`);
    await browser.keyboard.press("9");
    await expect(cell(ui, line.id, "line_total_ht")).toHaveText(totalBefore!);
    await expect(pu).toHaveValue(puBefore);

    const title = row(ui, line.id).getByTestId("estimate-line-title-input");
    // Spreadsheet contract: a double click edits in place, the text is kept
    // and the caret sits at its end (typing on a selected cell replaces it).
    await title.dblclick();
    await expect(title).toBeFocused();
    await expect.poll(() => browser.evaluate(() => {
      const editor = document.activeElement;
      return editor instanceof HTMLInputElement ? [editor.selectionStart, editor.selectionEnd, editor.value.length] : null;
    })).toEqual([line.title.length, line.title.length, line.title.length]);
    await expect(title).toHaveValue(line.title);
    await title.press("Escape");
    await cell(ui, line.id, "title").focus();
    await browser.keyboard.press("R");
    await expect(title).toBeFocused();
    await expect(title).toHaveValue("R");
    await title.press("Escape");
    await expect(title).toHaveValue(line.title);
    await cell(ui, line.id, "title").focus();
    await browser.keyboard.press("F2");
    await expect(title).toBeFocused();
    await title.press("ControlOrMeta+a");
    await title.press("N");
    await expect(title).toHaveValue("N");
    await title.press("ControlOrMeta+z");
    await expect(title).toHaveValue(line.title);
    const updatedTitle = `${army.runPrefix} LEP04 validée par Entrée`;
    await title.fill(updatedTitle);
    await title.press("Enter");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[1].id}::title`);
    await expect(title).toHaveValue(updatedTitle);
    // LEP03 owns the automatic cadence oracle. Here the existing manual flush
    // keeps the Enter/inline journey bounded while proving its committed value.
    await saveLineEditsWithShortcut(ui, ids.versionId, updatedTitle, army);
    const saved = await waitForAutoSave(ui, ids.versionId,
      (snapshot) => snapshot.items.find((item) => item.id === line.id)?.title === updatedTitle, army);
    const numericView = (item: ArmyItem) => ({
      quantity: item.quantity, purchase: item.unit_price_ht_cents, hMo: item.h_mo,
      pu: item.pu_ht_cents, imposedPu: item.imposed_pu_ht_cents ?? null, ht: item.line_total_ht_cents, tax: item.line_tax_cents, ttc: item.line_total_ttc_cents,
    });
    expect(numericView(saved.items.find((item) => item.id === line.id)!)).toEqual(numericView(original));
    const untouched = saved.items.find((item) => item.id === lines[1].id)!;
    const originalUntouched = before.items.find((item) => item.id === lines[1].id)!;
    expect(untouched).toMatchObject({ id: originalUntouched.id, title: originalUntouched.title,
      parent_id: originalUntouched.parent_id, position: originalUntouched.position });
    expect(numericView(untouched)).toEqual(numericView(originalUntouched));
    await browser.reload();
    await expect(grid(ui)).toBeVisible();
    await expect(row(ui, line.id).getByTestId("estimate-line-title-input")).toHaveValue(updatedTitle);
    const reloaded = await readEstimate(browser, ids.versionId);
    expect(reloaded.items.find((item) => item.id === line.id)?.title).toBe(updatedTitle);
    expect(numericView(reloaded.items.find((item) => item.id === line.id)!)).toEqual(numericView(original));
    expect(reloaded.items.filter((item) => item.item_type === "line").map((item) => item.id).sort())
      .toEqual(lines.map((item) => item.id).sort());
    await recordEvidence(army, "lep04-inline-readonly-reloaded", {
      ...ids, lineId: line.id, expectedTitle: updatedTitle, original,
      readOnly: { puBefore, totalBefore, keys: ["9 then Escape on the v3 PU cell imposes nothing", "9 on total cell"] },
      editKeys: ["double-click edits with the caret after the kept title", "R replaces from gridcell", "Escape restores", "F2", "ControlOrMeta+A then N", "ControlOrMeta+Z restores edit initial value", "Enter commits and moves down"],
      saved, reloaded,
    });
  });

armyTest("LEP05 keyboard drag, undo and redo persist the exact sibling order and positions after reload", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids, lines } = await prepare(ui, army, "LEP05", 3);
    await openSeededEditor(ui, ids);
    const parentId = lines[0].parent_id!;
    const originalIds = lines.map((item) => item.id);
    const movedIds = [lines[1].id, lines[0].id, lines[2].id];
    const before = await readEstimate(browser, ids.versionId);
    const slots = before.items.filter((item) => item.parent_id === parentId)
      .sort((left, right) => left.position - right.position).map((item) => item.position);
    expect(slots).toHaveLength(3);
    expect(new Set(slots).size).toBe(3);
    const domOrder = () => browser.evaluate(() => Array.from(document.querySelectorAll(
      '[data-testid="estimate-line-row"][data-estimate-item-id]',
    )).map((element) => element.getAttribute("data-estimate-item-id")));
    const placement = (snapshot: ArmyEstimate) => snapshot.items.filter((item) => item.parent_id === parentId)
      .sort((left, right) => left.position - right.position)
      .map((item) => ({ id: item.id, parentId: item.parent_id, position: item.position }));
    const expectedPlacement = (order: string[]) => order.map((id, index) => ({ id, parentId, position: slots[index] }));
    const observations: Array<{ step: string; expected: unknown; actual: unknown; domOrder: unknown }> = [];
    const assertOrder = async (step: string, expected: string[]) => {
      try {
        await expect.poll(domOrder).toEqual(expected);
        await expect.poll(async () => placement(await readEstimate(browser, ids.versionId)), { timeout: 30_000, intervals: [500] })
          .toEqual(expectedPlacement(expected));
      } finally {
        observations.push({ step, expected: expectedPlacement(expected), actual: placement(await readEstimate(browser, ids.versionId)), domOrder: await domOrder() });
        await recordEvidence(army, "lep05-keyboard-reorder-observations", { ...ids, parentId, observations });
      }
    };
    await assertOrder("initial", originalIds);
    const handle = row(ui, lines[0].id).getByRole("button", "Glisser pour réordonner", { exact: true });
    const dragObservation = await observeKeyboardDrag(ui, army, ids);
    try {
      await handle.focus();
      await handle.press("Space");
      await expect(handle).toHaveAttribute("aria-pressed", "true");
      // KeyboardSensor starts before it installs its keydown listener and before
      // DndContext measures droppable rectangles. Its initial collision proves
      // those rectangles are ready; sending ArrowDown at aria-pressed alone can
      // lose that key. This is readiness, not the reorder's business oracle.
      await expect(screen.getByRole("status").filter({ hasText: `was moved over droppable area ${lines[0].id}` })).toBeAttached();
      await dragObservation.waitForReady();
      await browser.keyboard.press("ArrowDown");
      await expect.poll(() => browser.evaluate((id) => {
        const movingRow = document.querySelector(`[data-estimate-item-id="${id}"]`);
        if (!movingRow) return null;
        const transform = getComputedStyle(movingRow).transform;
        return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
      }, lines[0].id), { message: "ArrowDown must move the actual dragged row before Space drops it" }).toBeGreaterThan(0);
      // That transform comes from the move render. dnd-kit commits the new drop
      // target (`over`, read on drop) in a later Scheduler task and announces it
      // here; a Space sent before that commit drops the row on its own slot
      // (TI-668). Sibling displacement, what a user sees, lands in that commit.
      await expect(screen.getByRole("status").filter({ hasText: `was moved over droppable area ${lines[1].id}` })).toBeAttached();
      await browser.keyboard.press("Space");
      await expect(handle).not.toHaveAttribute("aria-pressed", "true");
      await assertOrder("keyboard drag", movedIds);
    } finally {
      await dragObservation.finish();
    }
    const undo = screen.getByTestId("estimate-editor-undo-button", { visible: true });
    await expect(undo).toBeEnabled();
    await undo.click();
    await assertOrder("undo", originalIds);
    const redo = screen.getByTestId("estimate-editor-redo-button", { visible: true });
    await expect(redo).toBeEnabled();
    await redo.click();
    await assertOrder("redo", movedIds);
    await expect(undo).toBeEnabled();
    await reloadAcknowledgedEditor(ui, army, ids, "lep05");
    await assertOrder("reload", movedIds);
    const reloaded = await readEstimate(browser, ids.versionId);
    const inputs = (item: ArmyItem) => [item.title, item.quantity, item.unit_price_ht_cents, item.h_mo,
      item.h_mo_majoration, item.k_fo, item.k_mo, item.line_total_ht_cents, item.line_tax_cents, item.line_total_ttc_cents];
    for (const line of lines) expect(inputs(reloaded.items.find((item) => item.id === line.id)!))
      .toEqual(inputs(before.items.find((item) => item.id === line.id)!));
    expect([reloaded.version.total_ht_cents, reloaded.version.total_tax_cents, reloaded.version.total_ttc_cents])
      .toEqual([before.version.total_ht_cents, before.version.total_tax_cents, before.version.total_ttc_cents]);
    await recordEvidence(army, "lep05-keyboard-reorder-reloaded", {
      ...ids, parentId, inputMethod: "Space, ArrowDown, Space on the real drag handle", originalIds, movedIds, slots, observations, reloaded,
    });
  });

armyTest("LEP06 abandoned suggestion-learning failures do not report errors while active failures remain reported", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids } = await prepare(ui, army, "LEP06", 1);
    const before = await readEstimate(browser, ids.versionId);
    const learningPath = `/api/estimates/${ids.versionId}/suggestion-learning`;
    const learningUrl = new URL(learningPath, app.baseUrl!).href;
    const phaseKey = `${army.runPrefix}-LEP06-phase`;
    type Observation = {
      documentStartedAt: number; phase: string;
      fetches: { started: number; rejected: number; resolved: number; withSignal: number; signalAborts: number };
      errors: Record<string, number>; events: Array<{ kind: string; name: string | null }>; dropped: number;
    };
    type AuditWindow = Window & { __armyLearningFailureAudit?: { read: () => Observation; restore: () => void } };
    await browser.addInitScript(({ path, phaseKey }) => {
      const observed = window as AuditWindow;
      const state: Observation = {
        documentStartedAt: performance.timeOrigin, phase: sessionStorage.getItem(phaseKey) ?? "unset",
        fetches: { started: 0, rejected: 0, resolved: 0, withSignal: 0, signalAborts: 0 }, errors: {}, events: [], dropped: 0,
      };
      const record = (kind: string, error: unknown) => {
        state.errors[kind] = (state.errors[kind] ?? 0) + 1;
        const name = error instanceof Error && ["Error", "TypeError", "AbortError"].includes(error.name) ? error.name : null;
        if (state.events.length < 8) state.events.push({ kind, name });
        else state.dropped++;
      };
      const originalFetch = window.fetch;
      const originalError = console.error;
      const signalListeners: Array<{ signal: AbortSignal; listener: () => void }> = [];
      window.fetch = function (this: Window, input, init) {
        const url = input instanceof Request ? input.url : String(input);
        const isLearning = new URL(url, location.href).pathname === path &&
          (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase() === "GET";
        const result = Reflect.apply(originalFetch, this, [input, init]) as Promise<Response>;
        if (!isLearning) return result;
        state.fetches.started++;
        const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
        if (signal) {
          state.fetches.withSignal++;
          const onAbort = () => {
            state.fetches.signalAborts++;
            if (state.events.length < 8) state.events.push({ kind: "signal-abort", name: null });
            else state.dropped++;
          };
          if (signal.aborted) onAbort();
          else { signal.addEventListener("abort", onAbort, { once: true }); signalListeners.push({ signal, listener: onAbort }); }
        }
        return result.then((response) => { state.fetches.resolved++; return response; },
          (error: unknown) => { state.fetches.rejected++; throw error; });
      };
      console.error = function (this: Console, ...args: unknown[]) {
        record(args[0] === "Impossible de charger les apprentissages de suggestions." ? "learning" : "console-other", args[1]);
        Reflect.apply(originalError, this, args);
      };
      const onError = (event: ErrorEvent) => record("error", event.error);
      const onRejection = (event: PromiseRejectionEvent) => record("unhandledrejection", event.reason);
      window.addEventListener("error", onError);
      window.addEventListener("unhandledrejection", onRejection);
      observed.__armyLearningFailureAudit = {
        read: () => state,
        restore: () => {
          window.fetch = originalFetch;
          console.error = originalError;
          window.removeEventListener("error", onError);
          window.removeEventListener("unhandledrejection", onRejection);
          for (const { signal, listener } of signalListeners) signal.removeEventListener("abort", listener);
          delete observed.__armyLearningFailureAudit;
        },
      };
    }, { path: learningPath, phaseKey });
    await browser.evaluate((key) => { sessionStorage.setItem(key, "active"); return null; }, phaseKey);

    let phase: "active" | "abandoned" = "active";
    const held = { active: 0, abandoned: 0 }, aborted = { active: 0, abandoned: 0 };
    let releaseActive!: () => void, releaseAbandoned!: () => void;
    const activeGate = new Promise<void>((resolve) => { releaseActive = resolve; });
    const abandonedGate = new Promise<void>((resolve) => { releaseAbandoned = resolve; });
    // Deliberate transport failures expose the real loader's catch. No payload,
    // result, session or application state is replaced; other requests run normally.
    await browser.route(learningUrl, async (route) => {
      if (route.request.method !== "GET") { await route.fallback(); return; }
      const requestPhase = phase;
      held[requestPhase]++;
      if (held[requestPhase] !== 1) throw new Error("LEP06 requires exactly one learning request per phase.");
      await (requestPhase === "active" ? activeGate : abandonedGate);
      await route.abort();
      aborted[requestPhase]++;
    });
    const observe = async () => browser.evaluate(async () => {
      // A browser frame follows the fetch rejection's microtasks, including the
      // application's catch; a zero count before that delivery would prove nothing.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return (window as AuditWindow).__armyLearningFailureAudit?.read() ?? null;
    });
    let active: Observation | null = null, atDeparture: Observation | null = null, abandoned: Observation | null = null;
    try {
      await Promise.all([
        openSeededEditor(ui, ids),
        (async () => {
          await expect.poll(() => held.active).toBe(1);
          await expect(screen.getByText("Chargement du chiffrage…", { exact: true })).toBeVisible();
          releaseActive();
        })(),
      ]);
      active = await observe();
      await recordEvidence(army, "lep06-active-learning-failure", { ...ids, held: held.active, aborted: aborted.active, observation: active });
      expect(active, "An active learning failure must remain reported before checking abandoned reads").toMatchObject({
        phase: "active", fetches: { started: 1, rejected: 1, resolved: 0 }, errors: { learning: 1 }, dropped: 0,
      });
      expect(active?.errors).toEqual({ learning: 1 });
      expect(active?.events).toHaveLength(1);
      expect(active?.fetches.signalAborts, "An active read is not cancelled to suppress its failure").toBe(0);
      expect(aborted.active).toBe(1);
      await expect(grid(ui)).toBeVisible();
      await expect(screen.getByLabel(`Quantité pour ${before.items.find((item) => item.item_type === "line")!.title}`, { exact: true })).toHaveValue("1");

      await browser.evaluate((key) => {
        (window as AuditWindow).__armyLearningFailureAudit?.restore();
        sessionStorage.setItem(key, "abandoned");
        return null;
      }, phaseKey);
      phase = "abandoned";
      const unlock = await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`);
      expect(unlock.status).toBe(200);
      await browser.reload();
      await expect.poll(() => held.abandoned).toBe(1);
      await expect(screen.getByText("Chargement du chiffrage…", { exact: true })).toBeVisible();
      const documentStartedAt = await browser.evaluate(() => performance.timeOrigin);
      // DashboardShell keeps its global navigation outside the editor skeleton, in the rail the editor starts folded.
      await showLeftColumns(screen);
      await screen.getByRole("navigation", "Navigation globale", { exact: true })
        .getByRole("link", "Affaires", { exact: true }).click();
      await expect(browser).toHaveURL("/dashboard/affaires");
      await expect(screen.getByRole("heading", "Affaires", { exact: true })).toBeVisible();
      expect(await browser.evaluate(() => performance.timeOrigin), "The real Next Link must navigate within the same document").toBe(documentStartedAt);
      await expect(screen.getByText("Chargement du chiffrage…", { exact: true })).toBeHidden();
      atDeparture = await observe();
      // Release even on the unfixed product before asserting cancellation, so
      // the late rejection and its real logger are captured in the red receipt.
      releaseAbandoned();
      await expect.poll(() => aborted.abandoned).toBe(1);
      await expect.poll(async () => (await observe())?.fetches.rejected ?? 0).toBe(1);
      abandoned = await observe();
      const after = await readEstimate(browser, ids.versionId);
      const businessItems = (estimate: ArmyEstimate) => estimate.items.map((item) => ({
        id: item.id, parentId: item.parent_id, position: item.position, title: item.title,
        quantity: item.quantity, unitPrice: item.unit_price_ht_cents, hours: item.h_mo,
      })).sort((left, right) => left.id.localeCompare(right.id));
      await recordEvidence(army, "lep06-abandoned-learning-failure", {
        ...ids, held, aborted, active, atDeparture, abandoned, sameDocument: abandoned?.documentStartedAt === documentStartedAt,
        unchangedItems: businessItems(after),
      });
      expect(businessItems(after)).toEqual(businessItems(before));
      expect(abandoned).toMatchObject({
        phase: "abandoned", documentStartedAt, fetches: { started: 1, rejected: 1, resolved: 0 }, dropped: 0,
      });
      expect(abandoned?.errors, "A rejected read from an abandoned editor must not report an error on Affaires").toEqual({});
      expect(atDeparture?.fetches, "SPA departure must cancel the actual pending learning I/O before the gate opens").toMatchObject({
        started: 1, rejected: 1, resolved: 0, withSignal: 1, signalAborts: 1,
      });
      expect(abandoned?.fetches).toMatchObject({ withSignal: 1, signalAborts: 1 });
      expect(abandoned?.events).toEqual([{ kind: "signal-abort", name: null }]);
      await expect(browser).toHaveURL("/dashboard/affaires");
      await expect(screen.getByRole("heading", "Affaires", { exact: true })).toBeVisible();
    } finally {
      releaseActive();
      releaseAbandoned();
      await browser.unroute(learningUrl);
      await browser.evaluate((key) => {
        (window as AuditWindow).__armyLearningFailureAudit?.restore();
        sessionStorage.removeItem(key);
        return null;
      }, phaseKey);
    }
  });

// PR83 LEP01 CI failure (run 39223931805): the cumulative counter saw one
// console.error that the runner's app log never received, the signature of a
// logger running in a document being discarded. React cleanups do not run on a
// reload, so a learning read still pending at that moment was cancelled by the
// browser and its catch reported the cancellation as a learning failure.
// Failure modes: the discarded document logs the cancellation (live or late);
// the read is kept pending instead of being cancelled with its document; the
// next document loses its own learnings or editor data. LEP06 keeps the
// active-failure counter-example: a live editor still reports its failure.
armyTest("LEP07 a reload during the learning read cancels it without reporting an error", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids } = await prepare(ui, army, "LEP07", 1);
    const before = await readEstimate(browser, ids.versionId);
    await openSeededEditor(ui, ids);
    const learningPath = `/api/estimates/${ids.versionId}/suggestion-learning`;
    const learningUrl = new URL(learningPath, app.baseUrl!).href;
    const auditKey = `${army.runPrefix}-LEP07-audit`;
    type DocumentAudit = {
      learning: { started: number; rejected: number; resolved: number; withSignal: number; signalAborts: number };
      errors: Record<string, number>; hiddenErrors: number; pagehide: boolean;
    };
    // Each document writes its own entry synchronously: a discarded document's
    // late callbacks still reach sessionStorage, but not the runner's app log.
    await browser.addInitScript(({ path, key }) => {
      if (!/^https?:$/.test(location.protocol)) return;
      const id = String(Math.round(performance.timeOrigin));
      const state: DocumentAudit = {
        learning: { started: 0, rejected: 0, resolved: 0, withSignal: 0, signalAborts: 0 }, errors: {}, hiddenErrors: 0, pagehide: false,
      };
      const save = () => {
        const all = JSON.parse(sessionStorage.getItem(key) ?? "{}") as Record<string, DocumentAudit>;
        all[id] = state;
        sessionStorage.setItem(key, JSON.stringify(all));
      };
      const record = (kind: string) => {
        state.errors[kind] = (state.errors[kind] ?? 0) + 1;
        if (state.pagehide) state.hiddenErrors++;
        save();
      };
      const originalFetch = window.fetch;
      window.fetch = function (this: Window, input, init) {
        const url = input instanceof Request ? input.url : String(input);
        const isLearning = new URL(url, location.href).pathname === path &&
          (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase() === "GET";
        const result = Reflect.apply(originalFetch, this, [input, init]) as Promise<Response>;
        if (!isLearning) return result;
        state.learning.started++;
        const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
        if (signal) {
          state.learning.withSignal++;
          const onAbort = () => { state.learning.signalAborts++; save(); };
          if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
        }
        save();
        return result.then((response) => { state.learning.resolved++; save(); return response; },
          (error: unknown) => { state.learning.rejected++; save(); throw error; });
      };
      const originalError = console.error;
      console.error = function (this: Console, ...args: unknown[]) {
        record(args[0] === "Impossible de charger les apprentissages de suggestions." ? "learning" : "console-other");
        Reflect.apply(originalError, this, args);
      };
      window.addEventListener("error", () => record("error"));
      window.addEventListener("unhandledrejection", () => record("unhandledrejection"));
      window.addEventListener("pagehide", () => { state.pagehide = true; save(); });
      save();
    }, { path: learningPath, key: auditKey });

    let held = 0, cancelled = 0;
    let releaseHeld!: () => void;
    const heldGate = new Promise<void>((resolve) => { releaseHeld = resolve; });
    // Holds only the discarded document's learning read; every other request,
    // including the next document's learning read, reaches the real server.
    await browser.route(learningUrl, async (route) => {
      if (route.request.method !== "GET") { await route.fallback(); return; }
      held++;
      if (held !== 1) { await route.fallback(); return; }
      await heldGate;
      try { await route.fallback(); } catch { cancelled++; }
    });
    try {
      const unlock = await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`);
      expect(unlock.status).toBe(200);
      await browser.reload();
      await expect.poll(() => held).toBe(1);
      await expect(screen.getByText("Chargement du chiffrage…", { exact: true })).toBeVisible();
      const discardedDocument = String(Math.round(await browser.evaluate(() => performance.timeOrigin)));
      const relock = await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`);
      expect(relock.status).toBe(200);
      await browser.reload();
      await expect(grid(ui)).toBeVisible();
      const nextDocument = String(Math.round(await browser.evaluate(() => performance.timeOrigin)));
      await expect(screen.getByLabel(`Quantité pour ${before.items.find((item) => item.item_type === "line")!.title}`, { exact: true }))
        .toHaveValue("1");
      releaseHeld();
      await expect.poll(() => held).toBe(2);
      // One browser frame lets any late logger of either document land first.
      await browser.evaluate(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); return null; });
      const audits = JSON.parse(await browser.evaluate((key) => sessionStorage.getItem(key) ?? "{}", auditKey)) as Record<string, DocumentAudit>;
      const after = await readEstimate(browser, ids.versionId);
      await recordEvidence(army, "lep07-reload-during-learning-read", {
        ...ids, discardedDocument, nextDocument, held, cancelled, audits,
        unchanged: JSON.stringify(after.items) === JSON.stringify(before.items),
      });
      expect(nextDocument).not.toBe(discardedDocument);
      expect(audits[discardedDocument], "The discarded document's cancelled learning read must not be reported").toEqual({
        learning: { started: 1, rejected: 1, resolved: 0, withSignal: 1, signalAborts: 0 }, errors: {}, hiddenErrors: 0, pagehide: true,
      });
      expect(audits[nextDocument], "The next document loads its own learnings normally").toMatchObject({
        learning: { started: 1, rejected: 0, resolved: 1, withSignal: 1, signalAborts: 0 }, errors: {}, hiddenErrors: 0,
      });
      expect(Object.values(audits).flatMap((audit) => Object.keys(audit.errors))).toEqual([]);
      expect(after.items.map((item) => [item.id, item.position, item.quantity, item.title]))
        .toEqual(before.items.map((item) => [item.id, item.position, item.quantity, item.title]));
    } finally {
      releaseHeld();
      await browser.unroute(learningUrl);
      await browser.evaluate((key) => { sessionStorage.removeItem(key); return null; }, auditKey);
    }
  });

// TI-668 (keyboard and menu focus, seen on CI only): the grid's roving-focus
// pass must not take focus back from where the user has put it since.
// - LEP08: a deferred editor render (useDeferredValue, quality flags) commits
//   in a Scheduler task; its effects wait for a later task. A focus event in
//   between first flushes that older pass, whose active cell is stale. LEP01
//   lost its synthetic focus to it.
// - LEP09: when the draft lease lands, navigation activates its first cell.
//   A line menu opened meanwhile lost its focus to that cell and closed
//   (estimate-integrity's catalogue association).
// - LEP10: while a title is edited, a click on another line's title blurs the
//   first; that blur's pass saw the body as lost focus and moved the focus
//   again after the click had placed it. Since the spreadsheet contract a
//   click selects the cell (typing replaces, F2 or a double click edits): the
//   focus must stay on the clicked cell and the edit in progress is committed.
// - LEP11: a modifier click on a line's text selects the line without moving
//   native focus; the clicked cell must still receive it, as before.
// LEP08 and LEP09 force their ordering instead of waiting for CI load to hit it.
armyTest("LEP08 a cell focused while a deferred editor render is pending keeps the focus and the tab stop", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    type CommitProbe = { armed?: { source: string; target: string }; fired: Array<string | null>; skipped: number };
    // Production React reports each commit to this hook before it runs that
    // commit's passive effects. A commit inside a Scheduler (MessageChannel)
    // task is a non-sync one: focusing there gives the late-flush order. Only
    // a commit seen while focus is on the source cell counts, so an earlier
    // one (the catalogue debounce, a late load read) cannot spend the probe.
    await browser.addInitScript(() => {
      if (!/^https?:$/.test(location.protocol)) return;
      const probe: CommitProbe = { fired: [], skipped: 0 };
      (window as unknown as { __armyCommitProbe: CommitProbe }).__armyCommitProbe = probe;
      (window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true, isDisabled: false, renderers: new Map(), inject: () => 1, checkDCE: () => undefined,
        onCommitFiberUnmount: () => undefined, onPostCommitFiberRoot: () => undefined,
        onCommitFiberRoot: () => {
          if (!probe.armed || window.event?.type !== "message") return;
          const focusedCell = document.activeElement?.closest("[data-cell-id]")?.getAttribute("data-cell-id") ?? null;
          if (focusedCell !== probe.armed.source) {
            probe.skipped++;
            return;
          }
          const { target } = probe.armed;
          probe.armed = undefined;
          probe.fired.push(focusedCell);
          document.querySelector<HTMLElement>(`[data-cell-id="${target}"]`)?.focus();
        },
      };
    });
    const { ids, lines } = await prepare(ui, army, "LEP08", 2);
    await openSeededEditor(ui, ids);
    const sectionTitle = row(ui, lines[0].parent_id!).getByTestId("estimate-section-title-input");
    const firstTitle = row(ui, lines[0].id).getByTestId("estimate-line-title-input");
    await sectionTitle.focus();
    await sectionTitle.press("Tab");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[0].id}::title`);
    await firstTitle.click();
    const source = `${lines[0].id}::quantity`;
    const target = `${lines[1].id}::quantity`;
    await browser.evaluate((armed) => {
      (window as unknown as { __armyCommitProbe: CommitProbe }).__armyCommitProbe.armed = armed;
      return null;
    }, { source, target });
    // Tab leaves the title editor: its blur patches the line, so a sync render
    // moves to the quantity cell and the deferred render follows in a task.
    await firstTitle.press("Tab");
    const probe = () => browser.evaluate(() => {
      const { fired, skipped } = (window as unknown as { __armyCommitProbe: CommitProbe }).__armyCommitProbe;
      return { fired, skipped };
    });
    await expect.poll(async () => (await probe()).fired, { message: "The deferred render must commit with the quantity cell active" })
      .toEqual([source]);
    const focusState = (id: string) => browser.evaluate((cellId) => {
      const element = document.querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`);
      return {
        focused: element === document.activeElement, tabStop: element?.tabIndex === 0,
        focusedCell: document.activeElement?.closest("[data-cell-id]")?.getAttribute("data-cell-id") ?? null,
      };
    }, id);
    try {
      await expect.poll(() => focusState(target)).toEqual({ focused: true, tabStop: true, focusedCell: target });
      // Keyboard navigation still starts from the cell that kept the focus.
      await browser.keyboard.press("ArrowUp");
      await expect.poll(() => focusState(source)).toEqual({ focused: true, tabStop: true, focusedCell: source });
    } finally {
      await recordEvidence(army, "lep08-deferred-render-focus", {
        ...ids, source, target, probe: await probe(), final: await focusState(target),
      });
    }
  });

// Holds the page's next request matching the pattern and method until released;
// later requests pass at once. fallback() keeps the campaign's own route
// (restrictCriticalBrowser), as in bulk-edit-sync-sources.
async function holdNextRequest(ui: Ui, method: string, pattern: string) {
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => { markHeld = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let markForwarded!: () => void;
  const forwarded = new Promise<void>((resolve) => { markForwarded = resolve; });
  let armed = true;
  await ui.browser.route(pattern, async (route) => {
    if (!armed || route.request.method !== method) return route.fallback();
    armed = false;
    markHeld();
    await released;
    await route.fallback();
    markForwarded();
  });
  return {
    held,
    release: async () => {
      release();
      await forwarded;
    },
    // Always safe in a finally: frees a held request, then removes the route.
    dispose: async () => {
      release();
      await ui.browser.unroute(pattern);
    },
  };
}

armyTest("LEP09 a line menu opened while the draft lease is pending keeps its focus and opens its action when the lease lands", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids, lines } = await prepare(ui, army, "LEP09", 1);
    const line = lines[0];
    const unlock = await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`);
    expect(unlock.status).toBe(200);
    const lease = await holdNextRequest(ui, "POST", `**/api/estimates/${ids.versionId}/lock*`);
    const focusInMenu = () => browser.evaluate(() => ({
      inMenu: Boolean(document.activeElement?.closest('[role="menu"]')),
      focusedCell: document.activeElement?.closest("[data-cell-id]")?.getAttribute("data-cell-id") ?? null,
    }));
    const status = screen.getByTestId("estimate-page-toolbar-autosave-status");
    let afterLease: unknown = null;
    try {
      await app.open(`/dashboard/estimates/${ids.versionId}/edit`);
      await expect(grid(ui)).toBeVisible();
      await lease.held;
      await expect(status).toHaveText("Connexion…");
      await screen.getByRole("button", `Plus d'actions pour ${line.title}`, { exact: true }).tap();
      const associate = screen.getByRole("menuitem", "Associer ou remplacer l’article", { exact: true });
      await expect(associate).toBeDisabled();
      await expect.poll(focusInMenu).toEqual({ inMenu: true, focusedCell: null });
      await lease.release();
      await expect(status).toHaveText(/^(À jour|Sauvegardé)$/, { timeout: 30_000 });
      await expect(associate).toBeEnabled();
      // Navigation is enabled once its first cell holds the grid's tab stop.
      // ArrowDown in the menu is a discrete update: React first flushes any
      // effect still pending from that activation.
      await expect(browser.locator('[data-cell-id][tabindex="0"]')).toBeAttached();
      await browser.keyboard.press("ArrowDown");
      afterLease = await focusInMenu();
      expect(afterLease, "The lease must not move focus out of the open line menu").toEqual({ inMenu: true, focusedCell: null });
      await associate.tap();
      await expect(screen.getByLabel("Rechercher dans le catalogue", { exact: true })).toBeVisible();
    } finally {
      await lease.dispose();
      await recordEvidence(army, "lep09-menu-during-lease", { ...ids, lineId: line.id, afterLease, status: await status.textContent() });
    }
  });

armyTest("LEP10 a click on another line's title while a title is edited commits it and selects the clicked cell", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids, lines } = await prepare(ui, army, "LEP10", 2);
    await openSeededEditor(ui, ids);
    const firstTitle = row(ui, lines[0].id).getByTestId("estimate-line-title-input");
    const secondTitle = row(ui, lines[1].id).getByTestId("estimate-line-title-input");
    // Native pointer and keys only: a scripted focus() or fill() never opens the blur window.
    await firstTitle.dblclick();
    await expect(firstTitle).toBeFocused();
    await browser.keyboard.type("A");
    await expect(firstTitle).toHaveValue(`${lines[0].title}A`);
    await secondTitle.click();
    const focusAfterClick = await browser.evaluate(() => ({
      testId: document.activeElement?.getAttribute("data-testid") ?? null,
      cell: document.activeElement?.closest("[data-cell-id]")?.getAttribute("data-cell-id") ?? null,
    }));
    try {
      expect(focusAfterClick, "The click must select the second title's cell and keep the focus there").toEqual({
        testId: "estimate-cell", cell: `${lines[1].id}::title`,
      });
      await expect(firstTitle).toHaveValue(`${lines[0].title}A`);
      // Typing on the selected cell replaces its content; Escape restores it.
      await browser.keyboard.type("Z");
      await expect(secondTitle).toBeFocused();
      await expect(secondTitle).toHaveValue("Z");
      await browser.keyboard.press("Escape");
      await expect(secondTitle).toHaveValue(lines[1].title);
      await expect.poll(() => activeCellId(ui)).toBe(`${lines[1].id}::title`);
      // F2 edits in place: the text is kept and typing appends.
      await browser.keyboard.press("F2");
      await expect(secondTitle).toBeFocused();
      await browser.keyboard.type("Z");
      await expect(secondTitle).toHaveValue(`${lines[1].title}Z`);
      await expect(firstTitle).toHaveValue(`${lines[0].title}A`);
    } finally {
      await recordEvidence(army, "lep10-click-title-while-editing", { ...ids, focusAfterClick });
    }
  });

armyTest("LEP11 a modifier click on a line's total selects the line and moves focus to that cell", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { ids, lines } = await prepare(ui, army, "LEP11", 2);
    await openSeededEditor(ui, ids);
    const firstTotal = cell(ui, lines[0].id, "line_total_ht");
    const secondTotal = cell(ui, lines[1].id, "line_total_ht");
    await firstTotal.focus();
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[0].id}::line_total_ht`);
    // The row handler cancels this mousedown (no text selection), so native
    // focus does not move by itself.
    await secondTotal.click({ modifiers: ["ControlOrMeta"] });
    await expectSelection(ui, [lines[1].id]);
    const state = () => browser.evaluate((id) => {
      const element = document.querySelector<HTMLElement>(`[data-cell-id="${id}"]`);
      return { focused: element === document.activeElement, tabStop: element?.tabIndex === 0 };
    }, `${lines[1].id}::line_total_ht`);
    await expect.poll(state).toEqual({ focused: true, tabStop: true });
    await browser.keyboard.press("ArrowUp");
    await expect.poll(() => activeCellId(ui)).toBe(`${lines[0].id}::line_total_ht`);
  });
