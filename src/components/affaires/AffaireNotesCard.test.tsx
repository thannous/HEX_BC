import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AffaireNotesCard } from "./AffaireNotesCard";

const { read, save, push } = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), push: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/notes", () => ({ readAffaireNotesAction: read, saveAffaireNotesAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const scope = { projectId: "project", viewerId: "member" };
const result = (body: string, revision: string) => ({ status: "ok", notes: { body, revision } });
const show = () => render(<AffaireNotesCard {...scope} canEdit />);
const field = () => screen.findByRole("textbox", { name: "Notes de l’affaire" });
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
  expect(await screen.findByText("Enregistré", {}, { timeout: 3000 })).toBeVisible();
  expect(save).toHaveBeenCalledWith({ ...scope, body: "Visite\nLundi", revision: "first" });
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
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ ...scope, body: "ABC", revision: "second" }));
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
  expect(save).toHaveBeenLastCalledWith({ ...scope, body: "ABC", revision: "second" });
  expect(leave).toHaveBeenCalledOnce();
});
