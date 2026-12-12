import { openPlanSend } from "./plan-sheet-actions";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { expect, nativeTest as test, type NativeUi } from "./native-ui";
import { countOwnedReceipts, fictionalSendPlanPdf, openPosteDetails, readOwnedLines, readOwnedParts, seedItemSendAffaire } from "./poste-send-support";
import { readOwnedEntries } from "./item-table-support";

const options = { session: "army", trace: "off" as const, tags: ["critical", "local"], timeout: 240_000 };
const label = "Robinet laiton";
const attach = "Rattacher cette saisie à un plan";
const withdraw = "Retirer la saisie de l’affaire";

async function storedPlan(project: string) {
  return (await querySql(`select plan_logical_id from public.takeoff_item_entries where project_id='${project}'`)).at(-1);
}

async function prepare(ui: NativeUi, names: string[]) {
  const owner = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "SCOPE" });
  const seeded = await seedItemSendAffaire(owner, { name: ui.army.runPrefix + "-portée", labels: [label],
    plans: await Promise.all(names.map(async name => ({ name, pdf: await fictionalSendPlanPdf(name), measures: {} }))) });
  const url = `/dashboard/affaires/${seeded.projectId}/takeoff`;
  const open = async (filter = "") => { await ui.app.open(url + filter); await waitForHydration(ui.browser); };
  const dialog = ui.screen.getByRole("dialog");
  const button = (name: string) => ui.screen.getByRole("button", name, { exact: true });
  const entry = async (value: string) => {
    await ui.screen.getByRole("textbox", `Quantité saisie pour « ${label} »`).fill(value);
    await button("Enregistrer les saisies (1)").click();
    await dialog.getByLabel("Source de la quantité").selectOption({ value: "site_survey" });
  };
  const save = async () => { await dialog.getByRole("button", "Enregistrer", { exact: true }).click();
    await expect(ui.screen.getByTestId("poste-notice")).toContainText("saisi"); };
  const send = async () => {
    const plan = seeded.plans[0];
    await openPlanSend(ui.screen, plan.name);
    await dialog.getByRole("button", /^Créer le devis et y envoyer \d+ postes?$/).click();
    await expect(ui.browser).toHaveURL(/\/dashboard\/estimates\/.+\/edit/, { timeout: 60_000 });
    const line = (await readOwnedLines(seeded.projectId)).find(row => row.item_type === "line");
    expect(line?.quantity).toBe(4);
    expect(await readOwnedParts(seeded.projectId)).toEqual([{ estimate_item_id: line!.id, job_id: plan.jobId,
      item_id: seeded.items[label], quantity: 4, state: "live" }]);
    expect(await countOwnedReceipts(seeded.projectId)).toBe(1);
  };
  await open();
  /**
   * A scope gesture proven twice, apart: its outcome is said to the member at once, without opening anything (where the
   * screen says its last gesture's outcome), and the item's history lists the recorded event (read inside the history).
   */
  const told = async (outcome: string, where: ReturnType<typeof ui.screen.getByTestId> | null = ui.screen.getByTestId("poste-notice")) => {
    if (where) await expect(where).toContainText(`${outcome}.`);
    const history = ui.screen.getByTestId(`poste-historique-${seeded.items[label]}`);
    await expect(history.getByText(new RegExp(`^${outcome}`))).toBeVisible();
  };
  return { seeded, owner, open, entry, save, send, dialog, button, told, scope: dialog.getByLabel("Portée de la saisie"),
    expand: () => button(`Détail du poste « ${label} »`).click() };
}

test("POSTE-PORTEE01 plusieurs plans imposent un choix et la saisie part avec le plan choisi sans filtre", options, async ({ ui }) => {
  const flow = await prepare(ui, ["niveau-a.pdf", "niveau-b.pdf"]);
  await flow.entry("4");
  await expect(flow.dialog.getByRole("button", "Enregistrer", { exact: true })).toBeDisabled();
  expect(await readOwnedEntries(flow.seeded.projectId)).toEqual([]);
  await flow.scope.selectOption({ label: "niveau-a.pdf" });
  await flow.save();
  await flow.send();
});

