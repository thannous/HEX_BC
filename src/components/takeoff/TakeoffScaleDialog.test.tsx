import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TakeoffScaleDialog } from "@/components/takeoff/TakeoffScaleDialog";
import type { PreparationSourceOption } from "@/components/takeoff/TakeoffPreparationFields";
import type { CheckedSheetScale } from "@/lib/takeoff/sheet-scale-retained";
import type { PrintedViews } from "@/lib/takeoff/printed-scale-views";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

// One metre drawn at 1/100 is 10 mm on the sheet.
const SPAN = 10 / MM_PER_POINT;
const SHA = "c".repeat(64);
const PLAN_ID = "44444444-4444-4444-8444-444444444444";
type PickerProps = {
  onInspect: (reading: { hash: string; pageCount: number; candidates: number[]; multiple: boolean; denominator: null }) => void;
  onMeasure?: (span: number | null, points?: { x: number; y: number }[]) => void;
  onReading?: (reading: PrintedViews | "pending" | null) => void;
  onUse: (line: { points: [{ x: number; y: number }, { x: number; y: number }]; source_sha256: string }) => void;
};
vi.mock("@/components/takeoff/TakeoffCalibrationReferencePicker", () => ({
  TakeoffCalibrationReferencePicker: ({ onMeasure, onUse, onReading, onInspect }: PickerProps) => (<>
    <button type="button" onClick={() => onInspect({ hash: SHA, pageCount: 2, candidates: [], multiple: false, denominator: null })}>Charger la feuille</button>
    <button type="button" onClick={() => onReading?.("pending")}>Démarrer la lecture</button>
    <button type="button" onClick={() => onMeasure?.(SPAN, [{ x: 200, y: 0 }, { x: 200 + SPAN, y: 0 }])}>Pointer le plan</button>
    <button type="button" onClick={() => onMeasure?.(null, [])}>Effacer le pointage</button>
    <button type="button" onClick={() => onReading?.({ views: [] })}>Lire une zone inconnue</button>
    <button type="button" onClick={() => onReading?.({ views: [
      { title: "Détail A", ratio: 50, bounds: { x0: -20, y0: -10, x1: 100, y1: 100 }, mention: null, issue: null },
    ] })}>Lire le détail</button>
    <button type="button" onClick={() => { onMeasure?.(SPAN, [{ x: 0, y: 0 }, { x: SPAN, y: 0 }]); onUse({ points: [{ x: 0, y: 0 }, { x: SPAN, y: 0 }], source_sha256: SHA }); }}>
      Pointer la cote d’essai
    </button>
  </>),
}));

afterEach(() => cleanup());

const PLAN = {
  document_id: PLAN_ID, document_name: "Plan plomberie R+1.pdf", kind: "plan", pages: [1, 2], page_count: 2, content_hash: SHA,
} as PreparationSourceOption;

function Preparation({ onRetain }: { onRetain: (sheet: CheckedSheetScale) => void }) {
  const [open, setOpen] = useState(true);
  return open ? <TakeoffScaleDialog projectId="p" source={PLAN} onRetain={onRetain}
    target={{ documentId: PLAN_ID, name: PLAN.document_name, page: 2, requireSinglePagePdf: false }}
    onInspect={vi.fn()} onRemoveZones={vi.fn()} onRetainZones={vi.fn()} close={() => setOpen(false)} /> : null;
}

async function openCheck(onRetain = vi.fn()) {
  const user = userEvent.setup();
  render(<Preparation onRetain={onRetain} />);
  const dialog = within(await screen.findByRole("dialog", { name: "Vérifier l’échelle du plan" }));
  await user.click(dialog.getByText("Charger la feuille"));
  await user.click(dialog.getByRole("button", { name: "Cote connue" }));
  const point = async (length: string) => {
    await user.click(dialog.getByRole("button", { name: "Pointer la cote d’essai" }));
    await user.type(dialog.getByRole("textbox", { name: "Longueur réelle de la référence" }), length);
  };
  const declare = (ratio: string) => user.type(dialog.getByRole("textbox", { name: "Échelle indiquée sur le plan (facultatif)" }), ratio);
  return { user, dialog, point, declare, onRetain };
}

