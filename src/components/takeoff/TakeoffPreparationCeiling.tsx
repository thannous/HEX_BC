"use client";

import { useId, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import { euroCentsForUsd, NANO_USD_PER_CENT, parseCeilingCents, usdCentsForEuros } from "@/lib/ai/request-ceilings";
import { euroInputFromCents } from "@/lib/money";
import type { TakeoffPaymentSettings } from "./useTakeoffPaymentSettings";

/** A custom amount belongs only to this launch and this read of the payer's profile. */
export function usePreparationCeiling(payment: TakeoffPaymentSettings, asPage: boolean, planSetId: string | null | undefined) {
  const { data, choice } = payment;
  const [edit, setEdit] = useState<{ data: typeof data; planSetId: typeof planSetId; text: string | null; confirmed: boolean }>();
  const defaultCost = asPage && payment.value.source === "personal_api_key" && data ? choice?.expectedMaxCostCents : undefined;
  const current = edit && edit.data === data && edit.planSetId === planSetId ? edit : undefined;
  const defaultEuros = defaultCost ? euroCentsForUsd(defaultCost) : 0;
  const text = current?.text ?? euroInputFromCents(defaultEuros);
  const cents = parseCeilingCents(text);
  const custom = cents !== defaultEuros;
  const cost = !custom ? defaultCost : cents && usdCentsForEuros(cents);
  const maximum = data?.tenantMaxCostCents ?? defaultCost;
  const error = !defaultCost ? null : !cost ? "Saisissez un montant positif avec deux décimales au maximum."
    : maximum && cost > maximum ? `La limite de l’entreprise est de ${formatUsdCeiling(maximum * NANO_USD_PER_CENT)}. Saisissez au maximum ${euroInputFromCents(euroCentsForUsd(maximum + 1) - 1)} €.` : null;
  const launchChoice = useMemo(() => {
    if (!defaultCost || !custom) return choice;
    if (!choice || error || !cost || !cents) return undefined;
    return { ...choice, expectedMaxCostCents: cost, customCeiling: { euroCents: cents, expectedDefaultCostCents: defaultCost } };
  }, [defaultCost, custom, choice, error, cost, cents]);
  return {
    choice: launchChoice,
    error,
    // A saved draft can confirm the plans, never a new read of the key or a changed amount.
    needsConfirmation: Boolean(defaultCost && (!current?.confirmed || error)),
    confirm: () => setEdit({ data, planSetId, text: current?.text ?? null, confirmed: true }),
    reset: () => setEdit(undefined),
    field: defaultCost ? {
      text, error, custom, defaultEuros, cost: cost || null,
      change: (next: string | null) => setEdit({ data, planSetId, text: next, confirmed: false }),
    } : null,
  };
}

export function TakeoffPreparationCeiling({ field, disabled, onChange }: {
  field: NonNullable<ReturnType<typeof usePreparationCeiling>["field"]>;
  disabled: boolean;
  onChange?: () => void;
}) {
  const id = useId();
  const change = (text: string | null) => { field.change(text); onChange?.(); };
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-1 text-sm">
    <label htmlFor={id} className="font-medium">Plafond pour ce métré</label>
    <div className="flex items-center gap-2">
      <Input id={id} size="sm" inputMode="decimal" aria-label="Plafond pour ce métré en euros"
        className="w-28 text-right tabular-nums" value={field.text} disabled={disabled}
        aria-invalid={Boolean(field.error)} aria-describedby={id + "-amount"}
        onChange={event => change(event.currentTarget.value)} />
      <span aria-hidden="true">€</span>
    </div>
    <span id={id + "-amount"} role="status" className={field.error ? "text-danger" : "tabular-nums text-muted-foreground"}>
      {field.error ?? (field.cost && `Soit ${formatUsdCeiling(field.cost * NANO_USD_PER_CENT)}`)}
    </span>
    {field.custom && <Button type="button" variant="link" size="sm" disabled={disabled} onClick={() => change(null)}>
      Rétablir {euroInputFromCents(field.defaultEuros)} €
    </Button>}
  </div>;
}
