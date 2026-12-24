import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TemplateLibrary } from "@/app/dashboard/orders/templates/TemplateLibrary";
import { publishTemplates } from "@/app/dashboard/orders/templates/actions";
import { bankSchema, readBank, readOrderTemplate } from "@/lib/purchase-orders/templates";
import { pageEnds } from "@/components/documents/OrderSheetV1";

vi.mock("@/app/dashboard/orders/templates/actions", () => ({
  publishTemplates: vi.fn(async () => ({ revision: 1 })),
}));

const company = {
  tenantId: "44444444-4444-4444-8444-444444444444", tenantName: "Exemple SA", revision: 0, hydro: false, bank: null,
};

describe("order templates", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("never applies the current company to legacy orders or a saved preset", () => {
    expect(readOrderTemplate(null)).toBeNull();
    const saved = { version: 1, tenantName: "Exemple initial", hydro: false, preset: "classic" };
    const current = readBank(company).bank;
    current.models[0]!.message = "Message modifié";
    expect(readOrderTemplate(saved)?.company.name).toBe("Exemple initial");
    expect(readOrderTemplate(saved)?.model.message).not.toBe(current.models[0]!.message);
    expect(readBank(company).bank.company.logo).toBe("");
    expect(() => readOrderTemplate({ ...saved, version: 2 })).toThrow();
    current.company.logo = "https://example.invalid/logo.jpg";
    expect(bankSchema.safeParse(current).success).toBe(false);
  });

  it("lets a member preview all layouts without publishing", () => {
    render(<TemplateLibrary initial={readBank(company)} admin={false} />);
    expect(screen.getByRole("button", { name: /Classique/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Chantier avec visa" }));
    expect(screen.getByText("Accord du fournisseur")).toBeVisible();
    expect(screen.queryByText("Enregistrer les modèles")).toBeNull();
  });

  it("publishes the administrator's copy with its own default for that company only", async () => {
    const initial = readBank(company);
    render(<TemplateLibrary initial={initial} admin />);
    fireEvent.click(screen.getByRole("button", { name: "Dupliquer" }));
    fireEvent.change(screen.getByLabelText("Nom du modèle"), { target: { value: "Fournitures" } });
    fireEvent.click(screen.getByText("Définir par défaut"));
    fireEvent.click(screen.getByText("Enregistrer les modèles"));
    expect(await screen.findByText("Modèles de l’entreprise enregistrés.")).toBeVisible();
    const [tenantId, revision, bank] = vi.mocked(publishTemplates).mock.calls[0]!;
    expect([tenantId, revision, bank.preferred]).toEqual([company.tenantId, 0, bank.models[3]!.id]);
    expect(bank.models[3]!.title).toBe("Fournitures");
    expect(initial.bank.preferred).toBe("classic");
    expect(initial.bank.models).toHaveLength(3);
  });

  it("moves the sole row with its totals instead of overflowing the physical sheet", () => {
    expect(pageEnds([100], 220, 900, 120)).toEqual([1]);
    expect(pageEnds([100], 200, 900, 120)).toEqual([0, 1]);
    expect(pageEnds([100, 100], 70, 900, 120)).toEqual([0, 2]);
    expect(pageEnds([850], 200, 900, 120)).toEqual([0, 1, 1]);
    expect(pageEnds([850], 870, 900, 120)).toEqual([1, 1]);
  });

  it("keeps the summary with the last lines for short and long orders", () => {
    expect(pageEnds([100], 400, 900, 120)).toEqual([1]);
    expect(pageEnds(Array(10).fill(40), 450, 900, 120)).toEqual([7, 10]);
    expect(pageEnds(Array(44).fill(36), 510, 900, 120)).toEqual([14, 39, 44]);
    expect(pageEnds(Array(100).fill(36), 510, 900, 120)).toEqual([14, 39, 64, 89, 100]);
  });
});
