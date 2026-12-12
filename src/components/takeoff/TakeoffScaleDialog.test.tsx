import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TakeoffScalePreview } from "@/components/takeoff/TakeoffScaleDialog";
import type { PreparationSourceOption } from "@/components/takeoff/TakeoffPreparationFields";
import { withConfirmedSheetScale, type CheckedSheetScale } from "@/lib/takeoff/sheet-scale-retained";
import type { PrintedViews } from "@/lib/takeoff/printed-scale-views";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

// « Vérifier l’échelle sur une page » of the preparation: a cote pointed on a sheet checks the ratio its title block
// prints, and the checked ratio is retained for that sheet instead of being typed again in « Échelles des feuilles ».

// One metre drawn at 1/100 is 10 mm on the sheet.
const SPAN = 10 / MM_PER_POINT;
const SHA = "c".repeat(64);
const PLAN_ID = "44444444-4444-4444-8444-444444444444";
type PickerProps = {
  onMeasure?: (span: number | null, points?: { x: number; y: number }[]) => void;
  onReading?: (reading: PrintedViews | "pending" | null) => void;
  onUse: (line: { points: [{ x: number; y: number }, { x: number; y: number }]; source_sha256: string }) => void;
};
vi.mock("@/components/takeoff/TakeoffCalibrationReferencePicker", () => ({
  TakeoffCalibrationReferencePicker: ({ onMeasure, onUse, onReading }: PickerProps) => (<>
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

/** The preparation around the check: it keeps the ratio the check retains, as the page does. */
function Preparation({ onRetain }: { onRetain: (sheet: CheckedSheetScale) => void }) {
  const [plan, setPlan] = useState(PLAN);
  return <TakeoffScalePreview projectId="11111111-1111-4111-8111-111111111111" plans={[plan]} onRetain={(sheet) => {
    onRetain(sheet);
    setPlan({ ...plan, sheet_scales: withConfirmedSheetScale(plan.sheet_scales, sheet) });
  }} />;
}

async function openCheck(onRetain = vi.fn()) {
  const user = userEvent.setup();
  render(<Preparation onRetain={onRetain} />);
  await user.click(screen.getByText("Vérifier l’échelle sur une page"));
  await user.selectOptions(screen.getByRole("combobox", { name: "Page du PDF" }), "2");
  await user.click(screen.getByRole("button", { name: "Vérifier l’échelle sur le plan" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Vérifier l’échelle du plan" }));
  const point = async (length: string) => {
    await user.click(dialog.getByRole("button", { name: "Pointer la cote d’essai" }));
    await user.type(dialog.getByRole("textbox", { name: "Longueur réelle de la référence" }), length);
  };
  const declare = (ratio: string) => user.type(dialog.getByRole("textbox", { name: "Échelle indiquée sur le plan (facultatif)" }), ratio);
  return { user, dialog, point, declare, onRetain };
}

describe("TakeoffScalePreview", () => {
  it("says the check changes the preparation only when its ratio is retained", async () => {
    const user = userEvent.setup();
    render(<TakeoffScalePreview projectId="p" plans={[PLAN]} onRetain={vi.fn()} />);
    await user.click(screen.getByText("Vérifier l’échelle sur une page"));

    expect(screen.getByText("Le contrôle ne change la préparation que si vous retenez l’échelle vérifiée.")).toBeVisible();
  });

  it("retains for the sheet the ratio the pointed cote agrees with", async () => {
    const { user, dialog, point, declare, onRetain } = await openCheck();
    await declare("100");
    await point("1");

    expect(dialog.getByText(/Elle correspond à l’échelle saisie/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Retenir 1/100 pour cette feuille" }));

    expect(onRetain).toHaveBeenCalledTimes(1);
    expect(onRetain).toHaveBeenCalledWith({ documentId: PLAN_ID, page: 2, denominator: 100, sha256: SHA });
    expect(screen.queryByRole("dialog", { name: "Vérifier l’échelle du plan" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Échelle 1/100 retenue pour Plan plomberie R+1.pdf, page 2.");
  });

  it("does not retain a ratio the cote contradicts", async () => {
    const { dialog, point, declare, onRetain } = await openCheck();
    await declare("50");
    await point("1");

    expect(dialog.getByText(/Elle diffère de l’échelle saisie/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Retenir l’échelle de cette feuille" })).toBeDisabled();
    expect(onRetain).not.toHaveBeenCalled();
  });

  it("asks for the ratio printed on the plan before retaining: the pointing checks it, it does not replace it", async () => {
    const { dialog, point, onRetain } = await openCheck();
    await point("1");

    expect(dialog.getByText(/Saisissez l’échelle indiquée sur le plan pour la retenir pour cette feuille/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Retenir l’échelle de cette feuille" })).toBeDisabled();
    expect(onRetain).not.toHaveBeenCalled();
  });

  it("leaves the preparation as it is when the check is closed without retaining", async () => {
    const { user, dialog, point, declare, onRetain } = await openCheck();
    await declare("100");
    await point("1");
    await user.click(dialog.getByRole("button", { name: "Retour à la préparation" }));

    expect(onRetain).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});

it("keeps the measured cote ahead of a late printed suggestion, with no automatic sheet confirmation", async () => {
  const { user, dialog, point, onRetain } = await openCheck();
  await point("1");
  await user.click(dialog.getByRole("button", { name: "Démarrer la lecture" }));
  await user.click(dialog.getByRole("button", { name: "Lire le détail" }));
  expect(dialog.getByText("1 m à 1/100")).toBeVisible();
  expect(dialog.queryByText(/Longueur estimée/)).toBeNull();
  expect(dialog.queryByRole("button", { name: /Retenir .*feuille/ })).toBeNull();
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
  expect(dialog.queryByRole("button", { name: /Retenir .*feuille/ })).toBeNull();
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
  expect(dialog.queryByRole("button", { name: /Retenir .*feuille/ })).toBeNull();
  expect(onRetain).not.toHaveBeenCalled();
});

it("never lends a typed ratio to a detail pointed while OCR is still reading the plan", async () => {
  const { user, dialog, declare } = await openCheck();
  const click = (name: string) => user.click(dialog.getByRole("button", { name }));
  await declare("100");
  await user.type(dialog.getByRole("textbox", { name: "Longueur réelle de la référence" }), "2");
  await click("Démarrer la lecture");
  await user.click(dialog.getByText("Contrôler sur une cote"));
  const field = dialog.getByRole("textbox", { name: "Échelle indiquée sur le plan (facultatif)" });
  expect(field).toHaveValue("");
  expect(field).toBeDisabled();
  const length = dialog.getByRole("textbox", { name: "Longueur réelle de la référence" });
  expect(length).toHaveValue("");
  expect(length).toBeDisabled();
  await click("Pointer le plan");
  expect(field).toBeEnabled();
  await declare("100");
  await click("Effacer le pointage");
  await click("Pointer la cote d’essai");
  await click("Lire le détail");
  expect(field).toHaveValue("");
  expect(dialog.getByText("0,5 m à 1/50")).toBeVisible();
});
