import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { CostingWorkbookSupplierReferenceReport } from "@/lib/catalogue/costing-workbook-contract";

import { articleImportRecap, ImportRecapDialog, supplierImportRecap } from "./ImportRecap";

/**
 * The recap said before the main import (lot 4a): each line appears only when it applies, the duplicates are said
 * searched or not, and the counts are the import's own.
 */

const NARROW = (value: number) => value.toLocaleString("fr-FR");
const base = { articles: 3000, withoutFamily: 0, excludedRows: 0, corrections: 0 };

describe("articleImportRecap", () => {
  it("says only that the duplicates were not searched when nothing else applies", () => {
    const recap = articleImportRecap({ ...base, summary: { toExamine: 0, duplicates: null, flaggedDuplicates: 0, shown: null } });
    expect(recap.title).toBe(`Importer ${NARROW(3000)} articles en brouillon ?`);
    expect(recap.confirmLabel).toBe(`Importer ${NARROW(3000)} articles en brouillon`);
    expect(recap.lines).toEqual(["Doublons possibles : non cherchés"]);
    expect(recap.filters).toBeNull();
    expect(recap.closing).toBe("Les articles déjà au catalogue ne sont pas modifiés. Vous pourrez annuler cet import depuis « Imports récents ».");
  });

  it("lists what is left to examine, without family, set aside and corrected, each when it applies", () => {
    const recap = articleImportRecap({
      articles: 3000, withoutFamily: 40, excludedRows: 1, corrections: 12,
      summary: { toExamine: 120, duplicates: null, flaggedDuplicates: 0, shown: null },
    });
    expect(recap.lines).toEqual([
      "120 à examiner", "40 sans famille", "1 ligne écartée", "12 corrections appliquées", "Doublons possibles : non cherchés",
    ]);
    expect(articleImportRecap({ ...base, excludedRows: 5, corrections: 1, summary: null }).lines)
      .toEqual(["5 lignes écartées", "1 correction appliquée", "Doublons possibles : non cherchés"]);
  });

  it.each([
    [{ found: 0, searched: 3000 }, "Doublons possibles : aucun trouvé"],
    [{ found: 7, searched: 3000 }, "Doublons possibles : 7"],
    [{ found: 2, searched: 100 }, `Doublons possibles : 2 (recherche sur 100 sur ${NARROW(3000)} articles)`],
  ])("gives the count of a search that ran (%o)", (duplicates, line) => {
    expect(articleImportRecap({ ...base, summary: { toExamine: 0, duplicates, flaggedDuplicates: 0, shown: null } }).lines).toEqual([line]);
  });

  it("says how many of the rows set aside the file hid or filtered out in Excel", () => {
    expect(articleImportRecap({ ...base, excludedRows: 5, hiddenRows: 2, corrections: 0, summary: null }).lines)
      .toEqual(["5 lignes écartées, dont 2 masquées ou filtrées dans Excel", "Doublons possibles : non cherchés"]);
    expect(articleImportRecap({ ...base, excludedRows: 1, hiddenRows: 1, summary: null }).lines[0])
      .toBe("1 ligne écartée, dont 1 masquée ou filtrée dans Excel");
  });

  it("says the drafts still flagged once a correction dropped the search (B2)", () => {
    expect(articleImportRecap({ ...base, summary: { toExamine: 4, duplicates: null, flaggedDuplicates: 4, shown: null } }).lines)
      .toEqual(["4 à examiner", "Doublons possibles : 4 signalés, recherche à relancer"]);
  });

  it("says the search is to run again once a correction dropped it, with no draft left flagged (lot 4b)", () => {
    expect(articleImportRecap({ ...base, summary: { toExamine: 0, duplicates: null, flaggedDuplicates: 0, duplicatesDropped: true, shown: null } }).lines)
      .toEqual(["Doublons possibles : recherche à relancer"]);
  });

  it("says that the filters do not change the import while one is active", () => {
    expect(articleImportRecap({ ...base, summary: { toExamine: 0, duplicates: null, flaggedDuplicates: 0, shown: 120 } }).filters)
      .toBe(`Les filtres de l’aperçu ne changent pas l’import : les ${NARROW(3000)} articles proposés sont importés.`);
    expect(articleImportRecap({ ...base, articles: 1, summary: { toExamine: 0, duplicates: null, flaggedDuplicates: 0, shown: 0 } }).filters)
      .toBe("Les filtres de l’aperçu ne changent pas l’import : l’article proposé est importé.");
  });
});

