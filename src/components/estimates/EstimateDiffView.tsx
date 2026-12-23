import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";

import { EstimateExplanationTrigger } from "@/components/estimates/EstimateExplanationTrigger";
import { EmptyState } from "@/components/layout/empty-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { RegisterCard, RegisterCardNote } from "@/components/ui/register-card";
import { formatPercent } from "@/lib/format/fr";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import reading from "./estimate-reading.module.css";
import { displayUnit } from "@/lib/units/display";
import type {
  EstimateDiffEntry,
  EstimateDiffFieldChange,
  EstimateDiffMode,
  EstimateDiffResult,
} from "@/lib/estimates/diff";

import { NO_LINE_CHANGED, changeCounts } from "./version-changes";
import type { VariantPlanEvidence } from "@/lib/estimates/variant-plan-evidence-server";

type EstimateDiffViewProps = {
  diff: EstimateDiffResult;
  mode: EstimateDiffMode;
  planEvidence?: ReadonlyMap<string, VariantPlanEvidence[]>;
  versionId: string;
  compareVersionId: string;
  previousVersionLabel: string;
  currentVersionLabel: string;
  currency?: SupportedEstimateCurrency;
  /** The choice between the two layouts, at the head of the list. */
  modes?: ReactNode;
};

const NUMERIC_FORMATTER = new Intl.NumberFormat("fr-FR", {
  maximumFractionDigits: 3,
});

function formatNumericValue(value: number) {
  return NUMERIC_FORMATTER.format(value);
}

function formatPercentValue(value: number) {
  return formatPercent(value / 100, 2);
}

function formatFieldValue(
  change: EstimateDiffFieldChange,
  value: string | number | null,
  currency: SupportedEstimateCurrency,
  unit?: string | null,
) {
  if (value === null) return "—";
  if (change.kind === "money") {
    if (typeof value !== "number") return value;
    return <span className={reading.money}>{formatCurrency(value, currency)}</span>;
  }
  if (change.kind === "percent") {
    if (typeof value !== "number") return value;
    return formatPercentValue(value);
  }
  if (change.kind === "number") {
    if (typeof value !== "number") return value;
    return change.field === "quantity" && unit
      ? `${formatNumericValue(value)} ${displayUnit(unit)}`
      : formatNumericValue(value);
  }
  return String(value);
}

function changeLabel(changeType: EstimateDiffEntry["changeType"]) {
  if (changeType === "added") return "Ajout";
  if (changeType === "removed") return "Suppression";
  return "Modification";
}

function changeBadgeVariant(changeType: EstimateDiffEntry["changeType"]): BadgeProps["variant"] {
  if (changeType === "added") return "success";
  if (changeType === "removed") return "danger";
  return "warning";
}

function EntryHeader({ entry }: { entry: EstimateDiffEntry }) {
  return (
    <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <Badge variant={changeBadgeVariant(entry.changeType)} size="sm">
        {changeLabel(entry.changeType)}
      </Badge>
      <h3 className="min-w-0 text-sm font-medium break-words text-foreground">{entry.title}</h3>
      <p className="typo-meta">{formatItemType(entry.entityType)} · {formatSectionPath(entry.sectionPath)}</p>
    </header>
  );
}

function formatItemType(itemType: EstimateDiffEntry["entityType"]) {
  return itemType === "section" ? "Section" : "Ligne";
}

function formatSectionPath(sectionPath: string[]) {
  if (sectionPath.length === 0) return "Racine";
  return sectionPath.join(" / ");
}

function renderSnapshotLine(entry: EstimateDiffEntry, currency: SupportedEstimateCurrency) {
  const item = entry.afterItem ?? entry.beforeItem;
  if (!item || item.item_type !== "line") return null;
  const quantity = item.quantity === null ? "—" : formatNumericValue(item.quantity);
  const money = (cents: number | null) => cents === null ? "—" : formatCurrency(cents, currency);
  const unitPrice = item.pricing_status && item.pricing_status !== "priced"
    ? null
    : item.pu_ht_cents ?? item.unit_price_ht_cents;

  return (
    <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm text-foreground-secondary">
      <span>Quantité : {quantity} {displayUnit(item.unit_code)}</span>
      <span>PU HT : <span className={reading.money}>{money(unitPrice)}</span></span>
      <span>Total HT : <span className={reading.money}>{money(item.line_total_ht_cents)}</span></span>
      <span>Total TTC : <span className={reading.money}>{money(item.line_total_ttc_cents)}</span></span>
    </div>
  );
}

const evidenceScope = { before: "Référence", after: "Version comparée", both: "Deux versions" } as const;
const proofStatus = {
  available: "Comptage envoyé",
  changed: "Repères corrigés après l’envoi",
  unknown: "Révision des repères indisponible",
  unavailable: "Source du comptage envoyé indisponible",
} as const;

