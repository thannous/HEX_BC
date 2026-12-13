import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TakeoffToolsProvider } from "./TakeoffToolsProvider";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/affaires/p/takeoff" }));

afterEach(() => {
  cleanup();
  vi.doUnmock("./TakeoffPageTools");
});

it("keeps the table usable after a failed tools import and retries only the registration", async () => {
  vi.doMock("./TakeoffPageTools", () => { throw new Error("chunk unavailable"); });
  const click = vi.fn();
  const view = render(<TakeoffToolsProvider projectId="p" tenantId="t" userId="u" enabled>
    <button type="button" onClick={click}>Choisir un poste</button>
  </TakeoffToolsProvider>);
  const retry = await view.findByRole("button", { name: "Réessayer" });
  const item = view.getByRole("button", { name: "Choisir un poste" });
  fireEvent.click(item);
  expect(click).toHaveBeenCalledOnce();

  vi.doMock("./TakeoffPageTools", () => ({ default: () => <span>Outils de la liste</span> }));
  fireEvent.click(retry);
  await waitFor(() => expect(view.getByText("Outils de la liste")).toBeTruthy());
  expect(view.queryByRole("button", { name: "Réessayer" })).toBeNull();
  expect(view.getByRole("button", { name: "Choisir un poste" })).toBe(item);
});
