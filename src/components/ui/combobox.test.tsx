import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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

it("keeps a text no option bears as the value when it allows one, and offers to create it", async () => {
  const user = userEvent.setup();
  const changes: string[] = [];
  function Field() {
    const [value, setValue] = useState("Quincaillerie Delta");
    return <>
      <Combobox aria-label="Fournisseur" options={OPTIONS} allowCustomValue value={value}
        onValueChange={(next) => { changes.push(next); setValue(next); }} onCreate={() => undefined} />
      <button type="button">Ailleurs</button>
    </>;
  }
  render(<Field />);
  const field = screen.getByRole("combobox", { name: "Fournisseur" });
  expect(field).toHaveValue("Quincaillerie Delta");

  await user.click(field);
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toContain("Créer « Quincaillerie Delta »");
  await user.click(screen.getByRole("button", { name: "Ailleurs" }));
  expect(field).toHaveValue("Quincaillerie Delta");

  await user.clear(field);
  await user.type(field, "Dépôt Gamma");
  await user.click(screen.getByRole("button", { name: "Ailleurs" }));
  expect(field).toHaveValue("Dépôt Gamma");
  expect(changes.at(-1)).toBe("Dépôt Gamma");

  await user.clear(field);
  await user.click(screen.getByRole("button", { name: "Ailleurs" }));
  expect(field).toHaveValue("");
  expect(changes.at(-1)).toBe("");
});

it("puts the selection back when a text was typed and left, unless it allows one", async () => {
  const user = userEvent.setup();
  render(<><Combobox aria-label="Fournisseur" options={OPTIONS} defaultValue="alpha" /><button type="button">Ailleurs</button></>);
  const field = screen.getByRole("combobox", { name: "Fournisseur" });

  await user.clear(field);
  await user.type(field, "Dépôt Gamma");
  await user.click(screen.getByRole("button", { name: "Ailleurs" }));

  expect(field).not.toHaveValue("Dépôt Gamma");
});

it("puts back the value when a text typed is dismissed with Escape, even when it allows one", async () => {
  const user = userEvent.setup();
  const changes: string[] = [];
  function Field() {
    const [value, setValue] = useState("Quincaillerie Delta");
    return <Combobox aria-label="Fournisseur" options={OPTIONS} allowCustomValue value={value}
      onValueChange={(next) => { changes.push(next); setValue(next); }} />;
  }
  render(<Field />);
  const field = screen.getByRole("combobox", { name: "Fournisseur" });

  await user.clear(field);
  await user.type(field, "Dépôt Gamma");
  await user.keyboard("{Escape}");

  expect(field).toHaveValue("Quincaillerie Delta");
  expect(changes.at(-1)).toBe("Quincaillerie Delta");
});
