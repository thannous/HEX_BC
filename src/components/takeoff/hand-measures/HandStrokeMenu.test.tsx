import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

// The look of the poste's tracés, one per gesture (the owner's request, 2026-12-10: « choisir l'épaisseur de trait et
// sa couleur », for « Tracer » and « Suivre un trait du plan », a right-click on the tool as a drawing application's
// pen): opened by a right-click on the gesture's tool, kept for the member on this device, never sent to the server.

import { at, double, mount, page, setUpHandMeasuresTests, trace } from "./HandMeasures.test-utils";

setUpHandMeasuresTests();
afterEach(() => window.localStorage.clear());

const toolbar = () => within(screen.getByRole("toolbar", { name: "Outils du plan" }));
/** The coloured line of each tracé drawn on the plan (its halo is the paper's colour), by colour. */
const linesIn = (colour: string) => [...document.querySelectorAll(`[data-plan-traces] svg polyline[stroke="${colour}"]`)];

function twoTraces() {
  // One laid by hand (« Tracer »), one taken on the plan's drawing (« Suivre un trait du plan »).
  return double({ pages: [page({ traces: [
    trace(1, [at(100, 100), at(300, 100)]),
    trace(2, [at(100, 300), at(300, 300)], { origin: "drawing" }),
  ] })] });
}

describe("the look of the tracés a gesture lays", () => {
  it("opens on a right-click on « Tracer » without turning the tool on, and recolours only the tracés laid by hand", async () => {
    const { client, state } = twoTraces();
    mount(client);
    const tool = await toolbar().findByRole("button", { name: "Tracer une longueur" });
    await waitFor(() => expect(linesIn("var(--trace-measure)")).toHaveLength(2));

    fireEvent.contextMenu(tool, { button: 2 });
    const menu = screen.getByRole("menu", { name: "Trait de « Tracer une longueur »" });
    expect(tool).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Orange" }));

    // The menu stays open for the next choice; the hand tracé turns orange, the followed one keeps the blue.
    expect(within(menu).getByRole("menuitemradio", { name: "Orange" })).toHaveAttribute("aria-checked", "true");
    expect(linesIn("var(--trace-measure-orange)")).toHaveLength(1);
    expect(linesIn("var(--trace-measure)")).toHaveLength(1);
    // A display choice: nothing written to the tracés.
    expect(state.commands).toEqual([]);
  });

  it("gives « Suivre un trait du plan » its own weight and pattern, drawn on the tracés it took", async () => {
    mount(twoTraces().client);
    const tool = await toolbar().findByRole("button", { name: "Suivre un trait du plan" });
    await waitFor(() => expect(linesIn("var(--trace-measure)")).toHaveLength(2));
    fireEvent.contextMenu(tool, { button: 2 });
    const menu = screen.getByRole("menu", { name: "Trait de « Suivre un trait du plan »" });
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Épaisse" }));
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Tirets" }));

    const [followed] = linesIn("var(--trace-measure)").filter((line) => line.getAttribute("stroke-width") === "5");
    expect(followed).toHaveAttribute("stroke-dasharray", "10 15");
    // The hand tracé keeps the default: 3 px, solid.
    expect(linesIn("var(--trace-measure)").filter((line) => line.getAttribute("stroke-width") === "3")).toHaveLength(1);
  });

  it("keeps the member's choice after the screen is mounted again, and puts it back to the default on « Rétablir »", async () => {
    const first = mount(twoTraces().client);
    await waitFor(() => expect(linesIn("var(--trace-measure)")).toHaveLength(2));
    fireEvent.contextMenu(await toolbar().findByRole("button", { name: "Tracer une longueur" }), { button: 2 });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Vert" }));
    first.unmount();

    mount(twoTraces().client);
    const tool = await toolbar().findByRole("button", { name: "Tracer une longueur" });
    await waitFor(() => expect(linesIn("var(--trace-measure-green)")).toHaveLength(1));

    fireEvent.contextMenu(tool, { button: 2 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Rétablir le trait par défaut" }));
    expect(linesIn("var(--trace-measure-green)")).toHaveLength(0);
    expect(linesIn("var(--trace-measure)")).toHaveLength(2);
  });

  it("says how to reach the menu in the tool's description, its name unchanged", async () => {
    mount(twoTraces().client);
    const tool = await toolbar().findByRole("button", { name: "Tracer une longueur" });
    expect(tool).toHaveAttribute("aria-description", "Clic droit ou appui long : couleur, épaisseur et type de trait");
  });
});
