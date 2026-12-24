"use client";

import { provisionalTotalNotice } from "@/lib/estimates/provisional-total";
import { useMemo, useState } from "react";

import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SettingsSection } from "@/lib/estimates/editor-settings-state";
import { formatMarkupRatio } from "@/lib/estimates/line-margin";
import {
  formatEstimateV3TaxRate,
  readEstimateV3SummaryMargin,
  type EstimateV3SummaryView,
} from "@/lib/estimates/v3-editor";
import { formatPercent } from "@/lib/format/fr";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { MoreHorizontalIcon, SettingsIcon } from "lucide-react";
import type { EstimateSettingsSummaryBarProps } from "@/hooks/estimate-editor-view-props";

function formatSignedCurrency(
  cents: number,
  currency: SupportedEstimateCurrency,
) {
  const formatted = formatCurrency(Math.abs(cents), currency);
  if (cents > 0) return `+${formatted}`;
  if (cents < 0) return `−${formatted}`;
  return formatted;
}

export { provisionalTotalNotice };

type ChipVariant = "default" | "primary" | "highlight";

function SummaryChip({
  label,
  value,
  variant = "default",
  onClick,
  ariaLabel,
  emphasizeTotal = false,
}: {
  label: string;
  value: string;
  variant?: ChipVariant;
  onClick: () => void;
  ariaLabel?: string;
  emphasizeTotal?: boolean;
}) {
  const variantClass =
    variant === "primary"
      ? " estimate-summary-bar__chip--primary"
      : variant === "highlight"
        ? " estimate-summary-bar__chip--highlight"
        : "";

  return (
    <button
      type="button"
      className={`estimate-summary-bar__chip${variantClass}`}
      onClick={onClick}
      data-emphasize-total={emphasizeTotal || undefined}
      aria-label={ariaLabel ?? `${label} : ${value}`}
    >
      <span className="estimate-summary-bar__chip-label">{label}</span>
      <span className="estimate-summary-bar__chip-value">{value}</span>
    </button>
  );
}

function PopoverRow({
  label,
  value,
  onClick,
}: {
  label: string;
  value: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="estimate-summary-bar__popover-row"
      onClick={onClick}
    >
      <span>{label}</span>
      <strong>{value}</strong>
    </button>
  );
}

function GearButton({ onClick }: { onClick: () => void }) {
  return (
    <IconButton
      type="button"
      variant="outline"
      size="icon-sm"
      className="shrink-0"
      label="Ouvrir les paramètres"
      icon={<SettingsIcon aria-hidden="true" />}
      onClick={onClick}
    />
  );
}

function SkeletonChips() {
  return (
    <div
      className="estimate-summary-bar__items"
      role="status"
      aria-label="Chargement des totaux"
    >
      <span className="sr-only">Chargement des totaux en cours…</span>
      <div className="estimate-summary-bar__skeleton" />
      <div className="estimate-summary-bar__skeleton" />
      <div className="estimate-summary-bar__skeleton" />
    </div>
  );
}

/**
 * Pied v3 : HT net, une TVA par taux présent (somme par taux, jamais ligne à ligne), TVA totale,
 * TTC à payer = HT + TVA, et la remise ou l'arrondi commercial dès qu'ils s'appliquent (contrat
 * d'écran §9.4.3 de docs/testing/estimate-engine-v3-2.6.md).
 */
