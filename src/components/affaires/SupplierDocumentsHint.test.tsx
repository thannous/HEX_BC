import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import AffaireMaterialRequestsPage from "@/app/dashboard/affaires/[projectId]/demandes-materiel/page";
import { loadMaterialRequestAffaire } from "@/app/dashboard/affaires/[projectId]/demandes-materiel/_lib/affaire";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import { SupplierDocumentsHint } from "./SupplierDocumentsHint";

vi.mock("@/app/dashboard/affaires/[projectId]/demandes-materiel/_lib/affaire", () => ({ loadMaterialRequestAffaire: vi.fn() }));
vi.mock("@/components/material-requests/AffaireSupplyCost", () => ({ AffaireSupplyCost: () => null }));
vi.mock("@/components/material-requests/MaterialRequestsList", () => ({ MaterialRequestsList: () => null }));
vi.mock("./affaire-page-navigation", () => ({ AffairePagesSections: () => null }));

const projectId = "11111111-1111-4111-8111-111111111111";
const linkName = "Importer un tarif fournisseur";

function expectWorkbookPreview() {
  const link = screen.getByRole("link", { name: linkName });
  expect(link).toBeVisible();
  expect(link).toHaveAttribute("href", "/dashboard/products/import-workbook");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link).toHaveAccessibleDescription("Excel · catalogue de l’entreprise Ouvre un nouvel onglet.");
}

function renderHint(tenantRole: UserProfile["tenant_role"]) {
  const profile: UserProfile = {
    id: "buyer", full_name: "Exemple", phone: null, job_title: null, work_email: null, role: "buyer",
    ui_mode: "expert", tenant_id: "company", tenant_role: tenantRole,
  };
  render(<UserProvider initialUserEmail="" initialProfile={profile}><SupplierDocumentsHint /></UserProvider>);
}

it.each(["admin", "engineer"] as const)("offers the supplier workbook outside the quote disclosure for %s", role => {
  renderHint(role);
  const disclosure = screen.getByRole("button", { name: "Devis et confirmations" });
  expect(disclosure).toHaveAttribute("aria-expanded", "false");
  expectWorkbookPreview();
  fireEvent.click(disclosure);
  expect(screen.getByText(/Joignez le devis à la demande de matériel/u)).toBeVisible();
});

it.each(["viewer", "director", null] as const)("keeps the quote instructions without offering catalogue writes for %s", role => {
  renderHint(role);
  expect(screen.queryByRole("link", { name: linkName })).toBeNull();
  expect(screen.getByRole("button", { name: "Devis et confirmations" })).toBeVisible();
});

it.each([true, false])("uses the catalogue permission from the purchasing page (canEditCatalogue=%s)", async canEditCatalogue => {
  vi.mocked(loadMaterialRequestAffaire).mockResolvedValueOnce({
    id: projectId, name: "École des Tilleuls", canEditCatalogue, canCreateSupplyType: false,
  });
  render(await AffaireMaterialRequestsPage({ params: Promise.resolve({ projectId }) }));
  expect(screen.getByRole("heading", { name: "Achats" })).toBeVisible();
  if (canEditCatalogue) expectWorkbookPreview();
  else expect(screen.queryByRole("link", { name: linkName })).toBeNull();
});
