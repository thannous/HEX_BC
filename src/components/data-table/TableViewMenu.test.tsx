import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TableViewMenu } from "@/components/data-table/TableViewMenu";
import { tableDensityKey, useTableDensity } from "@/components/data-table/table-density";
import { PRODUCT_COLUMNS, PRODUCTS_TABLE_ID } from "@/components/products/product-columns";
import { useProductColumns } from "@/components/products/useProductColumns";

/**
 * Failure modes guarded here (« Affichage » of a data table):
 *  1. the row height cannot be found or named by a screen reader;
 *  2. a choice is not remembered, or the page starts on the comfortable rows when nothing was chosen;
 *  3. the list can no longer be read again, or can be asked twice while it is being read.
 */

function Harness({ pending = false, onRefresh = vi.fn() }: { pending?: boolean; onRefresh?: () => void }) {
  const [density, setDensity] = useTableDensity(PRODUCTS_TABLE_ID);
  const columns = useProductColumns();
  return (
    <>
      <TableViewMenu refresh={{ label: "Actualiser les produits", pending, onRefresh }}
        density={{ value: density, onChange: setDensity }} columns={{ definitions: PRODUCT_COLUMNS, state: columns }} />
      <output aria-label="Densité appliquée">{density}</output>
    </>
  );
}

const open = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Affichage" }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("TableViewMenu", () => {
  it("starts compact and remembers the comfortable rows (1, 2)", async () => {
    const user = userEvent.setup({ delay: null });
    const view = render(<Harness />);
    await open(user);

    expect(await screen.findByRole("group", { name: "Hauteur des lignes" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "Compacte" })).toBeChecked();
    expect(screen.getByLabelText("Densité appliquée")).toHaveTextContent("compact");

    await user.click(screen.getByRole("menuitemradio", { name: "Confortable" }));
    expect(screen.getByLabelText("Densité appliquée")).toHaveTextContent("comfortable");
    // Outside UserProvider (no signed-in person): the guest key.
    expect(window.localStorage.getItem(tableDensityKey(PRODUCTS_TABLE_ID, null, null))).toBe("comfortable");

    view.unmount();
    render(<Harness />);
    await open(user);
    expect(await screen.findByRole("menuitemradio", { name: "Confortable" })).toBeChecked();
  });

  it("reads the list again, never twice at once (3)", async () => {
    const user = userEvent.setup({ delay: null });
    const onRefresh = vi.fn();
    const view = render(<Harness onRefresh={onRefresh} />);
    await open(user);
    await user.click(await screen.findByRole("menuitem", { name: "Actualiser les produits" }));
    expect(onRefresh).toHaveBeenCalledOnce();

    view.unmount();
    render(<Harness pending onRefresh={onRefresh} />);
    await open(user);
    const item = await screen.findByRole("menuitem", { name: "Actualisation en cours" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    await user.click(item);
    expect(onRefresh).toHaveBeenCalledOnce();
  });
});
