import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

afterEach(cleanup);

describe("RowActionsMenu", () => {
  it("names the row, runs its actions and keeps what destroys for the end, apart", async () => {
    const user = userEvent.setup({ delay: null });
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(<RowActionsMenu name="Dépôt Nord" actions={[
      { label: "Supprimer", icon: null, destructive: true, onSelect: onDelete },
      { label: "Modifier", icon: null, onSelect: onEdit },
      false,
      { label: "Voir l’article", icon: null, href: "/dashboard/products" },
    ]} />);

    await user.click(screen.getByRole("button", { name: "Actions pour Dépôt Nord" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Modifier", "Voir l’article", "Supprimer"]);
    expect(screen.getByRole("separator")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Voir l’article" })).toHaveAttribute("href", "/dashboard/products");
    await user.click(screen.getByRole("menuitem", { name: "Modifier" }));
    expect(onEdit).toHaveBeenCalledOnce();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("keeps a name already in use, and does not run a disabled action", async () => {
    const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
    const onSelect = vi.fn();
    render(<RowActionsMenu label="Actions du bon BC-12" actions={[{ label: "Télécharger", icon: null, disabled: true, onSelect }]} />);
    await user.click(screen.getByRole("button", { name: "Actions du bon BC-12" }));
    await user.click(screen.getByRole("menuitem", { name: "Télécharger" }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("shows no button for a row without action", () => {
    render(<RowActionsMenu name="Dépôt Nord" actions={[false, null]} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("PageActionsMenu", () => {
  it("reads « Plus » when the menu holds an action of the work, its name still saying which menu", async () => {
    const user = userEvent.setup({ delay: null });
    const onSelect = vi.fn();
    render(<PageActionsMenu label="Autres actions des suggestions" showText><DropdownMenuItem onSelect={onSelect}>Exporter</DropdownMenuItem></PageActionsMenu>);
    const trigger = screen.getByRole("button", { name: "Plus · Autres actions des suggestions" });
    expect(trigger).toHaveTextContent("Plus");
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Exporter" }));
    expect(onSelect).toHaveBeenCalledOnce();
  });
});
