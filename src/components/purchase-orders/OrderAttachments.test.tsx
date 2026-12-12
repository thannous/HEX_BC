import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it } from "vitest";

import { ConfirmProvider } from "@/components/feedback/confirm-provider";
import { DevisManager } from "@/components/DevisManager";
import type { DevisItem } from "@/components/DevisList";

const quote: DevisItem = {
  id: "document", name: "Devis", originalFilename: "devis.pdf", fileSizeBytes: 1200, mimeType: "application/pdf",
  createdAt: "2026-12-01T10:00:00Z", position: 1, downloadUrl: "https://example.test/devis.pdf",
};

function show(items: DevisItem[], canManage = true) {
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false }}>
      <ConfirmProvider>
        <DevisManager orderId="order" initialItems={items} canManage={canManage} />
      </ConfirmProvider>
    </SWRConfig>,
  );
}

describe("order attachments", () => {
  afterEach(cleanup);

  it("uses the drop zone as the empty state and keeps it available when collapsed", () => {
    show([]);
    expect(screen.getByRole("button", { name: /Zone de dépôt/ })).toBeVisible();
    expect(screen.queryByText(/Aucun document/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replier la zone de dépôt" }));
    expect(screen.getByText("Aucun document joint.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter des documents" }));
    expect(screen.getByRole("button", { name: /Zone de dépôt/ })).toBeVisible();
  });

  it.each([true, false])("keeps document actions accessible with management set to %s", (canManage) => {
    show([quote], canManage);
    expect(screen.getByRole("button", { name: "Aperçu de Devis" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Télécharger Devis" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Zone de dépôt/ })).toBeNull();
    for (const name of ["Ajouter des documents", "Renommer Devis", "Supprimer Devis"]) {
      expect(Boolean(screen.queryByRole("button", { name }))).toBe(canManage);
    }
  });
});
