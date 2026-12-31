import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudyEstimate, StudyFile } from "@/lib/estimates/counter-study";
import { downloadBlob } from "@/lib/browser-download";
import { CounterStudy } from "./CounterStudy";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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
it("keeps a finding being typed when another level is opened", () => {
  render(<CounterStudy estimate={estimate} initialFile={initialFile} />);
  fireEvent.click(screen.getByRole("button", { name: /^R\+4/ }));
  fireEvent.click(screen.getByRole("button", { name: /Ajouter un écart/ }));
  expect(screen.getByRole("combobox", { name: "Niveau" })).toHaveValue("R+4");
  fireEvent.change(screen.getByLabelText("Repère unique"), { target: { value: "EF-12" } });
  fireEvent.change(screen.getByLabelText("Prestation"), { target: { value: "Tube oublié" } });
  fireEvent.change(screen.getByLabelText("Par niveau"), { target: { value: "SS1" } });
  expect(screen.getByLabelText("Repère unique")).toHaveValue("EF-12");
  expect(screen.getByLabelText("Prestation")).toHaveValue("Tube oublié");
});
it("asks before dropping what was typed since the last export", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const load = (title: string) =>
    fireEvent.change(screen.getByLabelText("Charger un relevé"), {
      target: { files: [{ size: 1024, text: async () => JSON.stringify({ ...initialFile, title }) }] },
    });
  render(<CounterStudy estimate={estimate} initialFile={initialFile} />);
  expect(leave()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /^R\+4/ }));
  fireEvent.change(screen.getByRole("combobox", { name: /Décision locale/ }), { target: { value: "add" } });
  const price = () => screen.getByLabelText("PU simulé Tube");
  fireEvent.change(price(), { target: { value: "20,25" } });
  expect(leave()).toBe(true);
  load("Plan B");
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(price()).toHaveValue("20,25");
  const back = screen.getByRole("link", { name: "Retour au devis" });
  fireEvent.click(back);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  expect(router.push).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  fireEvent.click(back);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith(expect.stringMatching(/\/dashboard\/estimates\/v$/)));
  fireEvent.click(screen.getByRole("button", { name: "Exporter le relevé local" }));
  expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "contre-etude-r3.json");
  expect(leave()).toBe(false);
  load("Plan B");
  expect(await screen.findByText("Plan B")).toBeVisible();
  expect(confirm).toHaveBeenCalledTimes(3);
});
