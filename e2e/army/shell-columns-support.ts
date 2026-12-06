import { expect, type Screen } from "e2e";

/**
 * Shows the shell's left columns (the rail and the page's sidebar) where the screen started them folded: from 64rem
 * a tool, production or plan-viewer screen (the estimate editor, the métrés page and its reviews, the lab) folds them
 * until the member presses « Colonnes de gauche » at the status band's start. Under 64rem, where there is no fold, or
 * where they already show, it does nothing. A press before hydration is lost, so it presses again until they show.
 */
export async function showLeftColumns(screen: Screen) {
  // The shell renders the fold with the page: once the page's main region shows, the fold shows from 64rem.
  await expect(screen.getByRole("main")).toBeVisible({ timeout: 60_000 });
  const fold = screen.getByRole("button", "Colonnes de gauche", { exact: true });
  if (!await fold.isVisible()) return;
  await expect.poll(async () => {
    if (await fold.getAttribute("aria-expanded") === "false") await fold.click();
    return fold.getAttribute("aria-expanded");
  }, { timeout: 30_000 }).toBe("true");
}
