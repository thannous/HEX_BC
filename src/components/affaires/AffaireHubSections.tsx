"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { ChevronLeftIcon, ChevronRightIcon, FileIcon, FileTextIcon, PlusIcon } from "lucide-react";

import type {
  AffaireHubDpgfSourceResult,
  AffaireHubSummaryResult,
  AffaireHubTimelineResult,
} from "@/lib/affaires/server";
import { formatDay, formatDecimal, formatPercent } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import { EmptyState } from "@/components/layout/empty-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard } from "@/components/ui/register-card";

import { AffaireVersionsTable } from "./AffaireVersionsTable";
import { missingPricesLabel } from "./missing-prices";

export function getEstimateMarginSettingsHref(versionId: string) {
  return `/dashboard/estimates/${versionId}/edit?openSettings=margin`;
}

export function FinancialSummaryCard({
  summary,
  canEditMargin,
  missingPrices = 0,
}: {
  summary: AffaireHubSummaryResult;
  canEditMargin: boolean;
  /** Purchase prices the current version lacks: its margin is then not shown, their count is. */
  missingPrices?: number;
}) {
  const { currentVersion, acceptedVersion, lineCount } = summary;

  if (currentVersion === null) return null;

  const currentAccepted = acceptedVersion?.id === currentVersion.id && currentVersion.status === "accepted"
    && acceptedVersion.totalHtCents === currentVersion.totalHtCents;

  // As on the overview: an estimate without a line has no total yet, a dash instead of 0,00 €.
  const priced = lineCount > 0 || currentVersion.totalHtCents !== 0;

  // Lot 2, sous-lot 2.5 : marge `null` = indisponible (v3 sans gel frais), jamais lue comme 0 %.
  const marginPct = currentVersion.marginPercent;
  const marginTone = marginPct === null || (marginPct < 15 && lineCount === 0) ? "default"
    : marginPct >= 25 ? "success" : marginPct >= 15 ? "default" : "danger";

  return (
    <div id="financial" className="animate-fade-in stagger-3 scroll-mt-24">
      <RegisterCard title="Résumé financier"
        actions={canEditMargin && currentVersion.marginMultiplier !== null ? (
          <Link href={getEstimateMarginSettingsHref(currentVersion.id)} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Modifier la marge
          </Link>
        ) : undefined}>
        <KeyFigureGrid label="Résumé financier">
          <KeyFigure label={`Total HT · V${currentVersion.versionNumber}`} value={priced ? formatEUR(currentVersion.totalHtCents) : null}
            note={[priced ? null : "Aucune ligne chiffrée", currentAccepted ? "Dernière acceptée" : null].filter(Boolean).join(" · ") || undefined} />
          {currentAccepted ? null : <KeyFigure label="Dernière acceptée" value={acceptedVersion ? formatEUR(acceptedVersion.totalHtCents) : null}
            note={acceptedVersion ? `V${acceptedVersion.versionNumber}` : undefined} />}
          <KeyFigure label="Marge" tone={marginTone}
            value={marginPct === null || missingPrices > 0 ? null : formatPercent(marginPct)}
            note={[
              missingPrices > 0 ? missingPricesLabel(missingPrices) : marginPct === null ? "Indisponible" : null,
              currentVersion.marginMultiplier === null || missingPrices > 0 ? null : `Coeff. ${formatDecimal(currentVersion.marginMultiplier, 3)}`,
            ].filter(Boolean).join(" · ") || undefined} />
          <KeyFigure label="Lignes" value={lineCount} />
        </KeyFigureGrid>
      </RegisterCard>
    </div>
  );
}

