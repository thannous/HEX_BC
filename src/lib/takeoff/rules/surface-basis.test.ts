import { describe, expect, it } from "vitest";

import { evaluateTakeoffRules, type RuleLine, type RulePage } from "@/lib/takeoff/rules/evaluate";
import { ruleInputsFromVector } from "@/lib/takeoff/rules/inputs";
import { ruleFailureKeys } from "@/lib/takeoff/rules/failure-keys";
import { printedAreaToReach } from "@/lib/takeoff/rules/verification";
import type { CalibrationCheck } from "@/lib/takeoff/vectors/calibration-check";
import type { SurfaceBasis } from "@/lib/takeoff/quantity-policy";

const page: RulePage = { key: "p", job_id: "j", order: 1, level: "RDC", zone: "Z1", anchors: null,
  scale: { status: "verified", reason: null } };
function roomLine(room: string, measured: number, printed: number, priced = measured): RuleLine {
  return { id: "i", job_id: "j", page_key: "p", designation: "Revêtement de sol", unit: "m2",
    quantity: priced, is_excluded: false, frozen: false,
    inputs: ruleInputsFromVector({ kind: "surface", network: null, material: null, dn: null, quantity: measured,
      room, printed_m2: printed }),
    geometry: { segments_m: [], polygon_m: [0, 0, 4, 0, 4, 5, 0, 5], length_m: null, area_m2: measured } };
}
function evaluate(lines: RuleLine[], sheet = page) {
  return evaluateTakeoffRules({ pages: [sheet], lines }).results;
}
function area(room: string, measured: number, printed: number, priced = measured) {
  return evaluate([roomLine(room, measured, printed, priced)]).get("i")?.find(entry => entry.rule === "area_printed");
}
function declaration(basis: SurfaceBasis, revision = "10000000-0000-4000-8000-000000000001"): RulePage {
  return { ...page, surfaceBasis: { revision, declaration: { basis, source: "legend", reference: "Note du plan fictif" } } };
}
describe("TI-680 surface bases", () => {
  it("cannot erase an unknown printed basis by copying its quantity", () => {
    expect(area("Bureau", 19.5, 20, 20)).toMatchObject({ status: "fail", details: { cause: "basis_unknown" } });
    expect(area("Bureau", 20, 20, 20)).toMatchObject({ status: "fail" });
  });
  it("does not compare SHAB to the measured net floor", () => {
    expect(area("Bureau SHAB", 20, 20)).toMatchObject({ status: "fail", details: { cause: "basis_mismatch" } });
  });
  it("keeps the original measurement when the price quantity changes", () => {
    expect(area("Bureau sol net", 19.5, 20, 20)).toMatchObject({ status: "fail", details: { measured_m2: 19.5 } });
    expect(area("Bureau sol net", 19.85, 20, 20)).toMatchObject({ status: "pass", details: { measured_m2: 19.85 } });
  });
});

