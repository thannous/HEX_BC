import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuChoiceItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

// The screens were written for popups that live in <body>. Ways a popup rendered where it is declared misleads
// them: a dialog hidden with the section that hosts it, a row that takes a menu's click for its own.

it("shows a dialog whose host sits in a hidden section", () => {
  render(<section hidden data-testid="section"><Dialog open><DialogContent><DialogTitle>Importer</DialogTitle></DialogContent></Dialog></section>);

  const dialog = screen.getByRole("dialog", { name: "Importer", hidden: true });
  expect(dialog.closest("[hidden]")).toBeNull();
  expect(screen.getByTestId("section")).toBeEmptyDOMElement();
});

it("keeps a row's menu out of the row, whose own clicks alone open it", async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  const duplicate = vi.fn();
  render(
    <table><tbody>
      <tr data-testid="row" onClick={(event) => { if (event.currentTarget.contains(event.target as Node)) open(); }}>
        <td>
          <DropdownMenu>
            <DropdownMenuTrigger onClick={(event) => event.stopPropagation()}>Actions</DropdownMenuTrigger>
            <DropdownMenuContent><DropdownMenuItem onSelect={duplicate}>Dupliquer</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </td>
      </tr>
    </tbody></table>,
  );

  await user.click(screen.getByRole("button", { name: "Actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Dupliquer" }));

  expect(duplicate).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

function SaveAsTemplate() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Sauvegarder comme modèle</button>
      <Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>Modèle</DialogTitle></DialogContent></Dialog>
    </>
  );
}

it("keeps a dialog declared in a popover inside that popover, which stays open under it", async () => {
  const user = userEvent.setup();
  render(<Popover><PopoverTrigger>Plus</PopoverTrigger><PopoverContent aria-label="Autres actions"><SaveAsTemplate /></PopoverContent></Popover>);

  await user.click(screen.getByRole("button", { name: "Plus" }));
  await user.click(await screen.findByRole("button", { name: "Sauvegarder comme modèle" }));

  const dialog = await screen.findByRole("dialog", { name: "Modèle" });
  expect(dialog.parentElement?.closest("[data-slot=popover-content]")).toHaveAccessibleName("Autres actions");

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Modèle" })).not.toBeInTheDocument());
  expect(screen.getByRole("dialog", { name: "Autres actions" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Sauvegarder comme modèle" })).toHaveFocus();
});

it("runs the cleanup a content's ref returned when the popup closes", async () => {
  const cleanup = vi.fn();
  const ref = () => cleanup;
  const view = render(<Dialog open><DialogContent ref={ref}><DialogTitle>Importer</DialogTitle></DialogContent></Dialog>);
  await screen.findByRole("dialog", { name: "Importer" });

  view.rerender(<Dialog open={false}><DialogContent ref={ref}><DialogTitle>Importer</DialogTitle></DialogContent></Dialog>);

  await waitFor(() => expect(cleanup).toHaveBeenCalled());
});

it("renders one check mark without adding an empty slot per unchecked menu item", async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>Fournisseurs</DropdownMenuTrigger>
      <DropdownMenuContent>
        {Array.from({ length: 10 }, (_, index) => (
          <DropdownMenuChoiceItem key={index} checked={index === 9} onSelect={() => select(index)}>
            Atelier {index + 1}
          </DropdownMenuChoiceItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  screen.getByRole("button", { name: "Fournisseurs" }).focus();
  await user.keyboard("{Enter}");
  const items = await screen.findAllByRole("menuitem");
  expect(items).toHaveLength(10);
  expect(items.filter((item) => item.hasAttribute("aria-current"))).toEqual([items[9]]);
  expect(items[9].querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
  expect(items.filter((item) => item.querySelector("span:empty"))).toHaveLength(0);
  await waitFor(() => expect(items[0]).toHaveFocus());
  await user.keyboard("{End}");
  expect(items[9]).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(select).toHaveBeenCalledExactlyOnceWith(9);
});