test("POSTE-PORTEE02 rattache le total, puis envoie sa quantité sur le plan", options, async ({ ui }) => {
  const f = await prepare(ui, ["sanitaires.pdf"]);
  await f.entry("4");
  await expect(f.scope).toHaveValue(f.seeded.plans[0].fileId);
  await f.scope.selectOption({ label: "Total de toute l’affaire" });
  await f.save();
  await f.expand();
  await f.button(attach).click();
  await f.dialog.getByLabel("Plan de destination").selectOption({ label: "sanitaires.pdf" });
  await f.dialog.getByRole("button", "Rattacher", { exact: true }).click();
  await f.told("Saisie rattachée au plan");
  expect(await readOwnedEntries(f.seeded.projectId)).toEqual([expect.objectContaining({ quantity: 4, unit: "u", category: "site_survey", included: true })]);
  expect(await storedPlan(f.seeded.projectId)).toBe(f.seeded.plans[0].fileId);
  await f.send();
});

test("POSTE-PORTEE03 la collision présente la saisie en place avant un remplacement explicite", options, async ({ ui }) => {
  const f = await prepare(ui, ["est.pdf", "ouest.pdf"]);
  await querySql(`update public.profiles set full_name='Camille du métré' where id='${f.owner.userId}'`);
  await f.open("?postePlan=" + f.seeded.plans[0].fileId);
  await f.entry("2");
  await expect(f.scope).toHaveValue(f.seeded.plans[0].fileId);
  await f.save();
  await f.open();
  await f.entry("4");
  await f.scope.selectOption({ label: "Total de toute l’affaire" });
  await f.save();
  await f.expand();
  await f.button(attach).click();
  await f.dialog.getByLabel("Plan de destination").selectOption({ label: "est.pdf" });
  await f.dialog.getByRole("button", "Rattacher", { exact: true }).click();
  await expect(f.dialog).toContainText("2 u");
  await expect(f.dialog).toContainText("Relevé chantier");
  await expect(f.dialog).toContainText("Camille du métré");
  await expect(f.dialog).toContainText(/\d{2}\/\d{2}\/\d{4}/);
  expect(await readOwnedEntries(f.seeded.projectId)).toHaveLength(2);
  await f.dialog.getByRole("button", "Remplacer la saisie du plan", { exact: true }).click();
  await f.told("Saisie du plan remplacée");
  expect(await readOwnedEntries(f.seeded.projectId)).toEqual([expect.objectContaining({ quantity: 4 })]);
  expect(await storedPlan(f.seeded.projectId)).toBe(f.seeded.plans[0].fileId);
});

test("POSTE-PORTEE04 une saisie modifiée reste en place, puis son retrait rend le poste aux lectures", options, async ({ ui }) => {
  const f = await prepare(ui, ["nord.pdf"]);
  await f.open("?postePlan=" + f.seeded.plans[0].fileId);
  await ui.screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click();
  await expect(f.button("Saisir une quantité")).toBeEnabled();
  // The list « Liste des postes » is a closed window from 64rem: its keys answer from the plan.
  await ui.screen.getByRole("region", "Plan du poste", { exact: true }).press("F2");
  await f.dialog.getByLabel("Quantité", { exact: true }).fill("4");
  await f.dialog.getByRole("button", "Continuer").click();
  await f.dialog.getByLabel("Source de la quantité").selectOption({ value: "site_survey" });
  await expect(f.scope).toHaveValue(f.seeded.plans[0].fileId);
  await f.scope.selectOption({ label: "Total de toute l’affaire" });
  await f.dialog.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(ui.screen.getByTestId("poste-detail-decision")).toContainText("Poste saisi.");
  await f.button(withdraw).click();
  await querySql(`update public.takeoff_item_entries set quantity=5,revision=revision+1 where project_id='${f.seeded.projectId}'`);
  await f.dialog.getByRole("button", "Retirer", { exact: true }).click();
  await expect(f.dialog).toContainText("La saisie a changé");
  expect(await readOwnedEntries(f.seeded.projectId)).toEqual([expect.objectContaining({ quantity: 5 })]);
  await f.button("Revenir au poste").click();
  await expect(ui.screen.getByText(/Total saisi pour toute l’affaire · 5 u/)).toBeVisible();
  await f.button(withdraw).click();
  await expect(f.dialog).toContainText("5 u");
  await f.dialog.getByRole("button", "Retirer", { exact: true }).click();
  // Said where the last gesture's outcome is said, over the plan, at once (a success goes after a few seconds); then the
  // history, in « Détails du poste » (ⓘ in the window's heading) under « Historique », opened to read the recorded withdrawal.
  await expect(ui.screen.getByTestId("poste-detail-decision")).toContainText("Saisie de l’affaire retirée.");
  await openPosteDetails(ui.browser, "Historique");
  await f.told("Saisie de l’affaire retirée", null);
  expect(await readOwnedEntries(f.seeded.projectId)).toEqual([]);
});

