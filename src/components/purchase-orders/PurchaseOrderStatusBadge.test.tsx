import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { PurchaseOrderStatusBadge } from "./PurchaseOrderStatusBadge";

it.each([
  ["draft", false, "Brouillon"], ["draft", true, "Validée en interne"], ["sent", true, "Envoyée"],
  ["received", false, "Réceptionnée"], ["canceled", false, "Annulée"], ["on_hold", false, "on_hold"],
])("shows an order %s (validated: %s) as « %s »", (status, validated, word) => {
  render(<PurchaseOrderStatusBadge status={status} validated={validated} />);
  expect(screen.getByText(word)).toBeVisible();
});
