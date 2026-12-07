"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import dynamic from "next/dynamic";
import { useFeedbackRouter as useRouter } from "@/components/navigation/NavigationFeedback";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { ChevronRightIcon, FolderIcon, PlusIcon, SearchIcon } from "lucide-react";

import { formatCurrency } from "@/lib/money";
import { cn } from "@/lib/utils";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { Spinner } from "@/components/ui/spinner";
import styles from "./AffairesList.module.css";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import { AffaireStateBadges, currentAndAcceptedVersionLabel } from "./AffaireStatusBadges";
import { AffaireRowActions, formatAffaireListDate, getAffaireListItemState } from "./AffaireRowActions";
import { useDeleteAffaire } from "./useDeleteAffaire";
import {
  fetchAffaireDenseExpandData,
  type AffaireDenseExpandData,
} from "@/app/dashboard/affaires/_actions/dense-table-expand";
import type {
  AffaireListItem,
  AffaireManagerQueueFilter,
  AffaireManagerQueueSummary,
} from "./types";

const TABLE_COLUMN_COUNT = 9;
function DetailsLoading() {
  return <p className={styles.detailsNote}><Spinner aria-hidden="true" /> Chargement…</p>;
}

const AffaireListRowDetails = dynamic(
  () => import("./AffaireListRowDetails").then((module) => module.AffaireListRowDetails),
  { loading: DetailsLoading },
);

const INTERACTIVE_ROW_TARGET = "a, button, input, label, select, textarea, [role='menuitem']";

type AffairesEmptyVariant = "no-data" | "filtered";
type ManagerQueueSummaryState = "idle" | "loading" | "ready" | "error" | "unavailable";

/** The manager's follow-up queue, read in expert mode only. */
export type AffairesManagerQueue = {
  filter: AffaireManagerQueueFilter;
  onFilterChange: (nextFilter: AffaireManagerQueueFilter) => void;
  summary: AffaireManagerQueueSummary | null;
  state: ManagerQueueSummaryState;
};

type Props = {
  items: AffaireListItem[];
  emptyVariant: AffairesEmptyVariant;
  onCreateAffaire?: () => void;
  onToggleFavorite: (projectId: string, nextIsFavorite: boolean) => void;
  favoritePendingIds: string[];
  managerQueue?: AffairesManagerQueue;
  /** The expert mode reads an affaire's margin, line count and DPGF file in its row's details. */
  expert?: boolean;
  selectedProjectIds?: ReadonlySet<string>;
  onToggleProjectSelection?: (projectId: string) => void;
};

const EMPTY_SELECTED_PROJECT_IDS: ReadonlySet<string> = new Set();

function formatManagerQueueCount(count: number, label: string): string {
  return `${count} affaire${count > 1 ? "s" : ""} ${label}`;
}

function managerQueueSentence({ filter, summary, state }: AffairesManagerQueue): string {
  const counts = summary?.counts ?? { followUp: 0, reservations: 0, revalidation: 0 };
  const incomplete = summary?.incompleteCount ?? 0;
  if (state === "loading" || state === "idle") return "Qualification manager en cours sur le portefeuille.";
  if (state === "unavailable") return "Qualification indisponible pour ce volume, affinez les filtres.";
  if (state === "error") {
    return "Qualification manager indisponible pour ce portefeuille. Affinez les filtres ou rechargez la page pour réessayer.";
  }
  if (incomplete > 0) {
    return `Qualification manager incomplète sur ${incomplete} affaire${incomplete > 1 ? "s" : ""} du portefeuille.`;
  }
  const followUp = formatManagerQueueCount(counts.followUp, "à relancer en priorité");
  const reservations = formatManagerQueueCount(counts.reservations, "à revoir sous réserves");
  const revalidation = formatManagerQueueCount(counts.revalidation, "à rouvrir en revalidation");
  if (filter === "all") return `${followUp}, ${reservations} et ${revalidation} dans le portefeuille.`;
  if (filter === "reservations") return `${reservations} dans le portefeuille.`;
  if (filter === "revalidation") return `${revalidation} dans le portefeuille.`;
  return `${followUp} dans le portefeuille.`;
}

/** The manager's queue as a quiet line of pills at the top of the list's card. */
function ManagerQueueFilters({ queue }: Readonly<{ queue: AffairesManagerQueue }>) {
  const counts = queue.summary?.counts ?? { followUp: 0, reservations: 0, revalidation: 0 };
  const disabled = queue.state !== "ready" || (queue.summary?.incompleteCount ?? 0) > 0;
  const chips: Array<{ filter: AffaireManagerQueueFilter; label: string }> = [
    { filter: "all", label: "Toutes" },
    { filter: "follow_up", label: `À relancer en priorité (${counts.followUp})` },
    { filter: "reservations", label: `À revoir sous réserves (${counts.reservations})` },
    { filter: "revalidation", label: `À rouvrir en revalidation (${counts.revalidation})` },
  ];

  return (
    <div className={styles.queue}>
      <p className="typo-meta">Relances manager</p>
      <div className={styles.queueChips} role="group" aria-label="Filtrer par relance manager">
        {chips.map(({ filter, label }) => (
          <Button
            key={filter}
            variant="outline"
            size="sm"
            className={cn(styles.chip, "rounded-full")}
            aria-pressed={queue.filter === filter}
            disabled={filter !== "all" && disabled}
            onClick={() => queue.onFilterChange(filter)}
          >
            {label}
          </Button>
        ))}
      </div>
      <p className={styles.queueNote}>{managerQueueSentence(queue)}</p>
    </div>
  );
}

