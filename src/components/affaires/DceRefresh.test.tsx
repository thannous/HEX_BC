import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { DceRefreshProvider } from "@/components/dashboard/DceRefreshProvider";
import { AnalysisProgressIndicator } from "@/components/dashboard/AnalysisProgressIndicator";
import { identify } from "@/lib/affaires/dce-triage";
import { refreshDce } from "@/lib/affaires/dce-client";
import { DceWorkspace } from "./DceWorkspace";

const toast = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-item-control", () => ({ moreItemControlsAction: vi.fn() }));
vi.mock("@/components/documents/ContinuousPdfPreview", () => ({ default: () => null }));

// The notifications load their list on first opening. Read it beforehand: on a cold run the import alone can outlast
// the second a query waits (#1614).
beforeAll(async () => { await import("@/components/dashboard/AnalysisProgressBody"); });

const id = "a".repeat(64);
const reader = "b".repeat(64);
const files = Array.from({ length: 11 }, (_, i) => ({
  path: "Lot 21 Plomberie/Plan-" + i + ".txt", size: 12, parts: [i.toString().padStart(64, "0")],
}));

function simulate() {
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  const reads: number[] = [];
  const legacy = new Set(["0", "10"]);
  const pause = Promise.withResolvers<void>();
  let request: AbortSignal | undefined;
  let fail = false;
  let newDeposit = false;
  let unavailable = false;
  let listFailure: "empty" | "503" | undefined;
  let marksAvailable = true;
  const response = (data: unknown) => Response.json({ ok: true, data });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const query = new URL(url, "http://localhost").searchParams;
    if (query.get("preview") === "list") {
      if (listFailure === "503") return Response.json({ ok: false }, { status: 503 });
      return response({ ids: listFailure === "empty" ? [] : newDeposit ? [id, "d".repeat(64)] : [id] });
    }
    if (query.get("preview") === "open") return response({
      count: files.length, cached: ["0", "5", "10"], legacy: [...legacy],
      draft: { lots: ["Lot 21 · Plomberie"], decisions: files.map(() => "keep"), confirmed: [1], revision: 1 },
      reader, marks: newDeposit || !marksAvailable ? null : { reader, pinned: [], favorites: [0], read: [], dismissed: [], revision: 1 },
    });
    const batch = (items: typeof files) => response({ files: items, signals: items.map(file => identify(file.path)) });
    if (query.get("preview") === "read") return unavailable ? Response.json({ ok: false }, { status: 503 }) : batch(files);
    const cmd = JSON.parse(String((init.body as FormData).get("command")));
    if (cmd.action !== "read" || cmd.cached !== false || cmd.id !== id || cmd.expectedReader !== reader) throw new Error("Unexpected write");
    reads.push(cmd.index);
    if (cmd.index === 10) {
      request = init.signal ?? undefined;
      await pause.promise;
      request?.throwIfAborted();
      if (fail) return Response.json({ ok: false }, { status: 503 });
    }
    legacy.delete(String(cmd.index));
    return batch(files.slice(cmd.index, cmd.index + 5));
  });
  return {
    failList: (mode?: "empty" | "503") => { listFailure = mode; },
    setMarks: (enabled: boolean) => { marksAvailable = enabled; },
    reads, finish: () => pause.resolve(), setFailure: (value: boolean) => { fail = value; }, signal: () => request,
    addDeposit: () => { newDeposit = true; }, interruptRead: () => { unavailable = true; },
  };
}

function app(mounted = true, scope = "tenant/person") {
  return <DceRefreshProvider scope={scope}>
    <AnalysisProgressIndicator tenantId="tenant" userId="person" pollingEnabled={false} />
    {mounted && <DceWorkspace projectId="demo" projectName="Site exemple" view="dossier" navigate={vi.fn()} onReload={vi.fn()} />}
  </DceRefreshProvider>;
}
const refresh = "Actualiser l’analyse des pièces";
const follow = () => screen.getByRole("button", { name: "Suivi des analyses" });

afterEach(() => {
  vi.unstubAllGlobals();
  toast.info.mockClear();
});

it("keeps the dossier readable, follows progress across navigation and reloads the completed analysis", async () => {
  const mock = simulate();
  const user = userEvent.setup();
  const view = render(app());
  expect(screen.getByText("Chargement du dossier de travail…")).toBeVisible();
  await user.click(await screen.findByRole("button", { name: refresh }));
  expect(await screen.findByText("90 % · 10 / 11 pièces")).toBeVisible();
  expect(screen.getByRole("searchbox")).toBeEnabled();
  expect(screen.queryByRole("button", { name: refresh })).toBeNull();
  view.rerender(app(false));
  expect(mock.signal()?.aborted).toBe(false);
  expect(follow()).toHaveAttribute("aria-description", "Analyse en cours");
  await user.click(follow());
  expect(await screen.findByRole("link", { name: /Actualisation des pièces/ })).toHaveAttribute("href", "/dashboard/affaires/demo?view=dossier");
  await user.click(follow());
  view.rerender(app());
  const query = await screen.findByRole("searchbox");
  await user.type(query, "Plan-1");
  await act(async () => mock.finish());
  expect(await screen.findByText("Analyse des pièces terminée.")).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Mise à jour des résultats…")).toBeNull());
  expect(screen.getByRole("searchbox")).toHaveValue("Plan-1");
  expect(screen.queryByRole("button", { name: refresh })).toBeNull();
  expect(follow()).not.toHaveAttribute("aria-description");
  expect(toast.info).toHaveBeenCalledOnce();
  expect(mock.reads).toEqual([0, 10]);
});

