import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";
import AnalysisItemControl from "./AnalysisItemControl";

const state = vi.hoisted(() => ({ decide: vi.fn(), read: vi.fn(), check: { state: "running" } as {
  state: string; evidence?: string; quantity?: number; unit?: string;
} }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-item-control", () => ({ decideItemControlAction: state.decide, readItemControlAction: state.read }));
const answer = (changes = {}) => ({ ok: true, data: { updatedAt: "same-revision", designation: "Siphon de sol",
  check: state.check, canCheck: true, canEnter: true, canExclude: true, unit: "u", page: 1, quantity: 1, href: "/plan", ...changes } });
const props = { address: { name: "R+8", viewerKey: "viewer", itemId: "item", designation: "Siphon de sol",
  jobId: "job", projectId: "project" }, onBusyChange: vi.fn(), onClose: vi.fn(), onDone: vi.fn() };
beforeEach(() => { state.read.mockImplementation(async () => answer()); });
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); });

const show = (cache = new Map()) => render(<SWRConfig value={{ provider: () => cache }}><AnalysisItemControl {...props} /></SWRConfig>);
async function open(cache?: Map<string, unknown>) {
  const form = show(cache);
  await screen.findByRole("region", { name: "Reprendre cet ouvrage" });
  return form;
}

it("leaves the running state on expiry even with the same database revision", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  state.check = { state: "running" };
  await open();
  expect(screen.getByText("Contrôle IA en cours")).toBeTruthy();
  state.check = { state: "failed", evidence: "Délai dépassé" };
  await act(() => vi.advanceTimersByTimeAsync(2_100));
  expect(screen.queryByText("Contrôle IA en cours")).toBeNull();
  expect(screen.getByText("Délai dépassé")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Relancer le contrôle IA" })).toBeTruthy();
});

it("keeps the automatic evidence separate from the human proof for a changed amount", async () => {
  state.check = { state: "matched", evidence: "Repère S1, 1 siphon" };
  await open();
  expect(screen.queryByText("Relancer le contrôle IA")).toBeNull();
  expect(screen.getByText("Calcul à vérifier")).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Quantité retenue/), { target: { value: "2" } });
  expect(screen.getByText("Quantité modifiée · à justifier")).toBeTruthy();
  expect(screen.getByText("Repère S1, 1 siphon")).toBeTruthy();
  expect((screen.getByLabelText(/Preuve ou calcul/) as HTMLTextAreaElement).value).toBe("");
  expect(screen.getByRole("button", { name: "Confirmer et valider cette quantité" })).toBeDisabled();
});

it("keeps the independent amount visible when investigating a discrepancy", async () => {
  state.check = { state: "different", quantity: 2, unit: "u", evidence: "S1 et S2" };
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Vérifier moi-même" }));
  expect(screen.getByText("Écart détecté · 2 u")).toBeVisible();
  expect(screen.getByText("Mesure conservée · 1 u")).toBeVisible();
  expect(screen.getByText("S1 et S2")).toBeVisible();
});

it.each(["validated", "review"])("sends a single explicit attestation and handles %s", async status => {
  const note = "Local B, un seul repère S1.";
  state.check = { state: "matched", evidence: "1 siphon" };
  state.decide.mockResolvedValueOnce({ ok: true, data: { status, message: "Réponse" } });
  await open();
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

const note = () => screen.getByLabelText(/Preuve ou calcul/);
const confirm = () => screen.getByRole("button", { name: "Confirmer et valider cette quantité" });
function fill() {
  fireEvent.change(screen.getByLabelText(/Source de la vérification/), { target: { value: "documented_calculation" } });
  fireEvent.change(note(), { target: { value: "Local B, un seul repère S1." } });
}

it("reads the measure again at each opening before the form opens on a cached one", async () => {
  state.check = { state: "matched", evidence: "1 siphon" };
  const cache = new Map();
  await open(cache);
  cleanup();
  let reply: (value: ReturnType<typeof answer>) => void = () => {};
  state.read.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));
  show(cache);
  await waitFor(() => expect(state.read).toHaveBeenCalledTimes(2));
  expect(screen.getByText("Lecture de la mesure enregistrée…")).toBeVisible();
  expect(screen.queryByLabelText(/Preuve ou calcul/)).toBeNull();
  await act(async () => reply(answer({ updatedAt: "next-revision", quantity: 3 })));
  expect(await screen.findByLabelText(/Quantité retenue/)).toHaveValue("3");
});

it("offers to read again when the first reading fails", async () => {
  state.check = { state: "matched" };
  state.read.mockRejectedValueOnce(new Error("réseau"));
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent("Lecture de la mesure impossible. Réessayez.");
  fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
  expect(await screen.findByLabelText(/Preuve ou calcul/)).toBeVisible();
});

it("keeps the entry through a failed refresh, without letting it be confirmed until read again", async () => {
  state.check = { state: "matched", evidence: "1 siphon" };
  await open();
  fill();
  expect(confirm()).toBeEnabled();
  state.decide.mockRejectedValueOnce(new Error("réseau"));
  fireEvent.click(confirm());
  state.read.mockRejectedValueOnce(new Error("réseau"));
  fireEvent.click(await screen.findByRole("button", { name: "Actualiser l’ouvrage" }));
  const again = await screen.findByRole("button", { name: "Actualiser" });
  expect(note()).toHaveValue("Local B, un seul repère S1.");
  expect(confirm()).toBeDisabled();
  fireEvent.click(again);
  await waitFor(() => expect(confirm()).toBeEnabled());
  expect(note()).toHaveValue("Local B, un seul repère S1.");
});