function AffairesEmptyState({
  emptyVariant,
  onCreateAffaire,
}: Readonly<{
  emptyVariant: AffairesEmptyVariant;
  onCreateAffaire?: () => void;
}>) {
  return emptyVariant === "no-data" ? (
    <EmptyTableRow
      className={styles.empty}
      colSpan={TABLE_COLUMN_COUNT}
      icon={<FolderIcon aria-hidden="true" />}
      title="Créez votre première affaire"
      description="Démarrez un nouveau projet pour lancer votre premier chiffrage."
      action={
        onCreateAffaire ? (
          <Button variant="outline" size="lg" leftIcon={<PlusIcon aria-hidden="true" />} onClick={onCreateAffaire}>
            Nouvelle affaire
          </Button>
        ) : undefined
      }
    />
  ) : (
    <EmptyTableRow
      className={styles.empty}
      colSpan={TABLE_COLUMN_COUNT}
      icon={<SearchIcon aria-hidden="true" />}
      title="Aucune affaire trouvée"
      description="Modifiez vos filtres ou votre recherche pour afficher des résultats."
    />
  );
}

/**
 * The affaires as one card holding a register table of the synthèse register: one line per affaire, its name and
 * client, its reference, its state, its version, its total and its last change, and the row's actions.
 */
export function AffairesDenseTable({
  items,
  emptyVariant,
  onCreateAffaire,
  onToggleFavorite,
  favoritePendingIds,
  managerQueue,
  expert = false,
  selectedProjectIds = EMPTY_SELECTED_PROJECT_IDS,
  onToggleProjectSelection,
}: Readonly<Props>) {
  const router = useRouter();
  const { requestDelete, modalProps } = useDeleteAffaire();
  const favoritePendingIdSet = useMemo(() => new Set(favoritePendingIds), [favoritePendingIds]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [expandCache, setExpandCache] = useState<Record<string, AffaireDenseExpandData | "loading" | "error">>({});
  const expandCacheRef = useRef(expandCache);

  useEffect(() => {
    expandCacheRef.current = expandCache;
  }, [expandCache]);

  const ensureExpandData = useCallback((projectId: string) => {
    const cached = expandCacheRef.current[projectId];
    if (cached && cached !== "error") return;

    setExpandCache((current) =>
      current[projectId] && current[projectId] !== "error" ? current : { ...current, [projectId]: "loading" },
    );

    fetchAffaireDenseExpandData(projectId)
      .then((data) => setExpandCache((current) => ({ ...current, [projectId]: data })))
      .catch(() => setExpandCache((current) => ({ ...current, [projectId]: "error" })));
  }, []);

  // Only consider expanded IDs that are in the current items (auto-reset on pagination/filter)
  const currentItemIds = useMemo(() => new Set(items.map((i) => i.projectId)), [items]);
  const isExpanded = useCallback(
    (id: string) => expandedIds.has(id) && currentItemIds.has(id),
    [expandedIds, currentItemIds],
  );

  const handleToggleExpand = useCallback(
    (projectId: string) => {
      const shouldLoadExpandData = !expandedIds.has(projectId);
      setExpandedIds((prev) => {
        const next = new Set(prev);
        if (next.has(projectId)) next.delete(projectId);
        else next.add(projectId);
        return next;
      });
      if (shouldLoadExpandData) ensureExpandData(projectId);
    },
    [ensureExpandData, expandedIds],
  );

  // Mouse shortcut only: the project name link is the keyboard and screen-reader path.
  const handleRowClick = useCallback(
    (event: MouseEvent<HTMLTableRowElement>, href: string) => {
      if (event.defaultPrevented || event.button !== 0) return;
      // React bubbles clicks from portalled popups (row actions menu, tooltips) to the row:
      // only clicks that start inside the row's own DOM navigate.
      if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
      const target = event.target as HTMLElement;
      if (target.closest(INTERACTIVE_ROW_TARGET)) return;
      if (window.getSelection?.()?.toString()) return;
      router.push(href);
    },
    [router],
  );

  return (
    <div className={cn("journey-panel", styles.register)}>
      <AffaireConfirmDialog {...modalProps} contentClassName={styles.popup} />
      {managerQueue ? <ManagerQueueFilters queue={managerQueue} /> : null}
      <div className="table-scroll" role="region" aria-label="Tableau des affaires" tabIndex={0}>
        <table className={cn("register-table", styles.registerTable)} data-register="synthese">
          <caption className="sr-only">Liste des affaires et de leur dernière version de chiffrage</caption>
          <thead>
            <tr>
              <th scope="col" className={styles.iconCell}>
                <span className="sr-only">Détails</span>
              </th>
              <th scope="col" className={styles.iconCell}>
                <span className="sr-only">Sélection</span>
              </th>
              <th scope="col">Affaire</th>
              <th scope="col">Référence</th>
              <th scope="col">État</th>
              <th scope="col">Version</th>
              <th scope="col" data-figure="">Total HT</th>
              <th scope="col" data-figure="">Modifiée</th>
              <th scope="col" className={styles.actionsCell}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <AffairesEmptyState emptyVariant={emptyVariant} onCreateAffaire={onCreateAffaire} />
            ) : (
              items.map((item) => {
                const { hasCurrentVersion, isDraftOnly } = getAffaireListItemState(item);
                const primaryHref = `/dashboard/affaires/${item.projectId}`;
                const expanded = isExpanded(item.projectId);
                const cached = expandCache[item.projectId];
                const detailsId = `affaire-${item.projectId}-details`;

                return (
                  <Fragment key={item.projectId}>
                    <tr className={styles.row} onClick={(event) => handleRowClick(event, primaryHref)}>
                      <td className={styles.iconCell}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className={styles.expand}
                          data-expanded={expanded || undefined}
                          onClick={() => handleToggleExpand(item.projectId)}
                          aria-controls={detailsId}
                          aria-expanded={expanded}
                          aria-label={`${expanded ? "Replier" : "Déplier"} les détails de l’affaire ${item.projectName}`}
                        >
                          <ChevronRightIcon aria-hidden="true" />
                        </Button>
                      </td>
                      <td className={styles.iconCell} onClick={(event) => event.stopPropagation()}>
                        {isDraftOnly && onToggleProjectSelection ? (
                          <input
                            type="checkbox"
                            className={styles.check}
                            checked={selectedProjectIds.has(item.projectId)}
                            aria-label={`Sélectionner l'affaire ${item.projectName}`}
                            onChange={() => onToggleProjectSelection(item.projectId)}
                          />
                        ) : null}
                      </td>
                      <th scope="row" className={styles.nameCell}>
                        <Link href={primaryHref} prefetch={false} className={styles.nameLink}>
                          <OneLine className={styles.name}>{item.projectName}</OneLine>
                          {/* The space keeps name and client two words for assistive tech; the flex line ignores it. */}
                          {item.projectClient ? <> <OneLine className={styles.client}>{item.projectClient}</OneLine></> : null}
                        </Link>
                      </th>
                      <td className={styles.reference}>
                        {item.projectReference ? <OneLine>{item.projectReference}</OneLine> : <span className={styles.none}>—</span>}
                      </td>
                      <td>
                        <AffaireStateBadges item={{ ...item, hasCurrentVersion }} className={styles.states} />
                      </td>
                      <td className={styles.version}>
                        {(hasCurrentVersion && currentAndAcceptedVersionLabel(item)) || <span className={styles.none}>—</span>}
                      </td>
                      <td data-figure="">
                        {item.currentTotalHtCents !== null && item.currentCurrency !== null
                          ? formatCurrency(item.currentTotalHtCents, item.currentCurrency)
                          : "—"}
                      </td>
                      <td data-figure="" className={styles.date}>
                        {formatAffaireListDate(item.currentUpdatedAt)}
                      </td>
                      <td className={styles.actionsCell}>
                        <AffaireRowActions
                          item={item}
                          isFavoritePending={favoritePendingIdSet.has(item.projectId)}
                          onToggleFavorite={() => onToggleFavorite(item.projectId, !item.isFavorite)}
                          onRequestDelete={() => requestDelete(item.projectId, item.projectName)}
                        />
                      </td>
                    </tr>

                    {expanded ? (
                      <tr id={detailsId} className={styles.detailsRow}>
                        <td colSpan={TABLE_COLUMN_COUNT}>
                          <div className="animate-expand-down" aria-busy={cached === "loading"} aria-live="polite">
                            {cached === "loading" ? (
                              <DetailsLoading />
                            ) : cached === "error" ? (
                              <Alert variant="danger">
                                <AlertDescription className="text-danger">
                                  Erreur lors du chargement. Repliez puis dépliez la ligne pour réessayer.
                                </AlertDescription>
                              </Alert>
                            ) : cached ? (
                              <AffaireListRowDetails
                                data={cached}
                                projectId={item.projectId}
                                projectName={item.projectName}
                                versionCount={item.versionCount}
                                expert={expert}
                              />
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
