"use client";

import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { CostingWorkbookSupplierReferenceReport } from "@/lib/catalogue/costing-workbook-contract";

import { importArticlesLabel, type ArticlePreviewSummary } from "./ArticlePreview";
import { formatCount, plural } from "./shared";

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

export function articleImportRecap({ articles, withoutFamily, excludedRows, corrections, summary }: Readonly<{
  /** The drafts the import creates: the preview's count, the one on the button. */
  articles: number;
  withoutFamily: number;
  excludedRows: number;
  corrections: number;
  summary: ArticlePreviewSummary | null;
}>): ImportRecap {
  const label = importArticlesLabel(articles);
  const lines: string[] = [];
  if (summary && summary.toExamine > 0) lines.push(`${formatCount(summary.toExamine)} à examiner`);
  if (withoutFamily > 0) lines.push(`${formatCount(withoutFamily)} sans famille`);
  if (excludedRows > 0) lines.push(count(excludedRows, "ligne écartée", "lignes écartées"));
  if (corrections > 0) lines.push(count(corrections, "correction appliquée", "corrections appliquées"));
  const duplicates = summary?.duplicates;
  if (!duplicates) {
    lines.push("Doublons possibles : non cherchés");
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

export function supplierImportRecap({ report, excludedRows, corrections }: Readonly<{
  report: CostingWorkbookSupplierReferenceReport;
  excludedRows: number;
  corrections: number;
}>): ImportRecap {
  const references = report.to_import;
  const byReason = { toCreate: 0, conflicts: 0, prices: 0, other: 0 };
  for (const { reason } of report.for_decision) {
    if (reason === "article_to_create") byReason.toCreate += 1;
    else if (reason === "conflicting_workbook_references") byReason.conflicts += 1;
    else if (reason === "price_source_reference") byReason.prices += 1;
    else byReason.other += 1;
  }
  const lines: string[] = [];
  if (byReason.other > 0) lines.push(`${count(byReason.other, "référence", "références")} à examiner, non ${plural(byReason.other, "importée", "importées")}`);
  if (byReason.toCreate > 0) {
    lines.push(`${count(byReason.toCreate, "référence", "références")} en attente de ${plural(byReason.toCreate, "son article", "leurs articles")} en brouillon`);
  }
  if (byReason.conflicts > 0) lines.push(`${count(byReason.conflicts, "référence", "références")} aux codes fournisseur à départager`);
  if (byReason.prices > 0) lines.push(`${count(byReason.prices, "source de prix", "sources de prix")}, non ${plural(byReason.prices, "importée", "importées")}`);
  if (report.already_registered > 0) lines.push(`${formatCount(report.already_registered)} déjà ${plural(report.already_registered, "enregistrée", "enregistrées")}`);
  if (report.duplicates > 0) lines.push(`${formatCount(report.duplicates)} en double dans le classeur, ${plural(report.duplicates, "importée", "importées")} une fois`);
  if (excludedRows > 0) lines.push(count(excludedRows, "ligne écartée", "lignes écartées"));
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
            <ul aria-label="Avant l’import" className="list-disc space-y-1 pl-5 text-sm">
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
