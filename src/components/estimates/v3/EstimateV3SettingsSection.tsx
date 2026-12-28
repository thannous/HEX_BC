"use client";

import { settingsAnchor } from "@/lib/estimates/settings-anchor";
import type { ReactNode } from "react";
import { Loader2Icon } from "lucide-react";

import { missingPricesLabel } from "@/components/affaires/missing-prices";
import { TaxRatePropagationDialog } from "@/components/estimates/v3/TaxRatePropagationDialog";
import { UiText } from "@/components/i18n/ui-copy";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { controlSizes, controlSurface } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  formatEstimateV3Coefficient,
  formatEstimateV3RatePercent,
  type EstimateV3SettingsController,
  type EstimateV3SettingsTextField,
} from "@/hooks/useEstimateV3Settings";
import type { EstimateV3ShownBreakdown } from "@/lib/estimates/v3-frozen-amounts";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { InfoPopover } from "@/components/ui/info-popover";
import { cn } from "@/lib/utils";

type EstimateV3SettingsSectionProps = {
  controller: EstimateV3SettingsController;
  /** Devise affichée tant que le brouillon est illisible. */
  fallbackCurrency: SupportedEstimateCurrency;
  isReadOnly: boolean;
  isSaving: boolean;
  /** Sauvegarde de l'éditeur ; appelée par `requestSave` quand rien ne la bloque. */
  onSave: () => unknown;
  /** Régime de TVA, commun à tous les moteurs, rendu par le panneau. */
  contractorRoleField?: ReactNode;
  /** Sections communes (informations du devis, précisions) rendues sous les réglages, dans la colonne des champs. */
  commonSections?: ReactNode;
  /** Rendu à droite du titre « Prix et taxes » (bascule du glossaire) ; un enfant `basis-full` passe dessous. */
  headingAside?: ReactNode;
  missingSupplyCostCount?: number;
};

const FIELD_CLASS = "flex min-w-0 flex-col gap-2";
/** Titre d'une section du paramétrage : un cran au-dessus des libellés de champ (14 px, medium). */
export const SETTINGS_SECTION_TITLE_CLASS = "text-lg font-semibold tracking-tight text-foreground";
/** Colonne des champs : les libellés s'effacent devant les titres de section et les valeurs saisies. */
export const SETTINGS_FIELDS_COLUMN_CLASS = "min-w-0 lg:col-span-2 [&_[data-slot=field-label]]:text-foreground-secondary";
export const SETTINGS_SECTION_HEADER_CLASS = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2";
const INPUT_CLASS = cn(controlSurface, controlSizes.md, "w-full");
/** Paliers inférieurs proposés en v3 (D7) : aucun arrondi supérieur, au plus proche ni « Réglage conservé ». */
const ROUNDING_STEPS_CENTS = [100, 1000, 5000, 10000] as const;
const REALIZED_COEFFICIENT_FORMAT = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TIER_MULTIPLIER_FORMAT = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatRealizedCoefficient(value: string | null) {
  const parsed = value === null ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? REALIZED_COEFFICIENT_FORMAT.format(parsed) : "indéterminé";
}

type TextFieldProps = {
  controller: EstimateV3SettingsController;
  field: EstimateV3SettingsTextField;
  id: string;
  label: string;
  disabled: boolean;
  currency: SupportedEstimateCurrency;
  description?: ReactNode;
  suffix?: string;
};

/** Valeur toujours en vigueur après un refus : l'ancienne valeur est conservée, jamais remplacée par 0. */
function keptValueText(controller: EstimateV3SettingsController, field: EstimateV3SettingsTextField, currency: SupportedEstimateCurrency) {
  const { draft } = controller;
  if (!draft) return null;
  switch (field) {
    case "sale_coefficient_fo":
    case "sale_coefficient_mo":
      return `Valeur conservée : ${formatEstimateV3Coefficient(draft[field])}.`;
    case "tax_rate":
      return `Taux conservé : ${formatEstimateV3RatePercent(draft.tax_rate_bp)} %.`;
    case "discount_amount":
    case "discount_rate":
      switch (draft.discount.kind) {
        case "amount":
          return `Remise conservée : ${formatCurrency(draft.discount.amount_cents, currency)}.`;
        case "rate":
          return `Remise conservée : ${formatEstimateV3RatePercent(draft.discount.rate_bp)} %.`;
        default:
          return "Aucune remise enregistrée dans le brouillon.";
      }
    default: {
      const unknownField: never = field;
      return String(unknownField);
    }
  }
}

