import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useHeaderHiddenOnScroll } from "./useHeaderHiddenOnScroll";

/** The shell, reduced to its header and what the scroll decides for it. */
function Shell({ page = "/dashboard/affaires", menuOpen = false, panelOpen = false }: Readonly<{ page?: string; menuOpen?: boolean; panelOpen?: boolean }>) {
  const shell = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  useHeaderHiddenOnScroll(shell, header, page);
  return (
    <div ref={shell} data-testid="shell">
      <header ref={header}>
        <button type="button">Recherche rapide</button>
        <button type="button" aria-expanded={panelOpen} aria-controls="pages">Masquer les pages</button>
        <button type="button" aria-haspopup="dialog" aria-expanded={menuOpen}>Compte</button>
      </header>
      <button type="button">Dans la page</button>
    </div>
  );
}

function scrollTo(y: number) {
  act(() => {
    Object.defineProperty(window, "scrollY", { configurable: true, value: y });
    window.dispatchEvent(new Event("scroll"));
  });
}

const shell = () => screen.getByTestId("shell");
/** The header's height, as the hook reads it: every distance below is counted in headers. */
const bar = () => screen.getByRole("banner").offsetHeight;

beforeEach(() => {
  // jsdom lays nothing out: the header gets a height, whatever it is.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
});
afterEach(() => vi.restoreAllMocks());

describe("the header while the page scrolls", () => {
  it("leaves when the page scrolls down, and comes back when it scrolls up", () => {
    render(<Shell />);
    expect(shell()).not.toHaveAttribute("data-header");

    scrollTo(bar() * 10);
    expect(shell()).toHaveAttribute("data-header", "hidden");

    scrollTo(bar() * 8);
    expect(shell()).not.toHaveAttribute("data-header");
  });

  it("stays through a scroll that trembles: a move shorter than half its height is not a decision", () => {
    render(<Shell />);
    scrollTo(bar() * 10);
    scrollTo(bar() * 10 - bar() / 4);
    expect(shell()).toHaveAttribute("data-header", "hidden");

    scrollTo(bar() * 8);
    scrollTo(bar() * 8 + bar() / 4);
    expect(shell()).not.toHaveAttribute("data-header");
  });

  it("is there at the top of the page, where its own place is on screen", () => {
    render(<Shell />);
    scrollTo(bar() / 2);
    scrollTo(bar());
    expect(shell()).not.toHaveAttribute("data-header");

    scrollTo(bar() * 10);
    scrollTo(bar() * 10 - bar() / 4);
    scrollTo(bar() / 2);
    expect(shell()).not.toHaveAttribute("data-header");
  });

  it("comes back when the keyboard reaches it, and stays while the focus is inside", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    scrollTo(bar() * 10);
    expect(shell()).toHaveAttribute("data-header", "hidden");

    await user.tab();
    expect(screen.getByRole("button", { name: "Recherche rapide" })).toHaveFocus();
    expect(shell()).not.toHaveAttribute("data-header");

    scrollTo(bar() * 20);
    expect(shell()).not.toHaveAttribute("data-header");
  });

  it("stays while one of its menus is open", () => {
    const { rerender } = render(<Shell menuOpen />);
    scrollTo(bar() * 10);
    expect(shell()).not.toHaveAttribute("data-header");

    rerender(<Shell />);
    scrollTo(bar() * 20);
    expect(shell()).toHaveAttribute("data-header", "hidden");
  });

  it("leaves though a panel beside the page is open: its button is no menu", () => {
    render(<Shell panelOpen />);
    scrollTo(bar() * 10);
    expect(shell()).toHaveAttribute("data-header", "hidden");
  });

  it("is there on a new page, whatever the scroll did on the one before", () => {
    const { rerender } = render(<Shell />);
    scrollTo(bar() * 10);
    expect(shell()).toHaveAttribute("data-header", "hidden");

    rerender(<Shell page="/dashboard/products" />);
    expect(shell()).not.toHaveAttribute("data-header");

    // Back on the first page, at its top, with no scroll to say so.
    rerender(<Shell />);
    expect(shell()).not.toHaveAttribute("data-header");
  });

  it("does not render the shell again when it leaves or comes back", () => {
    const onRender = vi.fn();
    function Counted() {
      onRender();
      return <Shell />;
    }
    render(<Counted />);
    const renders = onRender.mock.calls.length;

    scrollTo(bar() * 10);
    expect(shell()).toHaveAttribute("data-header", "hidden");
    scrollTo(bar() * 8);
    expect(shell()).not.toHaveAttribute("data-header");
    expect(onRender).toHaveBeenCalledTimes(renders);
  });
});
