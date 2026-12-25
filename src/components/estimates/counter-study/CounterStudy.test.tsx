import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { StudyEstimate, StudyFile } from "@/lib/estimates/counter-study";
import { CounterStudy } from "./CounterStudy";

afterEach(cleanup);

const estimate: StudyEstimate = {
  id: "v",
  revision: 3,
  name: "Bureau témoin",
  currency: "EUR",
  total: 0,
  items: [],
};
const initialFile: StudyFile = {
  title: "Plan A",
  versionId: "v",
  currency: "EUR",
  revision: 3,
  lines: [],
  records: [
    {
      key: "A-1",
      level: "R+4",
      network: "Eau froide",
      source: "Plan 1",
      kind: "check",
      title: "Tube",
      unit: "ml",
      quantity: 2,
    },
    { key: "B-1", level: "SS1", network: "Eau froide", source: "Contrat", kind: "sold", title: "Colonne" },
  ],
};
it("drills down to a network, simulates a checked item and restores the original perimeter", () => {
  render(<CounterStudy estimate={estimate} initialFile={initialFile} />);
  fireEvent.click(screen.getByRole("button", { name: /^R\+4/ }));
  fireEvent.change(screen.getByLabelText("Par réseau"), { target: { value: "Eau froide" } });
  expect(screen.queryByText("Colonne")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: /Décision locale/ }), { target: { value: "add" } });
  fireEvent.change(screen.getByLabelText("PU simulé Tube"), { target: { value: "20,25" } });
  expect(screen.getByText(/\+ 40,50/)).toBeVisible();
  fireEvent.change(screen.getByRole("combobox", { name: /Décision locale/ }), { target: { value: "check" } });
  expect(screen.queryByText(/40,50/)).toBeNull();
  expect(initialFile.records[0].kind).toBe("check");
});
it("keeps the previous data on failed import", async () => {
  render(<CounterStudy estimate={estimate} initialFile={initialFile} />);
  fireEvent.change(screen.getByLabelText("Charger un relevé"), {
    target: { files: [{ size: 1024, text: async () => JSON.stringify({ ...initialFile, revision: 1 }) }] },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("révision");
  expect(screen.getByRole("button", { name: /^R\+4/ })).toBeVisible();
});
