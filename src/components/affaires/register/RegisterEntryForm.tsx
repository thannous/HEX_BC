import { Plus } from "lucide-react";

import {
  AFFAIRE_REGISTER_KIND_LABELS,
  AFFAIRE_REGISTER_SCOPE_LABELS,
  AFFAIRE_REGISTER_SEVERITY_LABELS,
  type AffaireRegisterScopeOptions,
} from "@/lib/affaires/register";

import type { RegisterEntryFormState } from "./registerTypes";
import { buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";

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

export function RegisterEntryForm({
  form,
  activeScopeOptions,
  versionId,
  isMutationPending,
  isExpanded,
  canCreateEntry,
  formHint,
  formReadinessMessage,
  scopeHelpMessage,
  onToggleExpanded,
  onUpdateForm,
  onScopeTypeChange,
  onCreateEntry,
}: Readonly<RegisterEntryFormProps>) {
  if (!isExpanded) {
    return (
      <button
        type="button"
        className="register-add-point"
        onClick={() => onToggleExpanded(true)}
      >
        <Plus size={17} aria-hidden="true" />
        Ajouter un point
      </button>
    );
  }

  return (
    <div className="mt-4 rounded-card border border-border bg-surface-subtle/80 p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            Ajouter un point manuel
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Utilisez ce formulaire pour tracer une hypothèse métier ou une pièce
            manquante non détectée automatiquement.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="rounded-full bg-surface px-2 py-1 text-xs text-muted-foreground">
            Création historisée
          </div>
          <button
            type="button"
            className="rounded-control border border-border bg-surface px-4 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted"
            onClick={() => onToggleExpanded(false)}
          >
            Fermer
          </button>
        </div>
      </div>
      <p className="mt-4 text-xs text-muted-foreground">{formHint}</p>
      <div className="mt-4 grid gap-4 lg:grid-cols-6">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-1">
          Type
          <NativeSelect
            size="sm"
            className="min-h-[44px] text-xs sm:min-h-0"
            name="register-kind"
            autoComplete="off"
            value={form.kind}
            onChange={(event) =>
              onUpdateForm("kind", event.target.value as RegisterEntryFormState["kind"])
            }
          >
            {Object.entries(AFFAIRE_REGISTER_KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-1">
          Sévérité
          <NativeSelect
            size="sm"
            className="min-h-[44px] text-xs sm:min-h-0"
            name="register-severity"
            autoComplete="off"
            value={form.severity}
            onChange={(event) =>
              onUpdateForm(
                "severity",
                event.target.value as RegisterEntryFormState["severity"]
              )
            }
          >
            {Object.entries(AFFAIRE_REGISTER_SEVERITY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-1">
          Scope
          <NativeSelect
            size="sm"
            className="min-h-[44px] text-xs sm:min-h-0"
            name="register-scope"
            autoComplete="off"
            value={form.scopeType}
            onChange={(event) =>
              onScopeTypeChange(
                event.target.value as RegisterEntryFormState["scopeType"]
              )
            }
          >
            {Object.entries(AFFAIRE_REGISTER_SCOPE_LABELS).map(([value, label]) => (
              <option
                key={value}
                value={value}
                disabled={value === "exception" && !versionId}
              >
                {label}
              </option>
            ))}
          </NativeSelect>
        </label>
        {form.scopeType === "lot" || form.scopeType === "line" ? (
          <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-3">
            {form.scopeType === "lot" ? "Lot cible" : "Ligne cible"}
            <NativeSelect
              size="sm"
              aria-label={form.scopeType === "lot" ? "Lot cible" : "Ligne cible"}
              className="min-h-[44px] text-xs sm:min-h-0"
              name={form.scopeType === "lot" ? "register-lot" : "register-line"}
              autoComplete="off"
              value={form.scopeId}
              onChange={(event) => onUpdateForm("scopeId", event.target.value)}
            >
              <option value="">
                {form.scopeType === "lot"
                  ? "Sélectionner un lot"
                  : "Sélectionner une ligne"}
              </option>
              {activeScopeOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </label>
        ) : null}
        {form.scopeType === "exception" ? (
          <>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-2">
              Référence exception
              <input
                className="min-h-[44px] rounded-control border border-border bg-surface px-2 py-2 text-xs text-foreground-secondary sm:min-h-0"
                name="register-exception-ref"
                autoComplete="off"
                spellCheck={false}
                placeholder="Ex. EXC-12…"
                value={form.scopeRef}
                onChange={(event) => onUpdateForm("scopeRef", event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-2">
              Libellé exception
              <input
                className="min-h-[44px] rounded-control border border-border bg-surface px-2 py-2 text-xs text-foreground-secondary sm:min-h-0"
                name="register-exception-label"
                autoComplete="off"
                placeholder="Ex. Réserve acoustique hall…"
                value={form.scopeLabel}
                onChange={(event) => onUpdateForm("scopeLabel", event.target.value)}
              />
            </label>
          </>
        ) : null}
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-6">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-4">
          Texte
          <textarea
            rows={3}
            className="min-h-[44px] rounded-control border border-border bg-surface px-2 py-2 text-xs text-foreground-secondary sm:min-h-0"
            name="register-text"
            placeholder="Décrivez le point à arbitrer, à confirmer ou la pièce attendue…"
            value={form.text}
            onChange={(event) => onUpdateForm("text", event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-2">
          Source documentaire (facultatif)
          <input
            className="min-h-[44px] rounded-control border border-border bg-surface px-2 py-2 text-xs text-foreground-secondary sm:min-h-0"
            name="register-source"
            autoComplete="off"
            placeholder="Ex. note-client-v3.pdf…"
            value={form.sourceFileName}
            onChange={(event) => onUpdateForm("sourceFileName", event.target.value)}
          />
        </label>
      </div>
      <p
        className={`mt-4 text-xs ${
          canCreateEntry
            ? "text-success"
            : scopeHelpMessage || form.text.trim().length > 0
              ? "text-warning"
              : "text-muted-foreground"
        }`}
        aria-live="polite"
      >
        {formReadinessMessage}
      </p>
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          className={buttonVariants({ variant: "primary", size: "md" })}
          disabled={!canCreateEntry || isMutationPending}
          onClick={onCreateEntry}
        >
          Ajouter au registre
        </button>
      </div>
    </div>
  );
}