test("POSTE-PORTEE05 une part au devis empêche le retrait et le rattachement du total", options, async ({ ui }) => {
  const f = await prepare(ui, ["sud.pdf"]);
  await f.entry("4");
  await expect(f.scope).toHaveValue(f.seeded.plans[0].fileId);
  await f.save();
  await f.send();
  await seedLegacyTotal(f.seeded.projectId);
  await f.open();
  await f.expand();
  await f.button(withdraw).click();
  await f.dialog.getByRole("button", "Retirer", { exact: true }).click();
  await expect(f.dialog).toContainText("Une part de ce poste est déjà au devis");
  await f.dialog.getByRole("button", "Revenir au poste", { exact: true }).click();
  await f.button(attach).click();
  await f.dialog.getByLabel("Plan de destination").selectOption({ label: "sud.pdf" });
  await f.dialog.getByRole("button", "Rattacher", { exact: true }).click();
  await expect(f.dialog).toContainText("Une part de ce poste est déjà au devis");
  expect(await readOwnedEntries(f.seeded.projectId)).toHaveLength(2);
  expect(await countOwnedReceipts(f.seeded.projectId)).toBe(1);
});

async function seedLegacyTotal(project: string) {
  // Historical coexistence of a whole entry and a live part, as in the SQL regression fixture.
  await querySql(`insert into public.takeoff_item_entries(tenant_id,project_id,item_id,quantity,unit,category,included,
    revision,actor_id,entered_at,command_id) select tenant_id,project_id,item_id,6,unit,category,included,1,actor_id,now(),command_id
    from public.takeoff_item_entries where project_id='${project}' and plan_logical_id is not null`);
}

test("POSTE-PORTEE06 le retrait confirmé du dernier apport libère le rattachement à un plan éligible", options, async ({ ui }) => {
  const f = await prepare(ui, ["aile-a.pdf", "aile-b.pdf"]);
  await f.entry("4");
  await f.scope.selectOption({ label: "aile-a.pdf" });
  await f.save();
  await f.send();
  await f.open("?postePlan=" + f.seeded.plans[0].fileId);
  await ui.screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click();
  // « Apport au devis » is a window of the rail at the right from 64rem, open at first: opened here only if it is closed.
  const contribution = ui.screen.getByRole("button", "Apport au devis", { exact: true });
  if (await contribution.getAttribute("aria-expanded") !== "true") await contribution.click();
  await ui.screen.getByText("Retirer cet apport du devis", { exact: true }).click();
  await ui.screen.getByLabel("Motif du retrait").selectOption({ value: "duplicate" });
  await f.button("Préparer le retrait").click();
  await f.button("Prévisualiser la correction").click();
  await f.button("Confirmer la correction").click();
  await expect(ui.screen.getByText(/Correction confirmée/).first()).toBeVisible();
  expect((await readOwnedParts(f.seeded.projectId)).filter(row => row.state === "live")).toEqual([]);
  await seedLegacyTotal(f.seeded.projectId);
  await f.open();
  await f.expand();
  await f.button(attach).click();
  await f.dialog.getByLabel("Plan de destination").selectOption({ label: "aile-b.pdf" });
  await f.dialog.getByRole("button", "Rattacher", { exact: true }).click();
  await f.told("Saisie rattachée au plan");
  expect((await querySql(`select quantity from public.takeoff_item_entries where project_id='${f.seeded.projectId}'
    and plan_logical_id='${f.seeded.plans[1].fileId}'`)).at(-1)).toMatch(/^6(?:\.0+)?$/);
});

