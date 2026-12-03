import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

it("moves along the tabs with the arrows and shows one on Enter only", async () => {
  const user = userEvent.setup();
  render(
    <Tabs defaultValue="lignes">
      <TabsList aria-label="Vues"><TabsTrigger value="lignes">Lignes</TabsTrigger><TabsTrigger value="import">Import</TabsTrigger></TabsList>
      <TabsContent value="lignes">Lignes du classeur</TabsContent>
      <TabsContent value="import">Import en cours</TabsContent>
    </Tabs>,
  );
  await user.click(screen.getByRole("tab", { name: "Lignes" }));

  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Import" })).toHaveFocus();
  expect(screen.getByRole("tab", { name: "Lignes" })).toHaveAttribute("aria-selected", "true");

  await user.keyboard("{Enter}");
  expect(screen.getByRole("tab", { name: "Import" })).toHaveAttribute("aria-selected", "true");
});