function V3SummaryItems({
  summary,
  currency,
  isExpert,
  isCostIncomplete,
  openSection,
}: {
  summary: EstimateV3SummaryView;
  currency: SupportedEstimateCurrency;
  isExpert: boolean;
  /** Supply prices are missing: the margin would be false, so it is not shown. */
  isCostIncomplete: boolean;
  openSection: (section: SettingsSection) => () => void;
}) {
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const money = (cents: number) => formatCurrency(cents, currency);
  const entries: Array<{ key: string; label: string; value: string; section: SettingsSection; variant?: ChipVariant }> = [
    ...(summary.discountAppliedCents > 0
      ? [{ key: "discount", label: "Remise commerciale", value: formatSignedCurrency(-summary.discountAppliedCents, currency), section: "discount" as const }]
      : []),
    ...(summary.commercialRoundingCents > 0
      ? [{ key: "rounding", label: "Arrondi commercial", value: formatSignedCurrency(-summary.commercialRoundingCents, currency), section: "rounding" as const }]
      : []),
    ...(summary.reverseCharge ? [] : summary.taxByRate).map((row) => ({
      key: `tax-${row.rateBp}`, label: `TVA ${formatEstimateV3TaxRate(row.rateBp)} %`, value: money(row.taxCents), section: "tax" as const,
    })),
    // Avec un seul taux, « TVA 20 % » porte déjà le total : le total « TVA » ne s'affiche qu'à plusieurs taux (ou aucun).
    ...(!summary.reverseCharge && summary.taxByRate.length === 1
      ? []
      : [{ key: "tax", label: summary.reverseCharge ? "TVA en autoliquidation" : "TVA", value: money(summary.totalTaxCents), section: "tax" as const }]),
    { key: "ttc", label: "TTC à payer", value: money(summary.payableTtcCents), section: "rounding", variant: "highlight" },
  ];
  const totalHt = { label: "Total HT", value: money(summary.totalHtCents) };
  const margin = readEstimateV3SummaryMargin(summary);
  const marginNode = margin ? (
    <p
      className={`estimate-summary-bar__margin${!isCostIncomplete && margin.marginCents < 0 ? " estimate-summary-bar__margin--negative" : ""}`}
      title="Total HT, remise déduite, moins le déboursé sec (fournitures × K FO + main-d’œuvre × K MO). Le pourcentage est la marque : marge ÷ total HT."
      data-testid="estimate-summary-margin"
    >
      <span className="estimate-summary-bar__chip-label">Marge</span>{" "}
      <strong>{isCostIncomplete ? "—" : money(margin.marginCents)}</strong>
      {!isCostIncomplete && margin.markupBp !== null ? (
        <span className="estimate-summary-bar__chip-label"> · {formatMarkupRatio(margin.markupBp / 10000)}</span>
      ) : null}
    </p>
  ) : null;
  if (isExpert) {
    return (
      <>
      {marginNode}
      <div className="estimate-summary-bar__items">
        <SummaryChip emphasizeTotal label={totalHt.label} value={totalHt.value} variant="primary" onClick={openSection("general")} />
        {entries.map((entry) => (
          <SummaryChip key={entry.key} label={entry.label} value={entry.value} variant={entry.variant} onClick={openSection(entry.section)} />
        ))}
      </div>
      </>
    );
  }
  return (
    <>
    {marginNode}
    <div className="estimate-summary-bar__items">
      <SummaryChip emphasizeTotal label={totalHt.label} value={totalHt.value} variant="primary" onClick={openSection("general")} />
      <Popover open={isDetailsOpen} onOpenChange={setIsDetailsOpen} openOnHover delay={200}>
        <PopoverTrigger
          className="estimate-summary-bar__chip"
          aria-label="Voir les détails de TVA, remise et TTC"
        >
          <MoreHorizontalIcon aria-hidden="true" size={14} />
        </PopoverTrigger>
        <PopoverContent side="bottom" className="estimate-summary-bar__popover-content w-auto gap-1 p-2">
          {entries.map((entry) => (
            <PopoverRow key={entry.key} label={entry.label} value={entry.value} onClick={() => {
              setIsDetailsOpen(false);
              openSection(entry.section)();
            }} />
          ))}
        </PopoverContent>
      </Popover>
    </div>
    </>
  );
}

