import { describe, expect, it } from "vitest";

import { buildAffaireFlowPanelModel, isDpgfSourceImported } from "@/components/affaires/AffaireFlowHierarchyPanel.model";
import type { AffaireHubDpgfSourceResult } from "@/lib/affaires/server";

// TI-670. The hub reads the newest `dpgf_imports` row of the affaire (`fetchAffaireHubDpgfSourceWithContext`
// orders by `created_at desc limit 1`), so a replaced DPGF is described by its latest import. The table below is
// every state that row can be in (`dpgf_imports.status` check constraint: pending, parsing, completed, failed),
// plus the absence of any import, and the badge each one must show on the DPGF card.
function source(importStatus: string, overrides: Partial<NonNullable<AffaireHubDpgfSourceResult>> = {}) {
  return {
    importId: "11111111-1111-4111-8111-111111111111", filename: "dpgf.xlsx", sourceFormat: "xlsx", importStatus,
    mappingStatus: null, importedAt: "2026-11-11T10:00:00.000Z", mappingUpdatedAt: null, parseMode: null, rowCount: 12,
    mappedRowCount: 0, ...overrides,
  } as NonNullable<AffaireHubDpgfSourceResult>;
}

describe("isDpgfSourceImported, the « Importée » badge of the DPGF card", () => {
  it.each([
    ["no import at all: a document only classified DPGF", null, false],
    ["import recorded, not started", source("pending"), false],
    ["import in progress", source("parsing"), false],
    ["import failed", source("failed"), false],
    ["import completed", source("completed"), true],
    ["import completed, mapping still to validate", source("completed", { mappingStatus: "pending", mappedRowCount: 0 }), true],
    ["a status the constraint does not know", source("unknown"), false],
  ] as const)("%s", (_state, dpgfSource, imported) => {
    expect(isDpgfSourceImported(dpgfSource)).toBe(imported);
  });
});

describe("buildAffaireFlowPanelModel, the next action, the other ways on and the blockers", () => {
  const suggest = (actionId: string, intent: string, label: string) => ({ actionId, intent, label });
  const plan = { detectedCategory: "plans", classificationStatus: "classified", confidence: 0.9, issues: [] };
  const critical = { code: "missing_dpgf", label: "DPGF", severity: "critical" };
  const structure = suggest("generate-structure", "generate_structure", "Générer la structure du devis");
  it.each([
    ["an empty dossier", {}, null, [], []],
    ["a piece to review", { documents: [{ ...plan, classificationStatus: "ambiguous" }] }, "review-intake-fallback", [], []],
    ["a critical missing piece, said by the action alone", { documents: [plan], missingPieces: [critical] }, "missing-intake-fallback", [], []],
    ["an optional missing piece", { documents: [plan], missingPieces: [{ ...critical, severity: "warning" }], suggestions: [structure] },
      "manual-estimate", ["generate-structure"], []],
    ["a brief to confirm", { documents: [plan], briefDraft: { status: "a_confirmer" } }, "confirm-brief-fallback", [], []],
    ["a linked DPGF ready for an empty draft", { documents: [plan], dpgfSource: source("completed", { mappedRowCount: 5 }) },
      "import-dpgf-base", ["manual-estimate"], []],
    ["a structure to generate beside plan gaps", { documents: [plan], suggestions: [structure], plansSummary: { exceptionCount: 2 } },
      "generate-structure", ["manual-estimate"], ["2 écarts majeurs sur les métrés"]],
  ])("%s", (_state, given, primary, aides, blockers) => {
    const { suggestions, plansSummary, dpgfSource, ...workspace } = given as Record<string, unknown>;
    const model = buildAffaireFlowPanelModel({ projectId: "p", currentVersion: { id: "v", status: "draft" }, dpgfSource, plansSummary,
      cockpitSuggestions: suggestions, intakeWorkspace: { documents: [], missingPieces: [], ...workspace } } as never);
    expect([model.primaryAction?.key ?? null, model.aides.map(({ key }) => key), model.blockers]).toEqual([primary, aides, blockers]);
    expect(model.showEmptyUploadCard).toBe(Object.keys(given).length === 0);
  });
});
