import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ListPagination } from "@/components/catalogue/ListPagination";

const noop = () => undefined;
const sizes = { itemsLabel: "Tarifs", pageSizes: [25, 50, 100] as const, onPageSizeChange: noop };

describe("ListPagination", () => {
  it("draws nothing for a list that fits on one page", () => {
    const { container, rerender } = render(
      <ListPagination label="Pagination des tarifs" {...sizes} page={1} totalPages={1} pageSize={25} total={4} onPageChange={noop} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<ListPagination label="Pagination des tarifs" {...sizes} page={1} totalPages={1} pageSize={100} total={4} onPageChange={noop} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ListPagination label="Pagination du registre" hasPrevious={false} hasNext={false} onPrevious={noop} onNext={noop} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says the place in the list and moves by one page", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    const { rerender } = render(
      <ListPagination label="Pagination des tarifs" {...sizes} page={1} totalPages={33} pageSize={25} total={807} onPageChange={change} />,
    );
    expect(screen.getByText("1–25 sur 807")).toBeVisible();
    expect(screen.getByRole("button", { name: "Précédent" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Suivant" }));
    expect(change).toHaveBeenLastCalledWith(2);
    rerender(<ListPagination label="Pagination des tarifs" {...sizes} page={33} totalPages={33} pageSize={25} total={807} onPageChange={change} />);
    expect(screen.getByText("801–807 sur 807")).toBeVisible();
    expect(screen.getByRole("button", { name: "Suivant" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Précédent" }));
    expect(change).toHaveBeenLastCalledWith(32);
  });

  it("keeps the way back to a smaller page once a larger one holds the whole list", async () => {
    const user = userEvent.setup();
    const resize = vi.fn();
    render(<ListPagination label="Pagination des tarifs" {...sizes} page={1} totalPages={1} pageSize={100} total={60}
      onPageChange={noop} onPageSizeChange={resize} />);
    expect(screen.queryByRole("button", { name: "Suivant" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "100 par page" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "25 par page" }));
    expect(resize).toHaveBeenCalledWith(25);
  });

  it("steps through a list read by cursor, without a total", async () => {
    const user = userEvent.setup();
    const next = vi.fn();
    const { rerender } = render(<ListPagination label="Pagination du registre" hasPrevious={false} hasNext onPrevious={noop} onNext={next} />);
    expect(screen.getByRole("navigation", { name: "Pagination du registre" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Suivant" }));
    expect(next).toHaveBeenCalledOnce();
    rerender(<ListPagination label="Pagination du registre" hasPrevious hasNext pending onPrevious={noop} onNext={next} />);
    expect(screen.getByRole("button", { name: "Suivant" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Précédent" })).toBeDisabled();
  });
});