function EquipmentPlanEvidence({ title, proofs }: { title: string; proofs?: VariantPlanEvidence[] }) {
  if (!proofs?.length) return null;
  return (
    <div className="mt-2 space-y-1 text-sm">
      <p className="font-medium">Équipements sur le plan</p>
      <ul className="list-disc space-y-1 pl-4">
        {proofs.map(({ key, href, fileName, page, state, scope }) => (
          <li key={key}>
            {href ? <Link href={href} prefetch={false} className="inline-block min-h-6 text-primary underline underline-offset-2">
              {fileName} · p. {page} · {proofStatus[state]}<span className="sr-only"> pour {title}</span>
            </Link> : <span>{fileName ?? "Plan"} · p. {page} · {proofStatus[state]}</span>}
            <span className="ml-2 text-xs text-muted-foreground">{evidenceScope[scope]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function InlineEntry({ entry, currency, proofs }: { entry: EstimateDiffEntry; currency: SupportedEstimateCurrency; proofs?: VariantPlanEvidence[] }) {
  return (
    <li className="px-6 py-4">
      <EntryHeader entry={entry} />

      {entry.changeType === "modified" ? (
        <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
          {entry.fieldChanges.map((change) => (
            <div key={`${entry.key}:${change.field}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <dt className="text-muted-foreground">{change.label}</dt>
              <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="text-muted-foreground">
                  <span className="sr-only">Avant : </span>
                  {formatFieldValue(change, change.beforeValue, currency, entry.beforeItem?.unit_code)}
                </span>
                <ArrowRightIcon aria-hidden="true" className="size-3.5 self-center text-muted-foreground" />
                <span className="font-medium text-foreground">
                  <span className="sr-only">Après : </span>
                  {formatFieldValue(change, change.afterValue, currency, entry.afterItem?.unit_code)}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        renderSnapshotLine(entry, currency)
      )}
      <EquipmentPlanEvidence title={entry.title} proofs={proofs} />
    </li>
  );
}

function SideBySideEntry({
  entry,
  previousVersionLabel,
  currentVersionLabel,
  currency,
  proofs,
}: {
  entry: EstimateDiffEntry;
  proofs?: VariantPlanEvidence[];
  previousVersionLabel: string;
  currentVersionLabel: string;
  currency: SupportedEstimateCurrency;
}) {
  return (
    <li className="px-6 py-4">
      <EntryHeader entry={entry} />

      {entry.changeType === "modified" ? (
        <div className={reading.comparisonFieldPanel}>
          <table className={reading.comparisonFields}>
            <thead>
              <tr>
                <th scope="col">Champ</th>
                <th scope="col">{previousVersionLabel}</th>
                <th scope="col">{currentVersionLabel}</th>
              </tr>
            </thead>
            <tbody>
              {entry.fieldChanges.map((change) => (
                <tr key={`${entry.key}:${change.field}`}>
                  <td className="font-medium">{change.label}</td>
                  <td className="text-muted-foreground">
                    {formatFieldValue(change, change.beforeValue, currency, entry.beforeItem?.unit_code)}
                  </td>
                  <td className="font-semibold text-foreground">
                    {formatFieldValue(change, change.afterValue, currency, entry.afterItem?.unit_code)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div>
          <p className="typo-meta mt-2">{entry.changeType === "added" ? currentVersionLabel : previousVersionLabel}</p>
          {renderSnapshotLine(entry, currency)}
        </div>
      )}
      <EquipmentPlanEvidence title={entry.title} proofs={proofs} />
    </li>
  );
}

export function EstimateDiffView({
  diff,
  mode,
  planEvidence,
  versionId,
  compareVersionId,
  previousVersionLabel,
  currentVersionLabel,
  currency = "EUR",
  modes,
}: Readonly<EstimateDiffViewProps>) {
  // Une remise, un coefficient global ou un arrondi modifie le total de version
  // sans changer aucune ligne (diff.entries reste vide). Ne masquer le résumé
  // que lorsqu'il n'y a NI changement de ligne NI écart de total.
  const hasTotalDelta =
    diff.summary.deltaHtCents !== 0 || diff.summary.deltaTtcCents !== 0;

  if (diff.entries.length === 0 && !hasTotalDelta) {
    return (
      <EmptyState
        title="Aucun changement détecté"
        description="Contenu et totaux identiques."
        headingLevel={2}
      />
    );
  }

  return (
    <RegisterCard
      flush
      title="Résumé des changements"
      fact={changeCounts(diff.summary)}
      actions={
        <>
          {modes}
          {currency === "EUR" ? <EstimateExplanationTrigger
            kind="delta"
            versionId={versionId}
            compareVersionId={compareVersionId}
            currentVersionLabel={currentVersionLabel}
            compareVersionLabel={previousVersionLabel}
            triggerLabel="Expliquer l’écart"
            surfaceLabel="Explication de l’écart entre versions"
          /> : null}
        </>
      }
    >
      {diff.entries.length === 0 ? (
        <RegisterCardNote>{NO_LINE_CHANGED}</RegisterCardNote>
      ) : (
        <ul className="divide-y divide-border-subtle border-t border-border-subtle">
          {diff.entries.map((entry) =>
            mode === "inline" ? (
              <InlineEntry key={entry.key} entry={entry} currency={currency} proofs={planEvidence?.get(entry.key)} />
            ) : (
              <SideBySideEntry
                key={entry.key}
                entry={entry}
                proofs={planEvidence?.get(entry.key)}
                previousVersionLabel={previousVersionLabel}
                currentVersionLabel={currentVersionLabel}
                currency={currency}
              />
            )
          )}
        </ul>
      )}
    </RegisterCard>
  );
}