test("POSTE-PORTEE07 une autre portée présente la saisie exacte avant de la remplacer", options, async ({ ui }) => {
  const f = await prepare(ui, ["origine.pdf", "destination.pdf"]);
  await querySql(`update public.profiles set full_name='Camille du métré' where id='${f.owner.userId}'`);
  await f.open("?postePlan=" + f.seeded.plans[1].fileId);
  await f.entry("0,0004");
  await f.save();
  await f.open("?postePlan=" + f.seeded.plans[0].fileId.toUpperCase());
  await f.entry("4");
  await expect(f.scope).toHaveValue(f.seeded.plans[0].fileId);
  await f.scope.selectOption({ label: "destination.pdf" });
  await expect(f.dialog).toContainText("0,0004 u");
  await expect(f.dialog).toContainText("Relevé chantier");
  await expect(f.dialog).toContainText("Camille du métré");
  await expect(f.dialog).toContainText(/\d{2}\/\d{2}\/\d{4}/);
  await f.dialog.getByLabel("Note (facultative)").press("Enter");
  expect(await readOwnedEntries(f.seeded.projectId)).toEqual([expect.objectContaining({ quantity: 0.0004 })]);
  await f.dialog.getByRole("button", "Remplacer la saisie", { exact: true }).click();
  await expect(ui.screen.getByTestId("poste-notice")).toContainText("saisi");
  expect(await readOwnedEntries(f.seeded.projectId)).toEqual([expect.objectContaining({ quantity: 4 })]);
  await f.open();
  await f.entry("0,0005");
  await f.scope.selectOption({ label: "Total de toute l’affaire" });
  await f.save();
  await f.entry("3");
  await f.scope.selectOption({ label: "destination.pdf" });
  await expect(f.dialog).toContainText("Le total de l’affaire garde la priorité");
  await f.button("Annuler").click();
  await f.expand();
  await expect(ui.screen.getByText(/Le total saisi pour toute l’affaire ne part avec aucun plan/)).toBeVisible();
  await f.button(attach).click();
  await f.dialog.getByLabel("Plan de destination").selectOption({ label: "destination.pdf" });
  await f.dialog.getByRole("button", "Rattacher", { exact: true }).click();
  await expect(f.dialog).toContainText("0,0005 u");
  await expect(f.dialog).toContainText("4 u");
  await f.button("Annuler").click();
  await ui.screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click();
  await expect(ui.screen.getByRole("complementary", "Preuve et décisions du poste")).toContainText("Ce total ne part avec aucun plan.");
});

test("POSTE-PORTEE08 chaque valeur sur son plan, même avec une lecture mesurée sur un autre plan", options, async ({ ui }) => {
  const labels = ["Vanne", "Évier", "Baignoire"];
  const owner = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "PORTEE" });
  const seeded = await seedItemSendAffaire(owner, { name: ui.army.runPrefix + "-plans", labels,
    plans: await Promise.all(["bas.pdf", "haut.pdf"].map(async (name, index) => ({
      name, pdf: await fictionalSendPlanPdf(name), measures: { [labels[index]]: { quantity: 1, page: 2 } },
    }))) });
  await ui.app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
  await expect(ui.screen.getByRole("table","Plans du métré",{exact:true})).toBeVisible();
  for (const [index, item] of labels.entries()) {
    await ui.screen.getByRole("textbox", `Quantité saisie pour « ${item} »`).fill(String(index + 2));
  }
  await ui.screen.getByRole("button", "Enregistrer les saisies (3)").click();
  const dialog = ui.screen.getByRole("dialog");
  await dialog.getByLabel("Portée de la saisie").selectOption({ label: "Chaque valeur sur son plan" });
  await dialog.getByLabel("Ce qui fonde ces quantités").selectOption({ value: "site_survey" });
  await expect(dialog.getByLabel("Plan pour Vanne")).toHaveValue(seeded.plans[1].fileId);
  await expect(dialog.getByLabel("Plan pour Évier")).toHaveValue(seeded.plans[0].fileId);
  await expect(dialog.getByRole("button", "Enregistrer", { exact: true })).toBeDisabled();
  await dialog.getByLabel("Plan pour Baignoire").selectOption({ label: "bas.pdf" });
  await dialog.getByRole("button", "Enregistrer", { exact: true }).click();
  await expect(dialog).toHaveCount(0);
  for (const [index, item] of labels.entries()) {
    expect((await querySql(`select plan_logical_id || '/' || trim_scale(quantity)::text from public.takeoff_item_entries
      where item_id='${seeded.items[item]}'`)).at(-1)).toBe(`${seeded.plans[index === 0 ? 1 : 0].fileId}/${index + 2}`);
  }
});


