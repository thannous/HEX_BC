import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import { LineSales, LineSalesButton } from "./LineSales";

afterEach(cleanup);

it("propose une seule entrée par vente et n’affiche aucune entrée hors session de devis", () => {
  const session = { projectId: "p", versionId: "v", token: "t", owner: { tenantId: "org", userId: "u" } };
  const article = { id: "a", parent_id: null, title: "Tube", product_id: "p", pricing_status: "priced", item_type: "line" } as EditorEstimateItem;
  const items: EditorEstimateItem[] = [
    article, { ...article, id: "b", title: "Libre", product_id: null },
    { ...article, id: "c", parent_id: "kit", title: "Composant" },
    { ...article, id: "kit", item_type: "section", title: "Réseau", source_metadata: { kit_metier: true } },
    { ...article, id: "child", parent_id: "kit", item_type: "section", title: "Sous-kit", source_metadata: { kit_metier: true } },
  ];
  const rows = items.map(item => <LineSalesButton key={item.id} item={item} />);
  const props = { flags: {}, apply: vi.fn(), items, currency: "EUR" as const };
  const { rerender } = render(<LineSales {...props} session={session}>{rows}</LineSales>);
  expect(screen.getAllByRole("button").map(button => button.getAttribute("aria-label")))
    .toEqual(["Prix de vente · Tube", "Prix de vente · Réseau"]);
  rerender(<LineSales {...props}>{rows}</LineSales>);
  expect(screen.queryByRole("button")).toBeNull();
});
