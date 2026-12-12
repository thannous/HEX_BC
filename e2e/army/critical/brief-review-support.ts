import { expect } from "e2e";
import type { hydratedUi } from "./hydration-support";

export const reviewedSections = ["scope", "assumptions", "vigilance_points", "missing_elements"] as const;

export async function reviewBriefSections(screen: ReturnType<typeof hydratedUi>["screen"]) {
  const brief = screen.getByRole("region", "Brief affaire", { exact: true });
  await expect(brief).toBeVisible();
  for (const label of ["Périmètre", "Hypothèses", "Points de vigilance", "Réserves"]) {
    await brief.getByRole("tab", new RegExp(`^${label}`)).click();
    const validate = brief.getByRole("button", `Valider la rubrique – ${label}`, { exact: true });
    if (await validate.isVisible()) await validate.click();
  }
  await expect(brief.getByRole("button", "Confirmer sans métré", { exact: true })).toBeEnabled();
  await expect(brief.getByRole("button", "Préparer le métré", { exact: true })).toBeEnabled();
}
