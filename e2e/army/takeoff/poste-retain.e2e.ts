import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { countOwnedReceipts, fictionalSendPlanPdf, posteFigure, readOwnedLines, readOwnedParts, seedItemSendAffaire, seedRetainDestination }
  from "./poste-send-support";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";

const options = { session: "army", trace: "off" as const, tags: ["critical", "local"], timeout: 240_000 };

describe("Décision individuelle sur une mesure", () => {
  test("POSTE-RETENIR01 retient un écart DPGF", options, async ({ ui }) => retainAndSend(ui, "gap"));
  test("POSTE-RETENIR02 retient une règle justifiée", options, async ({ ui }) => retainAndSend(ui, "rule"));
  test("POSTE-RETENIR03 retient une règle justifiée et un écart DPGF", options, async ({ ui }) => retainAndSend(ui, "both"));
});

async function retainAndSend(ui: NativeUi, scenario: "rule" | "gap" | "both") {
  const { app, screen, army } = ui;
  const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "PRETAIN" });
  const label = "Lavabo";
  const reference = scenario === "rule" ? 3 : 1;
  const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-RETENIR-${scenario}`, labels: [label],
    dpgfLabels: [label], referenceQuantities: { [label]: reference },
    plans: [{ name: "sanitaires.pdf", pdf: await fictionalSendPlanPdf("Plan sanitaire"), measures: { [label]: { quantity: 3, page: 2 } } }] });
  const plan = seeded.plans[0];
  const item = seeded.items[label];
  if (scenario !== "gap") {
    await querySql(`update public.profiles set full_name='Camille du métré' where id='${owner.userId}';
      update public.takeoff_items set rule_results =
      '[{"rule":"dn_network","status":"fail","code":"DN_NETWORK_NETWORK_MISSING","version":2,"reason":"Réseau non indiqué","acceptable":true}]'
      where job_id='${plan.jobId}';`);
  }
  const address = `/dashboard/affaires/${seeded.projectId}/takeoff`;
  const dialog = screen.getByRole("dialog", "Retenir cette mesure", { exact: true });
  const sendDialog = screen.getByRole("dialog", "Envoyer le plan « sanitaires.pdf » au devis", { exact: true });
  const retain = screen.getByRole("button", "Retenir cette mesure", { exact: true });
  await app.open(address);
  await waitForHydration(ui.browser);
  await screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click();
  async function justify(renew = false) {
    await screen.getByRole("link", /Justifier la contribution/).click();
    if (renew) {
      await screen.getByRole("button", "Rouvrir la contribution pour la justifier à nouveau").click();
    }
    await screen.getByRole("button", /^Accepter/).click();
    const justification = screen.getByRole("dialog", "Justifier l’acceptation", { exact: true });
    await justification.getByLabel("Motif").selectOption({ value: "system_documented" });
    await justification.getByLabel("Référence du système").fill("Système fictif documenté dans la notice sanitaire.");
    await justification.getByRole("button", "Confirmer l’acceptation").click();
    await expect(screen.getByText(/poste reste à retenir/)).toBeVisible();
    await expect(screen.getByText("1 poste à retenir", { exact: true })).toBeVisible();
    await screen.getByRole("link", /Revenir au poste/).click();
    await expect(ui.browser).toHaveURL(new RegExp(`[?&]poste=${item}(?:&|$)`));
  }
  if (scenario !== "gap") await justify();
  if (scenario === "both") {
    // A review on different evidence has to be renewed, even when the row still carries its original verification.
    await querySql(`update public.takeoff_items set evidence='Précision fictive sur la localisation du relevé' where job_id='${plan.jobId}';`);
    await app.open(await ui.browser.url());
    await justify(true);
  }
  await retain.click();
  await expect(dialog).toContainText("3 u");
  await expect(dialog).toContainText(`${reference} u`);
  if (scenario !== "gap") {
    await expect(dialog).toContainText("Justification de Camille du métré · Système et conditions d’emploi documentés");
    await dialog.getByRole("checkbox", /contrôles en échec/).check();
  }
  if (scenario !== "rule") await dialog.getByRole("checkbox", /écart/).check();
  await dialog.getByRole("button", "Retenir cette mesure", { exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(posteFigure(ui.browser, "Retenu au devis")).toBeVisible();
  await expect(posteFigure(ui.browser, "Retenu au devis")).toHaveText("3 u");
  await expect(screen.getByText("Retenu sur ce plan · 3 u", { exact: true })).toBeVisible();
  const { version, line } = await seedRetainDestination(seeded.projectId, item, owner.tenantId, owner.userId, scenario === "both" ? 2 : reference);
  await app.open(address);
  await screen.getByRole("button", "Envoyer ce plan au devis : « sanitaires.pdf »", { exact: true }).click();
  await expect(sendDialog.getByTestId(`item-send-line-${item}-dpgf`)).toContainText("3 u");
  if (scenario === "both") {
    await expect(sendDialog).toContainText("Référence DPGF · 2 u · Quantité cumulée · 3 u · Écart · 1 u");
    await expect(sendDialog.getByRole("button", /^Envoyer \d+ postes? dans /)).toBeDisabled();
    expect(await countOwnedReceipts(seeded.projectId)).toBe(0);
    expect((await readOwnedLines(seeded.projectId)).find(row => row.id === line)?.quantity).toBe(2);
    await sendDialog.getByRole("checkbox", /vérifié le rapprochement/).check();
  }
  // The confirmation names the items and the estimate, no longer the plan: the dialog shows which plan is sent.
  await expect(sendDialog.getByText("sanitaires.pdf", { exact: true })).toBeVisible();
  await sendDialog.getByRole("button", /^Envoyer \d+ postes? dans /).click();
  // An unchanged DPGF quantity still receives its part and receipt. Only a line whose quantity changes receives focus.
  const landing = `/dashboard/estimates/${version}/edit${scenario === "rule" ? "" : `\\?focusItemId=${line}`}$`;
  await expect(ui.browser).toHaveURL(new RegExp(landing), { timeout: 60_000 });
  expect((await readOwnedLines(seeded.projectId)).find(({ id }) => id === line)?.quantity).toBe(3);
  expect(await readOwnedParts(seeded.projectId)).toEqual([{ job_id: plan.jobId, estimate_item_id: line,
    item_id: item, quantity: 3, state: "live" }]);
  expect(await countOwnedReceipts(seeded.projectId)).toBe(1);
}

test("POSTE-RETENIR04 refuse un échec bloquant et une justification absente, puis rouvre une mesure modifiée", options, async ({ ui }) => {
  const { app, screen, army } = ui;
  const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "PREFUS" });
  const labels = ["Réseau bloqué", "Réseau à justifier", "Compteur"];
  const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-RETENIR-REFUS`, labels,
    referenceQuantities: { Compteur: 1 }, plans: [{ name: "refus.pdf", pdf: await fictionalSendPlanPdf("Plan des réseaux"),
      measures: Object.fromEntries(labels.map(label => [label, { quantity: 3, page: 2 }])) }] });
  const { jobId } = seeded.plans[0];
  await querySql(`update public.takeoff_items set rule_results=jsonb_build_array(jsonb_build_object('rule','dn_network',
    'version',2,'status','fail','code',case designation when 'Réseau bloqué' then 'DN_NETWORK_MATERIAL_BLOCKED' else 'DN_NETWORK_NETWORK_MISSING' end,
    'reason','Contrôle du réseau fictif','acceptable',designation='Réseau à justifier')) where job_id='${jobId}' and designation <> 'Compteur';
    update public.takeoff_items set confidence=0.1 where job_id='${jobId}' and designation='Compteur';`);
  async function openItem(label: string) {
    await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
    await waitForHydration(ui.browser);
    await screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click();
  }
  const retain = screen.getByRole("button", "Retenir cette mesure", { exact: true });
  await openItem(labels[0]);
  await expect(retain).toHaveCount(0);
  await expect(screen.getByText(/corrigez la contribution/i)).toBeVisible();
  await openItem(labels[1]);
  await expect(retain).toBeEnabled();
  await expect(screen.getByRole("link", /Justifier la contribution/)).toBeVisible();
  await openItem(labels[2]);
  await retain.click();
  const dialog = screen.getByRole("dialog");
  await dialog.getByRole("checkbox", /écart/).check();
  await expect(dialog.getByRole("button", "Retenir cette mesure", { exact: true })).toBeDisabled();
  await dialog.getByRole("checkbox", /preuve de la mesure/).check();
  await dialog.getByRole("button", "Retenir cette mesure", { exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(screen.getByText("Retenu sur ce plan · 3 u", { exact: true })).toBeVisible();
  await querySql(`update public.takeoff_items set quantity=4,evidence='Quantité vérifiée sur un autre repère fictif' where job_id='${jobId}' and designation='Compteur';`);
  // A second database session edits the row while this detail stays mounted. Returning focus revalidates the review.
  await expect.poll(() => ui.browser.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    return document.body.textContent?.includes("Quantité observée · 4 u") ?? false;
  }), { timeout: 20_000 }).toBe(true);
  await expect(screen.getByText(/^Retenu sur ce plan/)).toHaveCount(0);
  await expect(posteFigure(ui.browser, "Retenu au devis")).not.toHaveText("3 u");
  await expect(screen.getByText("Les éléments sur lesquels vous aviez retenu cette mesure ont changé. Vérifiez la mesure à nouveau.")).toBeVisible();
  await expect(screen.getByText("Quantité observée · 4 u", { exact: true })).toBeVisible();
  await expect(screen.getByText("Référence DPGF · 1 u", { exact: true })).toBeVisible();
  await expect(screen.getByText("Écart à la DPGF · 3 u", { exact: true })).toBeVisible();
  await expect(retain).toBeEnabled();
  await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
  await screen.getByRole("button","Envoyer ce plan au devis : « refus.pdf »", { exact: true }).click();
  // The postes that stay are grouped by reason: the reason is read on the group that names the poste.
  await expect(dialog.getByTestId(`item-send-not-sent-${seeded.items.Compteur}`)).toBeVisible();
  await expect(dialog.getByRole("list", "Postes non envoyés", { exact: true }).getByRole("listitem")
    .filter({ has: screen.getByTestId(`item-send-not-sent-${seeded.items.Compteur}`) })).toContainText(/accept/i);
  expect(await countOwnedReceipts(seeded.projectId)).toBe(0);
});

