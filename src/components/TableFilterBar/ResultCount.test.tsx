import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ResultCount } from "@/components/TableFilterBar/ResultCount";

afterEach(cleanup);

const renderCount = (filteredCount: number, totalCount: number) => render(
  <ResultCount filteredCount={filteredCount} totalCount={totalCount} label="tarifs" activeFilterCount={0}
    searchValue="" onClearAll={() => undefined} />,
);

describe("ResultCount", () => {
  it("agrees the label with the count", () => {
    renderCount(1, 1);
    expect(screen.getByRole("status").textContent).toBe("1 tarif");
    cleanup();
    renderCount(0, 0);
    expect(screen.getByRole("status").textContent).toBe("0 tarif");
    cleanup();
    renderCount(12, 12);
    expect(screen.getByRole("status").textContent).toBe("12 tarifs");
  });

  it("agrees with the total when the list is filtered", () => {
    renderCount(0, 1);
    expect(screen.getByRole("status").textContent).toBe("Affichage de 0 sur 1 tarif");
    cleanup();
    renderCount(1, 7);
    expect(screen.getByRole("status").textContent).toBe("Affichage de 1 sur 7 tarifs");
  });

  it("only hides a repeated total while the list has no active filters", () => {
    const props = { totalInHeader: true, activeFilterCount: 0, searchValue: "", label: "tarifs",
      totalCount: 4, filteredCount: 4, onClearAll: () => undefined };
    const { rerender } = render(<ResultCount {...props} />);
    expect(screen.getByRole("status")).toHaveClass("sr-only");
    rerender(<ResultCount {...props} searchValue="tube" />);
    expect(screen.getByRole("status")).not.toHaveClass("sr-only");
    expect(screen.getByRole("button", { name: "Effacer tous les filtres" })).toBeEnabled();
    rerender(<ResultCount {...props} filteredCount={2} />);
    expect(screen.getByRole("status")).not.toHaveClass("sr-only");
    expect(screen.getByRole("status")).toHaveTextContent("2 sur 4 tarifs");
  });
});