it("keeps the active search and marks while a new import and unavailable marks await a fresh open", async () => {
  const mock = simulate();
  render(app());
  await userEvent.click(await screen.findByRole("button", { name: refresh }));
  await screen.findByText("90 % · 10 / 11 pièces");
  await userEvent.type(screen.getByRole("searchbox"), "Plan");
  mock.addDeposit();
  await act(async () => mock.finish());
  expect(await screen.findByText(/Dossier partiel/)).toBeVisible();
  expect(screen.getByRole("searchbox")).toHaveValue("Plan");
  expect(screen.getByRole("button", { name: "Mes favoris (1)" })).toBeVisible();
  expect(screen.queryByRole("button", { name: refresh })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Gérer les dépôts" }));
  expect(screen.getByRole("button", { name: "Ouvrir le dépôt dddddddd" })).toBeVisible();
});

it("retains the last good list and blocks approval after a failed reread even when the directory is online", async () => {
  const mock = simulate();
  render(app());
  await userEvent.click(await screen.findByRole("button", { name: refresh }));
  await screen.findByText("90 % · 10 / 11 pièces");
  mock.interruptRead();
  await act(async () => mock.finish());
  await screen.findByText(/Dossier partiel/);
  await userEvent.click(screen.getByRole("button", { name: "Gérer les dépôts" }));
  expect(screen.getByText(/Dossier partiel/)).toBeVisible();
  expect(screen.getByRole("searchbox")).toBeEnabled();
  expect(screen.getByRole("button", { name: /Ajouter la sélection/ })).toBeDisabled();
});

it.each(["empty", "503"] as const)("blocks approval after an unconfirmed directory (%s) until a real reread", async mode => {
  const mock = simulate();
  render(app());
  await userEvent.click(await screen.findByRole("button", { name: refresh }));
  await screen.findByText("90 % · 10 / 11 pièces");
  mock.failList(mode);
  await act(async () => mock.finish());
  await screen.findByText(/Dossier partiel/);
  mock.failList();
  await userEvent.click(screen.getByRole("button", { name: "Gérer les dépôts" }));
  const reopen = await screen.findByRole("button", { name: "Ouvrir le dépôt aaaaaaaa" });
  expect(screen.getByRole("button", { name: /Ajouter la sélection/ })).toBeDisabled();
  await userEvent.click(reopen);
  await waitFor(() => expect(screen.queryByText(/Dossier partiel/)).toBeNull());
  expect(mock.reads).toEqual([0, 10]);
});

it("retains the verified reader when personal marks need reloading", async () => {
  const mock = simulate();
  mock.setMarks(false);
  render(app());
  const retry = await screen.findByRole("button", { name: "Recharger mes priorités" });
  mock.setMarks(true);
  await userEvent.click(retry);
  mock.finish();
  await userEvent.click(await screen.findByRole("button", { name: refresh }));
  expect(await screen.findByText("Analyse des pièces terminée.")).toBeVisible();
  expect(mock.reads).toEqual([0, 10]);
});

it("retries a failed refresh without reading the first page twice", async () => {
  const mock = simulate();
  mock.setFailure(true);
  mock.finish();
  render(app());
  await userEvent.click(await screen.findByRole("button", { name: refresh }));
  expect(await screen.findByText(/Actualisation interrompue/)).toBeVisible();
  expect(screen.getByRole("searchbox")).toBeEnabled();
  mock.setFailure(false);
  await userEvent.click(screen.getByRole("button", { name: refresh }));
  expect(await screen.findByText("Analyse des pièces terminée.")).toBeVisible();
  expect(mock.reads).toEqual([0, 10, 10]);
});

it("cancels the request and removes the indicator on a change of account", async () => {
  const mock = simulate();
  const view = render(app());
  await userEvent.click(await screen.findByRole("button", { name: refresh }));
  await screen.findByText("90 % · 10 / 11 pièces");
  view.rerender(app(false, "tenant/other"));
  expect(mock.signal()?.aborted).toBe(true);
  await act(async () => mock.finish());
  expect(follow()).not.toHaveAttribute("aria-description");
  expect(toast.info).not.toHaveBeenCalled();
});

it("checks the original reader before any analysis request", async () => {
  const mock = simulate();
  await expect(refreshDce("demo", [{ id, count: 11, reader: "other" }], new AbortController().signal, vi.fn()))
    .rejects.toThrow("Le compte ou le dossier a changé");
  expect(mock.reads).toEqual([]);
});
