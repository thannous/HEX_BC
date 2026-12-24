import { scaleBook, zoneSheetSchema } from "./sheet-zones";
import { applyDocumentRoles, protectedRole } from "./brief-document-roles";
import { changePlanAreas, changePlanScope, planScopeChoice } from "./plan-scope";
import { planReadingScope } from "./plan-reading-inputs";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION } from "./scope-restrictions";
import { describe, expect, it } from "vitest";
import { buildDeducedTakeoffPreparation, resolveDeducedPlanVersions } from "@/lib/takeoff/preparation-from-dossier";
import { isSameDocument } from "@/lib/takeoff/page-contributions";

import {
  applyTakeoffPreparationProfile,
  createEmptyTakeoffPreparation,
  createTakeoffPreparationProfile,
  createTakeoffPreparationSnapshot,
  evaluateTakeoffPreparation,
  scopeForSelectedPlans,
  takeoffPreparationSchema,
  type TakeoffPreparation,
} from "@/lib/takeoff/preparation";
import { rectangleOutline } from "./shared-bands/geometry";

function countingPreparation(): TakeoffPreparation {
  const preparation = createEmptyTakeoffPreparation({ estimateVersionId: "version-a" });
  preparation.objective = "count";
  preparation.objective_confirmed = true;
  preparation.scope = {
    lots: ["Plomberie"], networks: ["ECS"], levels: ["R+1"], zones: ["Zone 1"],
    inclusions: ["Compter les appareils sanitaires"], exclusions: ["RDC", "Zone 2"],
    confirmed: true,
  };
  preparation.sources = [{
    document_id: "plan-a",
    document_name: "Plan plomberie R+1.pdf",
    kind: "plan",
    revision: "B",
    source_version: "plan-a:sha256-content:path-revision-b",
    pages: [1],
    active: true,
    confirmed: true,
    plan_set_id: "set-a",
    file_path: "tenant/project/set-a/revision-b.pdf",
    page_count: 2,
    logical_document_id: "PLO-R1",
    content_hash: null,
    source_updated_at: "2026-10-29T09:00:00Z",
    mime_type: "application/pdf",
    page_triage: null,
  }];
  preparation.conventions.unit = "u";
  preparation.conventions.confirmed = true;
  preparation.destination.confirmed = true;
  return preparation;
}

function blockerCodes(preparation: TakeoffPreparation) {
  return evaluateTakeoffPreparation(preparation).blockers.map((issue) => issue.code);
}

