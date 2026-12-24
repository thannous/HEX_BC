import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...props} />,
}));

import { JourneyPageHead, JourneySectionHeader } from "./JourneyPage";

afterEach(cleanup);

// The frame's head, the same on every page of a subject at every width: a trail whose last item is the page's h1.
describe("JourneyPageHead", () => {
  const trail = [{ label: "Affaires", href: "/dashboard/affaires" }, { label: "Affaire fictive", href: "/affaire" }];

  it("ends its trail on the page's title, its h1, after the parents that lead back, then its tag, context and actions", () => {
    render(<JourneyPageHead trail={trail} title="Chiffrage" tag={<span>Étude</span>} context="V1 · Brouillon"
      actions={<button type="button">Action fictive</button>} below={<p>Sections fictives</p>} />);
    const nav = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    const items = within(within(nav).getByRole("list")).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["Affaires/", "Affaire fictive/", "Chiffrage"]);
    expect(within(nav).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]))
      .toEqual([["Affaires", "/dashboard/affaires"], ["Affaire fictive", "/affaire"]]);
    const heading = within(items[2]).getByRole("heading", { level: 1, name: "Chiffrage" });
    expect(heading).toHaveAttribute("aria-current", "page");
    // The separators are not read out.
    expect(nav.querySelectorAll("[aria-hidden='true']")).toHaveLength(2);
    expect(screen.getByRole("banner")).toHaveTextContent("Affaires/Affaire fictive/ChiffrageÉtudeV1 · BrouillonAction fictive");
    // What stands under the head follows it, inside the frame.
    expect(screen.getByRole("banner").compareDocumentPosition(screen.getByText("Sections fictives")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says its second line only when it has one", () => {
    const { container, rerender } = render(<JourneyPageHead trail={trail} title="Plans" />);
    expect(container.querySelector("header")?.querySelectorAll("p")).toHaveLength(0);
    rerender(<JourneyPageHead trail={trail} title="Plans" facts="Rangez les plans PDF de l’affaire en jeux." />);
    expect(screen.getByText("Rangez les plans PDF de l’affaire en jeux.").tagName).toBe("P");
  });
});

describe("JourneySectionHeader", () => {
  it("names a section of the page under its title, with its tag, its facts and its actions", () => {
    render(
      <JourneySectionHeader title="Points à traiter" tag={<span>Consultation uniquement</span>}
        context={<p>3 points ouverts</p>} actions={<button type="button">Actions du registre</button>} />,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Points à traiter" })).toBeVisible();
    expect(screen.getByText("Consultation uniquement")).toBeVisible();
    expect(screen.getByText("3 points ouverts")).toBeVisible();
    expect(screen.getByRole("button", { name: "Actions du registre" })).toBeVisible();
  });

  it("is never the page's title", () => {
    render(<JourneySectionHeader title="Métrés" />);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Métrés" })).toBeInTheDocument();
  });
});
