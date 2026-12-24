"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { CircleOffIcon, CirclePlayIcon, Trash2Icon } from "lucide-react";

import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TaskDialogContent } from "@/components/ui/task-dialog";

type RuleAction = (formData: FormData) => Promise<void>;
type Option = { value: string; label: string };

/** A rule as its form writes it: the threshold in the unit the person reads. */
export type EditableRule = {
  id: string;
  rule_type: string;
  scope_type: string;
  scope_id: string;
  threshold_value: number;
  action: string;
  is_active: boolean;
};

/**
 * The end of a rule's row: « Modifier » opens its form, the menu turns it off or deletes it. The server actions stay the
 * single source of each write.
 */
export function RuleRowActions({ rule, typeLabel, scopeLabel, options, updateAction, toggleAction, deleteAction }: Readonly<{
  rule: EditableRule;
  /** « Marge minimum » */
  typeLabel: string;
  /** « Global » */
  scopeLabel: string;
  options: { types: readonly Option[]; scopes: readonly Option[]; actions: readonly Option[] };
  updateAction: RuleAction;
  toggleAction: RuleAction;
  deleteAction: RuleAction;
}>) {
  const id = useId();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();
  const name = `${typeLabel} · ${scopeLabel}`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(async () => {
      await updateAction(data);
      setEditing(false);
    });
  }

  function toggle() {
    const data = new FormData();
    data.set("rule_id", rule.id);
    data.set("rule_type", rule.rule_type);
    data.set("scope_type", rule.scope_type);
    data.set("scope_id", rule.scope_id);
    data.set("threshold_value", String(rule.threshold_value));
    data.set("action", rule.action);
    data.set("next_is_active", rule.is_active ? "false" : "true");
    startTransition(() => toggleAction(data));
  }

  async function remove() {
    const confirmed = await confirm({
      title: "Supprimer la règle ?",
      description: `La règle « ${name} » sera supprimée définitivement.`,
      confirmLabel: "Supprimer",
      tone: "danger",
    });
    if (!confirmed) return;
    const data = new FormData();
    data.set("rule_id", rule.id);
    startTransition(() => deleteAction(data));
  }

  const select = (field: "rule_type" | "scope_type" | "action", label: string, choices: readonly Option[]) => (
    <Field>
      <FieldLabel htmlFor={`${id}-${field}`}>{label}</FieldLabel>
      <NativeSelect id={`${id}-${field}`} name={field} defaultValue={rule[field]}>
        {choices.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </NativeSelect>
    </Field>
  );

  return (
    <div className="flex items-center justify-end gap-2">
      <Button variant="outline" size="sm" aria-label={`Modifier ${name}`} disabled={pending} onClick={() => setEditing(true)}>
        Modifier
      </Button>
      <RowActionsMenu name={name} disabled={pending} actions={[
        rule.is_active
          ? { label: "Désactiver", icon: <CircleOffIcon />, onSelect: toggle }
          : { label: "Activer", icon: <CirclePlayIcon />, onSelect: toggle },
        { label: "Supprimer", icon: <Trash2Icon />, destructive: true, onSelect: () => void remove() },
      ]} />
      <Dialog open={editing} onOpenChange={setEditing}>
        {editing ? (
          <TaskDialogContent
            title="Modifier la règle"
            meta={name}
            bodyLabel="Réglages de la règle"
            actions={<>
              <Button variant="outline" disabled={pending} onClick={() => setEditing(false)}>Annuler</Button>
              <Button type="submit" form={`${id}-form`} loading={pending}>Enregistrer</Button>
            </>}
          >
            <form id={`${id}-form`} onSubmit={submit} className="grid gap-4 text-start sm:grid-cols-2">
              <input type="hidden" name="rule_id" value={rule.id} />
              {select("rule_type", "Type", options.types)}
              {select("action", "Action", options.actions)}
              {select("scope_type", "Portée", options.scopes)}
              <Field>
                <FieldLabel htmlFor={`${id}-scope_id`}>Identifiant visé</FieldLabel>
                <Input id={`${id}-scope_id`} name="scope_id" defaultValue={rule.scope_id} placeholder="Identifiant, facultatif" />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-threshold_value`}>Seuil</FieldLabel>
                <Input id={`${id}-threshold_value`} name="threshold_value" type="number" min="0" step="0.01" required
                  defaultValue={rule.threshold_value} />
              </Field>
              <label className="flex items-center gap-2 self-end text-sm text-foreground-secondary sm:h-(--density-input-h) pointer-coarse:min-h-11">
                <input type="checkbox" name="is_active" defaultChecked={rule.is_active} />
                Active
              </label>
            </form>
          </TaskDialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
