import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Combobox } from "@/components/ui/combobox";

const OPTIONS = [{ value: "alpha", label: "Négoce Alpha" }, { value: "beta", label: "Comptoir Bêta" }];

it("takes a name put back in the field for one being typed: the list is filtered and offers to create it", async () => {
  const user = userEvent.setup();
  render(<Combobox aria-label="Fournisseur" options={OPTIONS} defaultInputValue="Quincaillerie Delta" onCreate={() => undefined} />);

  await user.click(screen.getByRole("combobox", { name: "Fournisseur" }));

  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(["Créer « Quincaillerie Delta »"]);
});

it("lists the creation among the choices of the list its field controls", async () => {
  const user = userEvent.setup();
  render(<Combobox aria-label="Fournisseur" options={OPTIONS} onCreate={() => undefined} />);
  const field = screen.getByRole("combobox", { name: "Fournisseur" });

  await user.type(field, "Co");

  const list = await screen.findByRole("listbox");
  expect(field).toHaveAttribute("aria-controls", list.id);
  expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual(["Comptoir Bêta", "Créer « Co »"]);
});