describe("TakeoffScaleDialog", () => {
  it("annonce le remplacement de la cote et permet de retirer un repérage depuis l’aperçu", async () => {
    const user = userEvent.setup(), onRemoveZones = vi.fn(), close = vi.fn();
    const props = { projectId: "p", onRetain: vi.fn(), onInspect: vi.fn(), onRetainZones: vi.fn(), onRemoveZones, close,
      target: { documentId: PLAN_ID, name: PLAN.document_name, page: 2, requireSinglePagePdf: false } };
    const { rerender } = render(<TakeoffScaleDialog {...props} source={PLAN} calibration={{
      documentId: PLAN_ID, page: 2, referenceLength: 1, referenceUnit: "m",
      referenceLine: { source_sha256: SHA, points: [{ x: 0, y: 0 }, { x: SPAN, y: 0 }] },
    }} />);
    await user.click(await screen.findByRole("button", { name: "Plusieurs échelles" }));
    expect(await screen.findByText(/vous remplacez l’échelle de cette page/)).toBeVisible();
    rerender(<TakeoffScaleDialog {...props} source={{ ...PLAN, view_scales: { sha256: SHA, sheets: [
      { page: 2, width: 200, height: 100, reading: "combined", zones: [
        { bounds: { x0: 0, y0: 0, x1: 200, y1: 100 }, ratio: 25, include: false },
      ] },
    ] } }} />);
    await user.click(screen.getByText("Retirer les vues de cette page"));
    expect(onRemoveZones).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Retirer les vues" }));
    expect(onRemoveZones).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("requires the opened copy and an unambiguous denominator, then keeps the manual ratio", async () => {
    const user = userEvent.setup(), onRetain = vi.fn();
    render(<Preparation onRetain={onRetain} />);
    const dialog = within(await screen.findByRole("dialog"));
    const field = dialog.getByRole("textbox", { name: "Échelle du cartouche" });
    const keep = dialog.getByRole("button", { name: "Retenir cette échelle" });
    await user.type(field, "1/100");
    expect(keep).toBeDisabled();
    await user.click(dialog.getByText("Charger la feuille"));
    expect(keep).toBeEnabled();
    for (const invalid of ["2/100", "100,125", "0"]) {
      await user.clear(field);
      await user.type(field, invalid);
      expect(keep).toBeDisabled();
    }
    await user.clear(field);
    await user.type(field, "1:100,1250");
    await user.click(keep);
    expect(onRetain).toHaveBeenCalledWith({ documentId: PLAN_ID, page: 2, denominator: 100.125, sha256: SHA });
  });

  it("retains for the sheet the ratio the pointed cote agrees with", async () => {
    const { user, dialog, point, declare, onRetain } = await openCheck();
    await declare("100");
    await point("1");

    expect(dialog.getByText(/Elle correspond à l’échelle saisie/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Retenir cette échelle" }));

    expect(onRetain).toHaveBeenCalledTimes(1);
    expect(onRetain).toHaveBeenCalledWith({ documentId: PLAN_ID, page: 2, denominator: 100, sha256: SHA });
    expect(screen.queryByRole("dialog", { name: "Vérifier l’échelle du plan" })).not.toBeInTheDocument();
  });

  it("does not retain a ratio the cote contradicts", async () => {
    const { dialog, point, declare, onRetain } = await openCheck();
    await declare("50");
    await point("1");

    expect(dialog.getByText(/Elle diffère de l’échelle saisie/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Retenir cette échelle" })).toBeDisabled();
    expect(onRetain).not.toHaveBeenCalled();
  });

  it("asks for the ratio printed on the plan before retaining: the pointing checks it, it does not replace it", async () => {
    const { dialog, point, onRetain } = await openCheck();
    await point("1");

    expect(dialog.getByText(/Saisissez l’échelle indiquée sur le plan pour la retenir pour cette feuille/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Retenir cette échelle" })).toBeDisabled();
    expect(onRetain).not.toHaveBeenCalled();
  });

  it("leaves the preparation as it is when the check is closed without retaining", async () => {
    const { user, dialog, point, declare, onRetain } = await openCheck();
    await declare("100");
    await point("1");
    await user.click(dialog.getByRole("button", { name: "Retour à la préparation" }));

    expect(onRetain).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

it("keeps the measured cote ahead of a late printed suggestion, with no automatic sheet confirmation", async () => {
  const { user, dialog, point, onRetain } = await openCheck();
  await point("1");
  await user.click(dialog.getByRole("button", { name: "Démarrer la lecture" }));
  await user.click(dialog.getByRole("button", { name: "Lire le détail" }));
  expect(dialog.getByText("1 m à 1/100")).toBeVisible();
  expect(dialog.queryByText(/Longueur estimée/)).toBeNull();
  expect(dialog.queryByRole("button", { name: /Retenir cette échelle/ })).toBeNull();
  expect(onRetain).not.toHaveBeenCalled();
});

it("limits a printed suggestion to the preview and lets the user correct it", async () => {
  const { user, dialog, declare, onRetain } = await openCheck();
  await user.click(dialog.getByRole("button", { name: "Pointer la cote d’essai" }));
  await user.click(dialog.getByRole("button", { name: "Lire le détail" }));
  expect(dialog.getByText("0,5 m à 1/50")).toBeVisible();
  const summary = dialog.getByRole("status", { name: "Mesure de la vue" });
  expect(summary).toHaveTextContent("Détail A");
  expect(summary).toHaveTextContent("Longueur estimée. Vérifiez-la sur une cote connue.");
  expect(dialog.queryByRole("button", { name: /Retenir cette échelle/ })).toBeNull();
  await declare("100");
  expect(dialog.getByText("1 m à 1/100")).toBeVisible();
  expect(onRetain).not.toHaveBeenCalled();
});

it("does not apply an earlier typed scale when the reading cannot identify the pointed view", async () => {
  const { user, dialog, declare, onRetain } = await openCheck();
  await declare("100");
  await user.click(dialog.getByRole("button", { name: "Pointer la cote d’essai" }));
  await user.click(dialog.getByRole("button", { name: "Lire une zone inconnue" }));
  expect(dialog.queryByText(/m à 1\//)).toBeNull();
  expect(dialog.getByRole("status", { name: "Mesure de la vue" })).toHaveTextContent("Pointez les deux extrémités dans un même cadre.");
  expect(dialog.queryByRole("button", { name: /Retenir cette échelle/ })).toBeNull();
  expect(onRetain).not.toHaveBeenCalled();
});

it("never lends a typed ratio to a detail pointed while OCR is still reading the plan", async () => {
  const { user, dialog, declare } = await openCheck();
  const click = (name: string) => user.click(dialog.getByRole("button", { name }));
  await declare("100");
  await user.type(dialog.getByRole("textbox", { name: "Longueur réelle de la référence" }), "2");
  await click("Démarrer la lecture");
  await user.click(dialog.getByText("Contrôler sur une cote"));
  const field = () => dialog.getByRole("textbox", { name: "Échelle indiquée sur le plan (facultatif)" });
  expect(field()).toHaveValue("");
  expect(field()).toBeDisabled();
  const length = dialog.getByRole("textbox", { name: "Longueur réelle de la référence" });
  expect(length).toHaveValue("");
  expect(length).toBeDisabled();
  await click("Pointer le plan");
  expect(field()).toBeEnabled();
  await declare("100");
  await click("Effacer le pointage");
  await click("Pointer la cote d’essai");
  await click("Lire le détail");
  expect(field()).toHaveValue("");
  expect(dialog.getByText("0,5 m à 1/50")).toBeVisible();
});
