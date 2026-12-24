import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { EstimateDetailActionsMenu } from "./EstimateDetailActionsMenu";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

afterEach(cleanup);

it("leads a reader who cannot edit an issued version to its CCTP reference, and offers nothing else", async () => {
  render(<EstimateDetailActionsMenu versionId="v1" versionStatus="sent" canEditVersion={false} canOpenReference />);
  fireEvent.click(screen.getByRole("button", { name: "Plus d'actions" }));

  const link = await screen.findByRole("link", { name: "Référence CCTP" });
  expect(link.getAttribute("href")).toBe("/dashboard/estimates/v1/source-review");
  expect(screen.getByLabelText("Autres actions sur la version").querySelectorAll("a, button")).toHaveLength(1);
});

it("offers no reference to a reader whom its page would refuse", () => {
  const { container, rerender } = render(
    <EstimateDetailActionsMenu versionId="v1" versionStatus="sent" canEditVersion={false} canOpenReference={false} />);
  expect(container.childElementCount).toBe(0);

  rerender(<EstimateDetailActionsMenu versionId="v1" versionStatus="sent" canEditVersion canOpenReference={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Plus d'actions" }));
  expect(screen.queryByRole("link", { name: "Référence CCTP" })).toBeNull();
});
