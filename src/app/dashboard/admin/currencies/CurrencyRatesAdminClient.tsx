"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import useSWR from "swr";

import { useConfirm } from "@/components/feedback/confirm-provider";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { FilterRow } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { Field, FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { resolveEnvelopeErrorMessage } from "@/lib/estimates/client-errors";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";
import { isRecord } from "@/lib/value-guards";

type CurrencyRateRecord = {
  id: string;
  from_currency: string;
  to_currency: string;
  rate: number;
  effective_date: string | null;
  source: string | null;
  is_active: boolean;
  updated_at: string | null;
};

type CurrencyRatesResponse = {
  items: CurrencyRateRecord[];
};

type CurrencyRateDraft = {
  from_currency: string;
  to_currency: string;
  rate: string;
  effective_date: string;
  source: string;
  is_active: boolean;
};

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  error?: {
    message?: string;
  };
};

const DEFAULT_CURRENCY = "EUR";
function toStringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function toNumberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value.trim().replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toBooleanValue(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
  }
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  return null;
}

function normalizeCurrencyCode(value: string | null | undefined): string {
  const normalized = value?.trim().toUpperCase();
  return normalized && normalized.length > 0 ? normalized : DEFAULT_CURRENCY;
}

function extractRowsFromPayload(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }

  if (!isRecord(payload)) {
    return [];
  }

  if ("ok" in payload || "data" in payload || "error" in payload) {
    const envelope = payload as ApiEnvelope<unknown>;
    return extractRowsFromPayload(envelope.data);
  }

  const candidateKeys = [
    "items",
    "rates",
    "rows",
    "currency_rates",
    "currencyRates",
    "data",
  ] as const;

  for (const key of candidateKeys) {
    if (Array.isArray(payload[key])) {
      return payload[key];
    }
  }

  return [];
}

function normalizeCurrencyRate(
  value: unknown,
  index: number
): CurrencyRateRecord | null {
  if (!isRecord(value)) return null;

  const fromCurrency = normalizeCurrencyCode(
    toStringValue(value.from_currency) ??
      toStringValue(value.base_currency) ??
      toStringValue(value.fromCurrency)
  );
  const toCurrency = normalizeCurrencyCode(
    toStringValue(value.to_currency) ??
      toStringValue(value.quote_currency) ??
      toStringValue(value.toCurrency)
  );
  const rate =
    toNumberValue(value.rate) ??
    toNumberValue(value.rate_value) ??
    toNumberValue(value.exchange_rate);
  const id =
    toStringValue(value.id) ??
    `${fromCurrency}-${toCurrency}-${toStringValue(value.updated_at) ?? index}`;

  if (!id || !fromCurrency || !toCurrency || rate === null) {
    return null;
  }

  const effectiveDate =
    toStringValue(value.effective_date) ??
    toStringValue(value.effectiveDate) ??
    null;
  const source = toStringValue(value.source) ?? toStringValue(value.provider) ?? null;
  const isActive =
    toBooleanValue(value.is_active) ?? toBooleanValue(value.active) ?? true;
  const updatedAt =
    toStringValue(value.updated_at) ?? toStringValue(value.updatedAt) ?? null;

  return {
    id,
    from_currency: fromCurrency,
    to_currency: toCurrency,
    rate,
    effective_date: effectiveDate,
    source,
    is_active: isActive,
    updated_at: updatedAt,
  };
}

function toRateDraft(rate: CurrencyRateRecord): CurrencyRateDraft {
  return {
    from_currency: rate.from_currency,
    to_currency: rate.to_currency,
    rate: String(rate.rate).replace(".", ","),
    effective_date: (rate.effective_date ?? "").slice(0, 10),
    source: rate.source ?? "",
    is_active: rate.is_active,
  };
}

/** Whether a row holds something to save. */
function isRateChanged(rate: CurrencyRateRecord, draft: CurrencyRateDraft) {
  const saved = toRateDraft(rate);
  return draft.rate !== saved.rate || draft.effective_date !== saved.effective_date
    || draft.source !== saved.source || draft.is_active !== saved.is_active;
}

function parseRateInput(input: string): number {
  const normalized = input.trim().replace(",", ".");
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error("Le taux doit être un nombre positif.");
  }
  return parsed;
}

function normalizeCreateOrUpdateInput(draft: CurrencyRateDraft) {
  const from = normalizeCurrencyCode(draft.from_currency);
  const to = normalizeCurrencyCode(draft.to_currency);
  if (from === to) {
    throw new Error("Les devises source et cible doivent être différentes.");
  }

  const rate = parseRateInput(draft.rate);
  const effectiveDate = draft.effective_date.trim();
  const source = draft.source.trim();

  return {
    from_currency: from,
    to_currency: to,
    rate,
    ...(effectiveDate.length > 0 ? { effective_date: effectiveDate } : {}),
    ...(source.length > 0 ? { source } : {}),
    is_active: draft.is_active,
  };
}

