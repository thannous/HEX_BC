import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { savePlanZones } from "@/app/dashboard/affaires/_actions/plan-zones";
import PlanZoneEditor from "./PlanZoneEditor";

vi.mock("@/lib/takeoff/read-sheet-zones", () => ({
  planFingerprint: async () => "a".repeat(64),
  readSheetZones: async () => [{ bounds: { x0: 0, x1: 900, y0: 0, y1: 450 }, ratio: 50, include: false }],
}));
vi.mock("@/app/dashboard/affaires/_actions/plan-zones", () => ({ savePlanZones: vi.fn(async () => ({ ok: true })) }));

function Sheet() {
  const canvas = useRef<HTMLCanvasElement>(null);
  return <>
    <div><canvas ref={canvas} /></div>
    <PlanZoneEditor canvas={canvas} pdf={{ numPages: 1 } as never}
      page={{ pageNumber: 1, getViewport: () => ({ width: 900, height: 450 }) } as never}
      source={{ projectId: "project", documentId: "plan", name: "RDC.pdf", editable: true,
        updatedAt: "2026-12-01T10:00:00Z", drafts: new Map(), onSummary: vi.fn() }} />
  </>;
}

it("requires a second explicit decision before excluding the only frame", async () => {
  vi.clearAllMocks();
  const user = userEvent.setup();
  render(<Sheet />);
  expect(await screen.findByText("0 incluse au métré")).toBeVisible();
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