function V3TextField({ controller, field, id, label, disabled, description, suffix, currency }: Readonly<TextFieldProps>) {
  const error = controller.errors[field];
  const describedBy = [description ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  const input = (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      className={cn(INPUT_CLASS, suffix && "w-32")}
      value={controller.texts[field]}
      disabled={disabled}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy}
      onChange={(event) => controller.setText(field, event.currentTarget.value)}
      onBlur={() => controller.commitText(field)}
    />
  );
  return (
    <div className={FIELD_CLASS}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {description ? (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {description}
        </FieldDescription>
      ) : null}
      {suffix ? (
        <div className="flex items-center gap-2">
          {input}
          <span aria-hidden="true" className="text-sm text-muted-foreground">{suffix}</span>
        </div>
      ) : input}
      {error ? (
        <FieldError id={`${id}-error`}>
          {error.message} {keptValueText(controller, field, currency)}
        </FieldError>
      ) : null}
    </div>
  );
}

function DiscountAppliedText({ controller, currency }: Readonly<{ controller: EstimateV3SettingsController; currency: SupportedEstimateCurrency }>) {
  const discount = controller.draft?.discount ?? { kind: "none" as const };
  const breakdown = controller.preview?.breakdown ?? null;
  const applied = breakdown ? formatCurrency(breakdown.discount.applied_cents, currency) : null;
  let text: string;
  switch (discount.kind) {
    case "none":
      // Champs vides : rien à dire. La région reste montée pour annoncer la remise dès qu'elle est saisie.
      text = "";
      break;
    case "amount":
      text = `Remise : demandé ${formatCurrency(discount.amount_cents, currency)} / appliqué ${applied ?? "indisponible (aperçu)"}`;
      text += breakdown && breakdown.discount.applied_cents < discount.amount_cents
        ? ", plafonnée au HT brut des lignes chiffrées."
        : ".";
      break;
    case "rate":
      text = `Remise de ${formatEstimateV3RatePercent(discount.rate_bp)} % : appliqué ${applied ?? "indisponible (aperçu)"}.`;
      break;
    default: {
      const unknownDiscount: never = discount;
      text = String(unknownDiscount);
    }
  }
  return (
    <p
      className={cn("text-sm text-muted-foreground", text === "" && "sr-only")}
      data-testid="estimate-v3-discount-applied"
      aria-live="polite"
    >
      {text}
    </p>
  );
}

