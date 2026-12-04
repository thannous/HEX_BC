"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";

import type { EstimateAssemblySummary } from "@/lib/estimates/assemblies-client";
import type {
  CreateTakeoffMappingRuleInput,
  TakeoffMappingRule,
  TakeoffMappingRuleAction,
  TakeoffMappingRuleMatchType,
  UpdateTakeoffMappingRuleInput,
} from "@/lib/takeoff/types";

const MATCH_TYPE_OPTIONS: Array<{
  value: TakeoffMappingRuleMatchType;
  label: string;
  description: string;
}> = [
  {
    value: "contains",
    label: "Contient",
    description: "Le pattern peut apparaître n'importe où dans la désignation.",
  },
  {
    value: "exact",
    label: "Exact",
    description: "La désignation doit correspondre exactement au pattern.",
  },
  {
    value: "regex",
    label: "Expression régulière",
    description: "Utilise une expression régulière (mode insensible à la casse).",
  },
];

const ACTION_OPTIONS: Array<{
  value: TakeoffMappingRuleAction;
  label: string;
  description: string;
}> = [
  {
    value: "rename",
    label: "Renommer",
    description: "Remplace la désignation source par la désignation cible.",
  },
  {
    value: "set_price",
    label: "Fixer le prix",
    description: "Force le prix unitaire en centimes.",
  },
  {
    value: "set_category",
    label: "Fixer la catégorie",
    description: "Assigne une catégorie via son UUID.",
  },
  {
    value: "apply_assembly",
    label: "Appliquer un ouvrage",
    description: "Applique un ouvrage prédéfini.",
  },
  {
    value: "skip",
    label: "Ignorer",
    description: "Ignore l'item (aucune transformation).",
  },
];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type MappingRuleEditorMode = "create" | "edit";

type MappingRuleEditorFormState = {
  name: string;
  matchPattern: string;
  matchType: TakeoffMappingRuleMatchType;
  action: TakeoffMappingRuleAction;
  priority: string;
  isActive: boolean;
  renameDesignation: string;
  setPriceCents: string;
  setCategoryId: string;
  applyAssemblyId: string;
  previewDesignation: string;
};

type MappingRuleEditorErrors = Partial<{
  name: string;
  matchPattern: string;
  priority: string;
  renameDesignation: string;
  setPriceCents: string;
  setCategoryId: string;
  applyAssemblyId: string;
}>;

// Each field that can be refused, in the order of the form: after a refused submit, focus goes to
// the first refused one so that its reason, linked by aria-describedby, is read.
const ERROR_FIELD_IDS: Record<keyof MappingRuleEditorErrors, string> = {
  name: "mapping-rule-name",
  matchPattern: "mapping-rule-match-pattern",
  priority: "mapping-rule-priority",
  renameDesignation: "mapping-rule-action-rename",
  setPriceCents: "mapping-rule-action-price",
  setCategoryId: "mapping-rule-action-category",
  applyAssemblyId: "mapping-rule-action-assembly",
};

function errorIdOf(key: keyof MappingRuleEditorErrors) {
  return `${ERROR_FIELD_IDS[key]}-error`;
}

type PreviewResult = {
  state: "idle" | "match" | "no-match" | "invalid";
  message: string;
};

export type MappingRuleEditorSubmitPayload =
  | CreateTakeoffMappingRuleInput
  | UpdateTakeoffMappingRuleInput;

export type MappingRuleEditorProps = {
  mode: MappingRuleEditorMode;
  initialRule?: TakeoffMappingRule | null;
  assemblies?: EstimateAssemblySummary[];
  defaultPriority?: number;
  isSubmitting?: boolean;
  onCancel?: () => void;
  onSubmit: (payload: MappingRuleEditorSubmitPayload) => Promise<void> | void;
};

function parsePriorityOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed)) return null;

  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
    return null;
  }

  return parsed;
}

