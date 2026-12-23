"use client";

import { Pencil, Power, PowerOff, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";

import {
  MappingRuleEditor,
  type MappingRuleEditorSubmitPayload,
} from "@/components/takeoff/MappingRuleEditor";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { LoadingState } from "@/components/layout/loading-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { PageHeader } from "@/components/layout/page-header";
import { StateSign } from "@/components/ui/state-sign";
import {
  fetchEstimateAssemblies,
  type EstimateAssemblySummary,
} from "@/lib/estimates/assemblies-client";
import {
  createTakeoffMappingRule,
  deleteTakeoffMappingRule,
  fetchTakeoffMappingRules,
  isTakeoffApiError,
  updateTakeoffMappingRule,
} from "@/lib/takeoff/client";
import type {
  CreateTakeoffMappingRuleInput,
  TakeoffMappingRule,
  UpdateTakeoffMappingRuleInput,
} from "@/lib/takeoff/types";

const ACTION_LABELS: Record<TakeoffMappingRule["action"], string> = {
  rename: "Renommer",
  set_price: "Fixer le prix",
  set_category: "Fixer la catégorie",
  apply_assembly: "Appliquer un ouvrage",
  skip: "Ignorer",
};

const MATCH_LABELS: Record<TakeoffMappingRule["match_type"], string> = {
  exact: "Exact",
  contains: "Contient",
  regex: "Expression régulière",
};

type EditorState =
  | {
      mode: "create";
      rule: null;
    }
  | {
      mode: "edit";
      rule: TakeoffMappingRule;
    };

const EMPTY_RULES: TakeoffMappingRule[] = [];
const EMPTY_ASSEMBLIES: EstimateAssemblySummary[] = [];

function parsePriorityInput(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;

  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
    return null;
  }

  return parsed;
}

