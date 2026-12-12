"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { ArrowRightIcon } from "lucide-react";

import { formatEUR } from "@/lib/money";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import type { AffaireDenseExpandData } from "@/app/dashboard/affaires/_actions/dense-table-expand";
import styles from "./AffairesList.module.css";
import { formatAffaireListDate } from "./AffaireRowActions";
import type { AffaireListItem } from "./types";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const VERSION_STATUS_LABEL: Record<string, string> = {
  draft: "Brouillon",
  sent: "Envoyé",
  accepted: "Accepté",
  archived: "Archivé",
};

const IMPORT_STATUS: Record<string, { label: string; variant: BadgeVariant }> = {
  done: { label: "Importé", variant: "success" },
  running: { label: "En cours", variant: "info" },
  failed: { label: "Échec", variant: "danger" },
};

const MAPPING_STATUS: Record<string, { label: string; variant: BadgeVariant }> = {
  mapped: { label: "Mappé", variant: "success" },
  partial: { label: "Partiel", variant: "warning" },
  unmapped: { label: "Non mappé", variant: "neutral" },
};

/**
 * The expanded row adds information to the list. Its separate read can return a different version or amount.
 * The margin, line count, accepted total and DPGF file remain exclusive to expert mode.
 */
export function AffaireListRowDetails({
  data,
  item,
  expert,
}: Readonly<{
  data: AffaireDenseExpandData;
  item: AffaireListItem;
  expert: boolean;
}>) {
  const { summary, dpgfSource } = data;
  const { projectId, projectName, versionCount } = item;
  const current = summary.currentVersion;
  const accepted = summary.acceptedVersion;

  const figures: DefinitionItem[] = [{ term: "Versions", value: versionCount }];
  if (current) {
    const sameVersion = item.hasCurrentVersion && item.currentVersionId === current.id
      && item.currentVersionNumber === current.versionNumber && item.currentStatus === current.status;
    if (!sameVersion) {
      figures.push({ term: "Version courante", value: `V${current.versionNumber} · ${VERSION_STATUS_LABEL[current.status] ?? current.status}` });
    }
    if (!sameVersion || current.totalHtCents !== item.currentTotalHtCents || !item.currentCurrency) {
      figures.push({ term: "Total HT", value: formatEUR(current.totalHtCents) });
    }
    if (expert) {
      figures.push(
        { term: "Marge", value: current.marginPercent === null ? "indisponible" : `${current.marginPercent.toFixed(1)} %` },
        { term: "Lignes", value: summary.lineCount },
      );
    }
    if (accepted) {
      const acceptedShown = sameVersion && accepted.id === item.acceptedVersionId && accepted.versionNumber === item.acceptedVersionNumber
        && (accepted.id !== current.id || current.status === "accepted");
      const sameTotal = accepted.id === current.id && accepted.totalHtCents === current.totalHtCents;
      if (!acceptedShown || (expert && !sameTotal)) {
        figures.push({
          term: "Version acceptée",
          value: expert ? `V${accepted.versionNumber} · ${formatEUR(accepted.totalHtCents)}` : `V${accepted.versionNumber}`,
        });
      }
    }
  }

  const importStatus = dpgfSource
    ? IMPORT_STATUS[dpgfSource.importStatus] ?? { label: dpgfSource.importStatus, variant: "neutral" as const }
    : null;
  const mappingStatus = dpgfSource?.mappingStatus
    ? MAPPING_STATUS[dpgfSource.mappingStatus] ?? { label: dpgfSource.mappingStatus, variant: "neutral" as const }
    : null;

  return (
    <div className={styles.details}>
      <section aria-labelledby={`affaire-${projectId}-figures`}>
        <h3 id={`affaire-${projectId}-figures`} className="typo-meta">Résumé financier</h3>
        <DefinitionList items={figures} />
        {!current && item.hasCurrentVersion ? <p className={styles.detailsNote}>Aucun chiffrage en cours</p> : null}
      </section>
      <section aria-labelledby={`affaire-${projectId}-dpgf`}>
        <h3 id={`affaire-${projectId}-dpgf`} className="typo-meta">Source DPGF</h3>
        {dpgfSource && !expert ? (
          <p className={styles.detailsNote}>DPGF importée</p>
        ) : dpgfSource ? (
          <DefinitionList
            items={[
              { term: "Fichier", value: dpgfSource.filename, mono: false },
              { term: "Format", value: dpgfSource.sourceFormat },
              { term: "Lignes source", value: dpgfSource.rowCount },
              ...(importStatus ? [{
                term: "Import",
                mono: false,
                value: <Badge variant={importStatus.variant} size="sm">{importStatus.label}</Badge>,
              }] : []),
              ...(mappingStatus ? [{
                term: "Mapping",
                mono: false,
                value: <Badge variant={mappingStatus.variant} size="sm">{mappingStatus.label}</Badge>,
              }] : []),
              { term: "Importé le", value: formatAffaireListDate(dpgfSource.importedAt) },
            ]}
          />
        ) : (
          <p className={styles.detailsNote}>Aucune DPGF importée</p>
        )}
      </section>
      <nav aria-label={`Actions rapides de ${projectName}`} className={styles.detailsLinks}>
        <h3 className="typo-meta">Actions rapides</h3>
        <Link href={`/dashboard/affaires/${projectId}`} className="journey-text-action">
          Ouvrir l’affaire<ArrowRightIcon size={14} aria-hidden="true" />
        </Link>
        {current ? (
          <Link
            href={current.status === "draft" ? `/dashboard/estimates/${current.id}/edit` : `/dashboard/estimates/${current.id}`}
            className="journey-text-action"
          >
            {current.status === "draft" ? "Éditer le chiffrage" : "Voir le chiffrage"}
            <ArrowRightIcon size={14} aria-hidden="true" />
          </Link>
        ) : null}
        {current ? (
          <Link href={`/dashboard/estimates/${current.id}/print`} className="journey-text-action">
            Exporter<ArrowRightIcon size={14} aria-hidden="true" />
          </Link>
        ) : null}
      </nav>
    </div>
  );
}
