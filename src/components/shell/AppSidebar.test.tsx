import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const { followed } = vi.hoisted(() => ({ followed: vi.fn() }));
// A plain click runs the link's onNavigate, as Next's link does; a click it does not prevent is a navigation.
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, onNavigate, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean; onNavigate?: (event: { preventDefault: () => void }) => void }) => (
    <a data-prefetch={String(prefetch)} {...props} onClick={(event) => {
      event.preventDefault();
      let prevented = false;
      onNavigate?.({ preventDefault: () => { prevented = true; } });
      if (!prevented) followed(props.href);
    }} />
  ),
}));

import { affaireAddressNavigation, affairePageNavigation, throughPreparationExit } from "@/components/affaires/affaire-page-navigation";
import type { PageNavigation } from "@/components/shell/page-navigation";
import type { AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";

import { AppSidebar, PageNavigationMenuGroup } from "./AppSidebar";

const PROJECT = "0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b";
const OTHER = "1c8e2d3f-7b62-4e9f-8a0b-3d2e5f6a7b8c";
const MEMBER = { takeoffEnabled: true, role: "engineer" };

/** A page's own navigation that is not a subject's: a header box naming it, each item with its line. */
function renderSidebar(current: "registre" | "archives") {
  render(<AppSidebar tenantName="Organisation fictive" navigation={{
    label: "Pages du registre fictif",
    title: "Registre fictif",
    items: [
      { id: "registre", label: "Registre", href: "/fictif/registre", icon: null, description: "Entrées en cours", current: current === "registre" },
      { id: "archives", label: "Archives", href: "/fictif/archives", icon: null, description: "Entrées classées", current: current === "archives" },
    ],
  }} />);
  return screen.getByRole("navigation", { name: "Pages du registre fictif" });
}

function affaireSidebar() {
  return screen.getByRole("navigation", { name: "Navigation de l'affaire" });
}

describe("AppSidebar", () => {
  it("names each page by its label and describes it by its line", () => {
    const pages = renderSidebar("archives");
    const archives = within(pages).getByRole("link", { name: "Archives" });
    expect(archives).toHaveAccessibleDescription("Entrées classées");
    expect(archives).toHaveAttribute("aria-current", "page");
    expect(within(pages).getByRole("link", { name: "Registre" })).not.toHaveAttribute("aria-current");
  });

  it("names the page's navigation and the organisation without adding links of its own", () => {
    const pages = renderSidebar("registre");
    expect(screen.getByText("Registre fictif")).toBeInTheDocument();
    expect(screen.getByText("Organisation fictive")).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(within(pages).getAllByRole("link").length);
  });
});

function hub(current: AffaireWorkbenchSection) {
  return { projectId: PROJECT, onHub: true, current, currentIsPage: true };
}

function read(pathname: string, { search = "", registrations = [] as PageNavigation[], member = MEMBER } = {}) {
  return affaireAddressNavigation({ pathname, search: new URLSearchParams(search) }, registrations, member);
}

function currentAndActive(navigation: PageNavigation | null) {
  return {
    current: navigation?.items.filter(item => item.current).map(item => item.label),
    active: navigation?.items.filter(item => item.active).map(item => item.label),
  };
}

describe("the affaire in the sidebar", () => {
  it("names the affaire and its client above its sections, then leads to its purchasing", () => {
    render(<AppSidebar tenantName="Organisation fictive" navigation={affairePageNavigation({
      route: hub("estimate"), showTakeoff: true, title: "Résidence fictive", subtitle: "Client fictif",
    })} />);
    expect(screen.getByText("Résidence fictive")).toBeInTheDocument();
    expect(screen.getByText("Client fictif")).toBeInTheDocument();
    const links = within(affaireSidebar()).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["Vue d’ensemble", "Dossier", "Métrés", "Chiffrage", "Points à traiter", "Remise", "Achats"]);
    expect(within(affaireSidebar()).getByRole("link", { name: "Chiffrage" })).toHaveAttribute("aria-current", "page");
    expect(links.filter(link => link.hasAttribute("aria-current"))).toHaveLength(1);
    const purchasing = within(affaireSidebar()).getByRole("link", { name: "Achats" });
    expect(purchasing).toHaveAttribute("href", `/dashboard/affaires/${PROJECT}/demandes-materiel`);
    expect(purchasing).toHaveAccessibleDescription("Demandes de matériel, coût des fournitures");
  });

  it("leads back to every affaire above the affaire's name, from the address as from a registration", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<AppSidebar tenantName={null} navigation={read(`/dashboard/affaires/${PROJECT}/plans`)!} />);
    const back = screen.getByRole("link", { name: "Toutes les affaires" });
    expect(back).toHaveAttribute("href", "/dashboard/affaires");
    // Outside the affaire's own list: it is the way out, not one of its sections.
    expect(within(affaireSidebar()).queryByRole("link", { name: "Toutes les affaires" })).not.toBeInTheDocument();
    await user.click(back);
    expect(followed).toHaveBeenCalledWith("/dashboard/affaires");
    unmount();

    render(<AppSidebar tenantName={null} navigation={affairePageNavigation({ route: hub("dossier"), showTakeoff: false, title: "Résidence fictive" })} />);
    expect(screen.getByRole("link", { name: "Toutes les affaires" })).toHaveAttribute("href", "/dashboard/affaires");
  });

  it("offers no way back for a navigation that gives none", () => {
    renderSidebar("registre");
    expect(screen.queryByRole("link", { name: "Toutes les affaires" })).not.toBeInTheDocument();
  });

  it("puts the way back first in the menu's group of the affaire", async () => {
    const user = userEvent.setup();
    render(<PageNavigationMenuGroup navigation={affairePageNavigation({ route: hub("estimate"), showTakeoff: true, title: "Résidence fictive" })}
      onClose={vi.fn()} onSwitched={vi.fn()} />);
    const group = screen.getByRole("group", { name: "Résidence fictive" });
    const links = within(group).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["Toutes les affaires", "Vue d’ensemble", "Dossier", "Métrés", "Chiffrage", "Points à traiter", "Remise", "Achats"]);
    await user.click(links[0]);
    expect(followed).toHaveBeenCalledWith("/dashboard/affaires");
  });

  it("says the dossier's pieces and the current version at the end of their rows, as the hub knows them", () => {
    render(<AppSidebar tenantName={null} navigation={affairePageNavigation({
      route: hub("dossier"), showTakeoff: true, title: "Résidence fictive", documentCount: 3, versionNumber: 2,
    })} />);
    expect(within(affaireSidebar()).getByRole("link", { name: "Dossier" })).toHaveAccessibleDescription("3 pièces");
    expect(within(affaireSidebar()).getByRole("link", { name: "Chiffrage" })).toHaveAccessibleDescription("Version 2");
    expect(within(affaireSidebar()).getByRole("link", { name: "Métrés" })).not.toHaveAccessibleDescription();
  });

  it("falls back on the organisation when the affaire has no client", () => {
    render(<AppSidebar tenantName="Organisation fictive" navigation={affairePageNavigation({
      route: hub("dossier"), showTakeoff: false, title: "Résidence fictive", subtitle: null,
    })} />);
    expect(screen.getByText("Organisation fictive")).toBeInTheDocument();
  });

  it("announces the critical points to handle", () => {
    render(<AppSidebar tenantName={null} navigation={affairePageNavigation({
      route: hub("dossier"), showTakeoff: false, title: "Résidence fictive", criticalCount: 1,
    })} />);
    expect(within(affaireSidebar()).getByRole("link", { name: "Points à traiter" })).toHaveAccessibleDescription("1 point critique");
  });

  it("switches the section in place, through the takeoff preparation's exit, and lets Achats navigate", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    let leave: (() => void) | null = null;
    const exit = vi.fn(async (navigate: () => void) => { leave = navigate; });
    render(<AppSidebar tenantName={null} navigation={affairePageNavigation({
      route: hub("dossier"), showTakeoff: true, title: "Résidence fictive",
      onSelect: section => throughPreparationExit(exit, () => select(section)),
      onPurchasing: () => false,
    })} />);

    await user.click(within(affaireSidebar()).getByRole("link", { name: "Remise" }));
    expect(followed).not.toHaveBeenCalled();
    // The preparation holds the switch until it lets the member go.
    expect(exit).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    leave!();
    expect(select).toHaveBeenCalledWith("submission");

    await user.click(within(affaireSidebar()).getByRole("link", { name: "Achats" }));
    expect(followed).toHaveBeenCalledWith(`/dashboard/affaires/${PROJECT}/demandes-materiel`);
  });

  it("lists the affaire's sections from the address before any registration, keeping room for the names", () => {
    render(<AppSidebar tenantName="Organisation fictive" navigation={read(`/dashboard/affaires/${PROJECT}`, { search: "view=register" })!} />);
    expect(within(affaireSidebar()).getByRole("link", { name: "Points à traiter" })).toHaveAttribute("aria-current", "page");
    expect(within(affaireSidebar()).getByRole("link", { name: "Métrés" })).toHaveAttribute("href", `/dashboard/affaires/${PROJECT}?view=takeoff`);
    // The organisation is not given as the affaire's second line before its name is known.
    expect(screen.queryByText("Organisation fictive")).not.toBeInTheDocument();
  });

  it("highlights the item an affaire page stands for, announcing as current only the page it leads to", () => {
    expect(currentAndActive(read(`/dashboard/affaires/${PROJECT}`))).toEqual({ current: ["Vue d’ensemble"], active: ["Vue d’ensemble"] });
    expect(currentAndActive(read(`/dashboard/affaires/${PROJECT}/plans`))).toEqual({ current: [], active: ["Métrés"] });
    expect(currentAndActive(read(`/dashboard/affaires/${PROJECT}/takeoff`))).toEqual({ current: [], active: ["Métrés"] });
    expect(currentAndActive(read(`/dashboard/affaires/${PROJECT}/prices`))).toEqual({ current: [], active: ["Chiffrage"] });
    expect(currentAndActive(read(`/dashboard/affaires/${PROJECT}/demandes-materiel`))).toEqual({ current: ["Achats"], active: ["Achats"] });
    expect(currentAndActive(read(`/dashboard/affaires/${PROJECT}/demandes-materiel/${PROJECT}`))).toEqual({ current: [], active: ["Achats"] });
    expect(read("/dashboard/affaires")).toBeNull();
    expect(read("/dashboard/affaires/new")).toBeNull();
    // A director reviews the affaire: Métrés only shows while they are on it.
    const director = { takeoffEnabled: true, role: "director" };
    expect(read(`/dashboard/affaires/${PROJECT}`, { member: director })!.items.map(item => item.id)).not.toContain("takeoff");
    expect(currentAndActive(read(`/dashboard/affaires/${PROJECT}/takeoff`, { member: director })).active).toEqual(["Métrés"]);
  });

  it("takes only the registration of the address' own affaire and page, and the names from its layout", () => {
    const hubNavigation = affairePageNavigation({ route: hub("estimate"), showTakeoff: true, title: "Résidence fictive", onSelect: vi.fn() });
    const pages = affairePageNavigation({
      route: { projectId: PROJECT, onHub: false, current: "takeoff", currentIsPage: false }, showTakeoff: true, title: "Résidence fictive", subtitle: "Client fictif",
    });
    const other = affairePageNavigation({ route: { ...hub("dossier"), projectId: OTHER }, showTakeoff: true, title: "Autre affaire" });
    // The hub's own registration, on the hub.
    expect(read(`/dashboard/affaires/${PROJECT}`, { registrations: [pages, hubNavigation] })).toBe(hubNavigation);
    // Another affaire's hub, still mounted while this one loads, is never shown.
    const loading = read(`/dashboard/affaires/${PROJECT}`, { registrations: [other] })!;
    expect(loading.pending).toBe(true);
    // Before the hub registers, its layout already names the affaire over the sections read from the address.
    const named = read(`/dashboard/affaires/${PROJECT}`, { search: "view=submission", registrations: [pages] })!;
    expect([named.title, named.subtitle, named.pending]).toEqual(["Résidence fictive", "Client fictif", false]);
    expect(currentAndActive(named).current).toEqual(["Remise"]);
    expect(named.items.every(item => !item.onSelect)).toBe(true);
    // Leaving the hub for its plans: the hub's switch never answers there.
    expect(read(`/dashboard/affaires/${PROJECT}/plans`, { registrations: [pages, hubNavigation] })).toBe(pages);
  });

  it("lists no section for an affaire the member cannot open", () => {
    const unavailable = { label: "Navigation de l'affaire", title: "Affaire indisponible", scope: `affaire:${PROJECT}`, items: [] };
    expect(read(`/dashboard/affaires/${PROJECT}`, { registrations: [unavailable] })).toBe(unavailable);
  });
});
