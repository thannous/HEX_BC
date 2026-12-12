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