function toInitialFormState(
  mode: MappingRuleEditorMode,
  initialRule: TakeoffMappingRule | null | undefined,
  defaultPriority: number
): MappingRuleEditorFormState {
  if (mode === "edit" && initialRule) {
    return {
      name: initialRule.name,
      matchPattern: initialRule.match_pattern,
      matchType: initialRule.match_type,
      action: initialRule.action,
      priority: String(initialRule.priority),
      isActive: initialRule.is_active,
      renameDesignation:
        initialRule.action === "rename"
          ? initialRule.action_params.designation
          : "",
      setPriceCents:
        initialRule.action === "set_price"
          ? String(initialRule.action_params.unit_price_cents)
          : "",
      setCategoryId:
        initialRule.action === "set_category"
          ? initialRule.action_params.category_id
          : "",
      applyAssemblyId:
        initialRule.action === "apply_assembly"
          ? initialRule.action_params.assembly_id
          : "",
      previewDesignation: initialRule.match_pattern,
    };
  }

  return {
    name: "",
    matchPattern: "",
    matchType: "contains",
    action: "rename",
    priority: String(defaultPriority),
    isActive: true,
    renameDesignation: "",
    setPriceCents: "",
    setCategoryId: "",
    applyAssemblyId: "",
    previewDesignation: "",
  };
}

function validateFormState(
  state: MappingRuleEditorFormState,
  assemblies: EstimateAssemblySummary[],
  options: {
    allowAssemblyIdOutsideLoadedList?: string | null;
  } = {}
): MappingRuleEditorErrors {
  const errors: MappingRuleEditorErrors = {};

  if (!state.name.trim()) {
    errors.name = "Le nom est obligatoire.";
  } else if (state.name.trim().length > 160) {
    errors.name = "Le nom doit contenir au maximum 160 caractères.";
  }

  if (!state.matchPattern.trim()) {
    errors.matchPattern = "Le pattern est obligatoire.";
  } else if (state.matchPattern.trim().length > 500) {
    errors.matchPattern = "Le pattern doit contenir au maximum 500 caractères.";
  } else if (state.matchType === "regex") {
    try {
      new RegExp(state.matchPattern.trim());
    } catch {
      errors.matchPattern = "Le pattern regex est invalide.";
    }
  }

  const parsedPriority = parsePriorityOrNull(state.priority);
  if (parsedPriority === null) {
    errors.priority = "La priorité doit être un entier entre 0 et 100000.";
  }

  if (state.action === "rename") {
    if (!state.renameDesignation.trim()) {
      errors.renameDesignation = "La désignation cible est obligatoire.";
    } else if (state.renameDesignation.trim().length > 500) {
      errors.renameDesignation =
        "La désignation cible doit contenir au maximum 500 caractères.";
    }
  }

  if (state.action === "set_price") {
    const parsedPrice = parsePriorityOrNull(state.setPriceCents);
    if (parsedPrice === null) {
      errors.setPriceCents = "Le prix unitaire doit être un entier positif ou nul.";
    }
  }

  if (state.action === "set_category") {
    const normalizedCategoryId = state.setCategoryId.trim();
    if (!normalizedCategoryId) {
      errors.setCategoryId = "L'UUID de catégorie est obligatoire.";
    } else if (!UUID_PATTERN.test(normalizedCategoryId)) {
      errors.setCategoryId = "UUID de catégorie invalide.";
    }
  }

  if (state.action === "apply_assembly") {
    const normalizedAssemblyId = state.applyAssemblyId.trim();
    const allowedAssemblyId =
      options.allowAssemblyIdOutsideLoadedList?.trim() ?? null;
    if (!normalizedAssemblyId) {
      errors.applyAssemblyId = "Sélectionnez un ouvrage valide.";
    } else if (!UUID_PATTERN.test(normalizedAssemblyId)) {
      errors.applyAssemblyId = "UUID d'ouvrage invalide.";
    } else if (
      assemblies.length > 0 &&
      !assemblies.some((assembly) => assembly.id === normalizedAssemblyId) &&
      normalizedAssemblyId !== allowedAssemblyId
    ) {
      errors.applyAssemblyId =
        "L'ouvrage sélectionné est introuvable dans la liste chargée.";
    }
  }

  return errors;
}

function evaluatePreview(
  matchType: TakeoffMappingRuleMatchType,
  matchPattern: string,
  designation: string
): PreviewResult {
  const normalizedPattern = matchPattern.trim();
  const normalizedDesignation = designation.trim();

  if (!normalizedDesignation) {
    return {
      state: "idle",
      message: "Saisissez une désignation de test pour vérifier la règle.",
    };
  }

  if (!normalizedPattern) {
    return {
      state: "invalid",
      message: "Le pattern est vide : impossible de calculer une correspondance.",
    };
  }

  if (matchType === "exact") {
    const isMatch =
      normalizedDesignation.toLowerCase() === normalizedPattern.toLowerCase();
    return {
      state: isMatch ? "match" : "no-match",
      message: isMatch
        ? "Correspondance détectée (exacte)."
        : "Aucune correspondance (exacte).",
    };
  }

  if (matchType === "contains") {
    const isMatch = normalizedDesignation
      .toLowerCase()
      .includes(normalizedPattern.toLowerCase());
    return {
      state: isMatch ? "match" : "no-match",
      message: isMatch
        ? "Correspondance détectée (contient)."
        : "Aucune correspondance (contient).",
    };
  }

  try {
    const isMatch = new RegExp(normalizedPattern, "i").test(normalizedDesignation);
    return {
      state: isMatch ? "match" : "no-match",
      message: isMatch
        ? "Correspondance détectée (regex)."
        : "Aucune correspondance (regex).",
    };
  } catch {
    return {
      state: "invalid",
      message: "Regex invalide : corrigez le pattern pour activer l'aperçu.",
    };
  }
}