test("POSTE-RETENIR05 montre la preuve corrigée sur la révision à confirmer", options, async ({ ui }) => {
  const owner = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "PPREUVE" });
  const seeded = await seedItemSendAffaire(owner, { name: `${ui.army.runPrefix}-PREUVE`, labels: ["Compteur"],
    referenceQuantities: { Compteur: 1 }, plans: [{ name: "preuve.pdf", pdf: await fictionalSendPlanPdf("Plan des compteurs"),
      measures: { Compteur: { quantity: 3, page: 2 } } }] });
  await querySql(`update public.takeoff_items set source_page=7,evidence='Repère bleu corrigé',confidence=0.17
    where job_id='${seeded.plans[0].jobId}';`);
  await ui.app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
  await waitForHydration(ui.browser);
  await ui.screen.getByRole("link", "Détail de « Compteur » sur le plan").click();
  await ui.screen.getByRole("button", "Retenir cette mesure", { exact: true }).click();
  const dialog = ui.screen.getByRole("dialog", "Retenir cette mesure", { exact: true });
  await expect(dialog.getByText("Contribution · page 7", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Contribution · page 2", { exact: true })).toHaveCount(0);
  await expect(dialog).toContainText("Repère bleu corrigé");
  await expect(dialog).toContainText("Confiance · faible");
  await expect(dialog).toContainText("Quantité de la contribution · 3 u");
});
