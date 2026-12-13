import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import { CommandPalette } from "./CommandPalette";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => window.location.pathname, useRouter: () => ({ push }) }));
vi.mock("@/hooks/useUiMode", () => ({ useUiMode: () => ({ isExpert: false }) }));
vi.mock("@/hooks/useTakeoffEnabled", () => ({ useTakeoffEnabled: () => ({ status: "ready", enabled: false }) }));

beforeEach(() => {
  push.mockClear();
  history.replaceState(null, "", "/dashboard?status=irrelevant");
});

afterEach(() => {
  localStorage.removeItem("command-palette-recents");
  history.replaceState(null, "", "/");
});

async function openPalette(role: UserProfile["tenant_role"]) {
  const profile: UserProfile = {
    id: "member", full_name: "Exemple", phone: null, job_title: null, work_email: null, role: "buyer",
    ui_mode: "simplified", tenant_id: role ? "company" : null, tenant_role: role,
  };
  render(<UserProvider initialUserEmail="" initialProfile={profile}><CommandPalette /></UserProvider>);
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  return screen.findByRole("combobox");
}

it.each([
  ["engineer", "REF-7318-B"],
  ["viewer", "Bâtiment A & B #3"],
  ["director", "Rénovation du collège"],
  ["admin", "École des Tilleuls"],
] as const)("submits a single encoded list query on Enter for %s", async (role, term) => {
  const input = await openPalette(role);
  expect(input).toHaveAccessibleName(/une affaire/u);
  fireEvent.change(input, { target: { value: `  ${term}  ` } });
  expect(screen.getByRole("option", { name: `Rechercher « ${term} » dans les affaires` })).toHaveAttribute("aria-selected", "true");
  expect(push).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(push).toHaveBeenCalledExactlyOnceWith(`/dashboard/affaires?${new URLSearchParams({ q: term })}`);
  expect(localStorage.getItem("command-palette-recents")).toBeNull();
});

it("restarts the current filtered list on page one when the query changes", async () => {
  history.replaceState(null, "", "/dashboard/affaires?status=draft&favorites=1&cursor=stale&q=previous");
  const input = await openPalette("engineer");
  fireEvent.change(input, { target: { value: "REF-7318" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(push).toHaveBeenCalledExactlyOnceWith("/dashboard/affaires?status=draft&favorites=1&q=REF-7318");
});

it("keeps direct navigation ahead of search, and omits empty and overlong list searches", async () => {
  const input = await openPalette("engineer");
  for (const value of ["   ", "a".repeat(121)]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.queryByRole("option", { name: /dans les affaires/u })).toBeNull();
  }
  fireEvent.change(input, { target: { value: "Affaires" } });
  expect(screen.getByRole("option", { name: "Affaires" })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(push).toHaveBeenCalledExactlyOnceWith("/dashboard/affaires");
});

it("does not offer a list search without access to the Affaires navigation", async () => {
  const input = await openPalette(null);
  expect(input).not.toHaveAccessibleName(/une affaire/u);
  fireEvent.change(input, { target: { value: "REF-7318-B" } });
  expect(screen.queryByRole("option", { name: /dans les affaires/u })).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(push).not.toHaveBeenCalled();
});
