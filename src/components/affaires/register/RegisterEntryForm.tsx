import { useId } from "react";
import { Plus } from "lucide-react";

import {
  AFFAIRE_REGISTER_KIND_LABELS,
  AFFAIRE_REGISTER_SCOPE_LABELS,
  AFFAIRE_REGISTER_SEVERITY_LABELS,
  type AffaireRegisterScopeOptions,
} from "@/lib/affaires/register";

import type { RegisterEntryFormState } from "./registerTypes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type RegisterEntryFormProps = {
  form: RegisterEntryFormState;
  activeScopeOptions: AffaireRegisterScopeOptions["lots"] | AffaireRegisterScopeOptions["lines"];
  versionId: string | null;
  isMutationPending: boolean;
  isExpanded: boolean;
  canCreateEntry: boolean;
  formHint: string;
  formReadinessMessage: string;
  scopeHelpMessage: string | null;
  onToggleExpanded: (next: boolean) => void;
  onUpdateForm: <K extends keyof RegisterEntryFormState>(
    key: K,
    value: RegisterEntryFormState[K]
  ) => void;
  onScopeTypeChange: (value: RegisterEntryFormState["scopeType"]) => void;
  onCreateEntry: () => void;
};

const FIELD_LABEL = "flex min-w-0 flex-col gap-1 text-xs font-medium text-foreground-secondary";

/** The outline action that opens the form, at the start of the card's foot. */
export function RegisterAddPointButton({ onOpen }: Readonly<{ onOpen: () => void }>) {
  return (
    <Button variant="outline" size="lg" className="px-4 text-sm" onClick={onOpen}>
      <Plus aria-hidden="true" />
      Ajouter un point
    </Button>
  );
}

/**
 * A point typed by the chiffreur, in place in the card: its fields on the card's hairline rhythm, then its two actions
 * in its foot. Adding is the form's one step forward, so it is its only ink button.
 */
export function RegisterEntryForm({
  form,
  activeScopeOptions,
  versionId,
  isMutationPending,
  canCreateEntry,
  formHint,
  formReadinessMessage,
  scopeHelpMessage,
  onToggleExpanded,
  onUpdateForm,
  onScopeTypeChange,
  onCreateEntry,
}: Readonly<Omit<RegisterEntryFormProps, "isExpanded">>) {
  const headingId = useId();
  const readinessId = useId();

  return (
    <section aria-labelledby={headingId} className="border-t border-border-subtle">
      <div className="flex max-w-3xl flex-col gap-4 px-6 py-6">
        <div>
          <h3 id={headingId} className="text-sm font-semibold text-foreground">Ajouter un point manuel</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Utilisez ce formulaire pour tracer une hypothèse métier ou une pièce manquante non détectée automatiquement.
          </p>
          <p className="mt-1 text-sm text-muted-foreground">{formHint}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className={FIELD_LABEL}>
            Type
            <NativeSelect
              name="register-kind"
              autoComplete="off"
              value={form.kind}
              onChange={(event) =>
                onUpdateForm("kind", event.target.value as RegisterEntryFormState["kind"])
              }
            >
              {Object.entries(AFFAIRE_REGISTER_KIND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </NativeSelect>
          </label>
          <label className={FIELD_LABEL}>
            Sévérité
            <NativeSelect
              name="register-severity"
              autoComplete="off"
              value={form.severity}
              onChange={(event) =>
                onUpdateForm("severity", event.target.value as RegisterEntryFormState["severity"])
              }
            >
              {Object.entries(AFFAIRE_REGISTER_SEVERITY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </NativeSelect>
          </label>
          <label className={FIELD_LABEL}>
            Scope
            <NativeSelect
              name="register-scope"
              autoComplete="off"
              value={form.scopeType}
              onChange={(event) =>
                onScopeTypeChange(event.target.value as RegisterEntryFormState["scopeType"])
              }
            >
              {Object.entries(AFFAIRE_REGISTER_SCOPE_LABELS).map(([value, label]) => (
                <option key={value} value={value} disabled={value === "exception" && !versionId}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
        {form.scopeType === "lot" || form.scopeType === "line" ? (
          <label className={FIELD_LABEL}>
            {form.scopeType === "lot" ? "Lot cible" : "Ligne cible"}
            <NativeSelect
              aria-label={form.scopeType === "lot" ? "Lot cible" : "Ligne cible"}
              name={form.scopeType === "lot" ? "register-lot" : "register-line"}
              autoComplete="off"
              value={form.scopeId}
              onChange={(event) => onUpdateForm("scopeId", event.target.value)}
            >
              <option value="">
                {form.scopeType === "lot" ? "Sélectionner un lot" : "Sélectionner une ligne"}
              </option>
              {activeScopeOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </NativeSelect>
          </label>
        ) : null}
        {form.scopeType === "exception" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={FIELD_LABEL}>
              Référence exception
              <Input
                name="register-exception-ref"
                autoComplete="off"
                spellCheck={false}
                placeholder="Ex. EXC-12…"
                value={form.scopeRef}
                onChange={(event) => onUpdateForm("scopeRef", event.target.value)}
              />
            </label>
            <label className={FIELD_LABEL}>
              Libellé exception
              <Input
                name="register-exception-label"
                autoComplete="off"
                placeholder="Ex. Réserve acoustique hall…"
                value={form.scopeLabel}
                onChange={(event) => onUpdateForm("scopeLabel", event.target.value)}
              />
            </label>
          </div>
        ) : null}
        <label className={FIELD_LABEL}>
          Texte
          <Textarea
            rows={3}
            className="min-h-20 py-2 text-sm"
            name="register-text"
            placeholder="Décrivez le point à arbitrer, à confirmer ou la pièce attendue…"
            value={form.text}
            onChange={(event) => onUpdateForm("text", event.target.value)}
          />
        </label>
        <label className={FIELD_LABEL}>
          Source documentaire (facultatif)
          <Input
            name="register-source"
            autoComplete="off"
            placeholder="Ex. note-client-v3.pdf…"
            value={form.sourceFileName}
            onChange={(event) => onUpdateForm("sourceFileName", event.target.value)}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-border-subtle px-6 py-4">
        <p
          id={readinessId}
          className={cn(
            "m-0 min-w-0 flex-[1_1_16rem] text-sm",
            canCreateEntry
              ? "text-success"
              : scopeHelpMessage || form.text.trim().length > 0
                ? "text-warning"
                : "text-muted-foreground"
          )}
          aria-live="polite"
        >
          {formReadinessMessage}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="lg" className="px-4 text-sm" onClick={() => onToggleExpanded(false)}>
            Fermer
          </Button>
          <Button
            size="lg"
            className="px-4 text-sm"
            aria-describedby={readinessId}
            disabled={!canCreateEntry || isMutationPending}
            onClick={onCreateEntry}
          >
            Ajouter au registre
          </Button>
        </div>
      </div>
    </section>
  );
}