describe("TI-705 declarations on a sheet", () => {
  it("uses the declaration for an unmarked label, and keeps explicit SHAB on the same sheet", () => {
    const results = evaluate([roomLine("Atelier", 49.6, 50), { ...roomLine("Local SHAB", 50, 50), id: "explicit" }], declaration("net_floor"));
    expect(results.get("i")?.find(rule => rule.rule === "area_printed")).toMatchObject({ status: "pass",
      details: { printed_basis: "net_floor", retained_m2: 50, surface_basis_page_id: "p" } });
    expect(results.get("explicit")?.find(rule => rule.rule === "area_printed")).toMatchObject({ status: "fail",
      details: { printed_basis: "shab", cause: "basis_mismatch" } });
  });

  it("leaves a net-floor quantity uncorrected with declared SHAB or an ambiguous sheet", () => {
    const line = roomLine("Atelier", 49.6, 50);
    expect(evaluate([line], declaration("shab")).get("i")).toContainEqual(expect.objectContaining({ code: "AREA_PRINTED_MISMATCH",
      details: expect.objectContaining({ cause: "basis_mismatch", printed_basis: "shab", measured_m2: 49.6 }) }));
    const ambiguous = evaluate([{ ...line, ambiguousCalibrationSource: true }], declaration("net_floor")).get("i");
    expect(ambiguous).toContainEqual(expect.objectContaining({ code: "AREA_PRINTED_MISMATCH", details: expect.objectContaining({ cause: "basis_unknown" }) }));
  });

  it("keeps an old floor measurement out of a line changed to a count and out of its former group", () => {
    const floor = { ...roomLine("Atelier", 49.4, 50), quantity_line_key: "floor" };
    const changed = { ...roomLine("Ancien plan", 900, 900), id: "count", unit: "u", quantity_line_key: "floor" };
    const results = evaluate([floor, changed], declaration("net_floor"));
    expect(results.get("count")?.find(entry => entry.rule === "area_printed")).toBeUndefined();
    expect(results.get("i")?.find(entry => entry.rule === "area_printed")).toMatchObject({ status: "fail", details: { cause: "quantity_gap" } });
  });

  it("adds opposite deviations on one price line and includes the declaration revision in its acceptance", () => {
    const lines = [{ ...roomLine("Atelier", 50.6, 50), quantity_line_key: "floor" },
      { ...roomLine("Bureau", 49.4, 50), id: "b", quantity_line_key: "floor" }];
    const before = evaluate(lines, declaration("net_floor"));
    expect(before.get("i")).toContainEqual(expect.objectContaining({ code: "AREA_PRINTED_MISMATCH",
      details: expect.objectContaining({ cause: "quantity_gap", retained_m2: 50.6 }) }));
    expect(before.get("b")).toContainEqual(expect.objectContaining({ code: "AREA_PRINTED_MISMATCH",
      details: expect.objectContaining({ cause: "quantity_gap", retained_m2: 50 }) }));
    const after = evaluate(lines, declaration("net_floor", "10000000-0000-4000-8000-000000000002"));
    expect(ruleFailureKeys(after.get("i"))).not.toEqual(ruleFailureKeys(before.get("i")));
  });

  it("uses the same reliable-scale gate for the cumulative gap and the retained amount in V", () => {
    const checked = { ...roomLine("Atelier sol net", 48, 50), quantity_line_key: "floor", quantity_line_reference: 100 };
    const peer = { ...roomLine("Réserve sol net", 49.6, 50), id: "peer", page_key: "peer-page",
      quantity_line_key: "floor", quantity_line_reference: 100 };
    const check: CalibrationCheck = { id: "a".repeat(64), calibration_line: [{ x: 10, y: 10 }, { x: 110, y: 10 }],
      check_line: [{ x: 10, y: 20 }, { x: 110, y: 20 }], zone: null, expected: "3.5", unit: "m",
      comparison: { text: "3.5 m", value_m: 3.5, measured_m: 1.76, consistent: false, tolerance: 0.02, tolerance_rate: 0.01 } };
    const withCheck = (checks: CalibrationCheck[]) => evaluateTakeoffRules({ lines: [checked, peer], pages: [
      { ...page, scale: { status: "calibrated", reason: null, calibration: { denominator: 50, checks } } },
      { ...page, key: "peer-page" },
    ] }).results;
    const justification = { reason_code: "deviation_explained", retained_basis: "net_floor" };
    const affected = withCheck([check]);
    expect(affected.get("i")).toContainEqual(expect.objectContaining({ code: "SCALE_DIMENSION_MISMATCH" }));
    expect(affected.get("i")?.find(result => result.rule === "area_printed")?.details).toMatchObject({
      cause: "scale_unverified", comparable: false,
    });
    expect(printedAreaToReach(affected.get("i"), justification)).toBeNull();
    expect(affected.get("peer")?.find(result => result.rule === "area_printed")?.status).toBe("pass");

    const corrected = withCheck([check, { ...check, id: "b".repeat(64), replaces_check_id: check.id,
      expected: "1.76", comparison: { ...check.comparison, consistent: true, value_m: 1.76 } }]);
    expect(corrected.get("peer")?.find(result => result.rule === "area_printed")?.status).toBe("fail");
    expect(printedAreaToReach(corrected.get("i"), justification)).toBe(50);
  });

  it.each(["ml", "mètre linéaire", "linear meter"])("tells a length in « %s » that a second dimension contradicts its calibration", (unit) => {
    const pipe: RuleLine = { ...roomLine("Tube fictif", 12, 12), unit, inputs: null, geometry: null };
    const check: CalibrationCheck = { id: "a".repeat(64), calibration_line: [{ x: 10, y: 10 }, { x: 110, y: 10 }],
      check_line: [{ x: 10, y: 20 }, { x: 110, y: 20 }], zone: null, expected: "3.5", unit: "m",
      comparison: { text: "3.5 m", value_m: 3.5, measured_m: 1.76, consistent: false, tolerance: 0.02, tolerance_rate: 0.01 } };
    const { results } = evaluateTakeoffRules({ lines: [pipe], pages: [
      { ...page, scale: { status: "calibrated", reason: null, calibration: { denominator: 50, checks: [check] } } }] });
    expect(results.get("i")).toContainEqual(expect.objectContaining({ code: "SCALE_DIMENSION_MISMATCH" }));
  });

  it("asks for an attested, justified equipped area even when the page declares one and the room has a contour", () => {
    const heating = { ...roomLine("Atelier, surface équipée", 18, 19), designation: "Plancher chauffant électrique" };
    const result = (line: RuleLine) => evaluate([line], declaration("equipped")).get("i")?.find(rule => rule.rule === "area_printed");
    expect(result({ ...heating, quantity_entered: true })).toMatchObject({ code: "AREA_EQUIPPED_TO_ENTER", acceptable: false });
    expect(result({ ...heating, unit: "sqm", inputs: null })).toMatchObject({ code: "AREA_EQUIPPED_TO_ENTER", acceptable: false });
    expect(result({ ...heating, quantity_entered: true, quantity: 11, quantity_entry_note: "Calepinage fictif, zone 3." }))
      .toMatchObject({ code: "AREA_EQUIPPED_ENTERED", details: { expected_basis: "equipped" } });
  });

  it("treats a takeoff recorded in sqm as the same square metre as its printed label", () => {
    const line = { ...roomLine("Atelier", 49.6, 50), unit: "sqm" };
    expect(evaluate([line], declaration("net_floor")).get("i")?.find(result => result.rule === "area_printed"))
      .toMatchObject({ status: "pass", details: { comparable: true, retained_m2: 50 } });
  });
});
