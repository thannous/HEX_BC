import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { pageOf, type Card } from "@/lib/estimates/review/contract";
import { BeforeSendReview } from "./BeforeSendReview";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/_actions/estimate-review", () => ({ readBeforeSendReview: request }));
const scope = { owner: { userId: "membre", tenantId: "tenant" }, projectId: "affaire", versionId: "version", token: "2026-12-01T10:00:00.001111Z" };
const props = { ...scope, items: [{ id: "ligne", item_type: "line", title: "Tube fictif" }],
  close: vi.fn(), focus: vi.fn(() => true), prepareAssistant: vi.fn(), open: true };
const card: Card = { titre: "Poste à retrouver", constat: "Calorifuge", niveau: "alerte", page: 7, piece: "f",
  exigence: "ex", ligne: "ligne", impactHtCentimes: 6800 };
function answer(empreinte = "a", revision = scope.token, cards = [card], debut = 0) {
  return { report: pageOf({ cards, notes: ["Aucun plan confirmé"], bilan: {
    numero: 3, montantHtCentimes: 38800, pieces: ["CCTP indice C"], controles: ["Lignes recalculées"],
    alertes: cards.length, aVerifier: 0, informations: 0,
  } }, { theme: "avant_envoi", debut }, "version", revision, "EUR", empreinte.repeat(64)) };
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  request.mockReset();
  vi.unstubAllGlobals();
});

it("distingue contrôles, pièces et limites, puis ouvre la ligne concernée", async () => {
  request.mockResolvedValue(answer());
  render(<BeforeSendReview {...props} />);
  const observation = await screen.findByText("Poste à retrouver");
  expect(observation.closest("[data-agent-hidden]")).toBeTruthy();
  expect(request).toHaveBeenCalledWith({ ...scope, query: { theme: "avant_envoi" } });
  expect(screen.getByText(/Version 3/)).toHaveTextContent(/388,00.*€ HT/);
  expect(screen.getByText(/Écart estimé/)).toHaveTextContent(/68,00.*€ HT/);
  fireEvent.click(screen.getByText(/Pièces, indices/));
  expect(screen.getByText("CCTP indice C")).toBeVisible();
  fireEvent.click(screen.getByText("Revue partielle"));
  expect(screen.getByText("Aucun plan confirmé")).toBeVisible();
  expect(screen.getByText("Voir la page 7")).toHaveAttribute("href", "/api/affaires/affaire/intake/files/f/preview#page=7");
  expect(screen.getByText("Voir l’exigence")).toHaveAttribute("href", "/dashboard/estimates/version/source-review/requirements?requirementId=ex");
  fireEvent.click(screen.getByText(/Voir la ligne 1/));
  expect(props.focus).toHaveBeenCalledWith("ligne");
  expect(props.close).toHaveBeenCalledOnce();
  expect(props.prepareAssistant).not.toHaveBeenCalled();
});

it("garde un motif local à empreinte identique, le retire si une pièce change et exige une relance", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  request.mockResolvedValue(answer());
  const view = render(<BeforeSendReview {...props} />);
  fireEvent.click(await screen.findByText("Justifier une exception"));
  expect(screen.getByText("Retenir le motif")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Motif de l’exception"), { target: { value: " Compris au lot voisin " } });
  fireEvent.click(screen.getByText("Retenir le motif"));
  fireEvent.click(screen.getByText(/Copier les décisions/));
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Exception · Compris au lot voisin"));
  expect(request).toHaveBeenCalledOnce();
  view.rerender(<BeforeSendReview {...props} open={false} />);
  view.rerender(<BeforeSendReview {...props} />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("Exception · Compris au lot voisin")).toBeTruthy();
  request.mockResolvedValue(answer("b"));
  fireEvent.focus(window);
  expect(await screen.findByRole("alert")).toHaveTextContent("pièces ou les données");
  expect(screen.queryByText("Calorifuge")).toBeNull();
  fireEvent.click(screen.getByText("Actualiser la revue"));
  expect(await screen.findByText("Calorifuge")).toBeTruthy();
  expect(screen.queryByText(/Compris au lot voisin/)).toBeNull();
  fireEvent.click(screen.getByText("À revoir"));
  expect(screen.getByText("Retirer la décision")).toBeEnabled();
});

