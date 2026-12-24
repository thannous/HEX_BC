import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { profile } = vi.hoisted(() => ({ profile: { role: "engineer", tenant_role: "director" } }));
vi.mock("@/lib/auth/user-context", async (original) => ({ ...await original<object>(), useOptionalUserContext: () => ({ profile }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

const { EstimateEditorToolbar } = await import("./EstimateEditorToolbar");
afterEach(cleanup);

const onExportDpgfClient = vi.fn();
function openMenu(tenantRole: string, status: "draft" | "sent", menu = /Plus d.actions/) {
  profile.tenant_role = tenantRole;
  render(<EstimateEditorToolbar {...{ versionId: "version-1", title: "Devis fictif", status, autoSaveStatus: "saved", autoSaveStatusLabel: "À jour",
    canSend: status === "draft", onExportDpgfClient } as unknown as ComponentProps<typeof EstimateEditorToolbar>} />);
  fireEvent.click(screen.getByRole("button", { name: menu }));
}
const pdf = () => screen.queryByRole("button", { name: /PDF/ });
const MODEL = "Sauvegarder comme modèle";

describe("the « … » menu follows what the server lets the member write (#1541)", () => {
  it("offers both to an engineer", async () => {
    openMenu("engineer", "draft");
    expect(pdf()).toBeVisible();
    expect(await screen.findByText(MODEL)).toBeVisible();
  });

  it("offers a director neither a new PDF nor a saved model on a draft, and keeps a sent quote's PDF", () => {
    openMenu("director", "draft");
    expect(pdf()).toBeNull();
    expect(screen.queryByText(MODEL)).toBeNull();
    cleanup();
    openMenu("director", "sent");
    expect(pdf()).toBeVisible();
  });

  it("holds every export of the quote under « Exporter »", () => {
    openMenu("engineer", "draft", /Exporter/);
    for (const name of ["Excel (.xlsx)", "Fichier CSV (.csv)", "Exporter DPGF", "Exporter BDC V1.1", "Générer le PDF"]) {
      expect(screen.getByRole("button", { name })).toBeVisible();
    }
    fireEvent.click(screen.getByRole("button", { name: "DPGF client (Excel)" }));
    expect(onExportDpgfClient).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Exporter" })).toHaveAttribute("aria-expanded", "false");
    cleanup();
    openMenu("director", "draft", /Exporter/);
    expect(pdf()).toBeNull();
  });
});