describe("dossier reference defaults", () => {
  const reference = (document_name: string, kind: "cctp" | "dpgf", mime_type: string | null = null) => ({
    ...countingPreparation().sources[0], document_id: document_name, document_name, kind, mime_type, plan_set_id: null,
  });
  const input = {
    planSetId: "set-a",
    sources: [
      reference("Clauses.docx", "cctp", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
      reference("Clauses.PDF", "cctp"), reference("Clauses.doc", "cctp"), reference("Prix.doc", "dpgf"), reference("Prix.xlsx", "dpgf"),
      reference("Prescription", "cctp", "application/pdf; charset=binary"),
    ],
  };

  it("keeps unsupported CCTP visible and unchecked while retaining price schedules for comparison", () => {
    const draft = buildDeducedTakeoffPreparation(input);
    expect(draft.sources.map(source => source.active)).toEqual([false, true, false, true, true, true]);
  });

  it("preserves explicit choices even when an active reference needs resolving", () => {
    const saved = buildDeducedTakeoffPreparation(input);
    saved.sources[0].active = true;
    saved.sources[1].active = false;
    const sources = [...input.sources, reference("Annexe.docx", "cctp")];
    const reopened = buildDeducedTakeoffPreparation({ ...input, sources, saved });
    expect(reopened.sources.map(source => source.active)).toEqual([true, false, false, true, true, true, false]);
  });
});

describe("human scope instruction", () => {
  const area = { id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: "plan-a", source_sha256: "a".repeat(64),
    page: 1, label: "Atelier", mode: "include" as const, outline: rectangleOutline({ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.8 }) };
  const rule = { mode: "areas", text: "Atelier R+1 Z1 uniquement" } as const;

  it.each(["whole", "reference", "excluded"] as const)("parks a zone in %s mode and restores the exact contour after saving", choice => {
    const draft = countingPreparation();
    draft.scope.instruction = rule;
    draft.sources[0].content_hash = area.source_sha256;
    draft.sources[0].pages = [1, 2];
    const pending = changePlanScope(draft, area.document_id, "zone");
    expect(blockerCodes(pending)).toContain("scope_zone_required");
    const drawn = changePlanAreas(pending, [area]);
    expect(blockerCodes(drawn)).not.toContain("scope_zone_required");
    const stored = takeoffPreparationSchema.parse(changePlanScope(drawn, area.document_id, choice));
    expect(planScopeChoice(stored.sources[0], stored.scope)).toBe(choice);
    expect(stored.scope.plan_areas).toEqual([]);
    expect(stored.sources[0].saved_plan_areas).toEqual([area]);
    const restored = changePlanScope(stored, area.document_id, "zone");
    expect(restored.scope.plan_areas).toEqual([area]);
    expect(restored.sources[0].saved_plan_areas).toBeUndefined();
    expect(planScopeChoice(restored.sources[0], restored.scope)).toBe("zone");
    expect(blockerCodes(restored)).not.toContain("scope_zone_required");
    restored.sources[0].content_hash = "b".repeat(64);
    expect(blockerCodes(restored)).toContain("scope_plan_area_revision");
    expect(drawn.sources[0].content_hash).toBe(area.source_sha256);
  });

  it("keeps a manual scope decision when an identical copy has a reviewed drawing type", () => {
    const source = { ...countingPreparation().sources[0], content_hash: area.source_sha256 };
    const reviewed = { ...source, document_id: "plan-b", drawing_view: { kind: "synoptique" as const, manual: true as const } };
    const draft = buildDeducedTakeoffPreparation({ sources: [source, reviewed], planSetId: "set-a" });
    expect(resolveDeducedPlanVersions(draft).sources.filter(plan => plan.active).map(plan => plan.document_id)).toEqual(["plan-b"]);
    const explicit = resolveDeducedPlanVersions(changePlanScope(draft, source.document_id, "whole"));
    expect(explicit.sources.every(plan => plan.active)).toBe(true);
    expect(blockerCodes(explicit)).toContain("source_duplicate");
    const drawn = resolveDeducedPlanVersions(changePlanAreas(draft, [area]));
    expect(drawn.scope.plan_areas).toEqual([area]);
    expect(blockerCodes(drawn)).toContain("source_duplicate");
  });

  it("keeps the user's correction of an AI proposal to a whole document", () => {
    const draft = countingPreparation();
    draft.sources[0].confirmed = false;
    const id = draft.sources[0].document_id;
    const next = applyDocumentRoles(draft, draft.sources, [
      { document_id: id, role: "measure", explanation: "Tout le plan" },
    ], new Set([id]))!;
    expect(next.sources[0].plan_scope).toBe("whole");
    expect(protectedRole(next, next.sources[0])).toBeTruthy();
    expect(applyDocumentRoles(next, next.sources, [
      { document_id: id, role: "zone", explanation: "Nouvelle proposition" },
    ])).toBeNull();
    expect(draft.sources[0].plan_scope).toBeUndefined();
  });

  it("requires a measurable view for automatic reading, even with an outline on a mixed sheet", () => {
    const draft = countingPreparation();
    draft.sources[0].drawing_view = { kind: "mixte" };
    draft.scope.plan_areas = [area];
    draft.measurement_method = { kind: "automatic", list_revision: 0 };
    expect(blockerCodes(draft)).toContain("scope_mixed_only");
    draft.sources[0].drawing_view = { kind: "implantation" };
    expect(blockerCodes(draft)).not.toContain("scope_mixed_only");
  });

  it("distingue le repérage accepté des cadres calibrés et maintient les références sans mesure", () => {
    const draft = countingPreparation();
    draft.measurement_method = { kind: "automatic", list_revision: 0 };
    const source = draft.sources[0];
    source.drawing_view = { kind: "mixte" };
    const sheet = { page: 1, width: 200, height: 100, reading: "combined" as const,
      zones: [25, 0].map((ratio, i) => ({ ratio, include: false, bounds: { x0: 100 * i, x1: 100 * i + 95, y0: 0, y1: 100 } })) };
    source.view_scales = { sha256: area.source_sha256, sheets: [sheet] };
    expect(takeoffPreparationSchema.parse(draft).sources[0].view_scales?.sheets).toEqual([sheet]);
    expect(zoneSheetSchema.safeParse(sheet).success).toBe(false);
    expect(blockerCodes(draft)).not.toContain("scope_mixed_only");
    source.content_hash = "b".repeat(64);
    expect(blockerCodes(draft)).toContain("scope_mixed_only");
    source.content_hash = area.source_sha256;
    expect(evaluateTakeoffPreparation(draft, { sealed: true }).blockers).toEqual([]);
    source.plan_scope = "reference";
    expect(blockerCodes(draft)).toContain("scope_reference_only");
    delete source.plan_scope;
    source.reviewed_views = [{ page: 1, kind: "coupe" }];
    expect(blockerCodes(draft)).toContain("scope_reference_only");
    for (const zones of [[], [sheet.zones[0], sheet.zones[0]], [{ ...sheet.zones[0], include: true }],
      [{ ...sheet.zones[0], ratio: -1 }], [{ ...sheet.zones[0], reference: { from: { x: 1, y: 1 }, to: { x: 73, y: 1 }, metres: .635 } }]]) {
      source.view_scales.sheets = [{ ...sheet, zones }];
      expect(takeoffPreparationSchema.safeParse(draft).success).toBe(false);
    }
  });

  it("refuses a reference-only count or an entirely excluded sheet without a written instruction", () => {
    const draft = countingPreparation();
    const source = draft.sources[0];
    source.drawing_view = { kind: "synoptique" };
    expect(blockerCodes(draft)).toContain("scope_reference_only");
    source.drawing_view = { kind: "implantation" };
    expect(blockerCodes(changePlanScope(draft, source.document_id, "reference"))).toContain("scope_reference_only");
    draft.scope.plan_areas = [{ ...area, mode: "exclude", outline: rectangleOutline({ x: 0, y: 0 }, { x: 1, y: 1 }) }];
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
  });

  it.each(["plan-0", "plan-z"])("does not collapse a zoned and a whole copy in either order (%s)", id => {
    const draft = countingPreparation();
    const source = draft.sources[0];
    source.content_hash = area.source_sha256;
    draft.scope.plan_areas = [area];
    draft.sources.push({ ...source, document_id: id, plan_scope: "whole" });
    const resolved = resolveDeducedPlanVersions(draft);
    expect(resolved.sources.every(plan => plan.active)).toBe(true);
    expect(resolved.scope.plan_areas).toEqual([area]);
    expect(blockerCodes(resolved)).toContain("source_duplicate");
  });

  it("accepts whole pages, exclusions and complementary views without duplicating contours", () => {
    const draft = countingPreparation();
    draft.scope.instruction = rule;
    const source = draft.sources[0];
    source.content_hash = area.source_sha256;
    const blocked = () => blockerCodes(draft).includes("scope_instruction_conflict");
    expect(blocked()).toBe(false);
    draft.scope.plan_areas = [{ ...area, mode: "exclude" }];
    expect(blocked()).toBe(false);
    draft.scope.plan_areas = [{ ...area, mode: "exclude", outline: rectangleOutline({ x: 0, y: 0 }, { x: 1, y: 1 }) }];
    expect(blocked()).toBe(true);
    draft.scope.plan_areas = [area];
    expect(evaluateTakeoffPreparation(draft, { sealed: true }).can_launch).toBe(true);
    source.pages = [];
    expect(blocked()).toBe(false);
    source.drawing_view = { kind: "mixte", pages: [{ page: 2, kind: "coupe" }] };
    expect(blocked()).toBe(false);
    draft.sources.push({ ...source, document_id: "plan-b", drawing_view: { kind: "synoptique" } });
    expect(blocked()).toBe(false);
    source.active = false;
    expect(blocked()).toBe(true);
    source.active = true;
    draft.scope.plan_areas.push({ ...area, id: "c85115f5-4024-4920-ad2d-241b14a30002", mode: "exclude" });
    expect(blocked()).toBe(true);
  });

  it.each([
    ["SS2 avec ECS uniquement", "levels", "SS1"],
    ["SS2 uniquement", "levels", "SS1"], ["R+1 uniquement", "levels", "R-1"],
    ["Zone 3 uniquement", "zones", "Z2"], ["ECS uniquement", "networks", "EFS"],
  ] as const)("blocks %s with a different explicit selection", (text, key, value) => {
    const draft = countingPreparation();
    draft.scope = { ...createEmptyTakeoffPreparation().scope, instruction: { mode: "filters", text },
      [key]: [value], confirmed: true };
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
  });

  it.each([
    ["Du RDC au R+3", ["RDC", "R+1", "R+2", "R+3"]],
    ["Du sous-sol 2 au R+2", ["SS2", "SS1", "RDC", "R+1", "R+2"]],
    ["Rez-de-chaussée à R+2", ["RDC", "R+1", "R+2"]],
    ["Du R+3 au RDC", ["R+2"]],
    ["R+1 à R+3", ["R+1", "R+2", "R+3"]],
  ] as const)("allows intermediate levels of %s without allowing floors outside it", (text, levels) => {
    const draft = countingPreparation();
    draft.scope = { ...createEmptyTakeoffPreparation().scope, instruction: { mode: "filters", text },
      levels: [...levels], confirmed: true };
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
    draft.scope.levels.push("R+4");
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
  });

  it("keeps levels of opposite sign distinct and recognizes equivalent labels", () => {
    const draft = countingPreparation();
    draft.scope.instruction = { mode: "filters", text: "R+1 uniquement" };
    draft.scope.exclusions = ["R-1"];
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
    draft.scope.instruction = { mode: "filters", text: "Sous-sol 2 uniquement" };
    draft.scope.levels = ["SS2"];
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
    draft.scope.exclusions = ["R-2"];
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
    draft.scope.exclusions = ["Tubes au SS2"];
    draft.scope.instruction = { mode: "filters", text: "EU et EV uniquement" };
    draft.scope.networks = ["EU", "EV"];
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
  });

  it("detects total occlusion by a concave exclusion, allowing a partially excluded inclusion", () => {
    const draft = countingPreparation();
    draft.scope.instruction = rule;
    const hole = { ...area, id: "c85115f5-4024-4920-ad2d-241b14a30002", mode: "exclude" as const,
      outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.3 }, { x: 0.3, y: 0.3 }, { x: 0.3, y: 1 }, { x: 0, y: 1 }] };
    draft.scope.plan_areas = [{ ...area, outline: rectangleOutline({ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }) }, hole];
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
    draft.scope.plan_areas = [area, hole];
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
  });

  it.each([0, 0.6])("keeps an interior island measurable despite an excluded perimeter (angle %s)", (angle) => {
    const draft = countingPreparation();
    draft.scope.instruction = rule;
    const frame = { ...area, id: "c85115f5-4024-4920-ad2d-241b14a30002", mode: "exclude" as const,
      outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.2 }, { x: 0.2, y: 0.2 },
        { x: 0.2, y: 0.4 }, { x: 1, y: 0.4 }, { x: 1, y: 1 }, { x: 0, y: 1 }] };
    const strip = { ...frame, id: "c85115f5-4024-4920-ad2d-241b14a30003",
      outline: rectangleOutline({ x: 0.35, y: 0 }, { x: 1, y: 1 }) };
    const blocked = () => {
      draft.scope.plan_areas = [area, frame, strip].map(region => ({ ...region, outline: region.outline.map(({ x, y }) => ({
        x: 0.5 + 0.5 * ((x - 0.5) * Math.cos(angle) - (y - 0.5) * Math.sin(angle)),
        y: 0.5 + 0.5 * ((y - 0.5) * Math.cos(angle) + (x - 0.5) * Math.sin(angle)),
      })) }));
      return blockerCodes(draft).includes("scope_instruction_conflict");
    };
    expect(blocked()).toBe(false);
    strip.outline = rectangleOutline({ x: 0.2, y: 0 }, { x: 1, y: 1 }).reverse();
    expect(blocked()).toBe(true);
  });

  it("checks the union of nine strips even when their individual areas exceed the included area in total", () => {
    const draft = countingPreparation();
    draft.scope.instruction = rule;
    const strips = Array.from({ length: 9 }, (_, i) => ({ ...area, mode: "exclude" as const,
      id: "c85115f5-4024-4920-ad2d-241b14a3001" + i,
      outline: rectangleOutline({ x: i / 10, y: 0 }, { x: (i + 1) / 10, y: 1 }) }));
    draft.scope.plan_areas = [{ ...area, outline: rectangleOutline({ x: 0, y: 0.1 }, { x: 0.9, y: 0.8 }) }, ...strips];
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
    strips[4].outline = rectangleOutline({ x: 0.401, y: 0 }, { x: 0.5, y: 1 });
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
  });

  it("can pass a sheet reference in an instruction, never as the only scope filter", () => {
    const draft = countingPreparation();
    const text = "Salle polyvalente selon A01. Prévoir ragréage P3.";
    draft.scope = { ...createEmptyTakeoffPreparation().scope, instruction: { mode: "filters", text },
      inclusions: ["Plan A01"], confirmed: true };
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
    draft.scope.lots = ["Sols souples"];
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
    expect(planReadingScope(draft.scope)).toMatchObject({ instruction: text, inclusions: [] });
  });

  it("requires a real filter, checks exclusions and withholds prices from the reading", () => {
    const draft = countingPreparation();
    draft.scope = { ...createEmptyTakeoffPreparation().scope, instruction: { ...rule, mode: "filters" },
      inclusions: [DEFAULT_DOSSIER_SCOPE_INCLUSION], confirmed: true };
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
    draft.scope.lots = ["Tous les lots"];
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
    draft.scope.lots = ["Plomberie"];
    expect(blockerCodes(draft)).not.toContain("scope_instruction_conflict");
    expect(planReadingScope(draft.scope)).toMatchObject({ instruction: rule.text, inclusions: [] });
    draft.scope.exclusions = ["plomberie"];
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
    draft.scope.exclusions = [];
    draft.scope.instruction = { mode: "filters", text: "Atelier à 150 €" };
    expect(planReadingScope(draft.scope)).not.toHaveProperty("instruction");
    expect(blockerCodes(draft)).toContain("scope_instruction_conflict");
  });
});

