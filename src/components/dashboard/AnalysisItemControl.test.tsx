import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AnalysisItemControl from "./AnalysisItemControl";

const state = vi.hoisted(() => ({ check: { state: "running" } as { state: string; evidence?: string } }));
vi.mock("swr", () => ({ default: () => ({ data: { updatedAt: "same-revision", designation: "Siphon de sol",
  check: state.check, canCheck: true, canEnter: true, canExclude: true, unit: "u", page: 1, quantity: 1, href: "/plan" } }) }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-item-control", () => ({}));
const props = { address: { name: "R+8", viewerKey: "viewer", itemId: "item", designation: "Siphon de sol",
  jobId: "job", projectId: "project" }, onBusyChange: vi.fn(), onClose: vi.fn(), onDone: vi.fn() };
afterEach(cleanup);

it("leaves the running state on expiry even with the same database revision", () => {
  state.check = { state: "running" };
  const form = render(<AnalysisItemControl {...props} />);
  expect(screen.getByText("Contrôle IA en cours")).toBeTruthy();
  state.check = { state: "failed", evidence: "Délai dépassé" };
  form.rerender(<AnalysisItemControl {...props} />);
  expect(screen.queryByText("Contrôle IA en cours")).toBeNull();
  expect(screen.getByText("Délai dépassé")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Relancer le contrôle IA" })).toBeTruthy();
});

it("keeps the automatic evidence separate from the human proof for a changed amount", () => {
  state.check = { state: "matched", evidence: "Repère S1, 1 siphon" };
  render(<AnalysisItemControl {...props} />);
  expect(screen.queryByText("Relancer le contrôle IA")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Vérifier le calcul et la quantité" }));
  fireEvent.change(screen.getByLabelText(/Quantité retenue/), { target: { value: "2" } });
  expect(screen.getByText(/Justificatif IA à vérifier/)).toBeTruthy();
  expect((screen.getByLabelText(/Preuve ou calcul/) as HTMLTextAreaElement).value).toBe("");
  expect(screen.getByRole("button", { name: "Enregistrer cette quantité" }).hasAttribute("disabled")).toBe(true);
});
