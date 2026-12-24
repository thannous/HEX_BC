"use client";

import { useMemo, useState, type ChangeEvent } from "react";
import { RefreshCwIcon } from "lucide-react";
import useSWR, { useSWRConfig } from "swr";

import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { FilterRow, FilterSearch } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { ChoiceChips } from "@/components/ui/chips";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";
import { normalizeFeatureFlagKey } from "@/lib/feature-flag-keys";
import {
  allFeatureFlagsKey,
  fetchAllFeatureFlags,
  patchFeatureFlag,
  type FeatureFlagRecord,
  type FeatureFlagsResponse,
} from "@/lib/feature-flags-client";
import { featureFlagsKey } from "@/hooks/useFeatureFlag";

type StatusFilter = "all" | "enabled" | "disabled";

function FlagStatus({ enabled }: { enabled: boolean }) {
  return (
    <Badge variant={enabled ? "success" : "neutral"}>
      {enabled ? "Actif" : "Inactif"}
    </Badge>
  );
}

const STATUS_FILTERS = [
  { value: "all", label: "Tous" },
  { value: "enabled", label: "Actifs" },
  { value: "disabled", label: "Inactifs" },
] as const;

export function FeatureFlagsAdminClient({ tenantId }: Readonly<{ tenantId: string }>) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [updatingKeys, setUpdatingKeys] = useState<Set<string>>(() => new Set());
  const [valueDrafts, setValueDrafts] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const { mutate: mutateGlobal } = useSWRConfig();
  const { data, error, isLoading, isValidating, mutate } = useSWR<FeatureFlagsResponse>(
    allFeatureFlagsKey(tenantId),
    fetchAllFeatureFlags
  );

  const filteredFlags = useMemo(() => {
    const normalizedSearch = normalizeFeatureFlagKey(search);
    return (data?.flags ?? []).filter((flag) => {
      const matchesSearch =
        normalizedSearch.length === 0 ||
        normalizeFeatureFlagKey(flag.flag_key).includes(normalizedSearch);
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "enabled" ? flag.enabled : !flag.enabled);
      return matchesSearch && matchesStatus;
    });
  }, [data?.flags, search, statusFilter]);

  const dirtyDraftCount = useMemo(
    () =>
      (data?.flags ?? []).filter((flag) => {
        if (!Object.prototype.hasOwnProperty.call(valueDrafts, flag.flag_key)) return false;
        return valueDrafts[flag.flag_key] !== (flag.value ?? "");
      }).length,
    [data?.flags, valueDrafts]
  );

  function setUpdating(flagKey: string, updating: boolean) {
    setUpdatingKeys((current) => {
      const next = new Set(current);
      if (updating) next.add(flagKey);
      else next.delete(flagKey);
      return next;
    });
  }

  function clearValueDraft(flagKey: string) {
    setValueDrafts((current) => {
      if (!(flagKey in current)) return current;
      const next = { ...current };
      delete next[flagKey];
      return next;
    });
  }

  async function updateCachedFlag(updatedFlag: FeatureFlagRecord) {
    // The screens of this tab read the active flags at most every 5 minutes: they read them again now.
    void mutateGlobal(featureFlagsKey(tenantId));
    await mutate(
      (current) => {
        if (!current) return current;
        return {
          ...current,
          flags: current.flags.map((flag) =>
            flag.flag_key === updatedFlag.flag_key ? updatedFlag : flag
          ),
        };
      },
      { revalidate: false }
    );
  }

  async function handleToggle(flag: FeatureFlagRecord) {
    setUpdating(flag.flag_key, true);
    setActionError(null);
    setSuccessMessage(null);
    try {
      const updatedFlag = await patchFeatureFlag({
        tenantId,
        flagKey: flag.flag_key,
        enabled: !flag.enabled,
      });
      await updateCachedFlag(updatedFlag);
      setSuccessMessage(
        `${updatedFlag.flag_key} ${updatedFlag.enabled ? "activée" : "désactivée"}.`
      );
    } catch (toggleError) {
      setActionError(userErrorMessage(toggleError, "Impossible de mettre à jour la fonctionnalité."));
    } finally {
      setUpdating(flag.flag_key, false);
    }
  }

  async function handleSaveValue(flag: FeatureFlagRecord) {
    const draftValue = valueDrafts[flag.flag_key];
    if (draftValue === undefined || draftValue === (flag.value ?? "")) return;

    setUpdating(flag.flag_key, true);
    setActionError(null);
    setSuccessMessage(null);
    try {
      const updatedFlag = await patchFeatureFlag({
        tenantId,
        flagKey: flag.flag_key,
        enabled: flag.enabled,
        value: draftValue,
      });
      await updateCachedFlag(updatedFlag);
      clearValueDraft(updatedFlag.flag_key);
      setSuccessMessage(`Valeur de ${updatedFlag.flag_key} mise à jour.`);
    } catch (updateError) {
      setActionError(userErrorMessage(updateError, "Impossible de mettre à jour la valeur de la fonctionnalité."));
    } finally {
      setUpdating(flag.flag_key, false);
    }
  }

  const hasFilters = search.trim().length > 0 || statusFilter !== "all";
  function resetFilters() {
    setSearch("");
    setStatusFilter("all");
  }

  /** The value's field: a cell of the table, or a boxed field in the phone's list. */
  function renderValueEditor(flag: FeatureFlagRecord, inTable: boolean) {
    const isUpdating = updatingKeys.has(flag.flag_key);
    const valueDraft = valueDrafts[flag.flag_key] ?? flag.value ?? "";
    const hasChanged = valueDraft !== (flag.value ?? "");
    const field = {
      type: "text",
      "aria-label": `Valeur de ${flag.flag_key}`,
      value: valueDraft,
      onChange: (event: ChangeEvent<HTMLInputElement>) =>
        setValueDrafts((current) => ({ ...current, [flag.flag_key]: event.target.value })),
      // The table's column names the value: an empty cell only shows that it is empty.
      placeholder: inTable ? "—" : "Valeur facultative",
      disabled: isUpdating,
    };

    return (
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">{inTable ? <CellInput {...field} /> : <Input {...field} />}</div>
        {hasChanged || isUpdating ? (
          <Button
            variant="outline"
            size={inTable ? "xs" : "sm"}
            aria-label={`Enregistrer la valeur de ${flag.flag_key}`}
            disabled={isUpdating || !hasChanged}
            onClick={() => void handleSaveValue(flag)}
          >
            {isUpdating ? "Mise à jour…" : "Enregistrer"}
          </Button>
        ) : null}
      </div>
    );
  }

  function renderToggle(flag: FeatureFlagRecord, inTable: boolean) {
    const isUpdating = updatingKeys.has(flag.flag_key);
    return (
      <Button
        variant="outline"
        size={inTable ? "xs" : "sm"}
        aria-label={`${flag.enabled ? "Désactiver" : "Activer"} ${flag.flag_key}`}
        disabled={isUpdating}
        onClick={() => void handleToggle(flag)}
      >
        {isUpdating ? "Mise à jour…" : flag.enabled ? "Désactiver" : "Activer"}
      </Button>
    );
  }

  const loadError = userErrorMessage(error, "Impossible de charger les fonctionnalités.");

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Fonctionnalités" },
        ]}
        title="Fonctionnalités"
        actions={
          <IconButton label="Actualiser" variant="outline" size="icon" icon={<RefreshCwIcon aria-hidden="true" />}
            loading={isValidating} onClick={() => void mutate()} />
        }
      />

      <div className="flex flex-col gap-6">
        {actionError ? <Alert variant="danger">{actionError}</Alert> : null}
        {successMessage ? <Alert variant="success">{successMessage}</Alert> : null}
        {dirtyDraftCount > 0 ? (
          <Alert variant="warning">
            {dirtyDraftCount} modification{dirtyDraftCount > 1 ? "s" : ""} non enregistrée{dirtyDraftCount > 1 ? "s" : ""}.
          </Alert>
        ) : null}

        {isLoading ? (
          <LoadingState label="Chargement des fonctionnalités…" className="min-h-60" />
        ) : error ? (
          <Alert variant="danger" action={<Button variant="outline" size="sm" onClick={() => void mutate()}>Réessayer</Button>}>
            {loadError}
          </Alert>
        ) : (
          <RegisterCard
            flush
            aria-label="Fonctionnalités"
            aria-busy={isValidating}
            className={cn("transition-opacity", isValidating && "opacity-60")}
          >
            <FilterRow
              label="Filtres des fonctionnalités"
              count={filteredFlags.length > 0 ? plural(filteredFlags.length, "résultat")
                // The empty list already says it on screen: announced only.
                : <span className="sr-only">0 résultat</span>}
              // An empty result has the same way out in its place.
              onClear={hasFilters && filteredFlags.length > 0 ? resetFilters : undefined}
            >
              <FilterSearch value={search} onChange={setSearch} placeholder="Rechercher une fonctionnalité" />
              <ChoiceChips variant="filter" label="État" options={STATUS_FILTERS} value={statusFilter}
                onValueChange={(value) => setStatusFilter(value as StatusFilter)} />
            </FilterRow>
            {filteredFlags.length === 0 ? (
              <EmptyState
                variant="plain"
                headingLevel={2}
                title="Aucune fonctionnalité trouvée"
                action={hasFilters ? <Button variant="outline" onClick={resetFilters}>Réinitialiser les filtres</Button> : undefined}
              />
            ) : (
              <>
                <div className="md:hidden">
                  {filteredFlags.map((flag) => (
                    <div key={flag.flag_key} className="flex flex-col gap-4 border-t border-border-subtle px-6 py-4 first:border-t-0">
                      <div className="flex items-start justify-between gap-4">
                        <code className="min-w-0 [overflow-wrap:anywhere] text-sm font-semibold text-foreground">{flag.flag_key}</code>
                        <FlagStatus enabled={flag.enabled} />
                      </div>
                      {renderValueEditor(flag, false)}
                      <div className="flex justify-end">{renderToggle(flag, false)}</div>
                    </div>
                  ))}
                </div>
                <RegisterTableScroll label="Liste des fonctionnalités" className="hidden md:block">
                  <table className="register-table [--register-table-edge:var(--space-6)]" data-register="atelier">
                    <thead>
                      <tr>
                        <th scope="col">Clé</th>
                        <th scope="col" className="w-full">Valeur</th>
                        <th scope="col">État</th>
                        <th scope="col"><span className="sr-only">Action</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredFlags.map((flag) => (
                        <tr key={flag.flag_key}>
                          <td className="max-w-[26rem] pr-4"><OneLine className="font-mono">{flag.flag_key}</OneLine></td>
                          <td className="min-w-48">{renderValueEditor(flag, true)}</td>
                          <td><FlagStatus enabled={flag.enabled} /></td>
                          <td className="text-end">{renderToggle(flag, true)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </RegisterTableScroll>
              </>
            )}
          </RegisterCard>
        )}
      </div>
    </div>
  );
}
