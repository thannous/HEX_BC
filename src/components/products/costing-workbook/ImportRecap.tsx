"use client";

import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { CostingWorkbookSupplierReferenceReport } from "@/lib/catalogue/costing-workbook-contract";

import { importArticlesLabel, type ArticlePreviewSummary } from "./ArticlePreview";
import { formatCount, plural } from "./shared";
import type { SupplierReviewSummary } from "./SupplierReferenceReview";

/**
 * What the main import of either tab will do, said before it is sent (lot 4a): every count comes from the
 * preview the import confirms and from the rows it sends (lines set aside, corrections), never from what the
 * table happens to show.
 */

export type ImportRecap = {
  title: string;
  confirmLabel: string;
  /** Only the lines that apply. */
  lines: string[];
  /** Said when a filter or a search narrows the preview. */
  filters: string | null;
  closing: string;
};

const count = (value: number, one: string, many: string) => `${formatCount(value)} ${plural(value, one, many)}`;
const UNDO = "Vous pourrez annuler cet import depuis « Imports récents ».";
const notImported = (value: number) => `non ${plural(value, "importée", "importées")}`;
/** The rows set aside, with those the file itself hid or filtered out in Excel. */
const excludedLine = (excluded: number, hidden: number) => count(excluded, "ligne écartée", "lignes écartées")
  + (hidden > 0 ? `, dont ${formatCount(hidden)} ${plural(hidden, "masquée ou filtrée", "masquées ou filtrées")} dans Excel` : "");

export function articleImportRecap({ articles, withoutFamily, excludedRows, hiddenRows = 0, corrections, summary }: Readonly<{
  /** The drafts the import creates: the preview's count, the one on the button. */
  articles: number;
  withoutFamily: number;
  excludedRows: number;
  /** Among them, the rows hidden or filtered out in Excel that the file left out. */
  hiddenRows?: number;
  corrections: number;
  summary: ArticlePreviewSummary | null;
}>): ImportRecap {
  const label = importArticlesLabel(articles);
  const lines: string[] = [];
  if (summary && summary.toExamine > 0) lines.push(`${formatCount(summary.toExamine)} à examiner`);
  if (withoutFamily > 0) lines.push(`${formatCount(withoutFamily)} sans famille`);
  if (excludedRows > 0) lines.push(excludedLine(excludedRows, hiddenRows));
  if (corrections > 0) lines.push(count(corrections, "correction appliquée", "corrections appliquées"));
  const duplicates = summary?.duplicates;
  const flagged = summary?.flaggedDuplicates ?? 0;
  if (!duplicates && flagged > 0) {
    // A correction made after the search (« C'est cet article » is one) drops it; the drafts it flagged stay so.
    lines.push(`Doublons possibles : ${count(flagged, "signalé", "signalés")}, recherche à relancer`);
  } else if (!duplicates) {
    lines.push(summary?.duplicatesDropped ? "Doublons possibles : recherche à relancer" : "Doublons possibles : non cherchés");
  } else {
    const found = duplicates.found === 0 ? "aucun trouvé" : formatCount(duplicates.found);
    const partial = duplicates.searched < articles
      ? ` (recherche sur ${formatCount(duplicates.searched)} sur ${count(articles, "article", "articles")})` : "";
    lines.push(`Doublons possibles : ${found}${partial}`);
  }
  return {
    title: `${label} ?`,
    confirmLabel: label,
    lines,
    filters: summary?.shown === null || summary?.shown === undefined ? null
      : `Les filtres de l’aperçu ne changent pas l’import : ${articles === 1
        ? "l’article proposé est importé" : `les ${formatCount(articles)} articles proposés sont importés`}.`,
    closing: `Les articles déjà au catalogue ne sont pas modifiés. ${UNDO}`,
  };
}

/**
 * The references recap, in the units of the tab (`summary`, what the tab shows): cells to examine and those
 * ignored, references and the articles they wait for, groups of codes as the menu counts them. Without it (the
 * tab not drawn yet), the report's cells, each unit named.
 */