describe("supplierImportRecap", () => {
  const report = (overrides: Partial<CostingWorkbookSupplierReferenceReport> = {}): CostingWorkbookSupplierReferenceReport => ({
    confirmed: false, to_import: 25, imported: 0, already_registered: 0, duplicates: 0, preview_token: "a".repeat(64), for_decision: [],
    ...overrides,
  });
  const decision = (reason: CostingWorkbookSupplierReferenceReport["for_decision"][number]["reason"], row: number) => ({ row, slot: 1, reason });

  it("says only what applies, with the tab's own last sentence", () => {
    const recap = supplierImportRecap({ report: report(), excludedRows: 0, corrections: 0, summary: null });
    expect(recap.title).toBe("Importer 25 références fournisseur ?");
    expect(recap.confirmLabel).toBe("Importer 25 références");
    expect(recap.lines).toEqual([]);
    expect(recap.closing).toBe("Les références déjà enregistrées ne sont pas modifiées. Vous pourrez annuler cet import depuis « Imports récents ».");
  });

  const decisions = [
    decision("supplier_not_found", 2), decision("ambiguous_article", 3),
    decision("article_to_create", 4), decision("article_to_create", 4),
    decision("conflicting_workbook_references", 5), decision("conflicting_workbook_references", 5),
    decision("price_source_reference", 6),
  ];

  it("names the cells of the report when the tab has not said its own counts yet", () => {
    const recap = supplierImportRecap({
      report: report({ to_import: 1, already_registered: 3, duplicates: 2, for_decision: decisions }), excludedRows: 2, corrections: 1, summary: null,
    });
    expect(recap.confirmLabel).toBe("Importer 1 référence");
    expect(recap.lines).toEqual([
      "2 références à examiner, non importées",
      "2 références attendent leurs articles à créer, non importées",
      "Codes fournisseur à départager : 2 références non importées",
      "1 source de prix, non importée",
      "3 références déjà enregistrées",
      // The tab's words: a repeated cell grouped with its pair, imported or not.
      "2 doublons identiques regroupés",
      "2 lignes écartées",
      "1 correction appliquée",
    ]);
  });

  it("takes the tab's counts: ignored cells apart, articles waited for, groups of codes (B3)", () => {
    const recap = supplierImportRecap({
      report: report({ to_import: 1, for_decision: decisions }), excludedRows: 0, corrections: 0,
      summary: { toExamine: 1, ignored: 1, waiting: 2, articlesToCreate: 1, conflictGroups: 1, conflictCells: 2, priceSources: 1 },
    });
    expect(recap.lines).toEqual([
      "1 référence à examiner, 1 ignorée, non importées",
      "2 références attendent 1 article à créer, non importées",
      "Codes fournisseur à départager : 1 (2 références non importées)",
      "1 source de prix, non importée",
    ]);
    expect(supplierImportRecap({
      report: report({ for_decision: decisions }), excludedRows: 0, corrections: 0,
      summary: { toExamine: 0, ignored: 2, waiting: 0, articlesToCreate: 0, conflictGroups: 0, conflictCells: 0, priceSources: 0 },
    }).lines).toEqual(["2 références ignorées, non importées"]);
  });
});

describe("ImportRecapDialog", () => {
  it("shows the lines, the filter sentence and the closing sentence, and confirms with the import's words", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const recap = articleImportRecap({ ...base, excludedRows: 2, summary: { toExamine: 0, duplicates: null, flaggedDuplicates: 0, shown: 120 } });
    render(<ImportRecapDialog recap={recap} open disabled={false} onOpenChange={vi.fn()} onConfirm={onConfirm} />);

    const dialog = within(screen.getByRole("alertdialog", { name: recap.title }));
    expect(within(dialog.getByRole("list", { name: "Avant l’import" })).getAllByRole("listitem").map((item) => item.textContent))
      .toEqual(["2 lignes écartées", "Doublons possibles : non cherchés"]);
    // Matched by its node: the matcher would see the narrow no-break space of « 3 000 » as a plain space.
    expect(dialog.getByText(/^Les filtres de l’aperçu ne changent pas l’import/).textContent).toBe(recap.filters);
    expect(dialog.getByText(recap.closing)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: recap.confirmLabel }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("does not confirm while the screen is busy", () => {
    const recap = articleImportRecap({ ...base, summary: null });
    render(<ImportRecapDialog recap={recap} open disabled onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole("button", { name: recap.confirmLabel })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revenir à l’aperçu" })).toBeEnabled();
  });
});