describe("takeoff preparation business admission", () => {
  it("preserves a contour on a deduplicated copy only when the retained bytes match", () => {
    const preparation = countingPreparation();
    const source = preparation.sources[0]!;
    const hash = "a".repeat(64);
    source.content_hash = hash;
    const alternate = { ...source, document_id: "plan-b", document_name: "Copie de la feuille.pdf", pages: [2] };
    preparation.sources.push(alternate);
    const area = { id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: alternate.document_id, source_sha256: hash,
      page: 2, label: "Local fictif", mode: "exclude" as const, outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.4, y: 0.9 }) };
    preparation.scope.plan_areas = [area];
    const resolved = resolveDeducedPlanVersions(preparation);
    expect(resolved.sources[0]).toMatchObject({ pages: [1, 2], active: true });
    expect(resolved.scope.plan_areas).toEqual([{ ...area, document_id: source.document_id }]);
    expect(evaluateTakeoffPreparation(resolved, { sealed: true }).can_launch).toBe(true);
    expect(preparation.scope.plan_areas).toEqual([area]);
  });

  it("pins a contour to sealed bytes and drops only omitted sheets on partial rereads", () => {
    const preparation = countingPreparation();
    const source = preparation.sources[0]!;
    const area = { id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: source.document_id, source_sha256: "a".repeat(64),
      page: 1, label: "Local fictif", mode: "exclude" as const, outline: rectangleOutline({ x: 0.2, y: 0.1 }, { x: 0.4, y: 0.9 }) };
    preparation.scope.plan_areas = [area];
    const seal = () => createTakeoffPreparationSnapshot({ preparation, revision: 1, confirmedBy: "metreur", confirmedAt: "2026-11-20T10:00:00Z" });
    expect(() => seal()).toThrow();
    source.content_hash = area.source_sha256;
    expect(seal().preparation.scope.plan_areas).toEqual([area]);
    expect(scopeForSelectedPlans(preparation.scope, [{ ...source, pages: [2] }]).plan_areas).toEqual([]);
    expect(scopeForSelectedPlans(preparation.scope, [{ ...source, content_hash: "b".repeat(64) }]).plan_areas).toEqual([area]);
    const currentPlan = { ...source, document_id: "plan-b", content_hash: "b".repeat(64), logical_document_id: "PLO-R2" };
    preparation.sources = [currentPlan, { ...source, active: false, selected_in_plan_set: true }];
    expect(seal().preparation.scope.plan_areas).toEqual([area]);
    expect(scopeForSelectedPlans(preparation.scope, preparation.sources).plan_areas).toEqual([]);
    preparation.sources[1]!.selected_in_plan_set = false;
    expect(() => seal()).toThrow();
    expect(createTakeoffPreparationProfile({ preparation, id: "plomberie", version: 1, name: "Profil plomberie" }).scope)
      .not.toHaveProperty("plan_areas");
  });

  it("requires each explicit confirmation and ignores inactive sources", () => {
    const confirmed = countingPreparation();
    confirmed.sources.push({ ...confirmed.sources[0], document_id: "plan-b", active: false, confirmed: false });
    const options = { requireExplicitConfirmations: true };
    expect(evaluateTakeoffPreparation(confirmed, options).can_launch).toBe(true);
    for (const [draft, code] of [
      [{ ...confirmed, sources: [{ ...confirmed.sources[0], confirmed: false }] }, "source_confirmation_required"],
      [{ ...confirmed, objective_confirmed: false }, "objective_confirmation_required"],
      [{ ...confirmed, scope: { ...confirmed.scope, confirmed: false } }, "scope_confirmation_required"],
      [{ ...confirmed, conventions: { ...confirmed.conventions, confirmed: false } }, "conventions_confirmation_required"],
      [{ ...confirmed, destination: { ...confirmed.destination, confirmed: false } }, "destination_confirmation_required"],
    ] satisfies [TakeoffPreparation, string][]) {
      const readiness = evaluateTakeoffPreparation(draft, options);
      expect(readiness.can_launch).toBe(false);
      expect(readiness.blockers.map((issue) => issue.code)).toEqual([code]);
    }
  });

  it("takes a plan without an index and leaves documentary assumptions unaccepted", () => {
    const plan = { ...countingPreparation().sources[0], revision: null, pages: [], confirmed: false, active: false };
    const preparation = buildDeducedTakeoffPreparation({ sources: [plan], planSetId: "set-a", lots: ["Plomberie"] });
    const snapshot = createTakeoffPreparationSnapshot({ preparation, revision: 1, confirmedBy: "metreur", confirmedAt: "2026-11-20T10:00:00Z" });
    expect(snapshot.preparation).toMatchObject({
      objective: "measure_all", objective_confirmed: false, provenance: { kind: "dossier", rule_version: 1, brief_context: { lots: ["Plomberie"] } },
      scope: { lots: [], exclusions: [], confirmed: false },
      sources: [{ revision: null, pages: [], active: true, confirmed: false }],
      conventions: { unit: null, unit_mode: "per_item", measurement_basis: "documentary_evidence", calibration: null, purchase: null },
      processing: { level: "C", provider: "chatgpt" },
      unknowns: [], destination: { kind: "analysis_only", estimate_version_id: null, reviewer: null },
    });
    expect(snapshot.readiness.reservations).toEqual([]);
  });

  it("keeps the reviewed drawing on exact copies, but never chooses between contradictory decisions", () => {
    const a = { ...countingPreparation().sources[0], document_id:"a", content_hash:"a".repeat(64), pages:[1] };
    const b = { ...a, document_id:"b", drawing_view:{kind:"synoptique" as const,manual:true as const} };
    const draft = buildDeducedTakeoffPreparation({ sources:[a,b], planSetId:"set-a" });
    expect(resolveDeducedPlanVersions(draft).sources.map(s => s.active)).toEqual([false,true]);
    draft.sources[0].drawing_view = {kind:"implantation", manual:true};
    const review = resolveDeducedPlanVersions(draft);
    expect(review.sources.every(s => s.active)).toBe(true);
    expect(evaluateTakeoffPreparation(review).blockers.some(b => b.code === "source_revision_conflict")).toBe(true);
    draft.sources[1].active = false;
    expect(resolveDeducedPlanVersions(draft).sources.map(s => s.active)).toEqual([true,false]);
  });

  it("keeps a recognised schematic over an unknown copy and cannot hide two indices behind a third copy", () => {
    const a = { ...countingPreparation().sources[0], document_id: "a", document_name: "Plan1.pdf", revision: null,
      drawing_view: { kind: "autre" as const }, content_hash: "a".repeat(64) };
    const b = { ...a, document_id: "b", document_name: "Synoptique EF.pdf", drawing_view: undefined };
    const draft = buildDeducedTakeoffPreparation({ sources: [a, b], planSetId: "set-a" });
    expect(resolveDeducedPlanVersions(draft).sources.map(s => s.active)).toEqual([false, true]);
    draft.sources[1].revision = "01";
    draft.sources.push({ ...b, document_id: "c", revision: "02" });
    const conflict = resolveDeducedPlanVersions(draft);
    expect(conflict.sources.every(s => s.active)).toBe(true);
    expect(evaluateTakeoffPreparation(conflict).blockers.some(b => b.code === "source_revision_conflict")).toBe(true);
  });

  it("keeps a confirmed scale on the retained copy and blocks incompatible scales", () => {
    const hash = "a".repeat(64);
    const a = { ...countingPreparation().sources[0], document_id: "a", content_hash: hash };
    const b = { ...a, document_id: "b", sheet_scales: { sha256: hash, pages: [{ page: 1, denominator: 100, basis: "confirmed" as const }] } };
    const draft = buildDeducedTakeoffPreparation({ sources: [a, b], planSetId: "set-a" });
    expect(resolveDeducedPlanVersions(draft).sources.find(s => s.active)?.sheet_scales).toEqual(b.sheet_scales);
    draft.sources[0].sheet_scales = { sha256: hash, pages: [{ page: 1, denominator: 50, basis: "confirmed" }] };
    const conflict = resolveDeducedPlanVersions(draft);
    expect(conflict.sources.every(s => s.active)).toBe(true);
    expect(evaluateTakeoffPreparation(conflict).blockers.some(b => b.code === "source_revision_conflict")).toBe(true);
  });

  it("retains every source identity while measuring identical plan bytes once", () => {
    const a = { ...countingPreparation().sources[0], document_id: "a", content_hash: "a".repeat(64), pages: [1] };
    const b = { ...a, document_id: "b", pages: [2] };
    const draft = buildDeducedTakeoffPreparation({ sources: [b, a], planSetId: "set-a" });
    const resolved = resolveDeducedPlanVersions(draft);
    expect(resolved.sources).toMatchObject([{ document_id: "b", active: false, alternate_of: "a" }, { document_id: "a", active: true, pages: [1, 2] }]);
    expect(draft.sources.every((source) => source.active)).toBe(true);
  });

  it.each([false, true])("retains distinct page identities after variant selection (extra revision: %s)", (extraRevision) => {
    const plan = countingPreparation().sources[0];
    const a = { ...plan, document_id: "a", logical_document_id: "PLO-R1", content_hash: "a".repeat(64) };
    const b = { ...plan, document_id: "b", document_name: "Plan distribution.pdf", logical_document_id: extraRevision ? "PLO-R1" : "plo-r1", content_hash: "b".repeat(64) };
    const c = { ...b, document_id: "c", document_name: "Détail installateur.pdf", content_hash: "c".repeat(64) };
    const draft = buildDeducedTakeoffPreparation({ sources: extraRevision ? [a, b, c] : [a, b], planSetId: "set-a" });
    const fingerprint = ({ document_id, content_hash }: typeof a) => ({ document_id, content_hash });
    draft.plan_revision_decisions = [{ left: fingerprint(a), right: fingerprint(b), choice: "distinct" }];
    if (extraRevision) draft.plan_revision_decisions.push({ left: fingerprint(b), right: fingerprint(c), choice: "left" });
    const resolved = resolveDeducedPlanVersions(draft);
    const active = resolved.sources.filter((source) => source.active);
    expect(active.map((source) => source.document_id)).toEqual(["a", "b"]);
    const [left, right] = active.map((source) => ({
      plan_file_id: source.document_id, content_hash: source.content_hash, logical_document_id: source.logical_document_id, file_name: source.document_name,
    }));
    expect(isSameDocument(left, right)).toBe(false);
    expect(resolveDeducedPlanVersions(takeoffPreparationSchema.parse(resolved))).toEqual(takeoffPreparationSchema.parse(resolved));
  });

  it("keeps exclusions when switching between plan sets", () => {
    const a = { ...countingPreparation().sources[0], document_id: "a" };
    const b = { ...a, document_id: "b" };
    const c = { ...a, document_id: "c", plan_set_id: "set-b" };
    const sources = [a, b, c];
    const initial = buildDeducedTakeoffPreparation({ sources, planSetId: "set-a" });
    initial.sources[1].active = false;
    const switched = buildDeducedTakeoffPreparation({ sources, saved: initial, planSetId: "set-b" });
    const restored = buildDeducedTakeoffPreparation({ sources, saved: switched, planSetId: "set-a" });
    expect(restored.sources.filter((source) => source.active).map((source) => source.document_id)).toEqual(["a"]);
  });

  it("blocks cyclic revision decisions even when another plan remains", () => {
    const source = countingPreparation().sources[0];
    const plans = ["a", "b", "c", "d"].map((id) => ({
      ...source, document_id: id, content_hash: id.repeat(64), logical_document_id: id === "d" ? "OTHER" : "P-101",
    }));
    const draft = buildDeducedTakeoffPreparation({ sources: plans, planSetId: "set-a" });
    const fingerprint = ({ document_id, content_hash }: typeof plans[number]) => ({ document_id, content_hash });
    draft.plan_revision_decisions = [[0, 1], [1, 2], [2, 0]].map(([left, right]) => ({
      left: fingerprint(plans[left]), right: fingerprint(plans[right]), choice: "left",
    }));
    const resolved = resolveDeducedPlanVersions(draft);
    expect(blockerCodes(resolved)).toContain("source_revision_conflict");
    expect(resolved.sources.filter(({ active }) => active)).toHaveLength(4);
  });

  it("preserves the legacy upload's selected page and the confirmed Ouest scope verbatim", () => {
    const previous = countingPreparation();
    previous.scope = { ...previous.scope, inclusions: [], zones: ["Ouest"], confirmed: true };
    const dossierPlan = previous.sources[0];
    const hash = "a".repeat(64);
    const upload = { ...dossierPlan, document_id: `upload:${hash}`, source_version: hash,
      pages: [3], page_count: 4, plan_set_id: null, file_path: null };
    previous.sources = [upload];
    const converted = buildDeducedTakeoffPreparation({
      sources: [dossierPlan], planSetId: "set-a", saved: takeoffPreparationSchema.parse(previous),
    });
    expect(converted.sources.find(({ document_id }) => document_id === upload.document_id)).toMatchObject({ active: true, pages: [3] });
    expect(converted.scope).toEqual(previous.scope);
    expect(evaluateTakeoffPreparation(converted).can_launch).toBe(false);
  });

  it("clears the scope confirmation when the conversion has to add the default inclusion", () => {
    const previous = countingPreparation();
    previous.scope = { ...previous.scope, lots: [], networks: [], levels: [], zones: [], inclusions: [], exclusions: ["RDC"], confirmed: true };
    const converted = buildDeducedTakeoffPreparation({ sources: previous.sources, planSetId: "set-a", saved: takeoffPreparationSchema.parse(previous) });
    expect(converted.scope).toMatchObject({ inclusions: ["Toutes les pages et tous les ouvrages des plans retenus"], exclusions: ["RDC"], confirmed: false });
  });

  it("round-trips the per-item measurement convention through a saved business profile", () => {
    const draft = buildDeducedTakeoffPreparation({ sources: countingPreparation().sources, planSetId: "set-a" });
    const profile = createTakeoffPreparationProfile({ preparation: draft, id: "profile-a", name: "Métré détaillé", version: 1 });
    expect(profile.conventions.unit_mode).toBe("per_item");
    const applied = applyTakeoffPreparationProfile(draft, JSON.parse(JSON.stringify(profile)));
    expect(applied.conventions.unit_mode).toBe("per_item");
    expect(blockerCodes(applied)).not.toContain("measure_all_conventions_invalid");
  });

  it("launches a combination on dimensioned plans with per-item units and keeps it in a profile", () => {
    const preparation = takeoffPreparationSchema.parse({
      ...countingPreparation(),
      objective: ["count", "measure_length"],
      conventions: { unit: null, unit_mode: "per_item", measurement_basis: "dimensioned", calibration: null, purchase: null, confirmed: true },
    });
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
    const profile = createTakeoffPreparationProfile({ preparation, id: "profile-mixed", name: "Comptage et longueurs", version: 1 });
    const applied = applyTakeoffPreparationProfile(countingPreparation(), JSON.parse(JSON.stringify(profile)));
    expect(applied).toMatchObject({ objective: ["count", "measure_length"], objective_confirmed: false,
      conventions: { unit: null, unit_mode: "per_item", confirmed: false } });
  });

  it("requires the prerequisites of each combined objective", () => {
    const preparation = takeoffPreparationSchema.parse({
      ...countingPreparation(),
      objective: ["measure_length", "compare_dpgf", "prepare_purchase"],
    });
    expect(blockerCodes(preparation)).toEqual(expect.arrayContaining([
      "unit_per_item_required", "calibration_required", "purchase_conventions_required",
    ]));
  });

  it("keeps all measurements and hypothetical estimates as dedicated modes", () => {
    for (const objective of [["count", "measure_all"], ["count", "estimate"], ["count", "count"]]) {
      expect(takeoffPreparationSchema.safeParse({ ...countingPreparation(), objective }).success).toBe(false);
    }
  });

  it("does not treat a proposal as a confirmed business decision", () => {
    const preparation = countingPreparation();
    preparation.objective_confirmed = false;
    preparation.scope.confirmed = false;
    preparation.sources[0].confirmed = false;
    expect(blockerCodes(preparation)).toEqual(expect.arrayContaining([
      "objective_confirmation_required", "scope_confirmation_required", "source_confirmation_required",
    ]));
  });

  it("rejects a unit incompatible with the requested geometry", () => {
    const preparation = countingPreparation();
    preparation.conventions.unit = "m";
    expect(blockerCodes(preparation)).toContain("unit_incompatible");
    preparation.objective = "measure_area";
    preparation.conventions.measurement_basis = "dimensioned";
    preparation.conventions.unit = "ml";
    expect(blockerCodes(preparation)).toContain("unit_incompatible");
    preparation.conventions.unit = "m²";
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
    preparation.conventions.unit = "mètres carrés";
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
    preparation.conventions.unit = "mètre linéaire";
    expect(blockerCodes(preparation)).toContain("unit_incompatible");
  });

  it("ties calibration to a retained page and refuses to reuse its scale on another page", () => {
    const preparation = countingPreparation();
    preparation.objective = "measure_length";
    preparation.conventions.unit = "m";
    preparation.conventions.measurement_basis = "calibrated";
    preparation.conventions.calibration = {
      document_id: "plan-a", page: 1, reference_length: 5,
      reference_unit: "m", measured_span: 230, measured_span_unit: "pdf_points",
    };
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
    preparation.sources[0].pages = [1, 2];
    expect(blockerCodes(preparation)).toContain("calibration_coverage_required");
    preparation.sources[0].pages = [2];
    expect(blockerCodes(preparation)).toContain("calibration_source_invalid");
  });

  it("preserves separate checked views in the draft, keeps other dossier pages and rejects conflicts", () => {
    const draft = countingPreparation();
    const source = draft.sources[0];
    const sha256 = "a".repeat(64);
    const zone = (x: number, ratio: number) => ({
      bounds: { x0: x, y0: 0, x1: x + 90, y1: 100 }, ratio, include: true,
      reference: { from: { x: x + 5, y: 10 }, to: { x: x + 77, y: 10 }, metres: ratio * 0.0254 },
    });
    const sheet = { page: 2, width: 200, height: 100, zones: [zone(0, 25), zone(100, 50)] };
    expect(zoneSheetSchema.safeParse({ ...sheet, zones: [zone(0, 25), zone(45, 50)] }).success).toBe(false);
    expect(zoneSheetSchema.safeParse({ ...sheet, zones: [{ ...zone(0, 25), ratio: 50 }] }).success).toBe(false);
    source.content_hash = sha256;
    source.pages = [1, 2];
    source.drawing_view = { kind: "implantation", scaleSheets: { sha256, sheets: [{ ...sheet, page: 3 }] } };
    source.view_scales = { sha256, sheets: [sheet] };
    const reopened = takeoffPreparationSchema.parse(draft).sources[0];
    expect(scaleBook(reopened)?.sheets.map(s => s.page)).toEqual([2, 3]);
    expect(reopened.view_scales?.sheets[0].zones.map(z => z.ratio)).toEqual([25, 50]);
    expect(reopened.drawing_view?.scaleSheets?.sheets).toHaveLength(1);
    draft.objective = "measure_length";
    draft.conventions.unit = "m";
    draft.conventions.measurement_basis = "calibrated";
    draft.conventions.calibration = { document_id: "plan-a", page: 1, reference_length: 5,
      reference_unit: "m", measured_span: 230, measured_span_unit: "pdf_points" };
    expect(blockerCodes(draft)).not.toContain("calibration_coverage_required");
    source.content_hash = "b".repeat(64);
    expect(blockerCodes(draft)).toContain("calibration_coverage_required");
    source.content_hash = sha256;
    draft.conventions.calibration.page = 2;
    expect(blockerCodes(draft)).toContain("calibration_source_invalid");
  });

  it("allows a pointed draft and requires its exact source bytes when confirming", () => {
    const preparation = countingPreparation();
    preparation.objective = "measure_length";
    preparation.conventions.unit = "m";
    preparation.conventions.measurement_basis = "calibrated";
    preparation.conventions.calibration = {
      document_id: "plan-a", page: 1, reference_length: 5, reference_unit: "m",
      measured_span: 230, measured_span_unit: "pdf_points",
      reference_line: { points: [{ x: 10, y: 20 }, { x: 240, y: 20 }], source_sha256: "a".repeat(64) },
    };
    const confirm = () => createTakeoffPreparationSnapshot({
      preparation, confirmedBy: "operator", confirmedAt: "2026-10-10T09:00:00Z", revision: 1,
    });
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
    expect(confirm).toThrow("Repointez la première cote sur la révision retenue.");
    preparation.sources[0].content_hash = "b".repeat(64);
    expect(confirm).toThrow("Repointez la première cote sur la révision retenue.");
    preparation.sources[0].content_hash = "a".repeat(64);
    expect(confirm().preparation.conventions.calibration?.reference_line?.points).toEqual([{ x: 10, y: 20 }, { x: 240, y: 20 }]);
  });

  it("refuses zero or missing calibration rather than inventing a measured quantity", () => {
    const preparation = countingPreparation();
    preparation.objective = "measure_area";
    preparation.conventions.unit = "m2";
    preparation.conventions.measurement_basis = "calibrated";
    expect(blockerCodes(preparation)).toContain("calibration_required");
    preparation.conventions.calibration = {
      document_id: "plan-a", page: 1, reference_length: 0,
      reference_unit: "m", measured_span: 10, measured_span_unit: "paper_mm",
    };
    expect(blockerCodes(preparation)).toContain("calibration_required");
    expect(takeoffPreparationSchema.safeParse(preparation).success).toBe(false);
  });

  it("saves partially answered calibration without converting unknown distances to zero", () => {
    const preparation = countingPreparation();
    preparation.objective = "measure_length";
    preparation.conventions.unit = "m";
    preparation.conventions.measurement_basis = "calibrated";
    preparation.conventions.calibration = {
      document_id: "plan-a", page: 1, reference_length: null,
      reference_unit: "m", measured_span: null, measured_span_unit: null,
    };
    const draft = takeoffPreparationSchema.parse(preparation);
    expect(draft.conventions.calibration?.reference_length).toBeNull();
    expect(draft.conventions.calibration?.measured_span).toBeNull();
    expect(blockerCodes(draft)).toContain("calibration_required");
  });

  it.each(["pdf_points", "paper_mm"] as const)("admits a calibration expressed in original PDF physical units: %s", (unit) => {
    const preparation = countingPreparation();
    preparation.objective = "measure_length";
    preparation.conventions.unit = "m";
    preparation.conventions.measurement_basis = "calibrated";
    preparation.conventions.calibration = {
      document_id: "plan-a", page: 1, reference_length: 5,
      reference_unit: "m", measured_span: 230, measured_span_unit: unit,
    };
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
  });

  it("retains old drafts with an unknown span unit while blocking calibrated measurement only", () => {
    const preparation = countingPreparation();
    const draft = takeoffPreparationSchema.parse({
      ...preparation,
      conventions: {
        ...preparation.conventions,
        calibration: {
          document_id: "plan-a", page: 1, reference_length: 5,
          reference_unit: "m", measured_span: 230,
        },
      },
    });
    expect(draft.conventions.calibration?.measured_span_unit).toBeNull();
    expect(evaluateTakeoffPreparation(draft).can_launch).toBe(true);
    draft.objective = "measure_length";
    draft.conventions.unit = "m";
    draft.conventions.measurement_basis = "calibrated";
    expect(blockerCodes(draft)).toContain("calibration_span_unit_required");
    expect(takeoffPreparationSchema.safeParse({ ...draft, conventions: {
      ...draft.conventions, calibration: { ...draft.conventions.calibration, measured_span_unit: "viewport_pixels" },
    } }).success).toBe(false);
  });

  it("launches a comparison without a DPGF under a reservation, and preserves independent counting eligibility", () => {
    const preparation = countingPreparation();
    preparation.objective = "compare_dpgf";
    const deferred = evaluateTakeoffPreparation(preparation);
    expect(deferred).toMatchObject({ can_launch: true, status: "ready_with_reservations",
      reservations: [{ code: "dpgf_missing", path: "sources",
        message: "Aucune DPGF dans la préparation : la lecture démarre et mesure les plans. La comparaison vient ensuite d’une DPGF importée : dans le tableau des postes, une fois sa liste de postes acceptée ; dans la revue d’une analyse, par la version de devis qui la porte." }] });
    expect(deferred.blockers).toEqual([]);
    preparation.sources.push({
      ...preparation.sources[0], document_id: "dpgf-a", logical_document_id: "DPGF",
      document_name: "DPGF.xlsx", kind: "dpgf", source_version: "dpgf:hash",
    });
    expect(evaluateTakeoffPreparation(preparation)).toMatchObject({ can_launch: true, status: "ready", reservations: [] });
  });

  it("retains an unknown source revision until a named person accepts the reservation", () => {
    const preparation = countingPreparation();
    preparation.sources[0].revision = null;
    expect(blockerCodes(preparation)).toContain("source_revision_unknown");
    preparation.unknowns.push({
      id: "source_revision:plan-a", question: "Indice non communiqué sur le plan reçu",
      impact: "reservation", status: "accepted", answer: "Utiliser la pièce reçue le 29/10, à contrôler avant devis",
      responsible: "Conducteur travaux", source_document_id: "plan-a", page: 1,
    });
    const readiness = evaluateTakeoffPreparation(preparation);
    expect(readiness.can_launch).toBe(true);
    expect(readiness.status).toBe("ready_with_reservations");
    expect(readiness.reservations[0].source_document_id).toBe("plan-a");
  });

  it("keeps two incompatible revisions out of the same analysis", () => {
    const preparation = countingPreparation();
    preparation.sources.push({
      ...preparation.sources[0], document_id: "plan-old", document_name: "Plomberie précédent.pdf",
      revision: "A", source_version: "old-hash",
    });
    expect(blockerCodes(preparation)).toContain("source_revision_conflict");
    preparation.sources[1].active = false;
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
    expect(preparation.sources[1].revision).toBe("A");
  });

  it("keeps the revision decision history without blocking when its source revision is now known", () => {
    const preparation = countingPreparation();
    preparation.sources[0].revision = null;
    preparation.unknowns.push({
      id: "source_revision:plan-a", question: "Quel indice retenir ?", impact: "reservation",
      status: "open", answer: null, responsible: null, source_document_id: "plan-a", page: null,
    });
    expect(blockerCodes(preparation)).toContain("unknown_unresolved");
    preparation.sources[0].revision = "B";
    expect(evaluateTakeoffPreparation(preparation).status).toBe("ready");
    expect(preparation.unknowns).toHaveLength(1);
  });

  it("rejects pages outside the actual document or duplicated pages", () => {
    const preparation = countingPreparation();
    preparation.sources[0].pages = [3];
    expect(blockerCodes(preparation)).toContain("source_pages_invalid");
    preparation.sources[0].pages = [1, 1];
    expect(blockerCodes(preparation)).toContain("source_pages_invalid");
  });

  it("does not allow accepting an essential unknown as a reservation", () => {
    const preparation = countingPreparation();
    preparation.unknowns.push({
      id: "height", question: "Quelle hauteur pour les colonnes ?", impact: "blocking",
      status: "accepted", answer: "À vérifier plus tard", responsible: "Responsable étude",
      source_document_id: "plan-a", page: 1,
    });
    expect(blockerCodes(preparation)).toContain("unknown_unresolved");
    preparation.unknowns[0].status = "answered";
    preparation.unknowns[0].answer = "Hauteur de 2,80 m confirmée sur coupe C01";
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(true);
  });

  it("requires a recorded answer and owner before considering an unknown treated", () => {
    const preparation = countingPreparation();
    preparation.unknowns.push({
      id: "supports", question: "Supports mutualisés ?", impact: "reservation",
      status: "accepted", answer: null, responsible: null,
      source_document_id: null, page: null,
    });
    expect(blockerCodes(preparation)).toContain("reservation_decision_required");
  });

  it("does not ignore an unresolved question that claims an unknown source revision id", () => {
    const preparation = countingPreparation();
    preparation.unknowns.push({
      id: "source_revision:missing", question: "Question sans référence valide", impact: "blocking",
      status: "open", answer: null, responsible: null, source_document_id: null, page: null,
    });
    expect(blockerCodes(preparation)).toContain("unknown_unresolved");
  });

  it("requires an explicit destination and target version for estimate review", () => {
    const preparation = countingPreparation();
    preparation.destination.kind = "estimate_review";
    preparation.destination.estimate_version_id = null;
    expect(blockerCodes(preparation)).toContain("destination_version_required");
    preparation.destination.estimate_version_id = "version-b";
    preparation.destination.confirmed = false;
    expect(blockerCodes(preparation)).toContain("destination_confirmation_required");
  });
});

