import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AffaireNotesCard } from "./AffaireNotesCard";

const { read, save, push } = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), push: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/notes", () => ({ readAffaireNotesAction: read, saveAffaireNotesAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const scope = { projectId: "project", viewerId: "member" };
const result = (body: string, revision: string) => ({ status: "ok", notes: { body, revision } });
const show = () => render(<AffaireNotesCard {...scope} canEdit />);
const field = () => screen.findByRole("textbox", { name: "Notes internes" });
beforeEach(() => {
  read.mockReset().mockResolvedValue(result("Visite", "first"));
  save.mockReset();
  push.mockReset();
});
afterEach(cleanup);

it("displays shared notes without any write control for readers", async () => {
  render(<AffaireNotesCard {...scope} canEdit={false} />);
  expect(await screen.findByText("Visite")).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("saves after typing and restores the saved text when reopened", async () => {
  const view = show();
  const box = await field();
  save.mockResolvedValue(result("Visite\nLundi", "second"));
  fireEvent.change(box, { target: { value: "Visite\nLundi" } });
  expect(save).not.toHaveBeenCalled();
  expect(await screen.findByText("Enregistré")).toBeVisible();
  expect(save).toHaveBeenCalledWith({ ...scope, kind: "internal", body: "Visite\nLundi", revision: "first" });
  view.unmount();
  read.mockResolvedValue(result("Visite\nLundi", "second"));
  show();
  expect(await field()).toHaveValue("Visite\nLundi");
  expect(save).toHaveBeenCalledTimes(1);
});

it("keeps edits made in flight and saves the next text against the new revision", async () => {
  show();
  const box = await field();
  const pending = Promise.withResolvers<ReturnType<typeof result>>();
  save.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(result("ABC", "third"));
  fireEvent.change(box, { target: { value: "AB" } });
  fireEvent.blur(box);
  fireEvent.change(box, { target: { value: "ABC" } });
  await act(async () => pending.resolve(result("AB", "second")));
  expect(box).toHaveValue("ABC");
  fireEvent.blur(box);
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ ...scope, kind: "internal", body: "ABC", revision: "second" }));
});

it("keeps the draft beside a concurrent edit until the user makes a choice", async () => {
  show();
  const box = await field();
  save.mockResolvedValueOnce({ ...result("Nouvelle version", "second"), status: "conflict" });
  fireEvent.change(box, { target: { value: "Mon texte" } });
  fireEvent.blur(box);
  expect(await screen.findByText("Nouvelle version")).toBeVisible();
  expect(box).toHaveValue("Mon texte");
  fireEvent.click(screen.getByRole("button", { name: "Utiliser la version enregistrée" }));
  expect(box).toHaveValue("Nouvelle version");
  expect(save).toHaveBeenCalledTimes(1);
});

it("keeps text on failure and lets the user retry", async () => {
  show();
  const box = await field();
  save.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(result("", "second"));
  fireEvent.change(box, { target: { value: "" } });
  fireEvent.blur(box);
  expect(await screen.findByRole("alert")).toHaveTextContent("Enregistrement impossible");
  expect(box).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
  expect(await screen.findByText("Enregistré")).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
});

it("resumes the clicked link after the blur save has completed", async () => {
  render(<><AffaireNotesCard {...scope} canEdit /><a href="/other-view">Retour</a></>);
  const box = await field();
  const pending = Promise.withResolvers<ReturnType<typeof result>>();
  save.mockReturnValueOnce(pending.promise);
  fireEvent.change(box, { target: { value: "Demain" } });
  fireEvent.blur(box);
  fireEvent.click(screen.getByRole("link", { name: "Retour" }));
  expect(push).not.toHaveBeenCalled();
  await act(async () => pending.resolve(result("Demain", "second")));
  await waitFor(() => expect(push).toHaveBeenCalledWith(new URL("/other-view", window.location.href).href));
  expect(save).toHaveBeenCalledTimes(1);
});

it("keeps the current panel and restores focus if a tab switch would lose text", async () => {
  const registerExit = vi.fn();
  const leave = vi.fn();
  render(<AffaireNotesCard {...scope} canEdit registerExit={registerExit} />);
  const box = await field();
  save.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(result("Demain", "second"));
  fireEvent.change(box, { target: { value: "Demain" } });
  await act(async () => registerExit.mock.lastCall![0](leave));
  expect(leave).not.toHaveBeenCalled();
  expect(box).toHaveFocus();
  expect(box).toHaveValue("Demain");
  await act(async () => registerExit.mock.lastCall![0](leave));
  expect(leave).toHaveBeenCalledOnce();
  expect(registerExit).toHaveBeenLastCalledWith(null);
});

it("saves changes typed during a pending write before switching tabs on the first click", async () => {
  const registerExit = vi.fn();
  const leave = vi.fn();
  render(<AffaireNotesCard {...scope} canEdit registerExit={registerExit} />);
  const box = await field();
  const pending = Promise.withResolvers<ReturnType<typeof result>>();
  save.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(result("ABC", "third"));
  fireEvent.change(box, { target: { value: "AB" } });
  fireEvent.blur(box);
  fireEvent.change(box, { target: { value: "ABC" } });
  const exiting = registerExit.mock.lastCall![0](leave);
  expect(leave).not.toHaveBeenCalled();
  await act(async () => {
    pending.resolve(result("AB", "second"));
    await exiting;
  });
  expect(save).toHaveBeenLastCalledWith({ ...scope, kind: "internal", body: "ABC", revision: "second" });
  expect(leave).toHaveBeenCalledOnce();
});

