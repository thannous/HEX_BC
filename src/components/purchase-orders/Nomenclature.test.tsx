import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Nomenclature } from "@/app/dashboard/admin/nomenclature/Nomenclature";
import { saveNaming } from "@/app/dashboard/admin/nomenclature/actions";

vi.mock("@/app/dashboard/admin/nomenclature/actions", () => ({ saveNaming: vi.fn() }));

const projectId = "a9370000-0000-4000-8000-000000000201";
const tenantId = "a9370000-0000-4000-8000-000000000101";

describe("Nomenclature de l’entreprise", () => {
  it("shows the last available number and distinguishes exhausted series from January", () => {
    render(<Nomenclature company="Exemple" tenantId={tenantId} naming={{
      issuer: "ABCDE", options: null, revision: 3, counters: { COM: 99998, DEV: 99999 }, month: "2612",
      amendments: {}, codes: {},
    }} entities={[]} />);
    expect(screen.getByText(/ABCDE-COM-2612-99999_/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Devis/ }));
    expect(screen.getByText(/Série DEV épuisée/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Copier/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Compteur annuel/ }));
    expect(screen.getByText("Série épuisée")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Simuler janvier prochain" }));
    expect(screen.getByText("ABCDE-DEV-2701-1")).toBeVisible();
    expect(screen.getByText("ABCDE-COM-2701-1")).toBeVisible();
    expect(screen.getByText("ABCDE-FAC-2701-1")).toBeVisible();
  });

  it("proposes a free alternative and limits new codes across all three categories", () => {
    render(<Nomenclature company="Exemple" tenantId={tenantId} naming={{
      issuer: "XYZ", options: null, revision: 3, counters: {}, month: "2612", amendments: {},
      codes: { ["supplier:" + tenantId]: "ORME" },
    }} entities={[
      { id: tenantId, name: "Orme", kind: "supplier" },
      { id: projectId, name: "Ormeau", kind: "supplier" },
      { id: tenantId, name: "Client", kind: "customer" },
    ]} />);
    fireEvent.click(screen.getByRole("tab", { name: "Codes" }));
    fireEvent.change(screen.getByLabelText(/Longueur maximale/), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Fournisseurs" }));
    fireEvent.change(screen.getByLabelText("Ormeau"), { target: { value: "orme" } });
    expect(screen.getAllByText("Code déjà utilisé")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Appliquer la suggestion pour Ormeau" }));
    expect(screen.getByLabelText("Ormeau")).toHaveValue("ORM2");
    expect(screen.queryByText("Code déjà utilisé")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clients" }));
    expect(screen.getByLabelText("Client")).toHaveAttribute("maxlength", "4");
  });

  it("keeps the form after a conflict and only sends changed short codes with the loaded revision", async () => {
    vi.mocked(saveNaming).mockResolvedValueOnce({ error: "La nomenclature a changé." }).mockResolvedValueOnce({ revision: 4 });
    render(<Nomenclature company="Exemple" tenantId={tenantId} naming={{
      issuer: "XYZ", options: null, revision: 3, counters: { COM: 9 }, month: "2612", amendments: {},
      codes: { ["customer:" + tenantId]: "BATI" },
    }} entities={[
      { id: projectId, name: "Affaire Orme", kind: "project", estimate_reference: "XYZ-DEV-2612-4" },
      { id: tenantId, name: "Bâtiment", kind: "customer" },
    ]} />);
    expect(screen.getByText("XYZ-COM-2612-10_ORION_TUBEX.pdf")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Avenant/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bon de livraison" })).toBeDisabled();
    for (const code of ["SIT", "FAC", "AVO"]) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(code) }));
      expect(screen.getByText("XYZ-" + code + "-2612-1")).toBeVisible();
      expect(screen.getByText(/Aperçu du numéro de suivi interne/)).toBeVisible();
    }
    fireEvent.click(screen.getByRole("button", { name: "Modifier le code" }));
    fireEvent.change(screen.getByLabelText("Code entreprise"), { target: { value: "acm" } });
    fireEvent.click(screen.getByRole("tab", { name: "Documents" }));
    fireEvent.click(screen.getByRole("button", { name: /^Devis/ }));
    expect(screen.getByText("ACM-DEV-2612-1_ORION_BATI_PLOMBERIE_V2.pdf")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Avenant/ }));
    fireEvent.change(screen.getByLabelText("Affaire de la série DEV"), { target: { value: projectId } });
    fireEvent.change(screen.getByLabelText("N° d’avenant", { selector: 'input[type="number"]' }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("tab", { name: "Codes" }));
    expect(screen.getByLabelText("Code entreprise")).toHaveValue("ACM");
    const field = screen.getByLabelText("Affaire Orme");
    fireEvent.change(field, { target: { value: "fg" } });
    const save = screen.getByRole("button", { name: "Enregistrer" });
    fireEvent.click(save);
    expect(saveNaming).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "orme" } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("La nomenclature a changé."));
    expect(field).toHaveValue("ORME");
    expect(saveNaming).toHaveBeenCalledWith(expect.objectContaining({
      tenantId, revision: 3, issuer: "ACM", codes: { ["project:" + projectId]: "ORME" }, amendments: { [projectId]: 2 },
    }));
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    expect(await screen.findByText("Nomenclature enregistrée.")).toBeVisible();
    expect(save).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
