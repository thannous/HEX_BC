import {
  inspectCostingWorkbookColumns,
  type CostingWorkbookColumnInspection,
} from "@/lib/catalogue/costing-workbook";
import { excludeWorkbookRows, workbookExcludedRows, type WorkbookEdit } from "@/lib/catalogue/costing-workbook-edits";
import { applyWorkbookFileEdits, type CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";

/**
 * The sheet as the import screen reads it after a change (lot 7): the rows with the office's corrections, how their
 * header row reads, the rows left out and the rows sent. A change computes it once, before its state is set
 * (`previewWorkbookChanges`), and the render that shows that state is given the same objects back.
 */
export type WorkbookView = {
  mapped: CostingWorkbookRows;
  inspection: CostingWorkbookColumnInspection;
  /** The rows the import leaves out, and how many of them the file hid (`workbookExcludedRows`). */
  excluded: ReadonlySet<number>;
  hiddenExcluded: number;
  /** The rows sent: the excluded ones blanked. */
  rows: CostingWorkbookRows;
};

/** The answers of `compute` for its last two sets of arguments, compared one by one by identity. */
function lastAnswers<Args extends readonly unknown[], Result>(compute: (...args: Args) => Result): (...args: Args) => Result {
  const kept: Array<{ args: Args; result: Result }> = [];
  return (...args) => {
    const known = kept.find((entry) => entry.args.length === args.length && entry.args.every((arg, index) => Object.is(arg, args[index])));
    if (known) return known.result;
    const result = compute(...args);
    kept.unshift({ args, result });
    kept.length = Math.min(kept.length, 2);
    return result;
  };
}

/**
 * One reading of the sheet per change, for the screen that holds it: each step gives back its last answer when its
 * inputs are the same objects. Two answers are kept so that the render of the state on screen, which a question to
 * the office can put before the change, does not compute it again either.
 */
export function createWorkbookView() {
  const mapped = lastAnswers(applyWorkbookFileEdits);
  const inspect = lastAnswers((rows: CostingWorkbookRows, costingShape: boolean) => inspectCostingWorkbookColumns(rows, { costingShape }));
  const excluded = lastAnswers(workbookExcludedRows);
  const sent = lastAnswers(excludeWorkbookRows);
  return (
    base: CostingWorkbookRows,
    edits: readonly WorkbookEdit[],
    costingShape: boolean,
    own: ReadonlySet<number>,
    fileHidden: ReadonlySet<number>,
  ): WorkbookView => {
    const rows = mapped(base, edits);
    const inspection = inspect(rows, costingShape);
    const left = excluded(own, fileHidden, inspection.headerRow);
    return { mapped: rows, inspection, excluded: left.rows, hiddenExcluded: left.hidden, rows: sent(rows, left.rows, inspection.headerRow) };
  };
}