describe("takeoff preparation snapshots and reusable profiles", () => {
  it("stores bounded AI acceptance provenance in the same snapshot without granting confirmation", () => {
    const preparation = countingPreparation();
    preparation.assistance = {
      provenance: {
        tenant_id: "tenant-a", project_id: "project-a", revision: 3,
        source_fingerprint: "sources-hash", preparation_fingerprint: "preparation-hash",
        generated_at: "2026-10-29T10:00:00Z", provider: "chatgpt", model: "selected-model",
        prompt_version: "takeoff_preparation_assistance_v1", token_count: 400,
        decisions_request_fingerprint: null, decisions_model: null,
      },
      accepted_proposal_ids: ["proposal:scope-lot"],
    };
    const snapshot = createTakeoffPreparationSnapshot({
      preparation, confirmedBy: "user-a", confirmedAt: "2026-10-29T10:02:00Z", revision: 4,
    });
    preparation.assistance.accepted_proposal_ids.push("proposal:another");
    expect(snapshot.preparation.assistance?.accepted_proposal_ids).toEqual(["proposal:scope-lot"]);
    preparation.scope.confirmed = false;
    expect(evaluateTakeoffPreparation(preparation).can_launch).toBe(false);
    expect(takeoffPreparationSchema.safeParse({
      ...preparation, assistance: { ...preparation.assistance, access_token: "must-not-persist" },
    }).success).toBe(false);
  });

  it("reuses a versioned profile without carrying sources, local zones, calibration or confirmations", () => {
    const preparation = countingPreparation();
    preparation.processing = { level: "C", provider: "chatgpt" };
    preparation.conventions.calibration = {
      document_id: "plan-a", page: 1, reference_length: 3,
      reference_unit: "m", measured_span: 200, measured_span_unit: "paper_mm",
    };
    const profile = createTakeoffPreparationProfile({ preparation, id: "profile-a", name: "Comptage plomberie", version: 2 });
    expect(profile).not.toHaveProperty("processing");
    const next = createEmptyTakeoffPreparation({ estimateVersionId: "version-new" });
    next.processing = { level: "B", provider: "gemini" };
    next.scope.levels = ["R+3"];
    const applied = applyTakeoffPreparationProfile(next, profile);
    expect(applied.profile).toEqual({ id: "profile-a", name: "Comptage plomberie", version: 2 });
    expect(applied.processing).toEqual({ level: "B", provider: "gemini" });
    expect(applied.scope.lots).toEqual(["Plomberie"]);
    expect(applied.scope.levels).toEqual(["R+3"]);
    expect(applied.scope.zones).toEqual([]);
    expect(applied.sources).toEqual([]);
    expect(applied.conventions.calibration).toBeNull();
    expect(applied.objective_confirmed).toBe(false);
    expect(applied.scope.confirmed).toBe(false);
    expect(applied.conventions.confirmed).toBe(false);
    expect(applied.destination.estimate_version_id).toBe("version-new");
    expect(evaluateTakeoffPreparation(applied).can_launch).toBe(false);
  });
});
