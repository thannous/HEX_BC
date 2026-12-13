import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Follow-ups of lot 5, written before the fix: the browser's back from an item's detail gave the keyboard to the line
// its address named (`posteFocus`, from an earlier return), not to the line whose « Détail » opened it. Fictional ids.

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }), usePathname: () => "/dashboard/affaires/p/takeoff" }));

import {
  forgetItemDetailOpener,
  ItemDetailOpenerFocus,
  rememberItemDetailOpener,
  takeItemDetailOpener,
} from "@/components/takeoff/item-detail/ItemDetailOpenerFocus";

const PROJECT = "e0000000-0000-4000-8000-000000000001";
const VIEWER = "tenant:member-1";
const NAMED = "b0000000-0000-4000-8000-000000000003";
const OPENER = "b0000000-0000-4000-8000-000000000002";
const TABLE = `posteLimit=25&posteFocus=${NAMED}`;

/** The table's lines as it draws them: each with its « Détail ». */
function drawLines(ids: string[], control: "detail" | "label" = "detail") {
  const table = document.createElement("table");
  for (const id of ids) {
    const row = table.insertRow();
    row.id = `poste-ligne-${id}`;
    const link = document.createElement("a");
    link.href = "#";
    link.setAttribute(`data-poste-${control}-link`, "");
    link.textContent = "Détail";
    row.insertCell().append(link);
  }
  document.body.append(table);
  return (id: string) => document.querySelector<HTMLElement>(`#poste-ligne-${id} [data-poste-${control}-link]`)!;
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `/dashboard/affaires/p/takeoff?${TABLE}#postes`);
  vi.spyOn(window.history, "replaceState");
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("the line a detail was opened from", () => {
  it("gets the keyboard back on the browser's back, over the line the address named, and the address names it", () => {
    // The detail was opened from the opener's line on this very address.
    rememberItemDetailOpener(PROJECT, VIEWER, `poste=${OPENER}&plan=x&lecture=y&${TABLE}`, OPENER);
    const link = drawLines([NAMED, OPENER]);
    // The table gave the keyboard to the line its address named.
    link(NAMED).focus();
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    expect(document.activeElement).toBe(link(OPENER));
    expect(replace).not.toHaveBeenCalled();
    expect(window.location.search).toBe(`?posteLimit=25&posteFocus=${OPENER}`);
    expect(window.location.hash).toBe("#postes");
    expect(takeItemDetailOpener(PROJECT, VIEWER, TABLE)).toBeNull();
  });

  it("waits for the line to be drawn, whichever comes first, the table's focus or the line", async () => {
    rememberItemDetailOpener(PROJECT, VIEWER, TABLE, OPENER);
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />, { reactStrictMode: true });
    expect(window.history.replaceState).not.toHaveBeenCalled();
    let link: (id: string) => HTMLElement = () => document.body;
    await act(async () => {
      link = drawLines([NAMED, OPENER]);
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(link(OPENER));
    // The table's own focus after that does not take it back (it gives the keyboard only when nothing holds it).
    expect(window.history.replaceState).toHaveBeenCalledTimes(1);
  });

  it.each([
    "?posteGap=review&posteSection=Plomberie",
    "?posteLimit=25&posteOffset=25",
    "?posteLimit=25&posteFocus=b0000000-0000-4000-8000-000000000004",
    "/dashboard/affaires/p/estimates",
  ])("leaves the new address and keyboard alone if the line only arrives after navigating to %s", async (address) => {
    rememberItemDetailOpener(PROJECT, VIEWER, TABLE, OPENER);
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    window.history.pushState(null, "", address);
    const latest = window.location.href;
    await act(async () => {
      drawLines([OPENER]);
    });
    expect(window.location.href).toBe(latest);
    expect(document.activeElement).toBe(document.body);
    expect(window.history.replaceState).not.toHaveBeenCalled();
  });

  it("forgets the opener when a different list appears without its line", async () => {
    rememberItemDetailOpener(PROJECT, VIEWER, TABLE, OPENER);
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    const initial = window.location.href;
    await act(async () => {
      window.history.pushState(null, "", "?posteGap=review");
      drawLines([NAMED]);
    });
    await act(async () => {
      window.history.pushState(null, "", initial);
      drawLines([OPENER]);
    });
    expect(document.activeElement).toBe(document.body);
    expect(window.history.replaceState).not.toHaveBeenCalled();
  });

  it("keeps an equivalent filter when its spaces were encoded differently", async () => {
    const query = "posteSection=Eau%20froide&posteSection=Eau%20chaude";
    window.history.replaceState(null, "", `?${query}`);
    rememberItemDetailOpener(PROJECT, VIEWER, query, OPENER, "label");
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    window.history.replaceState(null, "", `?${new URLSearchParams(query)}#liste`);
    const length = window.history.length;
    await act(async () => {
      drawLines([OPENER], "label");
    });
    expect(document.activeElement).toHaveAttribute("data-poste-label-link");
    expect(window.history.length).toBe(length);
    expect(window.location.hash).toBe("#liste");
    const current = new URLSearchParams(window.location.search);
    expect(current.getAll("posteSection")).toEqual(["Eau froide", "Eau chaude"]);
    expect(current.get("posteFocus")).toBe(OPENER);
  });

  it("leaves a focus the member gave elsewhere, and only names the opener", () => {
    rememberItemDetailOpener(PROJECT, VIEWER, TABLE, OPENER);
    drawLines([NAMED, OPENER]);
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    expect(document.activeElement).toBe(field);
    expect(window.location.search).toBe(`?posteLimit=25&posteFocus=${OPENER}`);
  });

  // The independent reading of #496: another member in the same tab consumed the previous member's opener; a third
  // line's « Détail » the member had focused was taken from them.
  it("belongs to the member who opened the detail: another member's table neither takes nor uses it", () => {
    rememberItemDetailOpener(PROJECT, VIEWER, TABLE, OPENER);
    const link = drawLines([NAMED, OPENER]);
    link(NAMED).focus();
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey="tenant:member-2" />);
    expect(document.activeElement).toBe(link(NAMED));
    expect(window.history.replaceState).not.toHaveBeenCalled();
    expect(takeItemDetailOpener(PROJECT, VIEWER, TABLE)).toEqual({ itemId: OPENER, control: "detail" });
  });

  it("leaves the keyboard on another line's « Détail » the member focused, taking it only from the line the address named", () => {
    const third = "b0000000-0000-4000-8000-000000000004";
    rememberItemDetailOpener(PROJECT, VIEWER, TABLE, OPENER);
    const link = drawLines([NAMED, OPENER, third]);
    link(third).focus();
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    expect(document.activeElement).toBe(link(third));
  });

  it("does nothing for another address of the table, nor after « Revenir aux postes », which forgets it", () => {
    rememberItemDetailOpener(PROJECT, VIEWER, "posteLimit=50", OPENER);
    const link = drawLines([NAMED, OPENER]);
    link(NAMED).focus();
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    expect(document.activeElement).toBe(link(NAMED));
    cleanup();
    rememberItemDetailOpener(PROJECT, VIEWER, TABLE, OPENER);
    forgetItemDetailOpener(PROJECT, VIEWER);
    render(<ItemDetailOpenerFocus projectId={PROJECT} viewerKey={VIEWER} />);
    expect(document.activeElement).toBe(link(NAMED));
    expect(window.history.replaceState).not.toHaveBeenCalled();
  });
});