export function VersionTimelineCard({
  timeline,
  projectId,
  currentVersionId,
  acceptedVersionId,
  errorMessage,
}: {
  timeline: AffaireHubTimelineResult | null;
  projectId: string;
  currentVersionId: string | null;
  acceptedVersionId: string | null;
  errorMessage?: string;
}) {
  if (timeline === null) {
    return (
      <RegisterCard title="Versions">
        <Alert variant="warning">{errorMessage ?? "Historique des versions non chargé. Rechargez la page."}</Alert>
      </RegisterCard>
    );
  }

  const { items, pagination } = timeline;
  const pageHref = (page: number) => `/dashboard/affaires/${projectId}?timelinePage=${page}`;

  return (
    <RegisterCard title="Versions" flush={items.length > 0} fact={`${pagination.total_count} version${pagination.total_count !== 1 ? "s" : ""}`}
      footer={pagination.total_pages > 1 ? (
        <nav aria-label="Pagination des versions" className="flex w-full items-center justify-between gap-2">
          <span className="typo-meta">Page {pagination.page}/{pagination.total_pages}</span>
          <div className="flex gap-2">
            {pagination.has_prev ? (
              <Link href={pageHref(pagination.page - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                <ChevronLeftIcon aria-hidden="true" />Précédente
              </Link>
            ) : <Button variant="outline" size="sm" disabled leftIcon={<ChevronLeftIcon aria-hidden="true" />}>Précédente</Button>}
            {pagination.has_next ? (
              <Link href={pageHref(pagination.page + 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Suivante<ChevronRightIcon aria-hidden="true" />
              </Link>
            ) : <Button variant="outline" size="sm" disabled rightIcon={<ChevronRightIcon aria-hidden="true" />}>Suivante</Button>}
          </div>
        </nav>
      ) : undefined}>
      {items.length === 0 ? (
        <EmptyState variant="plain" icon={<FileTextIcon aria-hidden="true" />} title="Aucune version"
          action={
            <Link href={`/dashboard/estimates/new?projectId=${projectId}`} className={buttonVariants({ variant: "outline" })}>
              <PlusIcon aria-hidden="true" />Démarrer
            </Link>
          } />
      ) : (
        // A version opens its estimate page (status, send, acceptance), even as a draft: the editor sits one click
        // further, and « Éditer Vn » leads there directly (TI-691).
        <AffaireVersionsTable versions={items} currentVersionId={currentVersionId} acceptedVersionId={acceptedVersionId} showAuthor />
      )}
    </RegisterCard>
  );
}

const IMPORT_STATUS_LABEL: Record<string, string> = {
  pending: "En attente",
  parsing: "En cours",
  completed: "Terminé",
  failed: "Erreur",
};

const MAPPING_STATUS_LABEL: Record<string, string> = {
  draft: "Brouillon",
  validated: "Validé",
  applied: "Appliqué",
  archived: "Archivé",
};

export function DpgfSourceCard({
  dpgfSource,
  errorMessage,
  onStartImport,
}: {
  dpgfSource: AffaireHubDpgfSourceResult;
  errorMessage?: string;
  onStartImport?: () => void;
}) {
  return (
    <div id="dpgf" className="scroll-mt-24">
      <RegisterCard title="Source DPGF">
        {errorMessage ? (
          <Alert variant="warning">{errorMessage}</Alert>
        ) : dpgfSource === null ? (
          <EmptyState variant="plain" icon={<FileIcon aria-hidden="true" />} title="Importez la DPGF pour préremplir le devis."
            action={onStartImport ? <Button variant="outline" onClick={onStartImport}>Importer la DPGF</Button> : undefined} />
        ) : (
          <div className="space-y-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground"><OneLine>{dpgfSource.filename}</OneLine></p>
              <p className="mt-1 text-xs text-muted-foreground">
                {dpgfSource.sourceFormat.toUpperCase()} &middot;{" "}
                {dpgfSource.rowCount} lignes &middot; Importé le{" "}
                {formatDay(dpgfSource.importedAt)}
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Badge variant={dpgfSource.importStatus === "completed" ? "success" : "neutral"}>
                Import : {IMPORT_STATUS_LABEL[dpgfSource.importStatus] ?? dpgfSource.importStatus}
              </Badge>
              {dpgfSource.mappingStatus !== null && (
                <Badge variant={dpgfSource.mappingStatus === "validated" ? "success" : "neutral"}>
                  Colonnes : {MAPPING_STATUS_LABEL[dpgfSource.mappingStatus] ?? dpgfSource.mappingStatus}
                </Badge>
              )}
            </div>
            {onStartImport ? (
              <div className="flex flex-col gap-4 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">
                  Le devis reste inchangé jusqu’à la confirmation.
                </p>
                <Button variant="outline" className="shrink-0" onClick={onStartImport}>
                  Reprendre l&apos;import
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </RegisterCard>
    </div>
  );
}
