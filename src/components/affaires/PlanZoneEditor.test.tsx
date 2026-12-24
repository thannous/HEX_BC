import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { savePlanZones } from "@/app/dashboard/affaires/_actions/plan-zones";
import PlanZoneEditor, { type PlanScaleSource } from "./PlanZoneEditor";

vi.mock("@/lib/takeoff/read-sheet-zones", () => ({
  planFingerprint: async () => "a".repeat(64),
  readSheetZones: async () => [{ bounds: { x0: 0, x1: 900, y0: 0, y1: 450 }, ratio: 50, include: false }],
}));
vi.mock("@/app/dashboard/affaires/_actions/plan-zones", () => ({ savePlanZones: vi.fn(async () => ({ ok: true })) }));

function Sheet({ source }: { source?: Partial<PlanScaleSource> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  return <>
    <div><canvas ref={canvas} /></div>
    <PlanZoneEditor canvas={canvas} pdf={{ numPages: 1 } as never}
      page={{ pageNumber: 1, getViewport: () => ({ width: 900, height: 450 }) } as never}
      source={{ projectId: "project", documentId: "plan", name: "RDC.pdf", editable: true,
        updatedAt: "2026-12-01T10:00:00Z", drafts: new Map(), onSummary: vi.fn(), ...source }} />
  </>;
}

it("retient le repérage en une action sans certifier de cote ni modifier le dossier", async () => {
  vi.clearAllMocks();
  const user = userEvent.setup();
  const onRetain = vi.fn();
  render(<Sheet source={{ onRetain, view: { kind: "implantation" } }} />);
  const accept = await screen.findByRole("button", { name: "Valider le repérage" });
  expect(screen.queryByText(/0 incluse|vérifiez une cote/i)).toBeNull();
  await user.click(accept);
  await waitFor(() => expect(onRetain).toHaveBeenCalledWith("a".repeat(64), {
    page: 1, width: 900, height: 450, reading: "combined",
    zones: [{ bounds: { x0: 0, x1: 900, y0: 0, y1: 450 }, ratio: 50, include: false }],
  }));
  expect(savePlanZones).not.toHaveBeenCalled();
});

it("réserve la vérification à la mesure indépendante et permet de revenir au repérage", async () => {
  const user = userEvent.setup();
  const onRetain = vi.fn();
  render(<Sheet source={{ onRetain, view: { kind: "mixte" } }} />);
  await user.click(await screen.findByRole("button", { name: "Mesurer par cadre" }));
  expect(screen.getByRole("checkbox")).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Retenir les vues" }));
  expect(onRetain).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Annuler" }));
  expect(screen.getByRole("button", { name: "Valider le repérage" })).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("préserve les exclusions du dossier à la réouverture depuis la préparation", async () => {
  const saved = { page: 1, width: 900, height: 450, zones: [
    { bounds: { x0: 0, x1: 900, y0: 0, y1: 450 }, ratio: 50, include: false },
  ] };
  render(<Sheet source={{ onRetain: vi.fn(), view: { kind: "mixte", scaleSheets: { sha256: "a".repeat(64), sheets: [saved] } } }} />);
  expect(await screen.findByText("Feuille hors métré automatique.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Valider le repérage" })).toBeNull();
});

it("requires a second explicit decision before excluding the only frame", async () => {
  vi.clearAllMocks();
  const user = userEvent.setup();
  render(<Sheet />);
  expect(await screen.findByText("Pour inclure une zone, vérifiez une cote puis cochez son inclusion.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Enregistrer les cadres" }));
  expect(savePlanZones).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Revoir les zones" }));
  expect(screen.getByRole("checkbox")).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Enregistrer les cadres" }));
  await user.click(screen.getByRole("button", { name: "Enregistrer et exclure la feuille" }));
  expect(savePlanZones).toHaveBeenCalledOnce();
  expect(await screen.findByText("Feuille hors métré automatique.")).toBeVisible();
});

it("lets the reviewer enter the length before reporting errors and records only explicit inclusion", async () => {
  vi.clearAllMocks();
  const user = userEvent.setup();
  const { container } = render(<Sheet />);
  await user.click(await screen.findByRole("button", { name: "Contrôler la zone 1" }));
  const layer = container.querySelector(".plan-zone-layer")!;
  vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 450));
  await user.click(screen.getByRole("button", { name: "Pointer une cote" }));
  for (const clientX of [10, 463.43]) fireEvent.click(layer, { clientX, clientY: 100 });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(screen.getByLabelText("Cote réelle en mètres"), { target: { value: "8" } });
  expect(screen.getByText(/8,00 m · Écart 2 mm/)).toBeVisible();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Enregistrer les cadres" }));
  await waitFor(() => expect(savePlanZones).toHaveBeenCalledWith(expect.objectContaining({
    sheet: expect.objectContaining({ zones: [expect.objectContaining({ include: true })] }),
  })));
});
