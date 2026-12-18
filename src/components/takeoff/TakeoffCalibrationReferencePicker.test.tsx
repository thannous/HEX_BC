import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { TakeoffCalibrationReferencePicker } from "./TakeoffCalibrationReferencePicker";

const pdf = vi.hoisted(() => ({
  painted: false, currentFailure: null as string | null, size: { width: 1200, height: 600 },
}));

vi.mock("./review/usePdfPage", () => ({ usePdfPage: () => pdf }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({
  getTakeoffPreparationSourcePreviewAction: vi.fn(),
}));
vi.mock("@/components/affaires/PlanZoneEditor", () => ({ default: () => null }));

const props = { projectId: "test", documentId: "plan", page: 1, fillHeight: true, onUse: vi.fn(), onClose: vi.fn() };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  pdf.painted = false;
  pdf.currentFailure = null;
});

it("annonce uniquement la première ouverture et conserve la page pendant le rendu d’un zoom", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  const preview = () => <TakeoffCalibrationReferencePicker {...props} previewOnly />;
  const dialog = render(preview());
  const frame = screen.getByRole("region", { name: "Vue du plan de calibration" });
  expect(frame.contains(screen.getByText("Ouverture du plan…"))).toBe(true);
  pdf.painted = true;
  dialog.rerender(preview());
  const sheet = frame.querySelector("canvas");
  expect(sheet).not.toBeNull();
  expect(screen.queryByText("Ouverture du plan…")).toBeNull();

  // The renderer still shows the previous bitmap while sharpening the new zoom.
  pdf.painted = false;
  dialog.rerender(preview());
  expect(screen.queryByText("Ouverture du plan…")).toBeNull();
  expect(screen.getByRole("region", { name: "Vue du plan de calibration" }).querySelector("canvas")).toBe(sheet);

  pdf.currentFailure = "render_failed";
  dialog.rerender(preview());
  expect(screen.getByText("Cette page du PDF ne peut pas être affichée.")).toBeTruthy();
});

it("conserve l’aide au pointage mais suspend la saisie pendant le rendu", () => {
  pdf.painted = true;
  const picker = () => <TakeoffCalibrationReferencePicker {...props} />;
  const dialog = render(picker());
  const help = screen.getByText("Aide au pointage");
  const target = screen.getByRole("button", { name: "Plan de calibration, page 1" });
  pdf.painted = false;
  dialog.rerender(picker());
  expect(screen.getByText("Aide au pointage")).toBe(help);
  expect(screen.getByText("Pointez le début de la première cote.")).toBeTruthy();
  expect(target.hasAttribute("disabled")).toBe(true);
  pdf.painted = true;
  dialog.rerender(picker());
  expect(target.hasAttribute("disabled")).toBe(false);
  expect(props.onUse).not.toHaveBeenCalled();
});
