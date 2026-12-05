import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceToolbar, WorkspaceToolbarSelect, WorkspaceToolButton } from "@/components/workspace";

// The toolbar's reading that chooses among options: the page shown between its arrows, as the member meets it. Ways it
// fails, written before the piece: a second tab stop in the toolbar; Left or Right on it changes the page instead of
// moving along the toolbar; a choice only the eye can read (no name, no value); the reading lost once a page is chosen.

const PAGES = [
  { value: "p1", label: "Plan fictif RDC.pdf · page 1" },
  { value: "p2", label: "Plan fictif RDC.pdf · page 4" },
  { value: "p3", label: "Plan fictif R+1.pdf · page 2" },
];

function Pages({ onChoose = () => undefined }: { onChoose?: (value: string) => void }) {
  const [value, setValue] = useState("p1");
  const index = PAGES.findIndex((page) => page.value === value);
  return (
    <WorkspaceToolbar label="Outils du plan">
      <WorkspaceToolButton label="Page précédente" icon={<Minus aria-hidden />} onClick={() => undefined} />
      <WorkspaceToolbarSelect label="Page lue" value={value} options={PAGES}
        onValueChange={(next) => { onChoose(next); setValue(next); }}>
        {`${PAGES[index].label.split(" · ")[1]} · ${index + 1} / ${PAGES.length} pages lues`}
      </WorkspaceToolbarSelect>
      <WorkspaceToolButton label="Page suivante" icon={<Plus aria-hidden />} onClick={() => undefined} />
    </WorkspaceToolbar>
  );
}

afterEach(cleanup);

describe("WorkspaceToolbarSelect", () => {
  it("is named, says its value and the reading, and lists every option", () => {
    render(<Pages />);
    const select = screen.getByRole("combobox", { name: "Page lue" });
    expect(select).toHaveValue("p1");
    expect(select).toHaveAccessibleDescription("page 1 · 1 / 3 pages lues");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(PAGES.map((page) => page.label));
    expect(screen.getByRole("toolbar")).toHaveTextContent("page 1 · 1 / 3 pages lues");
  });

  it("chooses an option, and reads the one chosen", () => {
    const choose = vi.fn();
    render(<Pages onChoose={choose} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Page lue" }), { target: { value: "p3" } });
    expect(choose).toHaveBeenCalledWith("p3");
    expect(screen.getByRole("combobox", { name: "Page lue" })).toHaveValue("p3");
    expect(screen.getByRole("combobox", { name: "Page lue" })).toHaveAccessibleDescription("page 2 · 3 / 3 pages lues");
  });

  it("is one stop of the toolbar's tab order, and leaves Left and Right to the toolbar", () => {
    render(<Pages />);
    const select = screen.getByRole("combobox", { name: "Page lue" });
    const previous = screen.getByRole("button", { name: "Page précédente" });
    const next = screen.getByRole("button", { name: "Page suivante" });
    // One tab stop: the first tool's.
    expect([previous, select, next].map((element) => element.tabIndex)).toEqual([0, -1, -1]);

    previous.focus();
    fireEvent.keyDown(previous, { key: "ArrowRight" });
    expect(select).toHaveFocus();
    expect([previous, select, next].map((element) => element.tabIndex)).toEqual([-1, 0, -1]);
    const right = fireEvent.keyDown(select, { key: "ArrowRight" });
    expect(next).toHaveFocus();
    // The arrow moved along the toolbar; the select's own default (another option, on some platforms) is prevented.
    expect(right).toBe(false);
    expect(select).toHaveValue("p1");
    fireEvent.keyDown(next, { key: "ArrowLeft" });
    fireEvent.keyDown(select, { key: "ArrowLeft" });
    expect(previous).toHaveFocus();
  });
});
