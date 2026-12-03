import { expect, type Screen } from "e2e";

const exact = { exact: true } as const;

export async function openTemplateSelection(screen: Screen) {
  const panel = screen.getByRole("region", "Postes à mesurer", exact);
  await panel.getByRole("button", "Appliquer un gabarit", exact).click();
  const picker = screen.getByRole("dialog", "Appliquer un gabarit", exact);
  await expect(picker).toBeVisible();
  return picker;
}

export async function selectNamedTemplate(
  picker: ReturnType<Screen["getByRole"]>, tab: "Mes gabarits" | "Entreprise", title: string,
) {
  await picker.getByRole("tab", tab, exact).click();
  const choice = picker.getByRole("button", title, exact);
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  return choice;
}

export async function showTemplatePreview(screen: Screen) {
  await screen.getByRole("dialog", "Appliquer un gabarit", exact)
    .getByRole("button", "Voir l’aperçu", exact).click();
  const preview = screen.getByRole("dialog", "Aperçu de l’application", exact);
  await expect(preview).toBeVisible();
  return preview;
}
