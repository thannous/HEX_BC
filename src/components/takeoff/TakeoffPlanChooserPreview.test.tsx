import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { TakeoffPlanChooserPreview, type PreviewScope } from "./TakeoffPlanChooserPreview";

const pdf = vi.hoisted(() => ({ contentHash: vi.fn(), size: { width: 800, height: 400 } }));
vi.mock("./review/usePdfPage", () => ({ usePdfPage: () => ({ ...pdf, pageCount: 3, painted: true }) }));

const hash = "a".repeat(64);
const scope: PreviewScope = { documentId: "plan", areas: [
  { id: "zone", document_id: "plan", source_sha256: hash, page: 2, mode: "include", label: "Atelier",
    outline: [{ x: .4, y: .2 }, { x: .8, y: .2 }, { x: .7, y: .6 }] },
  { id: "hors-lot", document_id: "plan", source_sha256: hash, page: 3, mode: "exclude", label: "Cour",
    outline: [{ x: .1, y: .1 }, { x: .2, y: .1 }, { x: .2, y: .3 }] },
] };
function preview() {
  return render(<TakeoffPlanChooserPreview name="Atelier.pdf" href="/atelier.pdf" firstPage={2} scope={scope} />);
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("ne substitue pas la première page à la page d’origine manquante d’un ouvrage", () => {
  render(<TakeoffPlanChooserPreview name="Atelier.pdf" href="/atelier.pdf" firstPage={4} fixedPage />);
  expect(screen.getByRole("status")).toHaveTextContent("Page 4 indisponible");
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("button", { name: /Page précédente/ })).toBeNull();
});

it("garde le tracé sur le plan complet et affiche uniquement les contours de la page choisie", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  pdf.contentHash.mockResolvedValue(hash);
  const user = userEvent.setup();
  preview();
  const outline = await screen.findByRole("img", { name: "Tracés de la page 2 · Atelier" });
  await user.click(screen.getByRole("button", { name: "Plan complet" }));
  expect(outline).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Cour · p. 3 · À exclure" }));
  expect(await screen.findByRole("img", { name: "Tracés de la page 3 · Cour" })).toBeInTheDocument();
  expect(screen.queryByRole("img", { name: /Tracés de la page 2/ })).toBeNull();
});

it("ne reporte jamais un contour sur une version différente du PDF", async () => {
  pdf.contentHash.mockResolvedValue("b".repeat(64));
  const { container } = preview();
  expect(await within(container).findByRole("alert")).toHaveTextContent("Le PDF a changé");
  expect(screen.queryByRole("img", { name: /Tracés de la page/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Atelier · p/ })).toBeNull();
});
