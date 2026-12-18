import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureItemTable, fixtureAnswer, fixturePoste, fixtureReading, FIXTURE_PLANS } from "@/lib/takeoff/item-table.test-fixtures";
import type { ItemObservationView } from "@/lib/takeoff/item-table";
import { writtenQuantityChecks } from "@/lib/takeoff/written-quantity-comparison";
import { quantityEntryError } from "@/lib/takeoff/quantity-entry";
import { WrittenQuantityReview } from "./WrittenQuantityReview";

const printed: ItemObservationView = { observationId: "table", method: "table_reading", role: "alternative",
  evidence: "Tableau V01", quantity: 10, unit: "pcs", page: 2, row: null, confidence: 0.93, takeoffItemId: null };
const counted: ItemObservationView = { ...printed, observationId: "symbols", method: "symbol_count",
  evidence: "V01 en plan", quantity: 8, unit: "u", role: "candidate" };
const key = FIXTURE_PLANS[0].key;
function scenario(observations = [printed, counted], quantity = 8, unit = "u") {
  const answer = fixtureAnswer("uncertain", null, { compareWritten: true, observations, candidate: { quantity, unit },
    reasonCode: "CONTRADICTORY_EVIDENCE" });
  return fixtureItemTable({ items: [fixturePoste(1, "Robinet", { expectedUnit: unit })],
    readings: [fixtureReading(1, key, answer)] }).page.lines[0];
}

afterEach(cleanup);

describe("Contrôle écrit et relevé", () => {
  it("opens the source and prepares an editable, bounded note without a decision", async () => {
    const line = scenario();
    line.readings[0].planName = "Plan " + "x".repeat(475) + ".pdf";
    const user = userEvent.setup(), show = vi.fn(), choose = vi.fn();
    render(<WrittenQuantityReview line={line} onShow={show} onChoose={choose} />);
    expect(screen.getByText(/Écart -2 u.*-20/)).toBeVisible();
    await user.click(screen.getByText(/Voir les sources/));
    await user.click(screen.getAllByRole("button", { name: /Plan x/ })[0]);
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ page: 2, observationId: "table", planKey: key }));
    expect(choose).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Choisir le relevé" }));
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ quantity: "8", unit: "u", planKey: key }));
    await user.click(screen.getByRole("button", { name: "Choisir l’écrit" }));
    const entry = choose.mock.calls[1][0];
    expect(entry.quantity).toBe("10");
    expect(entry.note).toContain("p. 2");
    expect(quantityEntryError({ category: "documented_calculation", note: entry.note })).toBeNull();
    expect(line.retained).toBeNull();
  });

  it("does not confuse a missing reading, an incompatible unit, an ambiguous pair or a closed answer with a free choice", () => {
    for (const observations of [[printed], [counted], [printed, { ...counted, lowConfidence: true as const }],
      [{ ...printed, unit: "m" }, counted], [printed, { ...counted, quantity: 12 }],
      [printed, { ...printed, quantity: 11 }, counted], [{ ...printed, quantity: 0.5 }, counted]]) {
      expect(writtenQuantityChecks(scenario(observations))[0].gap).toBeNull();
    }
    const line = scenario();
    line.readings[0].sent = true;
    render(<WrittenQuantityReview line={line} onShow={vi.fn()} onChoose={vi.fn()} />);
    expect(screen.queryByText("Choisir le relevé")).toBeNull();
    line.readings[0].answer!.uncertainty = { partial: false, planUnavailable: true, reasons: [] };
    expect(writtenQuantityChecks(line)).toEqual([]);
  });

  it("requires a manual scope check even if both values match, and separates worker holds from model ambiguity", () => {
    const line = scenario([printed, { ...counted, quantity: 10 }], 10);
    const answer = line.readings[0].answer!;
    answer.reasonCode = "AMBIGUOUS_INDICATION";
    const reason = { code: answer.reasonCode, by: "worker" as const, text: null, page: 2 };
    answer.uncertainty = { partial: false, reasons: [reason] };
    expect(writtenQuantityChecks(line)[0].caution).toBeNull();
    answer.uncertainty.reasons.push({ ...reason, by: "model" });
    expect(writtenQuantityChecks(line)[0].caution).toContain("ambiguë");
    answer.uncertainty.reasons = [reason];
    answer.verifyOutline = true;
    render(<WrittenQuantityReview line={line} onShow={vi.fn()} onChoose={vi.fn()} onManual={vi.fn()} />);
    expect(screen.getByText(/zone délimitée/)).toBeVisible();
    expect(screen.queryByText("Vérifier et retenir")).toBeNull();
    expect(screen.getByText(/Saisir une quantité justifiée/)).toBeVisible();
  });

  it("uses the current, verified marks and never adds them to the automatic count", () => {
    const line = scenario();
    line.readings[0].verifiedMarks = { revision: 1, unit: "u", quantity: 12, pages: [2], counted: true, verified: true };
    expect(writtenQuantityChecks(line)[0].gap).toMatchObject({ quantity: 2, percent: 20 });
    expect(writtenQuantityChecks(line, null)[0].gap).toBeNull();
  });

  it("compares a single reference without making it a second measurement", () => {
    const line = scenario([counted]);
    const reference = scenario([printed]).readings[0];
    reference.answer!.drawingPages = [{ page: 2, kind: "reference" }];
    reference.planKey = FIXTURE_PLANS[1].key;
    line.readings.push(reference);
    const [check] = writtenQuantityChecks(line);
    expect(check.caution).toBeTruthy();
    expect(check.gap?.quantity).toBe(-2);
    expect(check.written[0].control).toBe(true);
    expect(check.measured?.quantity).toBe(8);
  });

  it("keeps each sheet separate, including equal printed totals, without proposing one sheet as the plan total", () => {
    const line = scenario([printed, counted, { ...printed, page: 3, observationId: "a" },
      { ...counted, page: 3, observationId: "b", quantity: 12 }], 20);
    const checks = writtenQuantityChecks(line);
    expect(checks.map(c => c.gap?.quantity)).toEqual([-2, 2]);
    expect(checks.every(c => c.caution)).toBe(true);
  });

  it("compares lengths and areas in thousandths and keeps the printed unit", () => {
    for (const unit of ["m", "m²"]) {
      const first = { ...printed, unit, quantity: 2.003 };
      const second = { ...counted, unit, method: "scaled_measure", quantity: 2.004 };
      const [check] = writtenQuantityChecks(scenario([first, second], second.quantity, unit));
      expect(check.gap?.quantity).toBe(0.001);
      expect(check.printed?.unit).toBe(unit);
    }
  });
});
