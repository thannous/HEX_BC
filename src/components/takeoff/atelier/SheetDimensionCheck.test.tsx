import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createTakeoffToolViewStore } from "../takeoff-tool-view";
import { VisibleSheetDimensionCheck, SheetDimensionCheck } from "./SheetDimensionCheck";

afterEach(cleanup);

it("ne présente la saisie que sur la preuve rendue et la vide après une consultation d’un autre plan", () => {
  const store = createTakeoffToolViewStore();
  const sheet = { answerId: "a", page: 7, revision: "D", quantity: 12, unit: "m" as const };
  const plan = { name: "D", query: "ligne=a", visitId: 3, answerRevision: "D", painted: true, unavailable: null };
  render(<VisibleSheetDimensionCheck sheet={sheet} store={store} visitId={3} query="ligne=a" />);
  const button = () => screen.queryByRole("button", { name: "Comparer la cote du plan" });
  expect(button()).toBeNull();
  for (const change of [{ painted: false }, { unavailable: "Indisponible" }, { answerRevision: "C" }, { visitId: 2 }, { query: "ligne=b" }]) {
    act(() => { store.publish("atelierPlan", { ...plan, ...change }); });
    expect(button()).toBeNull();
  }
  let close: () => void;
  act(() => { close = store.publish("atelierPlan", plan); });
  fireEvent.click(button()!);
  fireEvent.change(screen.getByLabelText("Cote lue sur le plan"), { target: { value: "14" } });
  act(() => { close(); });
  expect(button()).toBeNull();
  act(() => { store.publish("atelierPlan", { ...plan }); });
  fireEvent.click(button()!);
  expect(screen.getByLabelText("Cote lue sur le plan")).toHaveValue("");
});

it("la comparaison reste une lecture temporaire et accepte la virgule française", () => {
  const sheet = { answerId: "a", page: 7, revision: "B", quantity: 12, unit: "m" as const };
  render(<SheetDimensionCheck sheet={sheet} />);
  fireEvent.click(screen.getByRole("button", { name: "Comparer la cote du plan" }));
  const input = screen.getByLabelText("Cote lue sur le plan");
  const read = (value: string) => fireEvent.change(input, { target: { value } });
  expect(input).toHaveValue("");
  read("14,5");
  expect(screen.getByRole("status")).toHaveTextContent("+2,5 m");
  read("1200");
  fireEvent.change(screen.getByLabelText("Unité de la cote lue"), { target: { value: "cm" } });
  expect(screen.getByRole("status")).toHaveTextContent("correspond");
  for (const value of ["0", "-1", "12,34,5", "1e2", "123,4567", "1000000000"]) {
    read(value);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("status")).toHaveTextContent("longueur positive");
  }
  read("");
  expect(screen.getByRole("status")).toHaveTextContent("même tronçon");
  expect(screen.queryByRole("button", { name: /valider|retenir/i })).toBeNull();
});
