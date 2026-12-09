import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { ProductsTableDensityControl } from "@/components/products/ProductsTableDensityControl";
import { productsTableDensityKey, useProductsTableDensity } from "@/components/products/products-table-density";

/**
 * Failure modes guarded here (products table density control):
 *  1. the setting cannot be found or named by a screen reader;
 *  2. a choice is not remembered, or the page starts on the comfortable rows when nothing was chosen.
 */

function Harness() {
  const [density, setDensity] = useProductsTableDensity();
  return (
    <>
      <ProductsTableDensityControl value={density} onChange={setDensity} />
      <output aria-label="Densité appliquée">{density}</output>
    </>
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("ProductsTableDensityControl", () => {
  it("starts compact and remembers the comfortable rows (1, 2)", async () => {
    const user = userEvent.setup({ delay: null });
    const view = render(<Harness />);

    const control = screen.getByRole("radiogroup", { name: "Affichage des lignes" });
    expect(control).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Compacte" })).toBeChecked();
    expect(screen.getByLabelText("Densité appliquée")).toHaveTextContent("compact");

    await user.click(screen.getByRole("radio", { name: "Confortable" }));
    expect(screen.getByLabelText("Densité appliquée")).toHaveTextContent("comfortable");
    // Outside UserProvider (no signed-in person): the guest key.
    expect(window.localStorage.getItem(productsTableDensityKey(null, null))).toBe("comfortable");

    view.unmount();
    render(<Harness />);
    expect(screen.getByRole("radio", { name: "Confortable" })).toBeChecked();
  });
});