export function supplierImportRecap({ report, excludedRows, hiddenRows = 0, corrections, summary }: Readonly<{
  report: CostingWorkbookSupplierReferenceReport;
  excludedRows: number;
  hiddenRows?: number;
  corrections: number;
  summary: SupplierReviewSummary | null;
}>): ImportRecap {
  const references = report.to_import;
  const cells = { toExamine: 0, waiting: 0, conflictCells: 0, priceSources: 0 };
  for (const { reason } of report.for_decision) {
    if (reason === "article_to_create") cells.waiting += 1;
    else if (reason === "conflicting_workbook_references") cells.conflictCells += 1;
    else if (reason === "price_source_reference") cells.priceSources += 1;
    else cells.toExamine += 1;
  }
  const { toExamine, ignored, waiting, conflictCells, priceSources } = summary ?? { ...cells, ignored: 0 };
  const lines: string[] = [];
  if (toExamine > 0 || ignored > 0) {
    const parts = [
      ...(toExamine > 0 ? [`${count(toExamine, "référence", "références")} à examiner`] : []),
      ...(ignored > 0 ? [toExamine > 0 ? count(ignored, "ignorée", "ignorées") : count(ignored, "référence ignorée", "références ignorées")] : []),
    ];
    lines.push(`${parts.join(", ")}, ${notImported(toExamine + ignored)}`);
  }
  if (waiting > 0) {
    const articles = summary ? ` ${count(summary.articlesToCreate, "article à créer", "articles à créer")}` : " leurs articles à créer";
    lines.push(`${formatCount(waiting)} ${plural(waiting, "référence attend", "références attendent")}${articles}, ${notImported(waiting)}`);
  }
  if (conflictCells > 0) {
    const conflictText = `${count(conflictCells, "référence", "références")} ${notImported(conflictCells)}`;
    lines.push(`Codes fournisseur à départager : ${summary ? `${formatCount(summary.conflictGroups)} (${conflictText})` : conflictText}`);
  }
  if (priceSources > 0) lines.push(`${count(priceSources, "source de prix", "sources de prix")}, ${notImported(priceSources)}`);
  if (report.already_registered > 0) lines.push(count(report.already_registered, "référence déjà enregistrée", "références déjà enregistrées"));
  // The tab's own words: a double is a repeated cell grouped with its pair, whether that pair is imported or not.
  if (report.duplicates > 0) lines.push(count(report.duplicates, "doublon identique regroupé", "doublons identiques regroupés"));
  if (excludedRows > 0) lines.push(excludedLine(excludedRows, hiddenRows));
  if (corrections > 0) lines.push(count(corrections, "correction appliquée", "corrections appliquées"));
  return {
    title: `Importer ${count(references, "référence fournisseur", "références fournisseur")} ?`,
    confirmLabel: `Importer ${formatCount(references)} ${references > 1 ? "références" : "référence"}`,
    lines,
    filters: null,
    closing: `Les références déjà enregistrées ne sont pas modifiées. ${UNDO}`,
  };
}

export function ImportRecapDialog({ recap, open, disabled, onOpenChange, onConfirm }: Readonly<{
  recap: ImportRecap | null;
  open: boolean;
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}>) {
  return (
    <AlertDialog open={open && recap !== null} onOpenChange={onOpenChange}>
      {recap ? (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{recap.title}</AlertDialogTitle>
          </AlertDialogHeader>
          {recap.lines.length > 0 ? (
            <ul aria-label="Avant l’import" className="list-disc space-y-1 pl-6 text-sm">
              {recap.lines.map((line) => <li key={line}>{line}</li>)}
            </ul>
          ) : null}
          {recap.filters ? <p className="text-sm font-medium">{recap.filters}</p> : null}
          <AlertDialogDescription>{recap.closing}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Revenir à l’aperçu</AlertDialogCancel>
            <Button disabled={disabled} onClick={onConfirm}>{recap.confirmLabel}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      ) : null}
    </AlertDialog>
  );
}
