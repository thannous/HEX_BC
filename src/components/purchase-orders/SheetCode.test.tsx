import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SheetCode } from "@/components/SheetCode";
import { readCategoryCodes, saveSheetCode } from "@/app/dashboard/admin/nomenclature/actions";

vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({ tenantId: "company", profile: { tenant_role: "admin", id: "owner" } }),
}));
vi.mock("@/app/dashboard/admin/nomenclature/actions", () => ({
  readCategoryCodes: vi.fn(), saveSheetCode: vi.fn(),
}));

const config = () => ({ provider: () => new Map(), dedupingInterval: 0 });
const supplier = { kind: "supplier", name: "Azur Métal", id: "1" } as const;

describe("Code de la fiche", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readCategoryCodes).mockResolvedValue({
      revision: 3, rules: { maximum: 10, target: 6, automatic: true },
      codes: { "supplier:1": "AZUR", "supplier:2": "ORME" },
    });
  });
  it("keeps the assigned code until an explicit save and blocks duplicates", async () => {
    const onDirtyChange = vi.fn();
    vi.mocked(saveSheetCode).mockResolvedValueOnce({ revision: 4 });
    render(<SWRConfig value={config()}><SheetCode entity={supplier} onDirtyChange={onDirtyChange} /></SWRConfig>);
    const field = await screen.findByLabelText("Code fournisseur");
    expect(field).toHaveValue("AZUR");
    fireEvent.change(field, { target: { value: "orme" } });
    expect(screen.getByText(/Code déjà utilisé/)).toBeVisible();
    expect(screen.getByText("Enregistrer le code")).toBeDisabled();
    fireEvent.click(screen.getByText("Utiliser AZURMETAL"));
    expect(onDirtyChange.mock.calls).toEqual([[true]]);
    expect(saveSheetCode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Enregistrer le code"));
    expect(await screen.findByText("Code enregistré.")).toBeVisible();
    expect(saveSheetCode).toHaveBeenCalledWith({ tenantId: "company", revision: 3, kind: "supplier", id: "1", code: "AZURMETAL" });
    expect(onDirtyChange.mock.calls).toEqual([[true], [false]]);
  });
  it("never carries an uncommitted value into a different sheet", async () => {
    const swr = config();
    const onDirtyChange = vi.fn();
    const sheet = (id: string) => <SWRConfig value={swr}><SheetCode entity={{ ...supplier, id }} onDirtyChange={onDirtyChange} /></SWRConfig>;
    const { rerender } = render(sheet("1"));
    fireEvent.change(await screen.findByLabelText("Code fournisseur"), { target: { value: "TEST" } });
    rerender(sheet("2"));
    await waitFor(() => expect(screen.getByLabelText("Code fournisseur")).toHaveValue("ORME"));
    expect(onDirtyChange.mock.calls).toEqual([[true], [false]]);
    expect(screen.queryByText("Enregistrer le code")).toBeNull();
  });
});
