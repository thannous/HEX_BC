import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { EstimateStatusBadge } from "./EstimateStatusBadge";

it.each([
  ["draft", "Brouillon"], ["sending", "Envoi en cours"], ["sent", "Envoyé"], ["accepted", "Accepté"],
  ["rejected", "Refusé"], ["expired", "Expiré"], ["archived", "Archivé"],
] as const)("says an estimate %s is « %s »", (status, word) => {
  render(<EstimateStatusBadge status={status} />);
  expect(screen.getByText(word)).toBeVisible();
});
