import { expect, type Screen } from "e2e";

/**
 * Shows the shell's left columns (the rail and the page's sidebar) where the screen started them folded: from 64rem
 * a tool, production or plan-viewer screen (the estimate editor, the métrés page and its reviews, the lab) folds them
 * until the member presses « Colonnes de gauche » at the status band's start. Under 64rem, where there is no fold, or
 * where they already show, it does nothing.
 *
 * A press before hydration is lost: the state stays folded, and it presses again until the columns show. A press that
 * cannot land on the fold (a layer over it: a development overlay, a menu left open) fails at once, the browser naming
 * that layer, rather than as a state that never comes.
 */
export async function showLeftColumns(screen: Screen) {
  // The shell renders the fold with the page: once the page's main region shows, the fold shows from 64rem.
  await expect(screen.getByRole("main")).toBeVisible({ timeout: 60_000 });
  const fold = screen.getByRole("button", "Colonnes de gauche", { exact: true });
  if (!await fold.isVisible()) return;
  const deadline = Date.now() + 30_000;
  while (await fold.getAttribute("aria-expanded") !== "true") {
    if (Date.now() > deadline) throw new Error("« Colonnes de gauche » was pressed for 30 s and the columns never showed.");
    await fold.click({ timeout: 10_000 });
    // The press either shows the columns or was lost before hydration (the loop presses again).
    await expect(fold).toHaveAttribute("aria-expanded", "true", { timeout: 2_000 }).catch(() => undefined);
  }
}
