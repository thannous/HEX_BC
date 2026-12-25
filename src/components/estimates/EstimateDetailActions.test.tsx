import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { EstimateDetailActions } from "./EstimateDetailActions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

afterEach(cleanup);

it("offers the counter-study on a permitted draft even without another version", async () => {
  render(<EstimateDetailActions versionId="v1" versionStatus="draft" canEditVersion canStudy canCompare={false} canPrepareMail={false} canOpenReference={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Plus d'actions" }));
  expect(await screen.findByRole("link", { name: "Contre-étude" })).toHaveAttribute("href", "/dashboard/estimates/v1/contre-etude");
});

it("leads a reader who cannot edit an issued version to its CCTP reference, and offers nothing else", async () => {
  render(<EstimateDetailActions versionId="v1" versionStatus="sent" canEditVersion={false} canCompare={false} canPrepareMail={false} canOpenReference />);
  fireEvent.click(screen.getByRole("button", { name: "Plus d'actions" }));

  const link = await screen.findByRole("link", { name: "Référence CCTP" });
  expect(link.getAttribute("href")).toBe("/dashboard/estimates/v1/source-review");
  expect(screen.getByLabelText("Autres actions sur la version").querySelectorAll("a, button")).toHaveLength(1);
});

it("offers no reference to a reader whom its page would refuse", () => {
  const { container, rerender } = render(
    <EstimateDetailActions versionId="v1" versionStatus="sent" canEditVersion={false} canCompare={false} canPrepareMail={false} canOpenReference={false} />);
  expect(container.childElementCount).toBe(0);

  rerender(<EstimateDetailActions versionId="v1" versionStatus="sent" canEditVersion canCompare={false} canPrepareMail={false} canOpenReference={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Plus d'actions" }));
  expect(screen.queryByRole("link", { name: "Référence CCTP" })).toBeNull();
});
