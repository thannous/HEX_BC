"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, RefObject } from "react";
import dynamic from "next/dynamic";
import { useFeedbackRouter as useRouter } from "@/components/navigation/NavigationFeedback";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { ChevronRightIcon } from "lucide-react";

import { formatCurrency } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NotFilled } from "@/components/ui/not-filled";
import { OneLine } from "@/components/ui/one-line";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { Spinner } from "@/components/ui/spinner";
import styles from "./AffairesList.module.css";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import AffairesEmptyState from "./AffairesEmptyState";
import { AffaireStateBadges, currentAndAcceptedVersionLabel } from "./AffaireStatusBadges";
import { AffaireRowActions, formatAffaireListDate, getAffaireListItemState } from "./AffaireRowActions";
import { AffaireFavoriteButton } from "./AffaireFavoriteButton";
import { useDeleteAffaire } from "./useDeleteAffaire";
import {
  fetchAffaireDenseExpandData,
  type AffaireDenseExpandData,
} from "@/app/dashboard/affaires/_actions/dense-table-expand";
import type { AffaireListItem } from "./types";
import type { AffairesManagerQueue } from "./AffaireManagerQueueFilters";
export type { AffairesManagerQueue } from "./AffaireManagerQueueFilters";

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
const ManagerQueueFilters = dynamic(() => import("./AffaireManagerQueueFilters"), { loading: DetailsLoading });

type Props = {
  items: AffaireListItem[];
  emptyVariant: AffairesEmptyVariant;
  createHref?: string;
  onToggleFavorite: (projectId: string, nextIsFavorite: boolean) => void;
  favoritePendingIds: string[];
  managerQueue?: AffairesManagerQueue;
  /** The expert mode reads an affaire's margin, line count and DPGF file in its row's details. */
  expert?: boolean;
  selectedProjectIds?: ReadonlySet<string>;
  listPending?: boolean;
  onToggleProjectSelection?: (projectId: string) => void;
  /** The header's box, for every draft shown; left out when the page shows none. */
  draftSelection?: { ref: RefObject<HTMLElement | null>; state: "none" | "some" | "all"; onToggle: () => void };
};

const EMPTY_SELECTED_PROJECT_IDS: ReadonlySet<string> = new Set();

/**
 * The affaires as a register table of the synthèse register, in the list's card: one line per affaire, its name and
 * client, its reference, its state, its version, its total and its last change, and the row's actions. On a narrow
 * frame the reference and the version leave the line for the row's details.
 */
export function AffairesDenseTable({
  items,
  emptyVariant,
  createHref,
  onToggleFavorite,
  favoritePendingIds,
  managerQueue,
  expert = false,
  selectedProjectIds = EMPTY_SELECTED_PROJECT_IDS,
  listPending = false,
  onToggleProjectSelection,
  draftSelection,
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
    <>
      <AffaireConfirmDialog {...modalProps} />
      {managerQueue ? <ManagerQueueFilters queue={managerQueue} /> : null}
      <div className="register-table-frame"><RegisterTableScroll label="Tableau des affaires">
        <table className={cn("register-table", styles.registerTable)} data-register="synthese">
          <caption className="sr-only">Liste des affaires et de leur dernière version de chiffrage</caption>
          <thead>
            <tr>
              <th scope="col" className={styles.iconCell}>
                <span className="sr-only">Détails</span>
              </th>
              <th scope="col" className={styles.iconCell}>
                {draftSelection ? (
                  <input
                    type="checkbox"
                    ref={(element) => {
                      draftSelection.ref.current = element;
                      if (element) element.indeterminate = draftSelection.state === "some";
                    }}
                    aria-label="Sélectionner les brouillons affichés"
                    checked={draftSelection.state === "all"}
                    disabled={listPending}
                    onChange={draftSelection.onToggle}
                  />
                ) : <span className="sr-only">Sélection</span>}
              </th>
              <th scope="col">Affaire</th>
              <th scope="col" data-fold-below="60">Référence</th>
              <th scope="col">État</th>
              <th scope="col" data-fold-below="60">Version</th>
              <th scope="col" data-figure="">Total HT</th>
              <th scope="col">Modifiée</th>
              <th scope="col" className={styles.actionsCell}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <AffairesEmptyState emptyVariant={emptyVariant} createHref={createHref} colSpan={TABLE_COLUMN_COUNT} />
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
                          disabled={listPending}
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
                            disabled={listPending}
                            checked={selectedProjectIds.has(item.projectId)}
                            aria-label={`Sélectionner l'affaire ${item.projectName}`}
                            onChange={() => onToggleProjectSelection(item.projectId)}
                          />
                        ) : null}
                      </td>
                      <th scope="row" aria-labelledby={`affaire-${item.projectId}-name`} className={styles.nameCell}><span className={styles.nameLine}>
                        <Link id={`affaire-${item.projectId}-name`} href={primaryHref} prefetch={false} className={styles.nameLink}>
                          <OneLine className={styles.name}>{item.projectName}</OneLine>
                          {/* The space keeps name and client two words for assistive tech; the flex line ignores it. */}
                          {item.projectClient ? <> <OneLine className={styles.client}>{item.projectClient}</OneLine></> : null}
                        </Link>
                        <AffaireFavoriteButton
                          isFavorite={item.isFavorite}
                          isPending={favoritePendingIdSet.has(item.projectId)}
                          onToggle={() => onToggleFavorite(item.projectId, !item.isFavorite)}
                          className="pointer-coarse:size-11"
                        />
                      </span></th>
                      <td data-fold-below="60" className={styles.reference}>
                        {item.projectReference ? <OneLine>{item.projectReference}</OneLine> : <NotFilled />}
                      </td>
                      <td>
                        <AffaireStateBadges item={{ ...item, hasCurrentVersion }} className={styles.states} />
                      </td>
                      <td data-fold-below="60" className={styles.version}>
                        {(hasCurrentVersion && currentAndAcceptedVersionLabel(item)) || <NotFilled />}
                      </td>
                      <td data-figure="">
                        {item.currentTotalHtCents !== null && item.currentCurrency !== null
                          ? formatCurrency(item.currentTotalHtCents, item.currentCurrency)
                          : <NotFilled label="Aucun total" />}
                      </td>
                      <td className={styles.date}>
                        {formatAffaireListDate(item.currentUpdatedAt)}
                      </td>
                      <td className={styles.actionsCell}>
                        <AffaireRowActions
                          item={item}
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
                                  Détails non chargés. Repliez puis dépliez la ligne.
                                </AlertDescription>
                              </Alert>
                            ) : cached ? (
                              <>
                              <p data-unfold-below="60" className={styles.foldedFacts}>
                                {[item.projectReference && `Référence ${item.projectReference}`,
                                  hasCurrentVersion && `Version ${currentAndAcceptedVersionLabel(item)}`].filter(Boolean).join(" · ")}
                              </p>
                              <AffaireListRowDetails
                                data={cached}
                                item={item}
                                expert={expert}
                              />
                              </>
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
      </RegisterTableScroll></div>
    </>
  );
}
