"use client";

import { getCommercialRoundingOptions } from "@/components/estimates/rounding-options";
import { NumberInput } from "@/components/ui-legacy/NumberInput";
import {
  PROJECT_FAMILY_OPTIONS,
  resolveWizardV3Rounding,
  type StepErrors,
  type WizardData,
} from "@/components/estimates/estimate-creation-wizard/shared";
import { FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input, controlSizes, controlSurface } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  parseRatePercentDraft,
} from "@/lib/estimates/editor-values";
import { cn } from "@/lib/utils";

type PricingStepProps = {
  data: WizardData;
  errors: StepErrors;
  updateField: <K extends keyof WizardData>(key: K, value: WizardData[K]) => void;
};

const SALE_COEFFICIENT_INPUTS = [
  { field: "saleCoefficientFo", id: "wiz-sale-coefficient-fo", label: "Coefficient de vente FO" },
  { field: "saleCoefficientMo", id: "wiz-sale-coefficient-mo", label: "Coefficient de vente MO" },
] as const;

/** Moteur 3 (D5) : coefficients FO et MO de la version, initialisés à ceux de la politique. */
function SaleCoefficientFields({
  data,
  errors,
  updateField,
}: Readonly<Pick<PricingStepProps, "data" | "errors" | "updateField">>) {
  return (
    <div
      role="group"
      aria-labelledby="wiz-sale-coefficients-label"
      aria-describedby="wiz-sale-coefficients-hint"
      className="flex min-w-0 flex-col gap-2 sm:col-span-2"
    >
      <span id="wiz-sale-coefficients-label" className="text-sm font-medium text-foreground">
        Coefficients de vente <span aria-hidden="true">*</span>
      </span>
      <FieldDescription id="wiz-sale-coefficients-hint" className="text-xs">
        PU = déboursé fourniture × coefficient FO + déboursé main-d&apos;œuvre × coefficient MO. Nombre
        supérieur à 0 et au plus 10, 4 décimales au plus.
      </FieldDescription>
      <div className="grid gap-4 sm:grid-cols-2">
        {SALE_COEFFICIENT_INPUTS.map(({ field, id, label }) => (
          <div key={field} className="flex min-w-0 flex-col gap-2">
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <Input
              id={id}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={data[field]}
              aria-required="true"
              aria-invalid={errors[field] ? true : undefined}
              aria-describedby={errors[field] ? `${id}-error` : undefined}
              onChange={(event) => updateField(field, event.target.value)}
            />
            {errors[field] && (
              <FieldError id={`${id}-error`} className="text-danger">
                {errors[field]}
              </FieldError>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const NUMBER_INPUT_CLASS = cn(controlSurface, controlSizes.md, "w-full pr-9");
const PERCENT_SUFFIX_CLASS =
  "pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground";

export function PricingStep({
  data,
  errors,
  updateField,
}: PricingStepProps) {
  // Moteur 3 (D7) : « Aucun » et les paliers inférieurs seulement, jamais un mode historique restauré d'un brouillon.
  const v3Rounding = resolveWizardV3Rounding(data);
  const rounding = getCommercialRoundingOptions(
    "EUR",
    v3Rounding.mode,
    v3Rounding.step
  );
  function handleRoundingChange(value: string) {
    const option = rounding.options.find((entry) => entry.value === value);
    if (!option || option.preserved) return;
    updateField("roundingMode", option.mode);
    updateField("roundingStepCents", String(option.step));
  }

  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-2">
        <FieldLabel htmlFor="wiz-date-devis">
          Date devis <span aria-hidden="true">*</span>
        </FieldLabel>
        <Input
          id="wiz-date-devis"
          type="date"
          value={data.dateDevis}
          aria-required="true"
          aria-invalid={errors.dateDevis ? true : undefined}
          aria-describedby={errors.dateDevis ? "wiz-date-devis-error" : undefined}
          onChange={(event) => updateField("dateDevis", event.target.value)}
        />
        {errors.dateDevis && (
          <FieldError id="wiz-date-devis-error" className="text-danger">
            {errors.dateDevis}
          </FieldError>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <FieldLabel htmlFor="wiz-validite">
          Validité (jours) <span aria-hidden="true">*</span>
        </FieldLabel>
        <Input
          id="wiz-validite"
          type="number"
          min={1}
          value={data.validiteJours}
          aria-required="true"
          aria-invalid={errors.validiteJours ? true : undefined}
          aria-describedby={errors.validiteJours ? "wiz-validite-error" : undefined}
          onChange={(event) => updateField("validiteJours", event.target.value)}
        />
        {errors.validiteJours && (
          <FieldError id="wiz-validite-error" className="text-danger">
            {errors.validiteJours}
          </FieldError>
        )}
      </div>

      <SaleCoefficientFields data={data} errors={errors} updateField={updateField} />

      <div className="flex min-w-0 flex-col gap-2">
        <FieldLabel htmlFor="wiz-tax-rate">
          TVA (%) <span aria-hidden="true">*</span>
        </FieldLabel>
        <div className="relative">
          <NumberInput
            id="wiz-tax-rate"
            className={NUMBER_INPUT_CLASS}
            step="0.1"
            min={0}
            max={100}
            value={Number(data.taxRateBp) > 0 ? Number(data.taxRateBp) / 100 : 0}
            formatValue={(percent) => ((percent ?? 0) > 0 ? String(percent) : "")}
            // 2.3 review : même lecture du taux que les réglages et l'import.
            parseValue={parseRatePercentDraft}
            emptyValue={0}
            onValueChange={(percent) =>
              updateField("taxRateBp", String(Math.round(percent * 100)))
            }
            aria-required="true"
            aria-invalid={errors.taxRateBp ? true : undefined}
            aria-describedby={errors.taxRateBp ? "wiz-tax-rate-error" : undefined}
            placeholder="Ex. : 20"
          />
          <span aria-hidden="true" className={PERCENT_SUFFIX_CLASS}>%</span>
        </div>
        {errors.taxRateBp && (
          <FieldError id="wiz-tax-rate-error" className="text-danger">
            {errors.taxRateBp}
          </FieldError>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <FieldLabel htmlFor="wiz-rounding">Arrondi</FieldLabel>
        <NativeSelect
          id="wiz-rounding"
          value={rounding.value}
          aria-describedby="wiz-rounding-hint"
          onChange={(event) => handleRoundingChange(event.target.value)}
        >
          {rounding.options.map((option) => (
            <option
              key={option.value}
              value={option.value}
              disabled={option.preserved}
            >
              {option.label}
            </option>
          ))}
        </NativeSelect>
        <FieldDescription id="wiz-rounding-hint" className="text-xs">
          Le HT net est arrondi au palier inférieur. L’écart est une remise HT, puis la TVA est calculée.
        </FieldDescription>
      </div>

      <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
        <FieldLabel htmlFor="wiz-project-family">Famille de projet</FieldLabel>
        <NativeSelect
          id="wiz-project-family"
          value={data.projectFamily}
          aria-describedby="wiz-project-family-hint"
          onChange={(event) => updateField("projectFamily", event.target.value)}
        >
          {PROJECT_FAMILY_OPTIONS.map((option) => (
            <option key={option.value || "__empty"} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
        <FieldDescription id="wiz-project-family-hint" className="text-xs">
          Champ optionnel, mémorisé dans les notes du projet lors de la création.
        </FieldDescription>
      </div>
    </div>
  );
}
