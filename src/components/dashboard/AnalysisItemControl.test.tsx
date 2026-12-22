import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AnalysisItemControl from "./AnalysisItemControl";

const state = vi.hoisted(() => ({ decide: vi.fn(), read: {} as { error?: Error; isValidating?: boolean }, check: { state: "running" } as {
  state: string; evidence?: string; quantity?: number; unit?: string;
} }));
vi.mock("swr", () => ({ default: () => ({ ...state.read, data: { updatedAt: "same-revision", designation: "Siphon de sol",
  check: state.check, canCheck: true, canEnter: true, canExclude: true, unit: "u", page: 1, quantity: 1, href: "/plan" } }) }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-item-control", () => ({ decideItemControlAction: state.decide }));
const props = { address: { name: "R+8", viewerKey: "viewer", itemId: "item", designation: "Siphon de sol",
  jobId: "job", projectId: "project" }, onBusyChange: vi.fn(), onClose: vi.fn(), onDone: vi.fn() };
afterEach(() => { cleanup(); vi.clearAllMocks(); state.read = {}; });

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
  expect(screen.getByText("Calcul à vérifier")).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Quantité retenue/), { target: { value: "2" } });
  expect(screen.getByText("Quantité modifiée · à justifier")).toBeTruthy();
  expect(screen.getByText("Repère S1, 1 siphon")).toBeTruthy();
  expect((screen.getByLabelText(/Preuve ou calcul/) as HTMLTextAreaElement).value).toBe("");
  expect(screen.getByRole("button", { name: "Confirmer et valider cette quantité" })).toBeDisabled();
});

it("keeps the independent amount visible when investigating a discrepancy", () => {
  state.check = { state: "different", quantity: 2, unit: "u", evidence: "S1 et S2" };
  render(<AnalysisItemControl {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Vérifier moi-même" }));
  expect(screen.getByText("Écart détecté · 2 u")).toBeVisible();
  expect(screen.getByText("Mesure conservée · 1 u")).toBeVisible();
  expect(screen.getByText("S1 et S2")).toBeVisible();
});

it.each(["validated", "review"])("sends a single explicit attestation and handles %s", async status => {
  const note = "Local B, un seul repère S1.";
  state.check = { state: "matched", evidence: "1 siphon" };
  state.decide.mockResolvedValueOnce({ ok: true, data: { status, message: "Réponse" } });
  render(<AnalysisItemControl {...props} />);
  const save = screen.getByRole("button", { name: "Confirmer et valider cette quantité" });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Source de la vérification/), { target: { value: "documented_calculation" } });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Preuve ou calcul/), { target: { value: note } });
  fireEvent.click(save);
  fireEvent.click(save);
  await waitFor(() => expect(props.onDone).toHaveBeenCalledWith("Siphon de sol · Réponse",
    status === "review" ? "/plan" : undefined, status === "review"));
  expect(state.decide).toHaveBeenCalledTimes(1);
  expect(state.decide).toHaveBeenCalledWith(props.address, "same-revision", {
    kind: "confirm", quantity: "1", category: "documented_calculation", note,
  });
});

it("checks a cached reading once, then keeps the entry in progress through a refresh and its failure", () => {
  state.check = { state: "matched", evidence: "1 siphon" };
  state.read = { isValidating: true };
  const form = render(<AnalysisItemControl {...props} />);
  expect(screen.getByText("Lecture de la mesure enregistrée…")).toBeVisible();
  state.read = {};
  form.rerender(<AnalysisItemControl {...props} />);
  fireEvent.change(screen.getByLabelText(/Preuve ou calcul/), { target: { value: "Local B, repère S1." } });
  for (const read of [{ isValidating: true }, { error: new Error("réseau") }]) {
    state.read = read;
    form.rerender(<AnalysisItemControl {...props} />);
    expect(screen.getByLabelText(/Preuve ou calcul/)).toHaveValue("Local B, repère S1.");
  }
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("button", { name: "Actualiser" })).toBeVisible();
});
