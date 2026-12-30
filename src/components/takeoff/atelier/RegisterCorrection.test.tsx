import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { basinLine, DETAIL_PROJECT, PLAN_RDC } from "@/lib/takeoff/item-detail.test-fixtures";
import { canEditLength, editableLength, RegisterCorrection, type LengthCorrection } from "./RegisterCorrection";
import { RegisterEvidence } from "./AtelierRegister";

const api = vi.hoisted(() => ({ fetchTakeoffReview: vi.fn(), patchTakeoffItems: vi.fn(), fetchItemLine: vi.fn() }));
vi.mock("@/lib/takeoff/client", () => api);
vi.mock("@/lib/takeoff/item-table-client", () => api);

const source = basinLine.readings.find(r => r.planKey === PLAN_RDC)!;
const observation = { ...source.answer!.observations[0], takeoffItemId: "measured", unit: "ml",
  row: { quantity: 6, unit: "ml", isVerified: true, isExcluded: false } };
const alternative = { ...observation, observationId: "alternative", takeoffItemId: null, role: "alternative" as const, vectorItemId: "drawing" };
const answer = { ...source.answer!, observations: [alternative, observation] };
const reading = { ...source, answer };
const line = { ...basinLine, readings: [reading] };
const target: LengthCorrection = {
  projectId: DETAIL_PROJECT, listRevisionId: "list", itemId: line.itemId, planKey: PLAN_RDC, label: "Conduite",
  planName: reading.planName, jobId: answer.jobId, answerId: answer.answerId, revision: answer.revision, observation, number: 2, linked: false,
};
const detail = { projectId: DETAIL_PROJECT, canReview: true, line, listRevisionId: "list" };
const item = { id: "measured", source_page: observation.page, quantity: 6, unit: "ml", is_verified: true, updated_at: "first" };
const job = { id: answer.jobId, status: "completed", project_id: DETAIL_PROJECT };
const close = vi.fn();
const refused = vi.fn(() => false);
function open() {
  render(<RegisterCorrection target={target} onClose={close} onRefused={refused} />);
  return screen.getByRole("textbox", { name: "Nouvelle longueur (ml)" });
}
async function change(text = "7,125") {
  const input = open();
  fireEvent.change(input, { target: { value: text } });
  const button = screen.getByRole("button", { name: "Enregistrer la correction" });
  await waitFor(() => expect(button).toBeEnabled());
  return { input, button };
}

describe("Correction d’une longueur dans l’atelier", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.fetchItemLine.mockResolvedValue(detail);
    api.fetchTakeoffReview.mockResolvedValue({ job, items: { data: [item] } });
    api.patchTakeoffItems.mockResolvedValue({ results: [{ success: true, item_id: item.id, item: { ...item, quantity: 7.125 } }] });
  });

  it("only exposes the contributing length and keeps the full control and navigation guard", () => {
    const correct = vi.fn();
    const props = { answer, page: 2, ids: ["drawing"], current: "drawing", projectId: DETAIL_PROJECT, show: false,
      allowLeave: vi.fn(() => false), canCorrect: true, correctLength: correct };
    const { rerender } = render(<RegisterEvidence {...props} />);
    const edit = screen.getByRole("button", { name: "Corriger la longueur" });
    expect(screen.getByRole("link", { name: "Contrôler la contribution" })).toBeVisible();
    fireEvent.click(edit);
    expect(correct).not.toHaveBeenCalled();
    props.allowLeave.mockReturnValue(true);
    fireEvent.click(edit);
    expect(correct).toHaveBeenCalledWith(observation, 2, false);
    rerender(<RegisterEvidence {...props} canCorrect={false} />);
    expect(screen.queryByRole("button", { name: "Corriger la longueur" })).toBeNull();
    expect(canEditLength(line, { ...reading, sent: true })).toBe(false);
    expect(canEditLength({ ...line, wholeEntry: { quantity: 42, unit: "m", included: true } }, reading)).toBe(false);
    expect(editableLength({ ...observation, row: { ...observation.row, unit: "m²" } })).toBe(false);
    expect(editableLength({ ...observation, row: { ...observation.row, isExcluded: true } })).toBe(false);
    expect(editableLength({ ...observation, takeoffItemId: null })).toBe(false);
  });

  it("keeps the original verification on cancellation and rejects invalid precision, zero and exponents", async () => {
    const { input, button } = await change("0");
    expect(screen.getByText(/annulera la vérification/)).toBeVisible();
    for (const value of ["0", "7,1234", "-5", "1e2", ""]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(button);
      expect(input).toHaveAttribute("aria-invalid", "true");
    }
    fireEvent.change(input, { target: { value: "6.0" } });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByText("Annuler"));
    expect(close).toHaveBeenCalledWith("cancel");
    expect(api.patchTakeoffItems).not.toHaveBeenCalled();
  });

  it("submits only the chosen row once with its opening version, without accepting it", async () => {
    const { button } = await change();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(close).toHaveBeenCalledWith("saved", 7.125));
    expect(api.patchTakeoffItems).toHaveBeenCalledExactlyOnceWith(job.id, {
      items: [{ item_id: item.id, updated_at: "first", fields: { quantity: 7.125 } }],
    });
  });

  it.each([{ canReview: false }, { listRevisionId: "new" }, { line: { ...line, readings: [{ ...reading, sent: true }] } },
    { line: { ...line, readings: [{ ...reading, answer: { ...answer, revision: "new" } }] } }])("rechecks the actual scope before saving (%#)", async override => {
    api.fetchItemLine.mockResolvedValue({ ...detail, ...override });
    const { button } = await change();
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("a changé");
    expect(api.patchTakeoffItems).not.toHaveBeenCalled();
  });

  it.each([{ source_page: 4 }, { quantity: 5 }, { is_verified: false }, { quantity_reductions: [{}] },
    { id: "drawing" }, { quantity_entered_by: "member" }])("blocks mismatches and guided decisions (%#)", async override => {
    api.fetchTakeoffReview.mockResolvedValue({ job, items: { data: [{ ...item, ...override }] } });
    open();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText("Enregistrer la correction")).toBeNull();
    expect(api.patchTakeoffItems).not.toHaveBeenCalled();
  });

  it("does not retry or report success on a rejected conditional write", async () => {
    api.patchTakeoffItems.mockResolvedValue({ results: [{ success: false, item_id: item.id }] });
    const { button } = await change();
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("refusée");
    fireEvent.click(screen.getByText("Fermer"));
    expect(close).toHaveBeenCalledExactlyOnceWith("refresh");
    expect(api.patchTakeoffItems).toHaveBeenCalledTimes(1);
  });
});
