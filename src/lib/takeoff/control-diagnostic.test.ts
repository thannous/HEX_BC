import { expect, it, vi } from "vitest";
import { controlForm } from "./automatic-control";
import { controlIssues, rejectedControl } from "./control-diagnostic";
import { TakeoffError, TakeoffErrorCode } from "./errors";
import type { TakeoffExchange } from "./types";

const exchange: TakeoffExchange = { items: [
  { designation: "Vanne V1", quantity: 1, unit: "u", source_page: 1 },
  { designation: "Lavabo LV-A2", quantity: 2, unit: "u", source_page: 2 },
], warnings: [], metadata: { level: "C", prompt_version: "test", file_type: "application/pdf", schema_version: "test" } };
const page = { marks: [], issues: [] };
const count = { measure: { quantity: 1, unit: "u" }, evidence: "preuve privée" };

it("désigne le poste et la page PDF d’origine sans recopier la réponse, quelle que soit la source IA", () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const result = controlForm(exchange, 2).schema.safeParse({ p1: page, p2: page, p1_i1: count,
      p2_i2: { ...count, measure: { quantity: 1, unit: "" } }, "hors-schema-secret": true });
    if (result.success) throw new Error("Unité vide acceptée");
    for (const details of [
      { controlIssues: controlIssues(result.error) },
      { diagnosis: { issues: [{ path: "$.p2_i2.measure.unit", code: "too_small" }] } },
    ]) {
      const error = new TakeoffError({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA, details });
      const cause = rejectedControl(error, error, exchange, 2, 3, [1, 5, 6, 9]);
      expect(cause.details).toMatchObject({ control: expect.arrayContaining([expect.objectContaining({
        page: 9, part: 2, id: 2, designation: "Lavabo LV-A2", reason: "Unité absente ou invalide", field: "p2_i2.measure.unit",
      })]) });
      expect(JSON.stringify(cause.details)).not.toMatch(/preuve privée|hors-schema-secret/);
    }
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/preuve privée|hors-schema-secret|Lavabo/);
  } finally { logged.mockRestore(); }
});

it("ne désigne aucun ouvrage quand le fournisseur refuse ou ne rend pas de JSON lisible", () => {
  expect(controlIssues(new SyntaxError("secret"), true)).toEqual([{ reason: "refused" }]);
  expect(controlIssues(new SyntaxError("secret"))).toEqual([{ reason: "invalid" }]);
});