function buildMappingRulePayload(
  state: MappingRuleEditorFormState
): CreateTakeoffMappingRuleInput {
  const common = {
    name: state.name.trim(),
    match_pattern: state.matchPattern.trim(),
    match_type: state.matchType,
    priority: parsePriorityOrNull(state.priority) ?? 0,
    is_active: state.isActive,
  };

  switch (state.action) {
    case "rename":
      return {
        ...common,
        action: "rename",
        action_params: {
          designation: state.renameDesignation.trim(),
        },
      };
    case "set_price":
      return {
        ...common,
        action: "set_price",
        action_params: {
          unit_price_cents: parsePriorityOrNull(state.setPriceCents) ?? 0,
        },
      };
    case "set_category":
      return {
        ...common,
        action: "set_category",
        action_params: {
          category_id: state.setCategoryId.trim(),
        },
      };
    case "apply_assembly":
      return {
        ...common,
        action: "apply_assembly",
        action_params: {
          assembly_id: state.applyAssemblyId.trim(),
        },
      };
    case "skip":
      return {
        ...common,
        action: "skip",
        action_params: {},
      };
    default: {
      const exhaustiveCheck: never = state.action;
      return exhaustiveCheck;
    }
  }
}

export function MappingRuleEditor({
  mode,
  initialRule = null,
  assemblies = [],
  defaultPriority = 100,
  isSubmitting = false,
  onCancel,
  onSubmit,
}: MappingRuleEditorProps) {
  const [state, setState] = useState<MappingRuleEditorFormState>(() =>
    toInitialFormState(mode, initialRule, defaultPriority)
  );
  const [errors, setErrors] = useState<MappingRuleEditorErrors>({});
  const focusFirstError = useRef(false);

  useEffect(() => {
    if (!focusFirstError.current) return;
    focusFirstError.current = false;
    const first = (Object.keys(ERROR_FIELD_IDS) as Array<keyof MappingRuleEditorErrors>).find((key) => errors[key]);
    if (first) document.getElementById(ERROR_FIELD_IDS[first])?.focus();
  }, [errors]);

  const previewResult = useMemo(
    () => evaluatePreview(state.matchType, state.matchPattern, state.previewDesignation),
    [state.matchPattern, state.matchType, state.previewDesignation]
  );
  const selectedAssemblyMissing = useMemo(() => {
    if (state.action !== "apply_assembly") return false;
    const normalizedAssemblyId = state.applyAssemblyId.trim();
    if (!normalizedAssemblyId) return false;

    return !assemblies.some((assembly) => assembly.id === normalizedAssemblyId);
  }, [assemblies, state.action, state.applyAssemblyId]);

  const previewClassName = (() => {
    if (previewResult.state === "match") return "text-success";
    if (previewResult.state === "no-match") return "text-muted-foreground";
    if (previewResult.state === "invalid") return "text-danger";
    return "text-muted-foreground";
  })();

  const submitLabel = mode === "edit" ? "Enregistrer la règle" : "Créer la règle";

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const allowedAssemblyId =
      mode === "edit" && initialRule?.action === "apply_assembly"
        ? initialRule.action_params.assembly_id
        : null;
    const nextErrors = validateFormState(state, assemblies, {
      allowAssemblyIdOutsideLoadedList: allowedAssemblyId,
    });
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      focusFirstError.current = true;
      return;
    }

    const payload =
      buildMappingRulePayload(state);
    await Promise.resolve(onSubmit(payload));
  }

  function setField<Key extends keyof MappingRuleEditorFormState>(
    key: Key,
    value: MappingRuleEditorFormState[Key]
  ) {
    setState((previous) => ({
      ...previous,
      [key]: value,
    }));
  }

  function clearError<K extends keyof MappingRuleEditorErrors>(key: K) {
    setErrors((previous) => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }

  return (
    <Card className="p-4 sm:p-6">
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-foreground">
          {mode === "edit"
            ? "Modifier la règle de mapping"
            : "Nouvelle règle de mapping"}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Configurez la correspondance de désignation et l&apos;action d&apos;enrichissement.
        </p>
      </div>

      <form className="space-y-6" onSubmit={handleSubmit}>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <FieldLabel className="mb-2" htmlFor="mapping-rule-name">
              Nom de la règle
            </FieldLabel>
            <Input
              id="mapping-rule-name"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? errorIdOf("name") : undefined}
              value={state.name}
              onChange={(event) => {
                setField("name", event.target.value);
                clearError("name");
              }}
              placeholder="Ex. : Renommage tube PVC"
              disabled={isSubmitting}
            />
            {errors.name ? (
              <p id={errorIdOf("name")} className="mt-1 text-xs text-danger">{errors.name}</p>
            ) : null}
          </div>

          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-match-type">
              Type de match
            </FieldLabel>
            <NativeSelect
              id="mapping-rule-match-type"
              value={state.matchType}
              onChange={(event) => {
                setField("matchType", event.target.value as TakeoffMappingRuleMatchType);
                clearError("matchPattern");
              }}
              disabled={isSubmitting}
            >
              {MATCH_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
            <p className="mt-1 text-xs text-muted-foreground">
              {MATCH_TYPE_OPTIONS.find((option) => option.value === state.matchType)?.description}
            </p>
          </div>

          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-match-pattern">
              Pattern de correspondance
            </FieldLabel>
            <Input
              id="mapping-rule-match-pattern"
              aria-invalid={errors.matchPattern ? true : undefined}
              aria-describedby={errors.matchPattern ? errorIdOf("matchPattern") : undefined}
              value={state.matchPattern}
              onChange={(event) => {
                setField("matchPattern", event.target.value);
                clearError("matchPattern");
              }}
              placeholder={
                state.matchType === "regex" ? "Ex. : ^tube\\s+pvc(\\s+\\d+)?$" : "Ex. : tube pvc"
              }
              disabled={isSubmitting}
            />
            {errors.matchPattern ? (
              <p id={errorIdOf("matchPattern")} className="mt-1 text-xs text-danger">{errors.matchPattern}</p>
            ) : null}
          </div>
        </div>

        <div className="rounded-card border border-border bg-surface-subtle p-4">
          <FieldLabel className="mb-2" htmlFor="mapping-rule-preview-designation">
            Test de désignation (aperçu)
          </FieldLabel>
          <Input
            id="mapping-rule-preview-designation"
            value={state.previewDesignation}
            onChange={(event) => setField("previewDesignation", event.target.value)}
            placeholder="Ex. : Tube PVC DN40"
            disabled={isSubmitting}
          />
          <p className={`mt-2 text-sm ${previewClassName}`}>{previewResult.message}</p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-action">
              Action
            </FieldLabel>
            <NativeSelect
              id="mapping-rule-action"
              value={state.action}
              onChange={(event) =>
                setField("action", event.target.value as TakeoffMappingRuleAction)
              }
              disabled={isSubmitting}
            >
              {ACTION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
            <p className="mt-1 text-xs text-muted-foreground">
              {ACTION_OPTIONS.find((option) => option.value === state.action)?.description}
            </p>
          </div>

          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-priority">
              Priorité
            </FieldLabel>
            <Input
              id="mapping-rule-priority"
              type="number"
              min={0}
              max={100000}
              step={1}
              inputMode="numeric"
              aria-invalid={errors.priority ? true : undefined}
              aria-describedby={errors.priority ? errorIdOf("priority") : undefined}
              value={state.priority}
              onChange={(event) => {
                setField("priority", event.target.value);
                clearError("priority");
              }}
              disabled={isSubmitting}
            />
            {errors.priority ? (
              <p id={errorIdOf("priority")} className="mt-1 text-xs text-danger">{errors.priority}</p>
            ) : null}
          </div>
        </div>

        {state.action === "rename" ? (
          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-action-rename">
              Nouvelle désignation
            </FieldLabel>
            <Input
              id="mapping-rule-action-rename"
              aria-invalid={errors.renameDesignation ? true : undefined}
              aria-describedby={errors.renameDesignation ? errorIdOf("renameDesignation") : undefined}
              value={state.renameDesignation}
              onChange={(event) => {
                setField("renameDesignation", event.target.value);
                clearError("renameDesignation");
              }}
              placeholder="Ex. : Tube PVC pression"
              disabled={isSubmitting}
            />
            {errors.renameDesignation ? (
              <p id={errorIdOf("renameDesignation")} className="mt-1 text-xs text-danger">{errors.renameDesignation}</p>
            ) : null}
          </div>
        ) : null}

        {state.action === "set_price" ? (
          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-action-price">
              Prix unitaire (centimes)
            </FieldLabel>
            <Input
              id="mapping-rule-action-price"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              aria-invalid={errors.setPriceCents ? true : undefined}
              aria-describedby={errors.setPriceCents ? errorIdOf("setPriceCents") : undefined}
              value={state.setPriceCents}
              onChange={(event) => {
                setField("setPriceCents", event.target.value);
                clearError("setPriceCents");
              }}
              placeholder="Ex. : 1890"
              disabled={isSubmitting}
            />
            {errors.setPriceCents ? (
              <p id={errorIdOf("setPriceCents")} className="mt-1 text-xs text-danger">{errors.setPriceCents}</p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                1890 = 18,90 dans la devise du devis.
              </p>
            )}
          </div>
        ) : null}

        {state.action === "set_category" ? (
          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-action-category">
              UUID catégorie
            </FieldLabel>
            <Input
              id="mapping-rule-action-category"
              aria-invalid={errors.setCategoryId ? true : undefined}
              aria-describedby={errors.setCategoryId ? errorIdOf("setCategoryId") : undefined}
              value={state.setCategoryId}
              onChange={(event) => {
                setField("setCategoryId", event.target.value);
                clearError("setCategoryId");
              }}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              disabled={isSubmitting}
            />
            {errors.setCategoryId ? (
              <p id={errorIdOf("setCategoryId")} className="mt-1 text-xs text-danger">{errors.setCategoryId}</p>
            ) : null}
          </div>
        ) : null}

        {state.action === "apply_assembly" ? (
          <div>
            <FieldLabel className="mb-2" htmlFor="mapping-rule-action-assembly">
              Ouvrage
            </FieldLabel>
            <NativeSelect
              id="mapping-rule-action-assembly"
              aria-invalid={errors.applyAssemblyId ? true : undefined}
              aria-describedby={errors.applyAssemblyId ? errorIdOf("applyAssemblyId") : undefined}
              value={state.applyAssemblyId}
              onChange={(event) => {
                setField("applyAssemblyId", event.target.value);
                clearError("applyAssemblyId");
              }}
              disabled={
                isSubmitting || (assemblies.length === 0 && !selectedAssemblyMissing)
              }
            >
              <option value="">
                {assemblies.length === 0
                  ? "Aucun ouvrage disponible"
                  : "Sélectionner un ouvrage"}
              </option>
              {selectedAssemblyMissing ? (
                <option value={state.applyAssemblyId}>
                  Ouvrage existant ({state.applyAssemblyId})
                </option>
              ) : null}
              {assemblies.map((assembly) => (
                <option key={assembly.id} value={assembly.id}>
                  {assembly.name} ({assembly.itemCount} ligne(s))
                </option>
              ))}
            </NativeSelect>
            {errors.applyAssemblyId ? (
              <p id={errorIdOf("applyAssemblyId")} className="mt-1 text-xs text-danger">{errors.applyAssemblyId}</p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                Chargé depuis la bibliothèque d&apos;ouvrages de l&apos;organisation (limite 100).
              </p>
            )}
          </div>
        ) : null}

        {state.action === "skip" ? (
          <div className="rounded-card border border-border bg-surface-subtle p-4 text-sm text-muted-foreground">
            Cette action ignore l&apos;item source : aucun paramètre supplémentaire requis.
          </div>
        ) : null}

        <label className="flex items-center gap-4">
          <input
            type="checkbox"
            checked={state.isActive}
            onChange={(event) => setField("isActive", event.target.checked)}
            disabled={isSubmitting}
          />
          <span className="text-sm font-medium text-foreground-secondary">
            Règle active
          </span>
        </label>

        <div className="flex flex-wrap justify-end gap-4">
          {onCancel ? (
            <Button
              variant="outline"
              size="lg"
              onClick={onCancel}
              disabled={isSubmitting}
            >
              Annuler
            </Button>
          ) : null}
          <Button type="submit" variant="primary" size="lg" loading={isSubmitting}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Card>
  );
}
