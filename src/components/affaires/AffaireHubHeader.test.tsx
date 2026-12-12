import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/affaires/_actions/project", () => ({ updateAffaireProjectMetadataAction: vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, onNavigate, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean; onNavigate?: unknown }) => (
    <a data-prefetch={String(prefetch)} data-navigates={onNavigate ? "" : undefined} {...props} />
  ),
}));

import type { PageNavigation } from "@/components/shell/page-navigation";
import type { AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";

import { AffaireHubHeader, type AffaireOverviewHead } from "./AffaireHubHeader";
import { AffairePageHead } from "./affaire-page-meta";
import type { AffaireProjectDetailsValues } from "./AffaireProjectDetailsCard";

const NAME = "Résidence fictive";
const KNOWN: AffaireProjectDetailsValues = { projectName: NAME, clientName: "SCI Fictive", reference: "AF-2026-118" };
const UNKNOWN: AffaireProjectDetailsValues = { projectName: NAME, clientName: "", reference: "" };
const OVERVIEW: AffaireOverviewHead = {
  status: { label: "En étude", variant: "info" }, scope: "Plomberie sanitaire", deadline: "2026-12-18",
  estimate: { label: "Ouvrir le chiffrage", href: "/dashboard/estimates/version-1/edit" },
};

function heading({ section, values = KNOWN, readOnlyReview = false, overview = OVERVIEW, interlocutor = null }: {
  section: AffaireWorkbenchSection; values?: AffaireProjectDetailsValues; readOnlyReview?: boolean; overview?: AffaireOverviewHead;
  interlocutor?: string | null;
}) {
  return render(<AffaireHubHeader projectId="project-1" section={section} values={values} stage="Étude"
    currentVersion={{ versionNumber: 1, status: "draft" }} readOnlyReview={readOnlyReview} editing={false}
    onEditingChange={() => undefined} editPortalTarget={null} overview={section === "overview" ? overview : undefined}
    interlocutor={interlocutor} />);
}

/** The page head, as read: its text from its first line to its last. */
function head(container: HTMLElement) {
  return container.querySelector("header")!;
}

/** The head's trail: each item's text, the links' addresses, and the h1 that ends it. */
function trail() {
  const nav = screen.getByRole("navigation", { name: "Fil d'Ariane" });
  return {
    links: within(nav).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
    title: within(nav).getByRole("heading", { level: 1 }),
  };
}

describe.each([false, true])("the hub's head (read-only review: %s)", (readOnlyReview) => {
  it("opens the linked site editor once and only when editing is allowed", () => {
    const previousUrl = window.location.href;
    const portal = document.body.appendChild(document.createElement("div"));
    function Hub() {
      const [editing, setEditing] = useState(false);
      return <AffaireHubHeader projectId="project-1" section="overview" values={{ ...KNOWN, siteContacts: [] }} stage="Étude"
        currentVersion={{ versionNumber: 1, status: "draft" }} readOnlyReview={readOnlyReview} editing={editing}
        onEditingChange={setEditing} editPortalTarget={portal} overview={OVERVIEW} interlocutor={null} />;
    }
    try {
      window.history.replaceState(null, "", "?view=overview#details-site-address");
      render(<Hub />);
      if (!readOnlyReview) {
        expect(within(portal).getByLabelText("Adresse du chantier")).toHaveFocus();
        expect(within(portal).getByRole("button", { name: "Ajouter un contact chantier" })).toBeVisible();
        fireEvent.click(within(portal).getByRole("button", { name: "Annuler" }));
      }
      expect(portal).toBeEmptyDOMElement();
    } finally {
      window.history.replaceState(null, "", previousUrl);
      portal.remove();
    }
  });

  // The overview's trail ends on the affaire's name, its h1: the name is said once.
  it("ends the overview's trail on the affaire's name, with its status, the interlocutor and its known facts under it", () => {
    const { container } = heading({ section: "overview", readOnlyReview, interlocutor: "Léa Fictive" });
    const { links, title } = trail();
    expect(links).toEqual([["Affaires", "/dashboard/affaires"]]);
    expect(title).toHaveTextContent(NAME);
    expect(title).toHaveAttribute("aria-current", "page");
    expect(within(head(container)).getByText("En étude")).toBeVisible();
    expect(head(container).textContent?.startsWith(`Affaires/${NAME}En étudeÀ l’attention de Léa Fictive`)).toBe(true);
    // The second line: one paragraph of the known facts.
    expect([...head(container).querySelectorAll("p")].map((line) => line.textContent))
      .toEqual(["AF-2026-118 · SCI Fictive · Plomberie sanitaire · Remise à confirmer · 18 déc. 2026"]);
    expect(screen.getAllByText(NAME)).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Ouvrir le chiffrage" })).toBeVisible();
  });

  it("says only the facts it knows on the overview, and no second line without any", () => {
    const { container } = heading({ section: "overview", values: UNKNOWN, readOnlyReview, overview: { ...OVERVIEW, deadline: null } });
    expect(head(container)).toHaveTextContent(new RegExp(`^Affaires/${NAME}En étude(Modifier la fiche)?Ouvrir le chiffragePlomberie sanitaire · Remise à fixer$`));
    const { container: bare } = heading({ section: "overview", values: UNKNOWN, readOnlyReview, overview: { ...OVERVIEW, scope: null, deadline: null } });
    expect(head(bare)).toHaveTextContent("Remise à fixer");
  });

  it.each([
    ["dossier", "Dossier"], ["takeoff", "Métrés"], ["estimate", "Chiffrage"], ["register", "Points à traiter"], ["submission", "Remise"],
  ] as const)("heads « %s » with the same frame: the affaires, the affaire leading to its overview, then its own name, h1, and facts", (section, label) => {
    const { container } = heading({ section, readOnlyReview, interlocutor: "Léa Fictive" });
    const { links, title } = trail();
    expect(links).toEqual([["Affaires", "/dashboard/affaires"], [NAME, "/dashboard/affaires/project-1?view=overview"]]);
    expect(title).toHaveTextContent(label);
    expect(head(container)).toHaveTextContent(`Affaires/${NAME}/${label}ÉtudeV1 · Brouillon · À l’attention de Léa Fictive`);
    expect(screen.getAllByText(NAME)).toHaveLength(1);
    // The fiche, its client and its reference are the overview's.
    expect(screen.queryByRole("button", { name: "Modifier la fiche" })).toBeNull();
    expect(screen.queryByText(/SCI Fictive|AF-2026-118/)).toBeNull();
  });
});

it("offers « Modifier la fiche » on the overview to a member who may edit, never to a director", () => {
  const { unmount } = heading({ section: "overview" });
  expect(screen.getByRole("button", { name: "Modifier la fiche" })).toBeVisible();
  unmount();
  heading({ section: "overview", readOnlyReview: true });
  expect(screen.queryByRole("button", { name: "Modifier la fiche" })).toBeNull();
  expect(screen.getByText("Mode revue")).toBeVisible();
});

// The hub's sections stand directly under its head, in its frame, never above it.
it("stands the hub's sections directly under its head", () => {
  const navigation = { label: "Navigation de l'affaire", items: [{ id: "overview", label: "Vue d’ensemble", href: "/dashboard/affaires/project-1",
    current: true }] } as unknown as PageNavigation;
  const { container } = render(<AffaireHubHeader projectId="project-1" section="estimate" values={KNOWN} stage="Étude"
    currentVersion={null} readOnlyReview editing={false} onEditingChange={() => undefined} editPortalTarget={null} navigation={navigation} />);
  const sections = screen.getByRole("navigation", { name: "Navigation de l'affaire" });
  expect(head(container).nextElementSibling).toContainElement(sections);
});

// Every affaire page has the hub's frame: a review goes through « Métrés »; an affaire not read yet is left out.
it("heads every affaire page with the same trail, through the pages between the affaire and it", () => {
  const { unmount } = render(<AffairePageHead projectId="project-1" projectName={NAME} parents={[{ label: "Métrés", href: "/metres" }]}
    title="Revue de l’affaire" stage="Étude" sections={false} />);
  expect(trail().links).toEqual([["Affaires", "/dashboard/affaires"], [NAME, "/dashboard/affaires/project-1?view=overview"], ["Métrés", "/metres"]]);
  expect(trail().title).toHaveTextContent("Revue de l’affaire");
  unmount();
  render(<AffairePageHead projectId="project-1" projectName={null} parents={[{ label: "Métrés", href: "/metres" }]} title="Revue" sections={false} />);
  expect(trail().links).toEqual([["Affaires", "/dashboard/affaires"], ["Métrés", "/metres"]]);
});
