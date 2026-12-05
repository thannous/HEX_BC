import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { PageNavigationProvider, usePageNavigation, usePageNavigationHost, type PageNavigation } from "./page-navigation";

const first: PageNavigation = { label: "Sections", title: "Premier sujet", items: [] };
const second: PageNavigation = { label: "Sections", title: "Second sujet", items: [] };

const pageRendered = vi.fn();

function Page({ navigation }: { navigation: PageNavigation | null }) {
  pageRendered();
  usePageNavigation(navigation);
  return <p>Contenu</p>;
}

function Shell({ children }: { children: React.ReactNode }) {
  const host = usePageNavigationHost();
  return (
    <PageNavigationProvider value={host.publish}>
      <output aria-label="Barre latérale">{host.registrations.at(-1)?.title ?? "aucune"}</output>
      {children}
    </PageNavigationProvider>
  );
}

function Harness() {
  const [pages, setPages] = useState<Array<{ key: string; navigation: PageNavigation | null }>>([{ key: "a", navigation: first }]);
  return (
    <Shell>
      <button onClick={() => setPages([{ key: "a", navigation: first }, { key: "b", navigation: second }])}>Ouvrir B</button>
      <button onClick={() => setPages([{ key: "b", navigation: second }])}>Fermer A</button>
      <button onClick={() => setPages([{ key: "b", navigation: null }])}>Retirer B</button>
      {pages.map(page => <Page key={page.key} navigation={page.navigation} />)}
    </Shell>
  );
}

describe("page navigation registration", () => {
  it("shows the navigation a page registers, and withdraws it when the page leaves", () => {
    render(<Harness />);
    const sidebar = screen.getByRole("status", { name: "Barre latérale" });
    expect(sidebar).toHaveTextContent("Premier sujet");

    act(() => screen.getByRole("button", { name: "Ouvrir B" }).click());
    expect(sidebar).toHaveTextContent("Second sujet");
    // A page leaving withdraws only its own navigation, not the one the next page already registered.
    act(() => screen.getByRole("button", { name: "Fermer A" }).click());
    expect(sidebar).toHaveTextContent("Second sujet");
    act(() => screen.getByRole("button", { name: "Retirer B" }).click());
    expect(sidebar).toHaveTextContent("aucune");
  });

  it("never re-renders the page when the shell takes its navigation", () => {
    pageRendered.mockClear();
    function Static() {
      return <Shell><Page navigation={first} /></Shell>;
    }
    render(<Static />);
    expect(screen.getByRole("status", { name: "Barre latérale" })).toHaveTextContent("Premier sujet");
    // Rendered once; the shell's update after the registration does not reach the page.
    expect(pageRendered).toHaveBeenCalledTimes(1);
  });
});