function SummaryRow({ label, value, className }: Readonly<{ label: string; value: string; className?: string }>) {
  return (
    <div className={cn("estimate-summary__row", className)}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function V3Summary({ breakdown, currency, missingSupplyCostCount }: Readonly<{
  breakdown: EstimateV3ShownBreakdown;
  currency: SupportedEstimateCurrency;
  missingSupplyCostCount: number;
}>) {
  const { totals } = breakdown;
  const money = (cents: number) => formatCurrency(cents, currency);
  return (
    <div className="estimate-summary__list">
      <SummaryRow
        label={missingSupplyCostCount > 0 ? `Déboursé - ${missingPricesLabel(missingSupplyCostCount)}` : "Déboursé"}
        value={missingSupplyCostCount > 0 ? "-" : money(totals.cost_subtotal_cents)}
      />
      {/* Without a discount or a rounding, the gross amount is the total just below. */}
      {totals.discount_applied_cents > 0 || totals.commercial_rounding_cents > 0 ? (
        <SummaryRow label="HT brut" value={money(totals.gross_ht_cents)} />
      ) : null}
      {totals.discount_applied_cents > 0 ? (
        <SummaryRow label="Remise commerciale" value={`−${money(totals.discount_applied_cents)}`} />
      ) : null}
      {totals.commercial_rounding_cents > 0 ? (
        <SummaryRow label="Arrondi commercial" value={`−${money(totals.commercial_rounding_cents)}`} />
      ) : null}
      <SummaryRow label="Total HT" value={money(totals.total_ht_cents)} className="estimate-summary__row--bold" />
      {!breakdown.params.reverse_charge && totals.tax_breakdown.map((row) => (
        <SummaryRow key={row.rate_bp} label={`TVA ${formatEstimateV3RatePercent(row.rate_bp)} %`} value={money(row.tax_cents)} />
      ))}
      {/* A single rate already gives the whole tax. */}
      {breakdown.params.reverse_charge || totals.tax_breakdown.length !== 1 ? (
        <SummaryRow label={breakdown.params.reverse_charge ? "TVA en autoliquidation" : "TVA"} value={money(totals.total_tax_cents)} />
      ) : null}
      <SummaryRow label="TTC à payer" value={money(totals.total_ttc_cents)} className="estimate-summary__row--total" />
      <SummaryRow label="Coefficient de vente réalisé" value={formatRealizedCoefficient(totals.realized_sale_coefficient)} />
    </div>
  );
}

/**
 * Lot 2, sous-lot 2.6 - réglages d'une v3 rendus par `EstimateSettingsPanel` à la place des blocs marge,
 * remise, TVA et arrondi (conception D5 à D8 ; contrat d'écran §9.4.4 de
 * docs/testing/estimate-engine-v3-2.6.md). Aucun montant n'est calculé ici : l'aperçu vient du moteur pur, par le hook.
 */
export function EstimateV3SettingsSection({
  controller,
  fallbackCurrency,
  isReadOnly,
  isSaving,
  onSave,
  contractorRoleField,
  commonSections,
  headingAside,
  missingSupplyCostCount = 0,
}: Readonly<EstimateV3SettingsSectionProps>) {
  const { draft } = controller;
  const currency = draft?.currency ?? fallbackCurrency;
  const disabled = isReadOnly || !draft;
  const breakdown = controller.preview?.breakdown ?? null;
  const roundingValue = draft?.rounding_mode === "down" ? String(draft.rounding_step_cents) : "none";
  // Revue de 2.6 (F26-29) : un palier inférieur stocké hors de la liste (l'API admet tout pas ≥ 1 c) reste une
  // option, celle qui s'affiche tant qu'il s'applique ; « Aucun » est alors un vrai changement.
  const currentSteps = [controller.saved, draft].flatMap((settings) =>
    settings?.rounding_mode === "down" && !(ROUNDING_STEPS_CENTS as readonly number[]).includes(settings.rounding_step_cents)
      ? [settings.rounding_step_cents] : []);
  const roundingSteps = [...new Set([...ROUNDING_STEPS_CENTS, ...currentSteps])].sort((left, right) => left - right);
  const missingRates = breakdown?.warnings.filter((warning) => warning.code === "ESTIMATE_V3_LABOR_RATE_MISSING").length ?? 0;

  return (
    <>
      <div
        className="estimate-settings-grid flex flex-col-reverse gap-4 lg:grid lg:grid-cols-3"
        data-testid="estimate-v3-settings-section"
      >
        <div className={SETTINGS_FIELDS_COLUMN_CLASS}>
          <section aria-labelledby="estimate-v3-pricing-section-title" className="space-y-4">
          <div className={SETTINGS_SECTION_HEADER_CLASS}>
          <div className="flex items-center gap-1">
            <h3 id="estimate-v3-pricing-section-title" className={SETTINGS_SECTION_TITLE_CLASS}>Prix et taxes</h3>
            <InfoPopover label="Aide : prix et taxes" title="Prix et taxes" className="size-8 sm:size-7">
              <p>
                <strong>Coefficients.</strong> PU = déboursé fourniture × coefficient FO + déboursé
                main-d&apos;œuvre × coefficient MO.
              </p>
              <p>
                <strong>Remise.</strong> En montant ou en pourcentage : une saisie dans un champ remplace
                l&apos;autre. Champ vidé : plus de remise.
              </p>
              <p>
                <strong>TVA.</strong> Dans « Affichage », cochez « Afficher la TVA par ligne » pour voir les taux.
                En autoliquidation, le devis affiche 0 % et conserve les taux initiaux.
              </p>
            </InfoPopover>
          </div>
          {headingAside}
          </div>
          {controller.unavailableMessage ? (
            <Alert variant="danger">
              Réglages illisibles : {controller.unavailableMessage}
            </Alert>
          ) : null}

          <div role="group" aria-label="Coefficients de vente" className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <V3TextField
                controller={controller}
                field="sale_coefficient_fo"
                id="estimate-v3-sale-coefficient-fo"
                label="Coefficient de vente FO"
                disabled={disabled}
                currency={currency}
              />
              <V3TextField
                controller={controller}
                field="sale_coefficient_mo"
                id="estimate-v3-sale-coefficient-mo"
                label="Coefficient de vente MO"
                disabled={disabled}
                currency={currency}
              />
            </div>
            {controller.marginTierHint ? (
              <p className="text-xs text-muted-foreground" data-testid="estimate-v3-margin-tier-hint">
                Repère du barème de votre entreprise : ×{TIER_MULTIPLIER_FORMAT.format(controller.marginTierHint.multiplier)} pour
                un déboursé de {formatCurrency(controller.marginTierHint.costSubtotalCents, currency)}, non appliqué au calcul.
              </p>
            ) : null}
          </div>

          <div role="group" aria-label="Remise commerciale" className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <V3TextField
                controller={controller}
                field="discount_amount"
                id={settingsAnchor("discount", true)!}
                label={`Remise (${currency} HT)`}
                disabled={disabled}
                currency={currency}
              />
              <V3TextField
                controller={controller}
                field="discount_rate"
                id="estimate-v3-discount-rate"
                label="Remise (%)"
                disabled={disabled}
                currency={currency}
              />
            </div>
            <DiscountAppliedText controller={controller} currency={currency} />
          </div>

          {contractorRoleField}

          <div className="grid items-start gap-4 sm:grid-cols-2">
          <V3TextField
            controller={controller}
            field="tax_rate"
            id={settingsAnchor("tax", true)!}
            label="TVA par défaut des nouvelles lignes"
            disabled={disabled}
            currency={currency}
            suffix="%"
          />

          <div className={FIELD_CLASS}>
            <FieldLabel htmlFor="estimate-v3-rounding">Arrondi</FieldLabel>
            <NativeSelect
              id={settingsAnchor("rounding", true)!}
              value={roundingValue}
              disabled={disabled}
              aria-describedby={roundingValue === "none" ? undefined : "estimate-v3-rounding-hint"}
              onChange={(event) => {
                const step = Number(event.target.value);
                controller.updateDraft(event.target.value === "none"
                  ? { rounding_mode: "none", rounding_step_cents: 1 }
                  : { rounding_mode: "down", rounding_step_cents: step });
              }}
            >
              <option value="none">Aucun</option>
              {roundingSteps.map((step) => (
                <option key={step} value={String(step)}>
                  {`${formatCurrency(step, currency)} - palier inférieur${currentSteps.includes(step) ? " (réglage actuel)" : ""}`}
                </option>
              ))}
            </NativeSelect>
            {roundingValue === "none" ? null : (
              <FieldDescription id="estimate-v3-rounding-hint" className="text-xs">
                L&apos;écart est une remise HT ; la TVA est calculée après lui.
              </FieldDescription>
            )}
          </div>
          </div>
          </section>
          {commonSections}
        </div>

        <div className="estimate-summary">
          <div className="estimate-summary__header">
            <h3>Résumé</h3>
            <p>{controller.isFrozen ? "Montants figés à l'émission" : "Aperçu avant enregistrement"}</p>
          </div>
          {breakdown ? (
            <V3Summary breakdown={breakdown} currency={currency} missingSupplyCostCount={missingSupplyCostCount} />
          ) : (
            <p role="status" className="estimate-summary__placeholder">
              {!controller.preview?.error ? "Chargement…"
                : controller.isFrozen ? "Montants figés indisponibles." : "Aperçu indisponible : vérifiez les lignes."}
            </p>
          )}
          {missingRates > 0 ? (
            <p className="mt-2 text-xs text-warning">
              <UiText
                value={missingRates === 1
                  ? "{count} ligne sans taux horaire : main-d'œuvre à chiffrer."
                  : "{count} lignes sans taux horaire : main-d'œuvre à chiffrer."}
                values={{ count: missingRates }}
              />
            </p>
          ) : null}
          <Button
            variant="primary"
            size="lg"
            className="mt-4 w-full"
            onClick={() => {
              controller.requestSave(onSave);
            }}
            disabled={isSaving || disabled || controller.hasErrors}
            aria-busy={isSaving || undefined}
          >
            {isReadOnly ? (
              "Lecture seule"
            ) : isSaving ? (
              <>
                <Loader2Icon aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
                Enregistrement…
              </>
            ) : (
              "Enregistrer le paramétrage"
            )}
          </Button>
        </div>
      </div>
      <TaxRatePropagationDialog
        request={controller.taxPropagation}
        onAnswer={(applyToLines) => controller.confirmTaxPropagation(applyToLines, onSave)}
        onCancel={controller.cancelTaxPropagation}
      />
    </>
  );
}
