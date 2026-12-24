"use client";

import { useState, useTransition, type FormEvent } from "react";
import { CircleOffIcon, CirclePlayIcon, Trash2Icon } from "lucide-react";

import { FormDialog } from "@/components/admin/FormDialog";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { Button } from "@/components/ui/button";

import { RuleFields, type RuleOptions, type RuleValues } from "./RuleFields";

type RuleAction = (formData: FormData) => Promise<void>;
/** A rule of the list, as its form writes it. */
export type EditableRule = RuleValues & { id: string };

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
  options: RuleOptions;
  updateAction: RuleAction;
  toggleAction: RuleAction;
  deleteAction: RuleAction;
}>) {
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
      <FormDialog open={editing} onClose={() => setEditing(false)} title="Modifier la règle" submitLabel="Enregistrer"
        pending={pending} onSubmit={submit} className="grid gap-4 text-start sm:grid-cols-2">
        <input type="hidden" name="rule_id" value={rule.id} />
        <RuleFields values={rule} options={options} />
      </FormDialog>
    </div>
  );
}
