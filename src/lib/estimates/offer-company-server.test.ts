import { describe, expect, it, vi } from "vitest";
import { readBank } from "@/lib/purchase-orders/templates";
import { estimatePreviewCompany, loadOfferCompany } from "./offer-company-server";
import { loadVerifiedOfferDocument } from "./offer-document";

vi.mock("./offer-document", () => ({ loadVerifiedOfferDocument: vi.fn() }));

const tenantId = "733267ae-e5b8-4e08-b3bb-f43ddc1ac46d";
const initial = { tenantId, tenantName: "Atelier fictif", hydro: false, revision: 0, bank: null };
function fixture(data: unknown = initial) {
  const rpc = vi.fn().mockResolvedValue({ data, error: null });
  return { scope: { tenantId, supabase: { rpc } as never }, rpc };
}

describe("company identity for quotes", () => {
  it("reads the user's company and keeps an incomplete profile free of defaults", async () => {
    const { scope, rpc } = fixture();
    const company = await loadOfferCompany(scope);
    expect(rpc).toHaveBeenCalledWith("read_order_template_bank", { p_tenant_id: tenantId });
    expect(company).toMatchObject({ name: initial.tenantName, logo: "", address: { street: "" }, legal: { siret: "", vat: "" } });
    await expect(loadOfferCompany({ ...scope, tenantId: "other" })).rejects.toThrow("entreprise du devis");
  });
  it("freezes the selected image and contact data without copying later profile changes", async () => {
    const preset = await loadOfferCompany(fixture({ ...initial, hydro: true }).scope);
    expect(preset.logo?.startsWith("data:image/jpeg;base64,/9j/")).toBe(true);
    const { bank } = readBank(initial);
    Object.assign(bank.company, { logo: preset.logo, seat: "Rue A\n Ville", phone: "01 · 02" });
    const { scope, rpc } = fixture({ ...initial, bank });
    const captured = await loadOfferCompany(scope);
    bank.company.logo = "";
    bank.company.seat = "Rue B";
    expect((await loadOfferCompany(scope)).logo).toBe("");
    rpc.mockClear();
    vi.mocked(loadVerifiedOfferDocument).mockResolvedValueOnce({ proof: { clientContractSnapshot: { company: captured } } } as never);
    const reprint = await estimatePreviewCompany({ ...scope, status: "sent", seal_hash: "seal", versionId: "issued" });
    expect(reprint.logo === preset.logo).toBe(true);
    expect(reprint.registeredOffice.street).toBe("Rue A Ville");
    expect(reprint.phone).toEqual({ landline: "01", mobile: "02" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("freezes public registration details without duplicating labels or including free-form notes", async () => {
    const { bank } = readBank(initial);
    Object.assign(bank.company, { form: "SAS", capital: "10 000", siren: "SIREN 000 000 000",
      registry: "RCS Belle-Rive", additional: "Note non destinée au devis" });
    const other = await loadOfferCompany(fixture({ ...initial, bank }).scope);
    expect(other.tagline).toBe("SAS au capital de 10 000 €");
    const company = await loadOfferCompany(fixture({ ...initial, bank, hydro: true }).scope);
    expect(company.tagline).toBe("SAS au capital de 10 000 € · SIREN 000 000 000 · RCS Belle-Rive");
  });
  it("uses the company name if the stored JPEG cannot be read", async () => {
    const { bank } = readBank(initial);
    bank.company.logo = "data:image/jpeg;base64,/9j/AA==";
    expect(await loadOfferCompany(fixture({ ...initial, bank }).scope)).toMatchObject({ name: initial.tenantName, logo: "" });
  });
  it("never defaults to another company if a previous copy cannot be verified", async () => {
    const { scope, rpc } = fixture();
    vi.mocked(loadVerifiedOfferDocument).mockRejectedValueOnce(new Error("invalid"));
    for (const seal_hash of [null, "invalid"]) {
      const result = await estimatePreviewCompany({ ...scope, versionId: "legacy", status: "sent", seal_hash });
      expect(result).toMatchObject({ name: "Identité de l’entreprise indisponible", logo: "", address: { street: "" } });
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});
