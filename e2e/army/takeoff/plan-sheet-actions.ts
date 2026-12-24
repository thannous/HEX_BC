import { expect, type Screen } from "e2e";

// Always open the named plan's menu before checking permissions. A closed menu
// would make an assertion that an action is absent pass even for a writer.
export async function planActions(screen: Screen, filename?: string, options?: { timeout?: number }) {
  const button = filename
    ? screen.getByRole("button", `Actions du plan ${filename}`, { exact: true })
    : screen.getByRole("table", "Plans du métré", { exact: true }).getByRole("button", /^Actions du plan /).first();
  await button.click(options);
  const menu = screen.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}

export async function openPlanSend(screen: Screen, filename: string, options?: { timeout?: number }) {
  const menu = await planActions(screen, filename, options);
  await menu.getByRole("menuitem", "Envoyer ce plan au devis", { exact: true }).click(options);
}

export async function planHistory(screen: Screen, filename?: string) {
  const menu = await planActions(screen, filename);
  await menu.getByRole("menuitem", /^Historique \(/).click();
  return screen.getByRole("dialog", "Historique du plan", { exact: true });
}

/** « Revue de l’affaire » from Métrés: the page's first action once its list is accepted, else in « Plus ». */
export async function openAffaireReview(screen: Screen) {
  const more = screen.getByRole("button", /^Plus · Autres actions du métré$/);
  await expect(more).toBeVisible();
  const action = screen.getByRole("link", "Revue de l’affaire", { exact: true });
  if (await action.count()) {
    await action.click();
    return;
  }
  await more.click();
  await screen.getByRole("menuitem", "Revue de l’affaire", { exact: true }).click();
}
