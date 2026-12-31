import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

import EstimatesPage from "@/app/dashboard/estimates/list/page";
import type { EstimateListItem } from "@/lib/estimates/version-list-client";

const replace = vi.hoisted(() => vi.fn());
const navigation = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/dashboard/estimates/list",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

afterEach(() => {
  cleanup();
  navigation.search = "";
  replace.mockClear();
});

it("bounds an oversized search from a saved address without splitting a character", () => {
  const term = "Tube-".repeat(99) + "Inox";
  navigation.search = new URLSearchParams({ q: term + "📌" }).toString();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false, fallback: { "estimate-list": [] } }}>
      <EstimatesPage />
    </SWRConfig>,
  );
  expect(screen.getByRole("searchbox")).toHaveValue(term);
  expect(replace).toHaveBeenLastCalledWith(`/dashboard/estimates/list?q=${term}`, { scroll: false });
});

it("keeps a book pasted into the filter out of the address and accepts another search", async () => {
  const user = userEvent.setup();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false, fallback: { "estimate-list": [] } }}>
      <EstimatesPage />
    </SWRConfig>,
  );
  const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Affaire ou client…" });
  await user.click(field);
  const book = "Le chantier était désert. ".repeat(5_000);
  await user.paste(book);
  expect(field.value.length).toBe(500);
  expect(field.value).toBe(book.slice(0, 500));
  expect(replace).toHaveBeenLastCalledWith(`/dashboard/estimates/list?${new URLSearchParams({ q: field.value })}`, { scroll: false });
  await user.clear(field);
  await user.paste("École & gymnase");
  expect(replace).toHaveBeenLastCalledWith("/dashboard/estimates/list?q=%C3%89cole+%26+gymnase", { scroll: false });
});

it("shows a title only when it adds information in the table and on mobile", () => {
  const estimate: EstimateListItem = {
    projectId: "a", projectName: "Atelier", projectClient: null, projectReference: "Atelier",
    versionId: "v1", versionNumber: 1, title: " Atelier ", status: "draft",
    currency: "EUR", totalHtCents: 0, dateDevis: null, validiteJours: null, updatedAt: "2026-01-02",
  };
  const items = [
    estimate,
    { ...estimate, projectId: "b", projectName: "Dépôt", projectReference: "D-2", versionId: "v2", title: "Plomberie" },
    { ...estimate, projectId: "c", projectName: "Hangar", projectReference: null, versionId: "v3", title: null },
  ];
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false, fallback: { "estimate-list": items } }}>
      <EstimatesPage />
    </SWRConfig>,
  );
  // Both responsive layouts are mounted. Each project name appears only on its link.
  for (const name of ["Atelier", "Dépôt", "Hangar"]) {
    expect(screen.getAllByText(name)).toEqual(screen.getAllByRole("link", { name }));
  }
  expect(screen.getAllByText("Plomberie")).toHaveLength(2);
  expect(screen.getByText("D-2")).toBeVisible();
});

it("edits a draft and reads a version that left the draft", () => {
  const estimate: EstimateListItem = {
    projectId: "a", projectName: "Atelier", projectClient: null, projectReference: null,
    versionId: "v1", versionNumber: 1, title: null, status: "draft",
    currency: "EUR", totalHtCents: 0, dateDevis: null, validiteJours: null, updatedAt: "2026-01-02",
  };
  const items = [estimate, { ...estimate, projectId: "b", projectName: "Dépôt", versionId: "v2", status: "sent" as const }];
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false, fallback: { "estimate-list": items } }}>
      <EstimatesPage />
    </SWRConfig>,
  );
  for (const link of screen.getAllByRole("link", { name: "Éditer le chiffrage de l'affaire Atelier" })) {
    expect(link).toHaveAttribute("href", "/dashboard/estimates/v1/edit");
  }
  for (const link of screen.getAllByRole("link", { name: "Voir le chiffrage de l'affaire Dépôt" })) {
    expect(link).toHaveAttribute("href", "/dashboard/estimates/v2");
  }
});

it("offers only the states that hold a chiffrage, and says the count and the later version once", () => {
  const estimate: EstimateListItem = {
    projectId: "a", projectName: "Atelier", projectClient: "Client fictif", projectReference: null,
    versionId: "v1", versionNumber: 3, title: "Plomberie", status: "draft",
    currency: "EUR", totalHtCents: 0, dateDevis: null, validiteJours: null, updatedAt: "2026-01-02",
  };
  const items = [estimate, { ...estimate, projectId: "b", projectName: "Dépôt", versionId: "v2", versionNumber: 1, status: "archived" as const }];
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false, fallback: { "estimate-list": items } }}>
      <EstimatesPage />
    </SWRConfig>,
  );
  const chips = within(screen.getByRole("group", { name: "Filtrer par statut" })).getAllByRole("button");
  expect(chips.map((chip) => chip.textContent)).toEqual(["Brouillon 1", "Archivé 1"]);
  // The archived one is left out of the list until its chip is pressed: the head says so.
  expect(screen.getByRole("heading", { level: 1 }).parentElement).toHaveTextContent("1 sur 2");
  expect(within(screen.getByRole("table")).getByText("Client fictif - Plomberie - V3")).toBeVisible();
});
