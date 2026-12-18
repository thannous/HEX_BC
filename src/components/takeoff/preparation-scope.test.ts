import { describe, expect, it } from "vitest";
import { guardDrawingQuantities } from "@/lib/takeoff/drawing-reading";
import { drawingPurpose } from "@/lib/takeoff/drawing-view";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import type { TakeoffExchange } from "@/lib/takeoff/types";
import { contourFrame, describePlanRole, describePlanSource, planViews, retainedContour } from "./preparation-scope";

const { preparation } = confirmedPreparationFixture();
const hash = "b".repeat(64);
const plan: TakeoffPreparationSource = { ...preparation.sources[0], kind: "plan", active: true,
  document_id: "atelier", document_name: "Atelier.pdf", pages: [1, 2, 3], page_count: 3, content_hash: hash,
  drawing_view: { kind: "mixte", pages: [{ page: 1, kind: "implantation" }, { page: 2, kind: "synoptique" }, { page: 3, kind: "coupe" }] } };
const area: TakeoffPlanArea = { id: "c540bbf4-7037-411b-870c-33fe9c06a30c", label: "Atelier", mode: "include",
  document_id: plan.document_id, page: 1, source_sha256: hash,
  outline: [{ x: 0.1, y: 0.1 }, { x: 0.7, y: 0.1 }, { x: 0.7, y: 0.5 }, { x: 0.1, y: 0.5 }] };

describe("synthèse du périmètre", () => {
  it("affiche les vues par page et conserve un seul relevé quand le schéma reprend les mêmes ouvrages", () => {
    const views = plan.pages.map(page => drawingPurpose(plan, page));
    expect(planViews(plan).map(row => row.kind)).toEqual(views);
    const summary = describePlanSource(plan, { ...preparation.scope, plan_areas: [area] });
    expect(summary).toContain("Plan d’implantation · p. 1");
    expect(summary).toContain("Synoptique · p. 2");
    expect(summary).toContain("Plan de coupe · p. 3");
    expect(summary).toContain("Zone délimitée");
    const items = [1, 2].flatMap(source_page => [
      { designation: "Tube", unit: "m", quantity: 12, confidence: 0.9, evidence: "EFS DN25", source_page },
      { designation: "Vannes", unit: "u", quantity: 2, confidence: 0.9, evidence: "V01 V02", source_page },
    ]);
    const exchange: TakeoffExchange = { items, warnings: [], confidence: 0.9,
      metadata: { level: "C", file_type: "application/pdf", prompt_version: "v1", schema_version: "v1" } };
    const counted = guardDrawingQuantities(exchange, views);
    expect(counted.items).toEqual(items.slice(0, 2));
    expect(counted.warnings).toHaveLength(2);
    for (const warning of counted.warnings) expect(warning.message).toMatch(/Page 2 : Synoptique.*non compté/);
  });

  it("distingue deux inclusions, une exclusion seule et une feuille entière", () => {
    const summary = describePlanRole({ ...plan, drawing_view: { kind: "implantation" } },
      { ...preparation.scope, plan_areas: [area, { ...area, id: "second", label: "Annexe" },
        { ...area, id: "hole", mode: "exclude" }, { ...area, id: "except", page: 2, mode: "exclude" }] });
    expect(summary).toBe("2 zones délimitées p. 1 · Exclusions p. 1 · Pages entières sauf exclusions p. 2 · Pages entières 3");
  });

  it("cadre une petite zone sans couper les autres contours ni sortir de la page", () => {
    const corner = { ...area, outline: [{ x: 0.96, y: 0.01 }, { x: 1, y: 0.01 }, { x: 0.98, y: 0.04 }] };
    expect(contourFrame([{ ...corner, mode: "exclude" }])).toEqual({ zoom: 1, x: 0, y: 0 });
    expect(contourFrame([corner])).toEqual({ zoom: 8, x: 7, y: 0 });
    expect(contourFrame([area, corner])).toEqual({ zoom: 1, x: 0, y: 0 });
  });

  it("respecte une correction manuelle et ne reporte pas un contour vers une autre version ou une vue de contrôle", () => {
    const corrected: TakeoffPreparationSource = { ...plan, drawing_view: { manual: true, kind: "synoptique" } };
    expect(describePlanRole(corrected, preparation.scope)).toMatch(/sans comptage autonome/);
    expect(retainedContour(corrected, area)).toBe(false);
    expect(describePlanRole({ ...plan, drawing_view: { kind: "mixte" }, pages: [1] },
      { ...preparation.scope, plan_areas: [area] })).toBe("Zone délimitée · Vues à distinguer avant comptage");
    expect(retainedContour(plan, area)).toBe(true);
    expect(retainedContour(plan, { ...area, page: 2 })).toBe(false);
    expect(retainedContour({ ...plan, pages: [3] }, area)).toBe(false);
    expect(retainedContour({ ...plan, content_hash: "c".repeat(64) }, area)).toBe(false);
    expect(retainedContour({ ...plan, active: false }, area)).toBe(false);
    expect(retainedContour({ ...plan, document_id: "autre" }, area)).toBe(false);
  });
});