const pricingTab = () => screen.getByRole("tab", { name: "Notes de chiffrage" });
const pricingField = () => screen.findByRole("textbox", { name: "Notes de chiffrage" });

it("keeps historical notes internal and reloads a separate pricing field without copying on tab change", async () => {
  read.mockResolvedValueOnce(result("Interne uniquement", "a")).mockResolvedValueOnce(result("", "b"));
  show();
  expect(await field()).toHaveValue("Interne uniquement");
  expect(screen.getByText(/Exclues de l'IA, du brief, des métrés, du devis et des exports/)).toBeVisible();
  fireEvent.click(pricingTab());
  expect(await pricingField()).toHaveValue("");
  expect(screen.getByText("Reprises dans le brief, après votre relecture.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Usage des notes de chiffrage" })).toBeVisible();
  expect(read).toHaveBeenLastCalledWith({ ...scope, kind: "pricing" });
  expect(save).not.toHaveBeenCalled();
});

it("copies only an explicit selection, appends it to pricing notes and refreshes the status after saving", async () => {
  const onPricingSaved = vi.fn();
  const body = "Lot A\n\nZone B";
  read.mockResolvedValueOnce(result("Privé. Zone B", "a")).mockResolvedValueOnce(result("Lot A", "b"));
  save.mockResolvedValueOnce(result(body, "c"));
  render(<AffaireNotesCard {...scope} canEdit onPricingSaved={onPricingSaved}
    generatedAt="2026-03-10T12:00:00Z" briefNotes={{ revision: "b", analyzed: true }} />);
  const box = await field() as HTMLTextAreaElement;
  box.focus();
  box.setSelectionRange(7, 13);
  fireEvent.select(box);
  fireEvent.click(screen.getByRole("button", { name: /Copier la sélection/ }));
  const pricing = await pricingField();
  expect(pricing).toHaveValue(body);
  fireEvent.blur(pricing);
  expect(await screen.findByText("Brief à actualiser")).toBeVisible();
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...scope, kind: "pricing", body, revision: "b" });
  expect(onPricingSaved).toHaveBeenCalledOnce();
});

it("does not leave an unsaved internal note behind or load pricing notes on failed autosave", async () => {
  show();
  const box = await field();
  save.mockRejectedValueOnce(new Error("offline"));
  fireEvent.change(box, { target: { value: "Mon texte" } });
  fireEvent.click(pricingTab());
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(box).toHaveValue("Mon texte");
  expect(read).toHaveBeenCalledTimes(1);
});

it("never substitutes internal notes when the pricing field cannot load", async () => {
  read.mockResolvedValueOnce(result("Interne uniquement", "a")).mockRejectedValueOnce(new Error("offline"));
  show();
  await field();
  fireEvent.click(pricingTab());
  expect(await screen.findByText("Impossible de charger les notes.")).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("shows a dated analysis only for the matching revision and identifies a rules-only brief", async () => {
  const shared = { ...scope, canEdit: false, generatedAt: "2026-03-10T12:00:00Z" };
  const view = render(<AffaireNotesCard {...shared} briefNotes={{ revision: "first", analyzed: true }} />);
  await screen.findByText("Visite");
  fireEvent.click(pricingTab());
  expect(await screen.findByText(/Notes analysées pour le brief le 10\/03\/2026/)).toBeVisible();
  view.rerender(<AffaireNotesCard {...shared} briefNotes={{ revision: "first", analyzed: false }} />);
  expect(screen.getByText(/sans analyse IA des notes/)).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("never silently truncates a selection or overwrites a full pricing note", async () => {
  const full = "A".repeat(20000);
  read.mockResolvedValueOnce(result("Zone A", "a")).mockResolvedValueOnce(result(full, "b"));
  show();
  const box = await field() as HTMLTextAreaElement;
  box.focus();
  box.setSelectionRange(0, 6);
  fireEvent.select(box);
  fireEvent.click(screen.getByRole("button", { name: /Copier la sélection/ }));
  expect(await pricingField()).toHaveValue(full);
  expect(screen.getByRole("alert")).toHaveTextContent("Sélection non copiée");
  expect(save).not.toHaveBeenCalled();
});

it("updates the hidden pricing editor for its own viewer only and never replaces an unsaved draft", async () => {
  const { notifyPricingNoteAppend } = await import("./pricing-note-updates");
  show();
  await field();
  fireEvent.click(pricingTab());
  const editor = await pricingField();
  const notes = { body: "Visite et extrait", revision: "second" };
  act(() => {
    notifyPricingNoteAppend({ ...scope, projectId: "other", notes });
    notifyPricingNoteAppend({ ...scope, viewerId: "other", notes });
  });
  expect(editor).toHaveValue("Visite");
  act(() => notifyPricingNoteAppend({ ...scope, notes }));
  expect(editor).toHaveValue(notes.body);
  fireEvent.change(editor, { target: { value: "Brouillon" } });
  act(() => notifyPricingNoteAppend({ ...scope, notes: { body: "Autre ajout", revision: "third" } }));
  expect(editor).toHaveValue("Brouillon");
  expect(save).not.toHaveBeenCalled();
});