for (const lost of [false, true]) {
  test(lost ? "POSTE-PORTEE10 une réponse perdue après écriture se rejoue avant le dernier poste"
    : "POSTE-PORTEE09 un écran périmé au milieu du lot laisse le dernier poste à envoyer", options, async ({ ui }) => {
    const labels = ["Robinet A", "Vanne B", "Receveur C"];
    const files = ["RDC.pdf", "Etage.pdf", "Sous-sol.pdf"];
    const owner = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "BATCH" });
    const seeded = await seedItemSendAffaire(owner, { name: ui.army.runPrefix + "-lot", labels,
      plans: await Promise.all(files.map(async name => ({ name, pdf: await fictionalSendPlanPdf(name), measures: {} }))) });
    const base = `/api/affaires/${seeded.projectId}/takeoff/items`;
    await ui.app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
    for (const [i, name] of labels.entries()) await ui.screen.getByLabel(`Quantité saisie pour « ${name} »`).fill(String(i + 2));
    await ui.screen.getByRole("button", "Enregistrer les saisies (3)").click();
    const dialog = ui.screen.getByRole("dialog");
    await dialog.getByLabel("Portée de la saisie").selectOption({ value: "individual" });
    for (const [i, name] of labels.entries()) await dialog.getByLabel(`Plan pour ${name}`).selectOption({ label: files[i] });
    await dialog.getByLabel("Ce qui fonde ces quantités").selectOption({ value: "site_survey" });
    if (lost) {
      let sent = 0;
      await ui.browser.route(new RegExp(base + "/review$"), async route => {
        if (++sent !== 2) { await route.fallback(); return; }
        const response = await route.fetch();
        expect(response.status).toBe(200);
        await route.abort();
      });
    } else {
      const scope = { kind: "plan", planKey: seeded.plans[1].fileId };
      const middle = seeded.items[labels[1]];
      const selection = await ui.request.post(base + "/selection", { data: { command_version: 1, scope,
        selection: { kind: "items", item_ids: [middle] } } });
      const { data } = await selection.json() as { data: { items: Array<{ target: unknown }> } };
      const other = await ui.request.post(base + "/review", { data: { command_version: 1, intent_key: crypto.randomUUID(),
        gesture: "enter_quantity", scope, targets: [data.items[0].target], values: [{ item_id: middle, quantity: 9, unit: "u" }],
        entry: { category: "site_survey" } } });
      expect(other.status()).toBe(200);
    }
    await dialog.getByRole("button", "Enregistrer", { exact: true }).click();
    const receipt = dialog.getByRole("list", "Résultat des saisies");
    await expect(receipt).toContainText("Robinet A · 2 u · RDC.pdf · Enregistré");
    await expect(receipt).toContainText(`Vanne B · 3 u · Etage.pdf · ${lost ? "État inconnu" : "Refusé · Écran périmé"}`);
    await expect(receipt).toContainText("Receveur C · 4 u · Sous-sol.pdf · Non envoyé");
    const stored = async () => Object.fromEntries((await readOwnedEntries(seeded.projectId)).map(e => [e.item_id, e.quantity]));
    const first = { [seeded.items[labels[0]]]: 2, [seeded.items[labels[1]]]: lost ? 3 : 9 };
    expect(await stored()).toEqual(first);
    await dialog.getByRole("button", lost ? "Réessayer la même saisie" : "Envoyer les valeurs non envoyées").click();
    await expect(dialog).toHaveCount(0);
    await expect(ui.screen.getByRole("list", "Résultat des saisies")).toContainText("Receveur C · 4 u · Sous-sol.pdf · Enregistré");
    expect(await stored()).toEqual({ ...first, [seeded.items[labels[2]]]: 4 });
    if (!lost) await expect(ui.screen.getByLabel("Quantité saisie pour « Vanne B »")).toHaveValue("3");
  });
}
