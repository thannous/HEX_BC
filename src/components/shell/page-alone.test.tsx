import { act, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { PageAloneProvider, usePageAlone, usePageAloneHost } from "./page-alone";

/** The shell, reduced to a part that steps aside while the page asks for the whole screen. */
function Shell({ children }: Readonly<{ children: ReactNode }>) {
  const host = usePageAloneHost();
  return (
    <>
      <nav aria-label="Espaces" hidden={host.alone} />
      <main><PageAloneProvider value={host.channel}>{children}</PageAloneProvider></main>
    </>
  );
}

function Page({ onRender }: Readonly<{ onRender?: () => void }>) {
  onRender?.();
  return <Tool />;
}

function Tool({ initial = false }: Readonly<{ initial?: boolean }>) {
  const [alone, setAlone] = useState(initial);
  usePageAlone(alone);
  return <button type="button" aria-pressed={alone} onClick={() => setAlone((current) => !current)}>Plan seul</button>;
}

const spaces = () => screen.queryByRole("navigation", { name: "Espaces" });

describe("a page asking the shell for the whole screen", () => {
  it("is not asked at first: the server's render and the first client render agree", () => {
    render(<Shell><Tool /></Shell>);
    expect(spaces()).toBeInTheDocument();
  });

  it("makes the shell step aside and come back, without rendering the page's own tree again", () => {
    const pageRenders = vi.fn();
    render(<Shell><Page onRender={pageRenders} /></Shell>);
    const before = pageRenders.mock.calls.length;

    act(() => screen.getByRole("button", { name: "Plan seul" }).click());
    expect(spaces()).not.toBeInTheDocument();
    act(() => screen.getByRole("button", { name: "Plan seul" }).click());
    expect(spaces()).toBeInTheDocument();
    expect(pageRenders).toHaveBeenCalledTimes(before);
  });

  it("gives the screen back when the page leaves while it asks", () => {
    const { rerender } = render(<Shell><Tool initial /></Shell>);
    expect(spaces()).not.toBeInTheDocument();
    rerender(<Shell><p>Liste des affaires</p></Shell>);
    expect(spaces()).toBeInTheDocument();
  });

  it("keeps the shell aside while any mounted page still asks", () => {
    const { rerender } = render(<Shell><Tool initial /><Tool key="second" initial /></Shell>);
    rerender(<Shell><Tool initial /></Shell>);
    expect(spaces()).not.toBeInTheDocument();
  });

  it("does nothing outside a shell", () => {
    render(<Tool initial />);
    expect(screen.getByRole("button", { name: "Plan seul" })).toHaveAttribute("aria-pressed", "true");
  });
});
