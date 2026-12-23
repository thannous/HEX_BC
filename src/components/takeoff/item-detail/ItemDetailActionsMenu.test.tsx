import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { WorkspaceToolbar } from "@/components/workspace";
import { ItemDetailActionsMenu } from "./ItemDetailActionsMenu";

it("mène au comptage de la feuille montrée, seulement là où il est offert", async () => {
  const menu = (objects: Parameters<typeof ItemDetailActionsMenu>[0]["objects"]) => <WorkspaceToolbar label="Outils"><ItemDetailActionsMenu shown objects={objects} /></WorkspaceToolbar>;
  const view = render(menu(null));
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(menu({ projectId: "affaire", planFileId: "plan", page: 3 }));
  await userEvent.click(screen.getByRole("button"));
  expect(await screen.findByRole("menuitem", { name: "Compter les objets" })).toHaveAttribute("href", "/dashboard/affaires/affaire/takeoff?objets=plan&page=3");
});