function toErrorMessage(error: unknown, fallback: string) {
  if (isTakeoffApiError(error)) {
    return error.message || fallback;
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return fallback;
}

function assembliesErrorMessage(error: unknown) {
  return toErrorMessage(error, "Impossible de charger les ouvrages pour l’action « Appliquer un ouvrage ».");
}

function formatDate(dateIso: string) {
  const parsed = new Date(dateIso);
  if (Number.isNaN(parsed.getTime())) return "-";
  const day = String(parsed.getDate()).padStart(2, "0");
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const year = parsed.getFullYear();
  return `${day}/${month}/${year}`;
}

function renderActionDetails(
  rule: TakeoffMappingRule,
  assembliesById: Map<string, EstimateAssemblySummary>
) {
  switch (rule.action) {
    case "rename":
      return `=> ${rule.action_params.designation}`;
    case "set_price":
      return `${rule.action_params.unit_price_cents} cts`;
    case "set_category":
      return rule.action_params.category_id;
    case "apply_assembly": {
      const assembly = assembliesById.get(rule.action_params.assembly_id);
      return assembly
        ? `${assembly.name} (${assembly.itemCount} ligne(s))`
        : rule.action_params.assembly_id;
    }
    case "skip":
      return "Ignore l'item source";
    default: {
      const exhaustiveCheck: never = rule;
      return exhaustiveCheck;
    }
  }
}

export function MappingRulesManager() {
  const [search, setSearch] = useState("");
  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [isEditorSubmitting, setIsEditorSubmitting] = useState(false);
  // Whether the member changed anything in the open editor: a typed rule is not thrown away by Escape or an outside
  // press without the question below; an untouched editor closes freely.
  const [editorTouched, setEditorTouched] = useState(false);
  const [askingDiscard, setAskingDiscard] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const keepTypingRef = useRef<HTMLButtonElement>(null);
  const focusBeforeQuestion = useRef<HTMLElement | null>(null);
  const [isReordering, setIsReordering] = useState(false);
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);
  const [priorityDraftById, setPriorityDraftById] = useState<Record<string, string>>(
    {}
  );
  const [priorityDirtyById, setPriorityDirtyById] = useState<Record<string, boolean>>(
    {}
  );
  const [priorityErrorById, setPriorityErrorById] = useState<Record<string, string>>(
    {}
  );
  const confirm = useConfirm();
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const priorityDirtyByIdRef = useRef<Record<string, boolean>>({});

  useEffect(() => {
    priorityDirtyByIdRef.current = priorityDirtyById;
  }, [priorityDirtyById]);

  // The question takes the focus, so that Enter keeps typing and Tab reaches « Abandonner » next.
  useEffect(() => {
    if (askingDiscard) keepTypingRef.current?.focus();
  }, [askingDiscard]);

  const {
    data: rules = EMPTY_RULES,
    error: rulesLoadError,
    isLoading: isRulesLoading,
    isValidating: isRulesRefreshing,
    mutate,
  } = useSWR<TakeoffMappingRule[]>(
    ["takeoff-mapping-rules"],
    () => fetchTakeoffMappingRules(),
    {
      revalidateOnFocus: true,
    }
  );

  const {
    data: assemblies = EMPTY_ASSEMBLIES,
    error: assembliesLoadError,
    isLoading: isAssembliesLoading,
  } = useSWR<EstimateAssemblySummary[]>(
    ["takeoff-mapping-assemblies"],
    () =>
      fetchEstimateAssemblies({
        limit: 100,
        order: "recent",
      }),
    {
      revalidateOnFocus: false,
    }
  );

  const sortedRules = useMemo(() => {
    return [...rules].sort((left, right) => {
      if (left.priority !== right.priority) return left.priority - right.priority;
      return left.created_at.localeCompare(right.created_at);
    });
  }, [rules]);

  useEffect(() => {
    setPriorityDraftById((previousDrafts) => {
      const nextDrafts: Record<string, string> = {};

      sortedRules.forEach((rule) => {
        const hasDraft = Object.prototype.hasOwnProperty.call(
          previousDrafts,
          rule.id
        );
        const keepDraft = hasDraft && priorityDirtyByIdRef.current[rule.id];

        nextDrafts[rule.id] = keepDraft
          ? previousDrafts[rule.id] ?? String(rule.priority)
          : String(rule.priority);
      });

      const previousKeys = Object.keys(previousDrafts);
      const nextKeys = Object.keys(nextDrafts);
      if (previousKeys.length === nextKeys.length) {
        const unchanged = nextKeys.every(
          (key) => previousDrafts[key] === nextDrafts[key]
        );
        if (unchanged) {
          return previousDrafts;
        }
      }

      return nextDrafts;
    });

    setPriorityDirtyById((previousDirty) => {
      const nextDirty: Record<string, boolean> = {};
      sortedRules.forEach((rule) => {
        if (previousDirty[rule.id]) {
          nextDirty[rule.id] = true;
        }
      });

      const previousKeys = Object.keys(previousDirty);
      const nextKeys = Object.keys(nextDirty);
      if (previousKeys.length === nextKeys.length) {
        const unchanged = nextKeys.every((key) => previousDirty[key] === nextDirty[key]);
        if (unchanged) {
          return previousDirty;
        }
      }

      return nextDirty;
    });

    setPriorityErrorById((previousErrors) => {
      const nextErrors: Record<string, string> = {};
      sortedRules.forEach((rule) => {
        if (previousErrors[rule.id]) {
          nextErrors[rule.id] = previousErrors[rule.id] as string;
        }
      });

      const previousKeys = Object.keys(previousErrors);
      const nextKeys = Object.keys(nextErrors);
      if (previousKeys.length === nextKeys.length) {
        const unchanged = nextKeys.every(
          (key) => previousErrors[key] === nextErrors[key]
        );
        if (unchanged) {
          return previousErrors;
        }
      }

      return nextErrors;
    });
  }, [sortedRules]);

  const filteredRules = useMemo(() => {
    const token = search.trim().toLowerCase();
    if (!token) return sortedRules;

    return sortedRules.filter((rule) => {
      if (rule.name.toLowerCase().includes(token)) return true;
      if (rule.match_pattern.toLowerCase().includes(token)) return true;
      if (ACTION_LABELS[rule.action].toLowerCase().includes(token)) return true;
      return false;
    });
  }, [search, sortedRules]);

  const assembliesById = useMemo(() => {
    const map = new Map<string, EstimateAssemblySummary>();
    assemblies.forEach((assembly) => map.set(assembly.id, assembly));
    return map;
  }, [assemblies]);

  const hasPriorityChanges = useMemo(() => {
    return filteredRules.some((rule) => {
      const parsedDraft = parsePriorityInput(priorityDraftById[rule.id] ?? "");
      return parsedDraft !== null && parsedDraft !== rule.priority;
    });
  }, [filteredRules, priorityDraftById]);

  const nextCreatePriority = useMemo(() => {
    if (sortedRules.length === 0) return 10;
    return Math.max(...sortedRules.map((rule) => rule.priority)) + 10;
  }, [sortedRules]);

  const openEditor = useCallback((next: EditorState) => {
    setEditorState(next);
    setEditorTouched(false);
    setAskingDiscard(false);
    setEditorError(null);
    setActionError(null);
    setSuccessMessage(null);
  }, []);

  const closeEditor = useCallback(() => {
    if (isEditorSubmitting) return;
    setEditorState(null);
    setEditorTouched(false);
    setAskingDiscard(false);
    setEditorError(null);
  }, [isEditorSubmitting]);

  const handleEditorSubmit = useCallback(
    async (payload: MappingRuleEditorSubmitPayload) => {
      if (!editorState) return;

      setActionError(null);
      setEditorError(null);
      setAskingDiscard(false);
      setSuccessMessage(null);
      setIsEditorSubmitting(true);

      try {
        if (editorState.mode === "create") {
          await createTakeoffMappingRule(payload as CreateTakeoffMappingRuleInput);
          setSuccessMessage("Règle créée.");
        } else {
          await updateTakeoffMappingRule(
            editorState.rule.id,
            payload as UpdateTakeoffMappingRuleInput
          );
          setSuccessMessage("Règle mise à jour.");
        }

        setEditorState(null);
        setEditorTouched(false);
        await mutate();
      } catch (error) {
        // Said in the dialog, beside the confirmation just pressed: the page behind the backdrop cannot be read.
        setEditorError(
          toErrorMessage(error, "Impossible d’enregistrer la règle de mapping.")
        );
      } finally {
        setIsEditorSubmitting(false);
      }
    },
    [editorState, mutate]
  );

  const handleToggleActive = useCallback(
    async (rule: TakeoffMappingRule) => {
      if (busyRuleId || isEditorSubmitting || isReordering) return;
      setActionError(null);
      setSuccessMessage(null);
      setBusyRuleId(rule.id);

      try {
        await updateTakeoffMappingRule(rule.id, {
          is_active: !rule.is_active,
        });
        setSuccessMessage(rule.is_active ? "Règle désactivée." : "Règle activée.");
        await mutate();
      } catch (error) {
        setActionError(
          toErrorMessage(error, "Impossible de modifier l'état actif/inactif.")
        );
      } finally {
        setBusyRuleId(null);
      }
    },
    [busyRuleId, isEditorSubmitting, isReordering, mutate]
  );

  const handleSaveOrder = useCallback(async () => {
    if (isReordering || isEditorSubmitting) return;

    setActionError(null);
    setSuccessMessage(null);

    const updates: Array<{
      id: string;
      previousPriority: number;
      nextPriority: number;
    }> = [];
    const nextFieldErrors: Record<string, string> = {};

    filteredRules.forEach((rule) => {
      const parsedDraft = parsePriorityInput(priorityDraftById[rule.id] ?? "");
      if (parsedDraft === null) {
        nextFieldErrors[rule.id] = "Entier 0-100000 attendu.";
        return;
      }
      if (parsedDraft !== rule.priority) {
        updates.push({
          id: rule.id,
          previousPriority: rule.priority,
          nextPriority: parsedDraft,
        });
      }
    });

    setPriorityErrorById(nextFieldErrors);

    if (Object.keys(nextFieldErrors).length > 0) {
      setActionError(
        "Corrigez les priorités invalides avant de sauvegarder l'ordre."
      );
      return;
    }

    if (updates.length === 0) {
      setSuccessMessage("Aucun changement de priorité.");
      return;
    }

    setIsReordering(true);
    const appliedUpdates: Array<{ id: string; previousPriority: number }> = [];

    try {
      for (const update of updates) {
        await updateTakeoffMappingRule(update.id, {
          priority: update.nextPriority,
        });
        appliedUpdates.push({
          id: update.id,
          previousPriority: update.previousPriority,
        });
      }

      setPriorityDraftById((previousDrafts) => {
        const nextDrafts = { ...previousDrafts };
        updates.forEach((update) => {
          nextDrafts[update.id] = String(update.nextPriority);
        });
        return nextDrafts;
      });
      setPriorityDirtyById((previousDirty) => {
        const nextDirty = { ...previousDirty };
        updates.forEach((update) => {
          delete nextDirty[update.id];
        });
        return nextDirty;
      });
      setPriorityErrorById((previousErrors) => {
        const nextErrors = { ...previousErrors };
        updates.forEach((update) => {
          delete nextErrors[update.id];
        });
        return nextErrors;
      });

      try {
        await mutate();
        setSuccessMessage("Ordre des priorités enregistré.");
      } catch {
        setActionError(null);
        setSuccessMessage(
          "Ordre des priorités enregistré. Impossible d'actualiser la liste pour le moment."
        );
      }
    } catch (writeError) {
      await Promise.allSettled(
        appliedUpdates.map((update) =>
          updateTakeoffMappingRule(update.id, {
            priority: update.previousPriority,
          })
        )
      );
      await mutate().catch(() => undefined);
      setSuccessMessage(null);
      setActionError(
        toErrorMessage(
          writeError,
          "Impossible de sauvegarder l'ordre des priorités."
        )
      );
    } finally {
      setIsReordering(false);
    }
  }, [filteredRules, isEditorSubmitting, isReordering, mutate, priorityDraftById]);

  const confirmDelete = useCallback(async (targetRule: TakeoffMappingRule) => {
    if (busyRuleId || isReordering || isEditorSubmitting) return;

    const confirmed = await confirm({
      title: "Supprimer la règle",
      description: `La règle « ${targetRule.name} » sera supprimée définitivement.`,
      confirmLabel: "Supprimer la règle",
      tone: "danger",
    });
    if (!confirmed) return;

    setActionError(null);
    setSuccessMessage(null);
    setBusyRuleId(targetRule.id);

    try {
      await deleteTakeoffMappingRule(targetRule.id);
      setSuccessMessage("Règle supprimée.");
      await mutate();
    } catch (error) {
      setActionError(
        toErrorMessage(error, "Impossible de supprimer la règle de mapping.")
      );
    } finally {
      setBusyRuleId(null);
    }
  }, [busyRuleId, confirm, isEditorSubmitting, isReordering, mutate]);

  const openCreate = () => openEditor({ mode: "create", rule: null });
  const askBeforeDiscarding = () => {
    if (isEditorSubmitting) return;
    // A second Escape while the question shows keeps the field the member was typing in, not the question's button.
    if (askingDiscard) return;
    const active = document.activeElement;
    focusBeforeQuestion.current = active instanceof HTMLElement ? active : null;
    setAskingDiscard(true);
  };
  const keepTyping = () => {
    setAskingDiscard(false);
    focusBeforeQuestion.current?.focus();
  };
  const createDisabled = Boolean(editorState) || isEditorSubmitting || isReordering;
  const ruleCount = `${filteredRules.length} règle${filteredRules.length > 1 ? "s" : ""}${
    search.trim() ? ` sur ${sortedRules.length}` : ""}`;

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[{ label: "Administration", href: "/dashboard/admin" }]}
        title="Règles d’enrichissement de l’extraction"
        description="Créez, testez et priorisez les règles d’enrichissement automatique des métrés."
        actions={
          <>
            <Button variant="outline" onClick={() => void mutate()} loading={isRulesRefreshing}>
              Actualiser
            </Button>
            <Button variant="primary" onClick={openCreate} disabled={createDisabled}>
              Nouvelle règle
            </Button>
          </>
        }
      />

      {rulesLoadError && rules.length === 0 ? (
        <Alert variant="danger">
          <AlertDescription>
            {toErrorMessage(rulesLoadError, "Impossible de charger les règles de mapping.")}
          </AlertDescription>
        </Alert>
      ) : null}
      {assembliesLoadError ? (
        <Alert variant="danger">
          <AlertDescription>{assembliesErrorMessage(assembliesLoadError)}</AlertDescription>
        </Alert>
      ) : null}
      {actionError ? (
        <Alert variant="danger">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {successMessage ? (
        <Alert variant="success">
          <AlertDescription>{successMessage}</AlertDescription>
        </Alert>
      ) : null}

      <Dialog open={Boolean(editorState)} onOpenChange={(open) => { if (!open) closeEditor(); }}
        dismissible={!editorTouched && !isEditorSubmitting} onDismissAttempt={askBeforeDiscarding}>
        {editorState ? (
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle className="font-sans text-lg font-semibold">
                {editorState.mode === "edit" ? "Modifier la règle de mapping" : "Nouvelle règle de mapping"}
              </DialogTitle>
              <DialogDescription>
                Configurez la correspondance de désignation et l’action d’enrichissement.
              </DialogDescription>
            </DialogHeader>
            {assembliesLoadError ? (
              // Repeated here: the action « Appliquer un ouvrage » offers no work while the list failed to load.
              <Alert variant="danger">
                <AlertDescription>{assembliesErrorMessage(assembliesLoadError)}</AlertDescription>
              </Alert>
            ) : null}
            <MappingRuleEditor
              key={editorState.mode === "edit" ? editorState.rule.id : "create"}
              mode={editorState.mode}
              initialRule={editorState.rule}
              assemblies={assemblies}
              defaultPriority={nextCreatePriority}
              isSubmitting={isEditorSubmitting}
              onCancel={closeEditor}
              onSubmit={handleEditorSubmit}
              onEdit={() => setEditorTouched(true)}
              footerStatus={askingDiscard ? (
                <div role="alert" className="flex flex-col gap-2">
                  <p className="m-0 text-sm font-medium text-foreground">Abandonner la règle en cours ?</p>
                  <div className="flex flex-wrap gap-2">
                    <Button ref={keepTypingRef} size="sm" variant="outline" onClick={keepTyping}>
                      Continuer la saisie
                    </Button>
                    <Button size="sm" variant="danger" onClick={closeEditor}>Abandonner</Button>
                  </div>
                </div>
              ) : editorError ? (
                <p role="alert" className="m-0 flex min-w-0 items-start gap-2 text-sm text-danger">
                  <span className="flex h-5 items-center"><StateSign kind="blocking" /></span>
                  <span className="min-w-0 break-words">{editorError}</span>
                </p>
              ) : null}
            />
          </DialogContent>
        ) : null}
      </Dialog>

      <RegisterCard
        flush
        title="Règles"
        actions={
          <div className="w-full sm:w-64">
            <label htmlFor="mapping-rules-search" className="sr-only">Rechercher</label>
            <Input
              id="mapping-rules-search"
              type="search"
              size="sm"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Nom, pattern ou action"
            />
          </div>
        }
        footer={
          <>
            <p className="typo-meta">
              {ruleCount} · {isAssembliesLoading ? "ouvrages : chargement…" : `${assemblies.length} ouvrage(s)`}
            </p>
            <Button
              variant="outline"
              onClick={() => void handleSaveOrder()}
              disabled={!hasPriorityChanges || isEditorSubmitting}
              loading={isReordering}
            >
              Enregistrer l’ordre
            </Button>
          </>
        }
      >
        {isRulesLoading ? (
          <LoadingState label="Chargement des règles de mapping…" />
        ) : filteredRules.length === 0 ? (
          <p className="border-t border-border-subtle px-6 py-12 text-center text-sm text-muted-foreground">
            Aucune règle de mapping.
          </p>
        ) : (
          <RegisterTableScroll label="Règles de mapping">
            <table className="register-table" data-register="synthese">
              <thead>
                <tr>
                  <th scope="col" data-sticky="start">Priorité</th>
                  <th scope="col">État</th>
                  <th scope="col">Nom</th>
                  <th scope="col">Match</th>
                  <th scope="col">Action</th>
                  <th scope="col">Créée le</th>
                  <th scope="col" data-sticky="end" className="text-end">Opérations</th>
                </tr>
              </thead>
              <tbody>
                {filteredRules.map((rule) => {
                  const draftPriority = priorityDraftById[rule.id] ?? String(rule.priority);
                  const isBusy = busyRuleId === rule.id;
                  const rowDisabled = isBusy || isEditorSubmitting || isReordering;
                  const priorityError = priorityErrorById[rule.id];
                  const match = `${MATCH_LABELS[rule.match_type]} · ${rule.match_pattern}`;
                  const action = `${ACTION_LABELS[rule.action]} · ${renderActionDetails(rule, assembliesById)}`;
                  return (
                    <tr key={rule.id}>
                      <td data-sticky="start" className="w-24">
                        <CellInput
                          type="number"
                          min={0}
                          max={100000}
                          step={1}
                          inputMode="numeric"
                          className="typo-data w-20"
                          aria-invalid={priorityError ? true : undefined}
                          aria-describedby={priorityError ? `mapping-rule-priority-error-${rule.id}` : undefined}
                          aria-label={`Priorité de ${rule.name}`}
                          value={draftPriority}
                          onChange={(event) => {
                            setPriorityDraftById((previous) => ({
                              ...previous,
                              [rule.id]: event.target.value,
                            }));
                            setPriorityDirtyById((previous) => ({
                              ...previous,
                              [rule.id]: true,
                            }));
                            setPriorityErrorById((previous) => {
                              if (!previous[rule.id]) return previous;
                              const next = { ...previous };
                              delete next[rule.id];
                              return next;
                            });
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter") return;
                            event.preventDefault();
                            void handleSaveOrder();
                          }}
                          disabled={isBusy || isReordering}
                        />
                        {priorityError ? (
                          <p id={`mapping-rule-priority-error-${rule.id}`} className="pb-1 text-micro text-danger">
                            {priorityError}
                          </p>
                        ) : null}
                      </td>
                      <td>
                        <Badge size="sm" variant={rule.is_active ? "success" : "neutral"}>
                          {rule.is_active ? "Active" : "Inactive"}
                        </Badge>
                      </td>
                      <td className="max-w-64 font-medium">
                        <OneLine>{rule.name}</OneLine>
                      </td>
                      {/* Read whole, wrapping: a pattern or an action cut to one line is a rule that cannot be checked. */}
                      <td className="max-w-72 min-w-48 py-1 typo-data break-words whitespace-normal">{match}</td>
                      <td className="max-w-80 min-w-48 py-1 typo-data break-words whitespace-normal">{action}</td>
                      <td className="typo-data">{formatDate(rule.created_at)}</td>
                      <td data-sticky="end">
                        <div className="flex justify-end gap-1">
                          <IconButton
                            label={`Modifier ${rule.name}`}
                            icon={<Pencil />}
                            onClick={() => openEditor({ mode: "edit", rule })}
                            disabled={rowDisabled}
                          />
                          <IconButton
                            label={`${rule.is_active ? "Désactiver" : "Activer"} ${rule.name}`}
                            icon={rule.is_active ? <PowerOff /> : <Power />}
                            onClick={() => void handleToggleActive(rule)}
                            disabled={rowDisabled}
                          />
                          <IconButton
                            label={`Supprimer ${rule.name}`}
                            icon={<Trash2 />}
                            onClick={() => void confirmDelete(rule)}
                            disabled={rowDisabled}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </RegisterTableScroll>
        )}
      </RegisterCard>
    </div>
  );
}
