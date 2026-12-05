import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import TakeoffDiffView from "@/components/takeoff/TakeoffDiffView";
import { buildTakeoffDiff } from "@/lib/takeoff/diff";
import { takeoffItemRow } from "@/lib/takeoff/metre-m3.test-utils";
import type { TakeoffJobItem } from "@/lib/takeoff/types";

// The independent review of the redrawn comparison of two readings: « Côte à côte » showed only each side's designation
// and quantity, « Vue unifiée » cut every change on one line with the rest in a title, and the match strategy was in a
// title alone. A line that differs only by its source page read « Modification » between two identical pairs of cells,
// on the screen that leads to « Appliquer la sélection ». Written before the fix. Fictional lines.

const base = takeoffItemRow({ id: "11111111-1111-4111-8111-111111111111", source_page: 3 }) as TakeoffJobItem;
const other = takeoffItemRow({ id: "22222222-2222-4222-8222-222222222222", source_page: 4,
  evidence: "Cote relevée sur la coupe A-A, entre l’axe du regard et le nu du voile, reportée sur la vue en plan du niveau" }) as TakeoffJobItem;
const compare = () => ({ base_job_id: "job-a", other_job_id: "job-b",
  ...buildTakeoffDiff({ baseItems: [base], otherItems: [other], threshold: 0.8 }) });

afterEach(() => cleanup());

describe("TakeoffDiffView", () => {
  it("lists every field a modified line changed, before and after, in the unified view", () => {
    render(<TakeoffDiffView compare={compare()} />);
    const row = screen.getByRole("row", { name: /Tube cuivre 22/ });
    expect(within(row).getByText("Modification")).toBeVisible();
    const changes = within(row).getByRole("list", { name: "Champs modifiés" });
    expect(changes).toHaveTextContent("Page source : 3 → 4");
    expect(changes).toHaveTextContent(`Evidence : Cote 12,50 m sur le plan → ${other.evidence}`);
    expect(within(row).getByText("par désignation")).toBeVisible();
  });

  it("shows under each side's designation the fields that changed, with that side's values", () => {
    render(<TakeoffDiffView compare={compare()} />);
    fireEvent.click(screen.getByRole("button", { name: "Côte à côte" }));
    const row = screen.getByRole("row", { name: /Tube cuivre 22/ });
    const [current, compared] = within(row).getAllByRole("definition").reduce<HTMLElement[][]>((sides, value, index) => {
      sides[Math.floor(index / 2)].push(value);
      return sides;
    }, [[], []]);
    const terms = within(row).getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual(["Page source", "Evidence", "Page source", "Evidence"]);
    expect(current.map((value) => value.textContent)).toEqual(["3", "Cote 12,50 m sur le plan"]);
    expect(compared.map((value) => value.textContent)).toEqual(["4", other.evidence]);
  });

  it("keeps nothing that matters in a title alone", () => {
    const { container } = render(<TakeoffDiffView compare={compare()} />);
    expect(container.querySelectorAll("table [title]")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Côte à côte" }));
    expect(container.querySelectorAll("table [title]")).toHaveLength(0);
  });
});
