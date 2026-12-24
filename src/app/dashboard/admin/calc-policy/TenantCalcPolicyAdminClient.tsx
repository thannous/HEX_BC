"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { saveTenantCalcDefaults } from "@/app/dashboard/_actions/tenant-calc-policy";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  parseTenantCalcDefaultsForm,
  type TenantCalcDefaultsField,
  type TenantCalcDefaultsFieldErrors,
  type TenantCalcDefaultsForm,
} from "@/lib/estimates/calc-policy-defaults";

type TenantCalcPolicyAdminClientProps = {
  initialForm: Omit<TenantCalcDefaultsForm, "changeReason">;
  lastChange: { reason: string; updatedAt: string } | null;
};

/** Ordre des champs à l'écran : le premier refusé reçoit le focus. */
const FIELD_ORDER: readonly { field: TenantCalcDefaultsField; suffix: string }[] = [
  { field: "saleCoefficientFo", suffix: "fo" },
  { field: "saleCoefficientMo", suffix: "mo" },
  { field: "allowedTaxRates", suffix: "rates" },
  { field: "changeReason", suffix: "reason" },
];

const SAVED_MESSAGE = "Réglages enregistrés.";

const LAST_CHANGE_FORMAT = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

type TextFieldProps = {
  id: string;
  field: TenantCalcDefaultsField;
  label: string;
  hint?: string;
  value: string;
  error?: string;
  disabled: boolean;
  multiline?: boolean;
  onChange: (field: TenantCalcDefaultsField, value: string) => void;
};

function TextField({ id, field, label, hint, value, error, disabled, multiline = false, onChange }: Readonly<TextFieldProps>) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  const shared = {
    id,
    value,
    disabled,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy,
  } as const;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {multiline ? (
        <Textarea {...shared} rows={2} maxLength={500} onChange={(event) => onChange(field, event.currentTarget.value)} />
      ) : (
        <Input
          {...shared}
          type="text"
          inputMode={field === "allowedTaxRates" ? "text" : "decimal"}
          autoComplete="off"
          onChange={(event) => onChange(field, event.currentTarget.value)}
        />
      )}
      {hint ? <FieldDescription id={`${id}-hint`} className="text-xs">{hint}</FieldDescription> : null}
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </div>
  );
}

/**
 * Un administrateur règle les coefficients de vente par défaut et les taux
 * de TVA autorisés de son entreprise.
 */
export function TenantCalcPolicyAdminClient({ initialForm, lastChange }: Readonly<TenantCalcPolicyAdminClientProps>) {
  const router = useRouter();
  const fieldId = useId();
  const [form, setForm] = useState<TenantCalcDefaultsForm>({ ...initialForm, changeReason: "" });
  const [errors, setErrors] = useState<TenantCalcDefaultsFieldErrors>({});
  const [status, setStatus] = useState<{ kind: "success" | "danger"; message: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function updateField(field: TenantCalcDefaultsField, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
    setStatus(null);
  }

  function showErrors(fieldErrors: TenantCalcDefaultsFieldErrors) {
    setErrors(fieldErrors);
    const first = FIELD_ORDER.find(({ field }) => fieldErrors[field]);
    if (first) document.getElementById(`${fieldId}-${first.suffix}`)?.focus();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseTenantCalcDefaultsForm(form);
    if (!parsed.ok) {
      showErrors(parsed.errors);
      // Each refused field says why, and the first one takes the focus.
      setStatus(null);
      return;
    }
    startTransition(async () => {
      const result = await saveTenantCalcDefaults(form);
      if (result.ok) {
        setForm({ ...result.form, changeReason: "" });
        setErrors({});
        setStatus({ kind: "success", message: SAVED_MESSAGE });
        router.refresh();
      } else {
        showErrors(result.errors ?? {});
        setStatus({ kind: "danger", message: result.message });
      }
    });
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Calcul des devis" },
        ]}
        title="Calcul des devis"
      />

      <div className="flex max-w-3xl flex-col gap-4">
        {status ? <Alert variant={status.kind}>{status.message}</Alert> : null}

        <form
          noValidate
          aria-label="Coefficients par défaut et TVA autorisée"
          onSubmit={handleSubmit}
          data-slot="card" className="flex min-w-0 flex-col gap-4 rounded-card border border-border bg-surface p-card"
        >
          <p className="text-sm text-muted-foreground">
            Pour les nouveaux devis ; les devis existants gardent leurs coefficients.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id={`${fieldId}-fo`}
              field="saleCoefficientFo"
              label="Coefficient de vente FO par défaut"
              value={form.saleCoefficientFo}
              error={errors.saleCoefficientFo}
              disabled={isPending}
              onChange={updateField}
            />
            <TextField
              id={`${fieldId}-mo`}
              field="saleCoefficientMo"
              label="Coefficient de vente MO par défaut"
              value={form.saleCoefficientMo}
              error={errors.saleCoefficientMo}
              disabled={isPending}
              onChange={updateField}
            />
          </div>
          <TextField
            id={`${fieldId}-rates`}
            field="allowedTaxRates"
            label="Taux de TVA autorisés"
            hint="En %, séparés par « ; ». Un taux retiré bloque le gel des lignes qui l’utilisent, brouillons compris."
            value={form.allowedTaxRates}
            error={errors.allowedTaxRates}
            disabled={isPending}
            onChange={updateField}
          />
          <TextField
            id={`${fieldId}-reason`}
            field="changeReason"
            label="Motif du changement"
            value={form.changeReason}
            error={errors.changeReason}
            disabled={isPending}
            multiline
            onChange={updateField}
          />
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            {lastChange ? (
              <p>Dernier changement le {LAST_CHANGE_FORMAT.format(new Date(lastChange.updatedAt))} : « {lastChange.reason} »</p>
            ) : null}
            <p>
              Calcul des nouveaux devis : <span data-testid="tenant-calc-policy-engine">Moteur 3 (coefficients de vente)</span>
            </p>
          </div>
          <div>
            <Button type="submit" className="w-full sm:w-auto" disabled={isPending}>
              {isPending ? "Enregistrement…" : "Enregistrer les réglages"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
