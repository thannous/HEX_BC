import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { DossierUnreadAlert } from "./DossierUnreadAlert";

it("says that the dossier could still not be read after a retry", async () => {
  const onRetry = vi.fn(async () => false);
  render(<DossierUnreadAlert reason="Vos pièces n’ont pas pu être affichées." onRetry={onRetry} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Vos pièces n’ont pas pu être affichées.");

  await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));

  expect(onRetry).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).toHaveTextContent("Toujours impossible. Réessayez dans un instant.");
  expect(screen.getByRole("button", { name: "Réessayer" })).toBeEnabled();
});