function normalizeUpdateInput(draft: CurrencyRateDraft) {
  const rate = parseRateInput(draft.rate);
  const effectiveDate = draft.effective_date.trim();
  const source = draft.source.trim();

  return {
    rate,
    ...(effectiveDate.length > 0 ? { effective_date: effectiveDate } : {}),
    ...(source.length > 0 ? { source } : {}),
    is_active: draft.is_active,
  };
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

function buildRatesQuery(filters: {
  from: string;
  to: string;
  includeInactive: boolean;
}) {
  const params = new URLSearchParams();
  if (filters.from.trim().length > 0) {
    params.set("from_currency", normalizeCurrencyCode(filters.from));
  }
  if (filters.to.trim().length > 0) {
    params.set("to_currency", normalizeCurrencyCode(filters.to));
  }
  if (filters.includeInactive) {
    params.set("include_inactive", "true");
  }
  return params.toString();
}

async function fetchCurrencyRates([
  route,
  from,
  to,
  includeInactive,
]: readonly [string, string, string, boolean]): Promise<CurrencyRatesResponse> {
  const query = buildRatesQuery({
    from,
    to,
    includeInactive,
  });
  const url = query.length > 0 ? `${route}?${query}` : route;

  const response = await fetch(url, {
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(resolveEnvelopeErrorMessage(payload, "Impossible de charger les taux de change."));
  }

  const rows = extractRowsFromPayload(payload);
  const items = rows
    .map((row, index) => normalizeCurrencyRate(row, index))
    .filter((row): row is CurrencyRateRecord => row !== null)
    .sort((left, right) => {
      const pair = `${left.from_currency}/${left.to_currency}`.localeCompare(
        `${right.from_currency}/${right.to_currency}`
      );
      if (pair !== 0) return pair;
      return (
        new Date(right.updated_at ?? "").getTime() -
        new Date(left.updated_at ?? "").getTime()
      );
    });

  return { items };
}

async function createCurrencyRate(payload: {
  from_currency: string;
  to_currency: string;
  rate: number;
  effective_date?: string;
  source?: string;
  is_active: boolean;
}) {
  const response = await fetch("/api/currency-rates", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(resolveEnvelopeErrorMessage(body, "Impossible de créer le taux de change."));
  }
}

async function updateCurrencyRate(input: {
  id: string;
  rate: number;
  effective_date?: string;
  source?: string;
  is_active: boolean;
}) {
  const response = await fetch(`/api/currency-rates/${encodeURIComponent(input.id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      rate: input.rate,
      effective_date: input.effective_date,
      source: input.source,
      is_active: input.is_active,
    }),
  });

  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(resolveEnvelopeErrorMessage(body, "Impossible de mettre à jour le taux de change."));
  }
}

async function deleteCurrencyRate(id: string) {
  const response = await fetch(`/api/currency-rates/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(resolveEnvelopeErrorMessage(payload, "Impossible de supprimer le taux de change."));
  }
}

export function CurrencyRatesAdminClient() {
  const confirm = useConfirm();
  const fieldId = useId();
  const [filters, setFilters] = useState({
    from: "",
    to: "",
    includeInactive: false,
  });
  const [createDraft, setCreateDraft] = useState<CurrencyRateDraft>({
    from_currency: "EUR",
    to_currency: "USD",
    rate: "1",
    effective_date: "",
    source: "",
    is_active: true,
  });
  const [drafts, setDrafts] = useState<Record<string, CurrencyRateDraft>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const swrKey = useMemo(
    () =>
      ["/api/currency-rates", filters.from, filters.to, filters.includeInactive] as const,
    [filters.from, filters.to, filters.includeInactive]
  );
  const { data, error, isLoading, isValidating, mutate } = useSWR<CurrencyRatesResponse>(
    swrKey,
    fetchCurrencyRates
  );

  useEffect(() => {
    const nextDrafts = Object.fromEntries(
      (data?.items ?? []).map((item) => [item.id, toRateDraft(item)])
    );
    setDrafts(nextDrafts);
  }, [data?.items]);

  const loadError = userErrorMessage(error, "Impossible de charger les taux de change.");
  const items = data?.items ?? [];
  const hasFilters = Boolean(filters.from || filters.to || filters.includeInactive);
  const clearFilters = () => setFilters({ from: "", to: "", includeInactive: false });

  function resetMessages() {
    setActionError(null);
    setSuccessMessage(null);
  }

  function updateRowDraft(
    id: string,
    patch: Partial<CurrencyRateDraft>
  ) {
    setDrafts((current) => {
      const currentDraft = current[id];
      if (!currentDraft) return current;
      return {
        ...current,
        [id]: {
          ...currentDraft,
          ...patch,
        },
      };
    });
  }

  function updateCreateDraft(patch: Partial<CurrencyRateDraft>) {
    setCreateDraft((current) => ({ ...current, ...patch }));
  }

  async function handleCreate() {
    resetMessages();
    setCreating(true);

    try {
      const payload = normalizeCreateOrUpdateInput(createDraft);
      await createCurrencyRate(payload);
      await mutate();
      setCreateDraft((current) => ({
        ...current,
        rate: "1",
        source: "",
      }));
      setSuccessMessage(
        `Taux ${payload.from_currency}/${payload.to_currency} créé.`
      );
    } catch (createError) {
      setActionError(userErrorMessage(createError, "Impossible de créer le taux de change.", OUTCOME_UNKNOWN_MESSAGE));
    } finally {
      setCreating(false);
    }
  }

  async function handleUpdate(id: string) {
    const draft = drafts[id];
    if (!draft) return;

    resetMessages();
    setUpdatingId(id);

    try {
      const payload = normalizeUpdateInput(draft);
      await updateCurrencyRate({
        id,
        ...payload,
      });
      await mutate();
      setSuccessMessage(
        `Taux ${draft.from_currency}/${draft.to_currency} mis à jour.`
      );
    } catch (updateError) {
      setActionError(userErrorMessage(updateError, "Impossible de mettre à jour le taux de change."));
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleDelete(rate: CurrencyRateRecord) {
    const confirmed = await confirm({
      title: `Supprimer le taux ${rate.from_currency}/${rate.to_currency} ?`,
      description: "Suppression définitive.",
      confirmLabel: "Supprimer",
      tone: "danger",
    });
    if (!confirmed) return;

    resetMessages();
    setDeletingId(rate.id);

    try {
      await deleteCurrencyRate(rate.id);
      await mutate();
      setSuccessMessage(
        `Taux ${rate.from_currency}/${rate.to_currency} supprimé.`
      );
    } catch (deleteError) {
      setActionError(userErrorMessage(deleteError, "Impossible de supprimer le taux de change."));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Taux de change" },
        ]}
        title="Taux de change"
        actions={
          <IconButton label="Actualiser" variant="outline" size="icon" icon={<RefreshCwIcon aria-hidden="true" />}
            loading={isValidating} onClick={() => void mutate()} />
        }
      />

      <div className="flex flex-col gap-6">
        {actionError ? <Alert variant="danger">{actionError}</Alert> : null}
        {successMessage ? <Alert variant="success">{successMessage}</Alert> : null}

        <RegisterCard title="Nouveau taux">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[repeat(3,minmax(0,1fr))_10.5rem_minmax(0,1fr)_auto] lg:items-end">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-create-from`}>Devise source</FieldLabel>
              <Input
                id={`${fieldId}-create-from`}
                type="text"
                className="font-mono uppercase"
                value={createDraft.from_currency}
                onChange={(event) =>
                  updateCreateDraft({ from_currency: event.target.value.toUpperCase() })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-create-to`}>Devise cible</FieldLabel>
              <Input
                id={`${fieldId}-create-to`}
                type="text"
                className="font-mono uppercase"
                value={createDraft.to_currency}
                onChange={(event) =>
                  updateCreateDraft({ to_currency: event.target.value.toUpperCase() })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-create-rate`}>Taux</FieldLabel>
              <Input
                id={`${fieldId}-create-rate`}
                type="text"
                inputMode="decimal"
                className="font-mono"
                value={createDraft.rate}
                onChange={(event) => updateCreateDraft({ rate: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-create-date`}>Date d&apos;effet</FieldLabel>
              <Input
                id={`${fieldId}-create-date`}
                type="date"
                value={createDraft.effective_date}
                onChange={(event) => updateCreateDraft({ effective_date: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-create-source`}>Origine</FieldLabel>
              <Input
                id={`${fieldId}-create-source`}
                type="text"
                placeholder="Ex. BCE"
                value={createDraft.source}
                onChange={(event) => updateCreateDraft({ source: event.target.value })}
              />
            </Field>
            <div className="flex flex-nowrap items-end gap-4">
              <label className="flex h-(--density-input-h) pointer-coarse:min-h-11 items-center gap-2 text-sm text-foreground-secondary">
                <input
                  type="checkbox"
                  checked={createDraft.is_active}
                  onChange={(event) => updateCreateDraft({ is_active: event.target.checked })}
                />
                Actif
              </label>
              <Button
                variant="primary"
                size="lg"
                leftIcon={<PlusIcon aria-hidden="true" />}
                onClick={() => void handleCreate()}
                disabled={creating}
              >
                {creating ? "Création…" : "Créer"}
              </Button>
            </div>
          </div>
        </RegisterCard>

        <RegisterCard flush title="Taux enregistrés">
          <FilterRow
            label="Filtres des taux"
            count={!data ? undefined : items.length > 0 ? plural(items.length, "taux", "taux")
              // The empty list already says it on screen: announced only.
              : <span className="sr-only">0 taux</span>}
            onClear={hasFilters ? clearFilters : undefined}
          >
            {([["from", "Devise source"], ["to", "Devise cible"]] as const).map(([key, label]) => (
              <Input
                key={key}
                size="sm"
                type="text"
                className="w-40 flex-none"
                aria-label={label}
                placeholder={label}
                value={filters[key]}
                onChange={(event) => setFilters((current) => ({ ...current, [key]: event.target.value.toUpperCase() }))}
              />
            ))}
            <label>
              <input
                type="checkbox"
                checked={filters.includeInactive}
                onChange={(event) => setFilters((current) => ({ ...current, includeInactive: event.target.checked }))}
              />
              Afficher les inactifs
            </label>
          </FilterRow>
          {isLoading ? (
            <LoadingState label="Chargement des taux de change…" className="min-h-40" />
          ) : error ? (
            <div className="p-6">
              <Alert variant="danger" action={<Button variant="outline" size="sm" onClick={() => void mutate()}>Réessayer</Button>}>
                {loadError}
              </Alert>
            </div>
          ) : items.length === 0 ? (
            <EmptyState variant="plain" title={hasFilters ? "Aucun résultat" : "Aucun taux de change"} />
          ) : (
            <RegisterTableScroll label="Taux de change enregistrés">
              <table className="register-table [--register-table-edge:var(--space-6)]" data-register="atelier">
                <thead>
                  <tr>
                    <th scope="col">Source</th>
                    <th scope="col">Cible</th>
                    <th scope="col">Taux</th>
                    <th scope="col">Date d&apos;effet</th>
                    <th scope="col" className="w-full">Origine</th>
                    <th scope="col">État</th>
                    <th scope="col">Dernière mise à jour</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((rate) => {
                      const rowDraft = drafts[rate.id] ?? toRateDraft(rate);
                      const isUpdating = updatingId === rate.id;
                      const isDeleting = deletingId === rate.id;
                      const pair = `${rate.from_currency}/${rate.to_currency}`;

                      return (
                        <tr key={rate.id}>
                          <td className="typo-data">{rate.from_currency}</td>
                          <td className="typo-data">{rate.to_currency}</td>
                          <td className="min-w-28">
                            <CellInput
                              aria-label={`Taux ${pair}`}
                              className="font-mono"
                              type="text"
                              inputMode="decimal"
                              value={rowDraft.rate}
                              onChange={(event) =>
                                updateRowDraft(rate.id, {
                                  rate: event.target.value,
                                })
                              }
                            />
                          </td>
                          <td>
                            <CellInput
                              aria-label={`Date d'effet du taux ${pair}`}
                              type="date"
                              value={rowDraft.effective_date}
                              onChange={(event) =>
                                updateRowDraft(rate.id, {
                                  effective_date: event.target.value,
                                })
                              }
                            />
                          </td>
                          <td>
                            <CellInput
                              aria-label={`Origine du taux ${pair}`}
                              type="text"
                              value={rowDraft.source}
                              onChange={(event) =>
                                updateRowDraft(rate.id, {
                                  source: event.target.value,
                                })
                              }
                            />
                          </td>
                          <td>
                            <label className="inline-flex items-center gap-2 text-foreground-secondary pointer-coarse:min-h-11">
                              <input
                                type="checkbox"
                                checked={rowDraft.is_active}
                                onChange={(event) =>
                                  updateRowDraft(rate.id, {
                                    is_active: event.target.checked,
                                  })
                                }
                              />
                              {rowDraft.is_active ? "Actif" : "Inactif"}
                            </label>
                          </td>
                          <td className="typo-data text-muted-foreground">
                            {formatDateTime(rate.updated_at)}
                          </td>
                          <td>
                            <div className="flex min-w-36 items-center justify-end gap-2">
                              {isUpdating || isRateChanged(rate, rowDraft) ? (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => void handleUpdate(rate.id)}
                                  disabled={isUpdating || isDeleting}
                                >
                                  {isUpdating ? "Enregistrement…" : "Enregistrer"}
                                </Button>
                              ) : null}
                              <RowActionsMenu
                                name={pair}
                                disabled={isUpdating || isDeleting}
                                actions={[{ label: "Supprimer", icon: <Trash2Icon />, destructive: true, onSelect: () => void handleDelete(rate) }]}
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
    </div>
  );
}