export function EstimateSettingsSummaryBar({
  totals,
  currency,
  taxRateBp,
  isExpert,
  onOpenSettings,
  v3Summary,
  isFrozen = false,
  missingSupplyCostCount = 0,
}: EstimateSettingsSummaryBarProps) {
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const derived = useMemo(() => {
    if (!totals) return null;

    const marginPercent = formatPercent((totals.appliedMarginMultiplier - 1) * 100, 0);
    const tvaPercent = formatPercent(taxRateBp / 100, 2);
    const discountDisplay = formatCurrency(totals.discountCents, currency);
    const totalHt = formatCurrency(totals.saleTotalCents, currency);
    const ttcBeforeRoundingCents =
      totals.roundedTtcCents - totals.roundingAdjustmentCents;
    const ttcBeforeRounding = formatCurrency(ttcBeforeRoundingCents, currency);
    const roundingAdjustment = formatSignedCurrency(
      totals.roundingAdjustmentCents,
      currency,
    );
    const totalTtc = formatCurrency(totals.roundedTtcCents, currency);

    return {
      marginPercent,
      tvaPercent,
      discountDisplay,
      totalHt,
      ttcBeforeRounding,
      roundingAdjustment,
      hasCommercialRounding: totals.roundingAdjustmentCents !== 0,
      totalTtc,
    };
  }, [totals, taxRateBp, currency]);

  const openSection = (section: SettingsSection) => () => {
    setIsDetailsOpen(false);
    onOpenSettings(section);
  };
  const provisionalNotice = provisionalTotalNotice(missingSupplyCostCount);

  return (
    <div
      className="estimate-summary-bar"
      role="region"
      aria-label="Résumé du paramétrage"
    >
      {v3Summary !== undefined ? (
        v3Summary ? (
          <V3SummaryItems summary={v3Summary} currency={currency} isExpert={isExpert}
            isCostIncomplete={missingSupplyCostCount > 0} openSection={openSection} />
        ) : (
          <div className="estimate-summary-bar__items" role="status">
            {isFrozen
              ? "Montants figés de ce devis indisponibles. Rechargez la page."
              : "Aperçu indisponible : vérifiez les saisies et le paramétrage."}
          </div>
        )
      ) : !derived ? (
        <SkeletonChips />
      ) : (
        <div className="estimate-summary-bar__items">
          {/* Marge — always visible */}
          <SummaryChip
            label="Marge"
            value={derived.marginPercent}
            variant="primary"
            onClick={openSection("margin")}
          />

          {isExpert ? (
            <>
              <SummaryChip
                label="TVA"
                value={derived.tvaPercent}
                onClick={openSection("tax")}
              />
              <SummaryChip
                label="Remise"
                value={derived.discountDisplay}
                onClick={openSection("discount")}
              />
              <SummaryChip
                emphasizeTotal
                label="Total HT"
                value={derived.totalHt}
                variant="primary"
                onClick={openSection("general")}
              />
              <SummaryChip
                label="TTC à payer"
                value={derived.totalTtc}
                variant="highlight"
                onClick={openSection("rounding")}
                ariaLabel={
                  derived.hasCommercialRounding
                    ? `TTC calculé ${derived.ttcBeforeRounding}, arrondi commercial ${derived.roundingAdjustment}, TTC à payer ${derived.totalTtc}`
                    : undefined
                }
              />
              {derived.hasCommercialRounding ? (
                <SummaryChip
                  label="Arrondi"
                  value={derived.roundingAdjustment}
                  onClick={openSection("rounding")}
                  ariaLabel={`Arrondi commercial optionnel : ${derived.roundingAdjustment}`}
                />
              ) : null}
            </>
          ) : (
            <>
              {/* Total HT — always visible in simplified */}
              <SummaryChip
                emphasizeTotal
                label="Total HT"
                value={derived.totalHt}
                variant="primary"
                onClick={openSection("general")}
              />
              <Popover open={isDetailsOpen} onOpenChange={setIsDetailsOpen} openOnHover delay={200}>
                <PopoverTrigger
                  className="estimate-summary-bar__chip"
                  aria-label="Voir les détails de TVA, remise et TTC"
                >
                  <MoreHorizontalIcon aria-hidden="true" size={14} />
                </PopoverTrigger>
                <PopoverContent
                  side="bottom"
                  className="estimate-summary-bar__popover-content w-auto gap-1 p-2"
                >
                  <PopoverRow
                    label="TVA"
                    value={derived.tvaPercent}
                    onClick={openSection("tax")}
                  />
                  <PopoverRow
                    label="Remise"
                    value={derived.discountDisplay}
                    onClick={openSection("discount")}
                  />
                  <PopoverRow
                    label="TTC calculé"
                    value={derived.ttcBeforeRounding}
                    onClick={openSection("rounding")}
                  />
                  {derived.hasCommercialRounding ? (
                    <PopoverRow
                      label="Arrondi commercial"
                      value={derived.roundingAdjustment}
                      onClick={openSection("rounding")}
                    />
                  ) : null}
                  <PopoverRow
                    label="TTC à payer"
                    value={derived.totalTtc}
                    onClick={openSection("rounding")}
                  />
                </PopoverContent>
              </Popover>
            </>
          )}
        </div>
      )}

      {provisionalNotice ? (
        <p className="estimate-summary-bar__provisional" role="status" data-testid="estimate-provisional-total">
          {provisionalNotice}
        </p>
      ) : null}

      <GearButton onClick={() => onOpenSettings()} />
    </div>
  );
}
