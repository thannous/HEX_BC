import { useId } from "react";

import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";

type Option = { value: string; label: string };
export type RuleOptions = { types: readonly Option[]; scopes: readonly Option[]; actions: readonly Option[] };

/** A rule as its form writes it: the threshold in the unit the person reads. */
export type RuleValues = {
  rule_type: string;
  scope_type: string;
  scope_id: string;
  threshold_value: number;
  action: string;
  is_active: boolean;
};

/** The fields of a rule, new or existing. */
export function RuleFields({ values, options }: Readonly<{ values: RuleValues; options: RuleOptions }>) {
  const id = useId();
  const select = (field: "rule_type" | "scope_type" | "action", label: string, choices: readonly Option[]) => (
    <Field>
      <FieldLabel htmlFor={`${id}-${field}`}>{label}</FieldLabel>
      <NativeSelect id={`${id}-${field}`} name={field} defaultValue={values[field]}>
        {choices.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </NativeSelect>
    </Field>
  );
  return (
    <>
      {select("rule_type", "Type", options.types)}
      {select("action", "Action", options.actions)}
      {select("scope_type", "Portée", options.scopes)}
      <Field>
        <FieldLabel htmlFor={`${id}-scope_id`}>Identifiant visé</FieldLabel>
        <Input id={`${id}-scope_id`} name="scope_id" defaultValue={values.scope_id} placeholder="Facultatif" />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-threshold_value`}>Seuil</FieldLabel>
        <Input id={`${id}-threshold_value`} name="threshold_value" type="number" min="0" step="0.01" required
          defaultValue={values.threshold_value} aria-describedby={`${id}-threshold-hint`} />
        <FieldDescription id={`${id}-threshold-hint`} className="text-xs">
          Approbation : montant en € HT. La règle joue dès ce seuil.
        </FieldDescription>
      </Field>
      <label className="flex items-center gap-2 text-sm text-foreground-secondary sm:mt-4 sm:h-(--density-input-h) pointer-coarse:min-h-11">
        <input type="checkbox" name="is_active" defaultChecked={values.is_active} />
        Active
      </label>
    </>
  );
}
