import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { regexes } from "zod/v4/core";

const { pathname } = vi.hoisted(() => ({ pathname: { current: "/" } }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current }));
vi.mock("@/hooks/useTakeoffEnabled", () => ({
  useTakeoffEnabled: () => ({ status: "ready", enabled: true }),
  takeoffMayBeEnabled: ({ status, enabled }: { status: string; enabled: boolean }) => status !== "ready" || enabled,
}));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { tenant_role: "engineer" } }) }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, onNavigate, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean; onNavigate?: unknown }) => (
    <a data-prefetch={String(prefetch)} data-switches={onNavigate ? "" : undefined} {...props} />
  ),
}));

import { hasAddressNavigation } from "@/components/shell/page-navigation-from-address";
import { AFFAIRE_ID, isAffaireId, parseAffaireRoute } from "@/lib/affaires/affaire-route";

import {
  affaireAddressNavigation, AffairePageNavigation, AffairePagesSections, rememberAffaireCriticalCount,
} from "./affaire-page-navigation";

const MEMBER = { takeoffEnabled: true, role: "engineer" };

function at(address: string) {
  pathname.current = address;
}

function sectionRow() {
  return screen.queryByRole("navigation", { name: "Navigation de l'affaire" });
}

describe("the affaire's sections on its pages other than the hub", () => {
  // The page's head stands the row under itself (AffairePageHead); the layout only hands the sections to the shell.
  it("lists them as a row the sidebar replaces, under the item the page stands for", () => {
    const projectId = "0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b";
    at(`/dashboard/affaires/${projectId}/plans`);
    render(<AffairePageNavigation projectId={projectId} readable />);
    expect(sectionRow()).toBeNull();
    render(<AffairePagesSections />);
    const row = sectionRow()!;
    expect(row).toHaveAttribute("data-repeated-by-sidebar");
    const links = within(row).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["Vue d’ensemble", "Dossier", "Métrés", "Chiffrage", "Points à traiter", "Remise", "Achats"]);
    expect(within(row).getByRole("link", { name: "Métrés" })).toHaveAttribute("href", `/dashboard/affaires/${projectId}?view=takeoff`);
    // The plans page belongs under Métrés without being the page Métrés leads to.
    expect(links.filter(link => link.hasAttribute("aria-current"))).toEqual([]);
  });

  it("lists the row from the address, the page on screen current", () => {
    const projectId = "2d9f3e4a-8c73-4fa0-9b1c-4e3f6a7b8c9d";
    at(`/dashboard/affaires/${projectId}/demandes-materiel`);
    render(<AffairePagesSections />);
    expect(within(sectionRow()!).getByRole("link", { name: "Achats" })).toHaveAttribute("aria-current", "page");
  });

  it("opens the supplier workflow from the estimating navigation", () => {
    const projectId = "2d9f3e4a-8c73-4fa0-9b1c-4e3f6a7b8c9d";
    at(`/dashboard/affaires/${projectId}/plans`);
    render(<AffairePagesSections estimating />);
    expect(within(sectionRow()!).getByRole("link", { name: "Consultations" }))
      .toHaveAttribute("href", `/dashboard/affaires/${projectId}/demandes-materiel?consultations=1`);
  });

  it("leaves the hub's own row and the plan viewer without one", () => {
    const projectId = "3e0a4f5b-9d84-4ab1-8c2d-5f4a7b8c9d0e";
    for (const address of [
      `/dashboard/affaires/${projectId}`,
      `/dashboard/affaires/${projectId}/takeoff`,
      `/dashboard/affaires/${projectId}/takeoff/4f1b5a6c-0e95-4bc2-9d3e-6a5b8c9d0e1f/review`,
      `/dashboard/affaires/${projectId}/takeoff/4f1b5a6c-0e95-4bc2-9d3e-6a5b8c9d0e1f/review/targeted`,
    ]) {
      at(address);
      const { unmount } = render(<AffairePagesSections />);
      expect(sectionRow(), address).toBeNull();
      unmount();
    }
  });
});

describe("the critical count away from the hub", () => {
  it("keeps the count the hub last read for the same affaire", () => {
    const projectId = "5a2c6b7d-1fa6-4cd3-8e4f-7b6c9d0e1f2a";
    rememberAffaireCriticalCount(projectId, 3);
    at(`/dashboard/affaires/${projectId}/plans`);
    render(<AffairePagesSections />);
    expect(within(sectionRow()!).getByRole("link", { name: /Points à traiter/ })).toHaveAccessibleDescription("3 points critiques");
    const read = affaireAddressNavigation({ pathname: `/dashboard/affaires/${projectId}/prices`, search: new URLSearchParams() }, [], MEMBER);
    expect(read?.items.find(item => item.id === "register")?.countLabel).toBe("3 points critiques");
  });

  it("shows and announces no count when the hub has not read one, rather than zero", () => {
    const projectId = "6b3d7c8e-2ab7-4de4-9f5a-8c7d0e1f2a3b";
    at(`/dashboard/affaires/${projectId}/plans`);
    render(<AffairePagesSections />);
    const register = within(sectionRow()!).getByRole("link", { name: "Points à traiter" });
    expect(register).not.toHaveAccessibleDescription();
    expect(register.textContent).toBe("Points à traiter");
  });
});

describe("the documents' own page", () => {
  it("stands under « Dossier », whose section it is not", () => {
    const projectId = "7c4e8d9f-3bc8-4ef5-8a6b-9d8e1f2a3b4c";
    const read = affaireAddressNavigation({ pathname: `/dashboard/affaires/${projectId}`, search: new URLSearchParams("view=documents") }, [], MEMBER);
    expect(read?.items.filter(item => item.active).map(item => item.label)).toEqual(["Dossier"]);
    expect(read?.items.some(item => item.current)).toBe(false);
  });
});

describe("an affaire address", () => {
  it("is read with the layout's own rule, so an id the layout turns away gets no affaire navigation", () => {
    expect(AFFAIRE_ID.source).toBe(regexes.uuid().source);
    expect(AFFAIRE_ID.flags).toBe(regexes.uuid().flags);
    const rejected = "11111111-1111-1111-1111-111111111111";
    expect(z.uuid().safeParse(rejected).success).toBe(false);
    expect(isAffaireId(rejected)).toBe(false);
    expect(parseAffaireRoute(`/dashboard/affaires/${rejected}`)).toBeNull();
    expect(hasAddressNavigation(`/dashboard/affaires/${rejected}/plans`)).toBe(false);
    expect(affaireAddressNavigation({ pathname: `/dashboard/affaires/${rejected}`, search: new URLSearchParams() }, [], MEMBER)).toBeNull();
    for (const accepted of ["0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b", "0B9F3C2E-6A51-4D8E-9F7A-2C1D4E5F6A7B"]) {
      expect(isAffaireId(accepted)).toBe(z.uuid().safeParse(accepted).success);
      expect(parseAffaireRoute(`/dashboard/affaires/${accepted}`)?.projectId).toBe(accepted.toLowerCase());
    }
  });
});