it("signale le brouillon modifié et fait disparaître le point corrigé après la relance", async () => {
  request.mockResolvedValue(answer());
  const view = render(<BeforeSendReview {...props} />);
  await screen.findByText("Calorifuge");
  view.rerender(<BeforeSendReview {...props} token={null} />);
  expect(screen.getByText("Actualiser la revue")).toBeDisabled();
  const token = "2026-12-01T10:00:00.001112Z";
  view.rerender(<BeforeSendReview {...props} token={token} />);
  expect(screen.getByRole("alert")).toHaveTextContent("devis a changé");
  expect(request).toHaveBeenCalledOnce();
  request.mockResolvedValue(answer("b", token, []));
  fireEvent.click(screen.getByText("Actualiser la revue"));
  expect(await screen.findByText(/Aucun écart repéré/)).toBeVisible();
  expect(screen.queryByText("Calorifuge")).toBeNull();
  expect(request).toHaveBeenLastCalledWith({ ...scope, token, query: { theme: "avant_envoi" } });
  fireEvent.click(screen.getByText("Préparer la question à l’IA"));
  expect(props.prepareAssistant).toHaveBeenCalledExactlyOnceWith(scope.projectId, scope.versionId);
  expect(props.close).toHaveBeenCalledOnce();
});

it("ne mélange pas deux pages de la revue ni deux lectures concurrentes", async () => {
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof answer>>();
  const cards = Array.from({ length: 25 }, (_, index) => ({ ...card, titre: "Point " + index }));
  request.mockReturnValueOnce(promise).mockResolvedValueOnce(answer("b", scope.token, cards))
    .mockResolvedValueOnce(answer("c", scope.token, cards, 24));
  const view = render(<BeforeSendReview {...props} />);
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  view.rerender(<BeforeSendReview {...props} open={false} />);
  view.rerender(<BeforeSendReview {...props} />);
  await screen.findByText("Point 0");
  await act(async () => { resolve(answer()); });
  expect(screen.queryByText("Poste à retrouver")).toBeNull();
  fireEvent.click(screen.getByText(/Afficher la suite/));
  expect(await screen.findByRole("alert")).toHaveTextContent("revue est à actualiser");
  expect(request).toHaveBeenLastCalledWith({ ...scope, query: { theme: "avant_envoi", empreinte: "b".repeat(64), debut: 24 } });
  expect(screen.queryByText("Point 24")).toBeNull();
});

it("masque la revue si les droits ne sont plus vérifiables", async () => {
  request.mockResolvedValueOnce(answer()).mockResolvedValueOnce({ erreur: "Accès indisponible" });
  render(<BeforeSendReview {...props} />);
  await screen.findByText("Calorifuge");
  fireEvent.focus(window);
  expect(await screen.findByRole("alert")).toHaveTextContent("Accès indisponible");
  expect(screen.queryByText("Calorifuge")).toBeNull();
});

it("masque la revue au retour et ignore une réponse partie avant un changement de pièce ou d’accès", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof answer>>();
  const current = Promise.withResolvers<{ erreur: string }>();
  request.mockResolvedValueOnce(answer()).mockReturnValueOnce(pending.promise).mockReturnValueOnce(current.promise);
  const view = render(<BeforeSendReview {...props} />);
  await screen.findByText("Calorifuge");
  view.rerender(<BeforeSendReview {...props} open={false} />);
  view.rerender(<BeforeSendReview {...props} />);
  expect(screen.queryByText("Calorifuge")).toBeNull();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  fireEvent.focus(window);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  await act(async () => { pending.resolve(answer()); });
  expect(screen.queryByText("Calorifuge")).toBeNull();
  await act(async () => { current.resolve({ erreur: "Accès indisponible" }); });
  expect(await screen.findByRole("alert")).toHaveTextContent("Accès indisponible");
});
